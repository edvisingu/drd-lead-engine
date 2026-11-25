#!/usr/bin/env node
/* Combine every tracked Markdown file into docs/ALL-DOCS.md.
 *
 *   npm run docs:bundle
 *
 * The individual files stay the source of truth: edit those, then re-run this.
 * Each file becomes one section with its headings pushed down a level, and
 * links between bundled files are rewritten to jump inside the bundle.
 */
"use strict";
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..");
const OUT = "docs/ALL-DOCS.md";

const GROUPS = [
  ["Start here", ["README.md", "docs/SESSION-HANDOFF.md", "docs/START-HERE.md", "docs/TESTER-GUIDE.md"]],
  ["Pilot readiness and security", ["docs/PILOT-READINESS-AUDIT.md", "docs/PILOT-READINESS-ROADMAP.md",
    "docs/SECURITY-REVIEW.md", "docs/UI-FUNCTIONALITY-AUDIT.md", "docs/DECISIONS.md"]],
  ["Operating the system", ["docs/GO-LIVE.md", "docs/CAMPAIGN-SETUP.md", "docs/COMPLIANCE.md", "deploy/DEPLOY.md"]],
  ["Project history and briefs", ["docs/HANDOFF-student-build.md", "docs/HANDOFF-list-building.md",
    "docs/STUDENT-BUILD-REPORT.md", "docs/AGENT-WORKLOG.md"]],
  // Listed explicitly rather than matched, because these four are written to
  // be read in this order and each assumes the one before it. The catch-all
  // would have scattered them alphabetically into "Other documents".
  ["November 2026 audit package", ["docs/HANDOFF-windows-parity.md",
    "docs/AUDIT-whitelabel-readiness.md", "docs/AUDIT-security-and-abuse.md",
    "docs/AUDIT-RECONCILIATION.md"]],
  ["Audit reports", (f) => f.startsWith("docs/audit/")],
  ["Research", (f) => f.startsWith("reports/") || f.startsWith("research_notes/")],
  ["Other documents", () => true],
];

const files = execFileSync("git", ["ls-files", "*.md"], { cwd: ROOT }).toString().trim().split("\n")
  .filter((f) => f && f !== OUT).sort();
const placed = new Set();
const sections = [];
for (const [name, rule] of GROUPS) {
  const members = Array.isArray(rule) ? rule.filter((f) => files.includes(f)) : files.filter((f) => !placed.has(f) && rule(f));
  const fresh = members.filter((f) => !placed.has(f));
  fresh.forEach((f) => placed.add(f));
  if (fresh.length) sections.push([name, fresh]);
}

const anchor = (f) => "doc-" + f.toLowerCase().replace(/\.md$/, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const titleOf = (text, f) => {
  const m = /^#\s+(.+)$/m.exec(text);
  return m ? m[1].replace(/[*_`]/g, "").trim() : path.basename(f, ".md");
};

function transform(text, file) {
  const dir = path.posix.dirname(file);
  let fence = null;
  return text.split("\n").map((line) => {
    const f = /^\s*(```+|~~~+)/.exec(line);
    if (f) { if (!fence) fence = f[1][0]; else if (f[1][0] === fence) fence = null; return line; }
    if (fence) return line;
    const h = /^(#{1,6})(\s.*)$/.exec(line);
    if (h) line = (h[1].length < 6 ? "#" + h[1] : h[1]) + h[2];
    // Links to other bundled files jump inside the bundle.
    return line.replace(/\]\(([^)\s]+?\.md)(#[^)\s]*)?\)/g, (m, target, frag) => {
      if (/^[a-z]+:/i.test(target)) return m;
      const resolved = path.posix.normalize(path.posix.join(dir, decodeURIComponent(target)));
      return placed.has(resolved) ? "](#" + anchor(resolved) + ")" : m;
    });
  }).join("\n");
}

const head = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: ROOT }).toString().trim();
const out = [];
out.push("# DRD Lead Engine: all documentation", "");
out.push("Every Markdown file in the repository in one place, " + placed.size + " documents. " +
  "**Generated, do not edit:** change the original file and run `npm run docs:bundle`.", "");
out.push("Built from commit `" + head + "`. Each section heading shows the original file's path.", "");
out.push("## Contents", "");
sections.forEach(([name, list], gi) => {
  out.push("**" + (gi + 1) + ". " + name + "**", "");
  for (const f of list) {
    const text = fs.readFileSync(path.join(ROOT, f), "utf8");
    out.push("- [" + titleOf(text, f) + "](#" + anchor(f) + ") · `" + f + "`");
  }
  out.push("");
});
sections.forEach(([name, list], gi) => {
  out.push("---", "", "# " + (gi + 1) + ". " + name, "");
  for (const f of list) {
    const text = fs.readFileSync(path.join(ROOT, f), "utf8").replace(/\r\n/g, "\n").trim();
    out.push('<a id="' + anchor(f) + '"></a>', "", "## `" + f + "`", "", transform(text, f), "", "[Back to contents](#contents)", "");
  }
});
const body = out.join("\n") + "\n";
fs.writeFileSync(path.join(ROOT, OUT), body);
console.log("Wrote " + OUT + ": " + placed.size + " documents, " + body.split("\n").length + " lines, " +
  Math.round(fs.statSync(path.join(ROOT, OUT)).size / 1024) + " KB");
