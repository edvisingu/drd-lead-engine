# Reconciliation: two independent audits, same branch, same day

**Branch:** `student-build/phase1-safe-parallel`
**Date:** 24 November 2026
**What this is:** the student build and a parallel Claude Opus 5 session each
audited this branch within about 24 hours of each other, without seeing each
other's work. This file merges the two, resolves where they disagree, and
replaces both priority lists with one.

**Read in order:** [`START-HERE.md`](START-HERE.md) →
[`HANDOFF-windows-parity.md`](HANDOFF-windows-parity.md) →
[`AUDIT-whitelabel-readiness.md`](AUDIT-whitelabel-readiness.md) →
[`AUDIT-security-and-abuse.md`](AUDIT-security-and-abuse.md) →
[`audit/stress-and-edge-cases.md`](audit/stress-and-edge-cases.md) → this file.

**Sending:** NOT ACTIVATED in either audit. Nothing was armed, nothing sent.

---

## 1. The short version

The two audits barely overlap, and that is the useful part. They failed in
opposite directions, which is the best argument for keeping both harnesses.

| | Student build | Claude session |
|---|---|---|
| Method | automated: 10,005 fuzz requests over 88 routes, 15,000-request load, 8-process race | hand-driven: ~150 targeted probes reasoning about *meaning*, plus source tracing |
| Strength | **breadth.** Hit every route with every wrong type | **depth.** Followed domain logic to where the types are all correct and the answer is still wrong |
| Blind spot | **semantics.** A fuzzer cannot know that `a+tag@x` and `a@x` are the same person | **coverage.** ~150 probes missed four routes that return 500 on wrong-type input |

**Each found real things the other could not have.** Neither audit is
redundant. Run both.

---

## 2. The decisive question: did the fuzzer catch the suppression bypass?

**No, and it structurally cannot.** This was the reason for writing this file.

`AUDIT-security-and-abuse.md` §2 reports the one HIGH finding: suppression
matching is exact-string, so `target+tag@`, `t.a.r.g.e.t@`, a Cyrillic
homograph, and a subdomain of a suppressed domain all import clean and return
`eligible: true` from the frozen consent module. Two of those reach the same
human inbox on Gmail.

The student harness does not reach it:

- `scripts/audit/fuzz.js` derives routes from source and throws **hostile
  types** at discovered fields — wrong type, oversized, `__proto__`, traversal.
  Every bypass address above is a **well-formed string**. It is exactly what
  the route expects. No type-fuzzer flags it.
- `scripts/simulate.js` checks suppression with
  `lower(value) = lower(?)` — case-insensitive only, which is the same blind
  spot the production matcher has. The simulation would report the bypass as
  correctly suppressed.

This is the same shape as the mutation test recorded in
`HANDOFF-student-build.md`: suppression changed from org-wide to brand-scoped
and **93 of 93 checks passed**. Twice now, the suppression matcher has been
wrong in a way no automated suite notices.

**That is the lesson worth keeping.** Fuzzing proves the system does not
*crash*. It cannot prove the system is *right*. Suppression is where being
right matters most, and it is the one place with no semantic test at all.

→ Action: this is **Q11**, and it is the highest-priority item in either audit.

---

## 3. Where the two audits disagreed, and who was right

### 3.1 "No 5xx" — the Claude session was too confident

`AUDIT-security-and-abuse.md` §5 says *"no probe produced a 5xx."* True of
those ~150 probes, and **misleading as a general claim.** The fuzzer's 10,005
requests found **37 genuine 500s across four routes** (F4).

Reproduced here on Windows, exactly:

```
routes 88, requests 10005
byStatus: 200:838  201:45  400:3397  401:34  404:4842
          409:293  410:270  413:2  429:190  500:37  503:57
fiveXX 94 (37 true 500s + 57 503s), errors 0, slow 0, alive true
```

**37, the same number he reported.** The student audit is correct and the
Claude claim should be read as scoped to its own probe set. Breadth won here.

### 3.2 F1, the cross-process cap race — platform-dependent

He measured the daily cap exceeded in **19 of 23 trials** (up to 28 against a
cap of 25), with 8 processes on one database.

Re-run on Windows / Node 24.14.0, three times:

```
8 processes x 10 trials: duplicates 0, cap exceeded in 0 trial(s)
8 processes x 10 trials: duplicates 0, cap exceeded in 0 trial(s)
8 processes x 10 trials: duplicates 0, cap exceeded in 0 trial(s)
```

**0 of 30.** The finding does not reproduce on Windows.

**He is still right and the finding stands.** The read-then-insert window in
`sending.canSend` → `send()` is real in the source, and production is Linux on
Fly. Windows SQLite file locking is mandatory rather than advisory, which
plausibly serialises the writers that race on Linux.

What matters for the placement: **a developer working only on Windows would
conclude this bug does not exist.** Platform determines the answer, so record
the platform with every result. That is the same lesson as
`HANDOFF-windows-parity.md` §6, arriving from the opposite direction — there,
Linux CI was hiding a failure that only Windows showed.

### 3.3 The cloud-metadata URL — same observation, different time horizon

Both audits fed `http://169.254.169.254/...` to the webhook route. Both are
accurate; they answer different questions.

- **Student (held):** "a cloud-metadata URL … stored as plain text. Nothing
  executed, nothing was fetched." Correct **today** — `fireWebhook` records
  deliveries and never makes a request.
- **Claude (HIGH-LATENT):** the URL is stored with **no validation at all**,
  and the code comment says *"outbound delivery is the integration point."*
  The first person to implement delivery turns every stored URL into an
  outbound request from inside the deployment.

Not a contradiction. "Nothing is fetched" and "the thing that will fetch it is
an invited next step" are both true. Validate on write now, while it is free.

→ **Q12.**

### 3.4 Check counts still disagree

He reports **940/940** in the sandbox. The Windows run reports **939 total,
938 passing, 1 failing**. The README says 930 and `test` reports 165 where the
README says 155. Three documents, three numbers.

→ **Q6**, still open. Someone should make one number true.

---

## 4. The merged finding list

Severity is the higher of the two audits' ratings. "Protected" means the fix
touches a frozen file and needs Andre's approval.

| ID | Finding | Sev | Found by | Protected |
|---|---|---|---|---|
| **S1** | Suppression bypassed by `+tag`, dots, homograph, subdomain | **HIGH** | Claude | **yes** (`consent.js`) |
| **S2** | Webhook URLs stored with no validation (latent SSRF) | HIGH-latent | both, differently | no |
| **F1** | Daily cap not atomic across processes (Linux only) | Medium | student | **yes** (`sending.js`) |
| **F2** | Malformed clearance breaks the readiness gate | Medium | student | no |
| **F3** | Any clearance row satisfies the legal/CPA gate | Medium | student | decision |
| **S3** | No cap on sequence length (50,000 steps accepted) | Medium | Claude | no |
| **S4** | CSV formula injection survives import | Medium | Claude | no |
| **F4** | 37 × 500 on four routes from wrong-type input | Low | student | no |
| **F5** | Calendar booking returns 503 + internal SQLite text | Low | student | no |
| **F6** | Mailboxes accept non-addresses | Low | student | no |
| **F7** | Idle sockets not timed out by the app | Low | student | no |
| **F8** | All browser sessions share one rate-limit bucket | Low | student | no |
| **S5** | Deep JSON nesting drops the connection, no 400 | Low | Claude | no |
| **S6** | CRLF in a name field imports — **unverified** | unknown | Claude | no |
| **W1** | No way to create a brand, project or ICP | blocker | Claude | no |
| **W2** | `campaigns.brand_id` dropped by the INSERT | Medium | Claude | no |
| **W3** | `brand` silently ignored on search and segments | smell | Claude | no |

W1–W3 are the whitelabel blockers; see `AUDIT-whitelabel-readiness.md`.

### What both audits independently confirmed held

Sending stayed disarmed under 10,005 hostile requests **and** under 40
concurrent arming attempts. No SQL injection, no XSS execution, no prototype
pollution, no path traversal, no secret leak from the static allowlist.
Duplicate-send protection held across processes in 53 trials between us
(23 his, 30 mine). The body cap, CSRF checks, job-kind allowlist and
`credential_env` allowlist all held. `npm audit`: 0 vulnerabilities.

**The safety core is the strongest part of this system.** Two independent
audits using opposite methods agree on that.

---

## 5. One merged priority order

Replaces the orders in both audits.

| # | Work | Why here |
|---|---|---|
| 1 | **S1** — canonical address matching for suppression | The only HIGH. Protected, so it needs approval first. Can only ever suppress *more* people, never fewer |
| 2 | **S2** — validate webhook URLs on write and at delivery | Free now, an SSRF the moment delivery is built |
| 3 | **F2 + F4 + F5 + F6 + S3 + S5** — one input-validation change set | Six findings, one shape, no protected files, each with a test. The student's suggested grouping, extended |
| 4 | **W2** — add `brand_id` to the campaign INSERT | One line. Resurrects per-brand sender identity already built in `sending.js` |
| 5 | **F1** — wrap cap-count and QUEUED insert in `BEGIN IMMEDIATE` | Protected. Real on Linux, which is production |
| 6 | **A semantic test for suppression** | §2. Neither harness has one, and the matcher has now been wrong twice |
| 7 | **F7** — `headersTimeout` / `requestTimeout` | Mitigated by the proxy in production |
| 8 | **W1** — `POST /v1/projects` and `POST /v1/icps` | Unblocks whitelabel. Gated on Q7 |
| 9 | **F3** — decide what a clearance must contain | Needs a policy answer, not code |
| 10 | **F8** — per-session rate-limit buckets | Only bites with several testers on one instance |

Items 1 and 2 before anyone touches anything else.

---

## 6. What neither audit covered

Both audits stopped at the same wall, for the same good reason.

- **Real Gmail send, OAuth, reply polling against a live mailbox.** No
  credentials, and arming is the one thing not to exercise casually.
- **Live Google Calendar booking.**
- **S6** — whether a CRLF-bearing name is escaped during RFC 822 assembly.
  `test:gmail` (43) and `test:transport` (82) suggest yes. Neither audit
  proved it. **Unverified is not cleared** → **Q13**.
- **TLS, HSTS, certificates.** Deployment concern, see `deploy/DEPLOY.md`.
- **Soak testing.** RSS went 97 MB → 145 MB over ~15,000 requests. Not
  evidence of a leak; nobody watched it for hours.
- **DOM-level XSS sweep** beyond the 25 Playwright checks.
- **`server/api/server.js:521`** — the same destroy-after-write shape as the bug
  in `HANDOFF-windows-parity.md` §4a, with no test watching it → **Q5**.

---

## 7. For whoever picks this up

Three things this exercise demonstrated better than any document could assert.

**1. Breadth and depth find different bugs, and you need both.** 10,005
automated requests found 37 crashes that 150 careful probes missed. 150
careful probes found a consent bypass that 10,005 automated requests could
never reach. Neither harness is the safety net; together they are closer.

**2. Record the platform with every result.** F1 is real on Linux and invisible
on Windows. The Windows 413 crash was invisible on Linux. Two findings, both
platform-determined, pointing opposite ways. A result without its platform is
not a result.

**3. A passing suite is evidence of nothing in particular.** Suppression has
now been wrong twice — once by mutation (93/93 passed), once by omission
(940/940 passed). Both times every test was green. When you change the consent
path, the question is never "did the tests pass." It is "what would this let
through that should not get through."

Also worth repeating from `HANDOFF-windows-parity.md` §6: during that
investigation the diagnosis was wrong twice, and both wrong answers survived
exactly one run. Run it five times before you believe it.
