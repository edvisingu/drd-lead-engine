# Dr. D Lead Engineering System

An outbound engine for the Dr. D brand portfolio. It defines the ICP, finds
companies and decision-makers, researches them, drafts personalised outreach,
classifies replies, surfaces hot leads and books meetings.

Built to the architecture in *Explee: Full Business Breakdown* with original
branding, UI, copy and implementation, as that document specifies. Not a clone
of Explee's source, assets or marks.

**Nothing in this repository is legal advice.** The consent model implements
our reading of CASL and is pending qualified Canadian legal review. See
`docs/COMPLIANCE.md` for what is settled and what is not.

---

## Picking this up for the first time?

**Go to [`docs/WORK-QUEUE.md`](docs/WORK-QUEUE.md).** It is the ordered task
list with how to verify each one. This page explains what the system is; that
page says what to do next.

---

## State of play

| | |
|---|---|
| Engine, scoring, research, reply classification | **working** |
| Consent provenance, import, suppression | **working** |
| Sequence executor, job runner, reply ingestion | **working**; reply polling runs on its own and reads every page; stopped leads can be resumed |
| Readiness gate, alerts, calendar booking | **working** |
| Sending | **built, disarmed, draft-first** |
| Contact data | **none yet.** The graph ships empty; the seed is generated sample data and is opt-in |
| Campaign copy | **written** for DRD Sports clubs and school athletics |

### What is blocked on you, not on code

1. A dedicated address for outbound. **Not** the primary mailbox: it holds
   ~36,000 messages across tax, legal and personal matters, and one spam
   complaint against it damages the account everything else depends on.
   An earlier version of this page said to use a separate user rather than an
   alias, "since an alias shares the primary's reputation". That was wrong.
   Sending reputation attaches to the **domain**, so a user and an alias on the
   same domain share it equally. The separation that matters is sending as a
   different domain, which is what the per-brand aliases on drdsports.com,
   crediversity.com and edvisingu.com now do.
2. SPF, DKIM and DMARC on the sending domain.
3. OAuth credentials for the Gmail API (`docs/CAMPAIGN-SETUP.md` has the steps).
4. A real list, with consent provenance. The capture sheet is in Drive; 20 to
   40 contacts is the right size for a first batch.
5. Counsel's read on the consent basis for that list.

---

## Try it in two minutes

Needs [Node 22.5+](https://nodejs.org). Works the same on Windows, macOS and Linux.

```bash
git clone --branch main https://github.com/edvisingu/drd-lead-engine.git
cd drd-lead-engine
DRD_ADMIN_PASSWORD=pickanything npm run demo
```

Open the address it prints and sign in with the password it prints. The demo
uses sample data in `tmp/demo.db`, ignores any Google, Gmail or AI credentials
on your machine, and cannot send email. `npm run simulate` shows one campaign
run end to end, also without sending anything. Testers: follow
[`docs/TESTER-GUIDE.md`](docs/TESTER-GUIDE.md).

To put a free, password-protected test copy online for others (sample data,
cannot send, resets when idle), use Render with `render.yaml`:
[`deploy/RENDER.md`](deploy/RENDER.md).

## Run it

Requires Node 22.5+ for the built-in `node:sqlite`. No dependencies.

```bash
npm start            # API + web client on http://localhost:8787
npm run verify       # all fourteen test suites (972 checks); verify:server skips the browser suite
npm run readiness    # print the go-live gate (explains a database that is not set up yet)
npm run purge-demo   # remove generated sample contacts
npm run seed         # build a DEMO database (sets DRD_DEMO=1); never on a real DB
npm run backup       # verified online snapshot of DRD_DB_PATH (see deploy/DEPLOY.md)
npm run restore -- <file>  # put a backup back over DRD_DB_PATH, service stopped (safety snapshot first)
npm run demo         # sample-data demo with a printed password (tmp/demo.db)
npm run audit:fuzz   # hostile input to every route; audit:load and audit:race too (docs/audit/stress-and-edge-cases.md)
npm run docs:bundle  # rebuild docs/ALL-DOCS.md, every Markdown file in one
npm run simulate     # one campaign end to end on a throwaway DB; nothing is sent (see docs/TESTER-GUIDE.md)
```

A production database starts **empty**. That is correct, not broken. The
server used to seed generated companies on first boot so a deployment was
never an empty shell; that is now opt-in, because filling a live database with
fiction makes every figure on every screen meaningless.

### Tests

```
npm test               167   API and engine, against a live server and database
npm run stress          97   safety invariants under adversarial input
npm run e2e             64   operator journey over real HTTP, incl. validation, alerts, resume, counts
npm run test:gmail      43   RFC 822, RFC 2047, RFC 8058 message construction
npm run test:runner     61   job queue: crash recovery, races, idempotency, recurring jobs
npm run test:replies   111   reply ingestion, opt-outs, hot-intent flags, paging, poll scheduling
npm run test:sequences  96   the five sequence rules, out-of-office deferral, resuming stopped leads
npm run test:calendar   38   slot arithmetic, timezones, the invite gate, double-booking
npm run test:unsub      22   the public unsubscribe route, RFC 8058 one-click, an XSS probe
npm run test:exposure   85   secrets, CSRF, CSP, sessions and logout, throttling, body caps, redaction
npm run test:assets     46   reviewed personal pages behind {{asset_link}}
npm run test:transport  82   the real Gmail transport through the gate; duplicate-send guards
npm run test:ops        13   backups: snapshot, integrity check, pruning, refusals
npm run test:ui         47   the operator flow driven through a real browser, charts included
                       ---
                       972
```

`test:ui` prints NOT EXECUTED and exits 0 when Playwright or Chromium is missing.
To run it, install both once with `npm run test:ui:setup`. That works on Windows,
macOS and Linux and does not change `package.json` or the lockfile, so the app
stays dependency-free. `npm run test:ui:required` (and CI) fail instead of
skipping.

Every npm script runs in cmd.exe, PowerShell and Git Bash alike, with no
`script-shell` setting needed. CI runs the server suites on Windows
(`windows-latest`, through cmd.exe) as well as Linux.

The browser and HTTP layers are not redundant. Between them they caught a
repaint function that did not exist, an import report destroyed by its own
success, an unsubscribe link that 404'd in every outgoing message, and a
stored XSS. None of those were visible below the HTTP layer.

### Automated review and dependency updates

- **CodeRabbit** reviews every pull request into `main` or a `student-build/*`
  branch, configured in `.coderabbit.yaml`. It is told the four frozen files
  (`server/compliance/consent.js`, `sending.js`, `readiness.js`, `db.js`) need owner
  approval and must only ever refuse more, and it runs shellcheck, hadolint,
  actionlint, gitleaks, markdownlint and yamllint. It comments only. It
  cannot merge, and a human review is still required. It needs the CodeRabbit
  GitHub App installed on the repository.
- **Dependabot** (`.github/dependabot.yml`) opens weekly pull requests for npm,
  GitHub Actions and the Docker base image. It stays on the Node 22 line.
  Dependabot reads its config from `main` only, so it starts once this file is
  merged there. It cannot see `vendor/`, so ECharts and Anime.js are updated by
  hand (see `client/vendor/README.md`). Every update goes through CI and review, and
  nothing merges itself.

---

## The three invariants

Enforced in code, covered by `npm run stress`. They are why this is safe to
work on before the procurement and legal questions are settled.

1. **Generated data can never be sent to.** Every company and contact carries
   an `origin`. Demo rows are refused by the send path before anything else is
   checked, even with full consent, an armed org and an active mailbox.
2. **No live consent basis, no send.** Consent is an append-only table with
   evidence and an expiry clock, scoped to (contact × brand) because CASL's
   relevance test applies per message.
3. **Nothing leaves while disarmed.** `send_armed` defaults to 0, is separate
   from autopilot, and arming is refused while any blocking check fails.

Every refusal writes a row with a machine-readable reason. There are no silent
skips, which was the densest complaint cluster across every competing product
in the research.

---

## Layout

```
client/                    the browser client, served as-is (no bundler)
  index.html  styles.css
  app/                     the application layer, one file per screen, served joined as /app.js
    core.js themes.js charts.js motion.js drawers.js boot.js
    views/                 golive overview agent companies people segments campaigns inbox …
  data.js  engine.js  workspace.js   sample data, generation, the workspace model
  techtext.js              the dashed-outline hero on the sign-in screen
  components.js            Find palette, tabs, intent filter, inline edit card, tour
  vendor/                  Apache ECharts and Anime.js (see client/vendor/README.md)
dist/drd-lead-engine.html  the single-file build (npm run build)
server/                    layers, see docs/ARCHITECTURE.md
  compliance/              consent bases and eligibility, suppression matching, the go-live gate   (frozen)
  sending/                 the single send gate, job runner, sequences, personal pages, calendar, transports/gmail
  data/                    schema and migrations, seed, CSV import, backup, purge-demo, campaign loader
  intel/                   AI generation, reply reading, the Lead Finder, research memory
  api/                     HTTP server, sessions, routes/ (one module per area)
  lib/                     https-json
  test/                    every suite; support/ and ui/
  drd.db  .dev-token       runtime files, git-ignored, where they always were
scripts/                   demo, simulate, readiness, find-leads, build, audits
campaigns/drdsports.json   sequence copy, two audiences
deploy/                    install.sh, systemd unit, Caddy and Cloudflare Tunnel config
archive/                   research notes, reports and design exports kept for reference
.coderabbit.yaml   .github/   automated PR review, CI and dependency updates
docs/
  GO-LIVE.md       the ordered path to sending
  CAMPAIGN-SETUP.md  Workspace, DNS, OAuth, the first campaign
  COMPLIANCE.md    what is settled, what is not, what counsel must decide
  STUDENT-BUILD-REPORT.md  what the student build changed, why, and what needs a decision
reports/           the competitive gap analysis
research_notes/    the raw research behind it
```

One engine, two runtimes: `server/data/shared.js` evaluates the browser's
`client/data.js` and `client/engine.js` inside Node, so scoring and classification cannot
drift between client and server.

---

## Design decisions worth knowing before changing anything

- **One gate.** Consent, suppression, caps, identification and the footer live
  in `sending.send()`. The sequence executor calls it rather than
  reimplementing any part, so there is exactly one place that decides whether
  a message may go.
- **Correct denominators.** Bounce and complaint rates divide by messages
  actually sent in a rolling window, with a 20-send floor before any rate can
  gate anything. A competing product's documented formula divides by total
  lead count, which reports 50 bounces out of 50 sent as 0.5% against a
  10,000-row list.
- **Single budget authority.** A mailbox's daily cap is counted in one place,
  resets on the mailbox's own timezone, and an invalid timezone is a blocking
  readiness failure rather than a silent fallback to UTC.
- **A draft is not a delivery.** Drafted messages are recorded as `DRAFTED`,
  do not consume the cap and are excluded from rate denominators.
- **Suppression is org-wide.** One opt-out covers all five brands. Consent is
  narrow, withdrawal is broad.
- **An unresolved merge field is a hard stop.** A message rendering
  "Hi {{first_name}}," tells the recipient they are row 400 in a spreadsheet.
- **GET never changes anything.** The unsubscribe link confirms on GET and
  acts on POST, because mail scanners fetch links with no human involved.

Features deliberately **not** built, with reasons in
`archive/reports/Smartlead feature gap analysis.md`: a warmup pool (a two-sided
network, where a small one is plausibly worse than none), our own contact
database, a seed-list placement panel, a verification engine, whitelabel and
client portals, native LinkedIn or SMS steps, a deals pipeline with weighted
forecasting, and person-level website visitor identification.
