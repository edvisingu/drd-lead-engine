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
require("./support/clean-env.js"); // QA-17: no real credentials or auth settings from the shell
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

section("A restored database is safe to start: disarmed, unsubscribes kept (review of 779fb7a)");
{
  // Invariant 3: sending stays off until a person arms it. An armed backup
  // restored as-is would start sending again. And an unsubscribe or a consent
  // revocation recorded after the backup must survive the restore (CASL s.11).
  const sFile = path.join(dir, "safe-restore.db");
  const sOut = path.join(dir, "safe-restore-backups");
  const sdb = open(sFile);
  const t0 = Date.now();
  sdb.prepare("INSERT INTO organizations (id,name,plan,credits_included,credits_used,autopilot,created_at,send_armed) VALUES ('org_root','T','Growth',0,0,0,?,1)").run(t0);
  sdb.prepare("INSERT INTO organizations (id,name,plan,credits_included,credits_used,autopilot,created_at,send_armed) VALUES ('org_two','U','Growth',0,0,0,?,1)").run(t0);
  sdb.prepare("INSERT INTO companies (id,name,domain,origin) VALUES ('co','C','c.example','import')").run();
  sdb.prepare("INSERT INTO contacts (id,company_id,name,email,origin) VALUES ('ct_a','co','A','a@c.example','import')").run();
  sdb.prepare("INSERT INTO contacts (id,company_id,name,email,origin) VALUES ('ct_b','co','B','b@c.example','import')").run();
  sdb.prepare("INSERT INTO consents (id,contact_id,org_id,basis,captured_at,captured_by,created_at) VALUES ('cs_b','ct_b','org_root','implied_publication',?,'t',?)").run(t0, t0);
  const armedBackup = backup.run({ dbFile: sFile, outDir: sOut, now: new Date("2026-12-02T10:00:00Z") });
  ok("an armed database is backed up", armedBackup.ok === true, JSON.stringify(armedBackup));
  // After the backup: A unsubscribes, B's consent is revoked, and a step goes out.
  sdb.prepare("INSERT INTO suppressions (id,org_id,type,value,reason,scope,created_at) VALUES ('sup_a','org_root','Person','a@c.example','Unsubscribed','Global',?)").run(t0 + 1);
  sdb.prepare("UPDATE consents SET revoked_at=?, revoke_reason='asked to stop' WHERE id='cs_b'").run(t0 + 2);
  sdb.prepare("INSERT INTO sends (id,org_id,contact_id,step,state,dry_run,queued_at) VALUES ('sn_late','org_root','ct_b',1,'SENT',0,?)").run(t0 + 3);
  sdb.close();

  const r = backup.restore(armedBackup.file, { dbFile: sFile, outDir: sOut });
  ok("the restore reports success", r.ok === true, JSON.stringify(r));
  const after = open(sFile);
  const armed = after.prepare("SELECT id, send_armed FROM organizations ORDER BY id").all();
  ok("every organization in the restored file is disarmed", armed.length === 2 && armed.every((o) => o.send_armed === 0), JSON.stringify(armed));
  const audits = after.prepare("SELECT org_id, actor, detail FROM audit_logs WHERE action='disarm' ORDER BY org_id").all();
  ok("each disarm has an audit row naming the restore", audits.length === 2 && audits.every((a) => a.actor === "restore" && /restore/i.test(a.detail || "")), JSON.stringify(audits));
  ok("the result says it disarmed them", Array.isArray(r.disarmed) && r.disarmed.length === 2, JSON.stringify(r.disarmed));
  const sup = after.prepare("SELECT value FROM suppressions WHERE org_id='org_root'").all().map((x) => x.value);
  ok("the unsubscribe recorded after the backup is still there", sup.includes("a@c.example"), JSON.stringify(sup));
  const cs = after.prepare("SELECT revoked_at, revoke_reason FROM consents WHERE id='cs_b'").get();
  ok("the consent revoked after the backup is still revoked", cs && cs.revoked_at === t0 + 2, JSON.stringify(cs));
  ok("carried-forward counts are reported", r.carriedForward && r.carriedForward.suppressions === 1 && r.carriedForward.consentRevocations === 1, JSON.stringify(r.carriedForward));
  ok("the step sent after the backup is reported, not silently forgotten",
    r.sendsNotInBackup && r.sendsNotInBackup.count === 1 && r.sendsNotInBackup.sends[0].id === "sn_late", JSON.stringify(r.sendsNotInBackup));
  after.close();

  // A real SQLite file that is not this app's database would boot as an
  // empty DB with no suppressions at all.
  const foreign = path.join(dir, "foreign.db");
  const f = new (require("node:sqlite").DatabaseSync)(foreign);
  f.exec("CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT); INSERT INTO notes (body) VALUES ('hello');");
  f.close();
  const before = fs.statSync(sFile).mtimeMs;
  const wrong = backup.restore(foreign, { dbFile: sFile, outDir: sOut, force: true, now: new Date("2026-12-03T10:00:00Z") });
  ok("a SQLite file without the app's tables is refused, even with --force", wrong.ok === false && wrong.error === "not_a_drd_database", JSON.stringify(wrong));
  ok("and the database is untouched", fs.statSync(sFile).mtimeMs === before);
}

section("A restore refuses to replace a database a server is running on");
const lockChecks = async () => {
  const { spawn, spawnSync } = require("child_process");
  const lFile = path.join(dir, "served.db");
  const lOut = path.join(dir, "served-backups");
  const l = open(lFile);
  l.prepare("INSERT INTO organizations (id,name,plan,credits_included,credits_used,autopilot,created_at) VALUES ('org_root','L','Growth',0,0,0,?)").run(Date.now());
  l.close(); // closed and checkpointed: the -wal check alone sees nothing wrong
  const good = backup.run({ dbFile: lFile, outDir: lOut, now: new Date("2026-12-04T10:00:00Z") });
  ok("a backup to restore from", good.ok === true, JSON.stringify(good));
  const lock = backup.serverLockFile(lFile);
  ok("the lock sits beside the database", lock === path.resolve(lFile) + ".server.pid", lock);

  fs.writeFileSync(lock, String(process.pid) + "\n"); // this process is alive: stands in for a server
  const before = fs.statSync(lFile).mtimeMs;
  const busy = backup.restore(good.file, { dbFile: lFile, outDir: lOut });
  ok("refused while a live server holds the lock", busy.ok === false && busy.error === "server_running" && busy.pid === process.pid, JSON.stringify(busy));
  const forced = backup.restore(good.file, { dbFile: lFile, outDir: lOut, force: true });
  ok("refused with --force too", forced.ok === false && forced.error === "server_running", JSON.stringify(forced));
  ok("and the database is untouched", fs.statSync(lFile).mtimeMs === before);

  const dead = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" });
  fs.writeFileSync(lock, dead.stdout.trim() + "\n"); // a crashed server: its pid no longer exists
  const stale = backup.restore(good.file, { dbFile: lFile, outDir: lOut });
  ok("a stale lock (dead pid) does not block a restore", stale.ok === true, JSON.stringify(stale));
  fs.rmSync(lock, { force: true });

  // The real server writes the lock at start and removes it on SIGTERM.
  const sFile = path.join(dir, "spawned.db");
  const env = Object.assign({}, process.env, { DRD_DB_PATH: sFile, PORT: "0", HOST: "127.0.0.1" });
  const child = spawn(process.execPath, ["--no-warnings", path.join(__dirname, "..", "api", "server.js")], { env, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (b) => { out += b; });
  child.stderr.on("data", (b) => { out += b; });
  const exited = new Promise((res) => child.on("exit", (code, sig) => res({ code, sig })));
  const sLock = backup.serverLockFile(sFile);
  const waitFor = async (cond, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (cond()) return true; await new Promise((r) => setTimeout(r, 50)); } return cond(); };
  const listening = await waitFor(() => /API on 127\.0\.0\.1:/.test(out), 10000);
  ok("a spawned server on a throwaway database starts", listening, out.slice(0, 300));
  const held = fs.existsSync(sLock) ? fs.readFileSync(sLock, "utf8").trim() : "";
  ok("it writes the lock with its own pid", held === String(child.pid), "lock=" + held + " pid=" + child.pid);
  ok("restore names it as running", backup.serverHolding(sFile) === child.pid);
  child.kill("SIGTERM");
  const how = await Promise.race([exited, new Promise((r) => setTimeout(() => r(null), 10000))]);
  if (!how) child.kill("SIGKILL");
  if (process.platform === "win32") {
    // Windows has no SIGTERM: kill() ends the process at once, so no exit
    // handler runs and the lock stays. What must hold is that it blocks nothing.
    ok("it stops when killed", !!how, JSON.stringify(how));
    ok("and the lock it leaves behind does not count as running", backup.serverHolding(sFile) === null);
  } else {
    ok("it exits on SIGTERM", !!how && how.code === 0, JSON.stringify(how));
    ok("and removes the lock on the way out", !fs.existsSync(sLock));
  }

  // A second server that fails to start (port taken) must not take over, and
  // then delete, the lock of the server already running (review of 1a4b495).
  const net = require("net");
  const holder = net.createServer();
  await new Promise((r) => holder.listen(0, "127.0.0.1", r));
  const busyPort = holder.address().port;
  const tFile = path.join(dir, "twice.db");
  const tl = open(tFile);
  tl.prepare("INSERT INTO organizations (id,name,plan,credits_included,credits_used,autopilot,created_at) VALUES ('org_root','T','Growth',0,0,0,?)").run(Date.now());
  tl.close();
  const tOut = path.join(dir, "twice-backups");
  const tGood = backup.run({ dbFile: tFile, outDir: tOut, now: new Date("2026-12-05T10:00:00Z") });
  const tLock = backup.serverLockFile(tFile);
  fs.writeFileSync(tLock, String(process.pid) + "\n"); // this live process stands in for the running server
  const tEnv = Object.assign({}, process.env, { DRD_DB_PATH: tFile, PORT: String(busyPort), HOST: "127.0.0.1" });
  const second = spawn(process.execPath, ["--no-warnings", path.join(__dirname, "..", "api", "server.js")], { env: tEnv, stdio: ["ignore", "pipe", "pipe"] });
  let out2 = "";
  second.stdout.on("data", (b) => { out2 += b; });
  second.stderr.on("data", (b) => { out2 += b; });
  const ended = await Promise.race([new Promise((res) => second.on("exit", (code, sig) => res({ code, sig }))),
    new Promise((r) => setTimeout(() => r(null), 10000))]);
  if (!ended) second.kill("SIGKILL");
  holder.close();
  ok("a second server on a taken port exits with an error", !!ended && ended.code !== 0, JSON.stringify(ended) + " " + out2.slice(-300));
  const still = fs.existsSync(tLock) ? fs.readFileSync(tLock, "utf8").trim() : "";
  ok("the running server's lock is still there and still names it", still === String(process.pid), "lock=" + still);
  const tForced = backup.restore(tGood.file, { dbFile: tFile, outDir: tOut, force: true });
  ok("so restore --force still refuses server_running", tForced.ok === false && tForced.error === "server_running", JSON.stringify(tForced));
  fs.rmSync(tLock, { force: true });
};

lockChecks().catch((e) => { fail++; failures.push("lock checks crashed"); console.log("  FAIL lock checks crashed: " + (e && e.stack)); }).then(() => {
db.close();
console.log("\n" + "=".repeat(56));
if (fail === 0) console.log("\x1b[1m\x1b[32m" + pass + " passed, 0 failed\x1b[0m");
else { console.log("\x1b[1m\x1b[31m" + pass + " passed, " + fail + " FAILED\x1b[0m"); failures.forEach((f) => console.log("  - " + f)); }
console.log("=".repeat(56));
try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {}
finish(fail === 0 ? 0 : 1);
});
