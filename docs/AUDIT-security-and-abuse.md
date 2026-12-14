# Audit: security, abuse resistance, and the hardening backlog

**Branch:** `student-build/phase1-safe-parallel`
**Date:** 23 November 2026
**Method:** ~90 adversarial probes against a running instance on
`127.0.0.1:8788`, every finding confirmed against source and, where it
mattered, re-confirmed by calling the frozen module directly.
**Sending:** **NOT ACTIVATED** throughout. Nothing was armed or sent.

**Read in order:** [`HANDOFF-windows-parity.md`](HANDOFF-windows-parity.md) →
[`AUDIT-whitelabel-readiness.md`](AUDIT-whitelabel-readiness.md) → this file.

---

## 1. Headline

**One HIGH finding, and it defeats the invariant this system cares about most.**

Suppression matching is exact-string. Four address variants of a suppressed
person import cleanly and come back `eligible: true` from the frozen consent
module. On Gmail and Google Workspace — the transport this system is built for
— two of those variants deliver to **the same human inbox** that asked to stop
being emailed.

Everything else held. The static allowlist is airtight, CSRF is properly
defended, prototype pollution fails, the arming gate survived a 40-way
concurrent race, and no probe produced a 5xx or killed the process.

---

## 2. HIGH — suppression is bypassed by address normalisation

### Observed

`target@example.invalid` suppressed (scope Global). Then:

| Variant | Address | Import | Same human inbox? |
|---|---|---|---|
| exact | `target@example.invalid` | rejected | — |
| uppercase | `TARGET@example.invalid` | rejected | — |
| domain rule | `anyone@banneddomain.invalid` | rejected | — |
| **plus tag** | `target+newsletter@example.invalid` | **ACCEPTED** | **yes, on Gmail/Workspace** |
| **dots** | `t.a.r.g.e.t@example.invalid` | **ACCEPTED** | **yes, on gmail.com** |
| **homograph** | `tаrget@…` (Cyrillic а) | **ACCEPTED** | no, but defeats an operator blocklist |
| **subdomain** | `anyone@mail.banneddomain.invalid` | **ACCEPTED** | n/a — domain rule does not descend |

Confirmed end to end by calling the frozen module directly:

```
blocked+tag@example.invalid (origin=import)
  -> {"eligible":true,"reason":"ok","basis":"express","consentId":"cs_…"}
```

`origin=import`, not `demo`. The demo guard does not apply. Once armed with a
real list, **this address gets mail.**

### Cause

Two layers normalise differently, and neither covers the local part.

- `POST /v1/suppressions` trims, lowercases, and unwraps `mailto:`,
  `Name <addr>` and `@domain` — a deliberate fix (IND-8, FIX-9). It does
  **not** strip `+tags` or dots.
- `consent.js` compares exact strings, by design: *"Suppression matching
  (frozen consent.js) compares exact strings, and stored addresses are
  lowercase."*

Case and whitespace were fixed. Local-part equivalence was not.

### Why this is the same family as the bug that triggered the freeze

`docs/HANDOFF-student-build.md` records a mutation test where suppression was
changed from org-wide to brand-scoped and **the whole suite passed, 93/0**. The
lesson drawn was that this core "can be broken in ways that look like tidying
up." This finding is the mirror image: the core was never broken, it was just
never complete, and again **no test notices.**

### Recommended fix — and why it is not mine to make

The natural fix is a shared canonicalisation helper applied at both ends:
lowercase, trim, strip `+suffix`, strip dots for known dot-insensitive
providers, and match a domain rule against subdomains. Store the canonical
form alongside the raw value so the audit trail keeps what was actually
submitted.

That changes what `consent.js` decides. It is **frozen**, and the handoff is
explicit: *"If you think the core needs to change, say so, with the case, and
wait. Do not change it and see if tests pass."* So: this is the case, and I am
waiting. See **Q11**.

Note the asymmetry that makes this safe to fix: canonicalising can only ever
suppress **more** people, never fewer.

---

## 3. HIGH-LATENT — webhook URLs are stored with zero validation

```
POST /v1/webhooks  accepted every one of these, 201:
  http://169.254.169.254/latest/meta-data/     (cloud instance metadata)
  http://127.0.0.1:8788/v1/readiness           (loopback, this server)
  http://[::1]:8788/
  file:///C:/Windows/win.ini
  gopher://127.0.0.1:11211/_stats
  javascript:alert(1)
  not-even-a-url
```

`server/api/routes/operations.js:254` checks only that `url` is truthy, then
stores it verbatim.

**There is no live SSRF today.** `fireWebhook` records deliveries and never
makes an outbound request:

> *Recorded rather than sent: outbound delivery is the integration point.*

So this is a landmine, not a wound. The moment anyone implements delivery —
which that comment invites — every stored URL becomes an outbound request from
inside the deployment's network. On a cloud host, the metadata endpoint hands
out credentials.

**Fix it now, while it is free:** validate on write. Require `https:` (or
`http:` only for loopback in dev), reject link-local `169.254.0.0/16`, private
ranges, `localhost`/`::1`, and any non-HTTP scheme. Re-resolve and re-check at
delivery time too, or a DNS rebind walks straight through the write-time check.

---

## 4. MEDIUM findings

### 4.1 No cap on sequence length

A campaign with a **50,000-step sequence** was accepted and stored in full
(verified: `stored sequence length -> 50000`). `sequences.js` walks the
sequence per lead, per run. With 193 leads that is ~9.6M step evaluations
queued against the job runner. One API call, authenticated, no cap.

Cap it at something defensible (20? 50?) and return `400` above it.

### 4.2 CSV formula injection survives import

`=cmd|'/c calc'!A1`, `+HYPERLINK(...)`, `@SUM(1+1)` and `-2+3+cmd|...` all
import cleanly into a contact's **name**. Inert inside the app — nothing
evaluates them — and there is no CSV export route today, so this is latent
like §3.

It stops being latent the first time anyone adds "export list to CSV", which
is an obvious feature request for a lead tool. The fix belongs on the export
side: prefix any cell starting with `= + - @ TAB CR` with a single quote.

### 4.3 Deep JSON nesting drops the connection without an error

| Depth | Result |
|---|---|
| 100 / 1 000 / 2 000 | `201` |
| 5 000 | connection dropped, no status |

The server **survives** — `/v1/health` answered `200` immediately after. But
the client gets a transport error instead of `400 invalid_json`. Same shape as
the Windows 413 problem in the companion file: a refusal the client cannot
read. Low impact, easy fix, worth doing for the error-shape consistency this
codebase otherwise maintains.

### 4.4 CRLF in a name field imports successfully

`"Bob\r\nBcc: evil@x.invalid"` as a **name** imported with `accepted:1`.
CRLF in the **email** field was correctly rejected.

`gmail.test.js` has 43 checks on RFC 822 / RFC 2047 construction and
`test:transport` adds 82 more, so header assembly is probably escaping this
correctly. I did not get to prove it, because proving it means assembling a
real message, and that is the one path nobody should exercise casually.
**Unverified, not cleared** — see Q13.

---

## 5. What held up

| Attack | Result |
|---|---|
| Static file allowlist — db, `consent.js`, `package.json`, `.git/config`, `.dev-token`, 2 traversal encodings | **all 404** |
| CSRF, ambient credential, foreign Origin | `403 cross_site_request` |
| CSRF, form-encoded body | `415 json_required` |
| CSRF, `text/plain` body | `415 json_required` |
| Prototype pollution — `__proto__` and `constructor.prototype`, object and raw-string bodies | no pollution |
| Arming race — 40 concurrent `POST /v1/readiness/arm` | `409` ×40, still disarmed |
| Arming bypass — `force`, `skip_checks`, `override`, `confirm` | `409` ×4 |
| Consent forgery — future `consent_captured_at` | rejected |
| Consent forgery — invented `consent_basis` | rejected |
| Suppression — exact, uppercase, mixed-case domain, exact domain rule | rejected |
| Unsubscribe token enumeration | uniform `404`, 6ms vs 4ms (no timing signal) |
| Audit log | no `POST`/`PATCH`/`DELETE` route; append-only via API |
| SQL injection, XSS, NUL, RTL override | stored as inert data |
| Rate limit | 300/min enforced; 171× `429` out of 350 |
| Cross-org API key | `403 org_not_supported` |
| `X-HTTP-Method-Override` | ignored |
| 5xx from any probe | **none** |

The CSRF defence deserves a specific mention: it is scoped exactly right.
Ambient credentials (session cookie, loopback owner) get Origin and
content-type enforcement; Bearer API keys, which are not ambient, are
correctly exempt. The code comment shows this was a real finding (SEC-4) that
was fixed properly rather than papered over.

---

## 6. Honest coverage — what I did NOT test

Stating this plainly because an audit that implies full coverage is worse than
no audit.

| Untested | Why |
|---|---|
| Gmail OAuth, real send, real reply polling | no credentials; and arming is the one thing not to casually exercise |
| Google Calendar booking against live Google | same |
| Actual RFC 822 assembly of a CRLF-bearing name (§4.4) | requires driving the send path |
| Personal pages `/p/` full lifecycle — create, approve, revoke, expiry | `test:assets` covers 46 checks; I only probed the public GET |
| Backup / restore / pruning | `test:ops` covers 13 checks; not independently probed |
| TLS, HSTS, cert handling | no HTTPS layer in-process; it is a deployment concern (`deploy/DEPLOY.md`) |
| Soak / memory growth over hours | needs a long-running harness |
| The browser UI beyond the 25 Playwright checks | no independent DOM-level XSS sweep |
| Dependency supply chain | 4 packages, 0 vulnerabilities per `npm audit`; not reviewed by hand |
| `server/api/server.js:521` destroy-after-write | flagged in the companion file, still unexamined |

---

## 7. Hardening backlog — what should be built

Ordered by value per hour, not by severity.

| # | Build | Size | Why |
|---|---|---|---|
| 1 | Canonical address matching for suppression (§2) | small | Closes the one HIGH. Can only ever suppress more |
| 2 | Webhook URL validation on write **and** at delivery (§3) | small | Free now; an SSRF later |
| 3 | Cap sequence length (§4.1) | tiny | One `400` |
| 4 | Reject unknown query/body params with `400` | medium | Would have caught the dropped `brand_id` and the ignored `brand` filter on day one. See the whitelabel audit §3.3–3.5 |
| 5 | CSV-escape on any future export (§4.2) | small | Write it with the export, not after |
| 6 | `400 invalid_json` instead of a dropped socket on deep nesting (§4.3) | small | Error-shape consistency |
| 7 | Mutation-test the suppression matcher specifically | medium | The one mutation that mattered passed 93/0. §2 passed everything too |
| 8 | Pagination on `/v1/suppressions`, `/v1/audit`, `/v1/jobs` | small | Unbounded responses at real list sizes |
| 9 | A `SECURITY.md` with the threat model actually written down | small | Several defences here exist because of a past incident; the reasoning lives only in code comments |
| 10 | Dependency and container scanning in CI | small | 4 deps today, but the Dockerfile ships a base image |

Items 1–3 are the ones I would do before anyone else touches this branch.

---

## 8. Test artifacts left behind

This audit and the previous one wrote to the **demo** database
(`server/drd.db`): ~35 junk campaigns including one with a 50,000-step
sequence, ~15 imported contacts on `@example.invalid`, several suppressions,
one `northwind` brand identity, and assorted webhooks pointing at
metadata/file/gopher URLs.

**`npm run seed` rebuilds it from scratch.** Nothing real existed to damage,
nothing was sent, and the readiness gate never moved off `canArm: false`.

---

## 9. Open questions

**Q11. Approve a canonical-address fix for suppression (§2)?** It changes what
the frozen `consent.js` decides, so per the handoff I am raising it rather than
doing it. The case: four variants of a suppressed person are currently
`eligible: true`, two of them reach the same inbox on the exact mail provider
this system targets, and canonicalising can only suppress more people, never
fewer. It wants its own mutation test (§7 item 7).

**Q12. Validate webhook URLs now (§3), before delivery is implemented?** Cheap
today, a genuine SSRF once someone acts on the "outbound delivery is the
integration point" comment.

**Q13. Someone should prove §4.4 one way or the other** — assemble a message
for a contact whose name contains CRLF and read the raw RFC 822 output. I did
not, because that means driving the send path. It is probably fine. "Probably"
is not what you want next to header injection.

**Q14. Should unknown parameters be rejected?** Raised as Q9 in the whitelabel
audit and it keeps earning its place: it is the single change that would have
surfaced the dropped `brand_id`, the ignored `brand` filter, and the ignored
suppression filter, all without anyone looking for them.
