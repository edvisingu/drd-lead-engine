/* Browser sessions: a signed cookie that the server can revoke.
 *
 * The cookie used to be "expires.mac": nothing was stored, so logout only
 * cleared the cookie in that one browser and a copied cookie stayed valid
 * until it expired, up to 12 hours (security audit SEC-3). Now it is
 * "expires.sessionId.mac". Logout records the session id in
 * session_revocations until the session would have expired anyway, and every
 * request checks that table.
 *
 * The table belongs to this module (CREATE TABLE IF NOT EXISTS), like
 * personal_assets in assets.js, so the frozen db.js is not edited. It holds
 * only random ids and expiry times: no personal data.
 */
"use strict";
const crypto = require("crypto");

function ensureTable(db) {
  db.exec("CREATE TABLE IF NOT EXISTS session_revocations (session_id TEXT PRIMARY KEY, expires_at INTEGER NOT NULL)");
}

function mac(secret, payload) {
  return crypto.createHmac("sha256", secret).update(payload).digest("hex");
}

function sign(secret, expires) {
  const sid = crypto.randomBytes(16).toString("hex");
  const payload = expires + "." + sid;
  return payload + "." + mac(secret, payload);
}

/* Returns { expires, sid } for a well-formed, correctly signed, unexpired
 * token, else null. Constant-time comparison of the signature. */
function parse(secret, raw, now) {
  if (typeof raw !== "string") return null;
  const parts = raw.split(".");
  if (parts.length !== 3) return null;
  const [exp, sid, given] = parts;
  if (!/^\d{1,16}$/.test(exp) || !/^[0-9a-f]{32}$/.test(sid)) return null;
  if (+exp < (now || Date.now())) return null;
  const want = Buffer.from(mac(secret, exp + "." + sid), "utf8");
  const got = Buffer.from(given || "", "utf8");
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return null;
  return { expires: +exp, sid };
}

function verify(db, secret, raw, now) {
  const s = parse(secret, raw, now);
  if (!s) return false;
  return !db.prepare("SELECT 1 FROM session_revocations WHERE session_id=?").get(s.sid);
}

function revoke(db, secret, raw, now) {
  const s = parse(secret, raw, now);
  if (!s) return false;
  const at = now || Date.now();
  db.prepare("INSERT OR IGNORE INTO session_revocations (session_id, expires_at) VALUES (?, ?)").run(s.sid, s.expires);
  // A revocation is only needed until the session would have expired anyway.
  db.prepare("DELETE FROM session_revocations WHERE expires_at < ?").run(at);
  return true;
}

module.exports = { ensureTable, sign, parse, verify, revoke };
