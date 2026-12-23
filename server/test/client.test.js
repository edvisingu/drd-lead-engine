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
require("./support/clean-env.js"); // QA-17: no real credentials or auth settings from the shell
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

console.log("\nCSV export runs the real csvCell and exportCSV (QA-12)");
(async () => {
  // Cut the two functions out of core.js by brace matching and run them in a
  // vm with stand-ins for the browser. No jsdom: no dependency change (D14).
  // If a function is renamed or moved, the cut fails loudly here.
  const core = fs.readFileSync(path.join(APP, "core.js"), "utf8");
  const cut = (sig) => {
    const at = core.indexOf(sig);
    if (at < 0) throw new Error("not found in core.js: " + sig);
    let depth = 0;
    for (let i = core.indexOf("{", at); i < core.length; i++) {
      if (core[i] === "{") depth++;
      else if (core[i] === "}" && --depth === 0) return core.slice(at, i + 1);
    }
    throw new Error("unbalanced braces after: " + sig);
  };
  let src = null;
  try { src = cut("function csvCell(v)") + "\n" + cut("async function exportCSV(filename, rows)"); } catch (e) { src = e; }
  ok("csvCell and exportCSV are found in core.js", typeof src === "string", src && src.message);
  if (typeof src !== "string") return;

  const env = (claude) => {
    const t = { toasts: [], blobs: [], anchors: [], revoked: [], timers: [] };
    const ctx = {
      window: claude ? { claude } : {},
      toast: (m) => t.toasts.push(m),
      Blob: function (parts, opts) { this.parts = parts; this.type = opts && opts.type; t.blobs.push(this); },
      URL: { createObjectURL: (b) => "blob:test/" + t.blobs.indexOf(b), revokeObjectURL: (u) => t.revoked.push(u) },
      document: {
        createElement: (tag) => { const a = { tag, clicked: 0, removed: 0, click() { this.clicked++; }, remove() { this.removed++; } }; t.anchors.push(a); return a; },
        body: { appendChild: () => {} },
      },
      setTimeout: (fn, ms) => { t.timers.push(ms); fn(); },
    };
    vm.createContext(ctx);
    vm.runInContext(src + "\nthis.csvCell = csvCell; this.exportCSV = exportCSV;", ctx);
    return { ctx, t };
  };
  const { ctx } = env(null);
  const c = ctx.csvCell;
  ok("a plain value is unchanged", c("Northgate SC") === "Northgate SC");
  ok("null and undefined are empty cells", c(null) === "" && c(undefined) === "");
  ok("a number is written as text", c(0) === "0" && c(42) === "42");
  ok("a comma is quoted", c("a,b") === '"a,b"', c("a,b"));
  ok("a double quote is doubled inside quotes", c('say "hi"') === '"say ""hi"""', c('say "hi"'));
  ok("an embedded newline is quoted", c("line 1\nline 2") === '"line 1\nline 2"', JSON.stringify(c("line 1\nline 2")));
  ok("an embedded CR is quoted", c("a\rb") === '"a\rb"', JSON.stringify(c("a\rb")));
  for (const lead of ["=", "+", "-", "@", "\t", "\r", "\n"]) {
    const v = lead + "HYPERLINK(1)";
    ok("a cell starting with " + JSON.stringify(lead) + " is prefixed so it is not a formula", c(v).replace(/^"/, "").startsWith("'" + lead), JSON.stringify(c(v)));
  }
  ok("a formula with a comma is prefixed and quoted", c("=SUM(1,2)") === "\"'=SUM(1,2)\"", c("=SUM(1,2)"));
  ok("a formula character later in the value is left alone", c("a=b") === "a=b");

  const rows = [["Company", "Note"], ["A, Inc.", "=cmd"], ["B", 'he said "no"']];
  const expected = 'Company,Note\n"A, Inc.",\'=cmd\nB,"he said ""no"""';

  // The hosted downloads capability.
  let saved = [];
  let e1 = env({ use: async (name) => (name === "downloads" ? { save: async (o) => { saved.push(o); } } : null) });
  await e1.ctx.exportCSV("drd-x.csv", rows);
  ok("downloads: one file is saved with the escaped CSV", saved.length === 1 && saved[0].filename === "drd-x.csv" && saved[0].data === expected,
    JSON.stringify(saved));
  ok("downloads: the toast counts data rows, not the header", e1.t.toasts.join() === "Exported 2 rows", e1.t.toasts.join());
  ok("downloads: no Blob fallback is used", e1.t.blobs.length === 0);

  // The extension refuses .csv: it retries as .txt.
  saved = [];
  e1 = env({ use: async () => ({ save: async (o) => { saved.push(o); if (saved.length === 1) { const e = new Error("x"); e.code = "extension_not_enabled"; throw e; } } }) });
  await e1.ctx.exportCSV("drd-x.csv", rows);
  ok(".txt fallback: the second save is drd-x.txt with the same data", saved.length === 2 && saved[1].filename === "drd-x.txt" && saved[1].data === expected,
    JSON.stringify(saved.map((s) => s.filename)));
  ok(".txt fallback: it says Exported", e1.t.toasts.join() === "Exported", e1.t.toasts.join());

  // The person declines: no error toast. Any other failure: says so.
  e1 = env({ use: async () => ({ save: async () => { const e = new Error("d"); e.code = "declined"; throw e; } }) });
  await e1.ctx.exportCSV("drd-x.csv", rows);
  ok("declined: nothing is shown", e1.t.toasts.length === 0, e1.t.toasts.join());
  e1 = env({ use: async () => ({ save: async () => { throw new Error("boom"); } }) });
  await e1.ctx.exportCSV("drd-x.csv", rows);
  ok("another failure says the export is unavailable", e1.t.toasts.join() === "Export unavailable in this view", e1.t.toasts.join());

  // The capability is missing (or refuses to load): a Blob download.
  for (const [label, claude] of [["no window.claude", null], ["use() rejects", { use: () => Promise.reject(new Error("no")) }]]) {
    const e2 = env(claude);
    await e2.ctx.exportCSV("drd-y.csv", rows);
    const a = e2.t.anchors[0] || {};
    ok("Blob path (" + label + "): a text/csv Blob holds the escaped CSV", e2.t.blobs.length === 1 && e2.t.blobs[0].parts.join("") === expected &&
      /^text\/csv/.test(e2.t.blobs[0].type), JSON.stringify(e2.t.blobs.map((b) => b.parts)));
    ok("Blob path (" + label + "): a link with the file name is clicked and removed", a.download === "drd-y.csv" && a.clicked === 1 && a.removed === 1,
      JSON.stringify(a));
    ok("Blob path (" + label + "): the object URL is revoked", e2.t.revoked.join() === "blob:test/0", e2.t.revoked.join());
    ok("Blob path (" + label + "): the toast counts data rows", e2.t.toasts.join() === "Exported 2 rows", e2.t.toasts.join());
  }
})().catch((e) => { ok("the CSV export checks ran without crashing", false, e && e.stack); }).finally(() => {
  console.log("\n" + pass + " passed, " + fail + " failed");
  process.exitCode = fail ? 1 : 0;
});
