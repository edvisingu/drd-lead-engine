"use strict";
/* /app.js, joined from client/app/.
 *
 * The client's application layer is one function scope: every screen uses
 * the same helpers and state. It is kept as one file per screen in
 * client/app/ (order in client/app/parts.json), and joined here into the
 * single script the browser loads, both by the server (/app.js) and by
 * scripts/build.js (the single-file build). There is no bundler and no
 * transform: the output is the parts, in order, as written.
 */
const fs = require("fs");
const path = require("path");

const CLIENT = path.join(__dirname, "..", "..", "client");

function parts(clientDir) {
  const dir = path.join(clientDir || CLIENT, "app");
  return JSON.parse(fs.readFileSync(path.join(dir, "parts.json"), "utf8")).parts.map((p) => path.join(dir, p));
}

function joinApp(clientDir) {
  return parts(clientDir).map((f) => fs.readFileSync(f, "utf8")).join("");
}

module.exports = { joinApp, parts, CLIENT };
