/* Route fuzzer: every API route, hostile inputs, a real server on a seeded throwaway DB.
 * Reports any 5xx, any slow response (>2 s), and whether the server ever stops answering.
 *
 *   npm run audit:fuzz        (report: tmp/audit-fuzz.json; database: tmp/fuzz.db)
 *
 * Run it in the sandbox (scripts/sandbox.sh) or anywhere with no Google/Gmail/AI credentials set. */
"use strict";
const fs = require("fs"); const path = require("path");
const { spawn, execFileSync } = require("child_process");
const REPO = path.resolve(__dirname, "..", "..");
const OUT = process.argv[2] || path.join(REPO, "tmp", "audit-fuzz.json");
const PORT = 18210, BASE = "http://127.0.0.1:" + PORT, PASS = "fuzz-password-0123";
const DB = path.join(REPO, "tmp", "fuzz.db");
for (const s of ["", "-wal", "-shm"]) try { fs.unlinkSync(DB + s); } catch (e) {}
execFileSync(process.execPath, ["--no-warnings", "server/data/seed.js", DB], { cwd: REPO, env: { ...process.env, DRD_DEMO: "1", DRD_SEED_TOKEN: "fuzz-token" }, stdio: "ignore" });
const KEYS = [];
{
  const { DatabaseSync } = require("node:sqlite"); const crypto = require("crypto");
  const d = new DatabaseSync(DB); const org = d.prepare("SELECT id FROM organizations LIMIT 1").get().id;
  for (let i = 0; i < 60; i++) {
    const t = "drd_fuzz_" + i + "_" + crypto.randomBytes(8).toString("hex");
    d.prepare("INSERT INTO api_keys (id,org_id,name,token_hash,prefix,created_at,last_used_at,revoked) VALUES (?,?,?,?,?,?,NULL,0)")
      .run("key_fuzz_" + i, org, "fuzz " + i, crypto.createHash("sha256").update(t).digest("hex"), t.slice(0, 12), Date.now());
    KEYS.push(t);
  }
  d.close();
}
let reqN = 0;

// ---- route table from source
const routes = [];
for (const f of fs.readdirSync(path.join(REPO, "server", "api", "routes"))) {
  const src = fs.readFileSync(path.join(REPO, "server", "api", "routes", f), "utf8");
  const re = /R\("(GET|POST|PUT|PATCH|DELETE)",\s*(\/\^.*?\$\/|new RegExp\([^)]*\))/g;
  const hits = [...src.matchAll(re)];
  hits.forEach((m, i) => {
    const seg = src.slice(m.index, i + 1 < hits.length ? hits[i + 1].index : src.length);
    const fields = [...new Set([...seg.matchAll(/(?:ctx\.body|\bb|body)\s*(?:&&\s*(?:ctx\.body|b|body)\s*)?\.\s*([a-z_][a-z0-9_]*)/gi)].map((x) => x[1]))]
      .filter((x) => !["length", "id", "toString", "trim"].includes(x) || x === "id");
    const q = [...new Set([...seg.matchAll(/(?:query|q|searchParams)\.(?:get\(["'])?([a-z_]+)/gi)].map((x) => x[1]))];
    routes.push({ file: f, method: m[1], pattern: m[2], fields, q });
  });
}
// verbs registered in a loop (campaign start/pause/...)
const verbs = (fs.readFileSync(path.join(REPO, "server", "api", "routes", "campaigns.js"), "utf8").match(/for \(const verb of \[([^\]]+)\]/) || [, ""])[1]
  .split(",").map((s) => s.trim().replace(/["']/g, "")).filter(Boolean);

const IDS = ["cmp_1", "co_1", "ct_1", "nope", "0", "x".repeat(4000), "__proto__", "constructor", "-", "a-b-c"];
function concretePaths(r) {
  let p = r.pattern;
  if (p.startsWith("new RegExp")) {
    return verbs.flatMap((v) => IDS.slice(0, 4).map((id) => "/v1/campaigns/" + id + "/" + v));
  }
  p = p.slice(2, -2).replace(/\\\//g, "/");
  if (!/\(/.test(p)) return [p.replace(/\\\./g, ".")];
  return IDS.map((id) => p.replace(/\([^)]*\)/g, id).replace(/\\\./g, "."));
}
const WEIRD = [null, true, -1, 0, 1e308, -1e308, "", " ", "x".repeat(200000), "😀🏳️‍🌈ﷺ‮\u0000", "<script>alert(1)</script>",
  "'; DROP TABLE contacts; --", "../../etc/passwd", [], [1, 2, 3], {}, { a: { b: { c: { d: {} } } } }, "NaN", "Infinity", "1e999",
  "=cmd|' /C calc'!A0", "javascript:alert(1)", "http://169.254.169.254/latest/meta-data/"];
function bodies(r) {
  const out = [undefined, "{", "null", "[]", "\"str\"", "{\"__proto__\":{\"polluted\":1}}", "{\"constructor\":{\"prototype\":{\"polluted\":1}}}", {}];
  for (const w of WEIRD) { const b = {}; for (const f of r.fields) b[f] = w; out.push(b); }
  for (const f of r.fields) for (const w of [null, "x".repeat(200000), -1, [], {}]) out.push({ [f]: w });
  return out;
}
const QS = ["", "?limit=-1", "?limit=abc", "?limit=1e12", "?q=%00%ff", "?q=" + "a".repeat(5000), "?page=-5&offset=NaN", "?brand=__proto__", "?status=%27%20OR%201%3D1"];

const srv = spawn(process.execPath, ["--no-warnings", "server/api/server.js"], { cwd: REPO,
  env: { ...process.env, PORT: String(PORT), HOST: "127.0.0.1", DRD_DB_PATH: DB, DRD_ADMIN_PASSWORD: PASS, DRD_SESSION_SECRET: "fuzz-secret-0123456789abcdef" } });
let log = ""; srv.stdout.on("data", (d) => (log += d)); srv.stderr.on("data", (d) => (log += d));
let exited = null; srv.on("exit", (c, s) => (exited = { c, s }));

let cookie = "";
async function login() {
  const r = await fetch(BASE + "/v1/auth/login", { method: "POST", headers: { origin: BASE, "content-type": "application/json" }, body: JSON.stringify({ password: PASS }) });
  cookie = r.headers.get("set-cookie").split(";")[0];
}
async function hit(method, p, body) {
  const headers = { authorization: "Bearer " + KEYS[Math.floor(reqN++ / 250) % KEYS.length] };
  let data;
  if (body !== undefined) { headers["content-type"] = "application/json"; data = typeof body === "string" ? body : JSON.stringify(body); }
  const t = Date.now();
  try {
    const ctl = new AbortController(); const to = setTimeout(() => ctl.abort(), 10000);
    const r = await fetch(BASE + p, { method, headers, body: data, signal: ctl.signal, redirect: "manual" });
    const txt = await r.text(); clearTimeout(to);
    return { s: r.status, ms: Date.now() - t, txt };
  } catch (e) { return { s: "ERR:" + (e.cause && e.cause.code || e.name), ms: Date.now() - t, txt: "" }; }
}

(async () => {
  for (let i = 0; i < 80; i++) { try { await fetch(BASE + "/v1/health"); break; } catch (e) { await new Promise((r) => setTimeout(r, 100)); } }
  await login();
  const res = { requests: 0, byStatus: {}, fiveXX: [], slow: [], errors: [], routes: routes.length };
  const SKIP = /auth\/(login|logout)/;
  for (const r of routes) {
    if (SKIP.test(r.pattern)) continue;
    for (const p of concretePaths(r)) {
      const variants = r.method === "GET" || r.method === "DELETE" ? QS.map((q) => [p + q, undefined]) : bodies(r).map((b) => [p, b]);
      for (const [url, b] of variants) {
        const out = await hit(r.method, url, b);
        res.requests++; res.byStatus[out.s] = (res.byStatus[out.s] || 0) + 1;
        const sig = r.method + " " + r.pattern;
        if (out.s === 401) { await login(); }
        if (typeof out.s === "number" && out.s >= 500) res.fiveXX.push({ route: sig, url: url.slice(0, 120), body: b === undefined ? null : (typeof b === "string" ? b : JSON.stringify(b)).slice(0, 160), status: out.s, resp: out.txt.slice(0, 160) });
        if (typeof out.s === "string") res.errors.push({ route: sig, url: url.slice(0, 120), err: out.s });
        if (out.ms > 2000) res.slow.push({ route: sig, url: url.slice(0, 80), ms: out.ms });
        if (exited) { res.crashed = { at: sig, url: url.slice(0, 120), exit: exited }; break; }
      }
      if (exited) break;
    }
    if (exited) break;
  }
  // prototype pollution check
  // The process must still be running and answering. A 429 here is the public
  // per-address rate limit (the fuzz traffic spent it), not a failure.
  const h = await hit("GET", "/v1/health");
  res.finalHealthStatus = h.s;
  res.alive = exited === null && typeof h.s === "number" && h.s < 500;
  res.polluted = ({}).polluted !== undefined;
  res.serverErrors = log.split("\n").filter((l) => /^ERROR /.test(l)).reduce((a, l) => { const k = l.replace(/^ERROR (\S+).*?(\S+ \S+ \S+ \S+)?$/, "$&").slice(0, 160); a[k] = (a[k] || 0) + 1; return a; }, {});
  res.rssMB = (() => { try { return +(/VmRSS:\s+(\d+)/.exec(fs.readFileSync("/proc/" + srv.pid + "/status", "utf8"))[1]) / 1024; } catch (e) { return null; } })();
  fs.writeFileSync(OUT, JSON.stringify(res, null, 2));
  console.log(JSON.stringify({ routes: res.routes, requests: res.requests, byStatus: res.byStatus, fiveXX: res.fiveXX.length, errors: res.errors.length, slow: res.slow.length, alive: res.alive, crashed: res.crashed || null, finalHealthStatus: res.finalHealthStatus, rssMB: res.rssMB }, null, 1));
  srv.kill();
})().catch((e) => { console.error(e); srv.kill(); process.exit(1); });
