# Handoff: Windows parity for `npm run verify`

**Branch:** `student-build/phase1-safe-parallel`
**Date:** 23 November 2026
**Author:** Claude Opus 5 session, driven by Andre
**Status:** two changes applied, **uncommitted**, awaiting review. One open question.
**Sending:** still **NOT ACTIVATED**. Nothing here arms, sends, or loosens a gate.
**Read in order:** this file -> [`AUDIT-whitelabel-readiness.md`](AUDIT-whitelabel-readiness.md)
-> [`AUDIT-security-and-abuse.md`](AUDIT-security-and-abuse.md).

---

## 1. Summary

On Windows / Node 24.14.0, `npm run verify` did not produce the 930 checks that
`docs/STUDENT-BUILD-REPORT.md` reports. It **crashed**, twice, and each crash
killed the `&&` chain so the suites after it never ran.

| | Before | After |
|---|---|---|
| Checks passing | 774 | **938** |
| Checks failing | 0 | **1** (honest failure, §5) |
| Not executed | 127 | 0 |
| Process crashes | 2 | **0** |
| `npm run verify` | aborted at `e2e` | runs all 14 suites |

Nothing was wrong with the product. All three problems were in the test harness
and the Windows environment. **§6 is the part worth reading** — the first
diagnosis was wrong, twice, and how that got caught is the transferable lesson.

---

## 2. Environment

| | |
|---|---|
| OS | Windows 11 Pro 10.0.26300 |
| Node | v24.14.0 (repo needs >= 22.5 for built-in `node:sqlite`) |
| Install | `npm install` — 4 packages, 0 vulnerabilities |
| Port | **8788** (`PORT=8788 npm start`); 8787 was held by another local service |
| Demo DB | 268 companies, 696 contacts, 5 campaigns, 193 leads, 35 conversations, 20 meetings |

---

## 3. There is no product defect here

State this plainly, because two intermediate diagnoses in this session claimed
otherwise and both were wrong.

Probed against the **running server in its own process**, on the **original
unmodified code**, an oversized import is refused correctly and the refusal is
delivered:

```
LIVE  6 MB, keep writing        wrote=393216  recv=596  status=413
LIVE  6 MB, stop on response    wrote=327680  recv=596  status=413
LIVE  fetch()                   status=413  body={"error":"payload_too_large","limit_bytes":5242880}
```

An operator who imports an oversized CSV gets a proper 413 with the limit in
it. The cap works, the error message arrives, and `fetch` handles it cleanly.

**Every failure in this document only occurs in-process.** Each suite in this
repo boots the server inside the test's own event loop. Client and server then
share one loop, so a large client write and the server's socket close serialise
against each other, and on Windows the RST wins and discards the response the
client had not yet read. That is a property of the test harness, not of the
server.

---

## 4. The two changes

### 4a. `server/api/server.js` — flush before closing (1 line)

```diff
       const tooLarge = () => {
         // Close the connection rather than read the rest of an oversized body.
-        res.on("finish", () => req.destroy());
+        res.on("finish", () => { const sock = req.socket; if (sock) sock.end(); });
         return send(413, { error: "payload_too_large", limit_bytes: limit }, { connection: "close" });
       };
```

`res.on("finish")` fires when the response reaches the socket, not when it
reaches the peer. `req.destroy()` sends an RST, and an RST discards whatever is
still queued to send. `socket.end()` sends FIN *after* flushing, so the
response gets out and the connection still closes without reading the rest of
the body. Original intent preserved; only the discard is removed.

**Effect:** `test:exposure` goes from crashing at check 69 of 77 to **77 passed,
0 failed**, deterministically.

**Honest caveat:** this is a correctness improvement on its own terms — a server
should not discard a response it just composed — but **no production failure was
observed that it fixes** (§3). It is justified by in-process test determinism,
not by a field bug. That is why it needs a decision rather than a merge.

`server.js` is **not** in the frozen set.

### 4b. `server/test/e2e.js` — read the response while still writing

The 6 MB probe used `fetch` and let the rejection escape:

```js
r = await call("POST", "/v1/import", { csv: "x".repeat(6*1024*1024) });
```

In-process, the server refuses on `Content-Length` alone without reading the
body, the client is still pushing megabytes into a socket nobody is reading,
TCP answers post-FIN data with RST, `fetch` rejects, and **nothing catches it**,
so the whole suite dies at check 35 of 64.

Replaced with a raw-socket `callRaw` that writes the body in 64 KB chunks,
stops the moment the server starts replying, and parses the status line from
whatever arrived. This asserts the cap rather than waiving it: a server that
failed to refuse would answer 200 or 400 here, not 413.

**Effect:** no crash. All 64 checks run, deterministically, with 1 failing (§5).
That is a strictly better outcome than a crash, which hid 29 checks in this
suite and 127 across the run.

---

## 5. The one remaining failure — needs a decision

```
e2e:  FAIL a 6 MB body is refused with 413        (63 passed, 1 FAILED)
```

The server does refuse — its log records the 413 — but in-process the client
receives **zero bytes** before the reset, so the test cannot read the status it
is asserting. Measured in isolation, with the body written three different
ways:

```
A  blind single write, full 6 MB     wrote=6291466  recv=0  err=ECONNRESET
B  chunked write, keep writing       wrote=327680   recv=0  err=ECONNRESET
C  chunked, stop on first response   wrote=327680   recv=0  err=ECONNRESET
```

6 MB is simply too much to have in flight: the loop is saturated by the client's
write, so the client never processes a read before the reset lands. The same
probe against a separate process succeeds every time (§3).

**Three ways to close it. This is the open question (Q1).**

1. **Assert on the declared length.** The cap triggers on
   `Number(req.headers["content-length"]) > limit` *before* any body is read, so
   the test can declare `content-length: 6291466` and write only a few bytes.
   Verified to return a clean 413. Cheapest fix, and still exercises the real
   code path — but it stops covering the case where a client actually sends the
   bytes. `test:exposure`'s chunked check already covers the streaming cap.
2. **Boot the server in a child process for this check.** Faithful to
   production, and §3 shows it would pass. Costs a process spawn and some
   harness plumbing.
3. **Leave it failing on Windows** and treat Linux CI as the gate. Costs nothing
   and documents a real platform limit, but hands the student a red suite on
   day one, which is how the original crash went unnoticed.

Recommendation: **(1)**, with a comment recording that the streaming path is
covered in `test:exposure`.

---

## 6. How the diagnosis went wrong twice

Worth reading before trusting any of the above.

**Wrong diagnosis #1 — "`fetch` behaves differently on Windows, patch the
test."** The obvious reading of the crash. Acting on it would have taught the
test to tolerate a missing response and turned the check green while the
question of whether the 413 is ever delivered went unexamined. Two test-side
patches were written on this theory and both were reverted.

**What broke it:** refusing to accept the server's own log as evidence. The line
`POST /u/[token] 413 0ms` is true and useless — the server composed a 413 and
then destroyed it. Only a raw socket read showed the truth:

```
POST /u/[token] 413 0ms          <- server logged a 413
    [raw] bytes=0 head=""        <- the client received nothing
```

**Wrong diagnosis #2 — "this is a production bug, operators get a reset instead
of a 413."** Stated confidently in the first draft of this file. Also wrong, and
worse, because it attributed a harness artifact to the product.

**What broke it:** probing the separate-process server instead of only the
in-process one (§3). Clean 413 every time, on unmodified code. A third claim —
that `e2e` passed 64/64 after the `server.js` fix — came from a single run and
collapsed to 5 crashes out of 5 on repeat.

**Three rules fall out:**

1. **A test that fails on one platform is a hypothesis, not a diagnosis.** Find
   out which side is wrong before changing either.
2. **A log line is not an observed outcome.** The server saying it answered is
   not the client receiving an answer.
3. **One green run is not a result.** Both false conclusions here survived
   exactly one run and died on the fifth.

---

## 7. Running the UI suite on Windows

`server/test/ui/flow.test.js` looks for Chromium at `CHROMIUM_PATH`, falling back to
`/opt/pw-browsers/chromium` — a Linux path, so Windows always skipped its 25
checks and `verify` reported NOT EXECUTED.

Installed **without touching `package.json`**, since the repo is deliberately
zero-dependency:

```bash
npm i --no-save playwright
npx playwright install chromium
export CHROMIUM_PATH="C:/Users/user/AppData/Local/ms-playwright/chromium-1255/chrome-win64/chrome.exe"
```

Result: **ALL 25 UI FLOW CHECKS PASSED**, driving real Chromium. No code change
was needed.

`npm i --no-save` does not persist: a later `npm ci` or `npm install` drops
`playwright` and the suite returns to skipping. See Q2.

---

## 8. Final suite state

| Suite | Checks | Result |
|---|---|---|
| `test` | 165 | pass |
| `stress` | 97 | pass |
| `e2e` | 64 | **63 pass, 1 fail** (§5) — was crashing at 35 |
| `test:gmail` | 43 | pass |
| `test:runner` | 61 | pass |
| `test:replies` | 111 | pass |
| `test:sequences` | 96 | pass |
| `test:calendar` | 38 | pass |
| `test:unsub` | 22 | pass |
| `test:exposure` | 77 | pass — was crashing at 69 |
| `test:assets` | 46 | pass |
| `test:transport` | 82 | pass |
| `test:ops` | 13 | pass |
| `test:ui` | 25 | pass — was skipping (§7) |
| **Total** | **939** | **938 pass, 1 fail, 0 crashes** |

Note the totals have drifted from the docs: `test` reports 165, not the 155 in
the README, and the full count is 939, not 930. Worth reconciling.

---

## 9. How to run it

```bash
cd C:\Users\user\drd-lead-engine
npm install
npm run seed                 # demo DB, sets DRD_DEMO=1, never on a real DB
PORT=8788 npm start          # http://127.0.0.1:8788, loopback only
npm run verify               # all 14 suites; set CHROMIUM_PATH first (§7)
npm run readiness            # print the go-live gate
npm run purge-demo           # remove the 696 generated contacts
```

The readiness gate reports **8 blocking failures, `canArm: false`** on the demo
database. That is correct. Top two: `no_demo_data` (696 generated contacts
present) and `has_real_contacts` (0 real). Seeded contacts carry `origin='demo'`
and the send path refuses them unconditionally.

Startup prints `AI: deterministic` because `ANTHROPIC_API_KEY` is unset, so
drafting is fixed output and nothing is billed.

---

## 10. Next handoff — open items

**Q1. Decide how `e2e`'s 6 MB check should assert in-process** (§5). Three
options, recommendation is (1).

**Q2. Decide the Windows UI-test story** (§7): commit `playwright` as a
devDependency and add a Windows path to the fallback chain, or leave Windows
skipping and treat Linux CI as the gate.

**Q3. Approve or reject the `server.js` line** (§4a). No field bug justifies it;
in-process determinism does. If approved, it wants a regression check asserting
the client *receives* the 413 body — the existing checks passed on Linux while
the response was being discarded, so they do not prove delivery.

**Q4. The frozen-file review that predates this session — still the blocking
item.** Untouched here. `docs/STUDENT-BUILD-REPORT.md` records that
`sending.js`, `readiness.js` and `db.js` were modified in `71a1360`, `10a4272`
and `7054c6c`, approved in-session but **awaiting Andre's review specifically**.
`consent.js` is unchanged. Nothing should be armed before that review lands.

**Q5. Audit for the same destroy-after-write pattern elsewhere.** `tooLarge()`
was found only because a test crashed. `server/api/server.js:521`
(`if (res.headersSent) { res.destroy(); return; }`) is the obvious candidate and
was **not** examined. No test is watching it.

**Q6. Reconcile the check counts** in the README and
`docs/STUDENT-BUILD-REPORT.md` with the actual 939 (§8).

---

## 11. Files touched

```
 M server/api/server.js              1 line  (§4a)  NOT frozen
 M server/test/e2e.js                 helper  (§4b)  NOT frozen
?? docs/HANDOFF-windows-parity.md        this file
```

Frozen files — `server/compliance/consent.js`, `server/sending/sending.js`, `server/compliance/readiness.js`,
`server/data/db.js` — were **not touched**. Nothing is committed.
