/* core routes: Authentication, workspace, projects, contacts and companies.
 *
 * Moved verbatim out of server/api/server.js. register(R, h) is called by
 * create() in the original order (the first matching route wins). h
 * carries the shared helpers; a missing one fails at startup, not on the
 * first request that happens to need it.
 */
"use strict";

const NEEDS = ["crypto", "fs", "path", "URL", "open", "id", "consent", "sending", "importer", "readiness", "runner", "replies", "sequences", "calendar", "hashToken", "DATA", "ENGINE", "AI", "memory", "assets", "ROOT", "isLoopback", "PUBLIC", "ADMIN_PASSWORD", "SESSION_SECRET", "SESSION_TTL_MS", "COOKIE", "sessions", "readCookie", "isSecureReq", "passwordMatches", "LOGIN_LIMIT", "db", "log", "opts", "J", "parseJSON", "hydrateCompany", "hydrateContact", "getCompany", "getContact", "audit", "meter", "isSuppressed", "EVENTS", "fireWebhook"];

module.exports = function register(R, h) {
  for (const k of NEEDS) if (!(k in h)) throw new Error("routes/core.js: missing helper " + k);
  const { crypto, fs, path, URL, open, id, consent, sending, importer, readiness, runner, replies, sequences, calendar, hashToken, DATA, ENGINE, AI, memory, assets, ROOT, isLoopback, PUBLIC, ADMIN_PASSWORD, SESSION_SECRET, SESSION_TTL_MS, COOKIE, sessions, readCookie, isSecureReq, passwordMatches, LOGIN_LIMIT, db, log, opts, J, parseJSON, hydrateCompany, hydrateContact, getCompany, getContact, audit, meter, isSuppressed, EVENTS, fireWebhook } = h;

  const loginFails = { byClient: new Map(), global: [] };
  // Tests pass loginLimit to reach the global limit from one address.
  const LIM = Object.assign({}, LOGIN_LIMIT, opts.loginLimit || {});
  const recent = (list, now) => list.filter((t) => now - t < LIM.windowMs);
  R("POST", /^\/v1\/auth\/login$/, (ctx) => {
    if (!ADMIN_PASSWORD) return { status: 503, body: { error: "login_disabled", message: "No admin password configured on this server." } };
    const now = Date.now();
    // Behind a proxy (Fly, Caddy, cloudflared) every request has the proxy's
    // address, so one attacker locked everyone out (SEC-7). When the operator
    // names the header that proxy sets (fly-client-ip, cf-connecting-ip, ...),
    // key the budget on it. Only then: when the app is reachable directly, the
    // header is client-controlled and would buy unlimited guesses.
    const proxyHeader = String(process.env.DRD_TRUSTED_PROXY_HEADER || "").toLowerCase().trim();
    const fromProxy = proxyHeader ? String(ctx.req.headers[proxyHeader] || "").split(",")[0].trim() : "";
    const client = fromProxy || (ctx.req.socket && ctx.req.socket.remoteAddress) || "unknown";
    const mine = recent(loginFails.byClient.get(client) || [], now);
    loginFails.global = recent(loginFails.global, now);
    if (mine.length >= LIM.perClient || loginFails.global.length >= LIM.global) {
      const oldest = Math.min(...(mine.length >= LIM.perClient ? mine : loginFails.global));
      const retryMs = Math.max(1000, LIM.windowMs - (now - oldest));
      return { status: 429, body: { error: "too_many_attempts", retry_after_ms: retryMs,
        message: "Too many failed sign-in attempts. Try again later." },
        headers: { "retry-after": String(Math.ceil(retryMs / 1000)) } };
    }
    if (!passwordMatches(ctx.body && ctx.body.password)) {
      mine.push(now); loginFails.byClient.set(client, mine); loginFails.global.push(now);
      return { status: 401, body: { error: "invalid_password" } };
    }
    loginFails.byClient.delete(client);
    const expires = Date.now() + SESSION_TTL_MS;
    const flags = ["HttpOnly", "Path=/", "SameSite=Lax", "Max-Age=" + Math.floor(SESSION_TTL_MS / 1000)];
    if (isSecureReq(ctx.req) || PUBLIC) flags.push("Secure");
    return { status: 200, body: { ok: true, expires },
      headers: { "set-cookie": COOKIE + "=" + encodeURIComponent(sessions.sign(SESSION_SECRET, expires)) + "; " + flags.join("; ") } };
  }, true);

  R("POST", /^\/v1\/auth\/logout$/, (ctx) => {
    // End the session on the server too, so a copied cookie stops working.
    sessions.revoke(db, SESSION_SECRET, readCookie(ctx.req, COOKIE));
    return { status: 200, body: { ok: true },
      headers: { "set-cookie": COOKIE + "=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0" } };
  }, true);

  R("GET", /^\/v1\/auth\/me$/, (ctx) => ({ status: 200, body: {
    authenticated: !!ctx.org, login_required: !!ADMIN_PASSWORD } }), true);

  R("GET", /^\/v1\/health$/, () => ({ status: 200, body: { ok: true, provider: AI.provider(), model: AI.model } }), true);

  R("GET", /^\/v1\/projects$/, (ctx) => ({ status: 200, body: {
    data: db.prepare("SELECT * FROM projects WHERE org_id=?").all(ctx.org.id).map((p) => ({
      id: p.id, name: p.name, website: p.website, autopilot: !!p.autopilot, profile: parseJSON(p.profile_json, {}) })) } }));

  R("PATCH", /^\/v1\/autopilot$/, (ctx) => {
    const on = ctx.body.autopilot ? 1 : 0;
    db.prepare("UPDATE organizations SET autopilot=? WHERE id=?").run(on, ctx.org.id);
    audit(ctx.org.id, ctx.actor, "autopilot." + (on ? "enabled" : "disabled"), "");
    return { status: 200, body: { autopilot: !!on } };
  });

  /* Sender identity.
   *
   * CASL requires every commercial message to say who sent it, give a
   * mailing address, and offer contact details valid for at least 60 days.
   * sending.footer() refuses to build without them and the readiness gate
   * blocks arming, but until now nothing could actually SET them: the
   * columns existed and no route wrote to them.
   *
   * These strings are rendered into the footer of every message, so they are
   * sanitised rather than trusted. A newline in a legal name would silently
   * restructure the footer of real mail.
   */
  const CLEAN = (v, max) => String(v == null ? "" : v)
    // Control characters, CR and LF included. A footer is line-structured.
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);

  R("GET", /^\/v1\/org$/, (ctx) => {
    const o = db.prepare("SELECT * FROM organizations WHERE id=?").get(ctx.org.id);
    const f = sending.footer(o, "https://example.invalid/u/probe");
    return { status: 200, body: {
      id: o.id, name: o.name,
      legal_name: o.legal_name || null,
      mailing_address: o.mailing_address || null,
      contact_email: o.contact_email || null,
      contact_phone: o.contact_phone || null,
      identification_complete: f.ok,
      missing: f.ok ? [] : f.missing,
    } };
  });

  R("PATCH", /^\/v1\/org$/, (ctx) => {
    const b = ctx.body || {};
    const sets = [], vals = [], changed = [];

    if ("legal_name" in b) {
      const v = CLEAN(b.legal_name, 200);
      if (!v) return { status: 400, body: { error: "legal_name_empty",
        detail: "A legal name is required in every commercial message. Send a non-empty value." } };
      sets.push("legal_name=?"); vals.push(v); changed.push("legal_name");
    }
    if ("mailing_address" in b) {
      const v = CLEAN(b.mailing_address, 300);
      if (!v) return { status: 400, body: { error: "mailing_address_empty",
        detail: "A mailing address is required and must be a real address where mail is received." } };
      sets.push("mailing_address=?"); vals.push(v); changed.push("mailing_address");
    }
    if ("contact_email" in b) {
      const v = CLEAN(b.contact_email, 254);
      // Empty is allowed: an org may identify by phone instead. Garbage is not.
      if (v && !importer.EMAIL_RE.test(v)) {
        return { status: 400, body: { error: "contact_email_invalid", detail: v } };
      }
      sets.push("contact_email=?"); vals.push(v || null); changed.push("contact_email");
    }
    if ("contact_phone" in b) {
      const v = CLEAN(b.contact_phone, 40);
      if (v && !/[0-9]/.test(v)) {
        return { status: 400, body: { error: "contact_phone_invalid", detail: v } };
      }
      sets.push("contact_phone=?"); vals.push(v || null); changed.push("contact_phone");
    }

    if (!sets.length) return { status: 400, body: { error: "nothing_to_update",
      detail: "Send at least one of legal_name, mailing_address, contact_email, contact_phone." } };

    vals.push(ctx.org.id);
    db.prepare("UPDATE organizations SET " + sets.join(", ") + " WHERE id=?").run(...vals);
    audit(ctx.org.id, ctx.actor, "org.identity_updated", changed.join(", "));

    const o = db.prepare("SELECT * FROM organizations WHERE id=?").get(ctx.org.id);
    const f = sending.footer(o, "https://example.invalid/u/probe");
    return { status: 200, body: {
      updated: changed,
      legal_name: o.legal_name || null,
      mailing_address: o.mailing_address || null,
      contact_email: o.contact_email || null,
      contact_phone: o.contact_phone || null,
      identification_complete: f.ok,
      missing: f.ok ? [] : f.missing,
    } };
  });

  /* Per-brand legal identity.
   *
   * The footer of a DRD Sports message should say DRD Sports, not the
   * numbered company behind it, or the recipient cannot tell who is
   * writing. A brand with no row here falls back to the organisation's
   * legal_name, so single-brand deployments need none of this.
   */
  R("GET", /^\/v1\/org\/brands$/, (ctx) => {
    const o = db.prepare("SELECT * FROM organizations WHERE id=?").get(ctx.org.id);
    const rows = db.prepare("SELECT brand_id, legal_name, updated_at FROM brand_identities WHERE org_id=? ORDER BY brand_id")
      .all(ctx.org.id);
    return { status: 200, body: {
      org_legal_name: o.legal_name || null,
      data: rows.map((r) => ({ brand_id: r.brand_id, legal_name: r.legal_name, updated_at: r.updated_at })),
    } };
  });

  R("PUT", /^\/v1\/org\/brands\/([\w-]{1,64})$/, (ctx, m) => {
    const brandId = m[1];
    const v = CLEAN(ctx.body && ctx.body.legal_name, 200);
    if (!v) return { status: 400, body: { error: "legal_name_empty",
      detail: "Send the full string as it should appear in the footer, " +
        "for example \"Acme Sports, a trade name of 12345678 Canada Inc.\"" } };
    db.prepare("INSERT INTO brand_identities (org_id,brand_id,legal_name,updated_at) VALUES (?,?,?,?)" +
      " ON CONFLICT(org_id,brand_id) DO UPDATE SET legal_name=excluded.legal_name, updated_at=excluded.updated_at")
      .run(ctx.org.id, brandId, v, Date.now());
    audit(ctx.org.id, ctx.actor, "org.brand_identity_set", brandId + ": " + v);
    return { status: 200, body: { brand_id: brandId, legal_name: v } };
  });

  R("DELETE", /^\/v1\/org\/brands\/([\w-]{1,64})$/, (ctx, m) => {
    const r = db.prepare("DELETE FROM brand_identities WHERE org_id=? AND brand_id=?").run(ctx.org.id, m[1]);
    if (!r.changes) return { status: 404, body: { error: "brand_identity_not_found" } };
    audit(ctx.org.id, ctx.actor, "org.brand_identity_cleared", m[1]);
    return { status: 200, body: { brand_id: m[1], cleared: true,
      note: "This brand now falls back to the organisation's legal name." } };
  });

  R("GET", /^\/v1\/icps$/, (ctx) => ({ status: 200, body: {
    data: db.prepare("SELECT i.* FROM icps i JOIN projects p ON p.id=i.project_id WHERE p.org_id=?").all(ctx.org.id)
      .map((i) => ({ id: i.id, name: i.name, fit: i.fit, industry: i.industry, country: i.country,
        sizeMin: i.size_min, approved: !!i.approved, why: i.why, buyers: parseJSON(i.buyers_json, []) })) } }));

  R("PATCH", /^\/v1\/icps\/([\w-]+)$/, (ctx, m) => {
    const row = db.prepare("SELECT * FROM icps WHERE id=?").get(m[1]);
    if (!row) return { status: 404, body: { error: "icp_not_found" } };
    const approved = ctx.body.approved ? 1 : 0;
    db.prepare("UPDATE icps SET approved=? WHERE id=?").run(approved, m[1]);
    audit(ctx.org.id, ctx.actor, "icp." + (approved ? "approved" : "rejected"), row.name);
    return { status: 200, body: { id: m[1], approved: !!approved } };
  });
};
