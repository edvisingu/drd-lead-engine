/* discovery routes: Search, deep research (with per-account memory) and email generation.
 *
 * Moved verbatim out of server/api/server.js. register(R, h) is called by
 * create() in the original order (the first matching route wins). h
 * carries the shared helpers; a missing one fails at startup, not on the
 * first request that happens to need it.
 */
"use strict";

const NEEDS = ["crypto", "fs", "path", "URL", "open", "id", "consent", "sending", "importer", "readiness", "runner", "replies", "sequences", "calendar", "hashToken", "DATA", "ENGINE", "AI", "memory", "assets", "ROOT", "isLoopback", "PUBLIC", "ADMIN_PASSWORD", "SESSION_SECRET", "SESSION_TTL_MS", "COOKIE", "sessions", "readCookie", "isSecureReq", "passwordMatches", "LOGIN_LIMIT", "db", "log", "opts", "J", "parseJSON", "hydrateCompany", "hydrateContact", "getCompany", "getContact", "audit", "meter", "isSuppressed", "EVENTS", "fireWebhook"];

module.exports = function register(R, h) {
  for (const k of NEEDS) if (!(k in h)) throw new Error("routes/discovery.js: missing helper " + k);
  const { crypto, fs, path, URL, open, id, consent, sending, importer, readiness, runner, replies, sequences, calendar, hashToken, DATA, ENGINE, AI, memory, assets, ROOT, isLoopback, PUBLIC, ADMIN_PASSWORD, SESSION_SECRET, SESSION_TTL_MS, COOKIE, sessions, readCookie, isSecureReq, passwordMatches, LOGIN_LIMIT, db, log, opts, J, parseJSON, hydrateCompany, hydrateContact, getCompany, getContact, audit, meter, isSuppressed, EVENTS, fireWebhook } = h;

  // ---- search -----------------------------------------------------------
  R("GET", /^\/v1\/search\/companies$/, (ctx) => {
    const q = ctx.query.get("q") || "";
    if (!q) return { status: 400, body: { error: "missing_query", message: "Pass ?q= with a natural-language description." } };
    const icp = ctx.query.get("icp_id") ? db.prepare("SELECT * FROM icps WHERE id=?").get(ctx.query.get("icp_id")) : null;
    const icpObj = icp ? { name: icp.name, industry: icp.industry, country: icp.country, sizeMin: icp.size_min } : null;
    const out = ENGINE.searchCompanies(q, { icp: icpObj });
    const limit = Math.min(200, +(ctx.query.get("limit") || 50));
    return { status: 200, body: { criteria: out.criteria, total: out.results.length,
      data: out.results.slice(0, limit).map((c) => ({ id: c.id, name: c.name, domain: c.domain,
        industry: c.industry, sub: c.sub, city: c.city, country: c.country, size: c.size,
        revenue: c.revenue, founded: c.founded, tech: c.tech, signals: c.signals, funding: c.funding,
        fit_score: c._score, breakdown: c._breakdown, reason: c._reason,
        contacts: db.prepare("SELECT COUNT(*) n FROM contacts WHERE company_id=?").get(c.id).n })) } };
  });

  R("GET", /^\/v1\/search\/people$/, (ctx) => {
    const q = ctx.query.get("q") || "";
    if (!q) return { status: 400, body: { error: "missing_query" } };
    const out = ENGINE.searchPeople(q);
    const limit = Math.min(200, +(ctx.query.get("limit") || 50));
    return { status: 200, body: { criteria: out.criteria, total: out.results.length,
      data: out.results.slice(0, limit).map((p) => ({ id: p.id, name: p.name, title: p.title,
        seniority: p.seniority, department: p.department, email: p.email, email_status: p.emailStatus,
        phone: p.phone, linkedin: p.linkedin, city: p.city, country: p.country,
        company: { id: p.company.id, name: p.company.name, domain: p.company.domain,
          industry: p.company.industry, size: p.company.size },
        fit_score: p._score, reason: p._reason,
        suppressed: isSuppressed(ctx.org.id, p.email) })) } };
  });

  R("GET", /^\/v1\/companies\/([\w-]+)$/, (ctx, m) => {
    const c = getCompany(m[1]);
    if (!c) return { status: 404, body: { error: "company_not_found" } };
    const contacts = db.prepare("SELECT * FROM contacts WHERE company_id=?").all(m[1]).map(hydrateContact);
    return { status: 200, body: { data: Object.assign({}, c, { contacts,
      score: ENGINE.scoreCompany(c, ENGINE.parseQuery(""), null) }) } };
  });

  R("GET", /^\/v1\/companies\/([\w-]+)\/lookalikes$/, (ctx, m) => {
    const c = getCompany(m[1]);
    if (!c) return { status: 404, body: { error: "company_not_found" } };
    const out = ENGINE.lookalikes(c, +(ctx.query.get("limit") || 25));
    return { status: 200, body: { source: { id: c.id, name: c.name },
      data: out.map((x) => ({ id: x.id, name: x.name, domain: x.domain, industry: x.industry,
        city: x.city, country: x.country, size: x.size, similarity: x._score, reason: x._reason })) } };
  });

  R("GET", /^\/v1\/segments$/, () => ({ status: 200, body: { data: ENGINE.segments() } }));

  // ---- research (async job + inline result) ------------------------------
  // Reuses the account's most recent report while it is fresh, unless the
  // caller asks for a refresh. A refresh carries the previous conclusions
  // forward so the new run builds on them instead of starting from nothing.
  R("POST", /^\/v1\/research$/, async (ctx) => {
    const c = getCompany(ctx.body.company_id);
    if (!c) return { status: 404, body: { error: "company_not_found" } };
    const contact = ctx.body.contact_id ? getContact(ctx.body.contact_id)
      : hydrateContact(db.prepare("SELECT * FROM contacts WHERE company_id=? LIMIT 1").get(c.id));
    const remembered = memory.latest(db, c.id, { contactId: contact ? contact.id : null,
      maxAgeMs: ctx.body.max_age_days != null ? Number(ctx.body.max_age_days) * 86400000 : undefined });
    if (remembered && ctx.body.refresh !== true) {
      return { status: 200, body: { id: remembered.id, company_id: c.id, cached: true,
        created_at: remembered.createdAt, data: remembered.report } };
    }
    const previous = memory.conclusions(remembered || memory.history(db, c.id, 1)[0]);
    const jobId = id("job");
    db.prepare("INSERT INTO jobs (id,org_id,kind,payload_json,state,created_at,updated_at) VALUES (?,?,?,?,?,?,?)")
      .run(jobId, ctx.org.id, "research", J(ctx.body), "RESEARCHING", Date.now(), Date.now());
    const report = await AI.deepResearch(c, contact, { previous });
    const rid = memory.remember(db, c.id, contact ? contact.id : null, report);
    db.prepare("UPDATE jobs SET state=?, result_json=?, updated_at=? WHERE id=?")
      .run("DONE", J({ report_id: rid }), Date.now(), jobId);
    meter(ctx.org.id, "research", 4, 0.12, c.id);
    audit(ctx.org.id, ctx.actor, "research.generated", c.name);
    return { status: 201, body: { id: rid, job_id: jobId, company_id: c.id, cached: false,
      built_on: previous ? previous.asOf : null, data: report } };
  });

  R("GET", /^\/v1\/companies\/([\w-]+)\/research$/, (ctx, m) => {
    if (!getCompany(m[1])) return { status: 404, body: { error: "company_not_found" } };
    return { status: 200, body: { data: memory.history(db, m[1], Number(ctx.query.get("limit")) || 20)
      .map((e) => ({ id: e.id, contact_id: e.contactId, source: e.source, created_at: e.createdAt,
        conclusions: memory.conclusions(e) })) } };
  });

  R("GET", /^\/v1\/research\/([\w-]+)$/, (ctx, m) => {
    const r = db.prepare("SELECT * FROM research_reports WHERE id=?").get(m[1]);
    if (!r) return { status: 404, body: { error: "report_not_found" } };
    return { status: 200, body: { id: r.id, company_id: r.company_id, source: r.source, data: parseJSON(r.report_json, {}) } };
  });

  // ---- email generation --------------------------------------------------
  R("POST", /^\/v1\/emails\/generate$/, async (ctx) => {
    const contact = getContact(ctx.body.contact_id);
    if (!contact) return { status: 404, body: { error: "contact_not_found" } };
    const c = getCompany(contact.companyId);
    const remembered = memory.latest(db, c.id, { contactId: contact.id });
    const em = await AI.generateEmail(c, contact, { tone: ctx.body.tone, goal: ctx.body.goal,
      research: remembered ? remembered.report : undefined });
    return { status: 200, body: { data: em, research_id: remembered ? remembered.id : null,
      suppressed: isSuppressed(ctx.org.id, contact.email) } };
  });
};
