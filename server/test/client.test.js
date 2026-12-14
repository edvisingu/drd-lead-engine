#!/usr/bin/env node
/* The client's app layer is joined correctly from client/app/.
 *
 *   node server/test/client.test.js
 *
 * /app.js is the parts in client/app/parts.json, joined in order
 * (server/lib/client-app.js). A part added to the folder but not to the
 * list, or listed but deleted, would silently drop or break a screen, so
 * both are checked, and the joined script must parse.
 */
"use strict";
const fs = require("fs"), path = require("path"), vm = require("vm");
const { joinApp, parts, CLIENT } = require("../lib/client-app.js");

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log("  PASS " + name); }
  else { fail++; console.log("  FAIL " + name + (detail ? " -- " + detail : "")); }
};
const APP = path.join(CLIENT, "app");
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith(".js") ? [path.join(d, e.name)] : []);

console.log("\nClient app parts");
const listed = parts();
const onDisk = walk(APP);
ok("every listed part exists", listed.every((f) => fs.existsSync(f)), listed.filter((f) => !fs.existsSync(f)).join(", "));
ok("every part on disk is listed", onDisk.every((f) => listed.includes(f)), onDisk.filter((f) => !listed.includes(f)).join(", "));
ok("no part is listed twice", new Set(listed).size === listed.length);
ok("the first part opens the shared scope", /^\(function \(\) \{/m.test(fs.readFileSync(listed[0], "utf8")));
ok("the last part closes it", /\}\)\(\);\s*$/.test(fs.readFileSync(listed[listed.length - 1], "utf8")));
let parsed = null;
try { new vm.Script(joinApp(), { filename: "app.js" }); parsed = true; } catch (e) { parsed = e.message; }
ok("the joined /app.js parses", parsed === true, parsed);
ok("every screen in the router has a part that defines it", (() => {
  const all = joinApp();
  const nav = [...all.matchAll(/\{ id: "([a-z]+)", ic:/g)].map((m) => m[1]);
  const missing = nav.filter((v) => !new RegExp("VIEWS\\." + v + " = ").test(all));
  return !missing.length || (console.log("    missing: " + missing.join(", ")), false);
})());

console.log("\n" + pass + " passed, " + fail + " failed");
process.exitCode = fail ? 1 : 0;
