# Stress, edge-case and abuse testing

**Run:** 24 November 2026, at commit `1955a2c` (branch `student-build/phase1-safe-parallel`).
**Where:** the credential-free sandbox (`scripts/sandbox.sh`), on throwaway databases under `tmp/`.
No Gmail, Calendar or AI call was possible, and nothing was sent.

Every number below comes from a run in this session. Re-run any of it:

| Command | What it does | Time |
|---|---|---|
| `scripts/verify-sandbox.sh` | all 14 suites | ~2 min |
| `npm run audit:fuzz` | every API route × hostile inputs, live server | ~10 min |
| `npm run audit:load` | load, bursts, idle sockets, oversized bodies | ~1 min |
| `npm run audit:race` | 8 OS processes sending from one database, 10 trials | ~1 min |

## Summary

| Area | Result |
|---|---|
| Automated suites, run 3 times | **940/940 each time**, no flaky test. `stress` 97/97 every run |
| Fuzzing, 10,005 hostile requests over 88 routes | No crash, no slow response. Sending stayed disarmed; no send, job, contact or page was created. **37 server errors (500) on 4 routes**, all wrong-type input |
| Load, ~15,000 requests at up to 64 clients | ~540 requests/s, p95 ≈ 400 ms, no 500s, health stayed ≈ 70 ms under burst |
| Idle-socket (slowloris) | 300 half-open requests did not slow the server, but were still open after 12 s |
| Cross-process sending race | **No contact emailed twice in 23 trials.** The daily cap was **exceeded in 19 of 23 trials** (up to 28 sent against 25) |
| Dependencies | `npm audit`: 0 vulnerabilities |
| Syntax | all 48 tracked `.js` files pass `node --check` |
| Secrets | no key, token or private-key pattern in tracked files or git history |

## Findings

Ordered by consequence. "Protected" means the fix touches a frozen file and needs owner approval.

### F1. The daily sending cap is not atomic across processes (Medium; fix is protected)

- **What:** with 8 worker processes draining one database, total sends exceeded the mailbox's daily cap in 8–10 of 10 trials (26–28 against 25). With 4 processes, 1 of 3 trials sent 26. No alert was raised.
- **Why:** `sending.canSend` counts today's sends, then `send()` inserts the QUEUED row. Within one process nothing yields between the two, so it is safe. Across processes, two can read "24" before either inserts.
- **What held:** the one-send-per-step unique index (approved A1). **Zero duplicate messages and zero duplicate rows in all 23 trials.**
- **Exposure:** only when more than one process sends from the same database. The pilot runs one instance, which the go-live checklist already requires.
- **Fix:** run the cap count and the QUEUED insert in one `BEGIN IMMEDIATE` transaction in `sending.send`. Protected file, so it is an approval item.

### F2. A malformed clearance breaks the go-live check (Medium; fix is not protected)

- **What:** `POST /v1/clearance` stores `at` as given. After the fuzzer stored a non-numeric `at`, `readiness.evaluate` throws `RangeError: Invalid time value` (`readiness.js:276`). The Go live page and arming fail until the row is fixed by hand.
- **Fails closed:** sending cannot be armed while it is broken.
- **Fix:** validate in the route (`routes/compliance.js`): `subject` and `granted_by` must be non-blank text, `at` a valid past timestamp, and `note` length-limited.

### F3. Any clearance row satisfies the legal/CPA gate (Medium; needs a decision)

- **What:** the readiness check is `!!cl`, so the latest clearance of any content passes it. The fuzzer recorded clearances with subject `" "`, `NaN` and `<script>…`, each by an authenticated operator.
- **Context:** the check is documented as an audit record of a decision made outside the system, not an approval. Only an authenticated operator can write one.
- **Options:** F2's validation stops blank and garbage entries. Requiring specific subjects (for example a legal one and a CPA one) changes `readiness.js`, which is protected.

### F4. Wrong-type input causes 500s on four routes (Low)

The server logged each one and kept serving.

| Route | Count | Input | Error |
|---|---|---|---|
| `POST /v1/campaigns` | 7 | `name` not a string | SQLite bind |
| `POST /v1/clearance` | 5 | `subject` not a string | SQLite bind |
| `POST /v1/campaigns/:id/preview` | 3 | object or array where text is expected | SQLite bind, `Unknown named parameter` |
| `POST /v1/jobs/drain` | 22 | `batch` not a number | `datatype mismatch` |

**Fix:** type checks before the database, returning 400. None of these routes is protected.

### F5. Calendar booking reports bad input as "calendar unavailable" (Low)

`POST /v1/calendar/book` with non-string fields returns `503 calendar_unavailable`, and the message carries the internal SQLite error. It should be a 400, and the internal message should not be returned.

### F6. Mailboxes accept addresses that are not email addresses (Low)

`POST /v1/mailboxes` stored `"-1.0"` and a 4,000-character string as addresses. Both were saved disabled with the dry-run provider, so nothing could send from them, but the address should be validated.

### F7. Idle connections are not timed out by the app (Low; mitigated by the proxy)

300 half-sent requests were still open after 12 s. Node's defaults close them after about 5 minutes. They did not slow other requests (health answered in 2 ms). Fly and Caddy limit this in production. Setting `server.headersTimeout` and `server.requestTimeout` (for example 15 s) would close them sooner.

### F8. All browser sessions share one rate-limit bucket (Low)

Signed-in browsers share the key `"session"`, 300 requests a minute in total. That is fine for one operator. A team of testers on one shared instance would throttle each other. API keys each have their own bucket.

### Already known, confirmed again

- Personal pages crash (500) for imported contacts: AI-3, `docs/TESTER-GUIDE.md` KI-1.
- No sign-out button: KI-2.

## What held under attack

- **Sending stayed disarmed.** No `sends` row, no `sequence.step` job, no contact, consent or personal page was created by 10,005 hostile requests.
- **No injection.** SQL-injection text, `<script>`, path traversal, a cloud-metadata URL and prototype-pollution keys were stored as plain text or rejected. Nothing executed, nothing was fetched, and `Object.prototype` was not polluted.
- **Validation that already existed held:** body cap (413), cross-site and JSON checks, the job-kind allowlist, the `credential_env` allowlist, the `daily_cap` range, refusal to remove a recipient's opt-out, and the 410 on the legacy send route.
- **Duplicate-send protection** held across processes in every trial (A1).
- **Memory** went from 97 MB to 145 MB over about 15,000 requests. That alone is not evidence of a leak; watch RSS on a long-running deployment.

## Suggested order

1. F2 + F4 + F5 + F6: input validation in unprotected routes. One small change set, each with a test.
2. F7: server timeouts (unprotected).
3. F1 and F3: approval items for the protected files, written up in `docs/PILOT-READINESS-ROADMAP.md`.
