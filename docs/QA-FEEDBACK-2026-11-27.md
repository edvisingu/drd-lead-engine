# Tester feedback of 27 November 2026: what was done

**Source:** "QA, UX & UI Testing Feedback" form, tested 27 November 2026 on Windows (Git Bash and VS Code terminal).
**Answered:** 28 November 2026 on `student-build/phase1-safe-parallel`.

## Read this first: the report tested `main`

The form's header says "v1.0.0 (main branch)", and its counts match `main`: 135 checks in `npm test`, 30 in e2e, 537 in total. `main` is still the original import from before the stabilisation work. This branch has 165 and 64 in those suites, and 943 checks in total. So some findings were already fixed here.

Test this branch: `docs/TESTER-GUIDE.md` now says so in its set-up steps. Or open a reviewed pull request that brings `main` up to date.

## Item by item

| Item | Finding | Status on this branch | What changed |
|---|---|---|---|
| BUG-01 / UX-01 | npm scripts fail in cmd.exe on `NODE_NO_WARNINGS=1` | **Already fixed** | Scripts use `node --no-warnings`, so no shell syntax is involved. A new Windows CI job runs the whole chain through cmd.exe on every push, so it cannot regress. |
| BUG-02 | Windows libuv abort (`UV_HANDLE_CLOSING`, `src\win\async.c`) when chaining suites, right after the unsubscribe suite | **Fixed** | Every suite called `process.exit()` while its HTTP server and keep-alive sockets were still closing, which is what triggers that abort on Windows. Suites now set the exit code, close their server and let Node exit once handles have closed (`server/test/support/exit.js`), with a short fallback for anything still open. Exit codes are unchanged (0 pass, 1 fail). Verified on Linux; the new `windows` CI job verifies it on Windows. |
| BUG-03 / UX-02 | `npm run readiness` on an unseeded database prints `org_not_found` | **Fixed** | `scripts/readiness.js` explains a missing database or one the app has not started on yet ("a fresh install, not a failure") and lists the next command. It no longer creates an empty database file when pointed at a path that does not exist, and it checks the database's own organisation instead of assuming `org_root`. |
| UX-03 | Link each failing readiness check to where it is fixed | **Done** | On the Go live screen, failing checks fixable there (sample data, real contacts, consent, alerts) have a "Fix this below" button that moves to that panel. The others say "Set up outside the app: see docs/CAMPAIGN-SETUP.md". Covered by 3 new UI checks, which fail without the change. |
| UX-04 | Persistent web banner when demo contacts exist | **Already done** | The "SAMPLE DATA: N generated contacts" banner is on every screen (`modeBanner` in `client/app.js`). |
| UX-05 / QA-11 / UI-03 | UI suite blocked: Playwright not installed | **Fixed** | `npm run test:ui:setup` installs Playwright and its Chromium on any OS without changing `package.json` or the lockfile. The suite now also finds Playwright's own Chromium; it used to look only at a Linux path, so it could never run on Windows or macOS. |
| UI-01, UI-02, UI-05 | Verified behaviour | No change needed | |
| UI-04 | Manual viewport walkthrough pending | Open for the tester | The UI was restyled on 24 November (contrast, keyboard rows, mobile table labels). Please do the walkthrough on this branch. |

## Blockers listed in section 6

These are owner and legal actions, not code: the outbound mailbox, DNS, OAuth credentials, the public URL, sender identity, real contacts, and legal clearance. They are tracked in `docs/PILOT-READINESS-AUDIT.md` §5 and `docs/SESSION-HANDOFF.md` §7. Item 8 (Playwright) is addressed above.
