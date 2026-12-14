#!/usr/bin/env node
/* One command to try the Lead Engine with sample data, on any OS.
 *
 *   npm run demo            # start (builds the demo database the first time)
 *   npm run demo -- --fresh # throw the demo database away and rebuild it
 *
 * It never touches a real database: the demo lives in tmp/demo.db. It also
 * removes Google, Gmail and AI credentials from the app's environment, so the
 * demo cannot reach Gmail, Calendar or an AI provider even if they are set on
 * this machine. Sample contacts can never be sent to in any case.
 */
"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawn, spawnSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..");
const DB = path.join(ROOT, "tmp", "demo.db");
const PORT = process.env.PORT || "8787";
const fresh = process.argv.includes("--fresh");

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 5)) {
  console.error("Node 22.5 or newer is needed (you have " + process.versions.node + "). Get it from https://nodejs.org");
  process.exit(1);
}

// The demo runs without any credential that could reach a real service.
const env = { ...process.env };
for (const k of Object.keys(env)) {
  if (/^(GOOGLE_|GMAIL_|ANTHROPIC_|OPENAI_|SMTP_)/.test(k) || /REFRESH_TOKEN/.test(k)) delete env[k];
}
delete env.DRD_PUBLIC;

fs.mkdirSync(path.dirname(DB), { recursive: true });
if (fresh) for (const s of ["", "-wal", "-shm"]) { try { fs.unlinkSync(DB + s); } catch (e) {} }
if (!fs.existsSync(DB)) {
  console.log("Building the demo database (sample data only)...");
  const r = spawnSync(process.execPath, ["--no-warnings", path.join(ROOT, "server", "data", "seed.js"), DB],
    { cwd: ROOT, env: { ...env, DRD_DEMO: "1" }, stdio: ["ignore", "ignore", "inherit"] });
  if (r.status !== 0) { console.error("Could not build the demo database."); process.exit(1); }
}

const password = env.DRD_ADMIN_PASSWORD || crypto.randomBytes(5).toString("hex");
const url = "http://localhost:" + PORT;
const line = "-".repeat(56);
console.log("\n" + line);
console.log("  DRD Lead Engine demo (sample data, nothing can be sent)");
console.log("  Open:      " + url);
console.log("  Password:  " + password);
console.log("  Stop:      Ctrl+C      Start over:  npm run demo -- --fresh");
console.log(line + "\n");

const app = spawn(process.execPath, ["--no-warnings", path.join(ROOT, "server", "api", "server.js")], {
  cwd: ROOT, stdio: "inherit",
  env: { ...env, DRD_DB_PATH: DB, DRD_ADMIN_PASSWORD: password, PORT, HOST: "127.0.0.1",
    DRD_PUBLIC_URL: url },
});
app.on("exit", (code) => process.exit(code || 0));
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => app.kill(sig));
