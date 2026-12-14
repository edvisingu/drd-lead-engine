
# Start here

Index for the 23 November 2026 audit package.

This is a package of four documents covering the
`student-build/phase1-safe-parallel` branch on 23-24 November 2026. Read them
in order; each assumes the one before it. Part 4 also folds in the student
build's own audit at `docs/audit/stress-and-edge-cases.md`, and its merged
priority list in section 5 **replaces** the orders given in the earlier parts.

| Part | What it covers | The one thing to take from it |
|---|---|---|
| [**1. Windows parity**](HANDOFF-windows-parity.md) | Getting `npm run verify` to run on Windows | The diagnosis was wrong twice. How that got caught is the lesson |
| [**2. Whitelabel readiness**](AUDIT-whitelabel-readiness.md) | Can you add a brand and campaign it? | Not today. Three creation endpoints do not exist |
| [**3. Security and abuse**](AUDIT-security-and-abuse.md) | ~90 adversarial probes | One HIGH: suppression is bypassable by plus-addressing |
| [**4. Reconciliation**](AUDIT-RECONCILIATION.md) | Merges this package with the student build's own fuzz/load/race audit | Breadth and depth found different bugs. One merged priority list |

## Before you touch anything

**Sending is deliberately disabled and must stay that way.** Nothing in this
package armed, sent, or loosened a gate. The readiness gate never moved off
`canArm: false`. If your work makes the gate easier to pass, you have broken
the most important thing in the system.

**Four files are frozen.** `server/compliance/consent.js`, `server/sending/sending.js`,
`server/compliance/readiness.js`, `server/data/db.js`. You may read them, call them and add
tests to them. You may not change what they decide. The reason is measured, not
assumed: four deliberate bugs were introduced into that core to see whether the
test suite would notice, and **one of them — changing suppression from org-wide
to brand-scoped — passed every test, 93 of 93.** This core can be broken in
ways that look like tidying up.

If you think the core needs to change, write the case and wait. Do not change
it and see whether the tests pass. The one mutation that mattered passed them
all.

## The state of the build

| | |
|---|---|
| Test suites | 14 |
| Checks | 939 total, **938 passing, 1 failing**, 0 crashes |
| Before this session (on Windows) | 774 passing, 127 never executed, 2 crashes |
| Sending | built, **disarmed**, draft-first |
| Readiness gate | 8 of 10 blocking checks failing — correct on a demo database |
| Uncommitted changes | 2 files, both awaiting Andre's review |

## Running it

```bash
cd C:\Users\user\drd-lead-engine
npm install
npm run seed                 # demo database, never run against a real one
PORT=8788 npm start          # http://127.0.0.1:8788
npm run verify               # all 14 suites; set CHROMIUM_PATH first (Part 1, §7)
npm run readiness            # print the go-live gate
npm run purge-demo           # remove the 696 generated contacts
```

## Open questions, all parts

These are decisions for Andre, not tasks for you to pick up unasked.

| # | Question | Part |
|---|---|---|
| Q1 | How should `e2e`'s 6 MB check assert in-process? | 1 |
| Q2 | Commit Playwright as a devDependency for Windows? | 1 |
| Q3 | Approve or reject the one-line `server.js` change? | 1 |
| Q4 | The frozen-file review from earlier passes — still blocking | 1 |
| Q5 | Audit for the same destroy-after-write pattern elsewhere | 1 |
| Q6 | Reconcile the published check counts with the real 939 | 1 |
| Q7 | Which whitelabel: one deployment per tenant, or many brands in one? | 2 |
| Q8 | Approve items 1–3 as a small, safe unblock? | 2 |
| Q9 | Should unknown query parameters be rejected? | 2 |
| Q10 | Wire, relabel, or remove "Run agent cycle"? | 2 |
| Q11 | Approve a canonical-address fix for suppression? | 3 |
| Q12 | Validate webhook URLs before delivery is built? | 3 |
| Q13 | Prove the CRLF-in-name case one way or the other | 3 |
| Q14 | Reject unknown parameters — it would have caught three findings | 3 |

\newpage

---

A combined Word version of all three parts is at
`docs/handoff-package/DrD-Lead-Engine-Student-Handoff.docx`. The Markdown files
are the source of truth; regenerate the .docx with pandoc if they change.
