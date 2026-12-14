# UI/UX and operator audit: DRD Lead Engine web client

Branch `pilot-readiness/2026-11-19`. Audited 2026-11-19/20 against the client at HEAD `56873bc`. The client files `client/app.js` (2030 lines), `client/workspace.js` (322), `client/index.html` (60) and `client/styles.css` (891) have not changed since the earlier audit. Line references below are to these files at HEAD. The server has had further commits, so the server line numbers are approximate.

## Method

- **Read-only.** No code was edited. The only files written are this report and the screenshots in `tmp/ui-shots/`.
- **Sandbox servers.** All servers ran through `scripts/sandbox.sh` with `DRD_ADMIN_PASSWORD=` and `DRD_PUBLIC=` (loopback owner mode), bound to 127.0.0.1. Nothing reached an external host and no email was sent.
  - **Empty live DB** on :18106, `tmp/ui-live.db`. This is the documented fresh production start, with no seed.
  - **Purged DB** on :18106, `tmp/ui-purged.db`. Seeded with `DRD_DEMO=1 DRD_SEED_TOKEN=drd_live_uiaudit`, then cleaned with `server/data/purge-demo.js`. It holds 0 companies, 0 contacts, 5 campaigns and 5 ICPs. This is what an operator has after following the Go live instruction to purge.
  - **Demo-seeded DB** on :18107, `tmp/ui-demo.db`, seeded with `DRD_SEED_TOKEN=drd_live_uiaudit`.
- **Drivers.**
  - Playwright Chromium (`/opt/pw-browsers/chromium-1243`) at deviceScaleFactor 1 and 1366x900, plus a 390x844 mobile pass.
  - The driver is `tmp/ui-audit/drive.js` and the runner is `tmp/ui-audit/run.sh`. The runner starts both servers, runs the driver and kills the servers. Raw results are in `tmp/ui-audit/results.json`.
  - Every `/v1/*` request and its status was recorded for each action, along with toasts, page errors and dialogs.
  - After the control pass, the page was reloaded to see which actions had persisted.
- **Error state.** The demo server was killed mid-session and the driver kept clicking.
- **Synthetic data only.**
  - Suppression: `audit-synthetic@example.invalid`.
  - Import: `audit.person@example.invalid` plus one malformed row.
  - Reply body: "Synthetic audit reply. Please ignore."

## Headline findings

1. **UI-1 (Critical): on the empty live database the app quietly shows a complete fake sales pipeline.**
   - What happens:
     - With no organisation row, every authenticated `/v1` call returns 401: `GET /v1/projects -> 401`, `/v1/icps -> 401` and so on.
     - `boot()` (app.js:1992-2003) catches the error, shows a 2.8 s toast ("Backend unreachable, using local demo data"), then renders the browser-seeded workspace.
   - What the operator sees (screenshot `live-empty-overview.png`):
     - 428 people contacted, 51 replies, 17 hot leads, 20 meetings and $13.27 spend.
     - A busy agent activity feed.
     - An Inbox badge of 46.
   - Why the LOCAL DEMO banner never appears: `modeBanner` (app.js:285) only shows it when `!WS.hasApi()`, and `hasApi()` is true because the page is served by the API.
   - The top pill reads "Local demo". That is the only signal left after the toast fades.
   - The Go live, Job queue and Personal pages screens then show endless spinners plus "unauthorized" toasts.
   - The server never creates an organisation without the demo seed, so a fresh production install cannot leave this state from the UI at all.
2. **UI-2 (Critical): "Live backend" is shown while most of the screen is seeded fiction.**
   - In backend mode the pill is green "Live backend" (app.js:1952) with the tooltip "Reading and writing the API and database."
   - Data that is fiction in every mode:
     - Companies, People, Segments, company and person drawers, Deep research, Draft email and lookalikes all come from the in-browser `client/data.js` graph through `client/engine.js`. They make no API call.
     - The agent feed is `seedLocal.activity` (workspace.js:288).
     - The API keys are `seedLocal.apiKeys` (workspace.js:294).
     - The Data screen tiles "Reachable contacts 694" and "Verified share 84%" (app.js:1572-1573).
   - The purged DB still shows 694 reachable contacts and 84% verified (`live-purged-data.png`).
3. **UI-3 (Critical): in backend mode, eight controls give a success toast for a change that is never stored.**
   - `save()` is a no-op in backend mode (app.js:33).
   - These handlers change only in-memory state and never call the API:
     - New campaign
     - Add ICP
     - Add selected to campaign (also in the drawer)
     - Campaign autopilot
     - Save profile
     - Create key
     - Run agent cycle
     - Re-analyze website
   - Every one disappeared on reload (see the persistence evidence below).
   - A new campaign or ICP then fails its follow-up call: `POST /v1/campaigns/cmp_6_.../start -> 404`, `PATCH /v1/icps/icp_... -> 404`.
4. **UI-4 (High): brand scoping breaks in backend mode.**
   - `hydrate()` does not copy `brandId` onto campaigns, conversations or meetings (workspace.js:271-286). `inBrand` (app.js:118) therefore drops every row for any brand other than the DRDverse roll-up.
   - Measured on the demo DB:
     - The roll-up table shows 0 campaigns, sent, replies, hot and meetings for every brand, while the totals underneath say 264 sent and 13 hot (`demo-overview.png`).
     - With EdVisingU selected: overview tiles all 0, Campaigns 0 rows, and Inbox "Nothing here" (`demo-brand-edvisingu-campaigns.png`).
5. **UI-5 (High): "Reply sent" and "Meeting booked" do not deliver anything.**
   - `POST /v1/conversations/:id/reply -> 200` only inserts a message row and sets the status to Replied. No transport runs, and the arm gate is not consulted. The UI then says "Reply sent" (app.js:1417).
   - `POST /v1/meetings -> 201` inserts a row with a hardcoded time 5 days out (app.js:1430). No invite is sent, and the calendar endpoints (`/v1/calendar/slots`, `/v1/calendar/book`) are not used by the UI.
   - This happened on a demo contact, while the gate said DISARMED.

## 1. Feature inventory

Classification key:

- **FF**: Fully functional. Seen end to end: UI action, API call, persisted state.
- **P**: Partial.
- **M**: Mock or demo.
- **B**: Broken.
- **NI**: Not implemented.
- **EXT**: Needs external configuration.
- **NV**: Wired to a real endpoint but not exercisable with the available data.

"False success" = the UI reports success for something that did not happen.

Evidence is from the demo DB (:18107) unless noted.

| # | Screen | Control | Class | Evidence (action, then network, then persisted?) | False success |
|---|---|---|---|---|---|
| 1 | Shell | Sidebar nav (17 items) | FF | Client routing; each view rendered (74 screenshots) | - |
| 2 | Shell (mobile) | Tab bar and "More" sheet | FF | 390px: tabs route; More opens the sheet (`mobile-more-sheet.png`) | - |
| 3 | Shell | Brand switcher | B | Selecting `edvisingu` zeroes every view in backend mode (UI-4). Not persisted: `activeBrand` back to drdverse after reload | Toast "Switched to …" |
| 4 | Shell | Mode pill "Live backend / Local demo" | B | "Live backend" while most data is seed (UI-2). Still "Live backend" after the server was killed (`err-overview.png`) | Yes |
| 5 | Shell | Agent pill "Agent active · Autopilot on" | M | Painted once at boot (app.js:1946-1949). Not repainted after the Autopilot toggle: still "Agent active · Autopilot on" after switching it off. Reflects no runner state | Yes |
| 6 | Shell | Avatar "AN" | M | Hardcoded (index.html:31). No account menu and no logout, although `WS.auth.logout` exists | - |
| 7 | Shell | Credits footer | P | From `GET /v1/usage` in backend mode, but the local research and agent-cycle increments are never stored | - |
| 8 | Shell | SAMPLE DATA / DISARMED banners | P | Shown only after Go live has been visited once, because `ws.golive` is loaded only by `WIRE.golive` (app.js:498-513). First load of Overview on the demo DB has no banner (`demo-overview.png`) | - |
| 9 | Login | Password form | EXT | Not exercised: needs `DRD_ADMIN_PASSWORD`. Code at app.js:1960-1990 | - |
| 10 | Overview | Run agent cycle | M | No `/v1` call. Feed got 5 invented steps ("Added 8–27 companies…", random, app.js:897-898). People contacted 264→282 and Spend $8.19→$8.76 (app.js:916-918). Reverted on reload | Yes: "Agent cycle complete" |
| 11 | Overview | View campaigns | FF | Navigates | - |
| 12 | Overview | Brand roll-up table and row click | B | All per-brand counts 0 in backend mode (UI-4) | - |
| 13 | Overview | Stat tiles | P | Read from DB campaign counters, but "Companies found" uses the seeded graph. After purge: 264 contacted, 35 replies, $8.19, with 0 contacts in DB (`live-purged-overview.png`) | - |
| 14 | Overview / Agent | "What the agent is doing" and "Agent state" feeds | M | `seedLocal.activity` (workspace.js:288): "Shifted 120 sends…", "Sent 84 personalized openers…" | Yes |
| 15 | Overview / Analytics | "What it is learning" / "AI recommendations" | P | Computed from campaign counters. Also quotes "84% of contacts … verified" from `client/data.js` | - |
| 16 | Overview | Hot leads / Upcoming meetings cards | FF | From DB conversations and meetings | - |
| 17 | Agent | Re-analyze website | M | No call. Adds a feed line (app.js:1013-1016) | Yes: "Website re-analyzed" |
| 18 | Agent | Autopilot toggle | FF | `PATCH /v1/autopilot -> 200` both ways; value persisted. Defect: header pill not repainted (row 5) | - |
| 19 | Agent | "AI understanding of your business" card with "Editable" pill | M | Brand profile from `client/data.js`. Nothing on the card can be edited (app.js:968) | Implied |
| 20 | Agent | Add ICP | B | No call. Gone after reload. Approving it then gives `PATCH /v1/icps/icp_mwoge6pn -> 404` and "Server rejected: icp_not_found" | Yes: "ICP added to DRDverse" |
| 21 | Agent | ICP Approve / Reject (seeded) | P | Sends `PATCH /v1/icps/:id`, but the list comes from `brand().icps` (data.js config), not `GET /v1/icps`. The displayed state does not reflect the DB after reload. DRDverse has 0 ICPs | - |
| 22 | Agent | Find companies (per ICP) | M | Client search over the seed graph | - |
| 23 | Companies | Search box and example chips | M | No `/v1` call. `E.searchCompanies` on 268 generated companies. Server `/v1/search/companies` unused. Fake 480 ms spinner "Scanning the company graph…" (app.js:1128-1133). Same results on the empty and purged DBs | Yes (implies a live graph) |
| 24 | Companies | Row checkbox and "Add selected to campaign" | B | No call. Warm Test leads 26 after reload | Yes: "Added 2 leads to Professional Services — Warm Test" |
| 25 | Companies | Export CSV | FF | Download `drd-companies.csv` (10 rows). Exports demo data | - |
| 26 | Companies | Company drawer (score, firmographics, decision makers) | M | Seed graph. No call | - |
| 27 | Company drawer | Draft email | M | `E.generateEmail` template. `/v1/emails/generate` unused | - |
| 28 | Company drawer | Deep research | M | No call (`/v1/research` unused; `WS.push.research` defined but never called). Report is a template (engine.js:183-207). "Sources" lists "Public job postings", "Funding & press records" that were never consulted. "4 credits" added locally, not persisted | Yes: "Research complete" |
| 29 | Company drawer | Find lookalikes | M | Client engine | - |
| 30 | Company drawer | Add to campaign | B | Same as row 24 | Yes |
| 31 | People | Search and examples | M | Client engine, no call | - |
| 32 | Person drawer | View account / Copy email | M | Seed data. Copy works | - |
| 33 | People | Export CSV | FF | `drd-people.csv` (13 rows) | - |
| 34 | Segments | Table and row click | M | `E.segments()` over the seed graph | - |
| 35 | Campaigns | Campaign table | P | DB rows, but brand scoping broken (UI-4); Spend/Sent are stored counters | - |
| 36 | Campaigns | New campaign | B | No call (`WS.push.createCampaign` never used). Start gives `POST /v1/campaigns/cmp_6_mwogfvuw/start -> 404`. Gone after reload (5 campaigns) | Yes: "Campaign created", then "… active" before the rejection |
| 37 | Campaign drawer | Start / Pause (existing) | FF | `POST /v1/campaigns/cmp_1/pause -> 200`; status Paused after reload | - |
| 38 | Campaign drawer | "Autopilot controls this campaign" | M | No call; lost on reload (app.js:1936) | Yes |
| 39 | Campaign drawer | Export leads | FF | Download (0 rows for an unsaved campaign) | - |
| 40 | Campaign drawer | Sequence steps | P | Read-only. Shows "Running" for every step of an Active campaign while DISARMED (app.js:1918). Sequence, preview and enrol endpoints unused | Yes ("Running") |
| 41 | Inbox | Need Reply / Replied / All filters | FF | Client filter over DB conversations | - |
| 42 | Inbox | Open thread | FF | `GET /v1/conversations/cnv_18 -> 200`; lazy load | - |
| 43 | Inbox | Send reply | P | `POST /v1/conversations/cnv_18/reply -> 200`; stored as a message only; no delivery (UI-5) | Yes: "Reply sent" |
| 44 | Inbox | Book meeting | P | `POST /v1/meetings -> 201`; 21 meetings after reload; no invite; time hardcoded +5 days | Yes: "Meeting booked" |
| 45 | Inbox | Regenerate | M | Re-runs the same deterministic template, so the text is identical | Yes: "Draft regenerated" |
| 46 | Inbox | Suppress | FF | `POST /v1/suppressions -> 201`; persisted | - |
| 47 | Inbox | View account | M | Opens the seed-graph drawer | - |
| 48 | Inbox | AI reply draft text | M | Client switch template (app.js:1369-1383): fixed "Tuesday 10:00–10:30", pricing and "three weeks" claims | - |
| 49 | Hot leads | Table and row click | FF | DB conversations, opens Inbox | - |
| 50 | Hot leads | Export CSV | FF | 13 rows | - |
| 51 | Meetings | Upcoming / Past tables | FF | Read from DB. No cancel or reschedule | - |
| 52 | Go live | Re-run checks | FF | `GET /v1/readiness`, `/v1/alerts`, `/v1/jobs` -> 200 | - |
| 53 | Go live | Arm / Disarm sending | FF (refusal path) | Arm disabled with 3 of 10 checks passing. The success path is EXT | - |
| 54 | Go live | Get template | FF | `GET /v1/import/template -> 200`; fills the textarea | - |
| 55 | Go live | Import CSV | FF | `POST /v1/import -> 201`; report: 1 accepted, 1 rejected (line 3, invalid_email_syntax); audit row persisted (`ctl-import.png`) | - |
| 56 | Go live | "Skip deliverability check" | FF | `skip_mx:true` sent; report says "Verification was skipped" | - |
| 57 | Go live | "Purge N sample contacts" | NI | Toast tells the operator to run `node server/data/purge-demo.js` on the server | - |
| 58 | Go live | Acknowledge alert | NV | No open alerts. Wired to `POST /v1/alerts/:id/ack` | - |
| 59 | Go live | Fix sender identification, mailbox, clearance | NI | Blocking checks name actions ("Set legal_name, mailing_address…on the organisation") that have no UI, although `PATCH /v1/org`, `POST /v1/mailboxes` and `POST /v1/clearance` exist | - |
| 60 | Job queue | Refresh | FF | `GET /v1/jobs -> 200` | - |
| 61 | Job queue | Retry dead job | NV | No dead jobs. Wired to `POST /v1/jobs/:id/revive` | - |
| 62 | Personal pages | Draft from research, then Save / Approve / Withdraw | P | Refusals shown correctly: `POST /v1/assets -> 404` contact_not_found, `-> 409` demo_contact. The success path needs a consented real contact; not reached. Uses raw ids ("ct_...") the operator cannot find anywhere in the UI | - |
| 63 | Analytics | Tiles and charts | P | Campaign counters; "Segment fit" from the seed graph; Cost / meeting $0.00 after purge | - |
| 64 | Analytics | Export CSV | FF | 6 rows | - |
| 65 | Data | Add suppression | FF | `POST /v1/suppressions -> 201`; persisted | - |
| 66 | Data | Remove suppression | FF | `DELETE /v1/suppressions/sup_… -> 200`; gone after reload | - |
| 67 | Data | Export list | FF | 4 rows | - |
| 68 | Data | "Reachable contacts", "Verified share" tiles | M | Hardcoded to `D.people` (app.js:1572-1573): 694 and 84% on the purged DB with 0 contacts | Yes |
| 69 | Data | "Sending safeguards" ticks | M | Static list (app.js:1588) including "Bounce monitoring and auto-pause", not tied to any state | Yes (implied) |
| 70 | Data | Audit log | FF | `GET /v1/audit` at hydrate. Client-only actions (agent.cycle, icp.created) are appended locally and vanish | - |
| 71 | Billing | Plan / credits tiles | P | Plan and credits from `/v1/usage`; rates hardcoded 0.031 / 0.12 (workspace.js:293) | - |
| 72 | Billing | Plan cards (Starter…Enterprise) | M | Static (app.js:1635-1640); no upgrade action | - |
| 73 | API | Endpoint list and curl example | P | Static list. Example host `api.drdlead.dev` (app.js:1695) is not this deployment | - |
| 74 | API | API keys list | M | `seedLocal.apiKeys`: "Production drd_live_9f2c… used 2d ago" on every DB, including empty | Yes |
| 75 | API | Create key | M | No call. Adds `drd_live_` plus 4 random chars (app.js:1723-1725); gone on reload; no secret shown | Yes: "API key created" |
| 76 | API | Webhooks | P | Read from `GET /v1/webhooks`; no add or delete UI | - |
| 77 | Settings | Save profile | B | No call; `save()` no-op; "EdVisingU (audit edit)" lost on reload | Yes: "Profile saved" |
| 78 | Settings | Daily sends per mailbox | NI | Hardcoded `value="50"` (app.js:1739), no handler | Implied (looks live) |
| 79 | Settings | Default tone | NI | No handler | - |
| 80 | Settings | "Pause campaign automatically on bounce spike" | NI | Pre-checked, unlabelled control, no handler (app.js:1742) | Implied |
| 81 | Settings | Reset demo workspace | B | Code: `ws = WS.reset()` (app.js:1761) swaps the backend workspace for the local seed without repainting the pill, so it reads "Live backend" over pure demo data. Not clicked, to keep the DB state | Yes: "Workspace reset" |
| 82 | Settings | "Data sources" copy | M | Claims "search, scoring, research and classification layers are real" (app.js:1751) | Yes |
| 83 | Shell | Logout | NI | No control | - |

**Counts (83 controls):**

| Class | Count |
|---|---|
| Fully functional | 26 |
| Partial | 14 |
| Mock/demo | 24 |
| Broken | 9 |
| Not implemented | 6 |
| Needs external config | 2 (rows 9 and 53 arm success, which needs real consented contacts, sender identity, a mailbox, SPF/DMARC and clearance) |
| Not verifiable | 2 |

Controls that claimed success without doing it: **24**.

### Persistence evidence (reload after the control pass, demo DB)

**Survived:**

- autopilot
- cmp_1 Paused
- reply message
- meeting (21)
- suppression add and remove
- import

The DB audit log lists import, suppression.removed/added, meeting.booked, conversation.reply, campaign.pause and autopilot.

**Lost:**

- new campaign `cmp_6_*`
- new ICP
- 2 leads added to Warm Test (26 before and after)
- API key `drd_live_ss4k`
- profile edit
- campaign autopilot on the new campaign
- agent-cycle sends (+18) and spend (+$0.57)
- research credits (+4; credits still 388)
- agent feed entries
- active brand

### Error state (server killed mid-session)

- **Pill:** stays "Live backend". There is no health polling.
- **Optimistic writes:**
  - Autopilot shows "Autopilot off" and then "Server rejected: Failed to fetch".
  - The local state stays flipped, so the UI now disagrees with the server.
  - The campaign toggle shows "… active" and then "Server rejected: Failed to fetch".
- **Raw error text:** "Server rejected: Failed to fetch" is a browser error string shown to the operator.
- **Go live and Job queue:** stay on "Running the readiness checks…" or "Loading the queue" forever, with no inline error and no retry button (`err-golive.png`, `err-queue.png`).
- **Inbox:** shows a toast "Could not load conversation". The thread then renders empty, with the reply composer still active.
- **Reload:** gives the browser's connection-refused page.

## 2. Mock data, fake buttons and hardcoded metrics (with line refs)

| ID | Sev | Location | Issue |
|---|---|---|---|
| UI-1 | Critical | app.js:1992-1998, 285 | Empty or 401 backend falls back to the seeded local demo with no persistent banner |
| UI-2 | Critical | app.js:1952; workspace.js:288, 294 | "Live backend" pill over seeded graph, feed and keys |
| UI-3 | Critical | app.js:33, 1040-1043, 1156-1166, 1280-1289, 1722-1726, 1755-1758, 1936 | Write actions in backend mode are client-only with success toasts |
| UI-4 | High | workspace.js:271-286; app.js:118 | Hydrate drops `brandId`; every non-roll-up brand is empty and the roll-up table shows zeros |
| UI-5 | High | app.js:1404-1435 | "Reply sent" / "Meeting booked" without delivery or invite; meeting time hardcoded +5 days |
| UI-6 | High | app.js:891-925 | Run agent cycle: random invented counts; increments sent, spend and credits locally |
| UI-7 | High | app.js:1836-1863; engine.js:183-207 | Deep research is a template with fabricated "Sources"; server research endpoint and AI module unused by the UI |
| UI-8 | High | app.js:1126-1134, 1202-1213 | Company and People search run in the browser over 268 generated companies and 696 contacts, with fake latency, even on the empty or purged DB; `/v1/search/*` unused |
| UI-9 | High | app.js:1720-1727, 1705-1710 | API keys list and Create key are fake; a real key can only be minted by `seed.js`, and the UI never shows a secret |
| UI-10 | High | app.js:1572-1573, 1588 | Data tiles and "Sending safeguards" hardcoded |
| UI-11 | Medium | app.js:1738-1742 | Sending-limit, tone and bounce-pause controls have no handler |
| UI-12 | Medium | app.js:261-293, 498-513 | Safety banners appear only after Go live has been opened once |
| UI-13 | Medium | app.js:1946-1957 | Header pills painted once and never refreshed (autopilot, server down) |
| UI-14 | Medium | app.js:1759-1762 | Reset demo workspace is offered in backend mode and swaps in local seed data |
| UI-15 | Medium | app.js:1013-1016, 1437 | Re-analyze and Regenerate are no-ops with success toasts |
| UI-16 | Medium | app.js:1918 | Sequence step "Running" while sending is disarmed |
| UI-17 | Medium | app.js:562-564; Go live checks | Purge and the setup of identity, mailbox and clearance are not in the UI; the remedy text points to CLI or API |
| UI-18 | Medium | purged DB | Campaign counters (sent 264, replies 35, spend $8.19) survive purge, so Overview and Analytics still show a history after "purge before trusting a number" |
| UI-19 | Low | app.js:1695 | Example host `api.drdlead.dev` |
| UI-20 | Low | workspace.js:293 | Email and research rates hardcoded |

## 3. Operator journey map

| Stage | What exists | Real or demo | Blocking gap |
|---|---|---|---|
| Discover | Companies, People, Segments search; ICP "Find companies" | **Demo**: browser search over generated `client/data.js` | No real data source. The empty or purged DB still returns 268 fake companies |
| Enrich | Drawer firmographics, email status, "Verified" pills; Go live CSV import | Import **real** (consent provenance, per-row rejection report). Enrichment **demo** | No enrichment provider; MX check only, and the verifier is "skipped: no verifier is registered" |
| Research | Deep research drawer | **Demo** template with fabricated sources. Server `/v1/research` plus research memory exist but are unused | Wire the drawer to `/v1/research` and label the source honestly |
| Opportunity | Buying-signal pills, "Why now", ICP fit | **Demo** (seed signals) | No real signal source |
| Score | Fit /100 with breakdown | **Demo** (engine scoring over seed fields) | Same as above. Scoring is not stored on real contacts |
| Personalize | Draft email, AI reply draft | **Demo** templates in the browser | `/v1/emails/generate` exists but no UI calls it |
| Generate | Campaign sequence (read-only), Personal pages draft | Pages **real** (refuses demo and unconsented contacts). Sequence **read-only** | No sequence editor, preview or enrol UI, although the endpoints exist. New campaign is not saved |
| Review | Personal pages Approve (named reviewer); Go live checks | **Real** | Raw contact-id entry. No review queue for outbound emails |
| Deliver | Arm sending; campaign Start/Pause; Inbox "Send reply" | Gate **real**. Start/Pause **real**. "Send reply" **not delivered** | No mailbox or identity setup UI; delivery can't be armed from the UI on a fresh install (UI-1, UI-17) |
| Analyze | Overview, Analytics, Hot leads, Meetings, Job queue | Hot, Meetings and Queue **real** reads. Tiles mix DB counters and seed (Companies found, Verified share). Feed **demo** | Purge leaves stale counters; brand view broken (UI-4) |
| Improve | "What it is learning", Autopilot, Re-analyze, Run agent cycle | Autopilot flag **real**. The rest **demo** | No feedback loop; agent cycle is simulated |

## 4. Accessibility findings

### Measured contrast

Values are WCAG 2.1 ratios computed from the `client/styles.css` tokens (`tmp/ui-audit/contrast.js`).

| Foreground | `--ink` #0A1628 (page) | `--ink-1` #0C1A2F (cards, table, drawer, sidebar) | `--ink-2` #101F38 | `--ink-3` #152741 | `--ink-4` #1C314E (toast) |
|---|---|---|---|---|---|
| `--fg-4` #566275 (alias `--faint`) | **2.93** | **2.82** | **2.67** | **2.43** | **2.13** |
| `--gold-deep` #9C7F2E | 4.74 | 4.56 | 4.30 | **3.92** | **3.43** |
| `--fg-3` #7C889C | 5.06 | 4.86 | 4.59 | 4.19 | 3.66 |
| `--fg-2` #AEB8C9 | 9.06 | 8.72 | 8.23 | 7.51 | 6.57 |

`--gold-deep` on a `--gold-wash` chip over `--ink-1` (composited #1F2832) gives **3.90**.

| ID | Sev | Issue | Evidence | Recommendation |
|---|---|---|---|---|
| UI-21 | High | `--fg-4` fails 4.5:1 everywhere (2.13–2.93) and is used for 10px text | `.label`, `.stat .k`, table headers, `.sub`, `.feed .tm`, placeholders, the drawer close "×" and "nothing to do" are all `--fg-4`, and `--t-micro` is 10px | Lift `--fg-4` to about #8691A5 (≈5.1:1 on `--ink-1`), or use `--fg-3` for text and keep `--fg-4` for non-text rules. Raise the micro size to ≥11px |
| UI-22 | Medium | `--gold-deep` text is below 4.5:1 at 10px | Accent stat labels (`.stat.accent .k`), `.crit i` keys on the gold wash (3.90). Passes only on `--ink`/`--ink-1` (4.56–4.74), still at 10px uppercase | Use `--gold` (7.6:1) for small text |
| UI-23 | High | Toasts are not announced | `#toasts` has no `role="status"` or `aria-live` (index.html:52) | Add `role="status" aria-live="polite"`; use `role="alert"` for errors; keep them ≥5 s or on hover/focus |
| UI-24 | High | The drawer is not a dialog | `#drawer` has no `role="dialog"`, `aria-modal` or label. Focus stays on `BODY` after opening. Tab leaves the drawer after 4 stops (no trap). Focus returns to `BODY` on close. Close button text "×" with no `aria-label` (app.js:1781). Escape does close it | Give the drawer `role="dialog" aria-modal="true" aria-labelledby`, move focus into it, trap Tab, restore focus to the opener, and set `aria-label="Close"` on the close button |
| UI-25 | High | Clickable rows are mouse-only | Company, campaign, segment and hot rows (`<tr>`) and inbox threads (`<div>`) have no `tabindex` or role; Enter on a campaign row did not open it | Put a `<button>` or link in the primary cell, or add `tabindex=0`, `role=button` and key handlers |
| UI-26 | Medium | Unlabelled form controls | Search inputs `#coq`, `#peq`, `#icpdesc` (placeholder only); `#replybox`; `#imp-csv`; `#pg-contact`, `#pg-brand`; every company row checkbox; the brand `<select>` (its `<label>` is not associated). Settings "Pause on bounce spike" checkbox has a wrapping label (ok) | Add `<label for>` or `aria-label` |
| UI-27 | Medium | No main landmark or skip link | `.main` is a `<div>`; there is no `<main>` and no skip link; the tab order runs through all 17 nav items before the content | Use `<main id="page">` and add a "Skip to content" link |
| UI-28 | Low | Toggle switches carry state only visually | The `.toggle` checkbox is visually hidden; the label text "On/Off" is static | Use `role="switch"` with `aria-checked`, or keep the native checkbox announced |
| UI-29 | Low | Focus ring is good | `:focus-visible` with a 2px gold ring (styles.css:138, 610), visible in `a11y-focus-ring.png` | Keep it |

### Mobile at 390px

- No horizontal page scroll on overview, companies, inbox, golive or campaigns: scrollWidth 390.
- No visible button under 24px tall.
- **UI-30 (Medium):** the brand roll-up table loses its column labels on mobile. The cells lack `data-l`, so cards show bare numbers "5 0 0 0 0 0" (`mobile-overview.png`). Add `data-l` to the roll-up, campaign, segment, meetings and hot tables (app.js:804-812, 1265-1276, 1235-1247).
- **UI-31 (Low):** at 1366px the API screen overflows: the right-hand "API keys / Webhooks" column is clipped (`ctl-api-key.png`). The endpoint table's `min-width:520px` inside the split forces it.

## 5. UX copy issues

| ID | Sev | Current | Problem | Suggested copy |
|---|---|---|---|---|
| UI-32 | Critical | Toast "Backend unreachable, using local demo data" (app.js:1997) | Transient. On 401 it is also wrong: the backend is reachable but has no organisation | Persistent red banner: **"Not connected to your workspace. You are looking at sample data in this browser. Nothing here is real or saved."** For a 401 with no org: **"This server has no workspace yet. Import contacts on Go live to create one."** |
| UI-33 | Critical | Pill "Live backend" (app.js:1952) | Overclaims | **"Connected · search and research are sample data"** until those are wired; red **"Offline"** when a call fails |
| UI-34 | High | "Reply sent" (app.js:1417) | Nothing is sent | **"Reply saved to the thread. Not emailed: delivery from the inbox is not connected."** |
| UI-35 | High | "Meeting booked" (app.js:1434) | No invite and an arbitrary time | **"Meeting logged for {date}. No invite was sent."** |
| UI-36 | High | "API key created" (app.js:1725) | Fake key | Remove until wired. Otherwise **"Key created. Copy it now; it will not be shown again."** plus the secret |
| UI-37 | High | "Campaign created", "ICP added to …", "Profile saved", "Added N leads to …" (backend mode) | Not stored | Disable in backend mode with **"Not available yet in connected mode"**, or wire them to the API |
| UI-38 | High | "Research complete" plus Sources "Public job postings, Funding & press records" | Fabricated provenance | Heading **"Sample research (generated from demo data)"**; Sources **"Generated from the sample company record. No external sources consulted."** |
| UI-39 | High | "Agent cycle complete"; feed "Added 23 companies…" | Simulated | Button **"Simulate agent cycle (demo)"**, or hide it in backend mode |
| UI-40 | Medium | "Server rejected: Failed to fetch" | Wrong cause and jargon | **"Couldn't reach the server. Your change was not saved."** Then roll back the optimistic change |
| UI-41 | Medium | "Agent active · Autopilot on" | No agent process is reported | **"Autopilot on"** / **"Autopilot off"** only |
| UI-42 | Medium | Settings "Data sources": "…layers are real and provider-agnostic" | Overclaims | **"Company and people data in this build are generated samples. Connect a licensed data provider to search real accounts."** |
| UI-43 | Medium | Data tile "Reachable contacts 694" | Counts sample contacts | **"Contacts in database"** taken from `/v1/consent/coverage` |
| UI-44 | Low | Banner button "Go live" inside the red SAMPLE DATA banner | Reads as an action that goes live | **"Review readiness"** |
| UI-45 | Low | Go live check names "no demo data", "has real contacts" (raw keys) | Machine names | **"No sample data"**, **"Real contacts imported"** |
| UI-46 | Low | Personal pages "contact id (ct_...)" | Operator can't find ids | A contact picker; or the placeholder **"Contact email"** |
| UI-47 | Low | Brand fit line "Roll-up fit for outbound" | Ungrammatical for the portfolio brand | **"Portfolio roll-up · drdverse.com"** |
| UI-48 | Low | Inbox sender label "You (AI-generated)" | Misattributes messages the operator typed by hand | **"You"**, plus an "AI draft" tag only when unedited |

## 6. Design critique (summary)

- **Strength:** the visual system is coherent and calm: navy and gold, one accent, and flush hairline tables. Go live and Import are the best screens in the product: honest, specific and actionable.
- **Hierarchy problem:** the most important truth, whether the data is real and whether anything can be sent, is either a small header pill or a banner that appears late. Put the system state (connected, sample data, armed or disarmed) in one fixed status bar on every screen from first paint.
- **Consistency problem:** the backend-only screens (Go live, Job queue, Personal pages) read real state and refuse honestly. The older screens (Agent, Companies, Campaign create, API, Settings) are still in brochure-demo mode, so one product has two levels of honesty. Either hide the demo modules in backend mode or badge every panel driven by sample data with a "SAMPLE" pill.
- **Empty states:** on the purged DB, Inbox, Hot and Meetings show sensible empty states. But Overview shows "264 people contacted" next to "0 companies found", Companies search still returns results, and the agent feed is busy. No screen tells an operator on an empty install "start here: import contacts".

## 7. Screenshots (`tmp/ui-shots/`, 74 files, 1366x900 unless noted)

- **`live-empty-*.png` (17):** every view on the empty live DB. Shows the seeded fallback, e.g. `live-empty-overview.png`.
- **`live-purged-*.png` (17):** every view after the purge, e.g. `live-purged-overview.png` and `live-purged-data.png`.
- **`demo-*.png` (17), plus `demo-brand-edvisingu-campaigns.png`:** every view on the demo DB, plus the empty brand view.
- **`ctl-*.png` (11):** control evidence:
  - `ctl-agent-cycle`
  - `ctl-company-search`
  - `ctl-company-drawer`
  - `ctl-research`
  - `ctl-new-campaign`
  - `ctl-inbox-thread`
  - `ctl-golive`
  - `ctl-import`
  - `ctl-queue`
  - `ctl-pages`
  - `ctl-api-key`
- **`err-*.png` (4):** after the server was killed: `err-overview`, `err-golive` (endless spinner), `err-queue`, `err-reload`.
- **`mobile-*.png` (6, 390x844):** overview, companies, inbox, golive, campaigns and the More sheet.
- **`a11y-focus-ring.png`:** the visible focus ring.

## Not covered

- Login, with a password set.
- Arm success and real delivery: these need a mailbox, identity, DNS and clearance, all of which are out of sandbox scope.
- Personal page approve and withdraw: no consented contact with remembered research was drafted.
- Alert acknowledge and dead-job retry: there was no data to trigger them.
- Screen-reader output beyond the attribute checks above.
