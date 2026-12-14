/* operations routes: Calendar booking, pipeline, sequences, jobs and reply ingestion, usage, analytics, webhooks.
 *
 * Moved verbatim out of server/api/server.js. register(R, h) is called by
 * create() in the original order (the first matching route wins). h
 * carries the shared helpers; a missing one fails at startup, not on the
 * first request that happens to need it.
 */
"use strict";

const NEEDS = ["crypto", "fs", "path", "URL", "open", "id", "consent", "sending", "importer", "readiness", "runner", "replies", "sequences", "calendar", "hashToken", "DATA", "ENGINE", "AI", "memory", "assets", "ROOT", "isLoopback", "PUBLIC", "ADMIN_PASSWORD", "SESSION_SECRET", "SESSION_TTL_MS", "COOKIE", "sessions", "readCookie", "isSecureReq", "passwordMatches", "LOGIN_LIMIT", "db", "log", "opts", "J", "parseJSON", "hydrateCompany", "hydrateContact", "getCompany", "getContact", "audit", "meter", "isSuppressed", "EVENTS", "fireWebhook"];

module.exports = function register(R, h) {
  for (const k of NEEDS) if (!(k in h)) throw new Error("routes/operations.js: missing helper " + k);
  const { crypto, fs, path, URL, open, id, consent, sending, importer, readiness, runner, replies, sequences, calendar, hashToken, DATA, ENGINE, AI, memory, assets, ROOT, isLoopback, PUBLIC, ADMIN_PASSWORD, SESSION_SECRET, SESSION_TTL_MS, COOKIE, sessions, readCookie, isSecureReq, passwordMatches, LOGIN_LIMIT, db, log, opts, J, parseJSON, hydrateCompany, hydrateContact, getCompany, getContact, audit, meter, isSuppressed, EVENTS, fireWebhook } = h;

  // ---- meetings: slots and booking --------------------------------------
  // Free/busy comes from Google every time. Offering slots computed from our
  // own meetings table would double-book the real calendar.
  R("GET", /^\/v1\/calendar\/slots$/, async (ctx) => {
    try {
      const r = await calendar.offer(db, ctx.org.id, {
        calendarId: ctx.query.get("calendar_id") || undefined,
        timezone: ctx.query.get("tz") || undefined,
        durationMin: Number(ctx.query.get("duration") || 15),
        days: Number(ctx.query.get("days") || 10),
      });
      return { status: 200, body: r };
    } catch (e) {
      return { status: 503, body: { error: "calendar_unavailable", message: e.message, permanent: !!e.permanent } };
    }
  });

  R("POST", /^\/v1\/calendar\/book$/, async (ctx) => {
    const b = ctx.body || {};
    if (!b.contact_id || !b.start) return { status: 400, body: { error: "contact_id and start are required" } };
    try {
      const r = await calendar.book(db, ctx.org.id, {
        contactId: b.contact_id, campaignId: b.campaign_id, start: Number(b.start),
        durationMin: b.duration_min, calendarId: b.calendar_id, summary: b.summary,
        description: b.description, actor: ctx.actor });
      return { status: r.ok ? 201 : 409, body: r };
    } catch (e) {
      return { status: 503, body: { error: "calendar_unavailable", message: e.message } };
    }
  });

  // ---- pipeline ----------------------------------------------------------
  // Four fields, deliberately not probabilities or a weighted forecast:
  // weighted forecasting assumes large numbers and breaks below roughly 20
  // open deals, which is the steady state here. These give velocity and
  // staleness, which are the questions a one-person pipeline actually has.
  R("PATCH", /^\/v1\/conversations\/([\w-]+)\/pipeline$/, (ctx, m) => {
    const b = ctx.body || {};
    const STAGES = ["New", "Contacted", "Replied", "Meeting", "Proposal", "Won", "Lost"];
    if (b.stage && !STAGES.includes(b.stage)) {
      return { status: 400, body: { error: "bad_stage", allowed: STAGES } };
    }
    const row = db.prepare("SELECT * FROM conversations WHERE id=?").get(m[1]);
    if (!row) return { status: 404, body: { error: "conversation_not_found" } };
    const now = Date.now();
    // stage_entered_at only moves when the stage actually changes, so time in
    // stage stays meaningful after an unrelated edit.
    const stageChanged = b.stage && b.stage !== row.stage;
    db.prepare(
      "UPDATE conversations SET stage=COALESCE(?,stage), stage_entered_at=?," +
        " lost_reason=COALESCE(?,lost_reason), next_action=COALESCE(?,next_action)," +
        " next_action_at=COALESCE(?,next_action_at), last_activity_at=? WHERE id=?"
    ).run(b.stage || null, stageChanged ? now : (row.stage_entered_at || now),
      b.lost_reason || null, b.next_action || null, b.next_action_at || null, now, m[1]);
    audit(ctx.org.id, ctx.actor, "pipeline.update", m[1] + (b.stage ? " -> " + b.stage : ""));
    return { status: 200, body: { id: m[1], stage: b.stage || row.stage } };
  });

  R("GET", /^\/v1\/pipeline$/, (ctx) => {
    const now = Date.now();
    const byStage = db.prepare(
      "SELECT stage, COUNT(*) n, AVG(?-COALESCE(stage_entered_at,last_at)) avg_age_ms" +
      " FROM conversations GROUP BY stage").all(now);
    // Stale: no activity in 14 days and not closed. The number a one-person
    // pipeline most needs, and the one no tool surfaces by default.
    const stale = db.prepare(
      "SELECT c.id, c.subject, c.stage, c.next_action, COALESCE(c.last_activity_at,c.last_at) last" +
      " FROM conversations c WHERE c.stage NOT IN ('Won','Lost')" +
      " AND COALESCE(c.last_activity_at,c.last_at) < ? ORDER BY last ASC LIMIT 50").all(now - 14 * 86400000);
    const lost = db.prepare(
      "SELECT lost_reason, COUNT(*) n FROM conversations WHERE stage='Lost' AND lost_reason IS NOT NULL" +
      " GROUP BY lost_reason ORDER BY n DESC").all();
    return { status: 200, body: { data: {
      byStage: byStage.map((r) => ({ stage: r.stage, n: r.n,
        avgDaysInStage: r.avg_age_ms ? Math.round(r.avg_age_ms / 86400000) : null })),
      stale, lostReasons: lost } } };
  });

  // ---- sequences ---------------------------------------------------------
  R("POST", /^\/v1\/campaigns\/([\w-]+)\/sequence$/, (ctx, m) => {
    const seq = (ctx.body && ctx.body.sequence) || null;
    const errors = sequences.validateSequence(seq);
    if (errors.length) return { status: 400, body: { error: "invalid_sequence", errors } };
    const c = db.prepare("SELECT id FROM campaigns WHERE id=?").get(m[1]);
    if (!c) return { status: 404, body: { error: "campaign_not_found" } };
    db.prepare("UPDATE campaigns SET sequence_json=?, send_window_json=COALESCE(?,send_window_json) WHERE id=?")
      .run(JSON.stringify(seq), ctx.body.send_window ? JSON.stringify(ctx.body.send_window) : null, m[1]);
    audit(ctx.org.id, ctx.actor, "campaign.sequence", m[1] + ": " + seq.length + " steps");
    return { status: 200, body: { id: m[1], steps: seq.length } };
  });

  // Render every step against one real contact before committing a list to it.
  R("POST", /^\/v1\/campaigns\/([\w-]+)\/preview$/, (ctx, m) => {
    const c = db.prepare("SELECT * FROM campaigns WHERE id=?").get(m[1]);
    if (!c) return { status: 404, body: { error: "campaign_not_found" } };
    const contactId = ctx.body && ctx.body.contact_id;
    if (!contactId) return { status: 400, body: { error: "missing_contact_id" } };
    let seq = [];
    try { seq = JSON.parse(c.sequence_json || "[]"); } catch (e) {}
    const vars = sequences.contextFor(db, contactId, c.brand_id);
    if (!vars) return { status: 404, body: { error: "contact_not_found" } };
    const rendered = seq.map((s, i) => {
      const subj = sequences.render(s.subject, vars);
      const body = sequences.render(s.body, vars);
      return { step: i + 1, delayHours: s.delayHours || 0, subject: subj.text, body: body.text,
        missing: [...new Set([...subj.missing, ...body.missing])] };
    });
    return { status: 200, body: { data: rendered, available: Object.keys(vars),
      ok: rendered.every((r) => r.missing.length === 0) } };
  });

  /* Resume stopped leads (Blocked / NeedsReview / stranded) after a person has
   * looked at them. All the safety rules live in sequences.resume(); the
   * queued step still goes through the send gate. */
  R("POST", /^\/v1\/campaigns\/([\w-]+)\/resume$/, (ctx, m) => {
    const b = ctx.body || {};
    const ids = Array.isArray(b.contact_ids) ? b.contact_ids : null;
    const r = sequences.resume(db, ctx.org.id, m[1], ids, {
      reason: typeof b.reason === "string" ? b.reason : "", priorAttempt: b.prior_attempt, actor: ctx.actor });
    const status = r.ok ? 200
      : r.error === "campaign_not_found" ? 404
      : r.error === "campaign_not_active" ? 409 : 400;
    return { status, body: r };
  });

  R("POST", /^\/v1\/campaigns\/([\w-]+)\/enrol$/, (ctx, m) => {
    const ids = (ctx.body && ctx.body.contact_ids) || [];
    if (!ids.length) return { status: 400, body: { error: "no_contact_ids" } };
    const r = sequences.enrol(db, ctx.org.id, m[1], ids, { actor: ctx.actor, startAt: ctx.body.start_at });
    return { status: r.ok ? 201 : 400, body: r };
  });

  R("GET", /^\/v1\/campaigns\/([\w-]+)\/status$/, (ctx, m) => ({
    status: 200, body: { data: sequences.status(db, ctx.org.id, m[1]) } }));

  // ---- job queue and reply ingestion -------------------------------------
  R("GET", /^\/v1\/jobs$/, (ctx) => ({ status: 200, body: {
    data: db.prepare("SELECT id,kind,state,attempts,max_attempts,run_at,error,created_at,updated_at FROM jobs WHERE org_id=? ORDER BY updated_at DESC LIMIT 100").all(ctx.org.id),
    stats: runner.stats(db, ctx.org.id) } }));

  R("POST", /^\/v1\/jobs$/, (ctx) => {
    const b = ctx.body || {};
    // A 1 ms repeat is a hot loop that starves every other job, and an
    // unbounded attempt count retries a broken job forever.
    if (b.repeat_every_ms != null && !(Number.isInteger(b.repeat_every_ms) && b.repeat_every_ms >= 60000)) {
      return { status: 400, body: { error: "invalid_repeat_every_ms",
        message: "repeat_every_ms must be a whole number of milliseconds, at least 60000 (one minute)." } };
    }
    if (b.max_attempts != null && !(Number.isInteger(b.max_attempts) && b.max_attempts >= 1 && b.max_attempts <= 20)) {
      return { status: 400, body: { error: "invalid_max_attempts", message: "max_attempts must be a whole number from 1 to 20." } };
    }
    if (!b.kind) return { status: 400, body: { error: "missing_kind", handlers: runner.registered() } };
    // sequence.step and campaign.followup are created by enrolment and by the
    // sequence engine only. Enqueued by hand, with a fresh idempotency key or a
    // repeat, sequence.step re-sent a step (IND-7: six copies to one contact).
    const CLIENT_KINDS = ["replies.poll"];
    if (!CLIENT_KINDS.includes(b.kind)) {
      return { status: 400, body: { error: "internal_kind", message: "Jobs of kind '" + b.kind +
        "' are created by the system, not through this endpoint. Allowed here: " + CLIENT_KINDS.join(", ") } };
    }
    if (!runner.registered().includes(b.kind)) {
      return { status: 400, body: { error: "unknown_kind", message:
        "No handler is registered for '" + b.kind + "'.", handlers: runner.registered() } };
    }
    const r = runner.enqueue(db, ctx.org.id, b.kind, b.payload || {}, {
      runAt: b.run_at, idempotencyKey: b.idempotency_key,
      repeatEveryMs: b.repeat_every_ms, priority: b.priority, maxAttempts: b.max_attempts });
    return { status: r.duplicate ? 200 : 201, body: r };
  });

  // Drain on demand. The background loop handles the normal case; this exists
  // so a deployment with no long-lived process can still make progress, and so
  // the queue can be stepped by hand while debugging.
  R("POST", /^\/v1\/jobs\/drain$/, async (ctx) => ({
    status: 200, body: await runner.drain(db, { batchSize: (ctx.body && ctx.body.batch) || 10 }) }));

  R("POST", /^\/v1\/jobs\/([\w-]+)\/revive$/, (ctx, m) => {
    const r = runner.revive(db, ctx.org.id, m[1]);
    return { status: r.ok ? 200 : 409, body: r };
  });

  R("GET", /^\/v1\/replies$/, (ctx) => ({ status: 200, body: {
    data: db.prepare(
      "SELECT id,gmail_id,from_email,from_name,subject,intent,confidence,auto_reply,opt_out," +
      "matched_via,conversation_id,received_at FROM inbound_messages" +
      " WHERE org_id=? ORDER BY received_at DESC LIMIT 100").all(ctx.org.id),
    // Reply rate deliberately excludes auto-replies: counting out-of-office
    // messages as replies hides a message that is not landing.
    summary: db.prepare(
      "SELECT COUNT(*) total," +
      " SUM(CASE WHEN auto_reply=1 THEN 1 ELSE 0 END) auto_replies," +
      " SUM(CASE WHEN auto_reply=0 THEN 1 ELSE 0 END) real_replies," +
      " SUM(CASE WHEN opt_out=1 THEN 1 ELSE 0 END) opt_outs," +
      " SUM(CASE WHEN send_id IS NULL THEN 1 ELSE 0 END) unmatched" +
      " FROM inbound_messages WHERE org_id=?").get(ctx.org.id) } }));

  R("POST", /^\/v1\/replies\/poll$/, async (ctx) => {
    try {
      // Only a mailbox id, a query and a size reach poll(): the body used to
      // be passed whole, so a caller could name any environment variable to
      // be read and sent to Google as a refresh token.
      const b = ctx.body || {};
      return { status: 200, body: await replies.poll(db, ctx.org.id,
        replies.safePollOptions({ mailboxId: b.mailbox_id || b.mailboxId, query: b.query, max: b.max })) };
    } catch (e) {
      return { status: 503, body: { error: "poll_failed", message: e.message, permanent: !!e.permanent } };
    }
  });

  // ---- usage / analytics / audit ----------------------------------------
  R("GET", /^\/v1\/usage$/, (ctx) => {
    const org = db.prepare("SELECT * FROM organizations WHERE id=?").get(ctx.org.id);
    const byKind = db.prepare("SELECT kind, SUM(credits) credits, SUM(cost) cost FROM usage_events WHERE org_id=? GROUP BY kind").all(ctx.org.id);
    return { status: 200, body: { data: { plan: org.plan, credits_included: org.credits_included,
      credits_used: org.credits_used, credits_remaining: org.credits_included - org.credits_used,
      autopilot: !!org.autopilot, by_kind: byKind } } };
  });

  R("GET", /^\/v1\/analytics$/, (ctx) => {
    const camps = db.prepare("SELECT c.* FROM campaigns c JOIN projects p ON p.id=c.project_id WHERE p.org_id=?").all(ctx.org.id);
    const ws = { campaigns: camps.map((c) => ({ name: c.name, sent: sequences.sendCounts(db, c.id).sent, replies: c.replies,
      positive: c.positive, spend: c.spend, leadIds: [],
      hot: db.prepare("SELECT COUNT(*) n FROM conversations WHERE campaign_id=? AND hot=1").get(c.id).n,
      meetings: db.prepare("SELECT COUNT(*) n FROM meetings WHERE campaign_id=?").get(c.id).n })) };
    return { status: 200, body: { data: ENGINE.analytics(ws) } };
  });

  R("GET", /^\/v1\/audit$/, (ctx) => ({ status: 200, body: {
    data: db.prepare("SELECT * FROM audit_logs WHERE org_id=? ORDER BY at DESC LIMIT 100").all(ctx.org.id) } }));

  R("GET", /^\/v1\/webhooks\/deliveries$/, (ctx) => ({ status: 200, body: {
    data: db.prepare(`SELECT d.* FROM webhook_deliveries d JOIN webhooks w ON w.id=d.webhook_id
      WHERE w.org_id=? ORDER BY d.at DESC LIMIT 100`).all(ctx.org.id) } }));

  R("GET", /^\/v1\/webhooks$/, (ctx) => ({ status: 200, body: {
    data: db.prepare("SELECT * FROM webhooks WHERE org_id=?").all(ctx.org.id).map((w) => ({
      id: w.id, url: w.url, events: parseJSON(w.events_json, []), active: !!w.active, created_at: w.created_at })) } }));

  R("POST", /^\/v1\/webhooks$/, (ctx) => {
    if (!ctx.body.url) return { status: 400, body: { error: "missing_url" } };
    const events = Array.isArray(ctx.body.events) ? ctx.body.events : [];
    if (!events.length) return { status: 400, body: { error: "missing_events", message: "Subscribe to at least one event." } };
    const unknown = events.filter((e) => !EVENTS.includes(e));
    if (unknown.length) return { status: 400, body: { error: "unknown_events", unknown, supported: EVENTS } };
    const wid = id("wh");
    db.prepare("INSERT INTO webhooks (id,org_id,url,events_json,active,created_at) VALUES (?,?,?,?,?,?)")
      .run(wid, ctx.org.id, ctx.body.url, J(events), ctx.body.active === false ? 0 : 1, Date.now());
    audit(ctx.org.id, ctx.actor, "webhook.created", ctx.body.url);
    return { status: 201, body: { id: wid, url: ctx.body.url, events } };
  });

  R("DELETE", /^\/v1\/webhooks\/([\w-]+)$/, (ctx, m) => {
    const w = db.prepare("SELECT * FROM webhooks WHERE id=? AND org_id=?").get(m[1], ctx.org.id);
    if (!w) return { status: 404, body: { error: "webhook_not_found" } };
    db.prepare("DELETE FROM webhooks WHERE id=?").run(m[1]);
    audit(ctx.org.id, ctx.actor, "webhook.deleted", w.url);
    return { status: 200, body: { deleted: m[1] } };
  });
};
