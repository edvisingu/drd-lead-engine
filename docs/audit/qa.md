# QA audit: test suites, coverage, false passes, hermeticity

Branch `pilot-readiness/2026-11-19`. Auditor: QA agent (read-only; this file is the only write).
Every suite was run through `scripts/sandbox.sh` (env cleared, dummy `.env.test`, no network).

## 0. Headline findings

1. **The stated baseline is wrong.** The 12 non-UI suites pass with **736 checks**, not 625. I got the same total on two separate runs against HEAD and in `tmp/baseline-verify.log` (144+97+37+43+61+88+74+26+17+55+42+52). My one full `npm run verify` gave 734, because another agent had edited `server/test/api.test.js` in the working tree in the meantime (144 → 142, see 0.4).
2. **`test:ui` fails every time in the sandbox.** It times out after 30 s at `server/test/ui/flow.test.js:68` (`waiting for locator('[data-act="imp-template"]')`). The cause: `.env.test` sets `DRD_ADMIN_PASSWORD`, so the app shows the login screen, and the test never signs in. With that variable removed, the suite passes **14/14** on both runs (about 11 s). So `npm run verify` exits 1 in the sandbox.
3. **The UI suite skips silently.** If playwright-core or Chromium is missing, it prints `SKIP` and exits 0 (confirmed with `CHROMIUM_PATH=/nonexistent` → `SKIP: no chromium at /nonexistent`, rc=0). In that case `verify` reports green without running any browser check.
4. **The working tree changed during the audit.** Other agents edited `server/test/api.test.js` and `server/api/server.js`. In HEAD's `test.js`, lines 178–194 assert that the legacy `POST /v1/campaigns/:id/send` *delivers* (200, sent>0). The working-tree version asserts a 410. Whichever version is committed, the suite currently encodes the behaviour of the route it tests rather than an independent safety property. HEAD's version actually *locks in* the bypass route.
5. **Stray files appeared in the repo root:** untracked `undefined`, `undefined-shm`, `undefined-wal` (a SQLite DB opened with the literal path "undefined"). Their mtime (2026-11-19 20:12:42) falls in the same window as the test:ui run1 and other agents' activity. Later sandbox runs did not touch them, so I could not tie them to a suite. They are not gitignored.

## 1. Suite table

The check counts are the suites' own summary lines. Durations are wall-clock time, including `npm` start-up.

| Suite | Checks | Run 1 | Run 2 | Full verify | Duration | Skip / conditional paths | Env dependencies |
|---|---|---|---|---|---|---|---|
| `test` (server/test/api.test.js) | 144 (HEAD) | 144 passed, 0 failed | 144 passed, 0 failed | 142 passed (WT edited) | 0.70 / 0.78 s | `if (fresh2)` L217, `if (fresh3)` L278: 5 checks silently skip if no matching thread | Overwrites `DRD_ADMIN_PASSWORD`, `DRD_SESSION_SECRET` (L3-4); inherits `DRD_PUBLIC*`, `ANTHROPIC_API_KEY` (AI provider changes generated output) |
| `stress` | 97 | 97 passed | 97 passed | 97 passed | 0.92 / 0.95 s | none | Sets `DRD_PUBLIC_URL` *after* modules load (L96); 30 s wall-clock assertion L453 |
| `e2e` | 37 | ALL 37 PASSED | ALL 37 PASSED | ALL 37 PASSED | 0.30 / 0.34 s | none | Sets DB/URL/password; L131-133 depends on `GMAIL_REFRESH_TOKEN` and `GOOGLE_CLIENT_ID` being unset (if set, it attempts a real OAuth call) |
| `test:gmail` | 43 | 43 passed | 43 passed | 43 passed | 0.15 / 0.11 s | none | Deletes/restores `GOOGLE_CLIENT_*`; restore is skipped on throw |
| `test:runner` | 61 | 61 passed | 61 passed | 61 passed | 0.21 / 0.20 s | none | none |
| `test:replies` | 88 | 88 passed | 88 passed | 88 passed | 0.28 / 0.28 s | `if (r.hot)` L210 with `ok(...,true)` else-branch | Mutates `GOOGLE_CLIENT_*`, `GMAIL_REFRESH_TOKEN`; monkey-patches `https.request` without `finally` |
| `test:sequences` | 74 | 74 passed | 74 passed | 74 passed | 0.36 / 0.31 s | none | none beyond `DRD_PUBLIC_URL` |
| `test:calendar` | 26 | 26 passed | 26 passed | 26 passed | 0.17 / 0.22 s | none | `GOOGLE_CLIENT_ID` deleted/restored; relies on system tz database (America/Toronto) |
| `test:unsub` | 17 | ALL 17 PASSED | ALL 17 PASSED | ALL 17 PASSED | 0.30 / 0.29 s | none | Inherits `DRD_ADMIN_PASSWORD` (harmless here) |
| `test:exposure` | 55 | 55 passed | 55 passed | 55 passed | 0.45 / 0.45 s | none | Forces `DRD_PUBLIC=1`; **writes `server/.dev-token` decoy into the repo** |
| `test:assets` | 42 | 42 passed | 42 passed | 42 passed | 0.41 / 0.34 s | none | Sets `DRD_VIDEO_HOSTS`, password |
| `test:transport` | 52 | 52 passed | 52 passed | 52 passed | 0.48 / 0.45 s | none | Mutates `GMAIL_REFRESH_TOKEN` (via `_SAVED` var), `GOOGLE_CLIENT_ID` |
| `test:ui` (sandbox env) | 14 | **TimeoutError, rc=1** | **TimeoutError, rc=1** | TimeoutError | 34.3 / 34.5 s | `SKIP` + exit 0 if no playwright-core / Chromium | **Inherits `DRD_ADMIN_PASSWORD`**, `CHROMIUM_PATH` |
| `test:ui` (with `DRD_ADMIN_PASSWORD` unset) | 14 | ALL 14 PASSED | ALL 14 PASSED | n/a | 11.6 / 11.0 s | as above | as above |

Full verify (run once): rc=1 after 39 s. 12 suites passed (734 checks, with the working-tree test.js), then test:ui timed out.
**Flakiness:** none seen. Every non-UI suite gave the same count and result on both runs. The UI suite relies on fixed `waitForTimeout` sleeps (900–1800 ms), so it is timing-sensitive on a loaded machine. It did not flake in 2 runs.

## 2. Coverage map

Legend: D = called directly; H = exercised over HTTP; I = indirect only; no entry = not exercised.

| Module | Suites | Covered well | Not covered / high-risk gaps |
|---|---|---|---|
| `sending.js` | stress (D), transport (D), sequences/assets/replies (I), test (H) | demo/consent/armed gates, cap, gap, 2% vs 10% bounce, unsubscribe, footer, drafts, async in-flight cap | **`enforceHealth` threshold boundaries** (exactly 2%/4% bounce, 0.1%/0.3% complaint, exactly 20 sends `minSendsForRate`, 7-day window roll-off). **Warn alerts (`bounce_rate_warn`, `complaint_rate_warn`) are never asserted**, although the stress section is titled "Warn before pause". No complaint-rate pause test. `settle` on an unknown/already-settled id. `unsubHeaders`, `lastSendAt`, `brandLegalName` are not asserted directly |
| `readiness.js` | stress (D), e2e (H), transport (D), ui | has_real_contacts, no_demo_data, consent_coverage, sender_identification, has_active_mailbox, clearance_recorded, email_authentication (unverified), transport_available/configured, sender_send_as | **`arm()` refusal is never checked per check.** Every refusal test has several failing checks at once, so a check that stopped blocking would go unnoticed. Never asserted: `no_critical_alerts`, `mailboxes_paused`, `mailbox_timezone`, `unsubscribe_url`, `consent_expiring`, `org_not_found`. **The successful arm path (`send_armed=1` + audit row) is never tested.** No disarm test. `checkDomain` with real SPF/DMARC records (stub `dns`) is untested |
| `server.js` legacy `POST /v1/campaigns/:id/send` | test (H) | HEAD: asserts it sends (bypass locked in). WT: asserts 410 | Needs a permanent "no trace" test whichever way it lands (see QA-2) |
| `calendar.js` | calendar (D) | mergeBusy, findSlots, describeSlots, freeBusy w/o creds | **`offer`, `book`, invite creation, `POST /v1/calendar/book`, `GET /v1/calendar/slots`: zero tests.** test.js's `/v1/meetings` is the separate local-meeting route. No DST-transition test (only October) |
| `purge-demo.js` | stress §20 | demo contacts removed, real contacts count unchanged | Only `contacts` is asserted. Not checked: sends, consents, conversations, messages, meetings, suppressions (must **not** be purged), research_reports, or the `demo_data` org flag. CLI exit codes. Idempotency (second run) |
| `importer.js` | stress, e2e, ui | required columns, basis validation, expired consent, dupes, 5000 rows | `parseCsv` edge cases: quoted commas, embedded newlines/CRLF, BOM, header case/whitespace, empty trailing columns, non-UTF-8. `registerVerifier` / MX verification path (always `skipMx`). Formula-injection cells (`=HYPERLINK`). Attach to a contact already suppressed |
| CSV export (client `app.js:125 exportCSV`) | none | none | **No test.** Escaping of quotes/newlines, formula injection, `downloads` capability fallback to blob |
| `transports/gmail.js` | gmail (D), transport (stub https), replies (stub) | MIME, headers, injection, 403, socket error, per-mailbox token | **Token refresh failure** (`invalid_grant` hint L210-213), OAuth 5xx, **429/quota** (L376), **request timeout** (L183), **invalid JSON body** (L179 swallowed → `json` null), `accessToken` caching/expiry |
| `ai.js` | test (I, deterministic only) | none specific | **Provider fallback** (L76/117/145 `_fallback`): never exercised with a throwing client. SDK-missing branch. Output schema validation of the model reply |
| `assets.js` | assets (D+H) | approval, edit-after-approval, unsubscribe, revoke, expiry, CSP, escaping | `draftFromResearch`, `ensure`, `list`. Public page edge cases: expired page over HTTP (only `linkFor` with a future `now`), malformed/overlong token, HEAD/POST to `/p/`, load counting under repeated fetch, page for a contact whose consent later expires (vs unsubscribes), brand legal-name override on the page |
| `replies.js` | replies (D, stubbed https), sequences (I) | quoting, opt-out patterns, auto-reply, matching, idempotency, partial poll failure | Pagination (`nextPageToken`), poll with >max messages, multipart/HTML-only bodies, charset |
| `runner.js` | runner (D) | lease, retries, dead, recurring, priority | `start()` loop / timer shutdown. Real two-connection claim race (both claims happen on one connection, synchronously). Handler that never resolves (lease expiry while still running → double execution) |
| `sequences.js` | sequences, transport, assets | render, enrol, exit on reply/suppression, windows, OOO | `dryRunSequence`, `contextFor`, `/preview`, `/sequence`, `/enrol`, `/status` HTTP routes untested. DST window edge |
| `consent.js` | stress (D) | expiry by basis, revoke, brand scope | `validate` directly, `coverage` numbers, `consent_expiring` horizon, `POST /v1/contacts/:id/consent` route |
| `db.js` | all (I) | triggers for suppression scope, unique idempotency index | `migrate`/`ADDED_COLUMNS` on an old schema file. **No `busy_timeout` is set (db.js:6 only WAL)**, and nothing tests SQLITE_BUSY |
| `server.js` routes with **no test at all** | none | none | `PATCH /v1/autopilot`, `/v1/icps*`, `/v1/segments`, `/v1/auth/logout`, `/v1/alerts*` (ack), `/v1/sends/skip-report`, `/v1/imports*`, `/v1/consent/*`, `/v1/contacts/:id/consent`, `/v1/pipeline`, `PATCH /conversations/:id/pipeline`, `/v1/campaigns/:id/{sequence,preview,enrol,status}`, `/v1/jobs/drain`, `/v1/jobs/:id/revive`, `GET /v1/replies`, `/v1/calendar/*`, `GET /v1/clearance` |
| `load-campaign.js`, `seed.js` | test (seed only) | seed used as a fixture | `load-campaign` untested. Seed `force` semantics untested |
| `client/app/` (client) | ui (one path) | import, readiness, arm refusal | Everything else: inbox, campaigns, sequences, assets, calendar, alerts, export, login screen (the very screen that breaks the suite in the sandbox) |

## 3. Tests that can pass falsely

| # | File:line | Problem |
|---|---|---|
| F1 | `server/test/exposure.test.js:101` | `ok("nosniff is set on static replies", true)`: a tautology (the real check is L102-104). The `r` on L100 is unused |
| F2 | `server/test/replies.test.js:214` | `ok("a non-hot intent does not raise a hot alert", true)`: a tautology. Also, if the classifier stops marking pricing questions hot, the hot-alert assertion at L211 silently disappears |
| F3 | `server/test/api.test.js:217`, `:278` | `if (fresh2) {...}` / `if (fresh3) {...}`: 5+ assertions (unsubscribe classification, auto-suppress, suppression row, reply-to-suppressed 409, newly subscribed hook) vanish without a FAIL if the seed changes. The working-tree edit makes threads easier to miss |
| F4 | `server/test/ui/flow.test.js:23`, `:26` | `SKIP` → `process.exit(0)`. `verify` cannot tell "skipped" from "passed" |
| F5 | `server/test/ui/flow.test.js:134-135` | "the system did NOT become armed" is true when no `.pill` elements exist at all (for example a blank or crashed view) |
| F6 | `server/test/ui/flow.test.js:133` | `/Refused\|readiness/i` matches any toast that mentions readiness, including unrelated ones |
| F7 | `server/test/exposure.test.js:124-127` | It regex-greps `server.js` source for `!ADMIN_PASSWORD && !PUBLIC && isLoopback(req)`. An equivalent refactor fails it, and a semantically broken guard with the same text passes it. L128-129 `new Function` evaluates a source slice, so it tests text and not the running server |
| F8 | `server/test/stress.js:175`, `:511`; `e2e.js:73-74` | Arm refusal only asserts `ok===false` / `checks.length>0`. Several checks fail at once, so any single blocking check could be deleted without a test failing |
| F9 | `server/test/stress.js:273-297` | The section is titled "Warn before pause", but no warn alert is asserted, only the pause at 10% |
| F10 | `server/test/stress.js:529-530` | The "concurrency" test is microtask interleaving on one synchronous DB handle with the synchronous dryrun transport, so it cannot race. Only `transport.test.js:255-292` (async transport) really tests in-flight accounting |
| F11 | `server/test/runner.test.js:177-178` | "Two workers cannot claim the same job" runs two sequential `claim()` calls on one connection. It cannot exercise a real race between processes |
| F12 | `server/test/stress.js:453` | `ms < 30000` is a wall-clock assertion. It is generous now (about 0.3 s), but it is machine-dependent |
| F13 | `server/test/sequences.test.js:391`, `:393`; `runner.test.js:261` | `=== 0 \|\| === null`, `Array.isArray(...)`, `Array.isArray(st.dead)`: these assertions hold for almost any output |
| F14 | `server/test/e2e.js:118` | It accepts 401 **or** 403 for unauthenticated access, which hides a change in auth semantics |
| F15 | `server/test/api.test.js:362` | `typeof org_legal_name === "string"` passes for an empty string |
| F16 | `server/test/api.test.js` (HEAD) `:178-194` | It asserts the ungated legacy send *works*, which locks in a consent and suppression bypass as "passing" |
| F17 | `server/test/e2e.js:30`, `unsubscribe.test.js:42`, `exposure.test.js:57`, `ui/flow.test.js:42`, `replies.test.js:546` | An async `listen` callback / IIFE with no `.catch`. A thrown TypeError becomes an unhandled rejection: Node 22 exits non-zero (good), but with no summary line, and the temp dirs and the `.dev-token` decoy are left behind. The UI case also leaves a Chromium process to the OS |
| F18 | `server/test/transport.test.js:43` | A global `unhandledRejection` recorder. It is mitigated by the L396 and L405 checks, but a rejection that arrives after L396 is swallowed |

Hard-coded dates (`Date.UTC(2026, 9, 12)` in calendar and sequences, `Date.UTC(2026, 9, 13)` in replies, `2019-01-01` in stress) are used as explicit `now`/`from` inputs, so they stay deterministic. The exception is `calendar.test.js:135`, `freeBusy(Date.now())`, which is harmless. `today = new Date().toISOString()` (UTC) in stress, e2e and ui could disagree with server-side local-date logic around midnight in non-UTC zones.

## 4. Silent skips and code that may not run

- `ui/flow.test.js:20-26`: two SKIP paths, both exit 0, and `verify` has no skip accounting. Proposal: exit 77 or fail unless `DRD_ALLOW_UI_SKIP=1`.
- `test.js:217`, `:278`: conditional blocks (F3).
- `replies.test.js:210-215`: one branch of the if/else is a tautology.
- `exposure.test.js:53-54`: the decoy is written only when no `.dev-token` exists. In this checkout a real `server/.dev-token` exists (shared, rewritten by `seed.js` and by other agents), so the test runs against whatever that file holds at that moment.
- Network halves that are explicitly not covered (as the suites themselves say): the Gmail OAuth/API, Calendar freeBusy/insert, DNS SPF/DMARC (always `skipDns`), MX verification (always `skip_mx`).
- `verify` is an `&&` chain. The first failure hides every later suite's result: in the sandbox, test:ui is last, so this happens to cost nothing today.

## 5. Hermeticity

| # | Issue | Where |
|---|---|---|
| H1 | **Env inheritance.** `.env.test`'s `DRD_ADMIN_PASSWORD` breaks test:ui. Suites that do not set `DRD_PUBLIC`, `DRD_ADMIN_PASSWORD`, `GOOGLE_CLIENT_ID`, `GMAIL_REFRESH_TOKEN` or `ANTHROPIC_API_KEY` change behaviour with the developer's shell. If a developer's real `GOOGLE_CLIENT_ID` + `GMAIL_REFRESH_TOKEN` are set, `e2e.js:131` would make a **real OAuth call**. `test.js` would use the Claude provider when `ANTHROPIC_API_KEY` is set (non-deterministic content, real spend) | flow.test.js, e2e.js, test.js |
| H2 | **The repo is written to.** `exposure.test.js:52-54` writes `server/.dev-token` and removes it only on the success path (L221). `server/.dev-token` is also overwritten by `seed.js`, so concurrent agents or suites invalidate each other's tokens. It is a shared mutable secret file in the source tree | exposure.test.js, seed.js |
| H3 | **Stray DB in the repo root:** `undefined`, `-shm`, `-wal` (1.1 MB WAL), untracked and not gitignored. Something opened a DB with the path string "undefined". I could not attribute it | repo root |
| H4 | `db.js:298` reads `DEFAULT_DB` from `DRD_DB_PATH` **at require time**. Suites that set the variable after any earlier `require("./db.js")` would silently use `server/drd.db` (the real dev DB). Today every suite sets it first, which is fragile | db.js |
| H5 | **Temp cleanup only on the success path.** test.js L422 (and the three files share a single `try`), stress L708, runner L297, sequences L408, assets L225, transport L403, replies L544. `e2e.js`, `unsubscribe.test.js` and `ui/flow.test.js` **never** delete their `mkdtemp` dirs. The UI screenshot goes to a fixed `os.tmpdir()/drd-uiflow.png`, shared between concurrent runs | various |
| H6 | Ports: everything uses `listen(0)`, so ports are dynamic. Servers are closed only on the happy path. `assets.test.js:210` closes the server without awaiting it. No fixed-port issues | none |
| H7 | **Process-global mutation without `finally`.** `https.request` monkey-patching in `replies.test.js:365-407`, `:453-500`; `process.env` save/restore in gmail, replies and calendar; the `sending.registerTransport` registry (stress "faux-draft", transport "gmail-draft" re-registered 5 times); and `runner.register` re-registering "ordered". Sections depend on each other's DB state (stress shares one DB across 20 sections; §20 closes it) | various |
| H8 | No `busy_timeout`. Two suites using the same `DRD_DB_PATH` (for example `.env.test`'s path, if a suite ever falls back to it) or an agent running the server at the same time would hit SQLITE_BUSY immediately | db.js |

## 6. Missing failure-mode tests

- **DB:** SQLITE_BUSY / locked DB during `send` (does a send get recorded twice or lost?); disk full or readonly DB; migration from an older schema.
- **Gmail:** token refresh `invalid_grant`, OAuth 500, **429 and quota** (should retry, not FAIL and block the lead), request timeout, non-JSON or HTML error body, draft created but response lost (idempotency on retry → duplicate draft or email).
- **AI:** provider throws, times out, or returns malformed JSON → the deterministic fallback is used and marked `_fallback`, with no double billing of credits.
- **Crash or restart in the middle of a job:** a process killed *after* the transport accepted the message but *before* `sends` was updated. On lease expiry, does the step re-run and send a second email? No test covers "at-most-once delivery across a restart".
- **Concurrent jobs:** two runner processes (two DB connections) draining the same queue; `jobs/drain` HTTP called concurrently with `runner.start()`.
- **Partial reply ingestion:** covered for fetch/ingest errors. Not covered: a crash between suppression and the inbound marker, or pagination stopping mid-page.
- **Malformed requests:** the good parts are covered (bad JSON, 413, malformed cookies, aborted body). Missing: wrong content-type, arrays where objects are expected, huge `limit`/`max` params, unicode/CRLF in IDs, and HEAD/OPTIONS on public routes.

## 7. Prioritised test backlog

| ID | Sev | Test to add | What it must prove |
|---|---|---|---|
| QA-1 | Critical | Make test:ui hermetic: the test sets or clears `DRD_ADMIN_PASSWORD` itself, and either logs in via the UI or clears the variable before requiring server.js. Fail (not exit 0) when the browser is missing unless `DRD_ALLOW_UI_SKIP=1` | `verify` is green in the sandbox and cannot be green without running the UI |
| QA-2 | Critical | Legacy `POST /v1/campaigns/:id/send` regression (whichever version lands): for an armed org with a demo contact, a suppressed contact and a no-consent contact | Response is 410 (or refusal); zero `sends` rows, no lead status change, `campaigns.sent`/spend/credits unchanged, no conversation written |
| QA-3 | Critical | `readiness.arm` refusal, one test per blocking check: start from a fully passing fixture (stub DNS pass), break exactly one check, assert refusal names only that key; then the all-pass case arms and writes an audit row, and disarm works | Every blocking check really blocks on its own; arming is possible at all |
| QA-4 | Critical | `enforceHealth` boundaries: 19 vs 20 sends; bounce 1.99/2.00/3.99/4.00 %; complaint 0.1/0.3 %; sends older than 7 days drop out | Warn alerts fire at warn lines, pause at pause lines, nothing below the floor, the window rolls |
| QA-5 | High | Restart in the middle of a send: transport resolves OK, process is "killed" before `sends`/lead update (simulate by throwing after the transport call), lease expires, drain again | No second delivery for the same (campaign, contact, step); the state is reconciled or flagged for a person |
| QA-6 | High | Gmail failure matrix with the stubbed https: invalid_grant on refresh, 429, 500, timeout, non-JSON body | 429/5xx/timeout → retry_later without blocking the lead; invalid_grant → permanent with the reconnect hint; no unhandled rejection; nothing counted against the cap |
| QA-7 | High | Calendar `offer`/`book` + `POST /v1/calendar/book` with stubbed freeBusy/insert: busy race, demo contact, suppressed contact, freeBusy error | Never books into busy time; an unreadable calendar is an error; the invite goes only to an eligible contact; the meeting row and webhook are written once |
| QA-8 | High | Purge-demo completeness: seed demo plus real data across every table, including suppressions and audit, then purge twice | All demo rows gone from every table; suppressions/real consents/sends untouched; idempotent; org `demo_data` flag cleared |
| QA-9 | High | SQLITE_BUSY: hold a write lock from a second connection during `sending.send` and the import | Fails loudly (or waits via busy_timeout), with no half-written send or consent; drives adding `PRAGMA busy_timeout` |
| QA-10 | High | AI provider fallback: inject a client that throws, times out, or returns garbage, for classify/generate/research | The deterministic result is returned with `_fallback`; an opt-out reply is still classified as Unsubscribe and suppressed; credits are billed once |
| QA-11 | Medium | Importer edge cases: quoted commas, embedded newlines, CRLF, BOM, header whitespace and case, formula cells, a suppressed address in the file, non-UTF-8 | The parser matches RFC 4180; suppressed rows are rejected with a reason; formula cells are neutralised or flagged |
| QA-12 | Medium | Client `exportCSV` (unit test via jsdom or Playwright) | Quotes and newlines are escaped; `=+-@` cells are prefixed; the blob fallback works when the downloads capability is absent |
| QA-13 | Medium | Assets public page edge cases over HTTP: expired (fake clock), consent expired without an unsubscribe, malformed or overlong token, HEAD request, brand legal-name override | 410/404 as appropriate, no brief leakage, footer identity correct |
| QA-14 | Medium | Two-connection runner race: two `open()` handles claim concurrently in a worker thread | No job is claimed twice across connections |
| QA-15 | Medium | HTTP coverage for the routes with no test (list in §2), at least auth + happy + 400 path each | Every authenticated route refuses anonymous access and validates input |
| QA-16 | Medium | Replace the tautologies and soft assertions (F1, F2, F5, F13–F15). Turn `if (freshN)` into hard `ok(!!freshN)` | No assertion can pass vacuously |
| QA-17 | Low | Hermetic harness: each suite starts with a scrubbed env (or `verify` runs under `sandbox.sh`), cleans `mkdtemp` in `finally`, puts the decoy in a temp served root, never under `server/`, and uses a unique screenshot path | Suites are order- and env-independent and leave no files behind |
| QA-18 | Low | DST tests for calendar slots and sequence windows (the March/November transitions in America/Toronto) | No slot or send lands outside local hours on transition days |

### Status of the backlog (2026-12-23)

Done earlier: QA-3, QA-4, QA-6, QA-13 (see `docs/PILOT-READINESS-ROADMAP.md` item 15).

- **QA-5 done.** `transport.test.js` "A restart in the middle of a send never sends the step twice". The transport never settles, the lease is expired, and a fresh `sequences.js` stands in for the new process: no second wire call, one sends row, the lead goes to NeedsReview with exactly one critical alert, and a third drain changes nothing. In the same process the reclaimed job returns `in_flight` with no alert. Treating a QUEUED prior as safe makes 6 checks fail.
- **QA-7 done.** `calendar.test.js` "Offer and book against a stubbed Google, and the HTTP routes". `offer` never puts a slot in or next to a busy block, and an unreadable calendar throws. `book` refuses time taken since it was offered and releases the reservation; a freeBusy 500 throws and releases it. Over HTTP: 400 without a start, 409 for a suppressed contact (Google not asked), 201 once with one invite and one Confirmed row, 409 `meeting_exists` on a second call, 503 when Google fails; `GET /v1/calendar/slots` is 503 (permanent) without credentials. Dropping the busy re-check and the unreadable-calendar check makes 9 checks fail. **Not applicable:** "the webhook is written once". Booking fires no webhook at all (neither `calendar.book` nor its route calls `fireWebhook`); a check pins that, and whether booking should fire `meeting.booked` is the owner's call.
- **QA-16 done for F1, F2, F3, F13, F14, F15.** Each one is now a hard assertion, and each was shown to fail once with a wrong expected value (`tmp/review-2026-12-23/qa16-mutate.sh`, 10 of 10 caught). **F3 had been hiding a skipped check:** `fresh3` looked for a conversation with status `Sent`, which the seed never produces, so "newly subscribed hook receives its event" had not run. It now picks any open thread and counts `lead.replied` deliveries before and after. F5 and F6 (UI suite) are not done: Playwright isn't installed here, so a change can't be watched to pass or fail (D15).
- **QA-12 done.** `client.test.js` "CSV export runs the real csvCell and exportCSV". The two functions are cut out of `client/app/core.js` by brace matching and run in a vm with browser stand-ins (no jsdom, D14): quoting, doubled quotes, embedded CR/LF, the formula prefix for `= + - @`, tab, CR and LF, the downloads path, the `.txt` retry, "declined" (silent), other failures, and the Blob path (no capability, or `use()` rejecting). **Fixed:** a leading LF was not prefixed (1 check failed on the old `core.js`). `dist/drd-lead-engine.html` is not rebuilt (D17), so it still has the old regex until `npm run build`.
- **QA-11 done.** `stress.js` "Import — CSV edge cases parse as RFC 4180 says": quoted commas, embedded newlines, doubled quotes, CRLF, lone CR, CRLF inside quotes, BOM, header whitespace and case, blank rows, short rows, no final newline; end to end: a suppressed address in the file is rejected with reason `suppressed`. **Fixed:** lone-CR files (old Mac exports) collapsed into one header row, so the whole file was refused for missing columns (1 check failed on the old `importer.js`). A stray CR inside an unquoted field now ends the row; both halves then fail validation and are rejected, never accepted wrongly. **Pinned, not changed:** formula cells are stored verbatim and neutralised on export (QA-12), not flagged at import; a Latin-1 file arrives as a string with U+FFFD in place of the lost character and is accepted. Flagging either at import is the owner's call.
- **QA-14 done.** `runner.test.js` "Two connections in two threads never claim the same job". Two `worker_threads`, each with its own `open()` connection, claim 200 jobs one at a time. No id is claimed twice, all 200 are claimed, both threads get work (about 100 each), no error, and the `jobs` rows agree. Stable over 10 runs. A claim with a deferred `BEGIN` and no state re-check makes the error check fail. **Finding (frozen `db.js`, not changed):** two `open()` calls at the same moment on an existing WAL database fail with "database is locked" in 17 of 20 rounds, because `PRAGMA journal_mode = WAL` runs before `PRAGMA busy_timeout = 5000`. With `busy_timeout` first: 0 of 20. In practice that's a CLI (`npm run readiness`, `backup`) started while the server is writing. The test opens its two connections one after the other; the proposed one-line diff is in NOTES.md.
- **QA-17 partly done.** `server/test/support/clean-env.js` removes Google, Gmail (including per-mailbox `GMAIL_REFRESH_TOKEN_*`), Anthropic and auth settings (`DRD_ADMIN_PASSWORD`, `DRD_PUBLIC`, ...) before anything else loads. All 17 `verify:server` suites and the UI suite load it first, and `layers.test.js` fails if a suite doesn't (checked by removing it from one suite). With fake `GMAIL_REFRESH_TOKEN`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and `ANTHROPIC_API_KEY` exported, `verify:server` passes. `e2e.js` and `unsubscribe.test.js` now remove their `mkdtemp` folders on every exit, crash included. The UI screenshot goes beside that run's own database (`drd-uiflow-<pid>.png`) instead of a fixed shared path; the UI suite itself was not run (no Playwright here). **Not done:** moving the exposure decoy out of `server/` needs a configurable served root (a restructure, D16), and the other suites' success-only cleanup (H5) is unchanged.
- **QA-15 done (auth + 400 + reads; no happy paths for drain, calendar, autopilot or arming).** `api.test.js` "Route table: the routes with no other HTTP test". All 31 routes from §2 (plus `POST /v1/readiness/arm`) refuse an anonymous caller with 401, and those calls change nothing (audit rows, autopilot, `send_armed`, queued jobs, an open alert). Nine routes refuse bad input with their 400 code, unknown ids are 404 (409 for revive), and 13 reads answer 200. Making `/v1/segments` public, or dropping the clearance validation, fails the table. `POST /v1/auth/logout` is public by design (anonymous 200). `PATCH /v1/autopilot` and `PATCH /v1/icps/:id` validate nothing (any body is read as a boolean), so they have no 400 case.

---
Raw logs from this audit are in the auditor's scratchpad (outside the repo). The run commands were `scripts/sandbox.sh npm run -s <suite>` (twice each), `scripts/sandbox.sh env -u DRD_ADMIN_PASSWORD node --no-warnings server/test/ui/flow.test.js` (twice), and `scripts/sandbox.sh npm run verify` (once).
