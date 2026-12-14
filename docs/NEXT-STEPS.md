# Next steps

**As of 9 December 2026.** Read this before starting work. It says what is
built, what is decided, and what is left. Where it disagrees with an older
document, this one is newer.

---

## Where the build stands

The engine works and is deliberately disabled. It cannot send until a gate
passes, and that gate includes a clearance it cannot grant itself.

```
135  core          97  stress        30  end to end
 43  gmail         55  job runner    56  replies
 67  sequences     26  calendar      17  unsubscribe
 41  exposure      14  UI flow
```

All green on this commit.

What exists: consent records with five bases and their own expiry clocks,
an org-wide suppression list enforced by database triggers, a single send
gate with per-mailbox daily caps, sequences that stop on a reply, reply
classification, a durable job runner with leases and idempotency keys, and
a readiness gate that refuses to arm while any blocking check fails.

What does not exist: a Lead Finder, hosting, and any real contact.

---

## Decided: we do not buy lead data

This was researched properly in December. **LeadOcean, Explee, LeadRocks,
AroundDeal, Apollo and Lusha were all considered and all rejected.** Do not
revisit this without reading the reasoning first.

### The arithmetic

`server/sending/sending.js` pauses a mailbox at **4% bounce**, measured once 20
messages have gone out. Independent testing of bought B2B data:

| Finding | Source quality |
|---|---|
| Good exports bounce **22 to 28%** on first send | practitioner reports |
| One AppSumo database claims 98% accuracy, buyers measure **18 to 53%** | one reviewer |
| Apollo: **65% of its database** has unverified emails | third-party test |
| Vendor claims run **15 to 25 points above** independent measurement | benchmark study |

A purchased list at 22% bounce trips the pause threshold on the **21st
message**. The engine would disable the mailbox before the first sequence
finished. That is the system working correctly, not a bug to tune around.

### The legal problem, which is worse

`server/compliance/consent.js` defines five consent bases. **None of them is "we bought
this."** That absence is deliberate.

A bought row has an email, a name, a company and a title. It has no record
of who published the address or where, because the person never agreed to
hear from us. `server/data/importer.js` requires `consent_basis` on every row and
rejects anything else.

The only way bought data enters is if someone selects `implied_publication`
and types a `source_url` they never checked. That does not make the send
lawful. It manufactures documentary evidence against us, and under CASL the
burden of proof sits with the sender.

Every guide consulted agrees on the following, though none of it is legal
advice:

- A third party selling a list does not create implied consent
- "The vendor said they were opted in" is not a defence
- Scraped or pattern-guessed addresses do not qualify for the publication
  exception
- Penalties reach **$10M per violation** for a corporation

### Why the tools cannot fix this

None of these products records who published an address or where. That is
not an oversight in any of them. They are built for CAN-SPAM, where opt-out
is sufficient. This system is built for CASL, where it is not.

So comparing them is comparing things that all fail the same test. Picking
the best one does not help.

### Canada makes it worse again

- No single business registry: one federal system plus thirteen provincial
  and territorial ones
- Global databases treat Canada as overflow from US collection, with
  provincial gaps and missing Quebec French-language contacts
- Coverage drops hardest for small and mid-size organisations

Our buyers are small Canadian sports clubs and school athletics. That is the
thinnest cell in the entire matrix.

---

## Where leads come from instead

**The organisations publish this themselves, free, and that publication is
exactly what the consent model requires.**

| Source | What it gives |
|---|---|
| [Durham District School Board](https://www.ddsb.ca/contacts-directory/) | contacts directory including an athletic program director |
| [OFSAA](https://en.wikipedia.org/wiki/Ontario_Federation_of_School_Athletic_Associations) | the Ontario provincial body; its regional associations (SOSSA, SWOSSAA, TDCAA, TDSSAA, WOSSAA, YRAA) map every school athletics contact in the province |
| [BC School Sports](https://www.bcschoolsports.ca/contact/school-board-athletic-pe-district-contacts) | district athletic contacts with names, phones and emails, plus member-school lists naming athletic directors |
| [LIMSSA](https://lowerislandschoolsports.ca/middle-schools/limssa-2/) | athletic directors by school, Greater Victoria, Sooke, Saanich |

Each of these is published by the organisation, concerns the person's role,
and carries no statement refusing unsolicited messages. That is
`implied_publication`, with a real `source_url` the importer accepts.

The free source is not a compromise. It is the only one that produces
sendable contacts.

### What the Lead Finder should therefore do

Harvest these directories, not a database. For each contact it must capture:

1. `source_url`, the page where the address is actually published
2. `evidence_ref`, a screenshot or PDF of that page
3. `role_relevance`, why our message concerns this person's role
4. `anti_solicitation_checked`, confirmation the page carried no notice
   refusing unsolicited mail

Without all four, `server/compliance/consent.js` rejects the row. Build to that
interface and the rest of the system already works.

---

## The gates, and who owns each

`server/compliance/readiness.js` blocks arming until every one of these passes.

| Gate | State | Owner |
|---|---|---|
| `no_demo_data` | not started, 5 minutes | engineering |
| `has_real_contacts` | **blocked on the Lead Finder** | engineering |
| `consent_coverage` | blocked on the same | engineering |
| `sender_identification` | legal name and address set; **needs a contact email or phone** | Dr. D |
| `has_active_mailbox` | believed done, **never proven** | Dr. D |
| `sender_send_as` | **never proven** | Dr. D |
| `mailbox_timezone` | not started, minutes | engineering |
| `no_critical_alerts` | not started, minutes | engineering |
| `unsubscribe_url` | **nothing started, no owner** | unassigned |
| `email_authentication` | record pack written, 20 rows to enter | Dr. D |
| `clearance_recorded` | **blocked on counsel and the CPA** | Dr. D |

---

## Ordered next steps

### 1. Prove send-as, 10 minutes, Dr. D

Send one email from each brand alias to a mailbox you control. Check the
From: address on what arrives.

If an alias is not properly verified, **Gmail silently rewrites From: to the
primary address and reports success.** Every send would be recorded against
the wrong brand with no error anywhere. `verifiedSendAs()` in
`server/sending/transports/gmail.js` catches this once OAuth is connected, but the
test proves it today.

### 2. Close sender identification, 1 minute, Dr. D

Supply a contact email or a phone number. CASL requires whichever is given
to stay valid for 60 days after a message is sent.

```bash
curl -X PATCH "$BASE/v1/org" \
  -H "authorization: Bearer $DRD_TOKEN" -H "content-type: application/json" \
  -d '{"contact_email": "..."}'
```

### 3. Hosting, half a day, unassigned

This is the oldest unowned item. Every message the system would send carries
an unsubscribe link that currently points nowhere, which fails both the
one-click expectation and the requirement that opt-out be readily performed.

`fly.toml`, a `Dockerfile` and `deploy/` already exist in this repository.
Deploy, then set `DRD_PUBLIC_URL` to the https base that serves `/u/<token>`.

### 4. DNS, an afternoon, Dr. D

20 records across 4 domains. SPF, DKIM and DMARC per sending domain. See
`docs/GO-LIVE.md` step 2. Forwarding does not let one domain inherit
another's authentication.

### 5. Build the Lead Finder, the main engineering task

Per the brief, writing into `/v1/import` with the four provenance fields
above. Nothing it produces can bypass the consent gate, and it should not try.

### 6. Clearance, unknown duration, Dr. D

Counsel and the CPA both. The system refuses to arm without a recorded
clearance, and that record is an audit of a decision made outside the
software.

---

## The one thing that could stop all of it

**The brand names are not registered operating names of the corporation.**

Our understanding, which needs confirmation and is not legal advice, is that
Ontario's Business Names Act requires registration before a corporation
carries on business or identifies itself to the public under a name other
than its corporate name, and that unregistered use carries a penalty and
limits the corporation's access to the courts in connection with that
business.

The footer is the small part. The real question is whether **sending from a
brand domain, signed as the brand, is itself identifying to the public under
an unregistered name.** If it is, registration is a prerequisite to the
first send rather than a refinement of the footer.

Until that is answered:

- Set **no** per-brand identities. Every footer falls back to the corporate
  name, which is accurate.
- The mechanism is built and waiting. `PUT /v1/org/brands/<id>` takes one
  string per brand the day the answer arrives.

This is the only open question that could stop the project rather than shape
it. It is with counsel.

---

## Two notes for whoever works here next

**A failing test is never ignored.** On 9 December two reply tests were
failing on `main`. They were not anyone's recent change: an out-of-office
fixture hardcoded a date that had passed, so the system correctly refused to
schedule a follow-up into the past. Fixed by dating the fixture relative to
run time. If a test goes red, find out why before assuming it is noise.

**The core is frozen.** `server/compliance/consent.js`, `server/sending/sending.js` and the
suppression triggers in `server/data/db.js` are the parts that make this lawful to
run. Changing them is not a refactor. If something there seems to be in the
way, that is usually the point of it.
