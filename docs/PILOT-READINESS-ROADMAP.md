# Pilot readiness roadmap

Written on `pilot-readiness/2026-11-19` (built on `b6f554a`). That branch was later pushed, fast-forwarded into `student-build/phase1-safe-parallel` and deleted; the work lives on `student-build/phase1-safe-parallel`.
Evidence: `docs/audit/*.md` (seven audit reports), `docs/AGENT-WORKLOG.md`, `docs/PILOT-READINESS-AUDIT.md`.
Status keys: **Done** (fixed and tested on this branch) · **Approval** (needs the owner, see below) · **Open** (engineering, not started) · **External** (people, accounts, DNS, legal).

---

## Awaiting approval

> **Update 2026-11-20:** the owner approved **A1, A2 and A3**. They are implemented and tested in `7054c6c` (A1 and A2) and `4e81259` (A3). A4 to A8 are still awaiting a decision.

These items touch the frozen files (`consent.js`, `sending.js`, `readiness.js`, `db.js`) or change what readiness or suppression accepts. None has been applied. Each entry lists the defect, a safe reproduction, the minimal diff, the risk and the rollback.

### A1. Durable one-send-per-step key (P0.2, cross-process): **APPROVED, DONE `7054c6c`**

- **Defect.** `sends` has no unique key on (campaign_id, contact_id, step).
  - `runStep` now refuses a repeat within one process (commit `87d19b0`).
  - A second process (two machines, or a CLI script beside the server) can still pass the check at the same moment.
- **Safe repro.** `docs/audit/backend-db.md` BE-1 and BE-2; independent review IND-1 (lock contention leading to a second delivery). Each ran in the sandbox against throwaway DBs.
- **Minimal diff, `server/data/db.js`** (frozen; append to the schema SQL after the `sends` table, about line 215):
  ```sql
  CREATE UNIQUE INDEX IF NOT EXISTS ux_sends_one_per_step
    ON sends(campaign_id, contact_id, step)
    WHERE campaign_id IS NOT NULL AND state IN ('QUEUED','SENT','DRAFTED','FAILED');
  ```
  - Then, in `sending.js` `send()`, catch the UNIQUE error on the QUEUED insert (about line 404) and return `{ state: "SKIPPED", skip_reason: "duplicate_step" }` without calling the transport.
  - Existing databases first need `SELECT campaign_id, contact_id, step, COUNT(*) FROM sends WHERE … GROUP BY 1,2,3 HAVING COUNT(*)>1`. If that returns rows, a person must resolve them before the index can be created.
- **Risk.** Low. It only refuses sends. If an old database holds duplicates, the index creation fails and startup aborts loudly.
- **Rollback.** `DROP INDEX ux_sends_one_per_step;` and revert the catch.

### A2. `busy_timeout` on every connection: **APPROVED, DONE `7054c6c`**

- **Defect.** `PRAGMA busy_timeout` is 0 (`db.js:6-7` sets only WAL and foreign keys).
  - Any second writer (CLI script, a second handle) makes a write fail at once with "database is locked".
  - In IND-1 this happened between the send and the post-send writes. The new runStep guard turns the re-run into `already_sent`/NeedsReview, so it no longer double-sends, but the lock errors remain.
- **Repro.** `docs/audit/backend-db.md` BE-9; independent review IND-1 (r1 script).
- **Minimal diff, `server/data/db.js`** (frozen), line 7: add `PRAGMA busy_timeout = 5000;` to the same header block.
- **Risk.** Very low. Writers wait up to 5 s instead of failing.
- **Rollback.** Remove the line.

### A3. A way to resolve alerts (readiness permanently blocked): **APPROVED, DONE `4e81259`** (`POST /v1/alerts/:id/resolve`, reason required, audited)

- **Defect.** `openAlerts()` (`sending.js:72-76`, frozen) counts every alert not in `RESOLVED`, and nothing ever writes `RESOLVED`. ACK doesn't count. So **one critical alert blocks arming forever** (architect ARCH-5).
  - This branch adds two new critical alerts (`send_needs_review`, `reply_ingest_failed`), which makes it more likely to happen.
- **Repro.** Raise any critical alert, acknowledge it, then `GET /v1/readiness`: `no_critical_alerts` still fails.
- **Minimal diff** (no frozen file needs editing): `server/api/server.js`, a new route `POST /v1/alerts/:id/resolve`.
  - It requires a non-empty `reason` and an `actor`.
  - It writes `state='RESOLVED'` and an audit row.
  - It refuses kinds that must clear themselves, such as `missing_identification`.
- **Why approval.** It lets an operator clear what readiness checks, which is a judgement about readiness.
- **Risk.** An operator clears an alert without fixing the cause. Mitigated by the required reason and the audit row.
- **Rollback.** Remove the route.

### A4. The bounce brake has no input (P1.12)

- **Defect.** `settle()` (`sending.js:462`) has no production caller (verified by grep: only `stress.js` calls it).
  - DSN bounces arrive as replies and are stored as auto-replies.
  - So bounce and complaint rates stay at 0, the auto-pause can't fire, and hard bounces aren't suppressed (BE-10, ARCH-4).
- **Proposed.**
  - In `replies.js` (not frozen), detect DSNs: `From: mailer-daemon@` / `postmaster@`, `Content-Type: multipart/report; report-type=delivery-status`, `Status: 5.x.x`.
  - Map each to its send through the `X-Failed-Recipients` / `Original-Recipient` headers and call the frozen `sending.settle(db, org, sendId, "BOUNCED", detail)`.
- **Why approval.** It activates frozen behaviour that has never run: auto-pause of a mailbox, and immediate suppression. It needs the owner to agree that a parsed DSN is good enough evidence to suppress.
- **Risk.** A false positive suppresses a valid address. That errs towards sending less.
- **Interim for the pilot.** Watch the mailbox for bounces and suppress by hand.

### A5. The migration default `origin='demo'`, and purge safety

- **Defect.** `db.js:306-307` adds `origin … DEFAULT 'demo'`, so contacts that existed before the column was added become "demo". `purge-demo.js` then deletes them along with their sends and consents, and takes no backup (BE-11). Purge can also fail with an FK error on `inbound_messages` (BE-12).
- **Proposed.**
  - `db.js`: change the default to `'import'` for **new** columns only. Existing DBs are unaffected, since `ALTER TABLE ADD COLUMN` runs once.
  - `purge-demo.js` (not frozen): refuse to delete any contact that has consents or non-SKIPPED sends; take a `VACUUM INTO` backup first; delete `inbound_messages` rows that reference demo rows.
- **Risk.** Low. **Rollback:** revert.

### A6. Brandless sends accept any brand's consent

- **Defect.** `consent.js:173`: `(brand_id IS NULL OR brand_id = ? OR ? IS NULL)`. A campaign with no brand accepts consent recorded for *any* brand (IND-9).
- **Proposed.** Make enrolment refuse campaigns without `brand_id` (`sequences.enrol`, not frozen); leave `consent.js` unchanged.
- **Why approval.** It is a consent-scope decision, which may be legal.
- **Risk.** Low.

### A7. Over-suppression from our own quoted footer (decision, no code change proposed)

- The classifier reads the full reply, so "unsubscribe" in our quoted footer marks an interested reply as an opt-out (IND-13).
- Fixing it means suppressing **less**. Left as is. **Decide:** keep it (safe, but some leads are lost), or classify the stripped text only.

### A8. `Auto-Submitted: auto-generated` on every message

- `transports/gmail.js:149` (not frozen) marks every message auto-generated. RFC 3834 auto-responders then don't reply, so the out-of-office deferral feature never receives an out-of-office reply (ARCH-11).
- **Decide:** remove the header (more out-of-office replies, deferral works) or keep it (fewer auto-replies). It is a deliverability and policy choice, so it is left as is.

---

## Done on this branch

| # | Item | Commit |
|---|---|---|
| P0.1 | Legacy `POST /v1/campaigns/:id/send` refuses with 410 and writes nothing | `929d20d` |
| P0.2 (in-process) | `runStep` checks `sends` per step; QUEUED/FAILED leads to NeedsReview; Blocked is terminal; crash repair | `87d19b0` |
| P0.2 related | `POST /v1/jobs` can no longer enqueue `sequence.step` | `77dda5e` |
| P1.1 | `/u/` and `/p/` tokens redacted from logs; no `e.message` in 500 responses | `1b835e2` |
| P1.2 | `credential_env` allowlist at the API and inside the transport and poller | `77dda5e` |
| P1.3 | Calendar invite needs armed, eligible, and no existing meeting | `093c933` |
| P1.4 | CSRF: Origin check and JSON body required for cookie/loopback callers | `2d9b951` |
| P1.6 | CSV export neutralises formulas | `242378b` |
| P1.9 | UI suite is hermetic, prints NOT EXECUTED, and `test:ui:required` / CI fail when it can't run | `56873bc` |
| P1.10 | CI workflow (not yet run on GitHub) | `97cde7b` |
| P1.14 | A brand-new DB gets its org row (disarmed) | `c3b928d` |
| P1.15 | Every Google HTTP call has a hard deadline (the runner can't freeze) | `154c49a` |
| CASL | RFC 8058 one-click unsubscribe works (it was 400) | `4803121` |
| CASL | Manual inbound route honours plain-language opt-outs | `0ab9d3d` |
| CASL | Manual suppressions are normalised; recipient opt-outs can't be deleted through the API | `670d6f6` |
| AI | Personal-page brief no longer carries internal sales notes; unwritten drafts can't be approved | `c78f13e` |
| UI | Honest live/sample labels; "not saved" toasts; reply/meeting wording; a11y basics | `08dec12` |
| Review fixes | Multipart one-click unsubscribe (FIX-6); project bootstrap (FIX-7); pasted suppression shapes (FIX-9); remaining toasts (FIX-19) | see `git log` |

## Open (engineering, prioritised)

| Pri | Item | Source |
|---|---|---|
| 1 | Approval items A4 to A8 (A1 to A3 done) | above |
| 2 | Campaign lifecycle traps. ~~Enrolling before Active ends step jobs as DONE; pausing strands follow-ups~~ **Done**: a step for a Draft or Paused campaign is deferred an hour, not dropped. **Open (owner decision):** disarmed still marks leads Blocked; recovery is the audited resume route (17) | ARCH-1, BE-7 |
| 3 | ~~Intent-name mismatch~~ **Done**: hot comes from the classifier's own table | ARCH-3 |
| 4 | ~~`campaigns.sent` counts drafts~~ **Done**: counts come from the sends table | ARCH-2 |
| 5 | ~~Reply polling: one page, no Promotions~~ **Done**: up to 10 pages, all categories | BE-15 |
| 6 | ~~Research and email generation crash (500) on imported companies (`co.sub` null)~~ **Done**: lists hydrate as lists, and copy leaves a missing field out instead of printing `null`/`undefined` | AI-3 |
| 7 | ~~Research lists sources it never consulted; demo "signals" stated as fact~~ **Done** (interim): `sources` names what the report was built from (sample data, your imported list, or fields you hold) and says no website, job board or press record was consulted; signals are "Recorded signal (not verified)", and the deterministic opener and subject never cite one. The Claude path (`server/intel/ai.js`) now follows the same rule: its email prompt forbids citing or implying any trigger, signal, event or funding, the email payload no longer carries signals, angles or why_now (it carries pain points and product fit), and its research prompt labels signals "Recorded signal (not verified)". Per-claim provenance and signals with `source_url`/`observed_at` still need a schema change | AI-1, AI-2 |
| 8 | ~~Logout doesn't invalidate the session~~ **Done**: revocable sessions | SEC-3 |
| 9 | ~~Proxy-wide login lockout~~ **Done**: `DRD_TRUSTED_PROXY_HEADER` | SEC-7 |
| 10 | ~~No CSP~~ **Done** | SEC-11 |
| 11 | Tenant isolation: most tables have no org_id. Fine for one tenant; **never add a second org or a third-party key** | SEC-1 |
| 12 | ~~The Personal pages screen doesn't show `reviewer_notes` yet~~ **Done**: `GET /v1/assets` recomputes them for drafts from the research the draft was built from (no new column), and the draft card shows them as "Research notes, for you only". Approved pages and the public `/p/` page never carry them | `c78f13e` |
| 13 | Daily cap is off on DST changeover days | BE-16 |
| 14 | Fixed +2 h retry caps throughput at about 12/day per mailbox at default settings | IND-11 |
| 15 | Test backlog QA-4 to QA-18 (bounce thresholds, Gmail 429/invalid_grant, purge across all tables, ...). **QA-3 done**: one test per blocking readiness check (`stress.js` 14b). **QA-4 done**: health thresholds at their exact lines (`stress.js` 7b). **QA-6 done** as a pin of today's behaviour (every Gmail failure is FAILED and the lead Blocked; no automatic retry, owner's call), and it fixed the invalid_grant reconnect hint (`transport.test.js`). **QA-13 done**: public page edge cases over HTTP (`assets.test.js`). **QA-5 done**: restart mid-send (`transport.test.js`); status of the rest in `qa.md` | `docs/audit/qa.md` |
| 16 | Remaining Companies/People/Search/Research screens are sample-only (now labelled) | UI-2 |
| 17 | **Done:** `POST /v1/campaigns/:id/resume` (reason, eligibility, mailbox decision for ambiguous attempts). Was: **NeedsReview / Blocked leads cannot be resumed.** There is no route or UI, and re-enrol is refused. Enrolling while disarmed strands every lead (SQL only). Needs an audited "resume after review" route | FIX-3 (review of fixes) |
| 18 | ~~Overlapping runs raise a false critical `send_needs_review` and leave a stale `exit_reason` on an active lead~~ **Done** in one process: the loser returns `in_flight` with no alert, and advancing a lead clears `exit_reason`. A cross-process overlap still raises the alert (it is genuinely ambiguous); alerts are never auto-resolved | FIX-2 |
| 19 | ~~CSRF compares Host case-sensitively (`LOCALHOST` refused); Host is not validated against DNS rebinding in no-password mode~~ **Done**: Host and Origin are compared through the URL parser (case, default port). DNS rebinding was already fixed (`isLoopbackHost`; `api.test.js` "a rebound Host cannot use the loopback fallback") | FIX-8 |
| 20 | ~~Concurrent calendar bookings send two invites~~ **Done**: reservation row | FIX-16 |
| 21 | ~~A reply-poll job that ends DONE is never revived by `ensurePolling`~~ **Done**: it is queued again as a recurring job (a job stuck RUNNING, IND-3, is still open) | IND-14 |
| 22 | ~~`npm run seed` wipes the suppression list of whatever DB `DRD_DB_PATH` points at~~ **Done**: the seed refuses any database that is not demo or empty, and wipes and fills in one transaction | review of fixes |

## External requirements and pilot prerequisites

These are not code.

1. A dedicated Workspace mailbox (not the primary), with **SPF, DKIM and DMARC** on the sending domain (`docs/CAMPAIGN-SETUP.md`).
2. OAuth client and refresh token for that mailbox, with scopes `gmail.compose` (drafts) and `gmail.readonly` (reply polling); `gmail.settings.basic` for the send-as check.
   - Environment variables: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GMAIL_REFRESH_<NAME>`; `DRD_PUBLIC_URL` (https), `DRD_ADMIN_PASSWORD`, `DRD_SESSION_SECRET`, `DRD_PUBLIC=1`.
3. Sender identity (legal name, mailing address, contact) set on the org.
4. A real list of about 30 with consent provenance, imported with zero rejections.
5. **Clearance from external legal counsel and the CPA**, recorded in the system. Arming refuses without it.
6. Exactly **one** server instance; a backup of the SQLite file before arming. Restore is `npm run restore -- <file>` (stress-test finding 3; practised on a throwaway copy on 2026-12-21; practise it once on the pilot host too).
7. The owner's decisions on A1 to A8.
8. Run in **draft mode only**, and read every draft and every personal page before sending.
