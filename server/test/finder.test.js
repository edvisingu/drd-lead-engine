#!/usr/bin/env node
/* The Lead Finder, from a directory page to rows the consent layer accepts.
 *
 *   node server/test/finder.test.js
 *
 * Issue #13's "done when":
 *   - it writes rows through /v1/import that the consent layer accepts
 *   - a contact with any of the four fields missing is rejected
 *   - has_real_contacts and consent_coverage can pass on real data
 * The pages are fixtures served from a local HTTP server, laid out the ways
 * the directories in docs/NEXT-STEPS.md are: a table, staff cards, addresses
 * hidden by Cloudflare or written as "name [at] board [dot] ca". No real
 * site is contacted.
 */
"use strict";
require("./support/clean-env.js"); // QA-17: no real credentials or auth settings from the shell
const fs = require("fs"), os = require("os"), path = require("path"), http = require("http");
const { execFile } = require("child_process");
const F = require("../intel/finder.js");
const importer = require("../data/importer.js");
const { open } = require("../data/db.js");
const { seed } = require("../data/seed.js");
const { create } = require("../api/server.js");
const readiness = require("../compliance/readiness.js");
const { DATA } = require("../data/shared.js");
const { finish } = require("./support/exit.js");

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log("  PASS " + name); }
  else { fail++; console.log("  FAIL " + name + (detail !== undefined ? " -- " + detail : "")); }
};
const section = (t) => console.log("\n" + t);
const sports = DATA.brands.find((b) => b.id === "drdsports");

// Cloudflare's encoding of jordan.lee@board.example: key byte, then each
// character XORed with it.
const cf = (s, key = 0x5a) => key.toString(16).padStart(2, "0") + Buffer.from(s).map((b) => b ^ key).toString("hex");

const TABLE = `<!doctype html><html><head><title>Example District School Board - Athletics Contacts</title></head><body>
<nav><a href="mailto:webmaster@board.example">Webmaster</a></nav>
<h1>Athletics contacts</h1>
<table><tr><th>Name</th><th>Role</th><th>Email</th></tr>
<tr><td>Maria Santos</td><td>Athletic Director</td><td><a href="mailto:maria.santos@board.example">maria.santos@board.example</a></td></tr>
<tr><td>Dev Patel</td><td>Coordinator of Athletics &amp; Physical Education</td><td><a href="mailto:dev.patel@board.example">Email Dev</a></td></tr>
<tr><td>Ana Ruiz</td><td>Payroll Clerk</td><td>ana.ruiz@board.example</td></tr>
<tr><td>Main Office</td><td>Reception</td><td>info@board.example</td></tr>
</table>
<div class="card"><h3>Jordan Lee</h3><p>Head Coach, Senior Boys Basketball</p>
<p><a href="/cdn-cgi/l/email-protection" class="__cf_email__" data-cfemail="${cf("jordan.lee@board.example")}">[email&#160;protected]</a></p></div>
<div class="card"><h3>Sam O'Neil</h3><p>Convenor, Girls Soccer</p><p>sam.oneil [at] board [dot] example</p></div>
<footer>© Example District School Board</footer></body></html>`;

const REFUSING = `<html><head><title>Lakeside Athletic Association</title></head><body>
<table><tr><td>Chris Wong</td><td>Athletic Director</td><td>chris.wong@lakeside.example</td></tr></table>
<p>The addresses on this page are published for member schools. Please do not send unsolicited commercial messages to them.</p>
</body></html>`;

let site = null, app = null;
(async () => {
  section("1. reading a page");
  ok("Cloudflare-protected addresses decode", F.decodeCfEmail(cf("a.b@c.example")) === "a.b@c.example");
  const found = F.extract(TABLE);
  const by = Object.fromEntries(found.map((c) => [c.email, c]));
  ok("finds every published address", ["maria.santos@board.example", "dev.patel@board.example", "ana.ruiz@board.example",
    "info@board.example", "jordan.lee@board.example", "sam.oneil@board.example", "webmaster@board.example"].every((e) => by[e]), Object.keys(by).join(","));
  ok("table row: name and title from the same row", by["maria.santos@board.example"].name === "Maria Santos" && by["maria.santos@board.example"].title === "Athletic Director", JSON.stringify(by["maria.santos@board.example"]));
  ok("mailto link with other link text still yields the address", by["dev.patel@board.example"].name === "Dev Patel");
  ok("staff card: name and title from the lines above", by["jordan.lee@board.example"].name === "Jordan Lee" && /Head Coach/.test(by["jordan.lee@board.example"].title), JSON.stringify(by["jordan.lee@board.example"]));
  ok("[at] / [dot] obfuscation", by["sam.oneil@board.example"] && by["sam.oneil@board.example"].name === "Sam O'Neil", JSON.stringify(by["sam.oneil@board.example"]));
  ok("company comes from the page", F.pageTitle(TABLE).startsWith("Example District School Board"));

  // BC School Sports' layout: a card per district with the name on top, the
  // role only in the page heading, and address, phone and fax lines between.
  const CARDS = `<html><body><h1>Main menu</h1><h2>School Board Athletic / PE District Contacts</h2>
<div class="row"><h3>Pat Morgan</h3><div>Burnaby</div><div>Burnaby School Board<br/>5325 Kincaid Ave.<br/>Burnaby, BC, V5G 1W2</div>
<div>Phone: <div>604-555-0100</div></div><div>Fax: <div>604-555-0101</div></div><div><a href="mailto:pat.morgan@sd.example">pat.morgan@sd.example</a></div></div>
<div class="row"><h3>Lee Chan</h3><div>Surrey</div><div>Surrey District Athletic Director</div><div>Phone: 604-555-0200</div>
<div><a href="mailto:lee.chan@sd.example">lee.chan@sd.example</a></div></div></body></html>`;
  const cards = Object.fromEntries(F.extract(CARDS).map((c) => [c.email, c]));
  ok("card layout: the name several lines above the address", cards["pat.morgan@sd.example"].name === "Pat Morgan" && cards["lee.chan@sd.example"].name === "Lee Chan", JSON.stringify(cards));
  ok("card layout: a title on the card is used", cards["lee.chan@sd.example"].title === "Surrey District Athletic Director", JSON.stringify(cards["lee.chan@sd.example"]));
  const cr = F.rowsFromPage({ url: "https://sports.example/contacts", html: CARDS, fetchedAt: Date.now(), evidenceRef: "e.pdf" }, { brand: sports });
  const pat = cr.rows.find((x) => x.email === "pat.morgan@sd.example");
  ok("no title on the card: the page heading is the published role", pat && pat.title === "School Board Athletic / PE District Contacts" && /in the list/.test(pat.role_relevance), JSON.stringify(pat || cr.skipped));

  section("2. refusals");
  ok("refusal on the page is found", !!F.findRefusal(F.pageText(REFUSING)));
  for (const s of ["No solicitation please.", "This list must not be used for marketing purposes.", "For internal use only.",
    "Staff do not consent to receiving commercial electronic messages.", "Unsolicited email will not be accepted."]) {
    ok("refuses: " + s, !!F.findRefusal(s));
  }
  for (const s of ["Contact our athletic director for tournament schedules.", "Solicitor General of Ontario visits school", "Marketing class field trip"]) {
    ok("does not refuse: " + s, !F.findRefusal(s), F.findRefusal(s));
  }

  section("3. rows");
  const page = { url: "https://board.example/athletics", html: TABLE, fetchedAt: Date.now(), evidenceRef: "evidence/board.example-x.pdf" };
  const plain = F.rowsFromPage(page, { brand: sports, country: "Canada" });
  ok("a role outside the brand's ICPs is skipped by default", plain.skipped.some((x) => x.email === "sam.oneil@board.example" && x.reason === "role_not_relevant"), JSON.stringify(plain.skipped));
  // Convenors run school sport in Ontario; --roles adds them to the brand's buyers.
  const r = F.rowsFromPage(page, { brand: sports, country: "Canada", roles: ["Convenor"] });
  const emails = r.rows.map((x) => x.email).sort();
  ok("keeps the named people in athletics roles", emails.join(",") === "dev.patel@board.example,jordan.lee@board.example,maria.santos@board.example,sam.oneil@board.example", emails.join(","));
  const why = Object.fromEntries(r.skipped.map((s) => [s.email, s.reason]));
  ok("skips a role the brand does not sell to", why["ana.ruiz@board.example"] === "role_not_relevant", JSON.stringify(why));
  ok("skips shared mailboxes", why["info@board.example"] === "shared_mailbox" && why["webmaster@board.example"] === "shared_mailbox", JSON.stringify(why));
  const maria = r.rows.find((x) => x.email === "maria.santos@board.example");
  ok("every row carries all four implied_publication fields",
    r.rows.every((x) => x.consent_basis === "implied_publication" && x.consent_source === page.url &&
      x.consent_evidence === page.evidenceRef && x.role_relevance && x.anti_solicitation_checked === "yes"), JSON.stringify(maria));
  ok("role_relevance names the published role", /Athletic Director/.test(maria.role_relevance), maria.role_relevance);
  const refused = F.rowsFromPage({ url: "https://lakeside.example/", html: REFUSING, fetchedAt: Date.now(), evidenceRef: "e.pdf" }, { brand: sports });
  ok("a page with a refusal yields no rows", refused.rows.length === 0 && refused.skipped[0].reason === "page_refuses_unsolicited");
  const noEv = F.rowsFromPage({ url: page.url, html: TABLE, fetchedAt: Date.now(), evidenceRef: null }, { brand: sports });
  ok("no saved evidence, no rows", noEv.rows.length === 0 && noEv.skipped.every((s) => s.reason === "no_evidence_saved"));

  section("4. robots.txt");
  const robots = "User-agent: *\nDisallow: /staff/private\nAllow: /staff/private/athletics\n\nUser-agent: DRDLeadFinder\nDisallow: /blocked-for-us\n";
  ok("allowed path", F.robotsAllows(robots, "DRDLeadFinder/1.0", "/athletics"));
  ok("a group naming this agent replaces the * group", F.robotsAllows(robots, "DRDLeadFinder/1.0", "/staff/private/x"));
  ok("disallowed for this agent", !F.robotsAllows(robots, "DRDLeadFinder/1.0", "/blocked-for-us/page"));
  ok("disallowed for everyone", !F.robotsAllows(robots, "OtherBot", "/staff/private/x"));
  ok("longest rule wins (Allow)", F.robotsAllows(robots, "OtherBot", "/staff/private/athletics/list"));
  ok("empty robots.txt allows", F.robotsAllows("", "x", "/a"));

  section("5. the consent layer decides: finder rows in, each missing field out");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "drd-finder-"));
  const dbFile = path.join(dir, "f.db");
  const s = seed(dbFile, { apiToken: "drd_live_findertoken", force: true });
  const db = open(dbFile);
  const orgId = db.prepare("SELECT id FROM organizations LIMIT 1").get().id;
  const csv = F.toCsv(r.rows);
  const imp = await importer.importCsv(db, orgId, csv, { actor: "finder-test", skipMx: true, skipVerify: true });
  ok("all finder rows are accepted by the importer", imp.ok && imp.accepted === r.rows.length && imp.rejected === 0, JSON.stringify(imp.rejectedRows));
  const fields = { consent_source: "source_url", consent_evidence: "evidence_ref", role_relevance: "role_relevance", anti_solicitation_checked: "anti_solicitation_checked" };
  for (const [col, field] of Object.entries(fields)) {
    const bad = { ...r.rows[0], email: "missing." + field.replace(/_/g, "") + "@board.example", [col]: col === "anti_solicitation_checked" ? "no" : "" };
    const res = await importer.importCsv(db, orgId, F.toCsv([bad]), { actor: "finder-test", skipMx: true, skipVerify: true });
    const rej = res.rejectedRows && res.rejectedRows[0];
    ok("rejected without " + field, res.accepted === 0 && rej && rej.reason === "consent_invalid" && rej.detail.includes(field), JSON.stringify(rej));
  }
  db.close();

  section("6. the command, against a local site, through /v1/import");
  site = http.createServer((req, res) => {
    const pages = { "/robots.txt": "User-agent: *\nDisallow: /private\n", "/athletics": TABLE, "/lakeside": REFUSING, "/private/staff": TABLE };
    if (!(req.url in pages)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { "content-type": req.url === "/robots.txt" ? "text/plain" : "text/html" });
    res.end(pages[req.url]);
  });
  await new Promise((r) => site.listen(0, "127.0.0.1", r));
  app = create({ dbFile, quiet: true });
  await new Promise((r) => app.listen(0, "127.0.0.1", r));
  const siteUrl = "http://127.0.0.1:" + site.address().port;
  const out = path.join(dir, "out");
  const cli = await new Promise((resolve) => execFile(process.execPath, ["--no-warnings", path.join(__dirname, "..", "..", "scripts", "find-leads.js"),
    "--brand", "drdsports", "--roles", "Convenor", "--skip-mx", "--company", "Example District School Board", "--no-pdf", "--out", out, "--import",
    "--api", "http://127.0.0.1:" + app.address().port,
    siteUrl + "/athletics", siteUrl + "/lakeside", siteUrl + "/private/staff"],
  { env: { ...process.env, DRD_API_TOKEN: s.token }, timeout: 60000 }, (err, stdout, stderr) => resolve({ err, stdout, stderr })));
  ok("command ran", !cli.err, (cli.stderr || "") + cli.stdout);
  ok("robots.txt is obeyed", /SKIP .*\/private\/staff: robots\.txt disallows/.test(cli.stdout), cli.stdout);
  ok("the refusing page is reported", /REFUSED .*\/lakeside/.test(cli.stdout), cli.stdout);
  // The same four people are already in the database from part 5, so the
  // import attaches the new basis to them rather than duplicating them.
  ok("the import is accepted", /import: HTTP 201, accepted 4, rejected 0/.test(cli.stdout), cli.stdout);
  const evFiles = fs.existsSync(path.join(out, "evidence")) ? fs.readdirSync(path.join(out, "evidence")) : [];
  ok("evidence is saved for each page fetched", evFiles.filter((f) => f.endsWith(".html")).length === 2, evFiles.join(","));
  const leads = fs.readFileSync(path.join(out, "leads.csv"), "utf8");
  ok("leads.csv points at saved evidence", leads.split("\n")[1].includes("evidence/127.0.0.1-"), leads.split("\n")[1]);

  section("7. readiness on the imported contacts");
  // Clear the seeded sample data, as purge-demo does before go-live, so the
  // finder's contacts are the only ones left.
  require("../data/purge-demo.js").purge(dbFile);
  const db2 = open(dbFile);
  const rep = await readiness.evaluate(db2, orgId, { skipDns: true, skipSendAs: true });
  const check = (k) => (rep.checks || []).find((c) => c.key === k) || {};
  ok("has_real_contacts passes", check("has_real_contacts").status === "pass", JSON.stringify(check("has_real_contacts")));
  ok("consent_coverage passes", check("consent_coverage").status === "pass", JSON.stringify(check("consent_coverage")));
  db2.close();

  console.log("\n" + pass + " passed, " + fail + " failed");
  finish(fail ? 1 : 0, site, app);
  // Best effort: on Windows the server may still hold the database open
  // until it has closed, and deleting it then throws EBUSY.
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {}
})().catch((e) => { console.error(e); finish(1, site, app); });
