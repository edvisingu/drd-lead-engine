#!/usr/bin/env node
/* Install what the browser UI suite (npm run test:ui) needs, on any OS.
 *
 *   npm run test:ui:setup
 *
 * Installs playwright-core into node_modules without touching package.json or
 * package-lock.json (the app itself stays dependency-free), then downloads the
 * Chromium build that version of Playwright drives. Testers reported the UI
 * suite as blocked because neither was present (QA-11 / UX-05).
 */
"use strict";
const { spawnSync } = require("child_process");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const VERSION = "1.63.0";   // the version CI and the sandbox use
const isWin = process.platform === "win32";

function run(cmd, args) {
  console.log("> " + cmd + " " + args.join(" "));
  const r = spawnSync(cmd, args, { cwd: ROOT, stdio: "inherit", shell: isWin });
  if (r.status !== 0) {
    console.error("\nThat step failed. Check your internet connection and try again.");
    process.exit(r.status || 1);
  }
}

run(isWin ? "npm.cmd" : "npm", ["install", "--no-save", "--no-package-lock", "playwright-core@" + VERSION]);
run(isWin ? "npx.cmd" : "npx", ["--no-install", "playwright-core", "install", "chromium"]);

console.log("\nDone. Run the browser suite with: npm run test:ui");
