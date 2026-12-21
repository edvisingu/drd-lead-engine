#!/usr/bin/env node
/* Operational tooling: backups.
 *
 *   node server/test/ops.test.js
 *
 * A backup that has never been restored is a hope, not a backup. These checks
 * take a snapshot of a live database, verify it independently, and prove that
 * pruning and verification refuse what they should.
 */
"use strict";
const { finish } = require("./support/exit.js");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { open, id } = require("../data/db.js");
const backup = require("../data/backup.js");

let pass = 0, fail = 0;
const failures = [];
const ok = (n, c, d) => { if (c) { pass++; console.log("  \x1b[32mPASS\x1b[0m " + n); }
  else { fail++; failures.push(n); console.log("  \x1b[31mFAIL\x1b[0m " + n + (d ? " — " + d : "")); } };
const section = (t) => console.log("\n\x1b[1m" + t + "\x1b[0m");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "drd-ops-"));
const dbFile = path.join(dir, "live.db");
const outDir = path.join(dir, "backups");
const db = open(dbFile);
db.prepare("INSERT INTO organizations (id,name,plan,credits_included,credits_used,autopilot,created_at) VALUES ('org_root','T','Growth',0,0,0,?)").run(Date.now());
db.prepare("INSERT INTO companies (id,name,domain,origin) VALUES ('co','C','c.example','import')").run();
for (let i = 0; i < 5; i++) {
  db.prepare("INSERT INTO contacts (id,company_id,name,email,origin) VALUES (?,?,?,?,'import')").run(id("ct"), "co", "N" + i, "n" + i + "@c.example");
}
db.prepare("INSERT INTO suppressions (id,org_id,type,value,reason,scope,created_at) VALUES (?,?,'Person','gone@c.example','Unsubscribed','Global',?)")
  .run(id("sup"), "org_root", Date.now());

section("A snapshot of a live database is complete and verified");
{
  // The server's connection stays open: VACUUM INTO is an online, consistent copy.
  const r = backup.run({ dbFile, outDir, now: new Date("2026-11-20T10:00:00Z") });
  ok("the backup reports success", r.ok === true, JSON.stringify(r));
  ok("the file exists", r.file && fs.existsSync(r.file), r.file);
  ok("it passes SQLite's integrity check", r.integrity === "ok", r.integrity);
  ok("row counts match the source", r.counts && r.counts.contacts === 5 && r.counts.suppressions === 1, JSON.stringify(r.counts));
  const mode = fs.statSync(r.file).mode & 0o777;
  ok("it is readable by its owner only (it holds personal data)", process.platform === "win32" || mode === 0o600, mode.toString(8));
  const v = backup.verify(r.file);
  ok("an existing backup can be verified before a restore", v.ok === true && v.counts.contacts === 5, JSON.stringify(v));
  const copy = open(r.file);
  ok("the copy opens as a normal database", copy.prepare("SELECT COUNT(*) n FROM contacts").get().n === 5);
  copy.close();
}

section("Verification refuses what is not a good backup");
{
  const junk = path.join(dir, "junk.db");
  fs.writeFileSync(junk, "this is not a database");
  const v = backup.verify(junk);
  ok("a corrupt file is refused", v.ok === false, JSON.stringify(v));
  const missing = backup.verify(path.join(dir, "nope.db"));
  ok("a missing file is refused", missing.ok === false, JSON.stringify(missing));
}

section("Old backups are pruned, newest kept");
{
  for (let d = 1; d <= 5; d++) backup.run({ dbFile, outDir, now: new Date(Date.UTC(2026, 10, 20 + d, 10)), keep: 3 });
  const files = fs.readdirSync(outDir).filter((f) => /^drd-.*\.db$/.test(f)).sort();
  ok("only the newest 3 remain", files.length === 3, files.join(","));
  ok("and they are the most recent", files[files.length - 1].includes("20261125"), files.join(","));
  const other = path.join(outDir, "keep-me.txt");
  fs.writeFileSync(other, "x");
  backup.run({ dbFile, outDir, now: new Date(Date.UTC(2026, 10, 30, 10)), keep: 1 });
  ok("pruning never touches files it did not create", fs.existsSync(other));
}

section("A backup is never written over the live database");
{
  const r = backup.run({ dbFile, outDir: dir, now: new Date("2026-11-20T10:00:00Z"), name: "live.db" });
  ok("refused", r.ok === false && /live database/.test(r.error || ""), JSON.stringify(r));
}

section("A restore puts a verified backup back, safely (stress test finding 3)");
{
  const rFile = path.join(dir, "restore-me.db");
  const rOut = path.join(dir, "restore-backups");
  const rdb = open(rFile);
  rdb.prepare("INSERT INTO organizations (id,name,plan,credits_included,credits_used,autopilot,created_at) VALUES ('org_root','T','Growth',0,0,0,?)").run(Date.now());
  rdb.prepare("INSERT INTO companies (id,name,domain,origin) VALUES ('co','C','c.example','import')").run();
  for (let i = 0; i < 4; i++) rdb.prepare("INSERT INTO contacts (id,company_id,name,email,origin) VALUES (?,?,?,?,'import')").run(id("ct"), "co", "R" + i, "r" + i + "@c.example");
  rdb.prepare("INSERT INTO suppressions (id,org_id,type,value,reason,scope,created_at) VALUES (?,?,'Person','out@c.example','Unsubscribed','Global',?)").run(id("sup"), "org_root", Date.now());
  const good = backup.run({ dbFile: rFile, outDir: rOut, now: new Date("2026-12-01T10:00:00Z") });
  ok("a backup to restore from", good.ok === true, JSON.stringify(good));
  // The loss: someone deletes the suppression list and some contacts.
  rdb.prepare("DELETE FROM suppressions").run();
  rdb.prepare("DELETE FROM contacts WHERE name IN ('R0','R1')").run();

  const busy = backup.restore(good.file, { dbFile: rFile, outDir: rOut });
  ok("refused while the database has unwritten WAL data (server running?)", busy.ok === false && busy.error === "wal_not_empty", JSON.stringify(busy));
  rdb.close(); // the service is stopped: SQLite checkpoints and removes the -wal

  const self = backup.restore(rFile, { dbFile: rFile, outDir: rOut });
  ok("restoring a file over itself is refused", self.ok === false && self.error === "same_file", JSON.stringify(self));
  const junk = path.join(dir, "junk-restore.db");
  fs.writeFileSync(junk, "not a database");
  const bad = backup.restore(junk, { dbFile: rFile, outDir: rOut });
  const left = open(rFile); const contactsNow = left.prepare("SELECT COUNT(*) n FROM contacts").get().n; left.close();
  ok("a corrupt backup is refused and the database is untouched", bad.ok === false && contactsNow === 2, JSON.stringify(bad));

  const r = backup.restore(good.file, { dbFile: rFile, outDir: rOut });
  ok("the restore reports success", r.ok === true, JSON.stringify(r));
  ok("the restored database passes the integrity check", backup.verify(rFile).ok === true);
  ok("the lost rows are back", r.counts && r.counts.contacts === 4 && r.counts.suppressions === 1, JSON.stringify(r.counts));
  ok("a safety snapshot of the replaced database was taken first", r.safetySnapshot && fs.existsSync(r.safetySnapshot) &&
    backup.verify(r.safetySnapshot).counts.contacts === 2, JSON.stringify(r.safetySnapshot));
  ok("no stale -wal or -shm is left beside it", !fs.existsSync(rFile + "-wal") && !fs.existsSync(rFile + "-shm"));
  ok("the backup it came from is unchanged", backup.verify(good.file).ok === true && fs.existsSync(good.file));
  ok("no temporary file is left behind", !fs.readdirSync(dir).some((f) => /\.restoring/.test(f)), fs.readdirSync(dir).join(","));
  const mode = fs.statSync(rFile).mode & 0o777;
  ok("the restored file is readable by its owner only", process.platform === "win32" || mode === 0o600, mode.toString(8));
  const after = open(rFile);
  ok("it opens as a normal database", after.prepare("SELECT COUNT(*) n FROM suppressions").get().n === 1);
  after.close();
}

db.close();
console.log("\n" + "=".repeat(56));
if (fail === 0) console.log("\x1b[1m\x1b[32m" + pass + " passed, 0 failed\x1b[0m");
else { console.log("\x1b[1m\x1b[31m" + pass + " passed, " + fail + " FAILED\x1b[0m"); failures.forEach((f) => console.log("  - " + f)); }
console.log("=".repeat(56));
try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {}
finish(fail === 0 ? 0 : 1);
