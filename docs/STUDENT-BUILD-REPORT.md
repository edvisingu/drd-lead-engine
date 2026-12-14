# Student build report: audit, research and first build-out

**Branch:** `student-build/phase1-safe-parallel`
**Started:** 19 November 2026
**Scope agreed with the team:** Phase 1 fixes, plus the parts of Phase 3 that never send anything (research memory, job queue view, reviewed personal pages). Teammate integrations are parked for now. Dr. D's video approach: **one human-recorded video per segment**, with AI used only for the written brief around it.
**Updated:** 19 November 2026, after a second pass. The second pass reran the audit by executing the code, then fixed what it confirmed. That work is in §3.3 and §4.7 to §4.12.
**Status of sending:** still **NOT ACTIVATED**. Nothing on this branch arms, sends, or loosens a gate. Every change in the second pass refuses more, records more, or only reads mail.
**Third pass (20 November):** a pilot-readiness pass by seven parallel audits, then test-first fixes. See §4.13 and `docs/PILOT-READINESS-AUDIT.md`.
**Frozen files:** the second pass changed `sending.js` and `readiness.js`, and the third pass changed `db.js` and `sending.js` for the duplicate-send index (approved by the owner, `7054c6c`). Each change was approved explicitly in the session that made it, **but not yet by Andre**. Commits `71a1360` and `10a4272` need his review before anything is armed (§7, C12).

This report covers what was found, what was changed and why, what the research says about AI-personalised video, how to use the new pieces, and every concern that needs a human decision.

---

## 1. Summary

| | |
|---|---|
| Frozen files touched | First pass: **none**. Second pass: **`sending.js` and `readiness.js`**, approved in the session and **awaiting Andre's review** (C12). `consent.js` and `db.js` are untouched. |
| Test suites | 14 (was 11). New: `assets.test.js` (first pass), `transport.test.js` (second), `ops.test.js` (third). |
| Checks passing | **930, 0 failed** after the third pass (750 after the second), on Linux / Node 22.23.5, with the UI suite running in required mode (25 checks). CI on GitHub runs the same suites plus a container build. The first pass measured 625 on Windows / Node 26 with the UI suite skipped. The handoff's "548" is out of date. |
| Mutation-tested | Yes. Each new rule in both passes was broken deliberately, the suite went red, and the change was reverted. The second pass broke 31 rules and caught all 31; three tests had to be strengthened first (§4.12). |
| Can it send more than before? | No. Every change delays a send, blocks a send, records a failure that used to be hidden, only reads mail, or does not touch sending. The reasoning for each is in §4. |

What changed, in one line each:

1. `npm run verify` now works on Windows (it failed before running a single check).
2. An out-of-office reply now actually postpones the next step until the person is back. Before, it logged a note and emailed them anyway.
3. A test that would have gone red on 1 December 2026 for no real reason now uses a relative date.
4. Deep research has a per-account memory: reused while fresh, refreshed on request, built on rather than restarted.
5. New **personal pages**: one reviewed web page per prospect, reached from a single `{{asset_link}}` in a plain-text email. It holds the brief, Dr. D's segment video and a booking link.
6. Two new screens: **Job queue** and **Personal pages** (the review queue).

Second pass:

7. Gmail drafts and sends are now **awaited**. Before, every Gmail draft was recorded as FAILED, its reply could never be matched, the lead advanced anyway, and a network error crashed the server (§4.7).
8. **One bad request can no longer stop the server**, whether a malformed cookie or a client dropping mid-upload (§4.8).
9. **An opt-out written in a reply can no longer be lost** to a failure partway through processing (§4.9).
10. **Readiness now checks the mailbox setup that actually sends**, and a mistyped provider no longer silently acts as dry-run (§4.10).
11. **Reply polling runs on its own**, survives outages, and cannot be told to read an arbitrary secret (§4.11).
12. **Password guessing is throttled**, and request sizes and job schedules are bounded (§4.12).

---

## 2. When and how this was done

| Commit | What and why |
|---|---|
| `29ae177` | Windows-portable npm scripts; out-of-office deferral; fixed date time-bomb in `replies.test.js` |
| `2ae368d` | Research memory per account |
| `e7ed326` | Personal asset pages and `{{asset_link}}` |
| `be874c3` | Job queue and Personal pages screens; brand check before paid research |
| `7a57b3d` | The report (first version) |
| `71a1360` | Second pass: await async transports in the sending gate (**frozen `sending.js`**) |
| `4cddc5e` | Second pass: one bad request cannot end the server process |
| `564128d` | Second pass: never lose an opt-out found in a reply |
| `10a4272` | Second pass: readiness checks the setup that actually sends (**frozen `readiness.js`, `sending.js`**) |
| `8afd78c` | Second pass: schedule reply polling and keep it alive through outages |
| `b8f28c3` | Second pass: throttle password guessing, cap request sizes, bound job schedules |
| *(this update)* | The report and the other docs brought up to date |

Method, in order: read the handoff → ran every suite before touching anything → independent code audit → web research on personalised video, deliverability and Canadian law → agreed scope with the team → built in small commits, each with tests that fail without the change → mutation-tested the new rules → exercised the UI in a real browser against a seeded local server → independent code review of the branch.

Second pass, in order: a separate read-only audit of `f729561` (eight reviewers: architecture, security, silent failures, tests, database, accessibility, JavaScript, system map), which ran nothing → reran every suite on the current branch → reproduced the audit's most serious claims by **executing** them (§3.3) → asked the session owner, one decision at a time, whether to fix, escalate or park each one → fixed in the order chosen, one commit per finding, each with tests that fail without it, a full `npm run verify` before every commit, and mutation testing of every new rule.

---

## 3. Audit findings

### 3.1 What is in good shape

- The single sending gate is real. Consent, suppression, caps, identification and the CASL footer all live in `sending.send()` and every path that actually delivers mail goes through it.
- The durable job runner (leases, idempotency keys, bounded retries, DEAD state with alerts) is solid.
- Reply ingestion distinguishes auto-replies, suppresses opt-outs found in reply text, and raises hot-reply alerts.
- Static file serving is an allowlist, so the database and dev token cannot be fetched over HTTP.

### 3.2 Problems found

| # | Finding | Severity | What was done |
|---|---|---|---|
| A1 | `npm run verify` used `NODE_NO_WARNINGS=1 node …`, which is POSIX-only. On Windows it failed before running anything, which blocks Phase 1, task 1 for anyone on Windows. | High (blocks onboarding) | **Fixed.** `node --no-warnings`; the seed script reads `DRD_DEMO=1` from `server/data/demo.env` via `--env-file`. |
| A2 | The UI flow suite prints `SKIP: playwright-core not installed` and exits 0, so it counts as a pass. The handoff's "548 checks pass" claim therefore depends on the machine. | Medium | **Not changed**: making it fail would block everyone without Playwright. Flagged for a decision (§7, C7). |
| A3 | An out-of-office reply with a return date queued a `campaign.followup` job whose handler only wrote an audit row ("placeholder until sequence steps are built"). Meanwhile the lead's **next step still fired on its original schedule**, into an empty inbox. The Inbox screen told the operator the thread was "auto-snoozed". | Medium (embarrassing send, false UI) | **Fixed**: deferral only, never an extra send. See §4.2. |
| A4 | `replies.test.js` hard-coded `2026-12-01` as a *future* return date. From that day the parser (correctly) returns null and the suite goes red. | Medium (false red in 12 days) | **Fixed**: date is now relative to today. |
| A5 | Deep research regenerated from scratch and billed 4 credits on every call. `research_reports` was written but never read. | Medium (cost, lost context) | **Fixed**: §4.3. |
| A6 | `POST /v1/campaigns/:id/send` is a leftover from the prototype. It never calls a transport, so nothing is emailed, but it marks leads `Contacted`, writes `Sent` conversations, increments `campaigns.sent` and bills credits **without any consent check**. `runStep` increments the same `campaigns.sent` counter, so the two can be confused on dashboards. | Medium (misleading data) | **Not changed.** It sits next to sending, so it is escalated (§7, C3). |
| A7 | The handoff says five brands; `client/data.js` defines **six** (DRDverse is the roll-up). | Low | Noted for Phase 2's `tenant.json`. |
| A8 | Deterministic copy in `client/engine.js` is EdVisingU-flavoured. A draft for a soccer club pitched "the focused training cohort offer" and "hiring revenue leaders". | Medium (copy quality) | Not changed. This is exactly why personal pages require human approval. Phase 2's vocabulary neutralisation should cover it. |
| A9 | The default model name `claude-opus-5` in `server/intel/ai.js` is hard-coded. If the account does not have it, every AI call silently falls back to deterministic output (the `_fallback` field records why). | Low | Noted. Set `DRD_MODEL` explicitly in deployment. |
| A10 | The server's access log prints the request path, which includes the `/u/<token>` and now `/p/<token>` secrets. | Low | Noted (§7, C9). Same as existing behaviour for `/u/`. |

### 3.3 Second pass: confirmed by running the code

The first audit read the code but did not run it against these paths. The second pass ran each claim below before fixing it. Every suite was green throughout: **none of these was visible to the existing tests**, because every test used the synchronous dry-run transport and no test drove the server with malformed input.

| # | Finding | Severity | How it was confirmed | What was done |
|---|---|---|---|---|
| B1 | `sending.send()` did not `await` the transport, and the Gmail transport is async. A Gmail draft that **was** created was recorded `FAILED "unknown"` with no thread id or Message-ID, so a reply to it could never be matched. The lead still advanced and step 2 was queued. In send mode, real mail was invisible to the daily cap, the minimum gap and the bounce brake. | Critical (blocks Phase 1 tasks 5 and 6) | A script drove a Gmail-shaped async transport through the real `runStep` and `sending.send` | **Fixed**, §4.7 |
| B2 | A network error in the Gmail transport became an unhandled Promise rejection, which **exits the process** on Node 22. | Critical | Ran it: exit code 1 | **Fixed**, §4.7 |
| B3 | One unauthenticated request with `Cookie: drd_session=%` crashed the server. A client dropping its connection mid-POST also crashed it, including on the public `/u/` route. | High | Started a server and sent both; it stopped answering | **Fixed**, §4.8 |
| B4 | Reply ingestion wrote its "already ingested" marker **before** suppressing the sender, with no transaction, and the suppression insert swallowed every error. A failure in between meant the opt-out was never honoured, because the next poll skipped the message. A contact stored with capital letters stayed unsuppressed, because replies are lowercased and suppression matching is exact. | High (CASL) | Forced failures with temporary SQLite triggers in tests | **Fixed**, §4.9 |
| B5 | Readiness and sending disagreed about Gmail mailboxes. The send-as check looked for provider `google`, which no transport uses, so it never ran for the documented `gmail-draft` setup. Sending ignored the mailbox's `credential_env`. An unregistered provider name silently fell back to dry-run: recorded `SENT`, leads advanced, nothing delivered. | High | Read the code, then tested each case | **Fixed**, §4.10 |
| B6 | Nothing scheduled reply polling, so replies were read only on demand. A recurring job died for good after five transient failures. `POST /v1/replies/poll` and `POST /v1/jobs` let a caller name any environment variable to be read and sent to Google as a refresh token. | High | Read the code; tests over real HTTP | **Fixed**, §4.11 |
| B7 | Login had no throttle, because the rate limiter only covered signed-in callers. Request bodies had no size limit, including on public routes. `POST /v1/jobs` accepted a 1 ms repeat. | High | Tests over real HTTP | **Fixed**, §4.12 |

Still open from the second-pass audit, not fixed (each needs a decision or is lower priority):

- **No duplicate-send key in the data.** Nothing stops the same (campaign, contact, step) being sent twice if a process dies between the send and the lead update. The fix belongs in frozen `sending.js` or `db.js`.
- **The UI shows sample data and fake controls as live.** In backend mode "Run agent cycle", "Create key" and several settings are simulated, while the top bar says "Live backend".
- **Calendar booking emails an invite** (`sendUpdates=all`) without the suppression and consent checks the send gate applies (reported by a reviewer, not yet verified).
- **Suppression handling in frozen files:** any suppression, including an unsubscribe, can be deleted with one call; manual entries are matched case-sensitively.
- **The bounce brake is inert**, because nothing calls `settle()` outside tests.
- **An empty database cannot be used** without seeding and purging, and the purge deletes send evidence without a backup step.
- Lower: no `busy_timeout` on SQLite; daily-cap day boundary on DST days; no CSRF Origin check; no CSP while the client uses `innerHTML`; CSV formula injection on export; accessibility (keyboard access to rows, drawer focus, contrast of two colour tokens).

---

## 4. What was built or fixed, and why each is safe

The handoff's boundary: *nothing you build may cause a message to be sent that the current system would have refused.* Each item below states how it stays inside that line.

### 4.1 Windows-portable scripts

- **Why:** Phase 1, task 1 is "all suites must pass on your machine before you change anything". On Windows they could not run.
- **What:** `package.json` scripts use `node --no-warnings`; `npm run seed` uses `--env-file=server/data/demo.env` (contains only `DRD_DEMO=1`, which unlocks generating *sample* data that is unsendable by design).
- **Safety:** no runtime behaviour change. `demo.env` is not in the static allowlist so it cannot be served.

### 4.2 Out-of-office actually defers

- **Why:** finding A3.
- **What:** `runStep` in [server/sending/sequences.js](../server/sending/sequences.js) checks for a queued `campaign.followup` marker for the same contact and campaign whose time is still in the future. If one exists, the step is re-queued for that time and nothing is sent. The marker's handler moved from `server.js` into `sequences.registerJobs` and still sends nothing.
- **Why not just make the follow-up handler run the step?** Because `runStep` relies on the job's idempotency key, not on the `sends` table, to stop a step going twice. Running the step from the marker *and* from the lead's own job would send it twice. That is the kind of change that looks like finishing a placeholder and would have broken rule 3.
- **Safety:** it can only delay a send. Exit checks (reply, meeting, suppression) still run first.
- **Tests:** a new end-to-end case: step 1 sends → real out-of-office reply ingested → step 2 comes due while away and does **not** send → it is re-queued after the return date → after return it sends **exactly once**. With the deferral disabled, 3 checks fail.

### 4.3 Research memory per account (Phase 3, item 4)

- **Why:** finding A5, and the handoff calls it "the clearest gap against the better tools in the category".
- **What:** [server/intel/research-memory.js](../server/intel/research-memory.js), wired into `POST /v1/research`:
  - a report younger than 30 days (or `max_age_days`) is returned with `cached: true` and **no credits charged**;
  - `refresh: true` regenerates, and passes the previous conclusions to the model with an instruction to keep what still holds and say what changed;
  - `GET /v1/companies/:id/research` lists the history with conclusions and dates;
  - `POST /v1/emails/generate` uses the remembered report.
- **Safety:** read-side only. It does not decide who may be contacted.
- **Tests:** 7 new checks in `server/test/api.test.js`.

### 4.4 Personal pages and `{{asset_link}}`

This is the integration point for the video and AI-personalisation ideas. It is built to the shape the research converged on (§5).

**How it flows**

```
contact with live consent for brand X
  → "Draft from research" uses remembered research to write a brief   (draft)
  → operator edits, adds Dr. D's segment video URL and booking link   (draft)
  → named reviewer clicks "I have read this. Approve"                  (approved)
  → {{asset_link}} now resolves to https://<our domain>/p/<token>
  → the sequence step renders, and goes through the normal gate
  → prospect opens the link: brief, video, "Pick a time", sender identity, opt-out
```

**The rules** (all in [server/sending/assets.js](../server/sending/assets.js)):

1. **Draft until a named person approves.** An approval needs a reviewer name; it is stored with the time. Any edit to an approved page sends it back to draft.
2. **`{{asset_link}}` only resolves for an approved, unexpired page for that brand, for a contact who could still be emailed.** Otherwise it is undefined, and an unresolved merge field is already a hard stop in `sequences.js`. So a template using it **can only send less**: enrolment refuses the contact, and a step that comes due after the page was edited, withdrawn or expired is blocked with a recorded reason.
3. **The page re-checks every time it loads.** A contact who unsubscribed, was suppressed, or lost consent gets "This page is no longer available". No brief, no video.
4. **The opt-out on the page is the same org-wide unsubscribe** as the email's (`/u/<token>`), and the page shows the same sender identification as the CASL footer. If identification is missing, the page is not shown at all.
5. **Video is self-hosted and human-recorded.** Only `https` `.mp4`/`.webm` URLs on our own public host or hosts listed in `DRD_VIDEO_HOSTS`, played in a plain `<video>` element. No YouTube/Vimeo/Loom embed, no avatar, no voice clone.
6. **Minimal measurement.** A page-load count and last-loaded time. Nothing about the visitor. Shown in the UI as an *upper bound*, because mail-security scanners open links too.
7. **The page cannot run script.** The response carries a CSP with `default-src 'none'`, `noindex`, and `no-referrer`. The brief is HTML-escaped.
8. **AI assistance is disclosed** on the page when the research behind the draft came from a model.
9. **Pages expire** (90 days by default, 1–365 configurable) and can be withdrawn at any time.

**API**

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/v1/assets?status=&contact_id=` | List pages, plus the allowed video hosts |
| `POST` | `/v1/assets` | Create a draft. Omit `headline`/`brief` to draft from research. `brand_id` required. |
| `POST` | `/v1/assets/:id` | Edit (returns it to draft) |
| `POST` | `/v1/assets/:id/approve` | `{ "reviewer": "Name" }` |
| `POST` | `/v1/assets/:id/revoke` | `{ "reason": "…" }` |
| `GET` | `/p/:token` | The public page (no session) |

**Tests:** `server/test/assets.test.js`, 42 checks, including over real HTTP. Two mutations were run: letting drafts resolve (8 checks fail), and skipping the suppression re-check on page load (2 fail).

**Why the table is not in `db.js`:** `db.js` is frozen. `assets.js` creates its own `personal_assets` table with `CREATE TABLE IF NOT EXISTS`. This touches no existing table, trigger or migration, but it *is* a schema addition to the same database, so it is raised for a decision (§7, C1).

### 4.5 Job queue screen (Phase 3, item 1)

- **Why:** overdue, stalled and dead counts were computed but only visible as a small card on Go live.
- **What:** an Operations → **Job queue** screen with a health banner that names the actual cause, counts, dead jobs grouped by kind with the last error, the 100 most recent jobs, and a **Retry** button on dead jobs.
- **Safety:** Retry calls the existing `/v1/jobs/:id/revive`. A revived send step goes back through `runStep` and the gate, so it cannot send anything the gate refuses. The button's tooltip says to fix the cause first.

### 4.6 Personal pages screen

The review queue for §4.4: draft from research, edit headline, brief, video and booking link inline, approve with your name, withdraw with a reason. Verified in a browser against a seeded local server, including the public page a prospect would see.

### 4.7 Async transports are awaited (B1, B2) — commit `71a1360`, frozen `sending.js`

- **Why:** without it, the first draft-mode campaign records every draft as a failure, cannot match any reply, sends step 2 to people who never received step 1, and can be crashed by one network error.
- **What:**
  - `sending.send()` is `async` and awaits the transport. A rejected Promise is caught and recorded `FAILED` with its real error, for example `gmail_403: Insufficient Permission`.
  - **In-flight sends count.** `QUEUED` rows now count towards the daily cap and the minimum gap. Once `send()` yields, two overlapping sends (the background runner plus a manual `POST /v1/jobs/drain`) could otherwise both pass a cap with one slot left.
  - `runStep` awaits `send()`. A `FAILED` send no longer advances the lead: it is marked `Blocked` with `exit_reason='send_failed'`, step 2 is not queued, and `campaigns.sent` does not move. It is **not retried automatically**, because Gmail can return an error after it accepted the message, and a blind retry would send it twice. A `send_failed` alert tells a person.
- **Safety:** the gate decides exactly as before for every contact. Counting in-flight mail can only refuse more.
- **Visible effect:** the mailbox list's "sent today" now includes messages in flight.
- **Tests:** new suite `server/test/transport.test.js` runs the **real** `transports/gmail.js` through the gate with `node:https` stubbed, so nothing leaves the machine. Four mutations (no await; cap ignores in-flight; gap ignores in-flight; FAILED advances the lead) each turn it red. The existing stress test that sends 20 messages at once against a cap of 5 now really interleaves, and still holds.

### 4.8 One bad request cannot end the server (B3) — commit `4cddc5e`

- **What:** an unreadable cookie value now means "not signed in". The request handler is wrapped, so anything it throws outside its own `try` answers a bare 500 (or drops the socket if headers were sent) and is logged, instead of ending the process.
- **Tests:** `exposure.test.js` runs the server in-process, so a regression kills the suite. It covers three malformed cookies, a public route, and a client aborting mid-body.

### 4.9 An opt-out in a reply is never lost (B4) — commit `564128d`

- **What:** `ingestOne` now works in two phases.
  - **Phase 1** writes the marker and the opt-out (suppression, consent revoke, audit row) together, or neither. On failure it throws and the next poll retries the message. Only "already suppressed" (a UNIQUE violation) is ignored.
  - **Phase 2** does the inbox bookkeeping (out-of-office, conversation, hot-reply alert, counters). A failure there is rolled back on its own and raises `reply_ingest_partial`. It cannot undo phase 1.
  - When a reply matches a send, the contact's **stored** address is suppressed as well, so letter case cannot leave them emailable. Consent was already revoked for that contact, so this suppresses no one new.
  - `poll()` handles each message on its own. Failures are reported by stage, raise a critical `reply_ingest_failed` alert, and are retried next poll.
- **Safety:** frozen `consent.js` is untouched. Every change suppresses more or reports more.

### 4.10 Readiness checks the setup that actually sends (B5) — commit `10a4272`, frozen `readiness.js`, `sending.js`

- **What:**
  - Send-as verification runs for `gmail-draft` and `gmail-send`.
  - `send()` passes the mailbox's `credential_env` to the transport, so each mailbox sends from the Google account readiness checked. Before, everything went through `GMAIL_REFRESH_TOKEN`, where Gmail silently rewrites an unowned From.
  - A mailbox whose provider has no registered transport is skipped. If none is usable, the send is skipped as `transport_unavailable` with a critical alert. Sequences treat that as transient, like `no_active_mailbox`, so leads wait for the setup to be fixed rather than being blocked.
  - Readiness gains a **blocking** `transport_available` check, and counts only registered transports as real.
- **Safety:** refuses more, never less.
- **Practical consequence:** `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` must be set **before the server starts**. Otherwise the Gmail transports are not registered and readiness blocks (see `docs/CAMPAIGN-SETUP.md`).

### 4.11 Reply polling is scheduled (B6) — commit `8afd78c`

- **What:**
  - One recurring `replies.poll` job runs per Gmail mailbox that is not Disabled. Paused mailboxes are still read, because opt-outs must be honoured.
  - The job is created at server start and when a mailbox is added. Creation is idempotent, and a job that died is revived.
  - The interval is `DRD_REPLY_POLL_MS`: default 5 minutes, minimum 1.
  - The payload is only `{mailboxId}`, and credentials come from that mailbox's `credential_env`. The HTTP route and the job handler drop any caller-supplied `credentialEnv`.
  - In `runner.js`, a recurring job that exhausts its retries on transient errors re-arms at its normal interval and raises `job_repeating_failing`. Permanent errors still go to DEAD. One-off jobs are unchanged.
- **Safety:** reading mail sends nothing, so polling runs whether or not sending is armed. That matters in draft mode, where a person sends the drafts by hand.
- **Checked on the real server:** one job, every 5 minutes, and no duplicate on a second start.

### 4.12 Login throttle, request limits, job bounds (B7) — commit `b8f28c3`

- **What:**
  - **Failed logins** are limited to 10 per client address and 50 across all clients per 15 minutes. While locked, the answer is 429 with `Retry-After`, and **the password is not checked at all**. The trade-off: an attacker can lock the operator out for up to 15 minutes.
  - **Request bodies** are capped at 64 KB on public routes and 5 MB elsewhere (raise with `DRD_MAX_BODY_BYTES` for large CSV imports). The cap is counted while streaming, so a body with no declared length is held to it too. Over the limit: 413, and the connection closes.
  - **`POST /v1/jobs`** requires `repeat_every_ms` ≥ 60000 and `max_attempts` between 1 and 20.
- **Test-quality note:** in this pass, two mutations (reply-polling injection) first survived because the tests sent a mailbox id alongside the injected variable name. A third (body cap) made the suite hang instead of fail, because a test socket stayed open. All three tests were strengthened until the mutation failed cleanly.

### 4.13 Third pass: pilot readiness (20 November)

Seven read-only audits ran in parallel: architecture, security, backend/DB,
QA, AI, UI, and an independent reviewer. Their reports are in `docs/audit/`.
Every Critical and High finding was reproduced before it was fixed. Each fix
landed with a test that fails without it.

| Area | Fix | Commit |
|---|---|---|
| Sending | Legacy bulk send refuses (it faked sends and billed) | `929d20d` |
| Sending | One send per step: an in-process guard, then a database unique index (approved) | `87d19b0`, `7054c6c` |
| Sending | Calendar invites pass the same checks; no double invite | `093c933`, `166c5b2` |
| CASL | One-click unsubscribe works (form and multipart) | `4803121`, `a4a4663` |
| CASL | Plain-language opt-outs honoured; manual suppressions match; recipient opt-outs undeletable | `0ab9d3d`, `670d6f6` |
| Reliability | Hard deadline on Google calls (the runner could freeze); fresh install usable | `154c49a`, `c3b928d` |
| Security | CSRF, CSP, `credential_env` allowlist, token redaction, login throttle behind a proxy, revocable sessions | `2d9b951`, `bd402a6`, `77dda5e`, `1b835e2`, `119e981` |
| Data | Campaign numbers from the send log; reply polling reads every page; verified backups | `119e981`, `7f66c15`, `7dff272` |
| Operations | Resolve alerts (approved); resume stopped leads; hot replies flagged correctly | `4e81259`, `9398d95`, `2f8b240` |
| UI | Honest live/sample labels and toasts; Resolve and Resume buttons; accessibility basics | `08dec12`, `16a4c7f` |
| Structure | `server.js` split into `server/routes/`; deploy scripts and Docker image fixed; CI | `6d05082`, `aaf6db9`, `97cde7b` |

Open items and the decisions still needed (A4–A8) are in
`docs/PILOT-READINESS-ROADMAP.md`.

---

## 5. Research: AI-personalised video and other options

The full brief was produced from web sources on 19 November 2026. Where a source could not be fetched, the claim is marked *unverified* and should be checked before anyone relies on it.

### 5.1 How the tools do it

- **The common pattern is "record once, vary per contact."** Sendspark advertises recording one video and having AI personalise it for thousands of contacts by cloning the presenter's voice to say each name, swapping in the prospect's website as the background, and personalising the thumbnail ([Sendspark pricing](https://www.sendspark.com/pricing)). Pricing at time of research: Solo US$49/mo for 100 dynamic minutes, Growth US$99 for 250 (adds custom domain and API), Team US$299 for 1,000.
- **Full AI avatars** (HeyGen, Synthesia, Tavus) generate the whole video from a script. Tavus's public plans focus on conversational video; zero data retention is listed only on Enterprise ([Tavus pricing](https://www.tavus.io/pricing)). HeyGen's pricing page did not load during research.
- **Email clients do not play video.** Every tool sends a thumbnail or GIF that links to a hosted page *(unverified, but universal in vendor documentation)*.

### 5.2 Does it work?

- Vendors claim large reply-rate lifts. **No independent study isolating video as the variable was found.**
- At ~30 contacts, no campaign can detect a lift statistically. If we test it, it is a small holdout (plain email vs. email + page), judged on replies, not opens.

### 5.3 Deliverability

- Google's sender guidelines require SPF or DKIM, TLS, and a spam rate under 0.30% for all senders; DMARC and one-click unsubscribe for bulk senders (5,000+/day) ([Google](https://support.google.com/mail/answer/81126)). At our volume the risk is complaints and reputation, not the bulk rules.
- The repository's existing research already concluded: **open tracking off by default**; vendor data suggests tracking pixels correlate with worse placement and fewer replies; a shared tracking domain ties our reputation to strangers' ([archive/reports/Smartlead feature gap analysis.md](../reports/Smartlead%20feature%20gap%20analysis.md)).
- Images, multiple links, link shorteners and third-party video domains are widely held to hurt cold email *(industry heuristic, unverified)*.
- **Conclusion:** plain text, one link, our own domain. That is what `{{asset_link}}` produces.

### 5.4 Canadian law and ethics

*Not legal advice. These are the questions to put to counsel.*

- **CASL** governs the commercial electronic message. A landing page is not itself a CEM *(unverified; CRTC guidance did not load)*. The safe course, which is what was built: keep the email's consent logic unchanged, and give the page the same identification and opt-out.
- **PIPEDA**: the ten fair information principles include consent, limiting purpose, and openness ([OPC](https://www.priv.gc.ca/en/privacy-topics/privacy-laws-in-canada/the-personal-information-protection-and-electronic-documents-act-pipeda/pipeda_brief/)). Click or page-load logging is collection of personal information and should be disclosed in the privacy policy. The page says what is recorded.
- **Using a prospect's data to generate content**: lower risk for business contact information and public company facts used consistently with why they were collected; higher if personal data is sent to third-party AI services. Check each vendor's retention and training terms.
- **AI regulation**: ISED's archived AIDA page says Canada has no AI-specific regulatory framework and points to a voluntary code for generative AI ([ISED](https://ised-isde.canada.ca/site/innovation-better-canada/en/artificial-intelligence-and-data-act)). AIDA is believed to have died with Bill C-27 at prorogation in January 2025 *(unverified)*.
- **Deceptive marketing**: the Competition Act's general misleading-representation rules apply. A synthetic "Dr. D" that implies a personal, real-time recording could mislead *(Competition Bureau guidance not retrieved)*.
- **Platform norm**: YouTube requires disclosure of realistic AI content that makes a real person appear to say something they did not ([YouTube](https://support.google.com/youtube/answer/14328491)). It is not law, but it is a sensible standard.
- **An AI avatar of Dr. D** would need his written consent to use his likeness and voice, an approved script, a visible label, and acceptance of the reputational risk of an educator "saying" things he did not say. This is why the team chose human-recorded segment videos.

### 5.5 Options ranked by value against risk

| Rank | Option | Value | Risk | Status |
|---|---|---|---|---|
| 1 | Per-account research memory | High | Low | **Built** (§4.3) |
| 2 | AI reply drafting, human sends | High | Low | Partly exists (Inbox suggested replies); not extended |
| 3 | AI-generated one-page brief per account, linked not attached | Med-high | Low | **Built** as the page brief |
| 4 | Personalised page on our own domain, with opt-out and booking | Med-high | Low-med | **Built** (§4.4) |
| 5 | Booking link on the page | Medium | Low | **Built** (any `https` booking URL) |
| 6 | Intent from our own data (replies, page loads, event sign-ups) | Medium | Low | Page-load count only; not used for scoring yet |
| 7 | **Human-recorded segment video** | Medium | Low | **Supported** (self-hosted MP4/WebM) |
| 8 | Recorded once + AI name insertion (voice clone/lip-sync) | Unproven | Medium | Not built. Needs Dr. D's consent and a label |
| 9 | Full AI avatar of Dr. D | Unproven | Highest | Not built. Pilot only, if ever |

---

## 6. How to use it

### 6.1 Recording and hosting Dr. D's segment videos

1. Dr. D records one short video per segment (for example: Ontario soccer clubs, school athletic departments, college teaching-and-learning). 60–90 seconds, speaking to the segment's problem, no names, so one recording serves every contact in that segment honestly.
2. Export as MP4 (H.264/AAC) or WebM. Keep it small (under ~20 MB).
3. Host it on a domain we control, for example `media.drdsports.com`. Set:
   ```
   DRD_PUBLIC_URL=https://leads.drdsports.com        # already required for unsubscribe links
   DRD_VIDEO_HOSTS=media.drdsports.com               # comma-separated; our public host is always allowed
   ```
4. Paste the file URL into the page's video field. Anything else (YouTube, Vimeo, Loom, `http`, non-video files) is refused with the reason.

*No upload or hosting feature was built.* Hosting is a deployment decision (§7, C6).

### 6.2 Using `{{asset_link}}` in a campaign

```json
{ "step": 1,
  "subject": "{{company}} player records",
  "body": "Hi {{first_name}},\n\nRather than a generic deck, I put together a short page for {{company}}, with a 90-second video:\n\n{{asset_link}}\n\nDr. D" }
```

- Approve a page for every contact **before enrolling** them. Enrolment refuses anyone without one, with `unresolved_template_variable` in the rejection report.
- Keep a follow-up step that does **not** use `{{asset_link}}` if you want it to go out regardless of the page's state.
- `{{asset_link|https://drdsports.com}}` is supported (the existing fallback syntax) but sends the email without a personal page. Use it deliberately or not at all.
- Run the first campaign in Gmail **draft mode**, as the handoff says, and read every message and every page before anything is sent. Before the second pass this path was broken (§3.3, B1): drafts were recorded as failures and their replies could not be matched. It now works and is tested against the real Gmail transport with the network stubbed. It has **not** yet run against a real Google account.

### 6.3 Measuring

- Judge on **replies**, not page loads. Page loads include scanners.
- If testing the idea, split the ~30 contacts: half with `{{asset_link}}`, half plain. Expect no statistically meaningful result at that size; treat it as qualitative.

### 6.4 Connecting other projects later

The teammates' work is parked for now, but the contract is simple, so it can be plugged in without touching the sending path:

- **A project that produces video** writes an `https` MP4/WebM to an allowlisted host, then calls `POST /v1/assets` (with an API key) to create a draft with `video_url`. A person still approves it.
- **A project that produces copy or research** calls `POST /v1/assets` with `headline`/`brief`, or writes research that `POST /v1/research` will reuse. A person still approves it.
- Nothing from outside can approve a page or send. Keep it that way.

---

## 7. Concerns and decisions needed

Items marked **Escalate** fall under the handoff's "escalate rather than decide" list.

| # | Concern | Recommendation | Owner |
|---|---|---|---|
| C1 | **Schema outside `db.js`.** `personal_assets` is created by `assets.js`, not by the frozen schema. It touches no existing table or trigger, but it is a schema addition to the same database. | **Escalate.** Either accept it as a module-owned table or move it into `db.js` in a reviewed change. | Andre |
| C2 | **The out-of-office change alters sequence timing.** It only delays sends, and is tested, but it is a behaviour change near sending. | **Escalate** for sign-off. | Andre |
| C3 | **The legacy `POST /v1/campaigns/:id/send` route** marks leads "Contacted" and bills credits with no consent check and no delivery (A6). | **Escalate.** Recommend removing it or making it refuse, so dashboards only count real sends. | Andre |
| C4 | **AI disclosure wording and page-load logging** need legal review alongside the existing CASL review. Also update the privacy policy to mention the page and what it records. | Add to counsel's list. | Andre / counsel |
| C5 | **Reviewer identity is free text.** There are no user accounts, so "approved by" is whatever name is typed. Acceptable for a single operator; not an audit trail between people. | Revisit if more than one person operates the system. | Team |
| C6 | **Video hosting** is not built. Someone needs to pick and configure a host on our own domain. | Decide during Phase 1 DNS work, since it is the same DNS conversation. | Andre |
| C7 | **The UI suite silently skips** without Playwright (A2). New screens were checked manually in a browser, not by an automated suite. The second pass ran the suite on a Linux machine that has Chromium, and all 14 checks passed, but the skip still counts as a pass elsewhere. | Install `playwright-core` on at least one machine that runs `verify` before commits, or make the skip fail in CI. | Team |
| C8 | **The deterministic drafts are poor for sports clubs** (A8). They are acceptable only because a human must rewrite them. | Fix in Phase 2's vocabulary work, or turn on the Claude provider with an explicit `DRD_MODEL`. | Team |
| C9 | **Tokens in access logs** (A10). Anyone who can read the logs can open a prospect's page or unsubscribe them. | Redact `/u/` and `/p/` tokens in the request log. Low effort; touches `server.js` only. | Next change |
| C10 | **No rate limit on `/p/`** (same as `/u/`). Tokens are 144 bits, so guessing is not practical; this is about load, not secrecy. | Low priority. | — |
| C11 | **Phase order.** The handoff says do not start Phase 3 before Phase 1 has produced real replies. These items were built early by team decision because none of them can send. Phase 2 (whitelabel) has **not** been started and should not be. | Keep Phase 2 parked until real replies exist. | Team |
| C12 | **Frozen-file changes made in the second pass.** `71a1360` (await transports; count in-flight sends; failed sends stop the lead) and `10a4272` (per-mailbox credential; unregistered providers refused; readiness checks the real providers) change `sending.js` and `readiness.js`. They were approved in the session, after each defect was reproduced, but not by Andre. All of them refuse more, never less, and every rule is mutation-tested. | **Escalate.** Andre reviews both commits before anything is armed. | Andre |
| C13 | **No duplicate-send key in the data** (§3.3, still open). Protection against sending a step twice rests on a job lease, not on a unique row. | **Escalate.** A unique (campaign, contact, step) guard needs frozen `sending.js` or `db.js`. | Andre |
| C14 | **`credential_env` is free text** chosen by an authenticated caller. Since §4.11, polling no longer lets a request choose it, but the mailbox route still stores any name. | Restrict names to `GMAIL_REFRESH_*` in a later change. | Next change |
| C15 | **The login lockout can be triggered by anyone** (§4.12). This is the price of stopping password guessing. | Acceptable for one operator. Revisit with per-user accounts. | Team |

---

## 8. What still blocks Phase 1

Nothing on this branch moves these. They are operational and belong to other people:

- [ ] Workspace mailbox, SPF, DKIM, DMARC, OAuth credentials (`docs/CAMPAIGN-SETUP.md`)
- [ ] The real list, imported with zero rejections
- [ ] Clearance from external legal counsel and the CPA
- [ ] First campaign run in draft mode, every message read
- [ ] Replies ingested and classified. The code side is now in place: polling is scheduled per Gmail mailbox (§4.11). It still needs a real mailbox to read.
- [ ] A written note of everything that broke
- [ ] Andre's review of the two frozen-file commits (C12)

Code-side blockers that the second pass **removed**: drafts recorded as failures (B1), a crash on a network error (B2), a crash on one malformed request (B3), opt-outs lost in reply processing (B4), readiness checking a different setup from the one that sends (B5), and replies never being read automatically (B6).

---

## 9. Verification

| Suite | Checks | Result |
|---|---|---|
| Suite | First pass (Windows) | Now | What the second pass added |
|---|---|---|---|
| `test` (API integration) | 144 | 144 | — |
| `stress` | 97 | 97 | sends are awaited; the 20-at-once cap test now really interleaves |
| `e2e` | 30 | 37 | reply-poll scheduling and credential injection over HTTP; body cap; job bounds |
| `test:gmail` | 43 | 43 | — |
| `test:runner` | 55 | 61 | recurring jobs re-arm; permanent errors still stop them |
| `test:replies` | 56 | 88 | opt-out atomicity; inbox failure isolation; letter case; per-message polling; poll scheduling |
| `test:sequences` | 74 | 74 | `runStep` awaited |
| `test:calendar` | 26 | 26 | — |
| `test:unsub` | 17 | 17 | — |
| `test:exposure` | 41 | 55 | crash-proof request handling; body caps; login throttle |
| `test:assets` | 42 | 42 | — |
| `test:transport` | — | 52 | **new suite:** real Gmail transport through the gate; in-flight caps; per-mailbox credentials; unregistered providers; readiness |
| `test:ui` | skipped | 14 | ran (Chromium present) |
| **Total** | **625** | **750** | **0 failed** |

First pass: Windows, Node 26.13.1. Second pass: Linux, Node 22.23.5. Both with `npm run verify`.
