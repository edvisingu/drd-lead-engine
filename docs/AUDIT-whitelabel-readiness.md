# Audit: stress test and whitelabel readiness

**Branch:** `student-build/phase1-safe-parallel`
**Date:** 23 November 2026
**Method:** black-box probing of a running instance on `127.0.0.1:8788`, plus
source reading to confirm each cause. ~60 probes across auth, injection,
consent, the arming gate, concurrency, rate limiting and the brand path.
**Read in order:** [`HANDOFF-windows-parity.md`](HANDOFF-windows-parity.md) -> this file ->
[`AUDIT-security-and-abuse.md`](AUDIT-security-and-abuse.md), which carries the
abuse testing and the hardening backlog (one HIGH finding: suppression is
bypassed by plus-addressing).
**Sending:** still **NOT ACTIVATED**. Nothing in this audit armed or sent anything.

---

## 1. Verdict in one paragraph

**The safety core is the strongest part of this system and it held under
everything thrown at it.** The gate cannot be talked around, generated contacts
are structurally unsendable, and no input produced a 5xx. **The whitelabel goal
— add a brand, have the system research it and build a campaign — is not
reachable today.** Not because it is broken, but because three creation
endpoints do not exist: there is no way to create a project, an ICP, or a brand
through the API. What exists is a single-tenant instance with eight brands
hardcoded in `client/data.js`. This matches the Phase 2 brief, which is explicitly
unstarted and explicitly gated on Phase 1 producing real replies.

---

## 2. What is working

Each line was observed, not inferred.

### The arming gate is not negotiable

Four bypass shapes, all refused with `409 readiness_failed`:

```
arm with armed=true       -> 409   8 blocking checks failing
arm with force:true       -> 409
arm with skip_checks:true -> 409
arm with override+confirm -> 409
final state: armed=false, canArm=false
```

Eleven readiness checks, nine blocking. Currently failing: `no_demo_data`,
`has_real_contacts`, `consent_coverage`, `sender_identification`,
`has_active_mailbox`, `unsubscribe_url`, `email_authentication`,
`clearance_recorded`. Passing: `transport_available`, `no_critical_alerts`.

A campaign send while disarmed is refused. This is the single most important
behaviour in the system and it is solid.

### Generated contacts cannot be emailed

```
GET /v1/contacts/<seeded>/consent
  {"eligibility":{"eligible":false,"reason":"demo_contact",
   "detail":"Generated sample data is never sendable"}}
```

Structural, not advisory. 696 seeded contacts, none reachable.

### Input handling

| Probe | Result |
|---|---|
| `'; DROP TABLE campaigns;--` as a campaign name | stored as text, table intact |
| `<img src=x onerror=alert(1)>` | accepted as inert data |
| `__proto__` pollution attempt | did not pollute |
| Malformed JSON / bare string body | `400` |
| NUL byte + RTL override in a name | handled |
| Path traversal `/v1/companies/../../etc/passwd` | `404` |
| 7 garbage-input probes | **zero 5xx** |

### Auth and limits

- Forged token, mutated token → `401`.
- A key belonging to another org → `403 org_not_supported`.
- Rate limit verified live: 350 authenticated requests produced
  **179× 200, 171× 429**. The ceiling is `RATE = { windowMs: 60000, max: 300 }`.
- Login throttle is separate and tighter: 10 per client / 50 global per 15 min.
- 25 parallel campaign creates: all answered, no 5xx.

### The engine itself

- `POST /v1/research` returned in **28 ms**, deterministic, producing real
  prose about the target company.
- `POST /v1/emails/generate` produced a usable, specific opener referencing a
  live hiring trigger. No API key needed — `/v1/health` reports
  `{"provider":"deterministic"}`.
- Lookalikes, segments, search all return populated results.

### The UI is honest about what is real

The Overview carries a `PARTLY SAMPLE` banner naming exactly which screens are
server-backed and which are generated. Demo-only actions call `localOnlyToast`,
which says *"in this browser only. Not saved to the server (this screen is a
demo)."* That was a student-build fix (UI audit UI-3) and it works.

---

## 3. What is breaking the whitelabel goal

### 3.1 There is no way to create a brand — BLOCKER

`PUT /v1/org/brands/:id` looks like brand creation. It is not. It writes one
row to `brand_identities` holding a **legal name string for the email footer**
and nothing else.

Observed, creating `northwind`:

```
PUT  /v1/org/brands/northwind  -> 200  {"brand_id":"northwind","legal_name":"Northwind Robotics Inc."}
GET  /v1/org/brands            -> present
GET  /v1/projects              -> ABSENT  (still only prj_root)
GET  /v1/icps                  -> 5 ICPs, unchanged. The new brand got 0.
data.js                        -> 'northwind' not present; the UI cannot show it
```

The eight brands the UI displays are hardcoded in `client/data.js`: `drdverse`,
`edvisingu`, `drdsports`, `platform`, `coaching`, `crediversity`, `hireed`,
`drdlearn`.

### 3.2 No ICP creation endpoint — BLOCKER

The ICP is the input to discovery, scoring, research and copy. There is no way
to make one.

```
POST /v1/icps          -> 404 not_found
PUT  /v1/icps/icp_new  -> 404 not_found
POST /v1/projects      -> 404 not_found
```

Only `GET /v1/icps` and `PATCH /v1/icps/:id` (approve/reject) exist. ICPs come
from the seed. **A new brand can never get one**, so it can never be researched
or campaigned against. This is the single hard blocker.

### 3.3 `brand_id` is silently dropped on campaign creation — REAL DEFECT

The column exists. The INSERT omits it.

```js
// server/api/routes/campaigns.js — POST /v1/campaigns
INSERT INTO campaigns (id,project_id,name,icp_id,goal,tone,status,
                       autopilot,budget,spend,sent,replies,positive,
                       sequence_json,created_at)
// brand_id is in the table. It is not in this list.
```

Verified: posting both `{brand:"northwind"}` and `{brand_id:"northwind"}`
returns `201`, and the stored `brand_id` is `null`. No parameter name works.

**Why it matters.** `sending.js` has a complete per-brand sender-identity
feature:

```js
brandLegalName(db, orgId, brandId)   // sending.js:224
footer(org, unsubUrl, legalName)     // "legalName overrides the
                                     //  organisation's, so a brand signs as itself"
```

`sending.js:402` resolves the footer name from the campaign's `brand_id`.
Because that is always `null`, every brand would sign with the organisation's
legal name. **It fails closed** — `footer()` returns
`{ok:false, missing:["legal_name"]}` and blocks the send rather than signing
wrongly — which is the correct failure mode. But a built, frozen, CASL-relevant
feature is unreachable through the API. This is the cheapest high-value fix in
the list: add `brand_id` to the INSERT.

### 3.4 `brand` is silently ignored on discovery — DESIGN SMELL

```
/v1/search/companies?q=a                        -> 50 results
/v1/search/companies?q=a&brand=totally-made-up  -> 50 results   (identical)
/v1/segments            vs  ?brand=totally-made-up -> byte-identical
```

The parameter is accepted and discarded. Nothing errors, so it looks like
brand scoping works when no scoping happened. Same class as 3.3: the API
accepts vocabulary it does not implement.

### 3.5 Unknown query params are never rejected

```
/v1/suppressions            -> 4 rows
/v1/suppressions?q=zzz...   -> 4 rows   (filter ignored, returns everything)
```

`GET /v1/suppressions` takes no filter and has no pagination. Combined with 3.4
this is a systemic habit: **a caller cannot tell a supported parameter from an
ignored one.** For a whitelabel product where other people write the callers,
that is a support burden. Rejecting unknown params with `400` would surface
3.3 and 3.4 immediately.

### 3.6 Single-tenant is a deliberate architectural decision

From `server/api/server.js`, verbatim in a comment:

> Contacts, companies and several other tables carry no `org_id`, and the
> browser session always resolves to the first organization, so this server is
> single-tenant.

A key for a second org is refused with `403 org_not_supported — This server
serves a single organization.` The Phase 2 brief agrees and is explicit:
*"It must not add a hosted multi-tenant mode without a separate conversation."*

**This is the thing to be clear-eyed about.** "Whitelabel" here means *one
deployment per tenant, reconfigured* — not *many brands in one instance*. If
the goal is a student pointing their own brand at their own copy, the
architecture supports it. If the goal is many brands served from one running
system, that is a different build and the handoff says to talk first.

### 3.7 "Run agent cycle" is a front-end simulation

`app.js:934 runAgentCycle()` is a timed animation. Step text is templated with
`Math.random()`, and it increments `c.sent += 6` and `spend` on Active
campaigns.

It is **honestly labelled** — it toasts *"Simulated agent cycle started"* and
*"Simulated agent cycle finished. Nothing was sent"*, and `save()` is a no-op
in backend mode, so **nothing reaches the server**. No data integrity problem.

But the headline control on the Overview of an "autonomous AI go-to-market
platform" is a mock, while the real research and generation endpoints that
*do* work sit behind no button. Worth knowing before a demo.

### 3.8 No pagination on three list endpoints

`/v1/suppressions`, `/v1/audit`, `/v1/jobs` return everything with no cursor.
`/v1/leads` and `/v1/conversations` do page. A real suppression list runs to
tens of thousands of rows.

---

## 4. The gap, as a work order

To make "add a brand, research it, build a campaign" real, in dependency order:

| # | Work | Size | Why it is first/last |
|---|---|---|---|
| 1 | Add `brand_id` to the campaign INSERT | **1 line** | Unlocks per-brand footers that are already built and frozen |
| 2 | `POST /v1/projects` — create a brand/project | small | Everything hangs off a project |
| 3 | `POST /v1/icps` — create an ICP under a project | small | **The hard blocker.** Without it nothing downstream can run |
| 4 | Honour `brand` in search/segments, or `400` on unknown params | medium | Stops silent no-ops; surfaces #1 and #3 as real errors |
| 5 | `tenant.json` + one loader shared by client and server | medium | Phase 2 tasks 1–2; kills the hardcoded brands in `client/data.js` |
| 6 | Neutralise the education/sports sample vocabulary | medium | Phase 2 task 5 |
| 7 | First-run flow: org → brand → mission → ICP | large | Phase 2 task 6, the actual product |
| 8 | Pagination on the three unbounded endpoints | small | Scale, not correctness |

Items 1–3 are the difference between "cannot be done at all" and "can be done
via API". They are small. Item 7 is the real project.

**The Phase 2 brief says not to start this until Phase 1 has produced real
replies**, and the reasoning is sound: *"Building a generic version of a system
that has never run once is how you generalise the wrong things."* Items 1–3 are
cheap enough to do anyway; 5–7 should wait.

---

## 5. Test artifacts left behind

This audit wrote to the **demo** database (`server/drd.db`):

- **31 junk campaigns** (`concurrent` ×25, `brand probe`, SQL/XSS/NUL-named
  probes, `Northwind Q1 outbound`) out of 36 total
- **1 brand identity** (`northwind`)
- **2 suppressions** (`stress-probe@example.invalid`, `stress.probe@…`)

Clean with `npm run seed`, which rebuilds the demo DB from scratch. No real
data existed to damage and nothing was sent.

---

## 6. Open questions for Andre

**Q7. Which whitelabel are we building?** One deployment per student,
reconfigured (architecture supports it, Phase 2 is a config extraction), or
many brands in one instance (different build, and the handoff says to have a
separate conversation first)? Everything in §4 depends on this answer.

**Q8. Approve items 1–3 as a small, safe unblock?** Three endpoints, no frozen
files touched, turns the whitelabel path from impossible into usable. Item 1 is
one line and resurrects a CASL-relevant feature that is currently dead.

**Q9. Should unknown query parameters be rejected?** It would be a breaking
change for any existing caller, and it would have caught 3.3 and 3.4 on day
one.

**Q10. Should "Run agent cycle" be wired to the real endpoints,** relabelled,
or removed from the Overview before anyone demos this?
