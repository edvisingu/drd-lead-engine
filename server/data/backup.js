#!/usr/bin/env node
/* Backups of the SQLite database.
 *
 *   npm run backup                          snapshot DRD_DB_PATH into DRD_BACKUP_DIR
 *   node server/data/backup.js --verify <file>   check a backup before restoring it
 *   npm run restore -- <file> [--force]          put a backup back over DRD_DB_PATH
 *
 * VACUUM INTO writes a consistent copy while the server keeps running (WAL
 * mode), so there is no need to stop the service. Every snapshot is then
 * opened read-only and checked: PRAGMA integrity_check must say "ok", and row
 * counts of the tables that matter (contacts, consents, suppressions, sends)
 * are compared with the source. Files are created 0600: they hold personal
 * data. Only files this tool created (drd-YYYYMMDD-HHMMSS.db) are pruned.
 *
 * Restore (service stopped): restore() below verifies the file, takes a
 * safety snapshot of the database it replaces, swaps the copy in and removes
 * the old -wal and -shm files. See deploy/DEPLOY.md.
 */
"use strict";
const fs = require("fs");
const path = require("path");
const { DatabaseSync } = require("node:sqlite");

const COUNTED = ["organizations", "contacts", "consents", "suppressions", "sends", "campaigns", "campaign_leads", "inbound_messages"];
const NAME_RE = /^drd-\d{8}-\d{6}\.db$/;
// A file without these is not this app's database. Restoring one would boot
// an empty database with no suppression list at all.
const CORE_TABLES = ["organizations", "contacts", "consents", "suppressions", "sends", "audit_logs"];
const LATE_SENDS_LISTED = 50;

function stamp(d) {
  const p = (n) => String(n).padStart(2, "0");
  return d.getUTCFullYear() + p(d.getUTCMonth() + 1) + p(d.getUTCDate()) + "-" +
    p(d.getUTCHours()) + p(d.getUTCMinutes()) + p(d.getUTCSeconds());
}

function counts(db) {
  const out = {};
  for (const t of COUNTED) {
    try { out[t] = db.prepare("SELECT COUNT(*) n FROM " + t).get().n; } catch (e) { out[t] = null; }
  }
  return out;
}

/* Check an existing file. Never modifies it. */
function verify(file) {
  if (!file || !fs.existsSync(file)) return { ok: false, error: "file_not_found", file };
  let db;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    const integrity = db.prepare("PRAGMA integrity_check").get();
    const verdict = integrity ? Object.values(integrity)[0] : "no result";
    if (verdict !== "ok") return { ok: false, error: "integrity_check_failed", integrity: verdict, file };
    return { ok: true, file, integrity: verdict, counts: counts(db) };
  } catch (e) {
    return { ok: false, error: "unreadable", detail: e.message, file };
  } finally {
    try { if (db) db.close(); } catch (e) {}
  }
}

function prune(outDir, keep) {
  const mine = fs.readdirSync(outDir).filter((f) => NAME_RE.test(f)).sort();
  const removed = [];
  while (mine.length > keep) {
    const f = mine.shift();
    fs.rmSync(path.join(outDir, f), { force: true });
    removed.push(f);
  }
  return removed;
}

/* Take one snapshot. opts: dbFile, outDir, keep, now, name (tests only). */
function run(opts) {
  const o = opts || {};
  const dbFile = path.resolve(o.dbFile || process.env.DRD_DB_PATH || path.join(__dirname, "..", "drd.db"));
  const outDir = path.resolve(o.outDir || process.env.DRD_BACKUP_DIR || path.join(path.dirname(dbFile), "backups"));
  const keep = Math.max(1, Number(o.keep || process.env.DRD_BACKUP_KEEP) || 14);
  if (!fs.existsSync(dbFile)) return { ok: false, error: "database_not_found", dbFile };
  fs.mkdirSync(outDir, { recursive: true, mode: 0o700 });
  const file = path.join(outDir, o.name || "drd-" + stamp(o.now || new Date()) + ".db");
  if (path.resolve(file) === dbFile) return { ok: false, error: "refusing to write a backup over the live database" };
  if (fs.existsSync(file)) return { ok: false, error: "backup_exists", file };

  const src = new DatabaseSync(dbFile, { readOnly: true });
  let before;
  try {
    before = counts(src);
    src.prepare("VACUUM INTO ?").run(file);
  } catch (e) {
    try { fs.rmSync(file, { force: true }); } catch (e2) {}
    return { ok: false, error: "vacuum_failed", detail: e.message };
  } finally {
    src.close();
  }
  try { fs.chmodSync(file, 0o600); } catch (e) {}

  const v = verify(file);
  if (!v.ok) return Object.assign({ ok: false }, v);
  const mismatch = COUNTED.filter((t) => before[t] !== v.counts[t]);
  // Rows written by the live server between the count and the copy would show
  // here as the copy having more; fewer is a real problem.
  const short = mismatch.filter((t) => (v.counts[t] || 0) < (before[t] || 0));
  if (short.length) return { ok: false, error: "copy_is_missing_rows", tables: short, file };
  const removed = prune(outDir, keep);
  return { ok: true, file, integrity: v.integrity, counts: v.counts, pruned: removed };
}

/* Put a backup back over the database (stress test finding 3: restore was a
 * hand-run procedure nobody had practised). Run with the service stopped.
 * opts: dbFile, outDir (for the safety snapshot), force, now.
 *
 *  1. the backup must pass verify();
 *  2. a file is never restored over itself;
 *  3. a live server holding <db>.server.pid is refused (server_running), even
 *     with force; a lock whose pid is dead is ignored;
 *     a non-empty -wal beside the target means a server may still be running,
 *     or writes are not yet checkpointed: refused unless force;
 *  4. the backup is copied to a temporary file next to the target and checked
 *     there, before anything is replaced;
 *  5. a safety snapshot of the current database is taken (never pruned);
 *  6. the copy is made safe before it goes live (review of 779fb7a):
 *     - every organization is disarmed, with an audit row (invariant 3:
 *       sending stays off until a person arms it; --force does not skip this);
 *     - suppressions and consent revocations in the database being replaced
 *       are carried forward, so an unsubscribe recorded after the backup is
 *       not undone (CASL s.11). Restoring to undo a mass-suppression therefore
 *       needs those rows removed by hand afterwards;
 *     - sends in the replaced database but not in the backup are reported as
 *       sendsNotInBackup: re-arming may send those steps again;
 *  7. the copy is renamed over the target, and the old -wal/-shm removed, so
 *     SQLite cannot replay stale WAL frames into the restored file;
 *  8. the result is verified again.
 * A file without the app's core tables is refused (not_a_drd_database), even
 * with --force. */
/* The running server's lock: <db>.server.pid holds the pid of the process
 * serving that database. A restore while a server runs loses whatever the
 * server writes after the rename (unsubscribes included), and an empty -wal
 * does not mean nothing is running, so the WAL check alone could not catch it.
 * The lock proves a live server on THIS host only (pid namespace); a dead pid
 * is a stale lock from a crash or SIGKILL and is ignored. */
function serverLockFile(dbFile) { return path.resolve(dbFile) + ".server.pid"; }

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (e) { return e.code === "EPERM"; } // exists, owned by another user
}

/* The pid of a live server holding dbFile's lock, or null. */
function serverHolding(dbFile) {
  let pid;
  try { pid = parseInt(fs.readFileSync(serverLockFile(dbFile), "utf8").trim(), 10); }
  catch (e) { return null; }
  return pidAlive(pid) ? pid : null;
}

/* Called by server.js at start. Removes the lock on exit only if it is still ours.
 * A lock naming another live process is left alone (review of 1a4b495): a
 * second start that fails (port taken) would otherwise take it over and then
 * delete it on exit, letting restore --force run under the first server.
 * Returns null when another process holds it. */
function holdServerLock(dbFile) {
  const lock = serverLockFile(dbFile);
  const other = serverHolding(dbFile);
  if (other && other !== process.pid) {
    console.error("Server lock " + lock + " is held by live pid " + other + "; leaving it in place. " +
      "Two servers on one database are not supported.");
    return null;
  }
  fs.writeFileSync(lock, String(process.pid) + "\n", { mode: 0o600 });
  process.on("exit", () => {
    try { if (fs.readFileSync(lock, "utf8").trim() === String(process.pid)) fs.rmSync(lock, { force: true }); }
    catch (e) { /* already gone */ }
  });
  return lock;
}

function restore(file, opts) {
  const o = opts || {};
  const src = file ? path.resolve(file) : "";
  const dbFile = path.resolve(o.dbFile || process.env.DRD_DB_PATH || path.join(__dirname, "..", "drd.db"));
  const outDir = path.resolve(o.outDir || process.env.DRD_BACKUP_DIR || path.join(path.dirname(dbFile), "backups"));
  const checked = verify(src);
  if (!checked.ok) return Object.assign({}, checked, { ok: false });
  const missing = missingCoreTables(src);
  if (missing.length) return { ok: false, error: "not_a_drd_database", missingTables: missing, file: src };
  const real = (f) => { try { return fs.realpathSync(f); } catch (e) { return f; } };
  if (real(src) === real(dbFile)) return { ok: false, error: "same_file", file: src };
  // A live server is refused even with --force: --force is for a WAL left
  // behind by a crash, and overriding a running server loses its later writes.
  const holder = serverHolding(dbFile);
  if (holder) {
    return { ok: false, error: "server_running", pid: holder, lock: serverLockFile(dbFile),
      message: "A server (pid " + holder + ") is serving this database. Stop the service first; --force does not override this." };
  }
  const wal = dbFile + "-wal";
  if (!o.force && fs.existsSync(wal) && fs.statSync(wal).size > 0) {
    return { ok: false, error: "wal_not_empty", wal,
      message: "Stop the service first. The database has writes not yet in the main file; --force restores anyway (they are kept in the safety snapshot)." };
  }

  const tmp = dbFile + ".restoring-" + process.pid;
  try {
    fs.copyFileSync(src, tmp);
    try { fs.chmodSync(tmp, 0o600); } catch (e) {}
    const t = verify(tmp);
    if (!t.ok) { fs.rmSync(tmp, { force: true }); return Object.assign({}, t, { ok: false, error: "copy_failed_verification" }); }

    let safety = null;
    if (fs.existsSync(dbFile)) {
      const snap = run({ dbFile, outDir, keep: Number.MAX_SAFE_INTEGER,
        name: "pre-restore-" + stamp(o.now || new Date()) + ".db" });
      if (!snap.ok) { fs.rmSync(tmp, { force: true }); return Object.assign({}, snap, { ok: false, error: "safety_snapshot_failed", snapshotError: snap.error }); }
      safety = snap.file;
    }
    let safe;
    try {
      safe = makeSafe(tmp, safety, path.basename(src), o.now || new Date());
    } catch (e) {
      removeWithSidecars(tmp);
      return { ok: false, error: "disarm_failed", detail: e.message, safetySnapshot: safety };
    }
    fs.rmSync(tmp + "-wal", { force: true });
    fs.rmSync(tmp + "-shm", { force: true });
    fs.renameSync(tmp, dbFile);
    fs.rmSync(wal, { force: true });
    fs.rmSync(dbFile + "-shm", { force: true });
    const after = verify(dbFile);
    if (!after.ok) return Object.assign({}, after, { ok: false, error: "restored_file_failed_verification", safetySnapshot: safety });
    return Object.assign({ ok: true, restored: src, dbFile, safetySnapshot: safety, integrity: after.integrity, counts: after.counts }, safe);
  } catch (e) {
    try { removeWithSidecars(tmp); } catch (e2) {}
    return { ok: false, error: "restore_failed", detail: e.message };
  }
}

function removeWithSidecars(f) {
  for (const x of [f, f + "-wal", f + "-shm"]) fs.rmSync(x, { force: true });
}

function tableNames(db) {
  return new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name));
}

function missingCoreTables(file) {
  let db;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    const have = tableNames(db);
    return CORE_TABLES.filter((t) => !have.has(t));
  } catch (e) {
    return CORE_TABLES.slice();
  } finally {
    try { if (db) db.close(); } catch (e) {}
  }
}

/* Disarm the copy and carry forward what must never be undone. `previous` is
 * the safety snapshot of the database being replaced (null if there was none).
 * Runs in one transaction on the temporary copy, before it goes live. The
 * disarm is the same UPDATE and audit row as readiness.arm(db, org, false),
 * written here so the backup CLI does not load the sending code. */
function makeSafe(file, previous, label, now) {
  const db = new DatabaseSync(file);
  const at = now.getTime ? now.getTime() : Date.now();
  const newId = () => require("./db.js").id("au");
  const out = { disarmed: [], carriedForward: { suppressions: 0, consentRevocations: 0 }, sendsNotInBackup: { count: 0, sends: [] } };
  try {
    db.exec("BEGIN IMMEDIATE");
    const orgCols = db.prepare("PRAGMA table_info(organizations)").all().map((c) => c.name);
    const orgs = db.prepare("SELECT id FROM organizations").all().map((r) => r.id);
    const orgSet = new Set(orgs);
    if (orgCols.includes("send_armed")) db.prepare("UPDATE organizations SET send_armed=0").run();
    // An older backup without the column gets it from db.js at start-up, with
    // DEFAULT 0: disarmed either way. The audit row is written regardless.
    const audit = db.prepare("INSERT INTO audit_logs (id,org_id,actor,action,detail,at) VALUES (?,?,?,?,?,?)");
    for (const org of orgs) {
      audit.run(newId(), org, "restore", "disarm", "Sending disarmed by restore of " + label, at);
      out.disarmed.push(org);
    }

    if (previous) {
      db.prepare("ATTACH DATABASE ? AS prev").run(previous);
      const prevTables = new Set(db.prepare("SELECT name FROM prev.sqlite_master WHERE type='table'").all().map((r) => r.name));
      if (prevTables.has("suppressions")) {
        const ins = db.prepare("INSERT OR IGNORE INTO suppressions (id,org_id,type,value,reason,scope,created_at) VALUES (?,?,?,?,?,?,?)");
        for (const s of db.prepare("SELECT id,org_id,type,value,reason,scope,created_at FROM prev.suppressions").all()) {
          if (!orgSet.has(s.org_id)) continue; // the organization is not in the backup
          const has = db.prepare("SELECT 1 FROM main.suppressions WHERE org_id=? AND value=?").get(s.org_id, s.value);
          if (has) continue;
          if (db.prepare("SELECT 1 FROM main.suppressions WHERE id=?").get(s.id)) s.id = require("./db.js").id("sup");
          ins.run(s.id, s.org_id, s.type, s.value, s.reason, s.scope || "Global", s.created_at);
          out.carriedForward.suppressions++;
        }
      }
      if (prevTables.has("consents")) {
        const upd = db.prepare("UPDATE main.consents SET revoked_at=?, revoke_reason=? WHERE id=? AND revoked_at IS NULL");
        for (const c of db.prepare("SELECT id, revoked_at, revoke_reason FROM prev.consents WHERE revoked_at IS NOT NULL").all()) {
          out.carriedForward.consentRevocations += Number(upd.run(c.revoked_at, c.revoke_reason, c.id).changes);
        }
      }
      if (prevTables.has("sends")) {
        // Not carried forward: their contacts, campaigns and leads may not
        // exist in the backup. Listed so the owner can check the mailbox
        // before re-arming, because those steps may go out again.
        const late = db.prepare("SELECT p.id, p.org_id, p.contact_id, p.campaign_id, p.step, p.state, p.attempted_at FROM prev.sends p " +
          "WHERE p.state IN ('SENT','DRAFTED') AND NOT EXISTS (SELECT 1 FROM main.sends m WHERE m.id = p.id) ORDER BY p.queued_at").all();
        out.sendsNotInBackup = { count: late.length, sends: late.slice(0, LATE_SENDS_LISTED).map((x) => Object.assign({}, x)) };
      }
    }
    db.exec("COMMIT");
    if (previous) db.exec("DETACH DATABASE prev");
  } catch (e) {
    try { db.exec("ROLLBACK"); } catch (e2) {}
    throw e;
  } finally {
    db.close();
  }
  return out;
}

module.exports = { run, verify, prune, restore, serverLockFile, serverHolding, holdServerLock };

if (require.main === module) {
  const args = process.argv.slice(2);
  const i = args.indexOf("--verify");
  const r = args.indexOf("--restore");
  const res = i >= 0 ? verify(args[i + 1])
    : r >= 0 ? restore(args[r + 1], { force: args.includes("--force") })
    : run({});
  console.log(JSON.stringify(res, null, 2));
  process.exit(res.ok ? 0 : 1);
}
