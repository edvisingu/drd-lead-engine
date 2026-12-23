/* Dr. D Lead Engineering System — HTTP API (spec §R).
 * Zero dependencies: node:http + node:sqlite.
 */
const http = require("http");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { URL } = require("url");
const { open, id } = require("../data/db.js");
const consent = require("../compliance/consent.js");
const sending = require("../sending/sending.js");
const importer = require("../data/importer.js");
const readiness = require("../compliance/readiness.js");
const runner = require("../sending/runner.js");
const replies = require("../intel/replies.js");
const sequences = require("../sending/sequences.js");
const calendar = require("../sending/calendar.js");
const { hashToken } = require("../data/seed.js");
const { DATA, ENGINE } = require("../data/shared.js");
const AI = require("../intel/ai.js");
const memory = require("../intel/research-memory.js");
const assets = require("../sending/assets.js");

const ROOT = path.join(__dirname, "..", "..");

/* Is this request from the machine itself? Used to confine the passwordless
 * development fallback. ::ffff:127.0.0.1 is how an IPv4 loopback peer appears
 * on a dual-stack socket, and missing the mapped form would make the check
 * pass for nobody and the fallback useless. */
function isLoopback(req) {
  const a = (req && req.socket && req.socket.remoteAddress) || "";
  if (a === "::1") return true;
  // Anchored dotted-quad, not a "127." prefix: a prefix test also accepts
  // 127.0.0.1.evil.test. remoteAddress is always an IP rather than a name, so
  // that is not reachable in practice, but a security predicate should not
  // depend on that being true elsewhere.
  const v4 = /^(?:::ffff:)?(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(a);
  if (!v4) return false;
  const parts = v4.slice(1).map(Number);
  if (parts.some((n) => n > 255)) return false;
  return parts[0] === 127;
}


/* Response headers applied to static replies too, not only API replies. */
/* Content Security Policy for the app, the API and the /u/ pages (SEC-11).
 * Scripts only from this origin: the client loads its own files and has no
 * inline <script>, so any injected markup cannot run script even if escaping
 * were ever missed. Styles allow 'unsafe-inline' because the client renders
 * style="" attributes, plus Google Fonts. The /p/ personal page sets its own
 * stricter policy (default-src 'none'), which overrides this one. */
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const SEC_HEADERS = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "same-origin",
  "cache-control": "no-store",
  "content-security-policy": CSP,
};

// ---------------------------------------------------------------- security
// PUBLIC=1 (or NODE_ENV=production) means the server is internet-facing:
// an admin password and a stable session secret then become mandatory.
const PUBLIC = process.env.DRD_PUBLIC === "1" || process.env.NODE_ENV === "production";
const ADMIN_PASSWORD = process.env.DRD_ADMIN_PASSWORD || "";
const SESSION_SECRET = process.env.DRD_SESSION_SECRET || crypto.randomBytes(32).toString("hex");
const SESSION_TTL_MS = 1000 * 60 * 60 * 12;
const COOKIE = "drd_session";

if (PUBLIC && !ADMIN_PASSWORD) {
  console.error("REFUSING TO START: DRD_ADMIN_PASSWORD must be set when DRD_PUBLIC=1.");
  console.error("A public deployment without a password would expose the whole API.");
  process.exit(1);
}
if (PUBLIC && !process.env.DRD_SESSION_SECRET) {
  console.error("REFUSING TO START: DRD_SESSION_SECRET must be set when DRD_PUBLIC=1.");
  console.error("Without a stable secret every restart would silently log everyone out.");
  process.exit(1);
}

// Sessions are signed and revocable; see sessions.js (SEC-3).
const sessions = require("./sessions.js");
function readCookie(req, name) {
  const raw = req.headers.cookie || "";
  for (const part of raw.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) {
      // A malformed value ("%", "%zz") makes decodeURIComponent throw. The
      // cookie header is attacker-controlled and read before sign-in, so a
      // throw here was one unauthenticated request away from ending the
      // process. Unreadable means not signed in.
      try { return decodeURIComponent(part.slice(i + 1).trim()); } catch (e) { return null; }
    }
  }
  return null;
}
function isSecureReq(req) {
  return (req.headers["x-forwarded-proto"] || "").split(",")[0].trim() === "https";
}
// Constant-time password comparison, length-safe.
function passwordMatches(given) {
  if (!ADMIN_PASSWORD || typeof given !== "string") return false;
  const a = crypto.createHash("sha256").update(given).digest();
  const b = crypto.createHash("sha256").update(ADMIN_PASSWORD).digest();
  return crypto.timingSafeEqual(a, b);
}
const RATE = { windowMs: 60000, max: 300 };
const buckets = new Map();

/* The passwordless fallback must also be addressed BY a loopback name. A
 * DNS-rebinding page reaches 127.0.0.1 with its own hostname in Host, passes
 * isLoopback (the peer really is local), and, unlike a cross-site write, can
 * read every response. The CSRF check covers writes only. */
function isLoopbackHost(host) {
  const h = String(host || "").toLowerCase().replace(/:\d+$/, "");
  return h === "localhost" || h === "[::1]" || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h);
}

/* The address a public-route rate limit is keyed on. Same trust rule as the
 * login throttle: the proxy header only when the operator has named it. */
function clientAddress(req) {
  const proxyHeader = String(process.env.DRD_TRUSTED_PROXY_HEADER || "").toLowerCase().trim();
  const fromProxy = proxyHeader ? String(req.headers[proxyHeader] || "").split(",")[0].trim() : "";
  return fromProxy || (req.socket && req.socket.remoteAddress) || "unknown";
}

/* Login is a public route, so the per-session limiter above never applied to
 * it and password guessing was unlimited. Failures are counted per client
 * address and across all clients: behind a proxy every client shares one
 * address, and a spoofed one should not buy unlimited guesses either. While
 * locked, the password is not checked at all. The cost is that someone can
 * lock the operator out for one window; that beats an unlimited guess rate. */
const LOGIN_LIMIT = { windowMs: 15 * 60000, perClient: 10, global: 50 };

/* Request bodies were read with no limit, including on the public /u/ and /p/
 * routes, so one request could hold the whole of an arbitrary upload in
 * memory. Public routes need only a few bytes; the CSV import is the largest
 * legitimate body. DRD_MAX_BODY_BYTES raises the authenticated limit. */
const BODY_MAX = Math.max(65536, Number(process.env.DRD_MAX_BODY_BYTES) || 5 * 1024 * 1024);
const PUBLIC_BODY_MAX = 64 * 1024;

/* Read a request body up to `limit` bytes. Resolves {text} or {tooLarge}.
 * Counted while streaming, so a chunked body with no Content-Length is held
 * to the same limit. A client abort rejects; the handler's backstop answers. */
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0, done = false;
    req.on("data", (c) => {
      if (done) return;
      size += c.length;
      if (size > limit) { done = true; req.pause(); resolve({ tooLarge: true }); return; }
      chunks.push(c);
    });
    req.on("end", () => { if (!done) { done = true; resolve({ text: Buffer.concat(chunks).toString("utf8") }); } });
    req.on("error", (e) => { if (!done) { done = true; reject(e); } });
  });
}

/* /u/<token> and /p/<token> carry the only credential a prospect's unsubscribe
 * link and personal page have. Logging them let anyone with log access
 * unsubscribe a prospect or open their page (SEC-8). */
function redactPath(p) {
  return String(p || "").replace(/^\/(u|p)\/[^/?#]+/, "/$1/[token]");
}

function create(opts) {
  opts = opts || {};
  const db = open(opts.dbFile);
  sessions.ensureTable(db);
  // Resolved at call time, so the log can be captured (and checked for leaked tokens).
  const log = opts.quiet ? () => {} : (...a) => console.log(...a);

  /* A fresh database needs its one organization row, or every authenticated
   * route answers 401 and the browser falls back to its demo pipeline. Nothing
   * created it except seed.js (demo data) and the tests, so the documented
   * workaround was seed-then-purge, which risks real rows (BE-13, UI-1).
   * Created disarmed, unidentified, with no autopilot and no data. Readiness
   * still refuses to arm until identity, a mailbox, consented contacts and a
   * clearance exist. Only ever runs on a database with no organizations. */
  if (db.prepare("SELECT COUNT(*) n FROM organizations").get().n === 0) {
    db.prepare("INSERT INTO organizations (id,name,plan,credits_included,credits_used,autopilot,created_at,demo_data,send_armed)" +
      " VALUES ('org_root','My organization','Growth',5000,0,0,?,0,0)").run(Date.now());
    // Campaigns hang off a project; without one the first campaign was a 500 (FIX-7).
    if (db.prepare("SELECT COUNT(*) n FROM projects").get().n === 0) {
      db.prepare("INSERT INTO projects (id,org_id,name,autopilot,created_at) VALUES ('prj_root','org_root','Default',0,?)")
        .run(Date.now());
    }
    log("created the organization record for a new database (disarmed; set sender identity next)");
  }

  // ---------------------------------------------------------------- helpers
  const J = (o) => JSON.stringify(o);
  const parseJSON = (s, d) => { try { return JSON.parse(s); } catch (e) { return d; } };

  // Imported rows have only name, domain, industry, country and city, and
  // JSON.parse(null) is null, not the default. The lists must be lists or
  // research and email generation throw on them (roadmap item 6, AI-3).
  function hydrateCompany(r) {
    if (!r) return null;
    const list = (s) => { const v = parseJSON(s, []); return Array.isArray(v) ? v : []; };
    return { id: r.id, name: r.name, domain: r.domain, industry: r.industry, sub: r.sub,
      country: r.country, region: r.region, city: r.city, size: r.size, revenue: r.revenue,
      founded: r.founded, traffic: r.traffic, tech: list(r.tech_json),
      signals: list(r.signals_json), funding: parseJSON(r.funding_json, null),
      desc: r.description, pains: list(r.pains_json), origin: r.origin };
  }
  const hydrateContact = (r) => r && ({ id: r.id, companyId: r.company_id, name: r.name, title: r.title,
    seniority: r.seniority, department: r.department, email: r.email, emailStatus: r.email_status,
    verified: !!r.verified, phone: r.phone, linkedin: r.linkedin, city: r.city, country: r.country });

  // An id must be a non-empty string. A missing or non-string id was passed to
  // SQLite, which throws on undefined or an object, so a request without an id
  // got a 500 instead of a "not found" (route smoke test after the split).
  const validId = (v) => typeof v === "string" && v.length > 0 && v.length <= 200;
  const getCompany = (cid) => (validId(cid) ? hydrateCompany(db.prepare("SELECT * FROM companies WHERE id=?").get(cid)) : null);
  const getContact = (cid) => (validId(cid) ? hydrateContact(db.prepare("SELECT * FROM contacts WHERE id=?").get(cid)) : null);

  function audit(orgId, actor, action, detail) {
    db.prepare("INSERT INTO audit_logs (id,org_id,actor,action,detail,at) VALUES (?,?,?,?,?,?)")
      .run(id("aud"), orgId, actor, action, detail || "", Date.now());
  }
  function meter(orgId, kind, credits, cost, ref) {
    db.prepare("INSERT INTO usage_events (id,org_id,kind,credits,cost,ref,at) VALUES (?,?,?,?,?,?,?)")
      .run(id("use"), orgId, kind, credits, cost || 0, ref || null, Date.now());
    db.prepare("UPDATE organizations SET credits_used = credits_used + ? WHERE id=?").run(credits, orgId);
  }
  function isSuppressed(orgId, email) {
    if (!email) return false;
    return !!require("../compliance/suppression.js").find(db, email, orgId);
  }
  const EVENTS = ["lead.hot", "lead.replied", "meeting.booked", "campaign.started",
    "campaign.paused", "campaign.completed", "unsubscribe.received"];
  function fireWebhook(orgId, event, payload) {
    const hooks = db.prepare("SELECT * FROM webhooks WHERE org_id=? AND active=1").all(orgId);
    hooks.forEach((h) => {
      if (!parseJSON(h.events_json, []).includes(event)) return;
      // Recorded rather than sent: outbound delivery is the integration point.
      db.prepare("INSERT INTO webhook_deliveries (id,webhook_id,event,payload_json,status,at) VALUES (?,?,?,?,?,?)")
        .run(id("whd"), h.id, event, J(payload), "recorded", Date.now());
    });
  }

  // ------------------------------------------------------------------ routes
  const routes = [];
  const R = (method, pattern, handler, publicRoute) => routes.push({ method, pattern, handler, publicRoute });

  // Route definitions live in server/routes/, one module per area, registered
  // in this order (the first matching route wins). Each receives the same
  // helpers and checks at startup that they are all present.
  const h = { crypto, fs, path, URL, open, id, consent, sending, importer, readiness, runner, replies, sequences, calendar, hashToken, DATA, ENGINE, AI, memory, assets, ROOT, isLoopback, PUBLIC, ADMIN_PASSWORD, SESSION_SECRET, SESSION_TTL_MS, COOKIE, sessions, readCookie, isSecureReq, passwordMatches, LOGIN_LIMIT, db, log, opts, J, parseJSON, hydrateCompany, hydrateContact, getCompany, getContact, audit, meter, isSuppressed, EVENTS, fireWebhook };
  for (const mod of ["core", "discovery", "campaigns", "compliance", "public", "operations"]) {
    require("./routes/" + mod + ".js")(R, h);
  }

  // ------------------------------------------------------------------ HTTP
  const MIME = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript",
    ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml" };

  /* The exact files the browser client needs. An ALLOWLIST, not a directory.
   *
   * This used to serve anything under the repository root, and because static
   * serving happens BEFORE authentication, that made two secrets fetchable by
   * an unauthenticated request even in the hardened posture:
   *
   *   GET /server/.dev-token  -> a live API bearer token, which then grants
   *                              full read and write access to every /v1 route
   *   GET /server/drd.db      -> the whole database: contacts, message bodies,
   *                              consent records, unsubscribe tokens
   *
   * Path traversal was never the hole; `path.normalize` plus the startsWith
   * check held. The hole was that everything legitimately inside the root was
   * public. An allowlist fails closed: a new file is unreachable until it is
   * named here, which is the correct default for a directory that also holds
   * the database.
   */
  // URL path -> file, relative to the repository root. The browser's URLs
  // did not change when the client moved into client/ and the single-file
  // build into dist/; only where they are read from did.
  const PUBLIC_FILES = new Map([
    ["index.html", "client/index.html"],
    // Joined from the per-screen parts in client/app/ (server/lib/client-app.js).
    ["app.js", "client/app/parts.json"],
    ["engine.js", "client/engine.js"],
    ["data.js", "client/data.js"],
    ["workspace.js", "client/workspace.js"],
    ["styles.css", "client/styles.css"],
    ["techtext.js", "client/techtext.js"],
    ["components.js", "client/components.js"],
    ["drd-lead-engine.html", "dist/drd-lead-engine.html"],
    // Vendored browser libraries (client/vendor/README.md): served by exact path,
    // never the directory, so the licences and README beside them are not.
    ["vendor/anime.min.js", "client/vendor/anime.min.js"],
    ["vendor/echarts.common.min.js", "client/vendor/echarts.common.min.js"],
  ]);

  function serveStatic(req, res, pathname) {
    const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
    // No directory listing and no traversal to reason about: the request path
    // must equal an allowlist entry exactly.
    if (!PUBLIC_FILES.has(rel)) {
      res.writeHead(404, Object.assign({ "content-type": "text/plain" }, SEC_HEADERS));
      return res.end("Not found");
    }
    const file = path.join(ROOT, PUBLIC_FILES.get(rel));
    // Belt and braces: the allowlist already forbids traversal, but a future
    // edit to it should not be able to reintroduce one.
    if (!file.startsWith(ROOT + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404, Object.assign({ "content-type": "text/plain" }, SEC_HEADERS));
      return res.end("Not found");
    }
    if (rel === "app.js") {
      res.writeHead(200, Object.assign({ "content-type": MIME[".js"] }, SEC_HEADERS));
      return res.end(require("../lib/client-app.js").joinApp());
    }
    const type = MIME[path.extname(file)];
    if (!type) {
      // Never fall back to application/octet-stream: an unknown type means an
      // unexpected file, which should not be served at all.
      res.writeHead(404, Object.assign({ "content-type": "text/plain" }, SEC_HEADERS));
      return res.end("Not found");
    }
    res.writeHead(200, Object.assign({ "content-type": type }, SEC_HEADERS));
    fs.createReadStream(file).pipe(res);
  }

  const handle = async (req, res) => {
    const started = Date.now();
    const u = new URL(req.url, "http://localhost");
    const SEC = {
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
      "referrer-policy": "same-origin",
      "content-security-policy": CSP,
    };
    if (PUBLIC) SEC["strict-transport-security"] = "max-age=31536000; includeSubDomains";

    const send = (status, body, extra) => {
      const payload = J(body);
      res.writeHead(status, Object.assign({
        "content-type": "application/json",
        "content-length": Buffer.byteLength(payload),
        "cache-control": "no-store",
      }, SEC, extra || {}));
      res.end(payload);
      log(`${req.method} ${redactPath(u.pathname)} ${status} ${Date.now() - started}ms`);
    };
    // A recipient clicking an unsubscribe link gets a page, not JSON.
    const sendHtml = (status, html, extra) => {
      res.writeHead(status, Object.assign({
        "content-type": "text/html; charset=utf-8",
        "content-length": Buffer.byteLength(html),
        "cache-control": "no-store",
      }, SEC, extra || {}));
      res.end(html);
      log(`${req.method} ${redactPath(u.pathname)} ${status} ${Date.now() - started}ms`);
    };

    // Browsers request this unprompted on every page load. Without it the
    // access log carries a 404 per visit, which is noise that hides real ones.
    if (u.pathname === "/favicon.ico" || u.pathname === "/favicon.svg") {
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">' +
        '<rect width="32" height="32" rx="4" fill="#C9A84C"/>' +
        '<text x="16" y="22" font-family="Montserrat,sans-serif" font-size="15" font-weight="800" ' +
        'text-anchor="middle" fill="#0A1628">DD</text></svg>';
      res.writeHead(200, Object.assign({
        "content-type": "image/svg+xml",
        "cache-control": "public, max-age=86400",
      }, SEC));
      return res.end(svg);
    }

    if (u.pathname === "/config.js") {
      // The browser authenticates with an httpOnly session cookie. No key is
      // ever shipped to the client; API keys are for server-to-server callers.
      const js = 'window.DRD_API_BASE="";window.DRD_AUTH="cookie";window.DRD_LOGIN_REQUIRED=' +
        (ADMIN_PASSWORD ? "true" : "false") + ";";
      res.writeHead(200, Object.assign({ "content-type": "text/javascript", "cache-control": "no-store" }, SEC));
      return res.end(js);
    }
    // Routed paths are the API under /v1/, the public unsubscribe handler
    // at /u/<token>, and the public personalised page at /p/<token>.
    // Everything else is a static asset. The unsubscribe path
    // is deliberately short and outside /v1/: it appears in the body of every
    // message we send, and it must work for a recipient with no session.
    const ROUTED = /^\/(v1\/|u\/|p\/)/;
    if (!ROUTED.test(u.pathname)) return serveStatic(req, res, u.pathname);

    const route = routes.find((r) => r.method === req.method && r.pattern.test(u.pathname));
    if (!route) return send(404, { error: "not_found", path: u.pathname });

    // ---- identity: session cookie (browser) or bearer key (server-to-server)
    let org = null, actor = "api", rateKey = null;
    const authHeader = req.headers.authorization || "";
    const bearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null;

    if (bearer) {
      const key = db.prepare("SELECT * FROM api_keys WHERE token_hash=? AND revoked=0").get(hashToken(bearer));
      if (!key) return send(401, { error: "invalid_token" });
      // Contacts, companies and several other tables carry no org_id, and the
      // browser session always resolves to the first organization, so this
      // server is single-tenant. A key for any other org would read and change
      // the primary org's records; refuse it rather than pretend to scope it.
      const primary = db.prepare("SELECT id FROM organizations ORDER BY created_at LIMIT 1").get();
      if (!primary || key.org_id !== primary.id)
        return send(403, { error: "org_not_supported", message: "This server serves a single organization." });
      db.prepare("UPDATE api_keys SET last_used_at=? WHERE id=?").run(Date.now(), key.id);
      org = db.prepare("SELECT * FROM organizations WHERE id=?").get(key.org_id);
      actor = key.name; rateKey = key.id;
    } else if (sessions.verify(db, SESSION_SECRET, readCookie(req, COOKIE))) {
      org = db.prepare("SELECT * FROM organizations ORDER BY created_at LIMIT 1").get();
      actor = "browser"; rateKey = "session";
    } else if (!ADMIN_PASSWORD && !PUBLIC && isLoopback(req) && isLoopbackHost(req.headers.host)) {
      // Local development with no password set: treat the browser as the
      // owner. LOOPBACK ONLY. Without the address check this granted full
      // owner access, unauthenticated, to anything that could reach the port
      // — and the listener defaults to every interface, so that was the whole
      // local network, with the power to read the contact graph, change
      // suppressions and arm sending.
      org = db.prepare("SELECT * FROM organizations ORDER BY created_at LIMIT 1").get();
      actor = "local"; rateKey = "local";
    }

    if (!route.publicRoute && !org) {
      return send(401, { error: "unauthorized",
        message: "Sign in, or send Authorization: Bearer <api key>." });
    }

    /* CSRF. A browser attaches the session cookie (or, with no password, is
     * the loopback owner) whatever site made the request. SameSite=Lax was the
     * only defence, and a text/plain body was parsed as JSON, so another page
     * could post state changes (SEC-4). For these ambient credentials only:
     * refuse a foreign Origin, and require a JSON body. Bearer API keys are
     * not ambient and are unaffected; public routes (/u/ forms) are exempt. */
    if ((actor === "browser" || actor === "local") && !route.publicRoute &&
        req.method !== "GET" && req.method !== "HEAD" && req.method !== "OPTIONS") {
      const origin = req.headers.origin;
      if (origin) {
        let same = false;
        // Both sides through the URL parser with the Origin's scheme, so case
        // and a spelled-out default port compare equal (roadmap item 19,
        // FIX-8). A Host carrying userinfo, a path or spaces never matches.
        try {
          const o = new URL(origin), host = String(req.headers.host || "");
          same = !!host && !/[@/\\?#\s]/.test(host) && o.host === new URL(o.protocol + "//" + host).host;
        } catch (e) { same = false; }
        if (!same) return send(403, { error: "cross_site_request", message: "Requests from another site are refused." });
      }
      const hasBody = Number(req.headers["content-length"] || 0) > 0 || !!req.headers["transfer-encoding"];
      if (hasBody && !String(req.headers["content-type"] || "").toLowerCase().startsWith("application/json")) {
        return send(415, { error: "json_required", message: "Send the body as application/json." });
      }
    }

    // Public routes are limited per client address and never share the
    // operator's bucket: with no password every loopback request is "local",
    // so unsubscribe traffic used to spend the operator's allowance, and an
    // anonymous caller had no limit at all.
    const bucketKey = route.publicRoute ? "ip:" + clientAddress(req) : rateKey;
    if (bucketKey) {
      const now = Date.now();
      if (buckets.size > 10000) {
        for (const [k, v] of buckets) if (now - v.start > RATE.windowMs) buckets.delete(k);
      }
      const b = buckets.get(bucketKey) || { start: now, n: 0 };
      if (now - b.start > RATE.windowMs) { b.start = now; b.n = 0; }
      b.n++; buckets.set(bucketKey, b);
      if (b.n > RATE.max) return send(429, { error: "rate_limited", retry_after_ms: RATE.windowMs - (now - b.start) });
    }

    // body
    let body = {};
    if (req.method === "POST" || req.method === "PATCH" || req.method === "PUT") {
      const limit = route.publicRoute ? PUBLIC_BODY_MAX : BODY_MAX;
      const tooLarge = () => {
        // Close the connection rather than read the rest of an oversized body.
        res.on("finish", () => req.destroy());
        return send(413, { error: "payload_too_large", limit_bytes: limit }, { connection: "close" });
      };
      if (Number(req.headers["content-length"]) > limit) return tooLarge();
      const got = await readBody(req, limit);
      if (got.tooLarge) return tooLarge();
      const raw = got.text;
      // RFC 8058 one-click unsubscribe is a form POST
      // ("List-Unsubscribe=One-Click"), and so is a browser form. Parsing every
      // body as JSON answered those with 400 invalid_json, before routing, so
      // Gmail's own Unsubscribe button suppressed nobody. Forms are parsed as
      // forms; everything else must be JSON.
      const ctype = String(req.headers["content-type"] || "").toLowerCase();
      if (raw && ctype.startsWith("application/x-www-form-urlencoded")) {
        body = Object.fromEntries(new URLSearchParams(raw));
      } else if (raw) {
        body = parseJSON(raw, null);
        if (body === null) {
          // A public route (the /u/ one-click unsubscribe above all) must not
          // refuse a body it does not need: RFC 8058's own example posts
          // multipart/form-data, which still got 400 here (FIX-6). Those routes
          // read nothing from a non-JSON body, so treat it as empty.
          if (route.publicRoute) body = {};
          else return send(400, { error: "invalid_json" });
        } else if (typeof body !== "object" || Array.isArray(body)) {
          // Valid JSON that is not an object ("text", 42, [..]) reached
          // handlers that read fields from it and ended as a 500.
          if (route.publicRoute) body = {};
          else return send(400, { error: "invalid_body", message: "The request body must be a JSON object." });
        }
      }
    }

    try {
      const m = u.pathname.match(route.pattern);
      const out = await route.handler({ org, actor, body, query: u.searchParams, req }, m);
      if (out.html !== undefined) sendHtml(out.status, out.html, out.headers);
      else send(out.status, out.body, out.headers);
    } catch (e) {
      log("ERROR", redactPath(u.pathname), e.message);
      // The detail stays in the server log. The caller may be anonymous (/u/,
      // /p/), and error text can name tables, files or variables (SEC-10).
      send(500, { error: "internal_error", message: "Something went wrong on the server. It has been logged." });
    }
  };

  /* Backstop. The handler is async, so anything it throws outside its own
   * try (auth, cookie parsing, URL parsing, body reading) becomes a rejected
   * Promise, and on Node 22 an unhandled rejection ends the process: one bad
   * request took the whole server down. Answer 500 instead, and say nothing
   * about the cause to a caller who may not be signed in. */
  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      log("ERROR", req.method, redactPath(req.url && req.url.split("?")[0]), (e && e.message) || String(e));
      if (res.headersSent) { res.destroy(); return; }
      const payload = JSON.stringify({ error: "internal_error" });
      res.writeHead(500, { "content-type": "application/json", "content-length": Buffer.byteLength(payload),
        "cache-control": "no-store", "x-content-type-options": "nosniff" });
      res.end(payload);
    });
  });

  server.on("close", () => { try { db.close(); } catch (e) {} });
  return server;
}

if (require.main === module) {
  const port = +(process.env.PORT || 8787);
  // Default to loopback when there is no password and no explicit public
  // intent. Binding every interface by default put an unauthenticated
  // owner-access surface on the local network.
  const defaultHost = (!process.env.DRD_ADMIN_PASSWORD && !process.env.DRD_PUBLIC)
    ? "127.0.0.1" : "0.0.0.0";
  const host = process.env.HOST || defaultHost;

  // An empty database is the CORRECT state for a live deployment. This used to
  // autoseed generated companies and contacts "so the deployment is never an
  // empty shell", which is precisely wrong once the system can contact real
  // people: it fills production with fiction and makes every number on the
  // dashboard meaningless. Demo data is now explicit and opt-in.
  try {
    const { DEFAULT_DB } = require("../data/db.js");
    const probe = require("../data/db.js").open();
    const n = probe.prepare("SELECT COUNT(*) n FROM companies").get().n;
    const demo = probe.prepare("SELECT COUNT(*) n FROM contacts WHERE origin='demo'").get().n;
    probe.close();
    if (n === 0 && process.env.DRD_DEMO) {
      console.log("DRD_DEMO set and database empty — seeding sample data into " + DEFAULT_DB);
      const out = require("../data/seed.js").seed();
      console.log("Seeded:", JSON.stringify(out.counts));
      console.log("NOTE: this data is generated and can never be sent to.");
      if (!process.env.DRD_ADMIN_PASSWORD) console.log("API token:", out.token);
    } else if (n === 0) {
      console.log("Database is empty. Import real contacts with consent provenance:");
      console.log("  GET  /v1/import/template   then   POST /v1/import");
      console.log("  (set DRD_DEMO=1 to seed generated sample data for a demo instead)");
    }
    if (demo > 0) {
      console.log("WARNING: " + demo + " generated sample contacts present. They can never be");
      console.log("         sent to, but they make analytics meaningless. Remove with:");
      console.log("         node server/data/purge-demo.js");
    }
  } catch (e) {
    console.error("Database check failed:", e.message);
  }

  // Mark this database as served, so a restore refuses to replace it under a
  // running server (it would lose every write after the rename, unsubscribes
  // included). Removed on exit; a lock left by a crash names a dead pid and is
  // ignored by restore.
  try { require("../data/backup.js").holdServerLock(require("../data/db.js").DEFAULT_DB); }
  catch (e) { console.error("Could not write the server lock:", e.message); }

  // Register job handlers before the loop starts, so an enqueued job never
  // finds its kind unregistered and dies as a deployment error.
  {
    const db0 = require("../data/db.js").open();
    replies.registerJobs(runner);
    // Also registers campaign.followup, the out-of-office return marker.
    sequences.registerJobs(runner);
    // Schedule (or revive) one recurring reply poll per Gmail mailbox before
    // the loop starts. Reading replies sends nothing.
    try {
      const polls = replies.ensurePolling(db0, runner);
      if (polls.length) console.log("reply polling scheduled for " + polls.length + " Gmail mailbox(es)");
    } catch (e) { console.error("Could not schedule reply polling:", e.message); }
    const stop = runner.start(db0, { pollMs: 10000 });
    process.on("SIGTERM", stop);
    process.on("SIGINT", stop);
    console.log("job runner started (handlers: " + runner.registered().join(", ") + ")");
  }

  const server = create();
  server.listen(port, host, () =>
    console.log(`Dr. D Lead Engineering API on ${host}:${port}  (AI: ${AI.provider()}, public: ${PUBLIC})`));

  // Graceful shutdown so SQLite closes cleanly on redeploy.
  const bye = (sig) => () => { console.log(sig + " received, closing."); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 5000); };
  process.on("SIGTERM", bye("SIGTERM"));
  process.on("SIGINT", bye("SIGINT"));
}
module.exports = { create };
