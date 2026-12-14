# Stress test, 14 December 2026

Everything below was reproduced on this commit. Where a finding contradicts
an earlier audit, the probe that produced it is included so you can re-run it
rather than take my word.

**Headline: the suppression list can be walked around, and it is reachable
through the normal CSV import.** Everything else here is smaller.

---

## 1. HIGH — a person who unsubscribes can be re-imported and mailed

> **Fixed** by issue #10: `server/compliance/suppression.js` matches on a canonical form
> (case, `+tags`, dots on every domain, subdomains) in every suppression check.
> The probe below is now `npm run test:suppression`.

`docs/AUDIT-security-and-abuse.md` raised this. It is **not fixed**, and one
detail in that audit is wrong.

### Reproduced through the real import path

Suppress `target@example.invalid` (Address, Global) and `banned.invalid`
(Domain, Global), then import a CSV:

```
accepted: 3  rejected: 3

ACCEPTED -> target+news@example.invalid          <- same inbox on Gmail/Workspace
ACCEPTED -> t.a.r.g.e.t@example.invalid          <- same inbox on gmail.com
ACCEPTED -> someone@mail.banned.invalid          <- subdomain of a banned domain

rejected: target@example.invalid     (suppressed)
rejected: someone@banned.invalid     (suppressed)
```

Those three then pass the send gate. Calling `consent.eligibility()` on them
directly returns `eligible: true`, `origin = import`, so the demo guard does
not apply. **Once armed with a real list, those addresses get mail.**

### Why

Two queries, both exact-match, neither canonicalising the local part.

`server/compliance/consent.js:159`
```sql
WHERE s.value = ct.email OR (s.type = 'Domain' AND ct.email LIKE '%@' || s.value)
```

`server/data/importer.js:193` uses the same shape. `'%@' || s.value` anchors the
domain rule to the character immediately after `@`, so it cannot descend into
subdomains. Nothing strips `+tags` or dots.

### One correction to the earlier audit

That audit lists **uppercase** as rejected. At the import layer it is, because
`importer.js:156` lowercases first. At the consent layer it is **not**:

```
uppercase | TARGET@example.invalid | *** WOULD RECEIVE MAIL ***
```

`consent.js` compares with `=` and never lowers, so a contact that reaches the
database by any route other than the CSV importer, such as a future Lead
Finder writing rows directly, carries the hole with it. The Domain rule is
accidentally safe here only because SQLite's `LIKE` is case-insensitive for
ASCII, which is a coincidence rather than a decision.

### Why this one matters more than its severity label

Honouring an unsubscribe is the single obligation CASL is least forgiving
about, and this system's whole claim is that it honours them across every
brand at once. A person who opts out, and whose address is later collected
again with a plus tag, gets mail. That is the exact failure the product
exists to prevent.

### Not fixed here

The consent and suppression modules are frozen. This needs a canonicalisation
function applied at write time and at read time, plus a decision about whether
dot-stripping should apply to every domain or only to Gmail, which is a policy
question rather than a coding one. It belongs to whoever owns the freeze.

---

## 2. MEDIUM — nothing tests the brand list

Deleting two of the six brands and running the full suite:

```
167 / 97 / 64 e2e / 43 / 61 / 111 / 96 / 38 / 22 / 85 / 46  — all pass
```

Over 700 checks, and not one noticed that a third of the brands had gone. You
could delete the wrong brand, or all of them, and CI would stay green.

Cheap to fix: one test asserting the expected brand ids and count.

---

## 3. LOW — restore is documented but not scripted or practised

My first pass claimed restore did not exist. That was wrong: my search missed
`deploy/`. `deploy/DEPLOY.md` documents a full procedure, and `npm run backup`
is better than I expected, using `VACUUM INTO` for a consistent snapshot while
the server runs, verifying `PRAGMA integrity_check`, comparing row counts for
contacts, consents, suppressions and sends, writing mode 600, and pruning to
`DRD_BACKUP_KEEP`.

What is actually missing is smaller: restore is a hand-run procedure with no
`npm run restore` beside the backup command, and per the 5 December brief it
has **never been practised**. A backup nobody has restored is a backup nobody
knows works. Practising it once on a copy would close this.

---

## 4. LOW — the MX check masks suppression bugs in testing

While probing, every `.invalid` address was rejected as
`domain_cannot_receive_mail` before the suppression check ran. That is correct
behaviour, but it means a test suite written against `.invalid` domains can
never exercise the suppression path at all. Use `skipMx: true` when testing
suppression, as the probe above does.

---

## Missing features, as distinct from bugs

| Gap | Note |
|---|---|
| **Lead Finder** | the main build task; nothing finds contacts today |
| **Hosting** | still unassigned; the unsubscribe link points nowhere without it |
| **Address canonicalisation** | finding 1; no such function exists |
| **Practised restore** | finding 3; the procedure exists, nobody has run it |
| **Brand-list test** | finding 2 |

Three of those five are already on the list in `docs/NEXT-STEPS.md`. The two
new ones are canonicalisation and the brand test.

---

## How to re-run the probes

Both scripts are short enough to retype. The suppression probe:

1. open a fresh database, insert an org and an import
2. insert two suppressions, one Address and one Domain, both scope Global
3. insert contacts for each variant with `origin = 'import'` and an express
   consent row
4. call `consent.eligibility(db, contactId, Date.now(), null)` on each

The import probe is the same setup, then `importer.importCsv(db, orgId, csv,
{ actor: "probe", skipMx: true })` with the variants as CSV rows.

Both take about twenty lines and no network.
