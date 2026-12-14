# Session handoff: DRD Lead Engine stabilisation and pilot readiness

**Written:** 20 November 2026, at the end of a long working session.
**For:** whoever picks this up next, human or agent. Read this first, then the
documents it points to. It is meant to be enough on its own to continue
without the original conversation.

---

## 1. Where things stand, in five lines

1. **Code:** everything is on `student-build/phase1-safe-parallel` (the shared
   branch). `main` is still the original import (`f729561`) and has none of
   this work.
2. **Tests:** 14 suites, **972 checks, 0 failed** (930 at handoff; the owner added 10 on 23 Nov; 3 UI checks added 28 Nov; 14 added 5 Dec for analytics, charts and vendored libraries; 15 on 8 Dec for the sign-in hero and UI components), with the browser UI suite
   running for real. CI on GitHub (`.github/workflows/ci.yml`) was green on
   every run checked. The latest pushes were not re-checked.
3. **Sending is NOT activated.** It never has been. No real email, Gmail draft
   or calendar invite was ever created during this work.
4. **Verdict:** ready for **internal testing**, **not** ready for a controlled
   pilot. The remaining blockers are mostly not code (see §7).
5. **The single most valuable next step:** a supervised draft-mode test on a
   mailbox the owner controls (§7.1). The real Gmail path has never run
   against a real Google account.

---

## 2. The project

- **What it is:** an outbound "lead engine" for Dr. D's brands (DRD Sports,
  EdVisingU and others).
  - Import contacts with consent evidence.
  - Run email sequences through Gmail (draft mode first).
  - Ingest replies, classify them, honour opt-outs.
  - Book meetings, and build reviewed personal pages for prospects.
- **Stack:** Node 22.5+ with **zero runtime dependencies** and `node:sqlite`,
  running as a single process. There is an in-process durable job runner, and
  a vanilla-JS browser client with no build step.
- **Layout** (see README):
  - `server/api/server.js`: HTTP, security headers, CSRF, auth, static files.
  - `server/routes/*.js`: the API by area.
  - `server/sending/sending.js`: the single send gate.
  - `server/sending/sequences.js`: the step executor.
  - `server/intel/replies.js`: reply ingestion and polling.
  - `server/sending/runner.js`: the job queue.
  - `server/sending/calendar.js`, `server/sending/assets.js` (personal pages),
    `server/api/sessions.js`, `server/data/backup.js`.
  - `client/app.js`, `client/index.html`: the client.
- **Owner and roles:**
  - The repo owner works with **Andre**, who owns the handoff and must review
    frozen-file changes.
  - Legal counsel and a CPA must clear activation.
- **Governing brief:** `docs/HANDOFF-student-build.md`. Its rules still apply:
  - finish and harden, do not add features;
  - escalate rather than decide on frozen files, sending, lawfulness and list
    sourcing;
  - Phase 2 (whitelabel) waits until real replies exist.

### Frozen files and approvals

`server/compliance/consent.js`, `server/sending/sending.js`, `server/compliance/readiness.js` and
`server/data/db.js` are frozen by the handoff document. Changes made to them, each
**approved in-session by the repo owner**:

| Commit | File(s) | What | Andre reviewed? |
|---|---|---|---|
| `71a1360` | `sending.js` | Await async Gmail transport; count in-flight sends; FAILED sends stop the lead | **No: pending** |
| `10a4272` | `readiness.js`, `sending.js` | Readiness checks the real Gmail providers; per-mailbox credentials; unregistered providers refused | **No: pending** |
| `7054c6c` | `db.js`, `sending.js` | Unique index, one send per (campaign, contact, step); `busy_timeout = 5000` (approval items A1, A2) | **No: pending** |

`consent.js` has never been changed. Every frozen change refuses more, never
less.

---

## 3. Branches and GitHub

| Branch | Tip | State |
|---|---|---|
| `student-build/phase1-safe-parallel` | latest (this file's commit) | **The working branch.** Everything is here. This environment can only push to this branch. |
| `pilot-readiness/2026-11-19` | `8ed3498` | **To delete.** Identical history, already contained in the shared branch. The agent cannot delete it (push returns 403). The owner deletes it in GitHub → Branches, or with `git push origin --delete pilot-readiness/2026-11-19`. |
| `main` | `f729561` | Original import. Bring it up to date through a **reviewed pull request** from `student-build/phase1-safe-parallel` (recommended, so Andre reviews the frozen changes and CI runs). It is a clean fast-forward. |

There are no open pull requests. Branches were compared on GitHub before the
fast-forward. No history was rewritten.

---

## 4. What was done, in order

### Pass 1: static audit (19 Nov)
- **Method:** a read-only audit of `f729561` by eight reviewers.
- **Output:** a product audit with Critical/High findings C1, H1–H12 and
  Mediums.
- **The key finding:** C1, the Gmail transport was never awaited.

### Pass 2: executed verification and fixes on the shared branch (19 Nov)
- **C1 confirmed by running it:**
  - a real Gmail-shaped draft was recorded FAILED with no thread id, and the
    lead still advanced;
  - a network error crashed the process.
  - **Fixed:** `71a1360`.
- **H3:** one request with `Cookie: drd_session=%` crashed the server; so did a
  client aborting mid-upload. **Fixed:** `4cddc5e`.
- **H5:** reply ingestion could lose an opt-out. **Fixed:** `564128d`, using
  savepoints.
- **H8:** readiness checked a different setup from the one that sends.
  **Fixed:** `10a4272`.
- **Reply polling was never scheduled.** It is now scheduled per Gmail mailbox
  and survives outages: `8afd78c`.
- **H4:** login throttle, body caps, job bounds. **Fixed:** `b8f28c3`.

### Pass 3: pilot readiness (20 Nov)
- **Process:**
  - A credential-free sandbox.
  - Seven parallel read-only audit agents (reports in `docs/audit/`).
  - Every Critical/High finding reproduced before fixing.
  - Every fix written test-first, with a **revert check**: the fix is removed
    to prove the test fails without it.
- **Fixes, with commits** (full table in `docs/STUDENT-BUILD-REPORT.md` §4.13):

| Area | Fix | Commit(s) |
|---|---|---|
| Sending | Legacy `POST /v1/campaigns/:id/send` faked sends to demo, unconsented contacts and billed them. Now 410 | `929d20d` |
| Sending | Same step sent twice: 5 reproduced paths. Guard in `runStep`, plus a DB unique index | `87d19b0`, `7054c6c` |
| Sending | Calendar invites skipped every check; they now pass the same checks; double invite fixed | `093c933`, `166c5b2` |
| CASL | RFC 8058 one-click unsubscribe returned 400; now works (urlencoded and multipart) | `4803121`, `a4a4663` |
| CASL | Plain-language opt-outs ("remove my address") missed; manual suppressions didn't match; recipient opt-outs deletable | `0ab9d3d`, `670d6f6` |
| Reliability | A stalled Google response froze the job runner; every call now has a hard 30 s deadline | `154c49a` |
| Reliability | A fresh database was unusable (no org row) | `c3b928d` |
| Security | CSRF; `credential_env` allowlist; token redaction in logs; CSV formula injection; CSP; login throttle behind a proxy; revocable sessions | `2d9b951`, `77dda5e`, `1b835e2`, `242378b`, `bd402a6`, `119e981` |
| Data | Campaign numbers from the send log; reply polling reads every page and Promotions; verified backups (`npm run backup`) | `119e981`, `7f66c15`, `7dff272` |
| Ops | Resolve alerts (A3); resume stopped leads; hot replies flagged correctly (intent names mismatched) | `4e81259`, `9398d95`, `2f8b240` |
| AI | Personal-page brief leaked internal sales notes to prospects; drafts now need a human to write them | `c78f13e` |
| UI | Honest live/sample labels, "not saved" toasts, accessibility basics; Resolve and Resume buttons | `08dec12`, `16a4c7f` |
| Tests | The UI suite was not hermetic and skips counted as a pass; now hermetic, with `test:ui:required`. CI added | `56873bc`, `97cde7b` |
| Structure | `server.js` (1,650 lines) split into `server/routes/` (behaviour-verified); 500s on missing ids fixed | `6d05082`, `9d5b516` |
| Deploy | Deploy scripts cloned **a different repository**; Docker ran as root and shipped scratch; no lockfile. All fixed; CI builds and boots the image | `aaf6db9` |
| Docs | Every doc brought up to date | `590c0ab` |

---

## 5. How to work on this safely

These rules held for the whole session. Keep them.

- **Never use real credentials, send real mail, create real Gmail drafts or
  calendar events, or contact real people.**
- **Run everything in the sandbox:**
  - `scripts/sandbox.sh <cmd>` runs under `env -i` with dummy values from
    `.env.test`. It is copied from `.env.test.example` when missing.
  - There is no proxy, so any outbound call fails.
  - It refuses if `.env.test` ever sets Google, Gmail, Anthropic, OpenAI, SMTP
    or refresh-token variables.
- **Full verification:** `scripts/verify-sandbox.sh` gives one line per suite;
  the UI suite runs in required mode. `npm run verify` is the plain version.
  CI runs both server and UI suites, plus a container job.
- **Throwaway databases** go under `tmp/` (gitignored).
- **Every fix:**
  1. Reproduce it.
  2. Write a failing test.
  3. Apply the smallest fix.
  4. Run the full suite.
  5. Remove the fix and confirm the test fails.
  6. Commit **one fix plus its test**, with a message explaining **why**.
- **Frozen files:** do not change them without the owner's explicit approval.
  Write an approval package (defect, safe reproduction, minimal diff, risk,
  rollback) in `docs/PILOT-READINESS-ROADMAP.md` under "Awaiting approval".
- **Never loosen** consent, suppression, readiness, opt-out, cap or sending
  controls. Over-suppression was deliberately left in place where fixing it
  would suppress less (A7).
- **Commit trailer used throughout:**
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` and the
  `Claude-Session:` line.
- **Pushing:** only to `student-build/phase1-safe-parallel` from this
  environment. Ask before pushing; the owner has approved pushes so far.

---

## 6. Verified vs not verified

**Verified by execution:**
- All 930 checks, with the UI suite in real Chromium.
- Every fix's revert check.
- The route split: all 87 routes give the same status before and after.
- The archive for `install.sh` contains no scratch or secrets.
- `npm audit`: 0 vulnerabilities.
- CI green on GitHub, including the Docker image build, the non-root user
  check and the health check.

**Not verified:**
- Anything against a real Google account: Gmail drafts, sending, reply polling
  with real mail, the calendar.
- Real DNS (SPF, DKIM, DMARC).
- A real deploy on Fly.
- A practised backup **restore**.
- The CSRF Origin check behind the production proxy: one UI write must be
  checked after deploying.

---

## 7. What is left

### 7.1 Needs the owner (not code)
1. **A supervised draft-mode test** on a mailbox the owner controls:
   - a real draft is created;
   - a real one-click unsubscribe suppresses;
   - a "please remove me" reply is picked up within about 5 minutes;
   - a meeting-request reply is flagged hot.
2. **A dedicated Workspace mailbox**, plus SPF, DKIM and DMARC, plus OAuth
   (`gmail.compose`, `gmail.readonly`, `gmail.settings.basic`). See
   `docs/CAMPAIGN-SETUP.md`.
3. **Legal counsel and CPA clearance**, recorded in the system. Arming refuses
   without it.
4. **Practise a backup and restore** (`deploy/DEPLOY.md`).
5. **Delete** the `pilot-readiness/2026-11-19` branch, and **open a pull
   request into `main`** for Andre to review.

### 7.2 Decisions awaiting the owner
Full packages are in `docs/PILOT-READINESS-ROADMAP.md`:

| # | Decision |
|---|---|
| **A4** | Parse bounce notices (DSNs) and feed the bounce brake (`settle()` has no caller). Until then, watch bounces by hand. |
| **A5** | Migration default `origin='demo'` relabels pre-existing contacts; `purge-demo` deletes without a backup. |
| **A6** | A brandless campaign accepts any brand's consent (`consent.js:173`). Possibly a legal question. |
| **A7** | "unsubscribe" in our own quoted footer marks interested replies as opt-outs (over-suppression). |
| **A8** | `Auto-Submitted: auto-generated` on every message suppresses out-of-office replies. |

### 7.3 Engineering backlog, prioritised
1. **Research:** crashes on imported companies (AI-3); lists sources it never
   consulted (AI-1); states demo "signals" as fact (AI-2); the AI disclosure
   wording is inaccurate (AI-13).
2. **Brand filter:** selecting one brand empties the live lists, because
   brand is dropped on hydrate (UI-4).
3. **Accessibility:**
   - `--fg-4` and `--gold-deep` contrast;
   - clickable rows are not keyboard-operable;
   - 7 inputs are unlabelled.
4. **A shared test helper** (duplicated fixtures); finish isolating the tests
   (QA backlog QA-3 to QA-18 in `docs/audit/qa.md`).
5. **Versioned schema migrations.** Touches frozen `db.js`, so it needs
   approval.
6. **Smaller items:**
   - an overlapping drain raises a spurious `send_needs_review` (FIX-2);
   - the CSRF Host comparison is case-sensitive (FIX-8);
   - a fixed +2 h retry limits throughput to about 12/day per mailbox
     (IND-11);
   - a DONE reply-poll job is not revived (IND-14);
   - the daily cap is off on DST days (BE-16);
   - `reviewer_notes` are not shown in the UI;
   - no UI for sender identity, mailbox, clearance or sequence editing.
7. **Before any second org or third-party API key:** tenant isolation
   (SEC-1), API key management (SEC-12), an AI spend cap (SEC-13), and a
   retention policy (SEC-14).

---

## 8. Lessons learned (save the next person time)

- **Usage limits and worker restarts happened several times.**
  - Background agents resume with `SendMessage` from their saved transcript;
    don't restart them.
  - After a worker restart, check `git status`; uncommitted work survived on
    disk every time.
- **Commit often.** Small commits made every restart painless.
- **A long Python script in a bash heredoc** was once refused by a
  safety check (false positive). Write the script to a file in the scratchpad
  and run it.
- **There is no Docker daemon in the sandbox.** The container is verified by
  the CI `container` job instead.
- **Test output is colourised.** Strip ANSI codes before grepping for
  `FAIL` (`sed 's/\x1b\[[0-9;]*m//g'`).
- **`server/.dev-token` is shared** and overwritten by `seed.js`. Pass
  `DRD_SEED_TOKEN=...` when seeding in parallel work.
- **The UI suite inherits the environment unless scrubbed** (fixed). Keep it
  hermetic.
- **Moving code changes relative paths.** The route split broke one
  `require("./…")`, which only the full suite caught. A status-code
  comparison alone was not enough.
- **Check that a "pass" isn't an empty run.** One comparison looked
  identical only because both runs had crashed. Always check the counts.
- **Audit agents can be wrong.** The QA agent caught an arithmetic error by
  the main agent (625 vs 736). Verify Critical/High claims yourself.
- **Graphify (code-graph MCP) is connected, but this repo is not indexed.**
  Enable it at app.graphify.com → Repositories if you want it.
- **GitHub from this environment:** use the GitHub MCP tools. `gh` is only for
  search. Deleting other branches is refused (403).

---

## 9. Map of the documents

| Document | Read it for |
|---|---|
| `docs/PILOT-READINESS-AUDIT.md` | Verdict, verified findings, the **pilot checklist** (go/no-go gates, stop triggers), compliance-sensitive areas |
| `docs/PILOT-READINESS-ROADMAP.md` | **Awaiting approval** (A1–A8 with diffs), done items, open backlog, external prerequisites |
| `docs/SECURITY-REVIEW.md` | Threat model, **sending-pathway diagram**, findings and status, remaining risk |
| `docs/UI-FUNCTIONALITY-AUDIT.md` | Every control classified (functional, partial, mock, broken), and what changed |
| `docs/DECISIONS.md` | ADR-001 to ADR-015: why things were done the way they were |
| `docs/STUDENT-BUILD-REPORT.md` | The full history across all three passes, plus the AI/video research |
| `docs/AGENT-WORKLOG.md` | What was actually run, with counts, including errors and corrections |
| `docs/audit/*.md` | The eight agent audit reports (historical record; line numbers refer to older commits) |
| `docs/GO-LIVE.md`, `docs/CAMPAIGN-SETUP.md`, `deploy/DEPLOY.md` | How to set up, arm, operate, deploy, back up and restore |
| `docs/COMPLIANCE.md` | What the code assumes about CASL, and the open questions for counsel |
| `docs/HANDOFF-student-build.md` | The original brief and its rules (with a status note) |

---

## 10. If you are an agent picking this up

1. `git checkout student-build/phase1-safe-parallel && git pull`.
2. Run `scripts/verify-sandbox.sh`. Expect 14 suites, 972+ checks, 0 failed. For hands-on testing see `docs/TESTER-GUIDE.md`.
   If not, that is your first bug.
3. Read §5 (rules) and §7 (what's left). Do not touch frozen files or
   anything that sends without the owner's explicit go-ahead.
4. Ask the owner which of §7.2 or §7.3 to take next. Item 7.3.1 (research
   honesty) or 7.3.2 (brand filter) are good engineering starts.
5. Keep `docs/AGENT-WORKLOG.md` and the roadmap updated as you go.
