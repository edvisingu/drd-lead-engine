/* campaigns routes: Campaigns and their analytics, the refused legacy bulk send, leads, conversations, meetings.
 *
 * Moved verbatim out of server/api/server.js. register(R, h) is called by
 * create() in the original order (the first matching route wins). h
 * carries the shared helpers; a missing one fails at startup, not on the
 * first request that happens to need it.
 */
"use strict";

const NEEDS = ["crypto", "fs", "path", "URL", "open", "id", "consent", "sending", "importer", "readiness", "runner", "replies", "sequences", "calendar", "hashToken", "DATA", "ENGINE", "AI", "memory", "assets", "ROOT", "isLoopback", "PUBLIC", "ADMIN_PASSWORD", "SESSION_SECRET", "SESSION_TTL_MS", "COOKIE", "sessions", "readCookie", "isSecureReq", "passwordMatches", "LOGIN_LIMIT", "db", "log", "opts", "J", "parseJSON", "hydrateCompany", "hydrateContact", "getCompany", "getContact", "audit", "meter", "isSuppressed", "EVENTS", "fireWebhook"];

module.exports = function register(R, h) {
  for (const k of NEEDS) if (!(k in h)) throw new Error("routes/campaigns.js: missing helper " + k);
  const { crypto, fs, path, URL, open, id, consent, sending, importer, readiness, runner, replies, sequences, calendar, hashToken, DATA, ENGINE, AI, memory, assets, ROOT, isLoopback, PUBLIC, ADMIN_PASSWORD, SESSION_SECRET, SESSION_TTL_MS, COOKIE, sessions, readCookie, isSecureReq, passwordMatches, LOGIN_LIMIT, db, log, opts, J, parseJSON, hydrateCompany, hydrateContact, getCompany, getContact, audit, meter, isSuppressed, EVENTS, fireWebhook } = h;

  // ---- campaigns ---------------------------------------------------------
  const campaignRow = (c) => ({ id: c.id, name: c.name, icp_id: c.icp_id, goal: c.goal, tone: c.tone,
    status: c.status, autopilot: !!c.autopilot, budget: c.budget, spend: c.spend,
    ...sequences.sendCounts(db, c.id), replies: c.replies, positive: c.positive,
    sequence: parseJSON(c.sequence_json, []),
    leads: db.prepare("SELECT COUNT(*) n FROM campaign_leads WHERE campaign_id=?").get(c.id).n,
    hot: db.prepare("SELECT COUNT(*) n FROM conversations WHERE campaign_id=? AND hot=1").get(c.id).n,
    meetings: db.prepare("SELECT COUNT(*) n FROM meetings WHERE campaign_id=?").get(c.id).n });

  R("GET", /^\/v1\/campaigns$/, (ctx) => ({ status: 200, body: {
    data: db.prepare("SELECT c.* FROM campaigns c JOIN projects p ON p.id=c.project_id WHERE p.org_id=?")
      .all(ctx.org.id).map(campaignRow) } }));

  R("POST", /^\/v1\/campaigns$/, (ctx) => {
    if (!ctx.body.name) return { status: 400, body: { error: "missing_name" } };
    const p = db.prepare("SELECT id FROM projects WHERE org_id=? LIMIT 1").get(ctx.org.id);
    const cid = id("cmp");
    db.prepare(`INSERT INTO campaigns (id,project_id,name,icp_id,goal,tone,status,autopilot,budget,spend,sent,replies,positive,sequence_json,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,0,0,0,0,?,?)`)
      .run(cid, p.id, ctx.body.name, ctx.body.icp_id || null, ctx.body.goal || "Book a call",
        ctx.body.tone || "consultative", "Draft", ctx.body.autopilot ? 1 : 0, ctx.body.budget || 250,
        J(ctx.body.sequence || [{ step: 1, day: 0, label: "Personalized opener" }]), Date.now());
    audit(ctx.org.id, ctx.actor, "campaign.created", ctx.body.name);
    return { status: 201, body: { data: campaignRow(db.prepare("SELECT * FROM campaigns WHERE id=?").get(cid)) } };
  });

  R("GET", /^\/v1\/campaigns\/([\w-]+)$/, (ctx, m) => {
    const c = db.prepare("SELECT * FROM campaigns WHERE id=?").get(m[1]);
    if (!c) return { status: 404, body: { error: "campaign_not_found" } };
    return { status: 200, body: { data: campaignRow(c) } };
  });

  ["start", "pause"].forEach((verb) => {
    R("POST", new RegExp("^/v1/campaigns/([\\w-]+)/" + verb + "$"), (ctx, m) => {
      const c = db.prepare("SELECT * FROM campaigns WHERE id=?").get(m[1]);
      if (!c) return { status: 404, body: { error: "campaign_not_found" } };
      const status = verb === "start" ? "Active" : "Paused";
      db.prepare("UPDATE campaigns SET status=? WHERE id=?").run(status, m[1]);
      audit(ctx.org.id, ctx.actor, "campaign." + verb, c.name);
      fireWebhook(ctx.org.id, verb === "start" ? "campaign.started" : "campaign.paused", { campaign_id: m[1] });
      return { status: 200, body: { id: m[1], status } };
    });
  });

  // Bulk import. Enforces suppression and dedupe — the two things that make
  // an import safe. Reports exactly what happened to every row.
  R("POST", /^\/v1\/campaigns\/([\w-]+)\/import$/, (ctx, m) => {
    const c = db.prepare("SELECT * FROM campaigns WHERE id=?").get(m[1]);
    if (!c) return { status: 404, body: { error: "campaign_not_found" } };
    const leads = Array.isArray(ctx.body.leads) ? ctx.body.leads : null;
    if (!leads) return { status: 400, body: { error: "missing_leads", message: "Body must include a leads array." } };
    const res = { imported: 0, suppressed: 0, duplicate: 0, unmatched: 0, errors: [] };
    const ins = db.prepare("INSERT OR IGNORE INTO campaign_leads (id,campaign_id,contact_id,status,step,score,added_at) VALUES (?,?,?,?,0,?,?)");
    leads.forEach((l, i) => {
      if (!l || !l.email) { res.errors.push({ row: i, error: "missing_email" }); return; }
      const row = db.prepare("SELECT * FROM contacts WHERE email=?").get(l.email);
      if (!row) { res.unmatched++; return; }
      if (isSuppressed(ctx.org.id, l.email)) { res.suppressed++; return; }
      const dupe = db.prepare("SELECT id FROM campaign_leads WHERE campaign_id=? AND contact_id=?").get(m[1], row.id);
      if (dupe) { res.duplicate++; return; }
      const co = getCompany(row.company_id);
      ins.run(id("cl"), m[1], row.id, "Queued", ENGINE.scoreCompany(co, ENGINE.parseQuery(""), null).total, Date.now());
      res.imported++;
    });
    audit(ctx.org.id, ctx.actor, "campaign.import", `${res.imported} imported, ${res.suppressed} suppressed, ${res.duplicate} duplicate`);
    return { status: 200, body: res };
  });

  R("GET", /^\/v1\/campaigns\/([\w-]+)\/analytics$/, (ctx, m) => {
    const c = db.prepare("SELECT * FROM campaigns WHERE id=?").get(m[1]);
    if (!c) return { status: 404, body: { error: "campaign_not_found" } };
    const meetings = db.prepare("SELECT COUNT(*) n FROM meetings WHERE campaign_id=?").get(m[1]).n;
    const hot = db.prepare("SELECT COUNT(*) n FROM conversations WHERE campaign_id=? AND hot=1").get(m[1]).n;
    const n = sequences.sendCounts(db, m[1]);
    return { status: 200, body: { data: { campaign_id: m[1], sent: n.sent, drafted: n.drafted, failed: n.failed,
      replies: c.replies, positive: c.positive, hot, meetings, spend: c.spend,
      reply_rate: n.sent ? +(c.replies / n.sent * 100).toFixed(1) : 0,
      cost_per_reply: c.replies ? +(c.spend / c.replies).toFixed(2) : 0,
      cost_per_meeting: meetings ? +(c.spend / meetings).toFixed(2) : 0 } } };
  });

  // ---- send (enforces suppression + budget) ------------------------------
  /* Legacy bulk "send", from the prototype. It never called a transport, so it
   * delivered nothing, yet it marked leads Contacted, wrote Sent conversations,
   * incremented campaigns.sent and billed credits, without the consent,
   * suppression, demo-data or armed checks in sending.send(). Reproduced: a
   * disarmed org, three demo contacts with no consent -> 200 {"sent":3}.
   * There is exactly one sending path (enrol -> sequence.step -> sending.send),
   * so this refuses and writes nothing. It is not rewired to the gate: that
   * would create a second, unscheduled way to send. */
  R("POST", /^\/v1\/campaigns\/([\w-]+)\/send$/, () => ({
    status: 410,
    body: {
      error: "legacy_send_removed",
      message: "This route never delivered email and has been removed. Enrol contacts with " +
        "POST /v1/campaigns/:id/enrol; each step is then sent by the job runner through the send gate.",
    },
  }));

  // ---- leads / conversations --------------------------------------------
  R("GET", /^\/v1\/leads\/hot$/, (ctx) => {
    const rows = db.prepare(`SELECT cv.*, ct.name cname, ct.title ctitle, ct.email cemail, co.name coname, co.industry coind
      FROM conversations cv JOIN contacts ct ON ct.id=cv.contact_id JOIN companies co ON co.id=cv.company_id
      WHERE cv.hot=1 ORDER BY cv.intent_confidence DESC`).all();
    return { status: 200, body: { data: rows.map((r) => ({ conversation_id: r.id, contact: { id: r.contact_id, name: r.cname, title: r.ctitle, email: r.cemail },
      company: { id: r.company_id, name: r.coname, industry: r.coind },
      intent: r.intent, confidence: r.intent_confidence, action: parseJSON(r.intent_json, {}).action,
      meeting: db.prepare("SELECT id,status,at FROM meetings WHERE contact_id=?").get(r.contact_id) || null })) } };
  });

  R("GET", /^\/v1\/leads$/, (ctx) => {
    const cid = ctx.query.get("campaign_id");
    const rows = cid
      ? db.prepare("SELECT cl.*, ct.name, ct.title, ct.email, ct.email_status FROM campaign_leads cl JOIN contacts ct ON ct.id=cl.contact_id WHERE cl.campaign_id=?").all(cid)
      : db.prepare("SELECT cl.*, ct.name, ct.title, ct.email, ct.email_status FROM campaign_leads cl JOIN contacts ct ON ct.id=cl.contact_id LIMIT 200").all();
    return { status: 200, body: { total: rows.length, data: rows.map((r) => ({ id: r.id, campaign_id: r.campaign_id,
      contact_id: r.contact_id, name: r.name, title: r.title, email: r.email, email_status: r.email_status,
      status: r.status, step: r.step, score: r.score, exit_reason: r.exit_reason || null })) } };
  });

  R("GET", /^\/v1\/conversations$/, (ctx) => {
    const status = ctx.query.get("status");
    const rows = status
      ? db.prepare("SELECT * FROM conversations WHERE status=? ORDER BY last_at DESC").all(status)
      : db.prepare("SELECT * FROM conversations ORDER BY last_at DESC").all();
    return { status: 200, body: { total: rows.length, data: rows.map((r) => ({ id: r.id, campaign_id: r.campaign_id,
      contact: getContact(r.contact_id), company: { id: r.company_id, name: (getCompany(r.company_id) || {}).name },
      subject: r.subject, status: r.status, intent: r.intent, confidence: r.intent_confidence,
      intent_meta: parseJSON(r.intent_json, {}), hot: !!r.hot, last_at: r.last_at,
      preview: (db.prepare("SELECT body FROM messages WHERE conversation_id=? ORDER BY at DESC LIMIT 1").get(r.id) || {}).body || "" })) } };
  });

  R("GET", /^\/v1\/conversations\/([\w-]+)$/, (ctx, m) => {
    const r = db.prepare("SELECT * FROM conversations WHERE id=?").get(m[1]);
    if (!r) return { status: 404, body: { error: "conversation_not_found" } };
    return { status: 200, body: { data: { id: r.id, campaign_id: r.campaign_id, subject: r.subject,
      status: r.status, intent: r.intent, confidence: r.intent_confidence, intent_meta: parseJSON(r.intent_json, {}),
      hot: !!r.hot, contact: getContact(r.contact_id), company: getCompany(r.company_id),
      messages: db.prepare("SELECT direction,body,subject,at FROM messages WHERE conversation_id=? ORDER BY at").all(r.id) } } };
  });

  // Inbound reply: classify, route, auto-suppress on compliance intents.
  R("POST", /^\/v1\/conversations\/([\w-]+)\/inbound$/, async (ctx, m) => {
    const r = db.prepare("SELECT * FROM conversations WHERE id=?").get(m[1]);
    if (!r) return { status: 404, body: { error: "conversation_not_found" } };
    if (!ctx.body.body) return { status: 400, body: { error: "missing_body" } };
    const cls = await AI.classifyReply(ctx.body.body);
    const now = Date.now();
    db.prepare("INSERT INTO messages (id,conversation_id,direction,body,subject,at) VALUES (?,?,?,?,?,?)")
      .run(id("ms"), m[1], "in", ctx.body.body, r.subject, now);
    // The classifier alone missed plain opt-outs ("please remove my address
    // from your list" -> Neutral; "please do not email me again" ->
    // Interested). Apply the same fixed patterns the reply poller uses, to
    // the prospect's own words (quoted text removed). This only adds
    // suppressions; it never overrides the classifier's.
    const ownWords = replies.stripQuoted(ctx.body.body);
    const patternOptOut = replies.OPT_OUT_PATTERNS.some((re) => re.test(ownWords));
    const compliance = patternOptOut || cls.intent === "Unsubscribe" || cls.intent === "Negative";
    db.prepare("UPDATE conversations SET intent=?, intent_confidence=?, intent_json=?, hot=?, status=?, last_at=? WHERE id=?")
      .run(cls.intent, cls.confidence, J(cls), cls.hot ? 1 : 0, compliance ? "Closed" : "Need Reply", now, m[1]);
    db.prepare("UPDATE campaigns SET replies=replies+1 WHERE id=?").run(r.campaign_id);
    const contact = getContact(r.contact_id);
    if (compliance) {
      db.prepare("INSERT OR IGNORE INTO suppressions (id,org_id,type,value,reason,scope,created_at,channel,honored_at) VALUES (?,?,?,?,?,?,?,'email',?)")
        .run(id("sup"), ctx.org.id, "Person", contact.email,
          patternOptOut || cls.intent === "Unsubscribe" ? "Unsubscribe request" : "Explicit negative reply", "Global", now, now);
      // Same as the reply poller: an opt-out also withdraws consent.
      db.prepare("UPDATE consents SET revoked_at=?, revoke_reason='opt_out_in_reply' WHERE contact_id=? AND revoked_at IS NULL")
        .run(now, r.contact_id);
      fireWebhook(ctx.org.id, "unsubscribe.received", { contact_id: contact.id, email: contact.email });
      audit(ctx.org.id, ctx.actor, "suppression.auto", contact.email + " (" + cls.intent + ")");
    }
    if (cls.hot) fireWebhook(ctx.org.id, "lead.hot", { conversation_id: m[1], contact_id: contact.id, intent: cls.intent });
    fireWebhook(ctx.org.id, "lead.replied", { conversation_id: m[1], intent: cls.intent });
    return { status: 200, body: { conversation_id: m[1], classification: cls, suppressed: compliance } };
  });

  R("POST", /^\/v1\/conversations\/([\w-]+)\/reply$/, (ctx, m) => {
    const r = db.prepare("SELECT * FROM conversations WHERE id=?").get(m[1]);
    if (!r) return { status: 404, body: { error: "conversation_not_found" } };
    if (!ctx.body.body) return { status: 400, body: { error: "missing_body" } };
    const contact = getContact(r.contact_id);
    if (isSuppressed(ctx.org.id, contact.email))
      return { status: 409, body: { error: "contact_suppressed", message: "This contact is on the suppression list." } };
    db.prepare("INSERT INTO messages (id,conversation_id,direction,body,subject,at) VALUES (?,?,?,?,?,?)")
      .run(id("ms"), m[1], "out", ctx.body.body, r.subject, Date.now());
    db.prepare("UPDATE conversations SET status='Replied', last_at=? WHERE id=?").run(Date.now(), m[1]);
    audit(ctx.org.id, ctx.actor, "conversation.reply", m[1]);
    return { status: 200, body: { conversation_id: m[1], status: "Replied" } };
  });

  // ---- meetings ----------------------------------------------------------
  R("GET", /^\/v1\/meetings$/, () => ({ status: 200, body: {
    data: db.prepare("SELECT * FROM meetings ORDER BY at").all().map((m) => ({ id: m.id, campaign_id: m.campaign_id,
      title: m.title, at: m.at, duration: m.duration, status: m.status,
      contact: getContact(m.contact_id), company: { id: m.company_id, name: (getCompany(m.company_id) || {}).name } })) } }));

  R("POST", /^\/v1\/meetings$/, (ctx) => {
    const contact = getContact(ctx.body.contact_id);
    if (!contact) return { status: 404, body: { error: "contact_not_found" } };
    const existing = db.prepare("SELECT id FROM meetings WHERE contact_id=?").get(contact.id);
    if (existing) return { status: 409, body: { error: "meeting_exists", meeting_id: existing.id } };
    const co = getCompany(contact.companyId);
    const mid = id("mtg");
    db.prepare("INSERT INTO meetings (id,campaign_id,contact_id,company_id,title,at,duration,status,created_at) VALUES (?,?,?,?,?,?,?,?,?)")
      .run(mid, ctx.body.campaign_id || null, contact.id, co.id,
        ctx.body.title || co.name + " — intro", ctx.body.at || Date.now() + 5 * 86400000,
        ctx.body.duration || 30, ctx.body.status || "Confirmed", Date.now());
    fireWebhook(ctx.org.id, "meeting.booked", { meeting_id: mid, contact_id: contact.id });
    audit(ctx.org.id, ctx.actor, "meeting.booked", co.name);
    return { status: 201, body: { data: { id: mid, contact_id: contact.id, company_id: co.id } } };
  });
};
