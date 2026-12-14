/* Per-account research memory (handoff Phase 3, item 4).
 *
 * Deep research used to start fresh on every call: the route stored each
 * report in research_reports, but nothing ever read them back. That cost a
 * model call and credits per click, and it threw away what earlier runs had
 * concluded about the account.
 *
 * This module is the read side. It never decides who may be contacted and
 * never touches sending; it only answers "what do we already know about this
 * company, and is it recent enough to reuse".
 */
"use strict";

const { id } = require("../data/db");

const DAY = 86400000;
// Firmographics and hiring signals move slowly, but a "why now" trigger goes
// stale within weeks. 30 days is the default; callers can force a refresh.
const DEFAULT_MAX_AGE_MS = 30 * DAY;

function parse(row) {
  if (!row) return null;
  let report = {};
  try { report = JSON.parse(row.report_json || "{}"); } catch (e) {}
  return {
    id: row.id, companyId: row.company_id, contactId: row.contact_id,
    source: row.source, createdAt: row.created_at, report,
  };
}

/* The most recent report for a company that is younger than maxAgeMs.
 * A report written for one contact is still valid company research, so the
 * contact is a preference, not a filter. */
function latest(db, companyId, opts) {
  const o = opts || {};
  const now = o.now || Date.now();
  const maxAge = o.maxAgeMs == null ? DEFAULT_MAX_AGE_MS : o.maxAgeMs;
  const rows = db
    .prepare("SELECT * FROM research_reports WHERE company_id=? AND created_at > ? ORDER BY created_at DESC LIMIT 20")
    .all(companyId, now - maxAge);
  if (!rows.length) return null;
  const forContact = o.contactId ? rows.find((r) => r.contact_id === o.contactId) : null;
  return parse(forContact || rows[0]);
}

function remember(db, companyId, contactId, report, opts) {
  const o = opts || {};
  const rid = id("rr");
  db.prepare("INSERT INTO research_reports (id,company_id,contact_id,report_json,source,created_at) VALUES (?,?,?,?,?,?)")
    .run(rid, companyId, contactId || null, JSON.stringify(report),
      (report && report._provider) || "deterministic", o.now || Date.now());
  return rid;
}

function history(db, companyId, limit) {
  return db
    .prepare("SELECT * FROM research_reports WHERE company_id=? ORDER BY created_at DESC LIMIT ?")
    .all(companyId, Math.min(limit || 20, 100))
    .map(parse);
}

/* The fields worth carrying into the next research run or into an email.
 * Deliberately qualitative only: firmographics come from the company row,
 * which is the source of record, not from a cached copy of it. */
function conclusions(entry) {
  if (!entry || !entry.report) return null;
  const r = entry.report;
  return {
    asOf: new Date(entry.createdAt).toISOString().slice(0, 10),
    overview: r.overview || null,
    whyNow: r.whyNow || null,
    productFit: r.productFit || null,
    painPoints: r.painPoints || [],
    angles: r.angles || [],
    recommendation: r.recommendation || null,
  };
}

module.exports = { latest, remember, history, conclusions, DEFAULT_MAX_AGE_MS };
