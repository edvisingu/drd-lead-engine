# Security review

Scope: the DRD Lead Engine server (`server/*.js`), the browser client (`client/app.js`, `client/index.html`) and the deploy config. Written on `pilot-readiness/2026-11-19`; that work now lives on `student-build/phase1-safe-parallel`.

Sources:
- the security audit `docs/audit/security.md` (SEC-1 to SEC-18);
- the independent review `docs/audit/independent-review.md` (IND-*);
- the backend audit `docs/audit/backend-db.md` (BE-*);
- the built-in `security-review` skill run on this branch's diff (result: **no high-confidence vulnerabilities introduced by the diff**);
- the main agent's own reproductions.

Nothing here is a legal opinion.

## Threat model

| Actor | Can reach | What they want | Main controls (status) |
|---|---|---|---|
| Anonymous internet | `/v1/auth/*`, `/v1/health`, `/u/<token>`, `/p/<token>`, static files | crash or lock the server, guess the password, read data | login throttle (done); body caps (done); crash backstop (done); static allowlist (sound); CSRF on cookie writes (**done, 2d9b951**). Proxy-wide lockout remains (SEC-7) |
| A prospect holding a `/u/` or `/p/` token | their own unsubscribe and page | opt out (legitimate); view the page | one-click RFC 8058 (**fixed, 4803121**); tokens are 24 random bytes; page re-checks consent and suppression |
| Someone with log access | server logs | replay `/u/` or `/p/` tokens | tokens redacted (**done, 1b835e2**) |
| A spoofed reply sender | the reply poller | mark a lead hot, schedule a follow-up, trigger suppression | suppression fails safe; a "hot" flag on a spoofed From remains (SEC-15, Low) |
| An operator (authenticated) | every `/v1/*` | mistakes: wrong mailbox, wrong credential, deleting an opt-out, duplicate sends | `credential_env` allowlist (**done**); recipient opt-outs can't be deleted (**done**); jobs restricted (**done**); in-process duplicate guard (**done**); durable key (**Approval A1**) |
| A compromised API key | every `/v1/*` for that org | data exfiltration, sending | no key scopes, rotation or expiry (SEC-12, open); no tenant isolation (SEC-1, single tenant only) |
| A malicious website the operator visits | the operator's browser session | state changes through the cookie | Origin and JSON checks (**done**); DNS rebinding against the no-password loopback mode remains (SEC-5; dev mode only) |

## Sending pathway (P0.3)

How this was traced: Graphify is connected, but this repository isn't indexed (`list_repositories` shows only another repo, `not_started`), so the trace was done by grep and reading. `grep` for `googleapis|sendUpdates|/drafts|messages/send|transport.send|https.request` over `server/` (excluding tests) finds exactly **two** places that can make mail leave:

1. `transports/gmail.js` (drafts and messages/send). It is reachable only through `transport.send` at `sending.js:~426`, inside `send()`, which is called only by `sequences.runStep`.
2. `calendar.js` `POST …/events?sendUpdates=all`. Google emails the invite.

Everything else that "looks like sending" doesn't send:
- `POST /v1/conversations/:id/reply` stores a note;
- the legacy `/v1/campaigns/:id/send` now returns 410;
- `replies.poll` and `research` only read.

```mermaid
flowchart TD
  subgraph Triggers
    EN["POST /v1/campaigns/:id/enrol"]
    REV["POST /v1/jobs/:id/revive"]
    DR["POST /v1/jobs/drain (manual)"]
    JOBS["POST /v1/jobs (replies.poll only)"]
    LEG["POST /v1/campaigns/:id/send"]
    REPLY["POST /v1/conversations/:id/reply"]
    BOOK["POST /v1/calendar/book"]
  end
  EN -->|"enqueue sequence.step (idempotency key)"| Q[(jobs table)]
  REV --> Q
  DR --> RUN
  Q --> RUN["runner tick: claim, lease 60 s"]
  RUN --> RS["sequences.runStep"]
  RS -->|"lead Exited / Done / Blocked / NeedsReview"| STOP1["stop, no send"]
  RS -->|"prior sends row for this step: SENT/DRAFTED"| AS["already_sent (+ repair lead)"]
  RS -->|"prior QUEUED/FAILED"| NR["NeedsReview + critical alert"]
  RS -->|"reply exit, out-of-office, window"| DEFER["exit or re-enqueue later"]
  RS -->|"unresolved merge field"| BLK["Blocked, SKIPPED row"]
  RS --> GATE["sending.send (frozen gate)"]
  GATE --> C1{"armed?"}
  C1 -- no --> SK["SKIPPED row: not_armed"]
  C1 -- yes --> C2{"consent.eligibility: not demo, not suppressed, live consent"}
  C2 -- no --> SK2["SKIPPED row: reason"]
  C2 -- yes --> C3{"active mailbox with registered transport; cap and gap, counting in-flight"}
  C3 -- no --> SK3["SKIPPED: at_cap / throttled / transport_unavailable"]
  C3 -- yes --> C4{"sender identification + footer + List-Unsubscribe"}
  C4 -- no --> SK4["SKIPPED: missing_sender_identification"]
  C4 -- yes --> QROW["QUEUED row written, then await transport"]
  QROW --> T{"transport"}
  T -->|dryrun| DRY["no delivery"]
  T -->|"gmail-draft / gmail-send, per-mailbox credential_env (allowlisted)"| HTTP["https-json: 30 s hard deadline"]
  HTTP --> GMAIL[("Gmail API: draft or send")]
  QROW --> RES["SENT / DRAFTED / FAILED row"]
  RES -->|FAILED| BLK2["lead Blocked (send_failed), no retry"]
  BOOK --> CG{"armed + consent.eligibility + no existing meeting"}
  CG -- no --> REF["refused, Google not called"]
  CG -- yes --> GCAL[("Google Calendar: invite email")]
  LEG --> GONE["410 legacy_send_removed, writes nothing"]
  REPLY --> NOTE["stores a note only; UI now says nothing was emailed"]
  JOBS --> POLL["replies.poll: reads mail only"]
```

**Gate coverage per path** (✔ enforced · ✘ not applicable or not enforced):

| Path | Armed | Demo | Suppression | Consent | Cap / gap | Bounce brake | Sender ID | Approved creds |
|---|---|---|---|---|---|---|---|---|
| sequence step → `sending.send` | ✔ | ✔ | ✔ | ✔ | ✔ (in-flight counted) | ✔ in code, but **no input** (A4) | ✔ | ✔ allowlist |
| calendar invite | ✔ (new) | ✔ (new) | ✔ (new) | ✔ (new) | ✘ (one invite per contact; meeting_exists check) | ✘ | ✘ (Google account identity) | fixed env names |
| legacy bulk send | 410 | — | — | — | — | — | — | — |

## Findings and status

| ID | Finding | Severity | Status |
|---|---|---|---|
| IND-5 | One-click unsubscribe returned 400 (JSON-only body parsing) | Critical (CASL) | **Fixed** `4803121` |
| P0.1 | Legacy bulk send faked sends, skipped consent, billed | High | **Fixed** `929d20d` |
| BE-1 to BE-6 / IND-1, IND-2, IND-7 | Same step sent twice (revive, manual job, drain overlap, crash, Blocked lead) | Critical | **Fixed**: in-process `87d19b0`, `77dda5e`; across processes by a unique index plus busy_timeout `7054c6c` (approved A1, A2) |
| SEC-2 / IND-6 | Calendar invites bypassed the gate | High | **Fixed** `093c933` |
| IND-3 | A stalled response froze the runner (sends and opt-out polling) | High | **Fixed** `154c49a` |
| AI-7 | Manual inbound opt-out depended on the classifier | High (CASL) | **Fixed** `0ab9d3d` |
| IND-8 / H7a | Manual suppressions didn't match; opt-outs deletable | High (CASL) | **Fixed** `670d6f6` |
| SEC-6 | `credential_env` could exfiltrate any env var to Google | Medium | **Fixed** `77dda5e` |
| SEC-4 | CSRF through SameSite=Lax only and text/plain JSON | Medium | **Fixed** `2d9b951` |
| SEC-8, SEC-10 | Tokens in logs; `e.message` returned | Low | **Fixed** `1b835e2` |
| SEC-9 | CSV formula injection | Low | **Fixed** `242378b` |
| AI-4 | Internal sales notes on the prospect page | Critical (prospect-facing) | **Fixed** `c78f13e` |
| SEC-1 | No tenant isolation | High once a second org exists | **Open.** Single-tenant only |
| SEC-3 | Logout didn't revoke the session | Medium | **Fixed** `119e981` (revocable sessions) |
| SEC-5 | No-password loopback mode: DNS rebinding / Host not checked | Medium (dev only) | Open; never run without a password on a shared network |
| SEC-7 | Login lockout was global behind a proxy | Medium | **Fixed** `bd402a6` |
| SEC-11 | No CSP on the app, API or `/u/` | Low | **Fixed** `bd402a6` |
| SEC-12 | API keys: no UI, scopes, expiry or rotation; seed writes plaintext `.dev-token` | Low | Open |
| SEC-13 | AI-cost routes have no spend ceiling | Medium | Open (no key set in the pilot, so deterministic) |
| SEC-14 | Message bodies and research kept forever | Low (privacy) | Open: needs a retention decision |
| SEC-17 | No lockfile; `npm audit` → ENOLOCK; Dockerfile `\|\| true` | Low | **Fixed** `aaf6db9`: lockfile, `npm audit` in CI (0 vulnerabilities), non-root image |

## Dependency audit

- At the time of the audit, `npm audit` failed with **ENOLOCK** because there was no lockfile.
- **Now:** `package-lock.json` is committed (`aaf6db9`). CI runs `npm audit --audit-level=high`, which reports 0 vulnerabilities, and checks that the lockfile is current.
- The only declared package is the optional `@anthropic-ai/sdk`. It is not installed unless the image is built with `INSTALL_AI_SDK`.
- CI enforces "no runtime dependencies". No upgrades were made.

## Remaining risk for a controlled pilot

1. Duplicate sends are now refused by the database (A1). A database that already held duplicates opens without the index and logs a warning. Still **run one instance**: two machines would mean two databases (Fly volumes are per machine).
2. Bounces aren't fed back (A4). **Watch the mailbox by hand.**
3. Critical alerts can now be resolved with an audited reason (A3, `4e81259`).
4. Single tenant only (SEC-1).
5. ~~Proxy-wide login lockout~~ fixed. Set `DRD_TRUSTED_PROXY_HEADER` only behind a proxy that sets it (Fly: already in `fly.toml`).
