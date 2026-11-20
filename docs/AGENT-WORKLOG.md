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

**Frozen files and their enforcement:** `server/consent.js`, `server/sending.js`, `server/readiness.js`, `server/db.js`, as listed in `docs/HANDOFF-student-build.md`. Enforcement is **the document only**: no `CLAUDE.md`, no `CODEOWNERS`, no CI, no guard test. `sending.js` and `readiness.js` were already changed on the parent branch (commits `71a1360` and `10a4272`), approved in session but not yet by Andre.

**Size:** `app.js` 2030 lines, `server/server.js` 1494, `server/sending.js` 505, `server/replies.js` 527. About 13k lines of JS in total. No dependencies apart from the optional `@anthropic-ai/sdk`, which is not installed.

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

**Boot:** `scripts/sandbox.sh node server/server.js` against an empty `tmp/pilot-audit.db`. It booted, printing "Database is empty…", started the job runner (handlers `replies.poll`, `sequence.step`, `campaign.followup`) and bound `0.0.0.0:18080` (because a password is set). `/v1/health` 200 (`provider: deterministic`), `/v1/auth/me` 200, `/v1/readiness` 401 (needs auth), `/` 200. It shut down cleanly on SIGTERM.
