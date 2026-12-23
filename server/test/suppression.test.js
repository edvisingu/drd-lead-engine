#!/usr/bin/env node
/* Suppression cannot be walked around (issue #10).
 *
 *   node server/test/suppression.test.js
 *
 * The stress test of 14 Dec 2026 (docs/STRESS-TEST-2026-12-14.md, finding 1)
 * suppressed target@example.invalid and banned.invalid, then re-imported the
 * same person as target+news@, t.a.r.g.e.t@ and TARGET@, and someone at
 * mail.banned.invalid. All of them were accepted and passed the send gate.
 * This re-runs that probe, both ways it was run: through the CSV importer and
 * straight at consent.eligibility() with rows written directly, the way a
 * future Lead Finder might write them.
 *
 * skipMx is on throughout: .invalid domains have no MX record, and the MX
 * check would reject them before suppression is ever reached (finding 4).
 */
"use strict";
require("./support/clean-env.js"); // QA-17: no real credentials or auth settings from the shell
const fs = require("fs"), os = require("os"), path = require("path");
const { open, id } = require("../data/db.js");
const consent = require("../compliance/consent.js");
const importer = require("../data/importer.js");
const S = require("../compliance/suppression.js");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "drd-sup-"));
const db = open(path.join(dir, "s.db"));
const now = Date.now();
db.prepare("INSERT INTO organizations (id,name,plan,credits_included,credits_used,autopilot,created_at) VALUES ('org_a','A','Growth',5000,0,1,?)").run(now);
db.prepare("INSERT INTO organizations (id,name,plan,credits_included,credits_used,autopilot,created_at) VALUES ('org_b','B','Growth',5000,0,1,?)").run(now);
const sup = (org, type, value) =>
  db.prepare("INSERT INTO suppressions (id,org_id,type,value,reason,scope,created_at) VALUES (?,?,?,?,'probe','Global',?)")
    .run(id("sup"), org, type, value, now);
sup("org_a", "Person", "target@example.invalid");
sup("org_a", "Domain", "banned.invalid");
sup("org_a", "Person", "Jane.Doe+old@GoogleMail.com");

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log("  PASS " + name); }
  else { fail++; console.log("  FAIL " + name + (detail ? " -- " + detail : "")); }
};

console.log("\n1. canonical form");
ok("case, +tag and dots fold together", S.canonicalEmail(" T.a.r.g.e.t+News@Example.INVALID ") === "target@example.invalid");
ok("googlemail is gmail", S.canonicalEmail("a.b@googlemail.com") === "ab@gmail.com");
ok("a local part that is only a tag keeps its text", S.canonicalEmail("+x@d.invalid") === "+x@d.invalid");
ok("domain rule covers a subdomain", S.rowCovers({ type: "Domain", value: "banned.invalid" }, "a@mail.banned.invalid"));
ok("domain rule does not cover a lookalike", !S.rowCovers({ type: "Domain", value: "banned.invalid" }, "a@notbanned.invalid"));
ok("a stored leading @ on a domain still matches", S.rowCovers({ type: "Domain", value: "@Banned.invalid" }, "a@banned.invalid"));

// Each variant must be refused. The control rows must still be allowed: a
// fix that suppressed everyone would also pass the variants.
const blocked = [
  ["exact", "target@example.invalid"],
  ["plus tag", "target+news@example.invalid"],
  ["dots", "t.a.r.g.e.t@example.invalid"],
  ["uppercase", "TARGET@example.invalid"],
  ["all at once", "T.Arget+x@EXAMPLE.invalid"],
  ["banned domain", "someone@banned.invalid"],
  ["subdomain of banned domain", "someone@mail.banned.invalid"],
  ["deep subdomain, uppercase", "x@A.B.BANNED.INVALID"],
  ["gmail alias of a googlemail suppression", "janedoe@gmail.com"],
];
const allowed = [
  ["different person, same domain", "other@example.invalid"],
  ["lookalike domain", "someone@notbanned.invalid"],
  ["parent of a suppressed address's domain", "target@invalid"], // eligibility only: not valid CSV syntax
];

console.log("\n2. consent.eligibility on rows written directly (no importer)");
const co = id("co");
db.prepare("INSERT INTO companies (id,name,domain,origin) VALUES (?,?,?,'import')").run(co, "C", "example.invalid");
function contact(email) {
  const ct = id("ct");
  db.prepare("INSERT INTO contacts (id,company_id,name,email,origin) VALUES (?,?,?,?,'import')").run(ct, co, "P", email);
  db.prepare("INSERT INTO consents (id,contact_id,org_id,brand_id,basis,source_url,evidence_ref,role_relevance,anti_solicitation_checked,captured_at,captured_by,expires_at,created_at) VALUES (?,?,'org_a',NULL,'express','https://synthetic.example/form','e.png','asked',1,?,'probe',NULL,?)")
    .run(id("cs"), ct, now - 1000, now);
  return ct;
}
for (const [name, email] of blocked) {
  const e = consent.eligibility(db, contact(email), now, null);
  ok("refused: " + name + " (" + email + ")", !e.eligible && e.reason === "suppressed", JSON.stringify(e));
}
for (const [name, email] of allowed) {
  const e = consent.eligibility(db, contact(email), now, null);
  ok("still eligible: " + name + " (" + email + ")", e.eligible, JSON.stringify(e));
}

console.log("\n3. the CSV import, the path the stress test reproduced it on");
(async () => {
  const cols = "email,name,company,consent_basis,consent_captured_at,consent_source,consent_evidence,role_relevance,anti_solicitation_checked";
  const day = new Date(now - 86400000).toISOString().slice(0, 10);
  const row = (email) => [email, "P", "C", "implied_publication", day, "https://synthetic.example/staff", "e.png", "asked", "yes"].join(",");
  // One file per address: several variants are the same address once
  // lowercased, and the importer would reject the repeats as duplicates.
  const importOne = async (email) => {
    const r = await importer.importCsv(db, "org_a", cols + "\n" + row(email), { actor: "probe", skipMx: true, skipVerify: true });
    return !r.ok ? "error: " + (r.message || r.error) : r.rejected ? r.rejectedRows[0].reason + " " + (r.rejectedRows[0].detail || "") : "accepted";
  };
  // These addresses are already in the database from part 2. They must still
  // be refused for suppression, not attached to the existing contact.
  for (const [name, email] of blocked) {
    const got = await importOne(email);
    ok("import rejects: " + name, got.startsWith("suppressed"), got);
  }
  for (const [name, email] of allowed.filter((a) => a[1].includes("."))) {
    const got = await importOne(email);
    ok("import accepts: " + name, got === "accepted", got);
  }

  console.log("\n4. scope");
  ok("the importer checks its own organisation's list", !S.find(db, "target@example.invalid", "org_b"));
  ok("consent.eligibility still checks every list, as before", !!S.find(db, "target@example.invalid", null));

  // Roadmap item 22: `npm run seed` runs with DRD_DEMO=1 already set, so the
  // env guard never stopped it wiping a real database's suppression list.
  console.log("\n5. seed refuses a database with real data");
  const { seed } = require("../data/seed.js");
  const count = (file, t) => { const d = open(file); const n = d.prepare("SELECT COUNT(*) n FROM " + t).get().n; d.close(); return n; };
  const realFile = path.join(dir, "s.db");
  const supBefore = db.prepare("SELECT COUNT(*) n FROM suppressions").get().n;
  let realErr = null;
  try { seed(realFile, { force: true, apiToken: "drd_live_seedprobe" }); } catch (e) { realErr = e; }
  ok("seed refuses this database (real contacts and suppressions), even with force", !!realErr && /refus/i.test(realErr.message), realErr && realErr.message);
  ok("and the suppression list is untouched", db.prepare("SELECT COUNT(*) n FROM suppressions").get().n === supBefore && supBefore > 0);

  const freshFile = path.join(dir, "fresh.db");
  open(freshFile).close();
  let freshErr = null;
  try { seed(freshFile, { force: true, apiToken: "drd_live_seedprobe" }); } catch (e) { freshErr = e; }
  ok("seed fills an empty database", !freshErr && count(freshFile, "companies") > 0, freshErr && freshErr.message);
  let againErr = null;
  try { seed(freshFile, { force: true, apiToken: "drd_live_seedprobe" }); } catch (e) { againErr = e; }
  ok("and re-seeds a demo database", !againErr, againErr && againErr.message);

  // One real contact turns a demo database into a real one.
  const mixed = open(freshFile);
  mixed.prepare("INSERT INTO companies (id,name,domain,origin) VALUES ('co_real','Real Co','real.invalid','import')").run();
  mixed.prepare("INSERT INTO contacts (id,company_id,name,email,origin) VALUES ('ct_real','co_real','Real Person','p@real.invalid','import')").run();
  const supMixed = mixed.prepare("SELECT COUNT(*) n FROM suppressions").get().n;
  mixed.close();
  let mixedErr = null;
  try { seed(freshFile, { force: true, apiToken: "drd_live_seedprobe" }); } catch (e) { mixedErr = e; }
  ok("seed refuses a demo database once a real contact is added", !!mixedErr, "it seeded");
  const realLeft = (() => { const d = open(freshFile); const n = d.prepare("SELECT COUNT(*) n FROM contacts WHERE id='ct_real'").get().n; d.close(); return n; })();
  ok("and nothing was wiped", realLeft === 1 && count(freshFile, "suppressions") === supMixed);

  // Review of a980daf: a demo database whose suppression list holds a real
  // address (someone tried the app on the demo DB and an outsider
  // unsubscribed) is still "demo" by the contacts test, and re-seeding wiped
  // that unsubscribe. Only suppressions the seed itself creates may go.
  const supFile = path.join(dir, "demo-with-real-sup.db");
  open(supFile).close();
  let s1 = null;
  try { seed(supFile, { force: true, apiToken: "drd_live_seedprobe" }); } catch (e) { s1 = e; }
  ok("a fresh demo database for the suppression probe", !s1, s1 && s1.message);
  const sdb = open(supFile);
  const demoOrg = sdb.prepare("SELECT id FROM organizations LIMIT 1").get().id;
  sdb.prepare("INSERT INTO suppressions (id,org_id,type,value,reason,scope,created_at) VALUES ('sup_outsider',?,'Person','outsider@real.invalid','Unsubscribed','Global',?)").run(demoOrg, Date.now());
  sdb.close();
  let s2 = null;
  try { seed(supFile, { force: true, apiToken: "drd_live_seedprobe" }); } catch (e) { s2 = e; }
  ok("seed refuses a demo database holding a suppression it did not create", !!s2 && /refus/i.test(s2.message), s2 ? s2.message : "it seeded");
  const outsiderLeft = (() => { const d = open(supFile); const n = d.prepare("SELECT COUNT(*) n FROM suppressions WHERE value='outsider@real.invalid'").get().n; d.close(); return n; })();
  ok("and that unsubscribe is still there", outsiderLeft === 1);

  console.log("\n" + pass + " passed, " + fail + " failed");
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
  process.exitCode = fail ? 1 : 0;
})();
