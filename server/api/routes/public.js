/* public routes: Public routes: the /u/ unsubscribe pages and the /p/ personal asset pages, plus asset review.
 *
 * Moved verbatim out of server/api/server.js. register(R, h) is called by
 * create() in the original order (the first matching route wins). h
 * carries the shared helpers; a missing one fails at startup, not on the
 * first request that happens to need it.
 */
"use strict";

const NEEDS = ["crypto", "fs", "path", "URL", "open", "id", "consent", "sending", "importer", "readiness", "runner", "replies", "sequences", "calendar", "hashToken", "DATA", "ENGINE", "AI", "memory", "assets", "ROOT", "isLoopback", "PUBLIC", "ADMIN_PASSWORD", "SESSION_SECRET", "SESSION_TTL_MS", "COOKIE", "sessions", "readCookie", "isSecureReq", "passwordMatches", "LOGIN_LIMIT", "db", "log", "opts", "J", "parseJSON", "hydrateCompany", "hydrateContact", "getCompany", "getContact", "audit", "meter", "isSuppressed", "EVENTS", "fireWebhook"];

module.exports = function register(R, h) {
  for (const k of NEEDS) if (!(k in h)) throw new Error("routes/public.js: missing helper " + k);
  const { crypto, fs, path, URL, open, id, consent, sending, importer, readiness, runner, replies, sequences, calendar, hashToken, DATA, ENGINE, AI, memory, assets, ROOT, isLoopback, PUBLIC, ADMIN_PASSWORD, SESSION_SECRET, SESSION_TTL_MS, COOKIE, sessions, readCookie, isSecureReq, passwordMatches, LOGIN_LIMIT, db, log, opts, J, parseJSON, hydrateCompany, hydrateContact, getCompany, getContact, audit, meter, isSuppressed, EVENTS, fireWebhook } = h;

  // ---- public unsubscribe ------------------------------------------------
  // Unauthenticated by necessity: an RFC 8058 one-click POST carries no
  // cookies or credentials, and the link has to work for a recipient who has
  // never signed in. The token is 24 random bytes, which is the whole of the
  // authorisation.

  /* Escape for HTML. The page below renders a recipient's own address back to
   * them, and that address arrives from an imported CSV. The email validator
   * in importer.js rejects whitespace, @ , and ; in the local part but DOES
   * permit angle brackets and quotes, so a crafted address such as
   *   "><script>...</script>@example.com
   * passes validation and would otherwise be injected into this page. */
  const htmlEscape = (v) => String(v == null ? "" : v).replace(/[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  function unsubPage(opts) {
    const o = opts || {};
    return "<!doctype html><html lang=en><meta charset=utf8>" +
      "<meta name=viewport content='width=device-width,initial-scale=1'>" +
      "<title>" + htmlEscape(o.title) + "</title><style>" +
      "body{font:16px/1.6 system-ui,-apple-system,sans-serif;margin:0;display:grid;place-items:center;" +
      "min-height:100vh;background:#0A1628;color:#F4F6FA}" +
      "main{max-width:32rem;padding:2rem;text-align:center}" +
      "b{color:#C9A84C;word-break:break-all}h1{font-size:1.4rem;margin:0 0 1rem}" +
      "p{color:#AEB8C9}button{font:600 16px system-ui;background:#C9A84C;color:#0A1628;border:0;" +
      "border-radius:8px;padding:.85rem 1.5rem;cursor:pointer;margin-top:1rem}" +
      "button:hover{background:#E3C878}</style><main><h1>" + htmlEscape(o.title) + "</h1>" +
      "<p>" + o.bodyHtml + "</p>" + (o.form || "") + "</main></html>";
  }

  /* POST performs the unsubscribe. This is the RFC 8058 path. */
  R("POST", /^\/u\/([\w-]+)$/, (ctx, m) => {
    const r = db.prepare("SELECT org_id FROM unsubscribe_tokens WHERE token=?").get(m[1]);
    if (!r) return { status: 404, body: { error: "unknown_token" } };
    const out = sending.unsubscribe(db, r.org_id, m[1]);
    // A browser form post wants a page; a mail provider's one-click wants a
    // 200 and does not read the body.
    // ctx.req, not req: handlers are registered outside the per-request
    // closure, so the bare identifier is not in scope here.
    if (/text\/html/.test((ctx.req && ctx.req.headers.accept) || "")) {
      return { status: 200, html: unsubPage({
        title: out.ok ? "You have been unsubscribed" : "This link has already been used",
        bodyHtml: out.ok
          ? "<b>" + htmlEscape(out.email) + "</b> has been removed from every list we operate, " +
            "across all of our brands. Nothing further is needed."
          : "No action was taken, because this address is already unsubscribed.",
      }) };
    }
    return { status: out.ok ? 200 : 400, body: out };
  }, true);

  /* GET shows a confirmation with a single button, and changes NOTHING.
   *
   * An earlier version unsubscribed on GET. That is unsafe in practice rather
   * than in theory: mail clients, link scanners and security gateways fetch
   * the URLs in a message without a human involved, so a legitimate prospect
   * would be silently unsubscribed by their own employer's mail filter and we
   * would read it as disinterest. One button is still "readily performed". */
  R("GET", /^\/u\/([\w-]+)$/, (ctx, m) => {
    const row = db.prepare(
      "SELECT t.org_id, t.used_at, c.email FROM unsubscribe_tokens t" +
      " LEFT JOIN contacts c ON c.id = t.contact_id WHERE t.token=?").get(m[1]);
    if (!row) {
      return { status: 404, html: unsubPage({
        title: "This link is not valid",
        bodyHtml: "The link may have been truncated by your mail client. Reply to the message and " +
          "ask to be removed, and it will be actioned by hand.",
      }) };
    }
    if (row.used_at) {
      return { status: 200, html: unsubPage({
        title: "Already unsubscribed",
        bodyHtml: "<b>" + htmlEscape(row.email) + "</b> is already removed from every list we operate. " +
          "Nothing further is needed.",
      }) };
    }
    return { status: 200, html: unsubPage({
      title: "Unsubscribe",
      bodyHtml: "Confirm that <b>" + htmlEscape(row.email) + "</b> should be removed from every list " +
        "we operate, across all of our brands. This is permanent.",
      form: '<form method="post"><button type="submit">Unsubscribe me</button></form>',
    }) };
  }, true);

  // ---- personalised asset pages ------------------------------------------
  // Drafted from remembered research, approved by a named person, then
  // reachable as {{asset_link}} and at the public /p/<token>. See assets.js.
  R("GET", /^\/v1\/assets$/, (ctx) => ({ status: 200, body: {
    data: assets.list(db, ctx.org.id, { status: ctx.query.get("status"), contactId: ctx.query.get("contact_id") }),
    video_hosts: [...assets.allowedVideoHosts()] } }));

  R("POST", /^\/v1\/assets$/, async (ctx) => {
    const b = ctx.body || {};
    const contact = getContact(b.contact_id);
    if (!contact) return { status: 404, body: { error: "contact_not_found" } };
    if (!b.brand_id) return { status: 400, body: { error: "brand_id_required" } };
    let fields = b;
    let reviewerNotes = null;
    if (!b.headline || !b.brief) {
      // Checked before any model call, so an ineligible contact costs nothing.
      const blocked = assets.blockedReason(db, ctx.org.id, contact.id, b.brand_id);
      if (blocked) return { status: 409, body: { error: "contact_not_eligible", reason: blocked } };
      const co = getCompany(contact.companyId);
      let remembered = memory.latest(db, co.id, { contactId: contact.id });
      if (!remembered) {
        const report = await AI.deepResearch(co, contact, {});
        memory.remember(db, co.id, contact.id, report);
        meter(ctx.org.id, "research", 4, 0.12, co.id);
        remembered = memory.latest(db, co.id, { contactId: contact.id });
      }
      const brand = (DATA.brands || []).find((x) => x.id === b.brand_id);
      const draft = assets.draftFromResearch(co, contact, remembered, brand);
      reviewerNotes = draft.reviewer_notes;
      fields = Object.assign({}, b, {
        headline: b.headline || draft.headline, brief: b.brief || draft.brief,
        ai_assisted: draft.ai_assisted, generator: draft.generator, research_id: draft.research_id,
        inputs: { company_id: co.id, research_id: draft.research_id },
      });
    }
    const r = assets.create(db, ctx.org.id, fields, { actor: ctx.actor });
    // Research notes go to the reviewer in the response, never onto the page.
    if (r.ok && reviewerNotes) r.reviewer_notes = reviewerNotes;
    return { status: r.ok ? 201 : (r.error === "contact_not_eligible" ? 409 : 400), body: r };
  });

  R("POST", /^\/v1\/assets\/([\w-]+)$/, (ctx, m) => {
    const r = assets.update(db, ctx.org.id, m[1], ctx.body || {}, { actor: ctx.actor });
    return { status: r.ok ? 200 : (r.error === "asset_not_found" ? 404 : 400), body: r };
  });

  R("POST", /^\/v1\/assets\/([\w-]+)\/approve$/, (ctx, m) => {
    const r = assets.approve(db, ctx.org.id, m[1], ctx.body && ctx.body.reviewer);
    return { status: r.ok ? 200 : (r.error === "asset_not_found" ? 404 : r.error === "contact_not_eligible" ? 409 : 400), body: r };
  });

  R("POST", /^\/v1\/assets\/([\w-]+)\/revoke$/, (ctx, m) => {
    const r = assets.revoke(db, ctx.org.id, m[1], ctx.body && ctx.body.reason, { actor: ctx.actor });
    return { status: r.ok ? 200 : 404, body: r };
  });

  R("GET", /^\/p\/([\w-]+)$/, (ctx, m) => {
    const out = assets.page(db, m[1]);
    return { status: out.status, html: out.html, headers: out.headers };
  }, true);
};
