#!/usr/bin/env node
/* The server's layers only depend downwards (docs/ARCHITECTURE.md).
 *
 *   node server/test/layers.test.js
 *
 * Reads every require() in server/ (tests excluded) and fails on any edge
 * the architecture does not allow. The rule that matters most: the consent
 * and suppression checks depend on nothing above the database, so nothing
 * that sends, reads replies or serves HTTP can change what they decide.
 */
"use strict";
require("./support/clean-env.js"); // QA-17: no real credentials or auth settings from the shell
const fs = require("fs"), path = require("path");

const SERVER = path.join(__dirname, "..");
// Each layer, and the layers it may require. Within a layer is always fine.
const ALLOWED = {
  lib: [],
  // The importer enforces consent and suppression as rows arrive.
  data: ["lib", "compliance"],
  compliance: ["lib", "data"],
  sending: ["lib", "data", "compliance"],
  intel: ["lib", "data", "compliance", "sending"],
  api: ["lib", "data", "compliance", "sending", "intel"],
};
// Single files held to a tighter rule than their layer.
const STRICT = {
  // The two checks that decide whether a person may be mailed: only the
  // database below them, and each other.
  "compliance/consent.js": ["compliance/suppression.js", "data/db.js"],
  "compliance/suppression.js": [],
  "data/db.js": [],
};
// Edges that exist for a stated reason. Each one is a smell to remove, not
// a pattern to copy; adding one needs a line here saying why.
const EXCEPTIONS = {
  // The campaign loader is a CLI that writes sequences; it is data-in, not
  // part of the import path.
  "data/load-campaign.js -> sending/sequences.js": true,
  // The go-live gate reports on the send gate's caps and the mailbox it
  // would send from. It reads them; it does not send.
  "compliance/readiness.js -> sending/sending.js": true,
  "compliance/readiness.js -> sending/transports/gmail.js": true,
};

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === "test" ? [] : walk(p);
    return e.name.endsWith(".js") ? [p] : [];
  });
}

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log("  PASS " + name); }
  else { fail++; console.log("  FAIL " + name + (detail ? " -- " + detail : "")); }
};

const files = walk(SERVER);
const layers = new Set(Object.keys(ALLOWED));
const bad = [], strictBad = [], stray = [];
for (const file of files) {
  const rel = path.relative(SERVER, file).split(path.sep).join("/");
  const layer = rel.split("/")[0];
  if (!layers.has(layer)) { stray.push(rel); continue; }
  const src = fs.readFileSync(file, "utf8");
  for (const m of src.matchAll(/require\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)/g)) {
    let target = path.relative(SERVER, path.resolve(path.dirname(file), m[1])).split(path.sep).join("/");
    if (!target.endsWith(".js")) target += ".js";
    const tLayer = target.split("/")[0];
    const edge = rel + " -> " + target;
    if (STRICT[rel] && !STRICT[rel].includes(target)) strictBad.push(edge);
    if (tLayer !== layer && !ALLOWED[layer].includes(tLayer) && !EXCEPTIONS[edge]) bad.push(edge);
  }
}

console.log("\nServer layers (" + files.length + " modules)");
ok("every module lives in a layer folder", !stray.length, stray.join(", "));
ok("no layer requires one above it", !bad.length, bad.join("; "));
ok("consent, suppression and db depend only on what they are allowed to", !strictBad.length, strictBad.join("; "));
ok("nothing outside api/ requires the HTTP layer", !files.some((f) => {
  const rel = path.relative(SERVER, f).split(path.sep).join("/");
  return !rel.startsWith("api/") && /require\(\s*["'][^"']*\/api\//.test(fs.readFileSync(f, "utf8"));
}));

// QA-17: every suite in verify:server starts from a scrubbed environment, so
// a developer's real Google or Anthropic credentials are never used.
console.log("\nTest suites start without the shell's credentials (QA-17)");
{
  const pkg = JSON.parse(fs.readFileSync(path.join(SERVER, "..", "package.json"), "utf8"));
  const suites = [];
  for (const name of pkg.scripts["verify:server"].split("&&").map((x) => x.trim().replace(/^npm (run )?/, ""))) {
    const cmd = pkg.scripts[name] || "";
    const m = cmd.match(/(server\/test\/\S+\.js)/);
    if (m) suites.push(m[1]);
  }
  ok("verify:server lists its suites", suites.length >= 17, suites.length + " found");
  const late = suites.filter((rel) => {
    const code = fs.readFileSync(path.join(SERVER, "..", rel), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const first = code.match(/require\(\s*["']([^"']+)["']\s*\)/);
    return !first || first[1] !== "./support/clean-env.js";
  });
  ok("each one loads support/clean-env.js before any other module", !late.length, late.join(", "));
  const { scrub } = require("./support/clean-env.js");
  const env = { GOOGLE_CLIENT_ID: "x", GMAIL_REFRESH_TOKEN: "x", GMAIL_REFRESH_TOKEN_SALES: "x", ANTHROPIC_API_KEY: "x",
    DRD_ADMIN_PASSWORD: "x", DRD_PUBLIC_URL: "https://keep.example", PATH: "/bin" };
  scrub(env);
  ok("the scrub removes credentials and auth settings, and keeps the rest",
    Object.keys(env).sort().join() === "DRD_PUBLIC_URL,PATH", Object.keys(env).join());
  ok("nothing it removes is left in this process", !["GOOGLE_CLIENT_ID", "GMAIL_REFRESH_TOKEN", "ANTHROPIC_API_KEY", "DRD_ADMIN_PASSWORD"]
    .some((k) => k in process.env));
}

console.log("\n" + pass + " passed, " + fail + " failed");
process.exitCode = fail ? 1 : 0;
