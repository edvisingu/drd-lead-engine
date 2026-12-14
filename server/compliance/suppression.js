"use strict";
/* Suppression matching: one place that decides whether an address is covered
 * by an opt-out.
 *
 * Every check used to compare strings exactly, so a person who unsubscribed
 * could be re-imported as name+tag@, n.a.m.e@ or NAME@, or at a subdomain of a
 * banned domain, and be mailed (issue #10, docs/STRESS-TEST-2026-12-14.md).
 * Matching now happens on a canonical form, at read time, so rows already
 * stored are covered without rewriting them.
 *
 * The rules, and the direction they err in. Every rule can only make MORE
 * addresses match a suppression. None can make a suppressed address sendable.
 *
 *   - Case and surrounding space are ignored, everywhere.
 *   - "+tag" is dropped from the local part on every domain. Most providers
 *     deliver name+tag@ to name@.
 *   - Dots in the local part are ignored on EVERY domain, not only Gmail.
 *     Decided 14 Dec 2026 (issue #10). first.last@company.com and
 *     firstlast@company.com are usually different people outside Gmail, so
 *     this sometimes suppresses a second person who never opted out. That
 *     was accepted: wrongly withholding mail costs a lost message, while
 *     wrongly sending to someone who opted out breaks CASL. Do not narrow
 *     this to Gmail without a new decision.
 *   - googlemail.com is the same mailbox as gmail.com.
 *   - A Domain rule covers the domain and every subdomain of it.
 *     banned.ca covers mail.banned.ca. It does not cover notbanned.ca.
 */

const DOMAIN_ALIASES = { "googlemail.com": "gmail.com" };

function canonicalDomain(domain) {
  let d = String(domain || "").trim().toLowerCase().replace(/^@+/, "").replace(/\.+$/, "");
  return DOMAIN_ALIASES[d] || d;
}

/* The mailbox an address is delivered to, as far as suppression is concerned. */
function canonicalEmail(email) {
  const s = String(email || "").trim().toLowerCase();
  const at = s.lastIndexOf("@");
  if (at < 1) return s;
  let local = s.slice(0, at);
  const plus = local.indexOf("+");
  if (plus > 0) local = local.slice(0, plus);
  local = local.replace(/\./g, "");
  return (local || s.slice(0, at)) + "@" + canonicalDomain(s.slice(at + 1));
}

function domainCovers(rule, domain) {
  const r = canonicalDomain(rule);
  return !!r && (domain === r || domain.endsWith("." + r));
}

/* Does one stored suppression row cover this address? A row whose value has
 * no "@" is a domain rule whatever its type says: the old checks compared
 * such values with the address's domain too, and treating it so only
 * suppresses more. */
function rowCovers(row, email) {
  const value = String(row.value || "").trim();
  if (!value) return false;
  const c = canonicalEmail(email);
  const domain = c.slice(c.lastIndexOf("@") + 1);
  if (row.type === "Domain" || !value.includes("@")) {
    return domainCovers(value.includes("@") ? value.slice(value.lastIndexOf("@") + 1) : value, domain);
  }
  return canonicalEmail(value) === c;
}

/* The first suppression covering `email`, or null. With orgId it checks that
 * organisation's list; without it, every list, which is what consent.js has
 * always done.
 *
 * SQL narrows the rows to domain rules plus addresses at the same domain
 * (case-insensitively, gmail and googlemail together), then rowCovers decides.
 * If the address has no domain at all it falls back to every row, so a
 * malformed address is checked against more rows, never fewer. */
function find(db, email, orgId) {
  if (!email) return null;
  const c = canonicalEmail(email);
  const at = c.lastIndexOf("@");
  const domain = at >= 0 ? c.slice(at + 1) : "";
  const domains = Object.keys(DOMAIN_ALIASES).filter((k) => DOMAIN_ALIASES[k] === domain).concat(domain);
  const orgSql = orgId ? "org_id = ? AND " : "";
  const args = orgId ? [orgId] : [];
  let rows;
  if (domain) {
    rows = db.prepare(
      "SELECT id, value, type FROM suppressions WHERE " + orgSql +
        "(type = 'Domain' OR instr(value, '@') = 0 OR lower(trim(substr(value, instr(value, '@') + 1))) IN (" +
        domains.map(() => "?").join(",") + "))"
    ).all(...args, ...domains);
  } else {
    rows = db.prepare("SELECT id, value, type FROM suppressions" + (orgId ? " WHERE org_id = ?" : "")).all(...args);
  }
  return rows.find((r) => rowCovers(r, email)) || null;
}

module.exports = { canonicalEmail, canonicalDomain, rowCovers, find };
