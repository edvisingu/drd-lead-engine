#!/usr/bin/env node
/* Builds drd-lead-engine.html — the single-file hosted artifact — from the same
 * sources the server ships. Run after ANY change to styles.css or the modules,
 * so the artifact can never drift from the repo:
 *
 *   npm run build
 *
 * The artifact publish skeleton supplies <!doctype>, <html>, <head> and the
 * charset/viewport metas, so the output starts at <title> and carries no
 * document wrapper of its own. The Google Fonts <link> becomes an @import at
 * the top of the inlined stylesheet; /config.js is dropped because there is no
 * server in artifact mode, which leaves the client in local-demo mode.
 */
"use strict";
const fs = require("fs");
const path = require("path");

// Sources are the browser client; the output goes to dist/.
const dir = path.join(__dirname, "..", "client");
const read = (f) => fs.readFileSync(path.join(dir, f), "utf8");

// Must match the font link in index.html, or the single-file build renders
// in a different face from the served app.
const FONTS = "https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500;600&family=IBM+Plex+Sans:wght@400;500;600;700&family=Source+Serif+4:opsz,wght@8..60,600;8..60,700&display=swap";
// The vendored libraries are inlined too (client/vendor/README.md). ECharts is loaded
// on demand by the served app; here it is present up front, which the loader
// detects, because the single file has no server to fetch it from.
const MODULES = ["data.js", "engine.js", "workspace.js", "vendor/anime.min.js", "vendor/echarts.common.min.js", "techtext.js", "components.js", "app.js"];

// Body markup: everything between <body> and the first <script>.
const index = read("index.html");
const bodyStart = index.indexOf("<body>") + "<body>".length;
const bodyEnd = index.indexOf("<script", bodyStart);
if (bodyStart < 6 || bodyEnd < 0) throw new Error("index.html: cannot locate body markup");
const markup = index.slice(bodyStart, bodyEnd).trim();

const title = (index.match(/<title>([^<]*)<\/title>/) || [])[1] || "Dr. D Lead Engineering System";

const out = [
  "<title>" + title + "</title>",
  "<style>",
  "@import url('" + FONTS + "');",
  read("styles.css").trim(),
  "</style>",
  markup,
  // app.js is joined from its per-screen parts, exactly as the server serves it.
  ...MODULES.map((m) => "<script>\n" + (m === "app.js" ? require("../server/lib/client-app.js").joinApp(dir) : read(m)).trim() + "\n</script>"),
  "",
].join("\n");

const target = path.join(__dirname, "..", "dist", "drd-lead-engine.html");
fs.writeFileSync(target, out);
const kb = (Buffer.byteLength(out) / 1024).toFixed(1);
console.log("built drd-lead-engine.html — " + kb + " KB from " + (MODULES.length + 2) + " sources");
if (Buffer.byteLength(out) > 16 * 1024 * 1024) throw new Error("over the 16MB artifact limit");
