# Pilot readiness audit

**Date:** 2026-11-20 · **Branch:** written on `pilot-readiness/2026-11-19` (built on `b6f554a`). That branch was later pushed, fast-forwarded into `student-build/phase1-safe-parallel` and deleted; the work lives on `student-build/phase1-safe-parallel`
**Verdict:** **READY FOR INTERNAL TESTING. NOT READY FOR A CONTROLLED PILOT** until the gates in §5 are met. Reasons in §1.
**Update (later on 20 November):** A1–A3 are approved and done. Also done since: resume stopped leads, hot-reply flags, campaign numbers from the send log, reply paging, revocable sessions, CSP, the login throttle behind a proxy, the booking race, backups, deploy and Docker fixes, the `server.js` split. **930 checks, 0 failed**, and CI is green on GitHub. The verdict is unchanged: the remaining blockers are the real-account test, legal/CPA clearance, and decisions A4–A8.

How this was done:
- **Baseline:** sandbox and suites; `docs/AGENT-WORKLOG.md`.
- **Seven parallel read-only audits:** `docs/audit/*.md`.
- **Fixes:** each Critical and High item re-verified by the main agent, then fixed test-first with a revert check (`docs/PILOT-READINESS-ROADMAP.md`).
- **Review:** the built-in security review of the diff (no high-confidence findings), a code review, and an independent adversarial review of the fixes (`docs/audit/independent-review-of-fixes.md`).

Nothing was sent, and no Gmail, Calendar or AI call was made. All runs used `scripts/sandbox.sh`.

## 1. Status in one paragraph

The send gate itself is sound and fails closed. Every audit agreed on that, and the invariants hold through it: no demo rows, no send without consent, nothing while disarmed, org-wide suppression. The serious problems were **around** the gate, and the worst of them are now fixed and tested:

- one-click unsubscribe returned 400;
- a legacy route faked sends;
- calendar invites bypassed the gate;
- the same step could be sent twice in five reproduced ways;
- a stalled HTTP response froze the runner, stopping sends and opt-out polling;
- plain-language opt-outs were missed;
- internal sales notes reached the prospect page;
- the UI presented sample data and simulated actions as real.

What still stops a pilot is mostly outside engineering's hands: mailbox and DNS, the real list, legal and CPA clearance. Three engineering items needed the owner's approval because they touch frozen files or readiness semantics. **All three were approved and are done** (`7054c6c`, `4e81259`):

| # | Item |
|---|---|
| A1 | the durable duplicate-send index |
| A2 | `busy_timeout` |
| A3 | a way to resolve alerts, without which one critical alert blocks re-arming forever |

Passing tests is not readiness. The real Gmail path has never run against a real Google account.

## 2. Architecture (short)

- One Node 22 process: an HTTP API plus a static vanilla-JS client, `node:sqlite` in WAL mode, and an in-process durable job runner (leases, idempotency keys, recurring jobs).
- Sending goes only through `sequences.runStep → sending.send` (the frozen gate) → transport (`dryrun`, `gmail-draft`, `gmail-send`).
- Replies are polled per Gmail mailbox (`replies.poll`). Calendar booking calls Google Calendar.
- Deploy targets: Fly.io (single machine plus volume), systemd + Caddy, cloudflared.

Full map: `docs/audit/architect.md`. Sending pathway diagram: `docs/SECURITY-REVIEW.md`.

## 3. Findings by area: verified and remediated

| Area | ID | Finding (verified by) | Severity | Status |
|---|---|---|---|---|
| Sending integrity | P0.1 | Legacy bulk send: disarmed + 3 demo contacts with no consent → `200 {"sent":3}`, leads Contacted, billed, 0 `sends` rows (main agent repro) | High | Fixed `929d20d` |
| Sending integrity | BE-1..6, IND-1/2/7 | Same step sent twice: revive, manual job, drain overlap, crash, Blocked lead (backend + independent repros; main agent tests showed `wire=2`) | Critical | Fixed in-process `87d19b0`, `77dda5e`; cross-process **A1/A2** |
| Sending integrity | SEC-2/IND-6 | Calendar invite with no armed, consent or suppression check (code read + test) | High | Fixed `093c933` |
| CASL | IND-5 | RFC 8058 one-click POST → 400 invalid_json, nobody suppressed (test repro) | Critical | Fixed `4803121` |
| CASL | AI-7 | "Please remove my address from your list" → Neutral, not suppressed (test repro) | High | Fixed `0ab9d3d` |
| CASL | IND-8, H7a | Mixed-case manual suppression matched nobody; recipient opt-outs deletable (test repro) | High | Fixed `670d6f6` |
| Reliability | IND-3 | Stalled response hung the send; the runner then blocks every tick (test repro: pending after 3 s) | High | Fixed `154c49a` |
| Reliability | BE-13/UI-1 | Fresh DB: every authed route 401, so a silent demo UI (test repro) | Critical (UX) | Fixed `c3b928d` |
| Security | SEC-6 | `credential_env` could name any variable; its value was posted to Google | Medium | Fixed `77dda5e` |
| Security | SEC-4 | CSRF: foreign Origin and text/plain body accepted (test repro: 201) | Medium | Fixed `2d9b951` |
| Security | SEC-8/10 | Tokens in logs; `e.message` returned (log-capture test) | Low | Fixed `1b835e2` |
| Security | SEC-9 | CSV formula injection (browser test) | Low | Fixed `242378b` |
| Security | IND-10 | `daily_cap:"abc"` meant no cap | Medium | Fixed `77dda5e` |
| AI | AI-4 | The page brief carried "Treat as a nurture-tier account…" and could be approved unchanged (test repro) | Critical (prospect-facing) | Fixed `c78f13e` |
| UI | UI-2/3/5 | "Live backend" over sample data; success toasts for unsaved actions; "Reply sent" with nothing emailed (browser) | Critical / High | Fixed `08dec12` (labelling) |
| Tests | QA-1 | UI suite inherited `DRD_ADMIN_PASSWORD` (timed out); a skip passed as green | High | Fixed `56873bc` |
| Tests | P1.10 | No CI | Medium | Added `97cde7b`; green on GitHub (server, UI and container jobs) |

## 4. Open findings that matter for the pilot

The full list is in the roadmap. The ones that matter most:

| ID | Finding | Severity | Needs |
|---|---|---|---|
| A3 / ARCH-5 | One critical alert blocked arming forever | High (operational) | **Done** `4e81259`: resolve with a reason |
| A4 / BE-10 | The bounce brake has no input (`settle()` is never called), so no auto-pause and no bounce suppression | High | Owner approval; meanwhile watch bounces by hand |
| ARCH-1 / BE-7 | Lifecycle traps: enrol before Active, or while disarmed, strands leads; pausing strands follow-ups | High (functional) | **Mitigated** `9398d95`: stranded leads can be resumed. Still use the order **arm → Active → enrol** |
| ARCH-3 | Intent-name mismatch, so hot replies were never flagged | Medium | **Fixed** `2f8b240` |
| AI-3 | Research and email generation 500 on imported companies | Medium | Engineering (not on the pilot's send path) |
| SEC-1 | No tenant isolation | High once a second org exists | Keep a single tenant |
| SEC-7 | Login lockout was global behind a proxy | Medium | **Fixed** `bd402a6` (`DRD_TRUSTED_PROXY_HEADER`) |
| UI-4 | Brand dropped on hydrate | High (UX) | Engineering |

## 5. Controlled-pilot checklist

This is the output of the `engineering:deploy-checklist` skill, adapted to this pilot.

**Pilot:** a single Fly.io instance, SQLite on a volume, Gmail **draft mode only**, about 30 consented contacts.

### Go / no-go gates (all must be true)
- [ ] Andre has reviewed the frozen-file commits (`71a1360`, `10a4272`, `7054c6c`), and the owner has decided on A4–A8 in the roadmap (A1–A3 are done).
- [ ] CI is green on GitHub for the commit being deployed, including `test:ui:required` and the container job.
- [ ] **Clearance recorded from external legal counsel and the CPA.** Arming refuses without it.
- [ ] Sender identity set (legal name, mailing address, contact). `DRD_PUBLIC_URL` is https and serves `/u/`.
- [ ] Dedicated outreach mailbox; SPF, DKIM and DMARC verified; readiness `email_authentication` is green **without** `skip_dns`.
- [ ] Mailbox created as `gmail-draft` with `credential_env=GMAIL_REFRESH_<NAME>`. `transport_available` and `sender_send_as` are green.
- [ ] Real list imported with **zero** rejections; every contact has consent evidence; no demo rows (`no_demo_data` green).
- [ ] Exactly one instance (`fly scale count 1`). A1 and A2 are in place, but each Fly machine has its own volume, so two machines means two databases.
- [ ] Backup taken and verified with `npm run backup` (see `deploy/DEPLOY.md`), and the restore practised on a copy.

### Deploy
- [ ] Deploy and confirm `/v1/health` is 200 with `provider` as expected.
- [ ] Sign in; confirm **one UI write succeeds** (for example, add then remove a manual suppression). This proves the CSRF Origin/Host check works behind the proxy.
- [ ] Readiness: every blocking check green. Record the output.
- [ ] Arm → set the campaign Active → enrol (this order; see ARCH-1).

### Verify by hand
- [ ] Every Gmail draft is read before anyone sends it. Every personal page is written by a person; the WRITE THIS marker blocks approval otherwise.
- [ ] Send one real one-click unsubscribe from a test inbox you own: the suppression appears, and the next step is skipped as `suppressed`.
- [ ] A test reply "please remove my address" is ingested by polling within about 5 minutes and suppresses.
- [ ] `/v1/alerts` is reviewed daily. Bounces are checked in the mailbox and suppressed by hand (A4).

### Rollback / stop triggers
- Any `send_needs_review`, `send_failed` or `reply_ingest_failed` critical alert → **disarm** and investigate before anything else.
- Any duplicate draft or send for the same contact and step → disarm; inspect `sends`.
- Any message to a suppressed or unconsented address → disarm, preserve the DB, escalate (possible CASL issue).
- Bounce rate over 2% or any complaint → disarm.
- Rollback = **disarm** (`POST /v1/readiness/arm {"armed":false}`). Drafts don't deliver until a person sends them. Restore the DB from the pre-pilot backup only if data is corrupted.

## 6. Compliance-sensitive areas (for human and legal review; no conclusions drawn)

| Area | What exists | Open question for counsel or owner |
|---|---|---|
| CASL consent basis | Per contact × brand evidence; implied-publication basis needs URL, screenshot, role relevance, no-solicitation check | Whether `implied_publication` covers each list source |
| Unsubscribe | Link + RFC 8058 one-click (now working); org-wide; acted on at once | Processing time and record-keeping obligations |
| Sender identification | Footer with legal name and mailing address; readiness blocks without it | Wording per brand |
| Brandless consent (A6) | A campaign with no brand accepts any brand's consent | Whether that is acceptable |
| Privacy / retention | Message bodies, replies and research kept forever (SEC-14) | Retention period and an erasure path |
| Personal pages | Page-load count and time recorded; AI disclosure text says "from public information" (AI-13, inaccurate) | Disclosure wording; privacy policy mention |
| External AI provider | None used unless `ANTHROPIC_API_KEY` is set; then prospect data is sent to the provider | Data-processing terms before enabling |
| Video personalization | Only self-hosted, human-recorded files on allowlisted hosts | Consent for any AI likeness (not built) |
| Over-suppression (A7) | Quoted footer can mark an interested reply as an opt-out | Accept, or fix |
