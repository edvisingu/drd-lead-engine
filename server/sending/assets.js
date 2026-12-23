/* Personalised asset pages: one reviewed page per contact, one link per email.
 *
 * What this is for: the research (docs/STUDENT-BUILD-REPORT.md) found that the
 * personalisation that survives deliverability and Canadian privacy law is a
 * plain-text email carrying ONE link on our own domain, to a page that holds
 * the rich part: a short brief written from the account's research, a
 * human-recorded segment video, and a booking link. No images in the email,
 * no tracking pixel, no third-party video player.
 *
 * The rules, each one load-bearing:
 *
 *   1. AN ASSET IS A DRAFT UNTIL A NAMED PERSON APPROVES IT. Generated copy is
 *      never shown to a prospect unreviewed. Editing an approved asset sends it
 *      back to draft.
 *
 *   2. {{asset_link}} RESOLVES ONLY FOR AN APPROVED, LIVE ASSET. Otherwise it is
 *      an unresolved merge field, which sequences.js already treats as a hard
 *      stop. So a template that uses it can only ever send LESS, never more.
 *
 *   3. THE PAGE RE-CHECKS ON EVERY LOAD. An unsubscribed, suppressed or
 *      consent-revoked contact gets a "gone" page, not their brief, and the
 *      opt-out on the page is the same org-wide unsubscribe as the email's.
 *
 *   4. VIDEO IS SELF-HOSTED AND HUMAN-RECORDED. Only https MP4/WebM files on an
 *      allowlisted host play, in a plain <video> element. No avatar, no voice
 *      clone, no embedded third-party player that sets its own cookies.
 *
 *   5. MINIMAL MEASUREMENT. A page-load count and a last-loaded time, nothing
 *      about the visitor. Link scanners load pages too, so this is an upper
 *      bound, never "they watched it".
 *
 * This module never sends anything and is not consulted by the sending gate.
 * It owns its table rather than adding one to db.js, which is frozen.
 */
"use strict";

const crypto = require("crypto");
const { id } = require("../data/db");

const DAY = 86400000;
const DEFAULT_TTL_DAYS = 90;
const STATUSES = ["draft", "approved", "revoked"];

const SCHEMA = `
CREATE TABLE IF NOT EXISTS personal_assets (
  id TEXT PRIMARY KEY, org_id TEXT NOT NULL, contact_id TEXT NOT NULL, brand_id TEXT,
  token TEXT NOT NULL UNIQUE, status TEXT NOT NULL DEFAULT 'draft',
  headline TEXT NOT NULL, brief TEXT NOT NULL,
  video_url TEXT, video_label TEXT, calendar_url TEXT,
  ai_assisted INTEGER NOT NULL DEFAULT 0, generator TEXT, inputs_json TEXT,
  research_id TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  approved_at INTEGER, approved_by TEXT,
  revoked_at INTEGER, revoke_reason TEXT,
  expires_at INTEGER, loads INTEGER NOT NULL DEFAULT 0, last_loaded_at INTEGER);
CREATE INDEX IF NOT EXISTS idx_pa_contact ON personal_assets(contact_id, brand_id, status);
`;

const ensured = new WeakSet();
function ensure(db) {
  if (ensured.has(db)) return;
  db.exec(SCHEMA);
  ensured.add(db);
}

function publicBase() {
  return String(process.env.DRD_PUBLIC_URL || "https://example.invalid").replace(/\/$/, "");
}

/* Hosts a video may be served from. The deployment's own public host is
 * always allowed; DRD_VIDEO_HOSTS adds more (comma-separated), e.g. a
 * storage bucket on a subdomain we control. */
function allowedVideoHosts() {
  const hosts = new Set();
  try { hosts.add(new URL(publicBase()).host); } catch (e) {}
  String(process.env.DRD_VIDEO_HOSTS || "").split(",").map((h) => h.trim().toLowerCase())
    .filter(Boolean).forEach((h) => hosts.add(h));
  return hosts;
}

function checkVideoUrl(url) {
  if (!url) return null;
  let u;
  try { u = new URL(url); } catch (e) { return "video_url is not a valid URL"; }
  if (u.protocol !== "https:") return "video_url must be https";
  if (!allowedVideoHosts().has(u.host.toLowerCase())) {
    return "video_url host " + u.host + " is not allowlisted (set DRD_VIDEO_HOSTS). Third-party " +
      "players set their own cookies and tie deliverability to someone else's domain.";
  }
  if (!/\.(mp4|webm)$/i.test(u.pathname)) return "video_url must point at an .mp4 or .webm file";
  return null;
}

function checkCalendarUrl(url) {
  if (!url) return null;
  try { if (new URL(url).protocol === "https:") return null; } catch (e) {}
  return "calendar_url must be an https URL";
}

/* Why this contact may not have a page right now, or null if they may. */
function blockedReason(db, orgId, contactId, brandId, at) {
  const consent = require("../compliance/consent.js");
  const elig = consent.eligibility(db, contactId, at || Date.now(), brandId);
  if (!elig.eligible) return elig.reason || "not_eligible";
  const c = db.prepare("SELECT email FROM contacts WHERE id=?").get(contactId);
  const sup = c && require("../compliance/suppression.js").find(db, c.email, orgId);
  return sup ? "suppressed" : null;
}

function validateFields(f) {
  const errors = [];
  if (!f.headline || !String(f.headline).trim()) errors.push("headline is required");
  if (!f.brief || !String(f.brief).trim()) errors.push("brief is required");
  if (String(f.brief || "").length > 4000) errors.push("brief is over 4000 characters; a page nobody reads helps nobody");
  // A placeholder that survived generation would be published verbatim.
  if (/\{\{|\}\}/.test(String(f.headline || "") + String(f.brief || ""))) {
    errors.push("headline or brief still contains a {{placeholder}}");
  }
  const v = checkVideoUrl(f.video_url); if (v) errors.push(v);
  const c = checkCalendarUrl(f.calendar_url); if (c) errors.push(c);
  return errors;
}

function row(db, assetId, orgId) {
  ensure(db);
  return db.prepare("SELECT * FROM personal_assets WHERE id=? AND org_id=?").get(assetId, orgId);
}

/* Create a draft. Refuses contacts who could not be emailed anyway, so the
 * review queue only ever holds work that could actually be used. */
function create(db, orgId, f, opts) {
  ensure(db);
  const o = opts || {};
  const at = o.now || Date.now();
  if (!f || !f.contact_id) return { ok: false, error: "contact_id_required" };
  // Consent and sender identity are both per brand, so the page must be too.
  if (!f.brand_id) return { ok: false, error: "brand_id_required" };
  const blocked = blockedReason(db, orgId, f.contact_id, f.brand_id, at);
  if (blocked) return { ok: false, error: "contact_not_eligible", reason: blocked };
  const errors = validateFields(f);
  if (errors.length) return { ok: false, error: "invalid_asset", errors };

  const aid = id("pa");
  const token = crypto.randomBytes(18).toString("base64url");
  const ttl = f.ttl_days == null ? DEFAULT_TTL_DAYS : Math.max(1, Math.min(365, Number(f.ttl_days)));
  db.prepare(
    "INSERT INTO personal_assets (id,org_id,contact_id,brand_id,token,status,headline,brief,video_url,video_label," +
      "calendar_url,ai_assisted,generator,inputs_json,research_id,created_at,updated_at,expires_at)" +
      " VALUES (?,?,?,?,?,'draft',?,?,?,?,?,?,?,?,?,?,?,?)"
  ).run(aid, orgId, f.contact_id, f.brand_id || null, token, String(f.headline).trim(), String(f.brief).trim(),
    f.video_url || null, f.video_label || null, f.calendar_url || null, f.ai_assisted ? 1 : 0,
    f.generator || null, f.inputs ? JSON.stringify(f.inputs) : null, f.research_id || null, at, at, at + ttl * DAY);
  audit(db, orgId, o.actor || "system", "asset.drafted", aid + " for " + f.contact_id, at);
  return { ok: true, id: aid, status: "draft" };
}

/* Edit. Any content change on an approved asset returns it to draft, because
 * what was approved is no longer what would be shown. */
function update(db, orgId, assetId, f, opts) {
  const o = opts || {};
  const at = o.now || Date.now();
  const cur = row(db, assetId, orgId);
  if (!cur) return { ok: false, error: "asset_not_found" };
  if (cur.status === "revoked") return { ok: false, error: "asset_revoked" };
  const next = {
    headline: f.headline !== undefined ? f.headline : cur.headline,
    brief: f.brief !== undefined ? f.brief : cur.brief,
    video_url: f.video_url !== undefined ? f.video_url : cur.video_url,
    video_label: f.video_label !== undefined ? f.video_label : cur.video_label,
    calendar_url: f.calendar_url !== undefined ? f.calendar_url : cur.calendar_url,
  };
  const errors = validateFields(next);
  if (errors.length) return { ok: false, error: "invalid_asset", errors };
  db.prepare(
    "UPDATE personal_assets SET headline=?,brief=?,video_url=?,video_label=?,calendar_url=?,status='draft'," +
      "approved_at=NULL,approved_by=NULL,updated_at=? WHERE id=?"
  ).run(String(next.headline).trim(), String(next.brief).trim(), next.video_url || null,
    next.video_label || null, next.calendar_url || null, at, assetId);
  audit(db, orgId, o.actor || "system", "asset.edited", assetId + (cur.status === "approved" ? " (back to draft)" : ""), at);
  return { ok: true, id: assetId, status: "draft" };
}

/* Approve. Needs the reviewer's name: "who looked at this before a prospect
 * saw it" must be answerable from the database. */
function approve(db, orgId, assetId, reviewer, opts) {
  const o = opts || {};
  const at = o.now || Date.now();
  const cur = row(db, assetId, orgId);
  if (!cur) return { ok: false, error: "asset_not_found" };
  if (cur.status !== "draft") return { ok: false, error: "not_a_draft", status: cur.status };
  if (!reviewer || !String(reviewer).trim()) return { ok: false, error: "reviewer_required" };
  const errors = validateFields(cur);
  if (errors.length) return { ok: false, error: "invalid_asset", errors };
  if (String(cur.brief || "").includes(WRITE_MARKER) || String(cur.headline || "").includes(WRITE_MARKER)) {
    return { ok: false, error: "unfinished_brief",
      message: "The brief still contains the WRITE THIS marker. Write it in your own words, then approve." };
  }
  const blocked = blockedReason(db, orgId, cur.contact_id, cur.brand_id, at);
  if (blocked) return { ok: false, error: "contact_not_eligible", reason: blocked };
  // One live page per contact and brand, so {{asset_link}} is unambiguous.
  db.prepare(
    "UPDATE personal_assets SET status='revoked', revoked_at=?, revoke_reason='superseded', updated_at=?" +
      " WHERE org_id=? AND contact_id=? AND IFNULL(brand_id,'')=IFNULL(?,'') AND status='approved'"
  ).run(at, at, orgId, cur.contact_id, cur.brand_id);
  db.prepare("UPDATE personal_assets SET status='approved', approved_at=?, approved_by=?, updated_at=? WHERE id=?")
    .run(at, String(reviewer).trim(), at, assetId);
  audit(db, orgId, String(reviewer).trim(), "asset.approved", assetId, at);
  return { ok: true, id: assetId, status: "approved" };
}

function revoke(db, orgId, assetId, reason, opts) {
  const o = opts || {};
  const at = o.now || Date.now();
  const cur = row(db, assetId, orgId);
  if (!cur) return { ok: false, error: "asset_not_found" };
  db.prepare("UPDATE personal_assets SET status='revoked', revoked_at=?, revoke_reason=?, updated_at=? WHERE id=?")
    .run(at, reason || "revoked", at, assetId);
  audit(db, orgId, o.actor || "system", "asset.revoked", assetId + ": " + (reason || "revoked"), at);
  return { ok: true, id: assetId, status: "revoked" };
}

function live(db, a, at) {
  return a && a.status === "approved" && (!a.expires_at || a.expires_at > at);
}

/* The URL for {{asset_link}}, or undefined. Undefined is the point: the
 * template renderer then refuses to send rather than sending without it. */
function linkFor(db, orgId, contactId, brandId, at) {
  ensure(db);
  const now = at || Date.now();
  // orgId may be null when called from template rendering, which only knows
  // the contact; the asset row carries its own org.
  const a = db.prepare(
    "SELECT * FROM personal_assets WHERE (? IS NULL OR org_id=?) AND contact_id=? AND IFNULL(brand_id,'')=IFNULL(?,'')" +
      " AND status='approved' ORDER BY approved_at DESC LIMIT 1"
  ).get(orgId || null, orgId || null, contactId, brandId || null);
  if (!live(db, a, now)) return undefined;
  if (blockedReason(db, a.org_id, contactId, brandId, now)) return undefined;
  return publicBase() + "/p/" + a.token;
}

/* For the authenticated review list only; the public page never calls this.
 *
 * A draft's reviewer_notes were returned once by POST and then lost, because
 * the screen reloads the list (roadmap item 12). They are recomputed here from
 * the research the draft was built from, so they need no column in db.js
 * (frozen). Approved and revoked pages carry none: the review is over. */
function list(db, orgId, filter) {
  ensure(db);
  const f = filter || {};
  const where = ["a.org_id=?"], args = [orgId];
  if (f.status && STATUSES.includes(f.status)) { where.push("a.status=?"); args.push(f.status); }
  if (f.contactId) { where.push("a.contact_id=?"); args.push(f.contactId); }
  // research_id can come from the client (POST with headline and brief), so
  // a report is only shown on a draft for a contact at the report's company
  // (review of e49ef65).
  const report = db.prepare("SELECT r.report_json FROM research_reports r JOIN contacts c ON c.company_id = r.company_id" +
    " WHERE r.id=? AND c.id=?");
  return db.prepare(
    "SELECT a.*, c.name contact_name, c.email contact_email FROM personal_assets a" +
      " LEFT JOIN contacts c ON c.id=a.contact_id WHERE " + where.join(" AND ") +
      " ORDER BY a.updated_at DESC LIMIT 200"
  ).all(...args).map((a) => {
    const out = publicShape(a);
    if (a.status === "draft" && a.research_id) {
      const rr = report.get(a.research_id, a.contact_id);
      if (rr) {
        let r = null;
        try { r = JSON.parse(rr.report_json || "{}"); } catch (e) {}
        if (r) out.reviewer_notes = reviewerNotes(r);
      }
    }
    return out;
  });
}

function publicShape(a) {
  return {
    id: a.id, contact_id: a.contact_id, contact_name: a.contact_name, contact_email: a.contact_email,
    brand_id: a.brand_id, status: a.status, headline: a.headline, brief: a.brief,
    video_url: a.video_url, video_label: a.video_label, calendar_url: a.calendar_url,
    ai_assisted: !!a.ai_assisted, generator: a.generator, research_id: a.research_id,
    created_at: a.created_at, updated_at: a.updated_at, approved_at: a.approved_at,
    approved_by: a.approved_by, revoked_at: a.revoked_at, revoke_reason: a.revoke_reason,
    expires_at: a.expires_at, page_loads_upper_bound: a.loads, last_loaded_at: a.last_loaded_at,
  };
}

/* Draft copy from the account's remembered research. Deterministic, so it
 * works with no API key; the brief is labelled AI-assisted whenever the
 * research behind it came from a model. A human still approves it. */
/* The marker a drafted brief carries until a person writes it. approve()
 * refuses any brief that still contains it. */
const WRITE_MARKER = "[WRITE THIS:";

/* A starting point for the reviewer, not text for the prospect.
 *
 * The research report (whyNow, angles, productFit) is written for the seller:
 * "Treat as a nurture-tier account rather than a priority send.", "reference
 * an integration-friendly rollout". It used to be pasted straight into the
 * page, and the page could be approved unchanged (AI audit AI-4). Now the
 * brief is a greeting plus a WRITE THIS marker that blocks approval, and the
 * research comes back separately as reviewer_notes, never on the page. */
function draftFromResearch(company, contact, research, brand) {
  const r = (research && research.report) || {};
  const first = String((contact && contact.name) || "").trim().split(/\s+/)[0] || "there";
  const org = company ? company.name : "your organisation";
  const lines = [
    "Hi " + first + ",",
    "",
    "I put this page together for " + org + " rather than sending a generic deck.",
    "",
    WRITE_MARKER + " two or three sentences, in your own words, on what you could do for " + org +
      ". State only facts you could show " + first + " a source for. The research notes are for you, " +
      "not for this page.]",
  ];
  return {
    headline: "A short note for " + (company ? company.name : first) + (brand && brand.name ? " from " + brand.name : ""),
    brief: lines.join("\n"),
    reviewer_notes: reviewerNotes(r),
    ai_assisted: research ? research.source === "claude" : false,
    generator: "draftFromResearch" + (research ? ":" + research.source : ""),
    research_id: research ? research.id : null,
  };
}

/* The seller-facing part of a research report, for the reviewer only. */
function reviewerNotes(r) {
  return {
    whyNow: r.whyNow || null,
    angles: (Array.isArray(r.angles) ? r.angles : []).slice(0, 5),
    productFit: r.productFit || null,
    warning: "Internal research for the reviewer. Verify every claim; none of this is shown to the prospect.",
  };
}

function audit(db, orgId, actor, action, detail, at) {
  db.prepare("INSERT INTO audit_logs (id,org_id,actor,action,detail,at) VALUES (?,?,?,?,?,?)")
    .run(id("au"), orgId, actor, action, detail, at);
}

/* ------------------------------------------------------------ the page */

const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g,
  (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/* Response headers for the public page. The CSP permits media only from the
 * allowlisted hosts and no script at all, so a brief cannot carry one. */
function pageHeaders() {
  const media = ["'self'"].concat([...allowedVideoHosts()].map((h) => "https://" + h)).join(" ");
  return {
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; media-src " + media +
      "; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    "referrer-policy": "no-referrer",
    "x-robots-tag": "noindex, nofollow",
  };
}

function shell(title, inner) {
  return "<!doctype html><html lang=en><meta charset=utf-8>" +
    "<meta name=viewport content='width=device-width,initial-scale=1'>" +
    "<meta name=robots content='noindex,nofollow'><title>" + esc(title) + "</title><style>" +
    "body{font:16px/1.65 system-ui,-apple-system,sans-serif;margin:0;background:#0A1628;color:#F4F6FA}" +
    "main{max-width:40rem;margin:0 auto;padding:2.5rem 1.25rem}h1{font-size:1.5rem;line-height:1.3;margin:0 0 1.25rem}" +
    ".brief{white-space:pre-wrap;color:#D9DFEA}video{width:100%;border-radius:10px;margin:1.5rem 0 .25rem;background:#000}" +
    ".cap{font-size:.8rem;color:#8E9AB0}.btn{display:inline-block;font-weight:600;background:#C9A84C;color:#0A1628;" +
    "text-decoration:none;border-radius:8px;padding:.8rem 1.4rem;margin:1.5rem 0}" +
    ".ai{font-size:.8rem;color:#C9A84C;border:1px solid #C9A84C55;border-radius:6px;padding:.4rem .7rem;display:inline-block;margin-bottom:1rem}" +
    "footer{margin-top:2.5rem;padding-top:1rem;border-top:1px solid #23314A;font-size:.8rem;color:#8E9AB0}" +
    "footer a{color:#AEB8C9}</style><main>" + inner + "</main></html>";
}

function gonePage() {
  return shell("This page is no longer available",
    "<h1>This page is no longer available</h1><p class=brief>It may have expired or been withdrawn. " +
    "Nothing further is needed.</p>");
}

/* Render the public page for a token. Returns {status, html, headers}.
 * Counts a load only when the page is actually shown. */
function page(db, token, opts) {
  ensure(db);
  const at = (opts && opts.now) || Date.now();
  const a = db.prepare("SELECT * FROM personal_assets WHERE token=?").get(String(token || ""));
  if (!a) return { status: 404, html: gonePage(), headers: pageHeaders() };
  if (!live(db, a, at) || blockedReason(db, a.org_id, a.contact_id, a.brand_id, at)) {
    return { status: 410, html: gonePage(), headers: pageHeaders() };
  }
  const sending = require("./sending.js");
  const org = db.prepare("SELECT * FROM organizations WHERE id=?").get(a.org_id) || {};
  const f = sending.footer(org, publicBase() + "/u/" + sending.unsubToken(db, a.org_id, a.contact_id),
    sending.brandLegalName(db, a.org_id, a.brand_id));
  // Identification is not optional here either. A page that cannot say who
  // sent it is not shown.
  if (!f.ok) return { status: 503, html: gonePage(), headers: pageHeaders() };

  db.prepare("UPDATE personal_assets SET loads=loads+1, last_loaded_at=? WHERE id=?").run(at, a.id);

  const id_lines = f.text.split("\n").filter((l) => l && l !== "--" && !/unsubscribe|That link asks/i.test(l));
  const inner =
    (a.ai_assisted ? "<div class=ai>Written with AI assistance from public information about your " +
      "organisation, and reviewed by a person before it was published.</div>" : "") +
    "<h1>" + esc(a.headline) + "</h1>" +
    "<div class=brief>" + esc(a.brief) + "</div>" +
    (a.video_url ? "<video controls preload=none playsinline src=\"" + esc(a.video_url) + "\"></video>" +
      "<div class=cap>" + esc(a.video_label || "A short recorded video") + "</div>" : "") +
    (a.calendar_url ? "<a class=btn href=\"" + esc(a.calendar_url) + "\" rel=\"noopener noreferrer\">Pick a time to talk</a>" : "") +
    "<footer>" + id_lines.map(esc).join("<br>") +
    "<br><br><a href=\"" + esc(f.unsubUrl) + "\">Stop hearing from us</a>: one click, removed from every list we operate." +
    "<br>This page shows a short note prepared for you. We record that it was opened and when, nothing else.</footer>";
  return { status: 200, html: shell(a.headline, inner), headers: pageHeaders() };
}

module.exports = {
  ensure, create, update, approve, revoke, linkFor, list, page, draftFromResearch,
  checkVideoUrl, allowedVideoHosts, blockedReason, DEFAULT_TTL_DAYS, SCHEMA,
};
