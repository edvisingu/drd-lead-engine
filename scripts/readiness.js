#!/usr/bin/env node
/* Print the go-live readiness report for the database the app would use.
 *
 *   npm run readiness                       # server/drd.db, or DRD_DB_PATH
 *   DRD_DB_PATH=tmp/demo.db npm run readiness
 *
 * Read-only. On a database that does not exist yet, or one the app has never
 * started on, it says so and what to run, instead of reporting
 * {"error":"org_not_found"} (tester report BUG-03 / UX-02). It never creates
 * a database file or an organisation.
 */
"use strict";
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const dbFile = path.resolve(process.env.DRD_DB_PATH || path.join(ROOT, "server", "drd.db"));
const print = (o) => console.log(JSON.stringify(o, null, 2));

const NEXT = [
  "Try it with sample data: npm run demo (then: DRD_DB_PATH=tmp/demo.db npm run readiness)",
  "Or start the app once on this database: npm start. It creates an empty, disarmed organisation and nothing else.",
];

if (!fs.existsSync(dbFile)) {
  print({ ok: false, initialized: false, canArm: false, database: dbFile,
    message: "There is no database here yet, so there is nothing to check.", next: NEXT });
  process.exit(0);
}

const { DatabaseSync } = require("node:sqlite");
let org = null;
try {
  const probe = new DatabaseSync(dbFile, { readOnly: true });
  const hasTable = probe.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='organizations'").get();
  org = hasTable ? probe.prepare("SELECT id FROM organizations ORDER BY created_at LIMIT 1").get() : null;
  probe.close();
} catch (e) {
  print({ ok: false, initialized: false, canArm: false, database: dbFile,
    message: "The database could not be read: " + e.message });
  process.exit(1);
}
if (!org) {
  print({ ok: false, initialized: false, canArm: false, database: dbFile,
    message: "This database has no organisation yet: the app has not been started on it. " +
      "That is a fresh install, not a failure.", next: NEXT });
  process.exit(0);
}

const db = require(path.join(ROOT, "server", "data", "db.js")).open(dbFile);
require(path.join(ROOT, "server", "compliance", "readiness.js")).evaluate(db, org.id)
  .then((r) => print(Object.assign({ database: dbFile, org: org.id }, r)))
  .catch((e) => { console.error("Readiness could not be evaluated: " + e.message); process.exit(1); });
