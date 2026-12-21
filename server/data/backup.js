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
 *  3. a non-empty -wal beside the target means a server may still be running,
 *     or writes are not yet checkpointed: refused unless force;
 *  4. the backup is copied to a temporary file next to the target and checked
 *     there, before anything is replaced;
 *  5. a safety snapshot of the current database is taken (never pruned);
 *  6. the copy is renamed over the target, and the old -wal/-shm removed, so
 *     SQLite cannot replay stale WAL frames into the restored file;
 *  7. the result is verified again. */
function restore(file, opts) {
  const o = opts || {};
  const src = file ? path.resolve(file) : "";
  const dbFile = path.resolve(o.dbFile || process.env.DRD_DB_PATH || path.join(__dirname, "..", "drd.db"));
  const outDir = path.resolve(o.outDir || process.env.DRD_BACKUP_DIR || path.join(path.dirname(dbFile), "backups"));
  const checked = verify(src);
  if (!checked.ok) return Object.assign({}, checked, { ok: false });
  const real = (f) => { try { return fs.realpathSync(f); } catch (e) { return f; } };
  if (real(src) === real(dbFile)) return { ok: false, error: "same_file", file: src };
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
    fs.renameSync(tmp, dbFile);
    fs.rmSync(wal, { force: true });
    fs.rmSync(dbFile + "-shm", { force: true });
    const after = verify(dbFile);
    if (!after.ok) return Object.assign({}, after, { ok: false, error: "restored_file_failed_verification", safetySnapshot: safety });
    return { ok: true, restored: src, dbFile, safetySnapshot: safety, integrity: after.integrity, counts: after.counts };
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch (e2) {}
    return { ok: false, error: "restore_failed", detail: e.message };
  }
}

module.exports = { run, verify, prune, restore };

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
