# Work queue

**For the student picking this up. Updated 14 December 2026.**

This is a task list, in order, with how to check each one. It is not an
orientation document: `README.md` says what the system is, `docs/START-HERE.md`
is the primer, and `docs/NEXT-STEPS.md` says what is decided and why.

Work top to bottom. Each task says what done looks like.

**Every task here is also a GitHub issue (#9 to #13).** Pick one up by
assigning yourself, and close it with the pull request that fixes it, the way
#4 to #8 were done. The issue is the short version; this page has the
context.

---

## Before you start

Read three things, in this order. Twenty minutes total.

1. **`docs/NEXT-STEPS.md`** — what is decided. Most importantly: we do not buy
   lead data, and the reasoning is written out so nobody has to rediscover it.
2. **`README.md` → The three invariants** — the rules that make this lawful to
   run.
3. **`docs/STRESS-TEST-2026-12-14.md`** — the open bug you are about to fix.

Then get it running:

```bash
DRD_ADMIN_PASSWORD=pickanything npm run demo
```

The password is regenerated every run unless you set it, which is why people
keep failing to log in. Set it and stop thinking about it.

---

## Task 1 — Remove two brands ([#9](https://github.com/edvisingu/drd-lead-engine/issues/9))

**Why:** Dr. D Learn and HireEd Nexus are being retired. They still appear in
the UI.

**How:** `docs/BRAND-REMOVAL.md`, start to finish. The steps were run before
being written, so you are repeating a known-good change.

**Done when:** `npm run verify` passes, `npm run demo` shows four brands on the
Overview, and the brand picker shows four.

**Time:** 20 minutes. Start here because it is small and it teaches you the
layout.

---

## Task 2 — Fix the suppression bypass ([#10](https://github.com/edvisingu/drd-lead-engine/issues/10))

**This is the most important task in this file.** Do not skip it to do
something more interesting.

**Why:** someone who unsubscribes can be re-imported and mailed. Reproduced
end to end on 14 December:

```
suppressed: target@example.invalid

ACCEPTED -> target+news@example.invalid       same inbox on Gmail
ACCEPTED -> t.a.r.g.e.t@example.invalid       same inbox on gmail.com
ACCEPTED -> someone@mail.banned.invalid       subdomain of a banned domain
```

All three then pass the send gate. Honouring an unsubscribe is the single
obligation CASL is least forgiving about, and this system's whole claim is
that it honours them across every brand at once.

**Where:** two queries, both exact-match.

- `server/compliance/consent.js:159`
- `server/data/importer.js:193`

`server/compliance/consent.js` also compares with `=` and never lowercases, so uppercase
bypasses there even though the importer catches it.

**Both files are frozen.** Do not change them on your own. Write the fix, open
a pull request, and get it reviewed. The freeze exists because these are the
files that make sending lawful.

**One question you cannot answer alone:** should dot-stripping apply to every
domain, or only to Gmail and Workspace? `first.last@company.com` and
`firstlast@company.com` are usually **different people** outside Gmail.
Stripping dots everywhere would suppress the wrong person. Ask before you
decide, and put the answer in a comment next to the code.

**Done when:** the three variants above are rejected, the probe in the stress
test re-runs clean, and `npm run verify` still passes.

---

## Task 3 — Make the brand list testable ([#11](https://github.com/edvisingu/drd-lead-engine/issues/11))

**Why:** you can delete a third of the brands and all 700+ checks stay green.
I proved this in Task 1's dry run. CI would not have caught a wrong deletion.

**How:** one test asserting the expected brand ids and the count.

**Done when:** deleting a brand fails the suite.

**Time:** 30 minutes. Do it right after Task 1, while the brand list is fresh.

---

## Task 4 — Get it on a real URL ([#12](https://github.com/edvisingu/drd-lead-engine/issues/12))

**Why:** every message the system would send carries an unsubscribe link that
currently points nowhere. This is the oldest item with no owner.

**How:** there is a one-command installer you have probably not seen.

```bash
git clone -b main https://github.com/edvisingu/drd-lead-engine.git /tmp/drd \
  && sudo bash /tmp/drd/deploy/install.sh
```

It installs the app and service, installs `cloudflared`, walks through
Cloudflare authorisation, creates the tunnel and DNS route, starts everything
and prints the URL and password.

`deploy/DEPLOY.md` used to clone `-b student-build/phase1-safe-parallel`.
That branch is merged; the command now clones `main` (fixed in `e8c5782`,
and `deploy/RENDER.md` and `docs/TESTER-GUIDE.md` followed).

**Where to run it:** Cloudflare Tunnel on a machine that stays on is free and
needs no public IP or open ports. Do **not** use Render or Railway free tiers:
they sleep, and the job runner has to keep polling.

**Done when:** the app answers on `https://...`, you can sign in, and
`DRD_PUBLIC_URL` is set so `/u/<token>` resolves.

---

## Task 5 — Build the Lead Finder ([#13](https://github.com/edvisingu/drd-lead-engine/issues/13))

The main engineering task, and the reason there are no contacts.

**Read first:** `docs/NEXT-STEPS.md` → "Where leads come from instead". The
sources are public directories published by school boards and provincial
athletics federations, not a purchased database. That decision is made.

**The interface it has to meet.** For every contact, capture:

1. `source_url` — the page where the address is actually published
2. `evidence_ref` — a screenshot or PDF of that page
3. `role_relevance` — why our message concerns this person's role
4. `anti_solicitation_checked` — the page carried no notice refusing
   unsolicited mail

Without all four, `server/compliance/consent.js` rejects the row. **Build to that
interface. Do not try to route around it.** If it seems to be in the way, that
is the point of it.

---

## Not your tasks, but you will be blocked by them

These belong to Dr. D. Ask, do not work around.

| Blocked | What is needed |
|---|---|
| `sender_identification` | a contact email or phone for the CASL footer |
| `has_active_mailbox`, `sender_send_as` | Gmail OAuth, then four test emails, one per brand alias |
| `email_authentication` | 20 DNS records across 4 domains |
| `clearance_recorded` | counsel and the CPA |
| **Everything, potentially** | the brand names are not registered operating names of the corporation; whether that blocks the first send is with counsel |

---

## Three things not to do

**Do not buy lead data.** LeadOcean, Explee, LeadRocks, AroundDeal, Apollo and
Lusha were all researched and all rejected. Bought data bounces 22 to 28% on
first send and the mailbox pauses at 4%, so the engine would disable itself on
the 21st message. More importantly none of them records who published an
address or where, so no row from them can carry a consent basis. The full
reasoning is in `docs/NEXT-STEPS.md`.

**Do not change the frozen files on your own.** `server/compliance/consent.js`,
`server/sending/sending.js`, and the suppression triggers in `server/data/db.js`. Task 2
touches two of them, which is exactly why it goes through review.

**Do not arm sending.** Not even to see what happens. The gate refuses while
any blocking check fails, and that is the feature.

---

## A note on red tests

If a test goes red, find out why before assuming it is noise.

On 9 December two reply tests were failing and it looked like someone's recent
change. It was not. An out-of-office fixture hardcoded a date, that date
passed, and the system correctly refused to schedule a follow-up into the past.
The fix was to date the fixture relative to the run.

Nobody had broken anything. But for eight days the suite was red, and a red
suite that everyone has learned to ignore is worse than no suite.
