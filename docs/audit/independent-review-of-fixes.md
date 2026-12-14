# Independent review of the fixes (`b6f554a..97cde7b`)

**Commits reviewed:** the 18 commits from `39c2630` to `97cde7b` on `pilot-readiness/2026-11-19`. Line references are to `97cde7b`.
**Method:** I extracted `97cde7b` to `tmp/indep2/head/`. Everything was run through `scripts/sandbox.sh`. I reran my first-round repros (`tmp/indep2/r1`–`r11`) against the new code, then wrote new attacks (`r12_server.js`, `r13_enrol_disarmed.js`). The HTTP repro runs on `127.0.0.1:18108` with `DRD_DB_PATH=./tmp/indep2.db`, starting from an empty database. There was no network, no email and no credentials: `https` is stubbed or local, and any `GOOGLE_*` values are dummy strings set inside the script.

**Frozen files:** `git diff b6f554a..HEAD --stat` lists no change to `consent.js`, `sending.js`, `readiness.js` or `db.js`. **Holds.**

**Bottom line.** The fixes close every duplicate-send path I found within one process: IND-1, IND-2 and IND-7 now deliver exactly once. They also stop the runner freeze (IND-3), the calendar bypass (IND-6), and the main cases of one-click unsubscribe (IND-5) and manual suppression (IND-8). I found no change that loosens consent, suppression, readiness or sending.

What I did find:
- One fix is incomplete: one-click unsubscribe in `multipart/form-data`.
- One fix is half done: the organization bootstrap creates no project, so the first campaign returns 500.
- Several gaps remain that strand leads, or make suppressions look recorded when they are not.

## 1. `runStep`: prior-send guard and NeedsReview (`sequences.js:290-332`)

| ID | Verdict | Severity | Evidence |
|---|---|---|---|
| FIX-1 | **Holds**: no double send within one process | — | Reran against `97cde7b`. **r1** (database locked during the send) gives `drain2: [{"state":"DONE","result":"needs_review"}]` and `TRANSPORT DELIVERIES OF STEP 1: 1`; the same with the default 180 s gap. **r2** (lease overlap) gives one delivery to every address (`{"p0...":1,..."p5...":1}`). **r8** (repeating hand-made job) gives `already_sent` ×5 and `deliveries: 1`. Nothing awaits between the guard (`sequences.js:307`) and `sending.send` writing its `QUEUED` row, so a run that overlaps another sees that row. I found no in-process path around it: out-of-office and window deferrals return before any send, and `SKIPPED` rows are deliberately ignored, so transient retries still proceed. Across processes the guard is not atomic; the code comment says so. |
| FIX-2 | **Confirmed bug** | Low–Medium (alert fatigue) | When two runs overlap and the mail goes out once, the loser raises a **critical** `send_needs_review` alert and writes `exit_reason='prior_attempt_queued'`. The winner then sets `status='Active'` and leaves both behind. r2 after the fix: `lead statuses: [{"status":"Active","exit_reason":null,"n":3},{"status":"Active","exit_reason":"prior_attempt_queued","n":3}]` and `open send_needs_review alerts: 3`, although all 6 were delivered once and step 2 is queued for all 6. `advanceLead` should clear `exit_reason`, and resolve the alert when the prior row settles `SENT`. |
| FIX-3 | **Confirmed bug** | Medium (pilot operations) | **NeedsReview and Blocked leads cannot be resumed.** `grep NeedsReview` finds it only in `sequences.js`: no route, no UI and no resolve action. `enrol` refuses `already_enrolled`, and a revived job now returns `lead_stopped`. **r13** (enrol while disarmed, then arm): `first run: blocked not_armed` → `re-enrol: {"already_enrolled":1}` → `revived job: lead_stopped` → `lead: Blocked/not_armed`. The ordering "enrol, then arm" is natural, and it strands every lead permanently. The same applies to a token outage or a 30 s deadline. Before this branch a revived job would at least run; now only SQL recovers the lead. Needed: a "resume or resolve lead" action that clears the status after a person checks the mailbox, and either `not_armed` treated as transient or enrolment refused while disarmed. |
| FIX-4 | Holds | — | The `already_sent` repair path (`lead.step < step`) advances once, and schedules the next step using the original send time and the step's own key. A reply that arrives in that gap is still caught by `exitReason` on the next step. |
| FIX-5 | Not fixed (IND-11 still open) | Medium | **r7**: `SENT in 24 h (cap 20, 40 leads waiting): 12`, plus 402 `mailbox_throttled` skip rows. |

## 2. `server.js`

| ID | Verdict | Severity | Evidence (`r12_server.js`) |
|---|---|---|---|
| FIX-6 | **Confirmed bug** | **High (CASL, Gmail/Yahoo rules)** | **One-click unsubscribe only accepts `application/x-www-form-urlencoded`.** RFC 8058 allows `multipart/form-data`, and its own example uses it. Those bodies still fall through to the JSON parser (`server.js:1484-1490`). Output: `RFC 8058 one-click -> 200 {"ok":true...}` but `one-click as multipart/form-data -> 400 {"error":"invalid_json"}`. Fix: on `/u/` POST, ignore the body entirely. The token in the path is the whole request. |
| FIX-7 | **Confirmed bug** | Medium | **Bootstrap creates the org but no project.** `bootstrap orgs: [{"id":"org_root","send_armed":0,"autopilot":0}] projects: 0`, then `empty DB, POST /v1/campaigns -> 500`. `POST /v1/campaigns` reads `p.id` from `projects LIMIT 1`. Creating an armed org or a second org is not possible (`COUNT(*)=0` guard, fixed id). |
| FIX-8 | Holds, with two notes | Low | **CSRF.** These are refused: `Origin: null` → 403, a foreign Origin → 403, a `text/plain` JSON body → 415, a form → 415. An empty-body cross-site form POST with no Origin → **200**. It needs a `SameSite=Lax` cookie, which browsers do not send cross-site on POST, so it is not exploitable with sessions. Bearer requests skip the check, which is correct because they are not ambient. **Notes:** (a) DNS rebinding passes (`Origin evil:18108` with `Host evil:18108` → 200) because `Host` is never validated. That matters only in the loopback no-password owner mode. Add a Host allowlist. (b) A Host header in different letter case is refused (`LOCALHOST:18108` → 403): compare case-insensitively, and expect 403s behind a proxy that rewrites Host. |
| FIX-9 | **Partly fixed** (IND-8) | Medium (CASL) | Case and whitespace now work: `"  Coach@Club2.EXAMPLE " -> 201 | contact still eligible: false`. Three common forms are still accepted and match nobody: `"@club3.example" -> 201 | still eligible: true`, `"Jane Doe <ops@club4.example>" -> 201 | true`, `"mailto:x@club5.example" -> 201 | true`. Validate the input (a bare address or a bare domain), or extract the address, and return 400 otherwise. |
| FIX-10 | Holds | — | **Recipient opt-outs are protected.** `DELETE "Unsubscribed" honored=true -> 403`; manual entries → 200. Every recipient-originated insert either sets `honored_at` or has a reason that matches the regex: `sending.js:208/477`, `replies.js:258`, `server.js:670`. A reason written before this branch ("Unsubscribe request", "Explicit negative reply") is also caught by the regex. An operator can still remove a mistaken manual entry, even one whose reason says "opted out": that returned 200. A manual entry whose reason contains "bounce" or "opt-out" becomes undeletable, which errs safe. |
| FIX-11 | Holds | — | **`credential_env` allowlist.** `gmail_refresh_token`, a trailing newline, and fullwidth Unicode → 400; `GMAIL_REFRESH_TOKEN` and `GOOGLE_CALENDAR_REFRESH` → 201. Rows stored before the change are refused at use, by the transport, poller and send-as check. They fail closed: the send is recorded FAILED, the lead is Blocked (see FIX-3), and readiness blocks. |
| FIX-12 | Holds | — | **`POST /v1/jobs`** accepts only `replies.poll` (`server.js:1184-1188`). IND-14 (a DONE poll job squats the idempotency key) is still reproducible through internal enqueue: r9 `created:false, revived:false`, `state: DONE`. It can no longer be triggered from the API with a kind other than `replies.poll`, and with `replies.poll` the job still ends DONE when no repeat is given. **Low, still open.** |
| FIX-13 | Holds | — | **Log redaction.** After requests to `/p/<token>?x`, `/u/<token>/`, `//u/<token>` and `/U/<token>`, the result was `log lines containing a token: []`. The 500 responses now hide error text. Access logs written by a reverse proxy (Fly) are outside this fix. |
| FIX-14 | Holds | — | Form parsing on non-public routes is reachable only by Bearer callers. Form values are strings, and the validators (`Number.isInteger`) refuse them. No route started accepting something it should not. |

## 3. `calendar.js`, `https-json.js`, `assets.js`

| ID | Verdict | Severity | Evidence |
|---|---|---|---|
| FIX-15 | Holds | — | **Calendar gate.** r6 against `97cde7b`: `calendar.book, DISARMED org, demo contact: {"ok":false,"error":"not_contactable"}`, the same for the unsubscribed contact, and `outbound Google calls: []`. |
| FIX-16 | Plausible | Low | The calendar check uses the campaign's brand only when `campaign_id` is given. Without it, `eligibility(..., undefined)` accepts consent recorded for any brand (IND-9, frozen `consent.js`). The `meetings` pre-check sits several awaits before the insert, so two concurrent bookings can both pass and send two invites. Not executed. |
| FIX-17 | Holds | — | **`requestJson` deadline.** A normal response resolves on `end` before `close`, and the `settled` flag makes `close`, `aborted`, `error` and the deadline no-ops after that. r4 now gives `replies.poll handler runs: 1`, `sends: [{"state":"FAILED"}]`: the runner keeps going. Side effect: a Gmail send accepted after 30 s is recorded FAILED and the lead is Blocked (safe, but see FIX-3). A very large `format=full` fetch that takes over 30 s is retried on every poll; a critical alert is raised. |
| FIX-18 | Holds | Low | **WRITE THIS marker.** `approve()` checks the *current* brief and headline (`assets.js:196`), `update()` returns the page to draft, and nothing else sets `status='approved'`. The check is case-sensitive (`[Write this:` passes), so it is a nudge for an honest reviewer, not a control. Research now goes back as `reviewer_notes` and is not stored on the page. |

## 4. `client/app/` honesty labels

| ID | Verdict | Severity | Evidence |
|---|---|---|---|
| FIX-19 | **Confirmed gaps** | Low–Medium | These success toasts remain for actions that do not persist in backend mode:<br>• The campaign autopilot toggle `client/app/ (was app.js:1984)`: `toast("Autopilot on for this campaign")` is never sent to the server.<br>• Deep research `app.js:1885-1910` runs the local demo engine (`E.deepResearch`), deducts 4 local credits and toasts "Research complete". That is not the server's research with memory.<br>• "Draft regenerated" `client/app/ (was app.js:1476)` and the lookalikes result `client/app/ (was app.js:1876)` use the demo graph.<br>• The suppression list keeps the raw typed value locally (`client/app/ (was app.js:1650)`) while the server stored it lowercased.<br>The `wt()` mirrors (global autopilot `:1040`, campaign status `:1982`) toast success optimistically and only report a rejection later. |

## 5. Did anything loosen a control?

**No.** Every server change refuses more or records more: the legacy send now returns 410, and the calendar, `POST /v1/jobs`, mailbox validation, the DELETE guard, Global-only scope, the extra opt-out patterns with consent revoked, and the step guard all tighten. The bootstrap org is created disarmed with `autopilot=0`. The frozen files are unchanged.

## 6. Other observations

- `scripts/sandbox.sh` is committed but reads `.env.test`, which `.gitignore` excludes (`.gitignore:10`). On a fresh clone the sandbox fails. Commit `.env.test` (dummy values only), or generate it.
- CI installs `playwright-core@1` (floating major) and uses `actions/*@v4` tags rather than SHAs. That is a minor supply-chain exposure for a secret-free job.
- Still open from round one: IND-9 (brandless consent, frozen), IND-11 (12 sends a day), IND-12 / FIX-3 (no resume path), IND-13 (an Outlook-quoted footer reads as an opt-out; r10 still `treated as opt-out: true`), IND-14 (poll key squatting), no `busy_timeout` (frozen `db.js`; it now produces NeedsReview instead of a duplicate), and the cross-process duplicate (needs a unique index in frozen `db.js`).
- `npm run seed` (which loads `DRD_DEMO=1` from `server/data/demo.env`) wipes `suppressions`, `contacts` and `organizations` in whatever `DRD_DB_PATH` points at (`seed.js:66-70`). This is not new, but for a pilot holding real opt-outs it is a one-command loss of the suppression list.
