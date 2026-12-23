#!/usr/bin/env node
/* Asserts that the static handler cannot leak anything it should not.
 *
 *   node server/test/exposure.test.js
 *
 * This exists because of a real, reproduced vulnerability. Static files were
 * served from the whole repository root, and static serving happens BEFORE
 * authentication, so an unauthenticated request could fetch:
 *
 *   GET /server/.dev-token  -> a live API bearer token, which then granted
 *                              full read and write access to every /v1 route
 *   GET /server/drd.db      -> the entire database: contacts, message bodies,
 *                              consent records, unsubscribe tokens
 *
 * It worked in the hardened posture too (public mode with a password set),
 * because the request never reached the auth check. Path traversal was never
 * the hole: normalisation held. The hole was that everything legitimately
 * inside the root was public.
 *
 * The fix is an allowlist, which fails closed. These tests reproduce the
 * original exploit and require it to fail.
 */
"use strict";
require("./support/clean-env.js"); // QA-17: no real credentials or auth settings from the shell
const { finish } = require("./support/exit.js");

const fs = require("fs");
const os = require("os");
const pathm = require("path");

let pass = 0, fail = 0; const failures = [];
const ok = (n, c, d) => { if (c) { pass++; console.log("  \x1b[32mPASS\x1b[0m " + n); }
  else { fail++; failures.push(n); console.log("  \x1b[31mFAIL\x1b[0m " + n + (d ? " — " + d : "")); } };
const section = (t) => console.log("\n\x1b[1m" + t + "\x1b[0m");

const dir = fs.mkdtempSync(pathm.join(os.tmpdir(), "drd-exp-"));
const dbFile = pathm.join(dir, "e.db");
process.env.DRD_DB_PATH = dbFile;
process.env.DRD_PUBLIC = "1";
process.env.DRD_ADMIN_PASSWORD = "a-long-test-password";
// Public mode refuses to start without a stable session secret, which is the
// correct guard; supply one for the test.
process.env.DRD_SESSION_SECRET = "test-session-secret-not-a-real-one";
process.env.DRD_PUBLIC_URL = "https://leads.example.invalid";

const { open } = require("../data/db.js");
const db = open(dbFile);
db.prepare("INSERT INTO organizations (id,name,plan,credits_included,credits_used,autopilot,created_at) VALUES ('org_root','T','Growth',5000,0,1,?)").run(Date.now());
db.prepare("INSERT INTO users (id,org_id,email,name,role,created_at) VALUES ('u','org_root','a@b.c','A','owner',?)").run(Date.now());
db.close();

// A decoy secret in the served directory, so the test does not depend on a
// real .dev-token existing in this checkout.
const decoy = pathm.join(__dirname, "..", ".dev-token");
const hadDecoy = fs.existsSync(decoy);
if (!hadDecoy) fs.writeFileSync(decoy, "drd_live_SECRET_SENTINEL_VALUE");

const srv = require("../api/server.js").create();
srv.listen(0, "127.0.0.1", async () => {
  const base = "http://127.0.0.1:" + srv.address().port;
  const get = async (p) => { const r = await fetch(base + p); return { status: r.status, text: await r.text(), ct: r.headers.get("content-type") || "" }; };

  section("Secrets inside the served directory are unreachable");
  {
    const t = await get("/server/.dev-token");
    ok("the dev token 404s", t.status === 404, t.status + " " + t.text.slice(0, 40));
    ok("no token value appears in the body", !/drd_live_/.test(t.text), t.text.slice(0, 60));

    const d = await get("/server/drd.db");
    ok("the default database path 404s", d.status === 404, d.status);
    // And the one actually in use, by basename.
    const d2 = await get("/" + pathm.basename(dbFile));
    ok("the live database basename 404s", d2.status === 404, d2.status);

    for (const p of ["/package.json", "/server/data/db.js", "/server/sending/sending.js",
                     "/campaigns/drdsports.json", "/docs/COMPLIANCE.md", "/.gitignore",
                     "/server/compliance/consent.js", "/reports/Smartlead%20feature%20gap%20analysis.md"]) {
      const r = await get(p);
      ok("not served: " + p, r.status === 404, r.status);
    }
  }

  section("Traversal attempts fail, in every encoding");
  {
    for (const p of ["/../package.json", "/..%2fpackage.json", "/%2e%2e/package.json",
                     "/server/../server/.dev-token", "/./server/.dev-token",
                     "/....//package.json", "/%2e%2e%2fserver%2f.dev-token"]) {
      const r = await get(p);
      ok("blocked: " + p, r.status === 404 || r.status === 400, r.status);
    }
  }

  section("The client's own files are still served");
  {
    for (const [p, ct] of [["/", "text/html"], ["/index.html", "text/html"],
                           ["/app.js", "text/javascript"], ["/styles.css", "text/css"],
                           ["/engine.js", "text/javascript"]]) {
      const r = await get(p);
      ok("served: " + p + " as " + ct, r.status === 200 && r.ct.includes(ct),
        r.status + " " + r.ct);
    }
    // Vendored libraries (client/vendor/README.md): the two scripts are served by
    // exact name; the directory, its licences and README are not.
    for (const p of ["/vendor/anime.min.js", "/vendor/echarts.common.min.js", "/techtext.js", "/components.js"]) {
      const v = await get(p);
      ok("served: " + p + " as text/javascript", v.status === 200 && v.ct.includes("text/javascript"), v.status + " " + v.ct);
    }
    for (const p of ["/vendor/", "/vendor/README.md", "/vendor/LICENSE-echarts.txt", "/client/app.js", "/client/index.html", "/dist/drd-lead-engine.html", "/vendor/x.js"]) {
      ok("not served: " + p, (await get(p)).status === 404);
    }
    // QA-16 (F1): was ok(..., true). Checked on the HTML page as well as a script.
    const page = await fetch(base + "/index.html");
    ok("nosniff is set on static replies", page.status === 200 && page.headers.get("x-content-type-options") === "nosniff",
      page.status + " " + page.headers.get("x-content-type-options"));
    const probe = await fetch(base + "/app.js");
    ok("x-content-type-options present", probe.headers.get("x-content-type-options") === "nosniff",
      probe.headers.get("x-content-type-options"));
  }

  section("The API still requires authentication");
  {
    const r = await get("/v1/suppressions");
    ok("suppressions needs auth", r.status === 401, r.status);
    const r2 = await get("/v1/readiness");
    ok("readiness needs auth", r2.status === 401, r2.status);
    const r3 = await fetch(base + "/v1/readiness/arm", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ armed: true }) });
    ok("arming needs auth", r3.status === 401, r3.status);
  }

  section("The passwordless owner fallback is loopback-only");
  {
    // Simulated rather than networked: assert the predicate directly, since a
    // second interface is not available in a sandbox.
    const mod = fs.readFileSync(pathm.join(__dirname, "..", "api", "server.js"), "utf8");
    ok("the fallback is guarded by isLoopback",
      /!ADMIN_PASSWORD && !PUBLIC && isLoopback\(req\)/.test(mod));
    ok("the default bind is loopback without a password",
      /DRD_ADMIN_PASSWORD && !process\.env\.DRD_PUBLIC\)[\s\S]{0,60}127\.0\.0\.1/.test(mod));
    const fn = new Function("req", mod.slice(mod.indexOf("function isLoopback"),
      mod.indexOf("/* Response headers")).replace("function isLoopback(req) {", "") .replace(/}\s*$/, ""));
    const probe = (addr) => fn({ socket: { remoteAddress: addr } });
    ok("127.0.0.1 is loopback", probe("127.0.0.1") === true);
    ok("::1 is loopback", probe("::1") === true);
    ok("the IPv4-mapped form is loopback", probe("::ffff:127.0.0.1") === true);
    ok("a LAN address is NOT loopback", probe("192.168.1.50") === false);
    ok("a public address is NOT loopback", probe("203.0.113.7") === false);
    ok("an empty address is NOT loopback", probe("") === false);
    ok("a hostname lookalike is NOT loopback", probe("127.0.0.1.evil.test") === false);
    ok("an out-of-range octet is NOT loopback", probe("127.0.0.999") === false);
    ok("a non-loopback 10.x is NOT loopback", probe("10.0.0.1") === false);
    ok("127.1.2.3 IS loopback (the whole /8)", probe("127.1.2.3") === true);
  }

  section("One bad request cannot take the server down");
  {
    // Each of these used to end the process: the async handler threw outside
    // its own try, and an unhandled rejection exits Node 22. The suite runs
    // the server in this process, so a regression kills the suite too.
    for (const bad of ["%", "%zz", "%E0%A4%A"]) {
      const r = await fetch(base + "/v1/suppressions", { headers: { cookie: "drd_session=" + bad } });
      ok("a malformed session cookie (" + bad + ") is just not signed in", r.status === 401, r.status);
    }
    const pub = await fetch(base + "/u/doesnotexist", { headers: { cookie: "x=1; drd_session=%" } });
    ok("a malformed cookie on a public route is ignored", pub.status === 404, pub.status);

    // A client that starts a POST body and drops the connection: flaky mobile
    // networks do this, and so can anyone, on the public unsubscribe route.
    await new Promise((resolve) => {
      const s = require("net").connect(srv.address().port, "127.0.0.1", () => {
        s.write("POST /u/abc HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: 1000\r\n\r\n{\"a\":");
        setTimeout(() => { s.destroy(); setTimeout(resolve, 100); }, 50);
      });
      s.on("error", () => {});
    });
    const after = await get("/v1/readiness");
    ok("the server still answers after a client aborts mid-body", after.status === 401, after.status);
  }

  section("Cross-site requests cannot ride the operator's session (CSRF)");
  {
    // SameSite=Lax was the only defence, and a text/plain body was parsed as
    // JSON, so a page on another site could make state changes (SEC-4).
    const li = await fetch(base + "/v1/auth/login", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: "a-long-test-password" }) });
    const cookie = (li.headers.get("set-cookie") || "").split(";")[0];
    const post = (headers, body) => fetch(base + "/v1/suppressions", { method: "POST", headers: Object.assign({ cookie }, headers), body });
    const evil = await post({ "content-type": "application/json", origin: "https://evil.example" }, JSON.stringify({ value: "csrf1@x.example" }));
    ok("a foreign Origin is refused", evil.status === 403, evil.status);
    const plain = await post({ "content-type": "text/plain" }, JSON.stringify({ value: "csrf2@x.example" }));
    ok("a text/plain body is refused for a cookie session", plain.status === 415, plain.status);
    const same = await post({ "content-type": "application/json", origin: base }, JSON.stringify({ value: "csrf3@x.example" }));
    ok("the app's own origin still works", same.status === 201, same.status);
    const noOrigin = await post({ "content-type": "application/json" }, JSON.stringify({ value: "csrf4@x.example" }));
    ok("a same-site request with no Origin header still works", noOrigin.status === 201, noOrigin.status);

    // Roadmap item 19 (FIX-8): Host was compared to the Origin's host as raw
    // text, so `Host: LOCALHOST:port`, or a default port spelled out on one
    // side only, refused the app's own requests. fetch cannot set Host.
    const port = new URL(base).port;
    const rawPost = (host, origin, value) => new Promise((resolve) => {
      const body = JSON.stringify({ value });
      const rq = require("http").request({ host: "127.0.0.1", port, path: "/v1/suppressions", method: "POST",
        headers: { host, origin, cookie, "content-type": "application/json", "content-length": Buffer.byteLength(body) } },
        (res) => { res.resume(); resolve(res.statusCode); });
      rq.on("error", () => resolve(0));
      rq.end(body);
    });
    ok("Host is compared case-insensitively", await rawPost("LOCALHOST:" + port, "http://localhost:" + port, "csrf5@x.example") === 201);
    ok("a default port on the Host side only still matches", await rawPost("localhost:80", "http://localhost", "csrf6@x.example") === 201);
    ok("a default port on the Origin side only still matches", await rawPost("localhost", "http://localhost:80", "csrf7@x.example") === 201);
    ok("a different port is still refused", await rawPost("localhost:" + port, "http://localhost:1", "csrf8@x.example") === 403);
    ok("a different host is still refused", await rawPost("localhost:" + port, "http://evil.localhost:" + port, "csrf9@x.example") === 403);
    ok("a Host with userinfo is refused", await rawPost("x@evil.example", "http://evil.example", "csrf10@x.example") === 403);
  }

  section("Logging out ends the session on the server (SEC-3)");
  {
    // The cookie was a signed expiry with nothing stored server-side, so
    // logout only cleared it in that browser; a copied cookie stayed valid
    // for 12 hours.
    const srv6 = require("../api/server.js").create({ quiet: true, loginLimit: { perClient: 1000, global: 1000 } });
    await new Promise((r) => srv6.listen(0, "127.0.0.1", r));
    const b6 = "http://127.0.0.1:" + srv6.address().port;
    const login6 = async () => ((await fetch(b6 + "/v1/auth/login", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: "a-long-test-password" }) })).headers.get("set-cookie") || "").split(";")[0];
    const c1 = await login6(), c2 = await login6();
    const me = async (cookie) => (await fetch(b6 + "/v1/suppressions", { headers: { cookie } })).status;
    ok("a fresh session works", (await me(c1)) === 200 && (await me(c2)) === 200);
    const out = await fetch(b6 + "/v1/auth/logout", { method: "POST", headers: { cookie: c1 } });
    ok("logout succeeds", out.status === 200, out.status);
    ok("the logged-out cookie no longer works, even if it was copied", (await me(c1)) === 401, await me(c1));
    ok("another session is unaffected", (await me(c2)) === 200);
    await new Promise((r) => srv6.close(r));
  }

  section("Behind a trusted proxy, each client has its own login budget (SEC-7)");
  {
    // Behind Fly every request comes from the proxy's address, so ten wrong
    // passwords locked everyone out. With DRD_TRUSTED_PROXY_HEADER set, the
    // proxy's client-IP header is the key. Unset, the header is ignored
    // (anyone could forge it when the app is reachable directly).
    const srv4 = require("../api/server.js").create({ quiet: true, loginLimit: { perClient: 2, global: 1000 } });
    await new Promise((r) => srv4.listen(0, "127.0.0.1", r));
    const b4 = "http://127.0.0.1:" + srv4.address().port;
    const tryLogin = (ip) => fetch(b4 + "/v1/auth/login", { method: "POST",
      headers: { "content-type": "application/json", "fly-client-ip": ip }, body: JSON.stringify({ password: "wrong" }) }).then((r) => r.status);
    process.env.DRD_TRUSTED_PROXY_HEADER = "fly-client-ip";
    const attacker = [await tryLogin("203.0.113.9"), await tryLogin("203.0.113.9"), await tryLogin("203.0.113.9")];
    const operator = await tryLogin("198.51.100.4");
    ok("the guessing client is throttled", attacker.join(",") === "401,401,429", attacker.join(","));
    ok("another client behind the same proxy is not locked out", operator === 401, operator);
    delete process.env.DRD_TRUSTED_PROXY_HEADER;
    await new Promise((r) => srv4.close(r));
    const srv5 = require("../api/server.js").create({ quiet: true, loginLimit: { perClient: 2, global: 1000 } });
    await new Promise((r) => srv5.listen(0, "127.0.0.1", r));
    const b5 = "http://127.0.0.1:" + srv5.address().port;
    const forgedLogin = (ip) => fetch(b5 + "/v1/auth/login", { method: "POST",
      headers: { "content-type": "application/json", "fly-client-ip": ip }, body: JSON.stringify({ password: "wrong" }) }).then((r) => r.status);
    const forged = [await forgedLogin("192.0.2.1"), await forgedLogin("192.0.2.2"), await forgedLogin("192.0.2.3")];
    ok("without the setting, a forged header buys no extra attempts", forged.join(",") === "401,401,429", forged.join(","));
    await new Promise((r) => srv5.close(r));
  }

  section("Every response carries a Content Security Policy (SEC-11)");
  {
    for (const [label, url] of [["the app page", "/"], ["a static script", "/app.js"], ["the API", "/v1/health"], ["the unsubscribe page", "/u/doesnotexist"]]) {
      const r = await fetch(base + url, { headers: { accept: "text/html" } });
      const csp = r.headers.get("content-security-policy") || "";
      ok(label + ": scripts only from this origin, never framed",
        /script-src 'self'/.test(csp) && /frame-ancestors 'none'/.test(csp) && /object-src 'none'/.test(csp) && !/unsafe-eval/.test(csp), csp || "(none)");
    }
    const idx = await fetch(base + "/");
    ok("the app page cannot be framed (X-Frame-Options)", idx.headers.get("x-frame-options") === "DENY", idx.headers.get("x-frame-options"));
  }

  section("Prospect tokens never reach the logs");
  {
    // Anyone who can read the access log could otherwise unsubscribe a
    // prospect or open their personal page (SEC-8). Capture what the server
    // actually logs for /u/ and /p/ requests.
    const lines = [];
    const realLog = console.log, realErr = console.error;
    console.log = (...a) => { lines.push(a.join(" ")); };
    console.error = (...a) => { lines.push(a.join(" ")); };
    const T1 = "tok" + "AbCdEf0123456789secretU", T2 = "tok" + "ZyXwVu9876543210secretP";
    await fetch(base + "/u/" + T1);
    await fetch(base + "/u/" + T1, { method: "POST" });
    await fetch(base + "/p/" + T2);
    await new Promise((r) => setTimeout(r, 50));
    console.log = realLog; console.error = realErr;
    ok("the requests were logged at all", lines.some((l) => /\/u\/\[token\]/.test(l)) && lines.some((l) => /\/p\/\[token\]/.test(l)), lines.join(" | "));
    ok("no token appears in any log line", !lines.some((l) => l.includes(T1) || l.includes(T2)), lines.join(" | "));
  }

  section("A brand-new empty database is usable without seed-and-purge");
  {
    // There used to be no code path that created the organizations row, so a
    // fresh install answered 401 to everything after sign-in and the UI fell
    // back to its in-browser demo pipeline (BE-13, UI-1).
    const freshDb = pathm.join(fs.mkdtempSync(pathm.join(os.tmpdir(), "drd-fresh-")), "fresh.db");
    const srv3 = require("../api/server.js").create({ quiet: true, dbFile: freshDb });
    await new Promise((r) => srv3.listen(0, "127.0.0.1", r));
    const b3 = "http://127.0.0.1:" + srv3.address().port;
    const li = await fetch(b3 + "/v1/auth/login", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: "a-long-test-password" }) });
    const cookie = (li.headers.get("set-cookie") || "").split(";")[0];
    const rd = await fetch(b3 + "/v1/readiness?skip_dns=1", { headers: { cookie } });
    const rj = await rd.json().catch(() => ({}));
    ok("after sign-in, a fresh install answers authenticated routes", li.status === 200 && rd.status === 200, li.status + "/" + rd.status);
    ok("it starts disarmed and cannot arm", rj.armed === false && rj.canArm === false, JSON.stringify({ armed: rj.armed, canArm: rj.canArm }));
    const { open: open3 } = require("../data/db.js");
    const d3 = open3(freshDb);
    const orgRow = d3.prepare("SELECT COUNT(*) n, MAX(send_armed) armed FROM organizations").get();
    const demo = d3.prepare("SELECT COUNT(*) n FROM contacts").get().n;
    d3.close();
    ok("exactly one org, disarmed, and no demo data was added", orgRow.n === 1 && orgRow.armed === 0 && demo === 0, JSON.stringify({ orgRow, demo }));
    const camp = await fetch(b3 + "/v1/campaigns", { method: "POST", headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ name: "First campaign" }) });
    ok("the first campaign can be created on a fresh install (FIX-7)", camp.status === 201, camp.status);
    await new Promise((r) => srv3.close(r));
  }

  section("Request bodies are capped, public routes most tightly");
  {
    // The body declares 100 KB but only a few bytes are written: the cap
    // refuses on Content-Length before reading anything. Pushing the full body
    // from inside the server's own process lost the 413 on Windows (the client
    // is still writing when the server closes the socket, so it reads nothing;
    // docs/HANDOFF-windows-parity.md section 5). The streaming check below
    // covers bytes that really arrive.
    const declared = await new Promise((resolve) => {
      const rq = require("http").request(base + "/u/abc", { method: "POST",
        headers: { "content-type": "application/json", "content-length": String(100 * 1024) } },
        (res) => { res.resume(); resolve(res.statusCode); });
      rq.on("error", () => resolve(0));
      rq.setTimeout(3000, () => { rq.destroy(); resolve(-1); });
      rq.write("{\"x\":\"");
    });
    ok("an oversized body on a public route is refused with 413", declared === 413, declared);
    // No Content-Length: the limit is counted while streaming. Chunks go out
    // one at a time and stop once the server answers, so the client can read
    // the 413 before the server closes the connection; a status already read
    // is kept even if the socket then resets.
    const status = await new Promise((resolve) => {
      let got = "", seen = 0;
      const s = require("net").connect(srv.address().port, "127.0.0.1", async () => {
        s.write("POST /u/abc HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n");
        const chunk = "y".repeat(16 * 1024);
        for (let i = 0; i < 8 && !seen && !s.destroyed; i++) {
          s.write(chunk.length.toString(16) + "\r\n" + chunk + "\r\n");
          await new Promise((r) => setTimeout(r, 25));
        }
      });
      s.on("data", (d) => { got += d; const m = /^HTTP\/1\.1 (\d{3})/.exec(got); if (m) { seen = +m[1]; resolve(seen); s.destroy(); } });
      s.on("error", () => resolve(seen || 0));
      // Close the socket on timeout, or a regression would leave the request
      // open and the suite would hang at srv.close() instead of failing.
      setTimeout(() => { s.destroy(); resolve(-1); }, 3000);
    });
    ok("a chunked body with no length is held to the same limit", status === 413, status);
    const small = await fetch(base + "/u/doesnotexist", { method: "POST", headers: { accept: "text/html" } });
    ok("a normal public POST still works", small.status === 404, small.status);
  }

  section("Password guessing is throttled");
  {
    const login = (pw) => fetch(base + "/v1/auth/login", { method: "POST",
      headers: { "content-type": "application/json" }, body: JSON.stringify({ password: pw }) });
    const good = await login("a-long-test-password");
    ok("the right password signs in", good.status === 200, good.status);
    const codes = [];
    for (let i = 0; i < 10; i++) codes.push((await login("guess-" + i)).status);
    ok("the first 10 wrong guesses are refused normally", codes.every((c) => c === 401), codes.join(","));
    const locked = await login("guess-11");
    ok("the 11th is throttled", locked.status === 429, locked.status);
    ok("it says when to retry", +locked.headers.get("retry-after") > 0, locked.headers.get("retry-after"));
    const right = await login("a-long-test-password");
    ok("while locked, even the right password is not checked", right.status === 429, right.status);
  }

  section("Guessing from many addresses hits a global limit");
  {
    const srv2 = require("../api/server.js").create({ quiet: true, loginLimit: { perClient: 1000, global: 3 } });
    await new Promise((r) => srv2.listen(0, "127.0.0.1", r));
    const b2 = "http://127.0.0.1:" + srv2.address().port;
    const login2 = (pw) => fetch(b2 + "/v1/auth/login", { method: "POST",
      headers: { "content-type": "application/json" }, body: JSON.stringify({ password: pw }) });
    const codes = [];
    for (let i = 0; i < 4; i++) codes.push((await login2("g" + i)).status);
    ok("failures across all clients are capped too", codes.join(",") === "401,401,401,429", codes.join(","));
    await new Promise((r) => srv2.close(r));
  }

  if (!hadDecoy) { try { fs.unlinkSync(decoy); } catch (e) {} }
  console.log("\n" + "=".repeat(56));
  if (fail === 0) {
    console.log("\x1b[1m\x1b[32m" + pass + " passed, 0 failed\x1b[0m");
    console.log("\nNo secret inside the served directory is reachable, and the");
    console.log("passwordless owner fallback cannot be used from the network.");
  } else {
    console.log("\x1b[1m\x1b[31m" + pass + " passed, " + fail + " FAILED\x1b[0m");
    failures.forEach((f) => console.log("  - " + f));
  }
  console.log("=".repeat(56));
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {}
  finish(fail === 0 ? 0 : 1, srv);
});
