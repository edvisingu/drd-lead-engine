/* compliance routes: Suppressions, the go-live gate (readiness, arming, identity, clearance, consent) and import.
 *
 * Moved verbatim out of server/api/server.js. register(R, h) is called by
 * create() in the original order (the first matching route wins). h
 * carries the shared helpers; a missing one fails at startup, not on the
 * first request that happens to need it.
 */
"use strict";

const NEEDS = ["crypto", "fs", "path", "URL", "open", "id", "consent", "sending", "importer", "readiness", "runner", "replies", "sequences", "calendar", "hashToken", "DATA", "ENGINE", "AI", "memory", "assets", "ROOT", "isLoopback", "PUBLIC", "ADMIN_PASSWORD", "SESSION_SECRET", "SESSION_TTL_MS", "COOKIE", "sessions", "readCookie", "isSecureReq", "passwordMatches", "LOGIN_LIMIT", "db", "log", "opts", "J", "parseJSON", "hydrateCompany", "hydrateContact", "getCompany", "getContact", "audit", "meter", "isSuppressed", "EVENTS", "fireWebhook"];

module.exports = function register(R, h) {
  for (const k of NEEDS) if (!(k in h)) throw new Error("routes/compliance.js: missing helper " + k);
  const { crypto, fs, path, URL, open, id, consent, sending, importer, readiness, runner, replies, sequences, calendar, hashToken, DATA, ENGINE, AI, memory, assets, ROOT, isLoopback, PUBLIC, ADMIN_PASSWORD, SESSION_SECRET, SESSION_TTL_MS, COOKIE, sessions, readCookie, isSecureReq, passwordMatches, LOGIN_LIMIT, db, log, opts, J, parseJSON, hydrateCompany, hydrateContact, getCompany, getContact, audit, meter, isSuppressed, EVENTS, fireWebhook } = h;

  // ---- suppression -------------------------------------------------------
  R("GET", /^\/v1\/suppressions$/, (ctx) => ({ status: 200, body: {
    data: db.prepare("SELECT * FROM suppressions WHERE org_id=? ORDER BY created_at DESC").all(ctx.org.id) } }));

  R("POST", /^\/v1\/suppressions$/, (ctx) => {
    if (!ctx.body.value || typeof ctx.body.value !== "string") return { status: 400, body: { error: "missing_value" } };
    /* Suppression matching now ignores case, +tags and dots (suppression.js,
     * issue #10), but it used to compare exact strings: "  Jane@Club.ca " returned
     * 201 and then matched nobody (IND-8). Store the trimmed, lowercased value, plus the
     * exact stored address of any contact that matches it ignoring case, so
     * this only ever suppresses more. Scope is always Global: the database
     * refuses any other, which used to surface as a false "already
     * suppressed". */
    // Also unwrap the shapes people paste (FIX-9): "mailto:a@b", "Name <a@b>",
    // and "@domain" for a whole domain. They were stored verbatim and matched nobody.
    let value = ctx.body.value.trim().toLowerCase();
    const angled = /<([^<>\s]+@[^<>\s]+)>/.exec(value);
    if (angled) value = angled[1];
    value = value.replace(/^mailto:/, "").replace(/^@/, "").trim();
    if (!value) return { status: 400, body: { error: "missing_value" } };
    const type = value.includes("@") ? "Person" : "Domain";
    const values = [value];
    if (type === "Person") {
      for (const c of db.prepare("SELECT DISTINCT email FROM contacts WHERE lower(trim(email))=?").all(value)) {
        if (c.email && !values.includes(c.email)) values.push(c.email);
      }
    }
    let sid = null, added = 0;
    for (const v of values) {
      const rowId = id("sup");
      try {
        db.prepare("INSERT INTO suppressions (id,org_id,type,value,reason,scope,created_at) VALUES (?,?,?,?,?,'Global',?)")
          .run(rowId, ctx.org.id, type, v, ctx.body.reason || "Manual entry", Date.now());
        added++; if (!sid) sid = rowId;
      } catch (e) {
        if (!/UNIQUE/i.test(String(e && e.message))) throw e;
      }
    }
    if (!added) return { status: 409, body: { error: "already_suppressed" } };
    audit(ctx.org.id, ctx.actor, "suppression.added", values.join(", "));
    return { status: 201, body: { id: sid, value } };
  });

  R("DELETE", /^\/v1\/suppressions\/([\w-]+)$/, (ctx, m) => {
    const r = db.prepare("SELECT * FROM suppressions WHERE id=? AND org_id=?").get(m[1], ctx.org.id);
    if (!r) return { status: 404, body: { error: "suppression_not_found" } };
    // A recipient's own withdrawal (unsubscribe link, opt-out in a reply, hard
    // bounce, complaint) is not the operator's to undo with one call. Only
    // manual entries can be removed here.
    if (r.honored_at || /unsubscri|opt-?out|negative reply|bounce|complaint/i.test(r.reason || "")) {
      return { status: 403, body: { error: "recipient_opt_out",
        message: "This suppression came from the recipient (" + (r.reason || "opt-out") + ") and cannot be removed here." } };
    }
    db.prepare("DELETE FROM suppressions WHERE id=?").run(m[1]);
    audit(ctx.org.id, ctx.actor, "suppression.removed", r.value);
    return { status: 200, body: { deleted: m[1] } };
  });

  // ---- go-live: readiness, arming, consent, import, unsubscribe ----------
  // Grouped together because they are one concern: turning a demo into a
  // system that may contact real people. See docs/GO-LIVE.md.

  R("GET", /^\/v1\/readiness$/, async (ctx) => ({
    status: 200, body: await readiness.evaluate(db, ctx.org.id, { skipDns: ctx.query.get("skip_dns") === "1" }) }));

  R("POST", /^\/v1\/readiness\/arm$/, async (ctx) => {
    const on = ctx.body && ctx.body.armed === true;
    const r = await readiness.arm(db, ctx.org.id, on, ctx.actor, { skipDns: ctx.body && ctx.body.skip_dns });
    return { status: r.ok ? 200 : 409, body: r };
  });

  // Audit record of a decision taken outside this system. The system cannot
  // grant itself clearance; this only records who did and when.
  R("POST", /^\/v1\/clearance$/, (ctx) => {
    const b = ctx.body || {};
    if (!b.subject || !b.granted_by) {
      return { status: 400, body: { error: "missing_fields",
        message: "subject and granted_by are required: what was cleared, and by whom." } };
    }
    const cid = id("cl");
    db.prepare("INSERT INTO clearances (id,org_id,subject,granted_by,recorded_by,note,at) VALUES (?,?,?,?,?,?,?)")
      .run(cid, ctx.org.id, b.subject, b.granted_by, ctx.actor, b.note || null, b.at || Date.now());
    audit(ctx.org.id, ctx.actor, "clearance.recorded", b.subject + " by " + b.granted_by);
    return { status: 201, body: { id: cid } };
  });

  R("GET", /^\/v1\/clearance$/, (ctx) => ({ status: 200, body: {
    data: db.prepare("SELECT * FROM clearances WHERE org_id=? ORDER BY at DESC").all(ctx.org.id) } }));

  R("GET", /^\/v1\/consent\/bases$/, () => ({ status: 200, body: { data: consent.basisList() } }));

  R("GET", /^\/v1\/consent\/coverage$/, (ctx) => ({
    status: 200, body: { data: consent.coverage(db, ctx.org.id) } }));

  R("GET", /^\/v1\/contacts\/([\w-]+)\/consent$/, (ctx, m) => ({ status: 200, body: {
    data: db.prepare("SELECT * FROM consents WHERE contact_id=? AND org_id=? ORDER BY captured_at DESC")
      .all(m[1], ctx.org.id),
    eligibility: consent.eligibility(db, m[1], Date.now(), ctx.query.get("brand_id")) } }));

  R("POST", /^\/v1\/contacts\/([\w-]+)\/consent$/, (ctx, m) => {
    const b = Object.assign({}, ctx.body, { captured_by: ctx.actor });
    const v = consent.validate(b);
    if (!v.ok) return { status: 400, body: { error: "consent_invalid", errors: v.errors } };
    const contact = db.prepare("SELECT id, origin FROM contacts WHERE id=?").get(m[1]);
    if (!contact) return { status: 404, body: { error: "contact_not_found" } };
    const cid = id("cs");
    db.prepare("INSERT INTO consents (id,contact_id,org_id,brand_id,basis,source_url,source_note,evidence_ref," +
      "role_relevance,anti_solicitation_checked,captured_at,captured_by,expires_at,created_at)" +
      " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .run(cid, m[1], ctx.org.id, b.brand_id || null, b.basis, b.source_url || null, b.source_note || null,
        b.evidence_ref || null, b.role_relevance || null, b.anti_solicitation_checked ? 1 : 0,
        Number(b.captured_at), ctx.actor, consent.expiryFor(b.basis, Number(b.captured_at)), Date.now());
    audit(ctx.org.id, ctx.actor, "consent.recorded", m[1] + " " + b.basis);
    return { status: 201, body: { id: cid } };
  });

  R("GET", /^\/v1\/import\/template$/, () => ({
    status: 200, body: { columns: importer.COLUMNS, required: importer.REQUIRED, csv: importer.template() } }));

  R("POST", /^\/v1\/import$/, async (ctx) => {
    const csv = ctx.body && (ctx.body.csv || ctx.body.text);
    if (!csv) return { status: 400, body: { error: "missing_csv",
      message: "Post {csv: \"...\"}. GET /v1/import/template for the required columns." } };
    const r = await importer.importCsv(db, ctx.org.id, csv, {
      actor: ctx.actor, filename: (ctx.body && ctx.body.filename) || null,
      skipMx: !!(ctx.body && ctx.body.skip_mx), skipVerify: !!(ctx.body && ctx.body.skip_verify) });
    return { status: r.ok ? 201 : 400, body: r };
  });

  R("GET", /^\/v1\/imports$/, (ctx) => ({ status: 200, body: {
    data: db.prepare("SELECT id,filename,rows_total,rows_accepted,rows_rejected,created_at FROM imports WHERE org_id=? ORDER BY created_at DESC LIMIT 50").all(ctx.org.id) } }));

  R("GET", /^\/v1\/imports\/([\w-]+)$/, (ctx, m) => {
    const r = db.prepare("SELECT * FROM imports WHERE id=? AND org_id=?").get(m[1], ctx.org.id);
    if (!r) return { status: 404, body: { error: "import_not_found" } };
    return { status: 200, body: { data: Object.assign({}, r, { report: JSON.parse(r.report_json || "{}") }) } };
  });

  R("GET", /^\/v1\/mailboxes$/, (ctx) => ({ status: 200, body: {
    data: db.prepare("SELECT id,address,display_name,provider,daily_cap,min_gap_seconds,timezone,status,pause_reason,created_at FROM mailboxes WHERE org_id=? ORDER BY created_at").all(ctx.org.id)
      .map((mb) => Object.assign(mb, { sent_today: sending.countSentToday(db, mb.id), rates: sending.rates(db, mb.id) })) } }));

  R("POST", /^\/v1\/mailboxes$/, (ctx) => {
    const b = ctx.body || {};
    if (!b.address) return { status: 400, body: { error: "missing_address" } };
    // Validate at the boundary. A string daily_cap became NaN and "used >= NaN"
    // is false, i.e. no cap (IND-10); any credential_env name was read and sent
    // to Google (SEC-6); an unknown provider silently could not send.
    const bad = (error, message) => ({ status: 400, body: { error, message } });
    const PROVIDERS = ["dryrun", "gmail-draft", "gmail-send"];
    if (b.provider != null && !PROVIDERS.includes(b.provider)) return bad("invalid_provider", "provider must be one of " + PROVIDERS.join(", "));
    if (b.credential_env != null && !require("../../sending/transports/gmail.js").isAllowedCredentialEnv(b.credential_env)) {
      return bad("invalid_credential_env", require("../../sending/transports/gmail.js").CREDENTIAL_ENV_RULE);
    }
    if (b.daily_cap != null && !(Number.isInteger(b.daily_cap) && b.daily_cap >= 1 && b.daily_cap <= 2000)) return bad("invalid_daily_cap", "daily_cap must be a whole number from 1 to 2000");
    if (b.min_gap_seconds != null && !(Number.isInteger(b.min_gap_seconds) && b.min_gap_seconds >= 0 && b.min_gap_seconds <= 86400)) return bad("invalid_min_gap_seconds", "min_gap_seconds must be a whole number from 0 to 86400");
    if (b.status != null && !["Disabled", "Active", "Paused"].includes(b.status)) return bad("invalid_status", "status must be Disabled, Active or Paused");
    // Arming verified the mailboxes that existed then. One added Active
    // afterwards would send from a domain the readiness checks never saw.
    if (b.status === "Active" && ctx.org.send_armed) return { status: 409, body: { error: "disarm_first",
      message: "Sending is armed. Disarm, add the mailbox, then re-arm so the readiness checks cover it." } };
    if (b.timezone != null) {
      try { new Intl.DateTimeFormat("en-US", { timeZone: String(b.timezone) }); }
      catch (e) { return bad("invalid_timezone", "timezone must be an IANA name such as America/Toronto"); }
    }
    const mid = id("mb");
    try {
      db.prepare("INSERT INTO mailboxes (id,org_id,address,display_name,provider,credential_env,daily_cap,min_gap_seconds,timezone,status,created_at)" +
        " VALUES (?,?,?,?,?,?,?,?,?,?,?)")
        // `== null`, not `||`: 0 is a valid minimum gap and must not become 180.
        .run(mid, ctx.org.id, b.address, b.display_name || null, b.provider || "dryrun",
          b.credential_env || null, b.daily_cap == null ? 20 : b.daily_cap, b.min_gap_seconds == null ? 180 : b.min_gap_seconds,
          b.timezone || "UTC", b.status || "Disabled", Date.now());
    } catch (e) { return { status: 409, body: { error: "mailbox_exists" } }; }
    audit(ctx.org.id, ctx.actor, "mailbox.added", b.address);
    // A new Gmail mailbox gets its reply poll now, not at the next restart.
    replies.ensurePolling(db, runner, { orgId: ctx.org.id });
    return { status: 201, body: { id: mid } };
  });

  R("GET", /^\/v1\/alerts$/, (ctx) => ({ status: 200, body: { data: sending.openAlerts(db, ctx.org.id) } }));

  R("POST", /^\/v1\/alerts\/([\w-]+)\/ack$/, (ctx, m) => {
    const r = db.prepare("SELECT * FROM alerts WHERE id=? AND org_id=?").get(m[1], ctx.org.id);
    if (!r) return { status: 404, body: { error: "alert_not_found" } };
    db.prepare("UPDATE alerts SET state='ACK' WHERE id=?").run(m[1]);
    return { status: 200, body: { id: m[1], state: "ACK" } };
  });

  /* Resolve an alert (approved change A3). Nothing ever wrote RESOLVED, and
   * readiness counts every critical alert that is not RESOLVED, so a single
   * critical alert (say a send_needs_review after an ambiguous attempt)
   * blocked arming forever. A person must give a reason; it is audited. If the
   * problem recurs, raise() reopens the alert. */
  R("POST", /^\/v1\/alerts\/([\w-]+)\/resolve$/, (ctx, m) => {
    const r = db.prepare("SELECT * FROM alerts WHERE id=? AND org_id=?").get(m[1], ctx.org.id);
    if (!r) return { status: 404, body: { error: "alert_not_found" } };
    const reason = String((ctx.body && ctx.body.reason) || "").trim();
    if (reason.length < 5) {
      return { status: 400, body: { error: "reason_required", message: "Say what was checked or fixed before resolving." } };
    }
    db.prepare("UPDATE alerts SET state='RESOLVED' WHERE id=?").run(m[1]);
    audit(ctx.org.id, ctx.actor, "alert.resolved", r.kind + "/" + r.subject + ": " + reason.slice(0, 500));
    return { status: 200, body: { id: m[1], state: "RESOLVED" } };
  });

  R("GET", /^\/v1\/sends\/skip-report$/, (ctx) => ({ status: 200, body: {
    data: sending.skipReport(db, ctx.org.id, ctx.query.get("since") ? Number(ctx.query.get("since")) : undefined) } }));
};
