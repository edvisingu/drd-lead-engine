# UI functionality audit

Evidence: the UI/UX agent drove every control with Playwright against two sandboxed servers:
- an empty live DB on port 18106;
- a demo-seeded DB on port 18107.

It recorded the API calls and reloaded to check persistence. Full inventory, line references, 74 screenshots and 17 copy rewrites: `docs/audit/ui-ux.md` (screenshots in `tmp/ui-shots/`, gitignored).
After the fixes, the main agent re-checked the honesty changes in a real browser through `server/test/ui/flow.test.js` (22 checks).

## Classification (83 controls, measured before the fixes)

| Class | Count | Examples |
|---|---|---|
| Fully functional | 26 | CSV import with a rejection report; Go live gate; arm refusal; campaign Start and Pause; suppressions; personal-page review queue; job queue and retry |
| Partial | 14 | Inbox reply (stores a note, no email); meeting booking (stores a row, no invite); brand switch (empties live lists; brand dropped on load, UI-4) |
| Mock / demo | 24 | Companies, People, Search, Lookalikes, Research, Agent feed, segments, Data tiles, API keys, Run agent cycle, New campaign, Add ICP, Add to campaign, Re-analyze, Save profile |
| Broken | 9 | New campaign → Start 404; approving a new ICP 404; New campaign threw on an empty DB; Go live and Job queue spin forever when the server is down |
| Not implemented | 6 | Settings: send limit, tone, bounce-pause; sequence editor; sender identity / mailbox / clearance forms (API only) |
| Needs external config | 2 | Gmail transports; calendar |
| Not verifiable here | 2 | Login with a password; a successful arm and delivery |

## What changed (commit `08dec12`, verified in the browser)

| Finding | Before | After |
|---|---|---|
| UI-1 empty install | 401 everywhere, so a silent demo pipeline; 2.8 s toast | Org row created on a fresh DB (`c3b928d`), so the app loads real (empty) data. If the server is unreachable, a persistent **SERVER UNREACHABLE** banner shows and the pill reads "Server unreachable" |
| UI-2 "Live backend" over sample data | pill "Live backend" | pill **"Live (partly sample)"**, plus a persistent **PARTLY SAMPLE** banner naming the live screens and the sample screens |
| UI-3 success toasts for unsaved actions | "Campaign created", "API key created", "ICP added", … | "… in this browser only. **Not saved to the server**". New campaign explains that live campaigns are created on the server |
| UI-5 reply and meeting | "Reply sent", "Meeting booked" | "Reply saved to the thread. **Nothing was emailed**…", "Meeting noted. **No calendar invite was sent.**" |
| Crash | New campaign threw on an empty live DB | Guarded |
| A11y | toasts silent; drawer not a dialog; focus lost; "×" unlabelled | `role=status aria-live=polite`; `role=dialog aria-modal`; focus moved in and returned; `aria-label="Close"` |
| CSV export | formulas executed | neutralised (`242378b`) |
| Personal-page brief | carried internal sales notes | WRITE THIS marker; approval blocked until written (`c78f13e`) |

Browser checks in `flow.test.js` §6–7, all passing:
- the pill doesn't claim fully live;
- the banner names the sample screens;
- `aria-live` is present;
- New campaign says not saved;
- the drawer takes focus and returns it;
- CSV formula cells are neutralised and ordinary cells are unchanged.

Against the previous UI, these checks fail.

## Still open

| ID | Issue | Severity |
|---|---|---|
| UI-4 | Hydrated records lose `brandId`, so selecting a single brand empties Campaigns, Inbox and the tiles | High |
| UI-a11y | `--fg-4` text contrast 2.13–2.93:1, `--gold-deep` 3.43–4.74:1 (needs 4.5:1); clickable rows not keyboard-operable; 7 inputs unlabelled | Medium |
| UI-err | With the server down mid-session, optimistic UI changes stay applied after a rejection; Go live and Job queue spin forever | Medium |
| UI-gaps | No UI for sender identity, mailbox, clearance or sequences (API only) | Medium (operator burden) |
| UI-sample | Companies, People, Search and Research still operate on generated data (now labelled) | Medium |
| UI-notes | Personal pages don't show `reviewer_notes` | Low |

## Operator journey

| Stage | Real or demo |
|---|---|
| Discover, Enrich, Research, Opportunity, Score, Personalize | Browser demo over generated data (labelled) |
| Generate | Personal-page draft is real, but now a human-written skeleton. No sequence editor; sequences load from `campaigns/*.json` via `npm run load:drdsports` |
| Review | Personal-page approval is real. Gmail drafts are read in Gmail |
| Deliver | Real through the gate: enrol → runner → Gmail draft. Arming needs API calls for identity, mailbox and clearance |
| Analyze | Read `sends` and `/v1/replies`; campaign tiles are not reliable (ARCH-2) |
| Improve | Not implemented |

## Added later on 20 November

| Control | Where | Status |
|---|---|---|
| **Resolve…** on each alert | Go live | Fully functional: asks for a reason, audited, clears the readiness block (browser-tested) |
| **Stopped leads** list with **Resume…** | Campaign drawer (live mode) | Fully functional: shows why each lead stopped; asks for a reason and, if needed, the mailbox outcome; the server re-checks everything (browser-tested, including a refusal while disarmed) |
| Remaining toasts for browser-only actions (sample draft, research, lookalikes, campaign autopilot) | various | Labelled "not saved to the server" |

A Content Security Policy now applies to the app. The 25 UI flow checks pass
under it in real Chromium.
