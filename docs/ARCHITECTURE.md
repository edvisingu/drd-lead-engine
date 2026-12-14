# Architecture

How the code is laid out, and the rules that keep it that way. For what the
system does, read `README.md`. For why it is shaped around consent, read
`docs/COMPLIANCE.md`.

## Two programs

| | Where | What it is |
|---|---|---|
| **Client** | `client/` | Plain browser scripts, no bundler. `client/index.html` loads them in order and they share globals (`window.DRD_DATA`, `window.DRDUI`, …). |
| **Server** | `server/` | One Node process with no runtime dependencies: `node:sqlite`, `node:http`, `fetch`. |

The client's application layer lives in `client/app/`: `core.js` (state, helpers, router), `themes.js`, `charts.js`, `motion.js`, `drawers.js`, `boot.js`, and `views/` with one file per screen. Every screen uses the same helpers and the same `ws` and `state`, so the parts share one function scope. The server joins them in the order listed in `client/app/parts.json` and serves the result as `/app.js` (`server/lib/client-app.js`). Each part opens with a header saying so; a part is not a standalone script. `server/test/client.test.js` fails if a part is missing from the list, listed but missing, or if the joined script does not parse.

`npm run build` inlines the client into one file, `dist/drd-lead-engine.html`, which runs with no server in local demo mode.

The server serves the client from an exact allowlist (`PUBLIC_FILES` in `server/api/server.js`). It maps each URL to a file under `client/` or `dist/`. Nothing else in the repository is reachable over HTTP: no source, no database, no token. `server/test/exposure.test.js` probes this.

## Server layers

```
api/          HTTP: server.js, sessions, routes/ (one module per area)
  │
intel/        AI generation, reply reading, Lead Finder, research memory
  │
sending/      the single send gate, job runner, sequences, personal pages,
  │           calendar, transports/gmail
  │
compliance/   consent bases and eligibility, suppression matching,
  │           the go-live gate (readiness)
  │
data/         schema and migrations, seed, CSV import, backup, purge
  │
lib/          small shared helpers (https-json)
```

**A layer may require the layers below it, never above.** `server/test/layers.test.js` reads every `require` and enforces this as part of `npm run verify:server`.

Two exceptions are written into that test, each with its reason:

- `compliance/readiness.js` reads the send gate's caps and the Gmail mailbox, because it reports on them. It never sends.
- `data/load-campaign.js` writes sequences, because it is a command-line loader.

Two rules are tighter than their layer:

- **`compliance/consent.js` and `compliance/suppression.js` depend only on each other and `data/db.js`.** Whether a person may be mailed is decided here. Nothing that sends, reads replies or serves HTTP can change that decision.
- **`data/db.js` depends on nothing.**

`data/importer.js` sits in `data/` but requires `compliance/`. That is deliberate: rows are checked for consent and suppression as they arrive, not later.

## Frozen files

These decide whether sending is lawful. Change them only through a reviewed pull request:

- `server/compliance/consent.js`
- `server/compliance/suppression.js`
- `server/compliance/readiness.js`
- `server/sending/sending.js`
- the suppression triggers in `server/data/db.js`

`.coderabbit.yaml` applies the stricter review instructions to exactly these paths.

## Runtime files

These are created by the app, are git-ignored, and stayed where they were when the code moved:

- `server/drd.db`: the database, unless `DRD_DB_PATH` says otherwise.
- `server/.dev-token`: written by the seed in development.
- `tmp/`: the demo database, simulations and Lead Finder output.

## Tests

Every suite is in `server/test/`. `npm run verify` runs all of them: `verify:server`, then the UI flow test.

- `support/exit.js` ends a suite without racing open handles on Windows.
- `ui/flow.test.js` drives the real client in Chrome.

## Adding code

- **A new server module** goes in the lowest layer whose modules it needs. If it needs a layer above it, it belongs in that layer.
- **A new route** goes in `server/api/routes/` and registers through `server.js`'s route list.
- **A new screen** goes in `client/app/views/`, listed in `client/app/parts.json` after `motion.js`. It defines `VIEWS.<id>` and `WIRE.<id>`, and adds an entry to `NAV` in `core.js`.
- **A new client file** that is a separate script goes in `client/`. It also needs a `<script>` tag in `client/index.html`, an entry in `PUBLIC_FILES` and an entry in `MODULES` in `scripts/build.js`. Without the `PUBLIC_FILES` entry it is unreachable, which is the intended default.
