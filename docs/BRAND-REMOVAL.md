# Removing a brand

**Task: remove Dr. D Learn and HireEd Nexus.**

These steps were run end to end on 14 December 2026 before being written
down. The full test suite passed afterwards and the UI was checked in a
browser. You are repeating a known-good change, not experimenting.

---

## What a brand is, in this codebase

Every brand lives in one place: the `brands` array in **`client/data.js`**. There is
no brands table in the database, no admin screen, and no migration. A brand is
a configuration object, so removing one is a text edit.

There are six today:

| id | Name | Role |
|---|---|---|
| `drdverse` | DRDverse | portfolio roll-up |
| `edvisingu` | EdVisingU | pipeline |
| `drdsports` | DRD Sports | pipeline |
| `crediversity` | CrediVersity | pipeline |
| **`hireed`** | **HireEd Nexus** | **pipeline — remove** |
| **`drdlearn`** | **Dr. D Learn** | **audience — remove** |

The two to remove are the **last two entries** in the array, and they are
next to each other. That is why this is a single cut.

---

## Step 1: open the file

Open `client/data.js` and find the line:

```js
const brands = [
```

Scroll down to the entry that begins:

```js
    {
      id: "hireed", name: "HireEd Nexus", domain: "hireednexus.com",
```

---

## Step 2: delete both entries

Delete everything from the `{` that opens the `hireed` entry, down to and
including the `},` that closes the `drdlearn` entry.

The last brand left in the array must be `crediversity`, and the line
immediately after its closing `},` must be `];`.

**Before:**

```js
    {
      id: "crediversity", name: "CrediVersity", ...
    },
    {
      id: "hireed", ...          <-- delete from here
    },
    {
      id: "drdlearn", ...
    },                           <-- to here, inclusive
  ];
```

**After:**

```js
    {
      id: "crediversity", name: "CrediVersity", ...
    },
  ];
```

A common mistake is leaving a stray comma or deleting the closing `];`. Both
break the file.

---

## Step 3: check you have not broken the syntax

```bash
node --check data.js
```

Silence means it is valid. Any output means you removed a bracket you
should not have. Undo and try again.

Then confirm the right four remain:

```bash
grep -oE 'id: "(drdverse|edvisingu|drdsports|crediversity|hireed|drdlearn)"' data.js
```

You should see exactly four lines, and neither `hireed` nor `drdlearn`.

---

## Step 4: rebuild and test

```bash
npm run build
npm run verify
```

Everything must still pass. **Be aware this proves less than it looks:**
no test covers the brand list, so the suite would pass even if you deleted
the wrong brand. Step 5 is the real check.

---

## Step 5: look at it

```bash
npm run demo
```

Open the address, sign in, and check the Overview. The "Across every brand"
table must list **four** brands and neither removed one. Open the brand
picker in the top left and confirm the same.

Done.

---

## What this does NOT do, and should not

**It does not touch the deployment domain.** `deploy/DEPLOY.md` hosts the app
at `leads.drdlearn.com`. That is a hosting address, not the brand entry, and
removing the brand leaves it working.

Worth raising with Dr. D rather than deciding yourself: if Dr. D Learn is
being retired as a brand, hosting the engine on its domain may no longer be
what is wanted. That is a judgement call, not a cleanup.

**It does not remove historical data.** If any contact, consent record,
campaign or send already references `brand_id = 'hireed'` or `'drdlearn'`,
those rows stay. That is correct: consent records are append-only by design
and deleting them would destroy the evidence the system exists to keep. A
removed brand simply stops appearing in the UI and stops being selectable
for new work.

To check whether any such rows exist before you start:

```bash
sqlite3 server/drd.db \
  "SELECT 'consents', COUNT(*) FROM consents WHERE brand_id IN ('hireed','drdlearn')
   UNION ALL
   SELECT 'sends', COUNT(*) FROM sends WHERE brand_id IN ('hireed','drdlearn');"
```

On a fresh demo database both are zero.

---

## Adding a brand later

The same file, in reverse. Copy an existing entry, change `id`, `name`,
`domain`, `role` and `fit`, and give it its own `profile` and `icps`. Keep
`drdverse` first: it is the roll-up and the UI expects the portfolio brand
at the top.
