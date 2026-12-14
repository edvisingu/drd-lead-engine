/* Load and resilience test against a live server on a seeded throwaway DB:
 * steady and burst load, health latency under load, 300 idle half-open sockets,
 * and oversized bodies.   npm run audit:load */
"use strict";
const fs = require("fs"); const path = require("path"); const net = require("net"); const crypto = require("crypto");
const { spawn, execFileSync } = require("child_process");
const REPO = path.resolve(__dirname, "..", "..");
const PORT = 18230, BASE = "http://127.0.0.1:" + PORT, PASS = "load-password-0123";
const DB = path.join(REPO, "tmp", "load.db");
for (const s of ["", "-wal", "-shm"]) try { fs.unlinkSync(DB + s); } catch (e) {}
execFileSync(process.execPath, ["--no-warnings", "server/data/seed.js", DB], { cwd: REPO, env: { ...process.env, DRD_DEMO: "1", DRD_SEED_TOKEN: "load-token" }, stdio: "ignore" });
const KEYS = [];
{ const { DatabaseSync } = require("node:sqlite"); const d = new DatabaseSync(DB); const org = d.prepare("SELECT id FROM organizations LIMIT 1").get().id;
  for (let i = 0; i < 64; i++) { const t = "drd_load_" + i + "_" + crypto.randomBytes(8).toString("hex");
    d.prepare("INSERT INTO api_keys (id,org_id,name,token_hash,prefix,created_at,last_used_at,revoked) VALUES (?,?,?,?,?,?,NULL,0)")
      .run("key_load_" + i, org, "load " + i, crypto.createHash("sha256").update(t).digest("hex"), t.slice(0, 12), Date.now()); KEYS.push(t); }
  d.close(); }
const srv = spawn(process.execPath, ["--no-warnings", "server/api/server.js"], { cwd: REPO,
  env: { ...process.env, PORT: String(PORT), HOST: "127.0.0.1", DRD_DB_PATH: DB, DRD_ADMIN_PASSWORD: PASS, DRD_SESSION_SECRET: "load-secret-0123456789abcdef" } });
let log = ""; srv.stdout.on("data", (d) => (log += d)); srv.stderr.on("data", (d) => (log += d));
let exited = null; srv.on("exit", (c, s) => (exited = { c, s }));
const rss = () => { try { return Math.round(+(/VmRSS:\s+(\d+)/.exec(fs.readFileSync("/proc/" + srv.pid + "/status", "utf8"))[1]) / 1024); } catch (e) { return null; } };
const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * p))] : null; };

const MIX = [
  ["GET", "/v1/campaigns"], ["GET", "/v1/leads?limit=50"], ["GET", "/v1/analytics"], ["GET", "/v1/readiness"],
  ["GET", "/v1/conversations"], ["GET", "/v1/search/companies?q=college"], ["GET", "/v1/suppressions"], ["GET", "/v1/jobs"],
  ["GET", "/v1/alerts"], ["GET", "/v1/audit"], ["GET", "/"], ["GET", "/app.js"],
  ["POST", "/v1/suppressions", () => ({ value: "load" + crypto.randomBytes(4).toString("hex") + "@example.com", reason: "load test" })],
  ["POST", "/v1/campaigns/cmp_1/preview", () => ({})],
];
async function one(i, keyIdx) {
  const [m, p, mk] = MIX[i % MIX.length];
  const h = { authorization: "Bearer " + KEYS[keyIdx] }; let body;
  if (mk) { h["content-type"] = "application/json"; body = JSON.stringify(mk()); }
  const t = performance.now();
  try { const r = await fetch(BASE + p, { method: m, headers: h, body }); await r.arrayBuffer(); return { s: r.status, ms: performance.now() - t }; }
  catch (e) { return { s: "ERR:" + ((e.cause && e.cause.code) || e.name), ms: performance.now() - t }; }
}
async function phase(name, total, conc) {
  const lat = [], st = {}; let n = 0; const t0 = performance.now();
  await Promise.all(Array.from({ length: conc }, async (_, w) => {
    while (n < total) { const i = n++; const r = await one(i, w % KEYS.length); lat.push(r.ms); st[r.s] = (st[r.s] || 0) + 1; }
  }));
  const secs = (performance.now() - t0) / 1000;
  return { name, requests: total, concurrency: conc, seconds: +secs.toFixed(1), rps: Math.round(total / secs), statuses: st,
    p50: Math.round(pct(lat, .5)), p95: Math.round(pct(lat, .95)), p99: Math.round(pct(lat, .99)), max: Math.round(Math.max(...lat)), rssMB: rss() };
}
async function healthMs() { const t = performance.now(); try { const r = await fetch(BASE + "/v1/health"); await r.text(); return { s: r.status, ms: Math.round(performance.now() - t) }; } catch (e) { return { s: "ERR", ms: Math.round(performance.now() - t) }; } }

(async () => {
  for (let i = 0; i < 80; i++) { try { await fetch(BASE + "/v1/health"); break; } catch (e) { await new Promise((r) => setTimeout(r, 100)); } }
  const out = { rssStartMB: rss(), phases: [] };
  out.phases.push(await phase("warm-up", 500, 8));
  out.phases.push(await phase("steady 32 clients", 4000, 32));
  out.phases.push(await phase("burst 64 clients", 6000, 64));
  // health while a burst runs
  const probes = []; const burst = phase("burst + health probes", 3000, 64);
  for (let i = 0; i < 10; i++) { await new Promise((r) => setTimeout(r, 150)); probes.push(await healthMs()); }
  out.phases.push(await burst); out.healthDuringBurst = probes;
  // slowloris: 300 idle sockets sending a partial request
  const socks = [];
  for (let i = 0; i < 300; i++) { const s = net.connect(PORT, "127.0.0.1"); s.on("error", () => {}); s.write("POST /v1/suppressions HTTP/1.1\r\nHost: x\r\nContent-Length: 100000\r\n\r\n{\"value\":"); socks.push(s); }
  await new Promise((r) => setTimeout(r, 1500));
  out.healthWith300IdleSockets = await healthMs();
  const after = await phase("load with 300 idle sockets", 1000, 16);
  out.phases.push(after);
  const closedByServer = socks.filter((s) => s.destroyed || s.readableEnded).length;
  await new Promise((r) => setTimeout(r, 12000));
  out.idleSocketsClosedByServerAfter12s = socks.filter((s) => s.destroyed || s.readableEnded || s.closed).length;
  socks.forEach((s) => s.destroy());
  // oversized bodies in parallel
  const big = "x".repeat(12 * 1024 * 1024);
  const bigRes = await Promise.all(Array.from({ length: 6 }, () => fetch(BASE + "/v1/suppressions", { method: "POST", headers: { authorization: "Bearer " + KEYS[0], "content-type": "application/json" }, body: big }).then((r) => r.status).catch((e) => "ERR:" + ((e.cause && e.cause.code) || e.name))));
  out.oversizedBodies = bigRes;
  out.healthAfter = await healthMs();
  out.rssEndMB = rss(); out.serverExited = exited;
  out.serverErrorLines = log.split("\n").filter((l) => /^ERROR/.test(l)).slice(0, 5);
  console.log(JSON.stringify(out, null, 1));
  srv.kill();
})().catch((e) => { console.error(e); srv.kill(); process.exit(1); });
