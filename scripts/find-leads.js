#!/usr/bin/env node
/* Lead Finder: harvest a public directory page into an import file (issue #13).
 *
 *   npm run find-leads -- --brand drdsports \
 *       --company "Durham District School Board" --country Canada \
 *       https://www.ddsb.ca/contacts-directory/
 *
 * For each page it:
 *   1. checks robots.txt, and skips the page if robots.txt disallows it
 *   2. fetches the page once and saves what it got as evidence: an HTML
 *      snapshot always, and a PDF as well when Chrome is available
 *      (CHROMIUM_PATH, or Chrome in its usual place)
 *   3. refuses the whole page if it carries a notice refusing unsolicited mail
 *   4. keeps only named people whose published title fits the brand's buyer
 *      roles, with all four implied_publication fields filled in
 *
 * Output goes to --out (default tmp/finder/): leads.csv in the importer's
 * format, report.json listing every address skipped and why, and evidence/.
 *
 * It does not import by default. Read leads.csv and the evidence first: the
 * finder's refusal check reads the page itself, not the site's terms page.
 * Then either upload leads.csv on Data & Compliance, or re-run with
 *   --import --api http://127.0.0.1:8787   (API key in DRD_API_TOKEN)
 * which posts the same file to /v1/import, where consent.js, the suppression
 * list and the importer decide each row exactly as for any other file.
 *
 * It never writes to the database itself and never sends anything.
 */
"use strict";
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const finder = require("../server/intel/finder.js");

const AGENT = "DRDLeadFinder/1.0";
const PAUSE_MS = 2000;

function args(argv) {
  const o = { urls: [], out: path.resolve(__dirname, "..", "tmp", "finder") };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => argv[++i];
    if (a === "--brand") o.brand = val();
    else if (a === "--company") o.company = val();
    else if (a === "--country") o.country = val();
    else if (a === "--city") o.city = val();
    else if (a === "--industry") o.industry = val();
    else if (a === "--roles") o.roles = val().split(",").map((s) => s.trim()).filter(Boolean);
    else if (a === "--out") o.out = path.resolve(val());
    else if (a === "--import") o.import = true;
    else if (a === "--api") o.api = val().replace(/\/+$/, "");
    else if (a === "--no-pdf") o.noPdf = true;
    else if (a === "--skip-mx") o.skipMx = true; // tests only: real imports check the domain takes mail
    else if (a === "--help" || a === "-h") o.help = true;
    else if (/^https?:\/\//i.test(a)) o.urls.push(a);
    else { console.error("Unknown argument: " + a); process.exit(2); }
  }
  return o;
}

function chromePath() {
  const c = [process.env.CHROMIUM_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"];
  return c.find((p) => p && fs.existsSync(p)) || null;
}

async function get(url) {
  const r = await fetch(url, { headers: { "user-agent": AGENT, accept: "text/html,text/plain;q=0.9,*/*;q=0.5" }, redirect: "follow", signal: AbortSignal.timeout(20000) });
  return { status: r.status, url: r.url, text: await r.text() };
}

async function robotsOk(url) {
  const u = new URL(url);
  try {
    const r = await get(u.origin + "/robots.txt");
    // RFC 9309: no file (4xx) allows everything; a server error disallows.
    if (r.status >= 500) return { ok: false, why: "robots.txt returned " + r.status };
    if (r.status >= 400) return { ok: true };
    return finder.robotsAllows(r.text, AGENT, u.pathname + u.search) ? { ok: true } : { ok: false, why: "robots.txt disallows " + u.pathname };
  } catch (e) {
    return { ok: false, why: "robots.txt unreachable (" + e.message + ")" };
  }
}

function savePdf(chrome, url, file) {
  const r = spawnSync(chrome, ["--headless=new", "--disable-gpu", "--no-pdf-header-footer",
    "--print-to-pdf=" + file, "--user-agent=" + AGENT, url], { timeout: 60000, stdio: "ignore" });
  return r.status === 0 && fs.existsSync(file) && fs.statSync(file).size > 0;
}

async function main() {
  const o = args(process.argv.slice(2));
  if (o.help || !o.urls.length) {
    console.log(fs.readFileSync(__filename, "utf8").split("*/")[0].replace(/^#!.*\n\/\* ?/, "").replace(/^ \* ?/gm, ""));
    process.exit(o.help ? 0 : 2);
  }
  const { DATA } = require("../server/data/shared.js");
  const brand = o.brand ? DATA.brands.find((b) => b.id === o.brand) : null;
  if (o.brand && !brand) { console.error("No brand " + o.brand + ". Brands: " + DATA.brands.map((b) => b.id).join(", ")); process.exit(2); }
  if (!brand && !o.roles) { console.error("Pass --brand (its ICP buyer roles decide who is relevant) and/or --roles \"Convenor,Coach\" to add roles."); process.exit(2); }
  if (o.import && !process.env.DRD_API_TOKEN) { console.error("--import needs an API key in DRD_API_TOKEN."); process.exit(2); }

  const evDir = path.join(o.out, "evidence");
  fs.mkdirSync(evDir, { recursive: true });
  const chrome = o.noPdf ? null : chromePath();
  const all = [], pages = [];
  const lastHit = new Map();

  for (const url of o.urls) {
    const host = finder.hostOf(url);
    const wait = (lastHit.get(host) || 0) + PAUSE_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastHit.set(host, Date.now());

    const rb = await robotsOk(url);
    if (!rb.ok) { pages.push({ url, skipped: rb.why }); console.log("SKIP " + url + ": " + rb.why); continue; }
    let page;
    try { page = await get(url); } catch (e) { pages.push({ url, skipped: "fetch failed: " + e.message }); console.log("SKIP " + url + ": " + e.message); continue; }
    if (page.status !== 200) { pages.push({ url, skipped: "HTTP " + page.status }); console.log("SKIP " + url + ": HTTP " + page.status); continue; }

    const at = Date.now();
    const htmlName = finder.evidenceName(page.url, page.text, "html", at);
    fs.writeFileSync(path.join(evDir, htmlName), page.text);
    let evidence = "evidence/" + htmlName;
    if (chrome) {
      const pdfName = htmlName.replace(/\.html$/, ".pdf");
      if (savePdf(chrome, page.url, path.join(evDir, pdfName))) evidence = "evidence/" + pdfName;
    }
    fs.writeFileSync(path.join(evDir, htmlName.replace(/\.html$/, ".json")), JSON.stringify({
      url: page.url, requested: url, fetched_at: new Date(at).toISOString(), agent: AGENT,
      html_snapshot: "evidence/" + htmlName, evidence_ref: evidence }, null, 2));

    const r = finder.rowsFromPage({ url: page.url, html: page.text, fetchedAt: at, evidenceRef: evidence },
      { brand, roles: o.roles, company: o.company, country: o.country, city: o.city, industry: o.industry });
    all.push(...r.rows);
    pages.push({ url: page.url, company: r.company, evidence, addressesFound: r.candidates, rows: r.rows.length, refusal: r.refusal, skipped: r.skipped });
    console.log((r.refusal ? "REFUSED " : "OK ") + page.url + ": " + r.candidates + " addresses, " + r.rows.length + " leads" +
      (r.refusal ? ' (page says: "' + r.refusal + '")' : ""));
  }

  // One row per address across pages: the first page it was found on wins.
  const seen = new Set();
  const rows = all.filter((r) => !seen.has(r.email) && seen.add(r.email));
  fs.writeFileSync(path.join(o.out, "leads.csv"), finder.toCsv(rows));
  const report = { at: new Date().toISOString(), brand: brand && brand.id, pdfEvidence: !!chrome, leads: rows.length, pages };
  fs.writeFileSync(path.join(o.out, "report.json"), JSON.stringify(report, null, 2));
  const reasons = {};
  pages.forEach((p) => (p.skipped && Array.isArray(p.skipped) ? p.skipped : []).forEach((s) => (reasons[s.reason] = (reasons[s.reason] || 0) + 1)));
  console.log("\n" + rows.length + " leads -> " + path.join(o.out, "leads.csv"));
  if (Object.keys(reasons).length) console.log("skipped: " + Object.entries(reasons).map(([k, v]) => k + " " + v).join(", ") + " (details in report.json)");
  if (!chrome) console.log("evidence is HTML snapshots only: set CHROMIUM_PATH to also save PDFs");

  if (o.import) {
    if (!rows.length) { console.log("nothing to import"); return; }
    const api = o.api || "http://127.0.0.1:" + (process.env.PORT || 8787);
    const res = await fetch(api + "/v1/import", { method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + process.env.DRD_API_TOKEN },
      body: JSON.stringify({ csv: finder.toCsv(rows), skip_mx: !!o.skipMx, filename: "lead-finder-" + report.at.slice(0, 10) + ".csv" }) });
    const body = await res.json().catch(() => ({}));
    console.log("import: HTTP " + res.status + ", accepted " + body.accepted + ", rejected " + body.rejected +
      (body.rejectedByReason ? " " + JSON.stringify(body.rejectedByReason) : ""));
    if (!res.ok) process.exitCode = 1;
  }
}

if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });
module.exports = { args, robotsOk };
