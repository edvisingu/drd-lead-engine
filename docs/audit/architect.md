# Architecture audit: DRD Lead Engine

- Branch: `pilot-readiness/2026-11-19`
- Audited at: commit `b6f554a`. Two commits have landed since then: `39c2630` (sandbox) and `929d20d` (legacy send route now returns 410).
- **Line numbers:** every `server/api/server.js` reference is to `b6f554a`. In `929d20d`, lines after 568 sit about 16 lines earlier. All other files are unchanged since `b6f554a`.
- Method: read-only code review. Nothing was executed against Google, Gmail or AI APIs.

---

## 1. Architecture map

### 1.1 Runtime shape

The app is a single Node 22 process, `server/api/server.js`, with zero dependencies. It holds:

- **HTTP API and static server.** `node:http`, routes in an array, static files served from an allowlist (`server.js:1241-1249`).
- **In-process job runner.** `runner.js` runs on a 10 s `setInterval` (`server.js:1479`) and uses its **own** SQLite handle (`server.js:1469`). The HTTP layer uses a second handle (`server.js:145`).
- **SQLite database.** `node:sqlite` in WAL mode. The file is set by `DRD_DB_PATH` (`db.js:298`).
- **Gmail transports.** `transports/gmail.js` registers at module load, only if `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are set (`sending.js:296-308`).
- **"Shared engine".** The server `eval`s the browser files `client/data.js` and `client/engine.js` (`shared.js:12-21`). The seeded demo graph and the deterministic classifier therefore live in server memory.
- **AI module.** `ai.js` calls Claude only if `ANTHROPIC_API_KEY` is set and the SDK is installed. Otherwise it uses the deterministic engine (`ai.js:14-23`).

The browser client is vanilla JS: `client/index.html`, `client/app/`, `client/workspace.js`, `client/engine.js`, `client/data.js`. It runs in one of two modes:

- **Backend mode.** Used when the server serves `/config.js`, which sets `DRD_AUTH="cookie"` (`server.js:1322-1329`, `client/workspace.js:227`). The workspace is hydrated from about 9 GET calls (`workspace.js:247-298`). Writes go to the server and update the UI optimistically (`app.js:37-43`).
- **Demo mode.** Uses a seeded workspace kept in `localStorage` key `drd_workspace_v1` (`workspace.js:9,207-220`). This mode also simulates "agent cycles" that increase `sent` counts (`client/app/ (was app.js:917)`).

### 1.2 The send path (one gate)

```
import (POST /v1/import -> importer.importCsv, one transaction)    contacts.origin='import', consents rows
  -> consent (consent.eligibility: demo -> no_email -> suppression -> live basis per brand)
  -> enrol (POST /v1/campaigns/:id/enrol -> sequences.enrol)        campaign_leads 'Queued' + job sequence.step#1
  -> runner.claim (BEGIN IMMEDIATE, 60 s lease) -> sequences.runStep
       checks: campaign Active? lead exited? reply/meeting/suppressed? OOO? send window? merge fields?
  -> sending.send (canSend: armed, eligibility, mailbox/transport/cap/gap; footer; QUEUED row before transport)
  -> transport (dryrun | gmail-draft | gmail-send)                   sends row -> DRAFTED | SENT | FAILED | SKIPPED
  -> runStep advances lead, campaigns.sent += 1, enqueues step n+1 (idempotency key seq:c:x:n)
reply polling (job replies.poll per Gmail mailbox, every 5 min)
  -> replies.poll -> ingestOne: match thread -> Message-ID -> address; opt-out savepoint; inbox savepoint
  -> inbound_messages, suppressions, consents.revoked_at, conversations/messages, campaigns.replies/positive, alerts
```

### 1.3 State ownership

| State | Owner | Notes |
|---|---|---|
| Contacts, companies, consents, sends, jobs, suppressions, alerts, inbound_messages | SQLite (`db.js` SCHEMA + `ADDED_COLUMNS`) | `companies` and `contacts` have no `org_id`. Ownership is inferred from imports and consents (`consent.js:216-228`). |
| `personal_assets` | SQLite, but created lazily in `assets.js:45-63` | Created outside `db.js` because `db.js` is frozen. |
| Campaign counters `sent`, `replies`, `positive`, `spend` | Copied into `campaigns` columns | Updated by several writers. See ARCH-2. |
| Transport registry, job handlers, login throttle, rate buckets, Gmail token cache | Process memory | Lost on restart (fine). Handlers are registered only when `require.main === module` (`server.js:1468-1483`). |
| Demo graph (about 36 KB `client/data.js`) and the classifier | Process memory, via `eval` | Search, lookalikes and segments routes read this, not the DB (`server.js:384-431`). |
| Demo workspace | Browser `localStorage` | In backend mode, activity, saved searches and API keys still come from the seed (`workspace.js:288-294`). |
| Credentials | Environment only | A mailbox's `credential_env` names an env var (`db.js:179-180`). |

### 1.4 Runtime components

```mermaid
flowchart LR
  subgraph Browser
    UI[app.js views] --> WS[workspace.js]
    WS -->|demo mode| LS[(localStorage drd_workspace_v1)]
    UI --> ENG_B[engine.js + data.js seeded graph]
  end
  WS -->|backend mode cookie| HTTP
  subgraph Node process server.js
    HTTP[HTTP router /v1 /u /p + static allowlist]
    HTTP --> IMP[importer.js]
    HTTP --> SEQ[sequences.js enrol/preview]
    HTTP --> RDY[readiness.js arm gate]
    HTTP --> AST[assets.js own table]
    HTTP --> CAL[calendar.js]
    HTTP --> AI[ai.js Claude or deterministic]
    HTTP -->|POST /v1/jobs/drain| RUN
    RUN[runner.js loop 10s] --> SEQSTEP[sequences.runStep]
    RUN --> POLL[replies.poll]
    SEQSTEP --> GATE[sending.send / canSend]
    GATE --> CONS[consent.eligibility]
    GATE --> TR{transports}
    POLL --> ING[replies.ingestOne]
    SHARED[shared.js eval data.js+engine.js] --> HTTP
    SHARED --> ING
    HTTP --- DB1[(SQLite handle 1)]
    RUN --- DB2[(SQLite handle 2)]
  end
  DB1 --- FILE[(drd.db WAL)]
  DB2 --- FILE
  TR -->|gmail-draft / gmail-send| GAPI[Gmail API]
  POLL --> GAPI
  RDY -->|sendAs check| GAPI
  CAL --> GCAL[Google Calendar]
  AI -.optional.-> ANTH[Anthropic API]
  Recipient -->|/u/token one-click| HTTP
```

### 1.5 Deployment shape

There are three deploy targets, and they disagree:

- **Fly.io.** `fly.toml` defines one machine with a `/data` volume and `min_machines_running = 1`.
- **Docker.** `Dockerfile`, based on `node:22-alpine`, with `COPY . .`.
- **VM.** `deploy/` holds a systemd unit, Caddy and cloudflared configs, and `install.sh`.

The architecture works **only as exactly one process per database**: the runner is in-process and SQLite is a local file. Nothing enforces this.

---

## 2. Findings

Severity is rated for a controlled pilot. Where no commit is named, the finding is open at HEAD.

| ID | Sev | Where | Evidence | Consequence | Direction |
|---|---|---|---|---|---|
| ARCH-1 | **High** | `sequences.js:256-260, 341-357, 428-438`; `server.js:519-529`; `load-campaign.js:81-82`; `runner.js:174-176` | **Campaign lifecycle and the job runner do not fit together.** `enrol` queues step 1 with `run_at=now` whatever the campaign status or arming. `runStep` returns `campaign_not_active` as data, so the runner marks the job **DONE**. `not_armed` is not in the TRANSIENT set, so the lead becomes **Blocked**. `start` and `pause` only flip `campaigns.status` and never re-queue anything. Re-enrolling is refused (`already_enrolled`), and the idempotency key `seq:c:x:1` is unique forever (`db.js:403`). `load-campaign.js` tells the operator to "Enrol" (step 3) **before** "Set Active … and arm" (step 4). `CAMPAIGN-SETUP.md` never says what order to use, yet says "re-enrol the lead deliberately" (line 187), which the API refuses. | Following the printed steps produces zero drafts. Leads stay `Queued` or `Blocked`, and recovery needs hand-written SQL. Pausing mid-sequence permanently drops follow-ups, because those jobs finish as DONE. | When a campaign is not Active or the org is not armed, defer the step rather than finishing it, or make `start`/resume re-queue pending steps. Make `enrol` refuse unless the campaign is Active and the org armed, or require `start_at`. Add a supported "re-enrol / unblock lead" operation. Fix the documented order. |
| ARCH-2 | **High** | `sequences.js:375` vs `sequences.js:475`; `server.js:490, 560-563, 1181`; `replies.js:369`; `server.js:655`; `client/workspace.js:273`; `app.js:809-845, 917` | **More than one "sent" counter.** `campaigns.sent` goes up for **DRAFTED** as well as SENT (`sequences.js:375`). `sequences.status()` counts only `sends.state='SENT'`. The campaign list, analytics, `/v1/analytics` and the UI ("People contacted") all read `campaigns.sent`, and reply rate is `replies/sent` on that number. `campaigns.replies` and `campaigns.positive` are bumped by two independent paths: `replies.ingestOne`, and the legacy `/conversations/:id/inbound`. The legacy `/campaigns/:id/send` also bumped `sent` and `spend` until `929d20d`. | In draft mode the dashboard reports drafts as people contacted, which contradicts the DRAFTED invariant in `db.js:206-209` and `sending.js:441-443`. Pilot metrics differ by screen. | Derive counts from `sends` and `inbound_messages`, and drop the copied counter columns or label them clearly. Show one canonical "drafted / sent / replied" funnel. |
| ARCH-3 | **High** | `replies.js:339, 238`; `engine.js:326-338`; `server.js:652` | **The intent names do not match between modules.** `replies.js` treats `MeetingRequest`, `PricingRequest`, `InfoRequest`, `Interested` and `Referral` as hot. The engine actually emits `Meeting Request`, `Pricing`, `Question`, `Interested`, `Referral`, `Not Now`, `Objection`, `Out of Office`, `Wrong Person`, `Unsubscribe` and `Negative`. `DoNotContact` is checked but never produced. `Negative` suppresses in the legacy inbound route but **not** in `replies.ingestOne`. | Meeting and pricing replies raise no `hot_reply` alert and do not count as positive. The two inbound paths apply different opt-out rules. | Export one intent list from the engine. Add a contract test that every intent `replies.js` consumes exists. Decide once whether `Negative` suppresses. |
| ARCH-4 | **High** | `sending.js:103-114, 121, 133, 441-451`; `sequences.js:372-385`; `settle()` at `sending.js:462` (only callers are in `stress.js`) | **Nothing tracks a message after the draft is made.** A DRAFTED row is excluded from the cap, the gap and the health rates. Nothing ever moves it to SENT once a person sends the draft from Gmail. `runStep` advances the lead on DRAFTED and schedules step n+1 at `delayHours` from draft creation, whether or not step 1 was ever sent. `settle()` has no production caller, so bounces and complaints are never recorded, and the bounce/complaint auto-pause can never trigger. Bounce notices land in the inbox as "unmatched replies". | Step-2 "following up" drafts appear for messages that were never sent. Deliverability protection is inert. After hand-sending, the system has no record of what was actually delivered. | For the pilot, use single-step sequences, or reconcile drafts by checking the Gmail thread for a sent message before scheduling the next step. Parse bounce notices (DSNs) into `settle()`. |
| ARCH-5 | **High** | `sending.js:60, 72-75`; `server.js:832-837`; `readiness.js:222-226` | **Critical alerts cannot be cleared.** No code ever sets `alerts.state='RESOLVED'`. `/ack` sets ACK, but `openAlerts` returns everything that is not RESOLVED, and the blocking `no_critical_alerts` readiness check counts ACKed alerts. The remedy text says "Resolve or acknowledge". | Once any critical alert is raised (`transport_unavailable`, `missing_identification`, `job_runner_error`), the org can never be re-armed after a disarm without SQL. The reverse gap also exists: a critical alert never disarms an armed org. | Add a resolve operation, or auto-resolve when the condition clears. Have readiness treat ACK as satisfied, or fix the remedy text. Decide whether certain criticals should disarm. |
| ARCH-6 | Medium | `runner.js:40, 114-133, 220-226, 281-288`; `server.js:1134-1135`; `sequences.js:335, 493`; `gmail.js:173` | **Delivery is at-least-once, with no guard at the send level.** One 60 s lease is stamped on a whole batch of 10 when it is claimed, and is never renewed. A Gmail call can take two 20 s timeouts (token, then draft). `POST /v1/jobs/drain` starts a second claimer: it is not covered by the loop's `running` flag and not scoped to an org. `runStep` never checks `sends` for an existing step, which the code itself admits at line 493. A crash between transport success and the `UPDATE` leaves a QUEUED row, and the retried job sends again. | Under a slow or degraded Gmail, or a manual drain, the same step can be drafted or sent twice. | Before calling the transport, check `sends` for an existing non-SKIPPED row for that campaign, contact and step, or add a partial unique index. Lease per job, or renew the lease. Restrict `/jobs/drain` or let only one drainer run at a time. |
| ARCH-7 | Medium | `app.js:1992-1998, 1404-1417, 1423, 1444`; `engine.js:401-404`; `workspace.js:288-294`; `server.js:384-431, 669-681` | **The client's split between demo and backend mode leaks.** If any one hydrate call fails, the app silently falls back to seeded fake data. `E.personById` and `E.companyById` (20 call sites) only look in the seeded `client/data.js`, so inbox actions on **imported** contacts get `undefined` and throw. The inbox "Reply" button shows the toast "Reply sent", but the server only stores a `messages` row and no transport runs. The server's search, lookalike and segment routes query the demo graph, not the DB. | The operator may act on fiction, or believe a reply went out when nothing was sent. | Split the demo build from the operator console. In backend mode, resolve people and companies from the API. Label inbox replies "logged only", or route them through the gate. |
| ARCH-8 | Medium | `shared.js:12-21`; `replies.js:213`; `server.js:19` | **The server `eval`s browser files.** `client/data.js` and `client/engine.js` are evaluated against a fake `window`, so reply classification on the server depends on a browser bundle and its embedded demo data. There is no module boundary and no versioning. | A cosmetic client edit can change server-side opt-out and hot handling (see ARCH-3). | Make the engine a real module usable by both server and browser. Keep `client/data.js` out of the server. |
| ARCH-9 | Medium | `db.js:300-365, 409-415`; `assets.js:33-63` | **The migration approach is additive-only.** Columns are added after a `pragma table_info` probe. There is no `schema_version` table, so a column cannot change type, gain a constraint or be removed. Tables now appear outside `db.js` (`personal_assets`, created lazily on each DB handle) because `db.js` is doc-frozen. | Schema knowledge is scattered, and future fixes that need a constraint (for example ARCH-6) have nowhere to go. | Add numbered, versioned migrations owned in one place, with a reviewed exception path for frozen files. |
| ARCH-10 | Medium | `HANDOFF-student-build.md:37` ff; `STUDENT-BUILD-REPORT.md` §4.7, §4.10 headings | **The "frozen core" exists only in a document.** The four frozen files are protected by no code, CI check or CODEOWNERS file. The build report records commits that changed `sending.js` and `readiness.js` anyway. | The freeze sends changes elsewhere (ARCH-9) without protecting anything. | Enforce it with CODEOWNERS or a CI diff check plus a sign-off procedure, or retire it. |
| ARCH-11 | Medium | `gmail.js:148-150`; `sending.js:426-435`; `replies.js:318-334` | **Every message carries `Auto-Submitted: auto-generated`.** `sending.send` never passes `precedence:false`. Under RFC 3834, auto-responders do not reply to such mail, which defeats the out-of-office rescheduling feature. It also labels one-to-one outreach as machine-generated. | The out-of-office deferral rarely fires, and filters may treat the mail differently. | Drop the header for Gmail outreach, or make it a per-mailbox setting. Note: it is unverified whether a Gmail draft keeps the header when a person sends it. |
| ARCH-12 | Medium | `server.js:1353, 1362, 513-529, 602-641, 684, 374`; `consent.js:157-176`; `runner.js:287` | **Multi-tenancy is only half modelled.** A session cookie maps to "the first org". Many routes read by id without an org filter. The eligibility check's suppression and consent queries are not org-filtered. The runner hard-codes `org_root`. | Safe with one org. Adding a second org or an API key for another org exposes and mixes data. | Declare the system single-tenant explicitly and refuse a second org, or scope every query by org. |
| ARCH-13 | Medium | `server.js:813-828` (no PATCH or DELETE route for mailboxes) | **`POST /v1/mailboxes` trusts too much from the request body.** It accepts any `credential_env` and `status:"Active"` straight from the body, the same class of issue `safePollOptions` fixed for polling (`server.js:1159-1161`). A mailbox can never be edited or removed through the API. | An authenticated caller can point a mailbox at any env var, whose value is then sent to Google's token endpoint. A mistaken mailbox needs SQL to fix. | Allow only a fixed set of credential env names (for example a `GMAIL_REFRESH_*` prefix). Add audited PATCH and disable routes. |
| ARCH-14 | Medium | `fly.toml`; `Dockerfile` (`COPY . .`); `.dockerignore`; `deploy/DEPLOY.md:8-9`; `server.js:1469, 1479` | **The deployment setup has drifted.** There are three targets. `DEPLOY.md` clones `edvisingu/blueprint` branch `claude/explee-clone-ks2mdw`, not this repo. `.dockerignore` does not exclude `tmp/`, `.env.test`, the root `undefined*` SQLite files or `research_notes/`, so they go into the image. Nothing stops two instances sharing or splitting a database (the runner is in-process). | The wrong code may get deployed. Test databases ship in the image. Scaling to two machines splits state and could double-send. | Pick one supported target and fix `DEPLOY.md`. Harden `.dockerignore`. Document "exactly one instance", or add a DB-level single-runner lock. |
| ARCH-15 | Low | `replies.js:419-426, 302-308, 158-170` | **Reply polling reads the whole inbox.** It lists the 50 newest inbox messages from the last 7 days with no paging, ingests all of them, and raises a `reply_unmatched` alert for each non-reply (the code comment says "unread", but the query does not filter on unread). If a reply contains only quoted text, `stripQuoted` returns the full text, including our own "Unsubscribe here" footer, which matches the opt-out pattern. | On a busy shared mailbox: alert noise, a reply can be missed, and an occasional false opt-out (this errs towards over-suppressing). | Use a dedicated mailbox, or query by the thread ids we sent. Page through results. |
| ARCH-16 | Low | `server.js:145, 1442, 1469`; `db.js:409-415` | **Three DB handles per process, with no busy timeout.** This is correct only because no transaction spans an `await`. Today it holds: `importer.js:230-292` has no await inside its transaction. | A future async transaction will hit SQLITE_BUSY intermittently. | Share one handle, or set a busy timeout. |
| ARCH-17 | Low | `server.js:184-192, 456`; `client/workspace.js:293`; `db.js:206`; `sending.js:197-219`; `server.js:644-667` | **Placeholders and dead paths.** Webhooks are "recorded", never delivered. Credits and spend use hard-coded rates (0.031, 0.12) in two places. The `UNSUBSCRIBED` send state is never written. The legacy `/conversations/:id/inbound` duplicates `ingestOne` with a different policy. The legacy `/campaigns/:id/send` faked sends until `929d20d`. | They imply capabilities the system lacks, and keep alternative code paths alive. | Remove these, or flag them in the UI and API as not implemented. |
| ARCH-18 | Low | repo root: `undefined`, `undefined-shm`, `undefined-wal` (untracked, written 2026-11-19 20:12) | **A SQLite database was opened at the literal path "undefined".** The source was not identified. `process.env.X = undefined` produces this string. | A test or tool is writing a database in an unexpected place. If it were built into an image, it would ship (ARCH-14). | Find and fix the caller. Add these files to `.gitignore` and `.dockerignore`. |

---

## 3. Top risks for a ~30-email pilot in Gmail draft mode

1. **Zero output, or stuck leads, from the documented order (ARCH-1).**
   - If you enrol before the campaign is Active and armed, step-1 jobs finish as DONE or the leads become Blocked, and they cannot be re-enrolled.
   - Safe order: pass readiness → arm → set campaign Active → enrol, or enrol with `start_at` in the future.
   - Do not pause mid-pilot.
2. **Follow-up drafts for unsent openers (ARCH-4).** Step 2 is scheduled from when the draft was created, not from when it was sent.
   - For the pilot, use a **single-step sequence**, or delete and skip follow-up drafts by hand.
3. **Misleading metrics (ARCH-2, ARCH-3).**
   - "Sent" on the dashboard includes drafts.
   - Meeting and pricing replies are not flagged hot.
   - Read results from `sends` (DRAFTED vs SENT) and `/v1/replies`, not from campaign tiles.
4. **No delivery feedback (ARCH-4).** Bounces and complaints are never recorded, and drafts sent by hand are never marked SENT. The operator must watch the mailbox directly for bounce notices and suppress by hand.
5. **Alerts that block re-arming (ARCH-5).** Any critical alert raised during setup blocks the gate permanently. Check `/v1/alerts` before arming, and have a SQL fallback ready.
6. **Duplicate drafts under slow Gmail or a manual drain (ARCH-6).** Do not call `/v1/jobs/drain` while the loop runs. Keep batches small.
7. **Operator console confusion (ARCH-7).** If the console shows "Local demo", it is showing seeded fiction. Inbox "Reply sent" does not send. Inbox actions on imported contacts may throw.
8. **Run exactly one instance (ARCH-14).** Use a single Fly machine or VM. Set `DRD_PUBLIC_URL`; readiness blocks without it.

The consent, suppression and arming gate itself (`consent.eligibility`, `sending.canSend`) holds up: demo contacts, contacts with no consent and suppressed contacts fail closed. The risks above sit around that gate (lifecycle, metrics, feedback), not in it.
