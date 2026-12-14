# Agent worklog: pilot readiness

Branch `pilot-readiness/2026-11-19`, created from `student-build/phase1-safe-parallel` at `b6f554a`. **Not pushed.**
This log records what was actually run. Earlier session history is summarised in `docs/STUDENT-BUILD-REPORT.md` §3.3 and §4.7 to §4.12.

---

## 2026-11-19: §1 capability discovery

`/agents` and `/mcp` are interactive CLI commands. The agent cannot type them, so this inventory comes from the tool and agent listings the session itself exposes. That is the same information, read from a different place.

**Subagent types available:** `claude`, `general-purpose`, `Explore`, `Plan`, `claude-code-guide`, `statusline-setup`, `web-fetch`; `fork` through the Agent tool.

**MCP servers connected:**

| Server | Status | Relevance |
|---|---|---|
| Graphify | connected; workspace "Hamza's workspace" (Free plan) | **This repo is not indexed.** The only repository listed is `Hazmat-ai/ARNS_Travel_System` (`not_started`). It must be enabled at app.graphify.com → Repositories. So P0.3 uses grep plus a read-through instead. |
| Gmail, Google Calendar, Google Drive | connected (user's account) | **Deliberately not used.** Rule 0 forbids real drafts and email. |
| Canva, Claude_Docs, pdf-viewer, claude-code-remote, ccd_session | connected | not needed |
| Playwright / browser MCP | **not present** | Use the repo's own Playwright setup (`playwright` in `NODE_PATH`, Chromium at `/opt/pw-browsers/chromium`) |
| github, slack, linear, notion, figma and ~20 other plugin servers | failed to connect (proxy 403) | not needed |
| datadog, bigquery | need authentication | not needed |

**Skills from the request, checked against the session's skill list:**

| Requested | Present? |
|---|---|
| `engineering:architecture`, `engineering:system-design`, `engineering:tech-debt` | yes |
| `engineering:code-review` (also `anthropic-skills:code-review`; **using `engineering:` consistently**) | yes |
| `engineering:debug`, `engineering:testing-strategy`, `engineering:documentation`, `engineering:deploy-checklist` | yes |
| `design:design-critique`, `design:accessibility-review`, `design:ux-copy` | yes |
| `anthropic-skills:frontend-design` | yes (only if UI is changed substantively) |
| built-in `/security-review` | yes (`security-review` skill) |
| built-in `/review` | **not in this session's skill list.** The closest equivalent is the `code-review` skill (built-in), plus `engineering:code-review`. |

**Skills invoked so far:** `engineering:architecture` (§3, output goes to `docs/DECISIONS.md`).

---

## 2026-11-19: §0 sandbox

- Checked the environment (values redacted): **no** `GOOGLE_*`, `GMAIL_*`, SMTP or `ANTHROPIC_API_KEY`. `ANTHROPIC_BASE_URL` and some `*_TOKEN` variables exist for the agent's own tooling. The app does not read them: `ai.js` uses a model only when `ANTHROPIC_API_KEY` is set **and** `@anthropic-ai/sdk` is installed, and neither is true.
- Created `.env.test` (dummy values; DB `./tmp/pilot-audit.db`) and `scripts/sandbox.sh`, which runs commands under `env -i` with only `PATH`, `HOME`, `NODE_PATH` and `.env.test`. It refuses if `.env.test` ever sets a Google, Gmail, Anthropic, OpenAI, SMTP or refresh-token variable.
- The proxy variables are dropped too, so any outbound call from a test fails instead of reaching a real service.
- `tmp/` and `.env.test` are gitignored.

---

## 2026-11-19: §3 baseline

**Git:** clean tree. 13 commits, `f729561` to `b6f554a`.

**Frozen files and their enforcement:** `server/compliance/consent.js`, `server/sending/sending.js`, `server/compliance/readiness.js`, `server/data/db.js`, as listed in `docs/HANDOFF-student-build.md`. Enforcement is **the document only**: no `CLAUDE.md`, no `CODEOWNERS`, no CI, no guard test. `sending.js` and `readiness.js` were already changed on the parent branch (commits `71a1360` and `10a4272`), approved in session but not yet by Andre.

**Size:** `client/app.js` 2030 lines, `server/api/server.js` 1494, `server/sending/sending.js` 505, `server/intel/replies.js` 527. About 13k lines of JS in total. No dependencies apart from the optional `@anthropic-ai/sdk`, which is not installed.

**Deploy config:** Fly.io single machine (`fly.toml`, `DRD_PUBLIC=1`, volume at `/data`), plus `deploy/` (systemd unit, Caddy, cloudflared, `install.sh`).

**Full suite in the sandbox**, run as `scripts/sandbox.sh npm run verify` (log in `tmp/baseline-verify.log`):

| Suite | Result |
|---|---|
| test | 144 passed |
| stress | 97 passed |
| e2e | 37 passed |
| test:gmail | 43 passed |
| test:runner | 61 passed |
| test:replies | 88 passed |
| test:sequences | 74 passed |
| test:calendar | 26 passed |
| test:unsub | 17 passed |
| test:exposure | 55 passed |
| test:assets | 42 passed |
| test:transport | 52 passed |
| test:ui | **FAILED: crashed on the first step** (timeout waiting for `[data-act="imp-template"]`). 0 counted, exit 1 |
| **Total** | **736 passed, 0 failed, 14 not executed (UI crashed); `npm run verify` exit 1** |

- **Finding QA-1:** the UI suite is not hermetic. It inherits `DRD_ADMIN_PASSWORD` from the environment. When that is set, the app shows the sign-in screen and the test times out.
- Rerun in a scrubbed env **without** `DRD_ADMIN_PASSWORD`: `ALL 14 UI FLOW CHECKS PASSED`, exit 0.
- So the report's "750 checks" holds only when no admin password is set. (Correction: this log first said 625 here. That was an arithmetic error by the main agent, which the QA agent caught; the 12 suites sum to 736.)

**Boot:** `scripts/sandbox.sh node server/api/server.js` against an empty `tmp/pilot-audit.db`. It booted, printing "Database is empty…", started the job runner (handlers `replies.poll`, `sequence.step`, `campaign.followup`) and bound `0.0.0.0:18080` (because a password is set). `/v1/health` 200 (`provider: deterministic`), `/v1/auth/me` 200, `/v1/readiness` 401 (needs auth), `/` 200. It shut down cleanly on SIGTERM.

---

## 2026-11-19/20: §4 Phase B audit agents

Seven agents ran in parallel: `general-purpose`, read-only, each writing only `docs/audit/<agent>.md`.
- All seven hit the account's 5-hour usage limit partway through.
- After the reset they were **resumed** with SendMessage from their saved transcripts, not restarted.

Reports received:

| Agent | Report | Headline |
|---|---|---|
| AI/research | `docs/audit/ai-research.md` | Personalization **cannot** be trusted. AI-4 (the brief leaks internal sales notes to the prospect page), AI-3 (research crashes on imported companies), AI-7 (manual inbound opt-out depends on the classifier only) |
| QA | `docs/audit/qa.md` | The baseline is 736, not 625. The UI test is non-hermetic and skip = green. The arm-refusal tests are not one check per readiness check. Several suites are not hermetic |
| Backend/DB | `docs/audit/backend-db.md` | 20 findings. Five reproduced duplicate-send paths (BE-1 to BE-6). `settle()` is dead. A fresh DB is unusable. The migration plus `purge-demo` can delete real contacts. `busy_timeout` = 0 |
| Architect | `docs/audit/architect.md` | 18 findings. Lifecycle traps (enrol before Active → steps die). Intent-name mismatch (hot flags never set). Critical alerts can never be resolved, which blocks re-arming |
| Security | `docs/audit/security.md` | 0 Critical for a single tenant. SEC-1 no tenant isolation; SEC-2 calendar (fixed). Mediums: logout, CSRF, `credential_env`, lockout behind a proxy, AI cost. `npm audit` fails with ENOLOCK (no lockfile) |
| Independent | `docs/audit/independent-review.md` | 20 findings. IND-5 one-click unsubscribe broken (**confirmed and fixed**). IND-3 a hung HTTP response freezes the whole runner. IND-1/2 duplicates via lock contention or a drain past its lease |
| UI/UX | pending | |

**Main-agent error caught by agents:** the stray `undefined*` SQLite files at the repo root were created by the main agent's P0.1 repro script, which opened a DB at an undefined argv path. They were checked (scratch data from the throwaway repro, written 20:12–20:13) and deleted.

## 2026-11-20: Phase D fixes so far (local commits, not pushed)

Each commit had its regression test written first and seen to fail, the fix reverted to confirm the test catches it, and the full sandbox suite green.

| Commit | Fix | Test evidence |
|---|---|---|
| `39c2630` | sandbox tooling | |
| `929d20d` | P0.1: legacy `POST /v1/campaigns/:id/send` → 410, writes nothing | Repro: disarmed org plus 3 demo contacts with no consent → `200 {"sent":3}`, 3 leads Contacted, billed 0.09, 0 `sends` rows. Reverted fix → 5 checks fail |
| `093c933` | P1.3: calendar `book()` requires armed plus `consent.eligibility` plus no existing meeting, before any Google call | 3 mutations → 1, 3 and 1 checks fail |
| `56873bc` | P1.9: UI suite hermetic; NOT EXECUTED replaces SKIP; `test:ui:required` / CI exits 1 | modes checked; env-scrub mutation → timeout |
| `87d19b0` | P0.2 (in-process): `runStep` checks the `sends` table per step; QUEUED/FAILED → NeedsReview; Blocked is terminal; crash repair | 4 mutations → 9, 5, 2 and 2 checks fail |
| `0ab9d3d` | AI-7: manual inbound route applies the opt-out patterns; patterns broadened | mutations → 3 fail and 2+4 fail |
| `4803121` | IND-5: form-encoded bodies parsed, so RFC 8058 one-click unsubscribe works | the previous server fails 3 of 20 |

Running total: `scripts/verify-sandbox.sh` reports 13 suites, **783 checks, 0 failed**, UI in required mode.

## 2026-11-20: Phase D completion, Phase E review and verification

**More fixes** (local commits): `1b835e2` log redaction; `08dec12` UI honesty and a11y; `c78f13e` AI-4 brief; `2d9b951` CSRF; `242378b` CSV; `97cde7b` CI; `a4a4663` the gaps the review of fixes found (FIX-6 multipart one-click, FIX-7 project bootstrap, FIX-9 pasted suppression shapes, FIX-19 toasts, `.env.test.example`).

**Skills actually invoked:**

| Skill | What happened |
|---|---|
| `engineering:architecture` | ADRs in `docs/DECISIONS.md` |
| `engineering:debug` | P0.1 reproduction |
| `security-review` (built-in) | First failed: no `origin/HEAD`. Fixed by `git remote set-head origin student-build/phase1-safe-parallel` (local, reversible). Run through one analysis subagent; result: no high-confidence vulnerabilities in the diff |
| `engineering:code-review` | Main agent review; one deploy note (CSRF Host check behind a proxy) |
| `engineering:deploy-checklist` | Pilot checklist in `docs/PILOT-READINESS-AUDIT.md` §5 |

**Not invoked:**
- `engineering:testing-strategy`: the QA agent applied the lens in `docs/audit/qa.md`.
- `design:*` and `engineering:documentation`: the UI agent applied the design-critique, accessibility and ux-copy lenses as instructed in its prompt; the main agent did not invoke these skills itself.
- Built-in `/review`: not available in this session.
- Graphify: connected, but the repo is not indexed.

**Agents:**
- 7 Phase B auditors, resumed after a usage-limit stop.
- 1 security-review analysis subagent.
- The independent reviewer, resumed for an adversarial review of the fixes → `docs/audit/independent-review-of-fixes.md`. It confirmed FIX-6, 7, 9 and 19 (fixed), and FIX-2, 3, 8 and 16 (open, in the roadmap).

**Final verification on `a4a4663`:**

| Check | Result |
|---|---|
| `scripts/verify-sandbox.sh` | 13 suites, **824 passed, 0 failed, 0 skipped, 0 not executed** (UI in required mode, real Chromium) |
| `node --check` on all tracked JS | pass |
| `npm audit --omit=dev` | ENOLOCK (no lockfile; 0 runtime deps) |
| UI suite with no browser and CI=1 | FAIL, exit 1 (as designed) |
| Frozen files (`consent.js`, `sending.js`, `readiness.js`, `db.js`) | unchanged vs `b6f554a` |
| Branch diff | 33 files, +2412 / −220 |

**Not done:**
- No end-to-end browser re-drive of every screen after the fixes. The UI agent's run was before the fixes; after them, only the 22 flow checks ran.
- No real Gmail or Calendar call (by rule).
- CI not run on GitHub (not pushed).

**Push:** a stop hook asked for a push. Declined, per the user's "do not push unless I ask" and this environment's push rule.

## 2026-11-20: owner approved A1–A3 and the push

- **A1 and A2** (`7054c6c`, frozen `db.js` and `sending.js`, approved):
  - partial unique index `ux_sends_one_per_step`;
  - the gate records `SKIPPED duplicate_step` without calling the transport;
  - `runStep` treats that as already sent;
  - a legacy database with duplicates opens and warns;
  - `PRAGMA busy_timeout = 5000`.
  - Mutations: no index → 3 fail; no busy_timeout → 1 fails.
- **A3** (`4e81259`): `POST /v1/alerts/:id/resolve`, reason required, audited. Without the route, 4 fail.
- **Suite:** `scripts/verify-sandbox.sh` → 13 suites, **838 passed, 0 failed**, UI in required mode.
- **Push:** the owner asked for it explicitly, so `pilot-readiness/2026-11-19` was pushed to origin.

## 2026-11-20: branches combined

- `main`, `student-build/phase1-safe-parallel` and `pilot-readiness/2026-11-19` were compared on GitHub: there are no other branches and no pull requests. Neither of the other two had commits missing from `pilot-readiness`.
- `student-build/phase1-safe-parallel` was fast-forwarded to `8ed3498`. No history was rewritten.
- `pilot-readiness/2026-11-19` was then deleted on the owner's request, after confirming both branches pointed at the same commit.
- The deploy instructions now name `student-build/phase1-safe-parallel`.
- `main` is unchanged (`f729561`) and awaits a reviewed pull request.

## 2026-11-20: documentation brought up to date

- **Updated:** GO-LIVE, CAMPAIGN-SETUP, COMPLIANCE, the build report (§4.13),
  PILOT-READINESS-AUDIT, SECURITY-REVIEW, UI-FUNCTIONALITY-AUDIT, DECISIONS
  (ADR-011 to ADR-015), README.
- **The handoff brief** gets a dated status note at the top; its text is left
  as the author wrote it.
- **Not changed:** the audit reports in `docs/audit/` (historical records of
  what was found and where), and HANDOFF-list-building (still accurate).
- **CAMPAIGN-SETUP** no longer says to re-enrol a failed lead (enrolment
  refuses that); it points to Resume.
