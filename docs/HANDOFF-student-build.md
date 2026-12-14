# Handoff: finish, then generalise, the Lead Engineering System

**Project:** Dr. D Lead Engineering System
**Date:** November 2026
**Priority:** P1 for Phase 1, P2 for Phases 2 and 3
**Owner:** student build (volunteer mentorship / learning placement)

> **Status note, 20 November 2026 (added by the student build; the brief
> below is left as written).**
> - The suite is now **14 suites and 930 checks**, not 11 and 548.
> - Frozen files were changed in a few places, each approved in the session
>   that made it:
>   - `sending.js` and `readiness.js` (commits `71a1360` and `10a4272`);
>   - `db.js` and `sending.js` for the duplicate-send index and lock wait
>     (`7054c6c`).
> - Those need Andre's review.
> - `consent.js` is unchanged.
> - What changed and why: `docs/STUDENT-BUILD-REPORT.md` and
>   `docs/PILOT-READINESS-AUDIT.md`.
> - Sending is still **not activated**.
**Outcome:** when this is done, the system runs a real campaign for Dr. D's own
brands, and any other student can point it at their own brand and mission
without touching code.

**Framing:** this is a volunteer mentorship and learning placement. Nothing in
this document is a deliverable owed under a commercial arrangement.

---

## Read this first

The system is **built, tested and deliberately disabled.** 548 automated
checks across eleven suites pass. It cannot send: sending is gated behind a
switch that refuses to arm until a set of checks pass.

Three things follow from that, and getting them wrong is the main risk in this
placement:

1. **"Finish it" does not mean "write more features."** The code for Dr. D's
   brands is complete. What is unfinished is operational: a mailbox, DNS, a
   real list, and a legal review. Phase 1 is mostly running the thing and
   fixing what breaks, not building.
2. **Some code is frozen.** See the next section. It is frozen for a reason
   that was measured, not assumed.
3. **Whitelabel does not transfer compliance.** If another student points this
   at their own brand, the legal obligations are theirs, not inherited. Phase 2
   has to make that structurally obvious, not just mention it.

---

## The frozen core

**Do not change the behaviour of these files.** You may read them, call them,
and add tests to them. You may not alter what they decide.

```
server/compliance/consent.js       who may be emailed, and on what evidence
server/sending/sending.js       the single gate: caps, rates, footer, unsubscribe
server/compliance/readiness.js     the go-live checks and the arming switch
server/data/db.js            the schema, the migrations, the suppression triggers
```

### Why, with evidence

Before this handoff was written, four deliberate bugs were introduced into
that core, one at a time, to find out whether the test suite would notice.
Each was reverted afterwards.

| Mutation | Result |
|---|---|
| Removed the guard that stops generated sample contacts being emailed | caught, 4 failures |
| Removed the requirement for a consent record | caught, suite aborts |
| Let arming skip the readiness gate | caught, 3 failures |
| Changed suppression from org-wide to brand-scoped | **not caught: 93 passed, 0 failed** |

The fourth one mattered most. Org-wide suppression is what stops a person who
unsubscribes from one brand being emailed by another. It was unprotected: the
`scope` column existed but the eligibility query never read it, so the
behaviour was right by accident.

That is now enforced by a database trigger, and four tests lock it. But the
lesson stands, and it is the reason for the freeze: **this core can be broken
in ways that look like tidying up.** Making a decorative column meaningful is
exactly the kind of sensible-looking change that would have done it.

### If you think the core needs to change

Say so, with the case, and wait. Do not change it and see if tests pass. The
one mutation that mattered passed every test.

### The one boundary that is not negotiable

Nothing you build may cause a message to be sent that the current system would
have refused. If a change makes sending easier, more automatic, or less
gated, it is wrong even if every test passes.

---

## Phase 1: Dr. D's brands, running for real (P1)

The point of Phase 1 is a campaign that actually goes out, to roughly 30
people, and produces replies. Everything in Phase 2 is guesswork until that
has happened once.

Most of this is not code. Expect to be blocked, and expect the blockers to be
other people.

### Tasks

1. **Stand up the environment locally.** Node 22.5+, no install step.
   `npm start`, then `npm run verify`. All eleven suites must pass on your
   machine before you change anything. If one fails, that is the first bug.
2. **Walk the operator path yourself** on an empty database: Go live screen,
   import the template, watch the gate refuse to arm, read every remedy. You
   need to understand what the gate is protecting before you touch anything
   near it.
3. **Support the real setup** as Andre works through it: the Workspace
   mailbox, SPF, DKIM, DMARC, OAuth credentials. Steps are in
   `docs/CAMPAIGN-SETUP.md`. Your job is to make the readiness gate go green
   and to diagnose it when it does not.
4. **Import the real list** when it arrives, and work the rejection report
   until zero rows are rejected. Every rejection names a line number and a
   reason.
5. **Run the first campaign in draft mode.** Messages land in Gmail as drafts.
   Read all of them before any are sent. Expect to find copy problems that no
   test can catch.
6. **Watch what breaks.** Reply ingestion, the job runner, the skip report.
   Log what you see, fix what is clearly broken, escalate what is a decision.

### Definition of done for Phase 1

- The readiness gate shows green against a real domain
- A real list imports with zero rejections
- At least one sequence has run, with drafts produced
- Replies have been ingested and classified
- A written note of everything that broke and what you did about it

---

## Phase 2: whitelabel (P2)

**Do not start this until Phase 1 has produced real replies.** Building a
generic version of a system that has never run once is how you generalise the
wrong things.

### The map

Brand identity is already concentrated, which is why this is a config
extraction rather than a rewrite. Measured counts of brand-specific
references in production code:

| File | References | What they are |
|---|---|---|
| `client/data.js` | 24 | the brands array, plus the sample-data vocabulary |
| `client/workspace.js` | 8 | seeded campaigns and conversations |
| `server/data/seed.js` | 4 | the demo organisation |
| `client/styles.css` | 2 | brand colour and font |
| `client/app.js`, `client/engine.js`, `client/index.html`, `server/api/server.js`, `server/sending/calendar.js` | 1 each | product name, a default timezone, a default |

Everything else is already generic.

### Tasks

1. **Create `tenant.json`** holding: organisation legal name, mailing address,
   contact details, product name, theme tokens (colour, font), timezone, and
   the brands array with their ICPs.
2. **Write one loader** that both the browser client and the server read, so
   there is one source of truth and they cannot drift. `server/data/shared.js`
   already does this for the engine; follow that pattern rather than inventing
   a second one.
3. **Migrate the existing five brands into it**, unchanged. The test for
   success is that all eleven suites still pass and the app looks identical.
   If anything looks different, you have changed behaviour, not extracted
   config.
4. **Make the theme read from config.** The CSS already uses custom
   properties, so this is mostly moving values, not restyling.
5. **Neutralise the sample-data vocabulary.** The generated demo graph is
   education and sports flavoured. A student in a different sector needs a
   demo that is not about soccer clubs.
6. **Build a first-run flow**: enter organisation, brand, mission, ICP, and
   get a working instance. This is the actual product of Phase 2.

### What Phase 2 must NOT do

- **It must not imply that compliance transfers.** Each tenant needs their own
  consent evidence, their own sender identification, and their own legal
  review. The readiness gate already enforces per-organisation identification
  and a per-organisation clearance record. Keep it that way, and make the
  first-run flow say plainly that the legal work is theirs.
- **It must not make the demo data sendable.** The `origin` field and the
  guard that refuses `demo` rows stay exactly as they are. A whitelabel system
  that ships with a seeded list is a system that will email fictional people
  on someone's real domain.
- **It must not add a hosted multi-tenant mode** without a separate
  conversation. One tenant per deployment is a deliberate choice, and shared
  hosting of other people's contact data is a different legal and security
  problem entirely.

---

## Phase 3: optimisation (P2)

Only after Phase 2. Ordered by value, highest first.

1. **A durable job-runner dashboard.** The queue has stats but no view.
   Stalled and overdue counts are already computed and currently invisible.
2. **Sequence step types.** A `manual` or `call` step plus a task list turns
   the campaign engine into a cadence engine. The competitive research found
   that the major tools execute LinkedIn steps as manual reminders with no API
   integration, so this is feature parity for one column and one list view.
3. **Scoring v2.** Split fit from intent from reachability, keep a rationale
   string, and calibrate against outcomes from the campaign tables that
   already exist. Today's six-factor model is declarative.
4. **Per-account research memory.** Deep research starts fresh every run.
   Persisting conclusions per account is the clearest gap against the better
   tools in the category.
5. **Front-end build step.** Only if measured. The client is deliberately
   dependency-free and loads fast; adding a bundler to a working vanilla app
   needs a reason beyond preference.

Do not start with number 5.

---

## Standards

- Run `npm run verify` before every commit. Eleven suites, 548 checks.
- Any new behaviour needs a test that fails without it. The mutation table
  above is why.
- Commit messages explain **why**, not what. The diff shows what.
- Never commit a credential, a database file, or a real contact list. The
  `.gitignore` covers the known cases; do not add exceptions.
- Credentials are named, never pasted: the mailbox config stores the *name* of
  an environment variable, not its value.

---

## Escalation

If blocked, message Andre with the phase and task number.

Escalate rather than decide, every time, on:

- Anything that touches the four frozen files
- Anything that would make sending more automatic or less gated
- Any question about whether a given contact may lawfully be emailed
- Any suggestion to use a list, tool or service to find addresses faster

---

**Status: NOT ACTIVATED. Clearance required from external legal counsel and the
CPA before anything sends.** Building and preparing is fine. Activating is
gated, and that gate is not yours or mine to open.
