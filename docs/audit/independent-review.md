# Independent review: pilot-readiness branch

**Commit reviewed:** `b6f554a` (HEAD of `pilot-readiness/2026-11-19`). Every line number below is from `git show b6f554a:<file>`. The working tree is changing underneath this review (`server/test/transport.test.js` already differs from HEAD).
**Method:** I read the code cold, then ran 11 repro scripts against an extracted copy of HEAD (`tmp/indep/head/`) using `scripts/sandbox.sh`. Scripts are in `tmp/indep/r*.js`, fixtures in `tmp/indep/fx.js`. Each repro uses its own SQLite file under `tmp/indep/`. The HTTP repro used `127.0.0.1:18108` with `DRD_DB_PATH=./tmp/indep.db`.
**What I did not do:** send email, call any external API, or use credentials. Where Google is involved, `node:https` is stubbed or pointed at a local plain-HTTP server, and every `GOOGLE_*` value is a dummy string set inside the script process. I did not rerun `npm run verify`, so the claim of "750 checks" is not checked here.
**Scope of the verdicts:** "Confirmed bug" means a repro ran and the output is quoted below. "Plausible" means I reasoned it from the code but did not execute it. "Claim holds" means I tried to break the claim and could not.

## Verdict on the headline claim

The build report says (§1 and §4) that no change can send more than before: "Every change refuses more, records more, or only reads mail". **That does not hold for the system as it now runs.**

The individual gate decisions are stricter, and I agree with that part. But awaiting the transport (`71a1360`) turned the moment between "the gate said yes" and "the lead was advanced" into a full network round trip. Several ordinary events land in that window and cause the same step to be delivered twice: a locked database, an expired lease, a deploy. Separately, a single truncated Google response freezes the whole job runner, which also stops reply polling (IND-1 to IND-4).

Two further defects are independent of the second pass and matter more for CASL than anything the second pass fixed:
- RFC 8058 one-click unsubscribe is broken (IND-5).
- Calendar booking emails people that the gate would refuse (IND-6).

## Findings

### IND-1. A locked database after the transport resolves causes a duplicate send. Confirmed bug, Critical.

**Code path.** `sending.send` writes a `QUEUED` row and then awaits the transport (`sending.js:414-438`). After the await, it runs `UPDATE sends SET state=...` (`sending.js:449`). That statement can throw `database is locked`, because no connection sets `busy_timeout` (`db.js:80-86`; grep finds none). The failure triggers this chain:
1. The throw escapes `send`, then escapes `runStep` (`sequences.js:335`).
2. The runner's own error-path `UPDATE` also throws (`runner.js:204-205`).
3. The job is left `RUNNING`.
4. When the lease lapses, the job is reclaimed.
5. `runStep` sees the lead still at `Queued`, step 0, and sends again.

Another process that writes to the database is enough to trigger this: `load-campaign.js`, `purge-demo.js`, `npm run readiness`, a `sqlite3` backup, or a second instance.

`tmp/indep/r1_busy_dup.js` (a second connection holds `BEGIN IMMEDIATE` while the fake transport is in flight):
```
drain1 threw (runner.start would swallow this into an alert): database is locked
sends rows: [{"step":1,"state":"QUEUED"}]
lead: {"status":"Queued","step":0}
drain2: [{"state":"DONE","result":"sent"}]
TRANSPORT DELIVERIES OF STEP 1: 2
```
With the default 180-second gap (`r1_busy_dup.js 180`), the second delivery is deferred by `retry_later` and arrives two hours later: `drain2 ... "retry_later"`, then `drain3 ... "sent"`, then `TRANSPORT DELIVERIES OF STEP 1: 2`. The orphan `QUEUED` row is never reconciled.

**Fix direction:**
- Set `PRAGMA busy_timeout`.
- Have `runStep` refuse when `payload.step <= lead.step`, or when a `QUEUED`/`SENT`/`DRAFTED` row already exists for this (campaign, contact, step).
- Treat a `QUEUED` row older than N minutes as "possibly delivered" and stop for a human.

### IND-2. A batch that outlives its lease is run twice at the same time. Confirmed bug, Critical.

**Code path.** `claim()` gives every job in the batch the same 60-second lease (`runner.js:125-131`). `drain()` then runs the jobs one after another, each awaiting a real network send (`runner.js:225`). `POST /v1/jobs/drain` accepts an unbounded `batch` (`server.js:1134-1135`) and does not share the background runner's `running` guard (`runner.js:281-288`). A job late in the batch therefore has an expired lease while it is still waiting its turn. The background tick reclaims it, and both workers call `runStep`.

`runStep` checks only `Exited`/`Done` (`sequences.js:266`), never `lead.step`. The final job `UPDATE`s do not check `worker` either.

The batch outlives its lease with 10 jobs at the default batch size whenever each job takes more than 6 seconds. That is easy to reach: one send is two HTTPS calls, and each has a 20-second idle timeout (`gmail.js:173`).

`tmp/indep/r2_lease_overlap.js` (lease compressed to 150 ms, sends 60 ms each):
```
http-drain claimed 6 bg-runner claimed 3
transport deliveries per address: {"p0@club0.example":1,"p1@club1.example":1,"p2@club2.example":1,"p3@club3.example":2,"p4@club4.example":2,"p5@club5.example":2}
```
**Fix direction:**
- Same step guard as IND-1.
- Renew the lease per job, or claim one job at a time.
- Cap `batch`.
- Make the final job update conditional on `worker=?`.

### IND-3. A Google response cut off mid-body never settles, and the whole runner freezes. Confirmed bug, High.

**Code path.** `request()` in `gmail.js:171-188` resolves on `res 'end'` and rejects on `req 'error'`. It listens for neither `res 'aborted'` nor `res 'error'`, and the socket timeout cannot fire once the socket is destroyed. `gmailGet` (`replies.js:91-111`) and the calendar `call` (`calendar.js:40-62`) use the same pattern.

`tmp/indep/r3_abort_midbody.js` (local server sends headers and part of the body, then destroys the socket; run for 26 seconds, past the 20-second timeout):
```
transport promise still pending after the wait (never settles)
real	0m26.047s
```
The consequences follow from `runner.start`. Its `running` flag stays true forever (`runner.js:283-288`), so every later tick returns immediately. From then on, no sends and no reply polls run, so opt-outs sent by reply are not read. No alert is raised. The job queue health card will eventually show the job as stalled.

`tmp/indep/r4_runner_stall.js` (a poll due 300 ms later, runner ticking every 100 ms, observed for 3 seconds):
```
replies.poll handler runs: 0
jobs: [{"kind":"replies.poll","state":"QUEUED"},{"kind":"sequence.step","state":"RUNNING"}]
sends: [{"state":"QUEUED"}]
```
Reply polling runs while disarmed (`replies.js:506`), so this can happen in draft mode with nothing armed.

**Caveat:** the repro uses `http` in place of `https`. The client-side abort handling is shared code in Node, but I have not run it over TLS.

**Fix direction:**
- Add `res.on('aborted'/'error', reject)` and an overall deadline per request.
- Add a watchdog on `running` in `runner.start`.

### IND-4. A deploy during a send creates the IND-1 situation. Plausible, High.

`bye()` calls `process.exit(0)` once the HTTP server has closed, and in any case after 5 seconds (`server.js:1490`). `stop()` only clears the interval (`runner.js:293`). An in-flight `await transport.send` is cut off: Gmail may already have accepted the message, the row stays `QUEUED`, and the job stays `RUNNING`. On restart the lease lapses and the step runs again (the mechanism executed in IND-1).

Fly and systemd both send SIGTERM on every deploy. This was not executed end to end.

### IND-5. RFC 8058 one-click unsubscribe returns 400 and suppresses no one. Confirmed bug, Critical (CASL and Gmail/Yahoo bulk-sender rules).

**Code path.** Every message advertises `List-Unsubscribe-Post: List-Unsubscribe=One-Click` (`sending.js:259`, `gmail.js:146`). A mail provider's one-click POST carries the form body `List-Unsubscribe=One-Click`. The server parses every POST body as JSON before routing to the handler (`server.js:1392`), so this body is rejected.

`tmp/indep/r5_http.js`:
```
(a) RFC 8058 one-click POST -> 400 {"error":"invalid_json"}
    contact eligible afterwards: true | suppressions: 0
    browser form POST (empty body) -> 200
```
Only the confirm-page button, which sends an empty body, works. No test sends the RFC 8058 body: `unsubscribe.test.js` has no `One-Click` or form-encoded case. The handler at `server.js:877-890` was clearly written for this case and is never reached.

The same run also confirms prior-audit finding A10: the token is printed in the access log (`POST /u/oM41S77P... 400`).

### IND-6. Calendar booking bypasses every invariant. Confirmed bug, High.

`calendar.book` (`calendar.js:228-289`) checks none of demo origin, consent, suppression or `send_armed` before posting `events?sendUpdates=all` (`calendar.js:252`), and Google then emails the attendee.

`tmp/indep/r6_invariants.js` (disarmed organisation, `https` stubbed):
```
calendar.book, DISARMED org, demo contact: {"ok":true}
calendar.book, DISARMED org, unsubscribed contact: {"ok":true}
outbound Google calls: [".../events?sendUpdates=all attendees=demo2@d.example", ".../events?sendUpdates=all attendees=okd@k.example"]
```
The prior audit marked this unverified, and the build report §3.3 lists it as "not yet verified". It is now verified.

### IND-7. `POST /v1/jobs` can make the system resend the same step on a schedule. Confirmed bug, High.

`b8f28c3` added bounds to this route (`server.js:1109-1129`), but it still accepts kind `sequence.step` with a client-chosen payload, a fresh idempotency key and `repeat_every_ms >= 60000`. Because `runStep` has no step check, an authenticated caller (or a leaked API key) can deliver the same step again on every repeat, limited only by the daily cap and the gap.

`tmp/indep/r8_repeat_step.js`:
```
sent sent sent sent sent
step-1 deliveries to one contact: 6 [{"step":1,"state":"SENT"}, ... x6]
```
This is the prior audit's H1, still open. I record it here because it shows that the "one step per lead per campaign, ever" comment (`sequences.js:383`) is not enforced by the code.

### IND-8. Manual suppression silently fails. Confirmed bug, High (CASL).

`POST /v1/suppressions` (`server.js:709-719`) stores the value exactly as typed. The gate's match is exact (`consent.js` suppression query, `s.value = ct.email`), while imported emails are lowercased (`importer.js:156`). Any non-UNIQUE error is reported as `409 already_suppressed`, including a refusal by the Global-only trigger (`db.js:384-389`).

`tmp/indep/r5_http.js`:
```
(b) suppress "Coach@Club2.example" {} -> 201 ... | contact still eligible: true
(b) suppress " lead@club3.example" {} -> 201 ... | contact still eligible: true
(b) suppress "ops@club4.example" {"scope":"Brand"} -> 409 {"error":"already_suppressed"} | contact still eligible: true
```
In each case an operator recording a phone or email opt-out by hand is told that it worked, and the person stays emailable.

### IND-9. A brandless campaign accepts consent recorded for any brand. Confirmed bug, Medium.

The consent query clause `... OR ? IS NULL` (`consent.js:173`) matches every consent row when no brand is given. `POST /v1/campaigns` creates campaigns with no `brand_id` (`server.js:503-507`). The same applies to `load-campaign.js` when a definition omits `brand`.

`r6_invariants.js`:
```
2b consent for other brand, brand campaign: no_consent_for_brand
2c consent for other brand, BRANDLESS send (brandId null): DELIVERED
```
`consent.js` is a frozen file, so this needs Andre's decision. The cheaper fix is to refuse to enrol into a campaign with no brand.

### IND-10. Unvalidated mailbox fields remove the daily cap. Confirmed bug, Medium.

`POST /v1/mailboxes` stores `daily_cap` as sent (`server.js:818-822`). A non-numeric value is stored as TEXT, and `used >= "abc"` is false (`sending.js:341`). A provider named `toString` or `constructor` passes `transports[mb.provider]` in both `canSend` (`sending.js:339`) and readiness (`readiness.js:150,161`).

`tmp/indep/r11_mailbox_inputs.js`:
```
(a) daily_cap stored as {"daily_cap":"abc","t":"text"} -> SENT in one day: 30 (default cap is 20)
(b) canSend with provider 'toString': true
    send -> FAILED transport.send is not a function
```
Case (b) fails safe: the send is recorded `FAILED` and the lead is blocked. But it contradicts the B5 claim that readiness "counts only registered transports as real". Lookups should use `Object.hasOwn`.

### IND-11. The fixed two-hour retry with no jitter caps throughput at 12 sends a day. Confirmed bug, Medium (pilot operations).

With the default `min_gap_seconds` of 180, every lead that hits the gap is re-queued at exactly `at + 2h` (`sequences.js:349-352`). They all come due together again, one is sent, and the rest go another two hours.

`tmp/indep/r7_throughput.js` (40 leads, cap 20, 24 hours of virtual time):
```
SENT in 24 h (cap 20, 40 leads waiting): 12
by hour: ["0h:1","2h:1","4h:1", ... "22.00h:1"]
SKIPPED mailbox_throttled rows: 402
```
A pilot team will read this as a deliverability problem. The wait should be the gap, not two hours, and the retry should be spread out.

### IND-12. A failed send blocks the lead for good, with no way to resume it. Confirmed by reading, Medium.

`FAILED` leads to `Blocked` (`sequences.js:360-370`). Nothing in `server.js` or `client/app.js` un-blocks a lead, and `enrol` rejects the contact as `already_enrolled` (`sequences.js:428-434`).

A revoked refresh token (`invalid_grant`), a 429 quota error, or a misnamed `credential_env` (`missing_credentials`) all come back as `FAILED` before any mail could have left (`gmail.js:320-344`). Every lead processed while the fault lasts is therefore stranded, and only manual database edits can recover them.

Not retrying is right when the outcome is uncertain. It is wrong for errors that are known to happen before submission. Meanwhile `transport_unavailable` is treated as transient. The split between the two is inconsistent.

### IND-13. A quoted CASL footer turns interested replies into opt-outs. Confirmed bug, Medium (fails safe, but hurts pilot results).

`stripQuoted` stops at a `From:` line only if it contains `@` (`replies.js:165`). Outlook-style quote headers often show only the display name, so our own footer ("Unsubscribe here") survives and matches `OPT_OUT_PATTERNS` (`replies.js:41`).

`tmp/indep/r10_quote.js`:
```
stripped body keeps footer: true
treated as opt-out: true
same reply, Gmail-style quote header -> opt-out: false
```
The suppression that follows is org-wide and permanent, so a "Yes, Tuesday works" reply is lost across every brand.

### IND-14. `ensurePolling` only revives DEAD jobs. Confirmed bug, Low.

A `replies.poll` job that is DONE (enqueued once without a repeat under the same key through `POST /v1/jobs`) or stuck RUNNING (IND-3) is reported as scheduled and never repaired (`replies.js:515-519`).

`tmp/indep/r9_poll_squat.js`:
```
ensurePolling says: [{"mailboxId":"mb_...","created":false,"revived":false}]
poll job: {"state":"DONE","repeat_every_ms":null}
```
At startup the server logs "reply polling scheduled for 1 Gmail mailbox(es)" in this state.

### IND-15. The login throttle trades guessing for lockout. Claim holds, with a caveat (Low).

`X-Forwarded-For` is ignored, which is correct: the throttle keys on `socket.remoteAddress` (`server.js:205`). Rotating IPv6 addresses gets past the per-client limit but not the global limit of 50 per 15 minutes, which bounds guessing at about 4,800 attempts a day. The map can hold at most about 50 entries per window.

The caveat: behind Fly's proxy every client shares one address, so 10 wrong passwords lock out everyone, including the correct password.

`r5_http.js`:
```
(c) 11 wrong logins with distinct X-Forwarded-For -> 401 x10, 429 ; then correct password -> 429
```
This is consistent with C15 in the report. Treat it as a real operations risk on Fly.

### IND-16. Body caps and the public-route flag. Claim holds.

`/u/` POST and GET, `/p/`, login, logout, `/auth/me` and `/health` are the only routes flagged public (`server.js:225,233,891,924,981` and the routes near them). Bodies are capped at 64 KB on public routes, counted while streaming, and non-public routes reject an unauthenticated caller before the body is read (`server.js:1366-1392`).

I found no bypass. The one real defect in this area is functional: JSON-only parsing breaks the one public POST that is not JSON (IND-5).

### IND-17. The request backstop. Claim holds for requests. There is no process-wide safety net.

The `.catch` at `server.js:1405-1414` covers the request handler, and `runner.start` catches tick errors (`runner.js:286-287`). I found no path that crashes the process from a request. The DNS timers in `importer.js:96-112` and `readiness.js:26-37` are guarded.

There is no `process.on('unhandledRejection'|'uncaughtException')`. A future fire-and-forget promise would end the process. The failure mode that actually exists today is a hang (IND-3), not a crash.

### IND-18. In-flight `QUEUED` counting. Claim holds.

A `QUEUED` row counts towards the cap only within its own calendar day (`sending.js:113`). `lastSendAt` takes the maximum over all rows (`sending.js:121`), so an orphan row stops mattering once the gap has passed. I could not make it block a mailbox permanently.

It cannot be bypassed within one process either: everything from `canSend` to the `QUEUED` insert runs without yielding (`sending.js:376-418`). The HTTP connection and the runner connection share one thread. A separate OS process could interleave between those statements, but no current script sends mail.

What the counting does not do is prevent duplicates (IND-1, IND-2). Orphan `QUEUED` rows are never reconciled, so "sent today" quietly overstates usage.

### IND-19. `transport_unavailable` retry. Claim holds (it does not resend), with a growth note.

The retry re-queues every two hours indefinitely (`sequences.js:344-352`) and never reaches the transport. Each lead adds one `SKIPPED` row and one job per cycle. A month-long misconfiguration across 1,000 leads produces roughly 360,000 rows. A lead also sends step 1 weeks late once the fault is fixed, after re-checking consent.

### IND-20. Reply-ingestion savepoints. Claim holds.

`ingestOne` is fully synchronous (`replies.js:211-386`), so no `await` falls inside a savepoint. SQLite savepoint names stack, so reusing `ingest_optout` or `ingest_inbox` cannot collide. If phase 2 fails after phase 1, the state is consistent: the marker and the opt-out are committed, the reply is stored, and the sequence still exits because `exitReason` reads `inbound_messages` (`sequences.js:200-205`).

There is one loss: if phase 2 fails on an out-of-office reply, the deferral marker is lost and the next step goes out on its original schedule. The enqueue is also wrapped in a catch-all (`replies.js:323-331`). Low.

## The four handoff invariants, executed (`tmp/indep/r6_invariants.js`)

| Invariant | Through the gate (`sending.send`) | Outside the gate |
|---|---|---|
| Demo rows are never sendable | Holds: `demo_contact` even with consent attached and sending armed | **Breaks:** `calendar.book` invites a demo contact (IND-6) |
| No consent, no send | Holds: `no_consent_record`, `no_consent_for_brand`. **Weak:** a brandless send accepts any brand's consent (IND-9) | **Breaks:** calendar (IND-6) |
| Nothing leaves while disarmed | Holds: `not_armed`. Total deliveries through the gate in the run: `1` (the brandless case, on the armed organisation) | **Breaks:** calendar on a disarmed organisation (IND-6). Research and asset drafting send prospect data to the AI provider when a key is set; that is not email, but it is outbound. |
| Suppression is org-wide | Holds, and more than intended: a suppression recorded by another organisation also applies (`suppressed`) | **Weak:** manual entries with different case or whitespace, or with a Brand scope, never match (IND-8). One-click opt-out never records anything (IND-5). |

## Ten risks a busy pilot team would miss

1. **Gmail's "Unsubscribe" button does nothing** (IND-5). The confirm page works, so a manual click-test passes, while every one-click opt-out from Gmail or Yahoo is dropped with a 400.
2. **Duplicate emails on deploy or under database contention** (IND-1, IND-4). Running `load:drdsports` or a backup while the runner sends, or redeploying mid-send, delivers a step twice. It looks like a one-off glitch and is unrecoverable with the prospect.
3. **Pressing "drain" in the UI or API during a busy batch** (IND-2) runs jobs twice at the same time.
4. **A silent stop of the whole queue** (IND-3). One truncated Google response stops all sending and all reply polling (including opt-outs) until restart, with no alert.
5. **Calendar invites go to anyone** (IND-6), including unsubscribed and demo contacts, and even while disarmed.
6. **"Suppressed" in the UI does not always mean suppressed** (IND-8). Opt-outs taken by phone and typed in by hand with a capital letter or a stray space have no effect.
7. **Twelve sends a day** (IND-11). The team will think the domain is throttled, raise caps or add mailboxes, and loosen the wrong control.
8. **One OAuth hiccup strands the batch** (IND-12). Leads end `Blocked: send_failed` with no resume path, and someone will "fix" it with SQL.
9. **Positive Outlook replies become permanent org-wide opt-outs** (IND-13), which deflates the pilot's reply metrics and loses hot leads across every brand.
10. **The Fly proxy turns the login throttle into an easy lockout** (IND-15), and there is no busy timeout (IND-1), so the first CLI import during business hours can throw `database is locked` into live requests and the runner.

Also worth a line: the frozen-file commits `71a1360` and `10a4272` are still waiting for Andre's review (C12). IND-1, IND-2 and IND-4 are the strongest reason to finish that review before arming. The fix for all three (a step or send-row guard in `runStep`, or a unique key) is the long-standing H1/C13 item.

## Housekeeping observed

The repository root contains untracked `undefined`, `undefined-shm` and `undefined-wal` files (1.1 MB WAL, created 2026-11-19 20:12 UTC). They are an SQLite database opened with the literal path `"undefined"` by some script or test run. Delete them and find the caller. They may contain contact data.
