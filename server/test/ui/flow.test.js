#!/usr/bin/env node
/* The operator journey, driven through the real UI against the real server:
 * empty database -> paste CSV -> read the report -> watch the gate change ->
 * try to arm and be refused.
 *
 *   node server/test/ui/flow.test.js
 *
 * Needs Chromium via playwright-core. Skips cleanly if neither is present, so
 * it never breaks a checkout that has no browser.
 *
 * This layer found three bugs the API tests could not:
 *   - the readiness view called a repaint function that did not exist, so it
 *     spun forever behind a toast nobody reads
 *   - a successful import repainted the page, destroying the import report
 *     that is the only record of which rows were rejected and why
 *   - the repaint also reset the operator's toggle, silently changing what the
 *     next import would do
 */
const { finish } = require("../support/exit.js");
/* Not running is not passing. Without a browser this suite reports NOT
 * EXECUTED. That exits 0 for a local checkout with no browser, but exits 1
 * when the UI checks are required (--require-ui, REQUIRE_UI_TESTS=1 or CI), so
 * a CI run cannot go green with the browser layer silently missing. */
const REQUIRED = process.argv.includes("--require-ui") || process.env.REQUIRE_UI_TESTS === "1" || !!process.env.CI;
function notExecuted(reason) {
  console.log((REQUIRED ? "FAIL" : "NOT EXECUTED") + ": the UI flow checks did not run: " + reason +
    (REQUIRED ? " (UI checks are required here)" : ". Run npm run test:ui:required to make this an error."));
  process.exit(REQUIRED ? 1 : 0);
}
let chromium;
try { chromium = require("playwright-core").chromium; }
catch (e) {
  try { chromium = require("/opt/node-tools/node_modules/playwright-core").chromium; }
  catch (e2) {
    try { chromium = require("playwright").chromium; }
    catch (e3) { notExecuted("playwright-core is not installed. Run npm run test:ui:setup (installs it without changing package.json)"); }
  }
}
/* Where Chromium is: CHROMIUM_PATH if set, then the cloud sandbox's copy, then
 * the build Playwright downloaded itself (npm run test:ui:setup). The sandbox
 * path alone meant the suite could never run on Windows or macOS (QA-11). */
const SANDBOX_CHROMIUM = "/opt/pw-browsers/chromium";
let BROWSER = process.env.CHROMIUM_PATH || (require("fs").existsSync(SANDBOX_CHROMIUM) ? SANDBOX_CHROMIUM : null);
if (!BROWSER) { try { const p = chromium.executablePath(); if (p && require("fs").existsSync(p)) BROWSER = p; } catch (e) {} }
if (!BROWSER || !require("fs").existsSync(BROWSER))
  notExecuted("no Chromium found" + (BROWSER ? " at " + BROWSER : "") + ". Run npm run test:ui:setup, or set CHROMIUM_PATH");

/* Hermetic: this suite drives the passwordless loopback owner flow, so it must
 * not inherit a password, public mode or Google credentials from whoever runs
 * it. With DRD_ADMIN_PASSWORD set, the app showed the sign-in screen and the
 * first step timed out (QA-1). */
for (const k of ["DRD_ADMIN_PASSWORD", "DRD_PUBLIC", "DRD_SESSION_SECRET", "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET", "GMAIL_REFRESH_TOKEN", "ANTHROPIC_API_KEY"]) delete process.env[k];
const fs = require('fs');
const p = require("path").join(require("fs").mkdtempSync(require("path").join(require("os").tmpdir(),"drd-ui-")),"uiflow.db");
process.env.DRD_DB_PATH = p;
process.env.DRD_PUBLIC_URL = "https://leads.example.invalid";
const { open } = require(require("path").join(__dirname, "..", "..", "data", "db.js"));
const db = open(p);
db.prepare("INSERT INTO organizations (id,name,plan,credits_included,credits_used,autopilot,created_at,send_armed,demo_data,legal_name,mailing_address,contact_email) VALUES ('org_root','EdVisingU','Growth',5000,0,1,?,0,0,?,?,?)")
  .run(Date.now(), "Example Org Inc.", "1 Example Road, Toronto ON", "owner@example.invalid");
db.prepare("INSERT INTO users (id,org_id,email,name,role,created_at) VALUES ('u','org_root','a@b.c','Owner','owner',?)").run(Date.now());
db.close();

let n=0,f=0;
const ok=(name,c,d)=>{if(c){n++;console.log("  PASS "+name)}else{f++;console.log("  FAIL "+name+(d?" -- "+d:""))}};

const srv = require(require("path").join(__dirname, "..", "..", "api", "server.js")).create();
srv.listen(0, '127.0.0.1', async () => {
  const base = 'http://127.0.0.1:' + srv.address().port;
  const b = await chromium.launch({ executablePath: BROWSER });
  const ctx = await b.newContext({ viewport: { width: 1440, height: 1100 } });
  const pg = await ctx.newPage();
  const errs = [];
  pg.on('pageerror', e => errs.push('PAGEERROR: ' + e.message));
  // A 400 for the deliberately-bad import and a 409 for the refused arm are
  // correct HTTP responses, not JavaScript errors.
  pg.on('console', m => {
    if (m.type() !== 'error') return;
    if (/status of (400|409)/.test(m.text())) return;
    errs.push('CONSOLE: ' + m.text());
  });
  await pg.goto(base + '/', { waitUntil: 'load' });
  await pg.waitForTimeout(1800);
  const toGoLive = async () => {
    await pg.evaluate(() => {
      const btn = [...document.querySelectorAll('.js-nav button')].find(b => /Go live/.test(b.textContent));
      if (btn) btn.click();
    });
    await pg.waitForTimeout(1800);
  };
  await toGoLive();

  console.log("\n0. A failing check says where it is fixed (tester feedback UX-03)");
  const fix = await pg.evaluate(() => {
    const rows = [...document.querySelectorAll('table.tbl tbody tr')];
    const real = rows.find(r => /has real contacts/i.test(r.textContent));
    const mailbox = rows.find(r => /has active mailbox/i.test(r.textContent));
    const btn = real && real.querySelector('[data-fix]');
    if (btn) btn.click();
    return { hasButton: !!btn, target: btn && btn.dataset.fix,
      outside: !!mailbox && /Set up outside the app/.test(mailbox.textContent),
      focused: document.activeElement && document.activeElement.id };
  });
  ok("a check fixable on this page has a Fix this button", fix.hasButton && fix.target === "gl-import", JSON.stringify(fix));
  ok("the button moves focus to the import panel", fix.focused === "gl-import", JSON.stringify(fix));
  ok("a check fixed outside the app says so", fix.outside, JSON.stringify(fix));

  console.log("\n1. Template button fills the box");
  await pg.click('[data-act="imp-template"]');
  await pg.waitForTimeout(900);
  const tmpl = await pg.inputValue('#imp-csv');
  ok("template loaded into the textarea", /consent_basis/.test(tmpl), tmpl.slice(0,60));

  console.log("\n2. A file with no provenance is rejected, visibly");
  await pg.fill('#imp-csv', "email,name,company\nx@y.example,X,Y\n");
  await pg.evaluate(() => { const c=document.getElementById('imp-skipmx'); c.checked=true; });
  await pg.click('[data-act="imp-run"]');
  await pg.waitForTimeout(1200);
  let report = await pg.textContent('#imp-out');
  ok("the error names the missing columns", /consent_basis/.test(report), report.slice(0,160));
  ok("the error explains why provenance is required up front",
    /cannot be reconstructed/.test(report), report.slice(0,220));

  console.log("\n3. A real file imports, and the report names each rejection");
  const today = new Date().toISOString().slice(0,10);
  const csv = [
    "email,name,company,consent_basis,consent_captured_at,consent_source,consent_evidence,role_relevance,anti_solicitation_checked",
    "director@northgate.example,Jane Coach,Northgate Soccer Club,implied_publication,"+today+",https://northgate.example/staff,evidence/n.png,Website and records pitch,yes",
    "ad@templeton.example,Sam Reid,Templeton High School Athletics,implied_publication,"+today+",https://templeton.example/athletics,evidence/t.png,Athlete records pitch,yes",
    "bought@vendor.example,Bought Lead,ListVendor,purchased_list,"+today+",a data vendor,,,",
    "nodate@club.example,No Date,Some Club,express,whenever,Signed up,,,"
  ].join("\n")+"\n";
  await pg.fill('#imp-csv', csv);
  await pg.click('[data-act="imp-run"]');
  await pg.waitForTimeout(1600);
  report = await pg.textContent('#imp-out');
  const accepted = await pg.evaluate(() => {
    const t = [...document.querySelectorAll('#imp-out .stat')].find(s => /Accepted/.test(s.textContent));
    return t ? Number((t.textContent.match(/Accepted\s*([0-9,]+)/) || [])[1]) : null;
  });
  ok("exactly 2 rows accepted", accepted === 2, "accepted=" + accepted);
  ok("rejections are listed by reason", /consent invalid|consent_invalid/.test(report), report.slice(0,200));
  ok("the rejected rows table shows line numbers",
    await pg.evaluate(() => !!document.querySelector('#imp-out table.tbl tbody tr')));
  ok("verification-skipped is stated, not hidden", /Verification was skipped/.test(report));

  console.log("\n4. The gate updates after the import");
  await pg.waitForTimeout(1200);
  const after = await pg.evaluate(() => {
    const txt = [...document.querySelectorAll('.stat')].map(s => s.textContent.replace(/\s+/g,' ').trim());
    const rows = [...document.querySelectorAll('table.tbl tbody tr')].map(r => r.textContent.replace(/\s+/g,' ').trim());
    return {
      tiles: txt.slice(0,4),
      realContactsPass: rows.some(r => /has real contacts/i.test(r) && /PASS/.test(r)),
      consentPass: rows.some(r => /consent coverage/i.test(r) && /PASS/.test(r)),
      mailboxFail: rows.some(r => /has active mailbox/i.test(r) && /FAIL/.test(r)),
      clearanceFail: rows.some(r => /clearance recorded/i.test(r) && /FAIL/.test(r)),
      armDisabled: (document.querySelector('[data-act="gl-arm"]')||{}).disabled,
    };
  });
  console.log("   tiles:", JSON.stringify(after.tiles));
  ok("has-real-contacts now passes", after.realContactsPass);
  ok("consent coverage now passes", after.consentPass);
  ok("no mailbox still fails", after.mailboxFail);
  ok("missing clearance still fails", after.clearanceFail);
  ok("arming is still refused", after.armDisabled === true);

  console.log("\n5. Arming is refused and the operator is told");
  // Force-enable the button to prove the server refuses, not just the UI.
  await pg.evaluate(() => { const b=document.querySelector('[data-act="gl-arm"]'); if(b) b.disabled=false; document.querySelectorAll('.toast').forEach((t) => t.remove()); });
  // Arming is hold-to-confirm: a plain click only explains the gesture.
  await pg.click('[data-act="gl-arm"]');
  await pg.waitForTimeout(400);
  const tapToast = await pg.evaluate(() => [...document.querySelectorAll('.toast')].map((t) => t.textContent).join(" | "));
  ok("a plain click on Arm does not arm; it says to press and hold", /press and hold/i.test(tapToast) && !/Refused/.test(tapToast), tapToast);
  const armBox = await pg.locator('[data-act="gl-arm"]').boundingBox();
  await pg.mouse.move(armBox.x + armBox.width / 2, armBox.y + armBox.height / 2);
  await pg.mouse.down(); await pg.waitForTimeout(1500); await pg.mouse.up();
  await pg.waitForTimeout(1200);
  const toast = await pg.evaluate(() => [...document.querySelectorAll('.toast')].map((t) => t.textContent).join(" | "));
  ok("a refusal toast is shown", /Refused|readiness/i.test(toast), toast);
  const dismissed = await pg.evaluate(() => { const t = document.querySelector('.toast'); if (!t) return false; t.querySelector('.toast-x').click(); return true; });
  await pg.waitForTimeout(400);
  ok("a toast can be dismissed with its close button", dismissed && await pg.evaluate(() => ![...document.querySelectorAll('.toast')].some((t) => /press and hold/i.test(t.textContent))));
  const marks = await pg.evaluate(() => document.querySelectorAll('table.tbl .checkstate .smark').length);
  ok("each readiness check carries a status shape, not only a colour", marks >= 5, "marks=" + marks);
  const armedPill = await pg.evaluate(() => [...document.querySelectorAll('.pill')].some(p => p.textContent === 'ARMED'));
  ok("the system did NOT become armed", armedPill === false);

  console.log("\n6. The UI says what is live, what is sample, and what was not saved");
  const pill = await pg.evaluate(() => (document.querySelector('#modepill')||{}).textContent || "");
  ok("the mode pill does not claim a fully live backend", /partly sample/i.test(pill), pill);
  const banner = await pg.evaluate(() => document.body.innerText);
  ok("a persistent banner names the sample-data screens", /PARTLY SAMPLE/.test(banner) && /Generated sample data/.test(banner));
  ok("toasts are announced to screen readers", await pg.evaluate(() => (document.querySelector('#toasts')||{}).getAttribute && document.querySelector('#toasts').getAttribute('aria-live') === 'polite'));
  await pg.evaluate(() => window.__drd.go("campaigns"));
  await pg.waitForTimeout(300);
  await pg.click('[data-act="new-camp"]');
  await pg.waitForTimeout(300);
  const newCampToast = await pg.evaluate(() => [...document.querySelectorAll('.toast')].map(t => t.textContent).join(" | "));
  ok("a browser-only action says it was not saved", /not saved to the server/i.test(newCampToast), newCampToast);
  const focus = await pg.evaluate(() => {
    const opener = document.querySelector('#modepill') || document.body;
    opener.setAttribute('tabindex', '-1'); opener.focus();
    window.__drd.openDrawer('<div class="drawer-h"><b>Probe</b><button class="x" aria-label="Close">x</button></div>');
    const inside = !!document.activeElement && !!document.activeElement.closest('#drawer');
    window.__drd.closeDrawer();
    return { inside, returned: document.activeElement === opener };
  });
  ok("opening the drawer moves keyboard focus into it", focus.inside);
  ok("closing it returns focus to where it was", focus.returned);

  console.log("\n7. CSV export cannot carry a spreadsheet formula");
  const cells = await pg.evaluate(() => ["=HYPERLINK(\"http://x\",\"y\")", "+1+1", "-2", "@SUM(A1)", "\tx", "Normal FC", "a,b"].map(window.__drd.csvCell));
  ok("formula-leading values are neutralised", cells.slice(0, 5).every((c) => /^"?'/.test(c)), JSON.stringify(cells));
  ok("ordinary values are unchanged", cells[5] === "Normal FC" && cells[6] === '"a,b"', JSON.stringify(cells.slice(5)));

  console.log("\n7a. The Find palette (F) navigates by keyboard");
  await pg.evaluate(() => document.activeElement && document.activeElement.blur());
  await pg.keyboard.press("f"); await pg.waitForTimeout(300);
  const palOpen = await pg.evaluate(() => !!document.querySelector(".cmdk-panel") && document.activeElement.classList.contains("cmdk-input"));
  await pg.keyboard.type("supp"); await pg.waitForTimeout(150);
  await pg.keyboard.press("Enter"); await pg.waitForTimeout(700);
  const palNav = await pg.evaluate(() => document.getElementById("ptitle").textContent);
  await pg.keyboard.press("Control+k"); await pg.waitForTimeout(250);
  await pg.keyboard.press("Escape"); await pg.waitForTimeout(150);
  const palEsc = await pg.evaluate(() => ({ open: !!document.querySelector(".cmdk-panel"), focus: document.activeElement.className }));
  ok("pressing F opens Find with focus in its search box", palOpen);
  ok("typing filters and Enter opens the screen", palNav === "Data & Compliance", palNav);
  ok("Escape closes it and returns focus to the trigger", !palEsc.open && /cmdk-trigger/.test(palEsc.focus), JSON.stringify(palEsc));

  console.log("\n7c. Inbox: sliding status tabs and an intent filter");
  await pg.evaluate(() => window.__drd.go("inbox")); await pg.waitForTimeout(600);
  const tabs0 = await pg.evaluate(() => ({ n: document.querySelectorAll('#inbox-tabs [role="tab"]').length,
    selected: (document.querySelector('#inbox-tabs [aria-selected="true"]') || {}).textContent || "" }));
  await pg.click('#inbox-tabs [data-id="All"]'); await pg.waitForTimeout(500);
  const tabs1 = await pg.evaluate(() => (document.querySelector('#inbox-tabs [aria-selected="true"]') || {}).dataset.id);
  await pg.click("#inbox-intents .fdisc-btn"); await pg.waitForTimeout(250);
  const fd = await pg.evaluate(() => ({ expanded: document.querySelector("#inbox-intents .fdisc-btn").getAttribute("aria-expanded"),
    chips: document.querySelectorAll("#inbox-intents .fdisc-chip").length }));
  ok("Inbox shows three status tabs with counts", tabs0.n === 3 && /Need Reply\s*\d+/.test(tabs0.selected), JSON.stringify(tabs0));
  ok("choosing a tab selects it after the re-render", tabs1 === "All", tabs1);
  ok("the intent filter opens into one chip per classifier intent", fd.expanded === "true" && fd.chips >= 11, JSON.stringify(fd));
  // Keyboard triage: j moves to the next thread, k back.
  await pg.evaluate(() => document.activeElement && document.activeElement.blur());
  const th0 = await pg.evaluate(() => (document.querySelector('.thread.on') || {}).dataset ? document.querySelector('.thread.on').dataset.th : null);
  await pg.keyboard.press("j"); await pg.waitForTimeout(500);
  const th1 = await pg.evaluate(() => (document.querySelector('.thread.on') || {}).dataset ? document.querySelector('.thread.on').dataset.th : null);
  await pg.keyboard.press("k"); await pg.waitForTimeout(500);
  const th2 = await pg.evaluate(() => (document.querySelector('.thread.on') || {}).dataset ? document.querySelector('.thread.on').dataset.th : null);
  const nThreads = await pg.evaluate(() => document.querySelectorAll('.thread').length);
  ok("j and k move between inbox threads", nThreads < 2 || (th1 && th1 !== th0 && th2 === th0), JSON.stringify({ th0, th1, th2, nThreads }));

  console.log("\n7d. Sender identity is edited inline and saved by the server");
  await pg.evaluate(() => window.__drd.go("settings")); await pg.waitForSelector(".iecard-row", { timeout: 10000 });
  await pg.click('.iecard-row[data-key="legal_name"] .iecard-value'); await pg.fill(".iecard-input", "UI Flow Test Org Inc.");
  await pg.keyboard.press("Enter"); await pg.waitForTimeout(800);
  const dbId = open(p); const savedName = (dbId.prepare("SELECT legal_name FROM organizations LIMIT 1").get() || {}).legal_name; dbId.close();
  await pg.click('.iecard-row[data-key="contact_email"] .iecard-value'); await pg.fill(".iecard-input", "not-an-email");
  await pg.keyboard.press("Enter"); await pg.waitForTimeout(800);
  const emailErr = await pg.evaluate(() => (document.querySelector(".iecard-err") || {}).textContent || "");
  await pg.keyboard.press("Escape");
  ok("an inline edit saves the legal name to the database", savedName === "UI Flow Test Org Inc.", String(savedName));
  ok("an invalid email is refused with a plain message", /valid email/.test(emailErr), emailErr);

  console.log("\n7e. The engine tour opens on request, steps with the keyboard, and closes");
  await pg.evaluate(() => window.__drd.go("overview")); await pg.waitForTimeout(600);
  const tourAuto = await pg.evaluate(() => !!document.querySelector(".tour-backdrop"));
  await pg.click("[data-act='tour']"); await pg.waitForTimeout(300);
  const tour1 = await pg.evaluate(() => (document.querySelector(".tour-count") || {}).textContent || "");
  await pg.keyboard.press("ArrowRight"); await pg.waitForTimeout(250);
  const tour2 = await pg.evaluate(() => (document.querySelector(".tour-count") || {}).textContent || "");
  await pg.keyboard.press("Escape"); await pg.waitForTimeout(200);
  const tourGone = await pg.evaluate(() => !document.querySelector(".tour-backdrop") && document.activeElement.dataset.act === "tour");
  ok("the tour never opens by itself", tourAuto === false);
  ok("Take the tour opens step 1 and the right arrow moves to step 2", tour1 === "Step 1 of 5" && tour2 === "Step 2 of 5", tour1 + " / " + tour2);
  ok("Escape closes the tour and returns focus to its button", tourGone);

  console.log("\n7b. Charts (Apache ECharts) and motion (Anime.js) load from this server");
  const libs0 = await pg.evaluate(() => ({ anime: typeof window.anime, echarts: typeof window.echarts }));
  await pg.evaluate(() => window.__drd.go("analytics")); await pg.waitForTimeout(2500);
  const chart = await pg.evaluate(() => {
    const el = document.querySelector('[data-chart="segments"]');
    return { canvas: !!(el && el.querySelector("canvas")), label: el ? el.getAttribute("aria-label") : "", echarts: typeof window.echarts };
  });
  await pg.evaluate(() => window.__drd.go("overview")); await pg.waitForTimeout(500);
  // Issue #11: what a person sees, not only what data.js says.
  const brandsShown = await pg.evaluate(() => ({
    picker: Array.from(document.querySelectorAll("#brandsel option")).map((o) => o.value),
    rollup: Array.from(document.querySelectorAll("#page [data-gobrand]")).map((r) => r.dataset.gobrand),
  }));
  ok("brand picker offers exactly the four brands",
    brandsShown.picker.join(",") === "drdverse,edvisingu,drdsports,crediversity", JSON.stringify(brandsShown));
  ok("Overview's roll-up names no retired brand",
    brandsShown.rollup.length > 0 && !brandsShown.rollup.some((x) => x === "hireed" || x === "drdlearn"), JSON.stringify(brandsShown));
  await pg.evaluate(() => window.__drd.go("analytics")); await pg.waitForTimeout(1500);
  // Replacing the page removes old canvases from view either way; what a
  // missing dispose leaks is the chart instances, so count those.
  const again = await pg.evaluate(() => ({ live: window.__drd.liveChartCount(), shown: document.querySelectorAll("[data-chart] canvas").length }));
  ok("Anime.js is loaded on every page; ECharts is not until a chart is shown", libs0.anime === "function" && libs0.echarts === "undefined", JSON.stringify(libs0));
  ok("Analytics draws the segment-fit chart", chart.canvas && chart.echarts === "object", JSON.stringify(chart));
  ok("the chart has a text alternative naming its values", /Segment fit out of 100: .+ \d+/.test(chart.label || ""), chart.label);
  const more = await pg.evaluate(() => ["funnel", "weekly"].map((n) => {
    const el = document.querySelector('[data-chart="' + n + '"]');
    return { n, canvas: !!(el && el.querySelector("canvas")), label: el ? el.getAttribute("aria-label") : "" };
  }));
  ok("Analytics draws the conversion funnel, stages named in its text alternative",
    more[0].canvas && /Enrolled \d+, Emailed \d+, Hot \d+, Meeting \d+/.test(more[0].label), JSON.stringify(more[0]));
  const edge = await pg.evaluate(() => {
    const el = document.querySelector('[data-chart="weekly"]'), c = window.echarts.getInstanceByDom(el);
    const o = c.getOption(), days = o.xAxis[0].data, last = days[days.length - 1];
    const g = document.createElement("canvas").getContext("2d");
    g.font = o.textStyle.fontSize + "px " + o.textStyle.fontFamily;
    return { last, right: c.convertToPixel({ xAxisIndex: 0 }, last) + g.measureText(last).width / 2, width: c.getWidth() };
  });
  ok("the weekly chart has room for its last date", edge.right > 0 && edge.right <= edge.width, JSON.stringify(edge));
  const tt = await pg.evaluate(async () => {
    const box = document.createElement("div");
    box.style.cssText = "position:fixed;left:0;top:0;width:600px;height:180px";
    document.body.appendChild(box);
    const inst = window.TechText(box, { text: "Lead Engine", lineStyle: "dashed", dashLength: 4, dashGap: 2, specks: 15 });
    await new Promise((r) => setTimeout(r, 600));
    const glyphs = box.querySelectorAll(".tt-letter > text:first-child");
    const out = { letters: inst.letters(), dashed: glyphs.length ? glyphs[0].getAttribute("stroke-dasharray") : null,
      specks: box.querySelectorAll(".tt-specks circle").length };
    inst.destroy();
    out.cleared = box.childNodes.length === 0;
    box.remove();
    return out;
  });
  ok("TechText draws each letter as a dashed outline, with specks, and cleans up",
    tt.letters === 11 && /^[0-9.]+ [0-9.]+$/.test(tt.dashed || "") && tt.specks === 15 && tt.cleared, JSON.stringify(tt));
  const sparks = await pg.evaluate(() => [...document.querySelectorAll('[data-chart="spark"]')].map((el) => ({ canvas: !!el.querySelector("canvas"), label: el.getAttribute("aria-label") })));
  ok("Analytics shows three metric cards, each with a sparkline and a text alternative",
    sparks.length === 3 && sparks.every((x) => x.canvas && /by week, oldest first: [\d, ]+$/.test(x.label || "")), JSON.stringify(sparks));
  ok("Analytics draws replies and meetings by week", more[1].canvas && /oldest first: .+ replies, .+ meetings/.test(more[1].label), JSON.stringify(more[1]));
  ok("revisiting a chart screen disposes the old charts", again.live === again.shown && again.shown > 0, JSON.stringify(again));

  console.log("\n8. Alerts can be resolved, and stopped leads resumed, from the UI");
  {
    const d8 = open(p);
    d8.prepare("INSERT INTO alerts (id,org_id,kind,severity,subject,detail,state,count,first_at,last_at) VALUES ('al_ui','org_root','send_needs_review','critical','ui','ui test alert','OPEN',1,?,?)").run(Date.now(), Date.now());
    if (!d8.prepare("SELECT 1 FROM projects WHERE id='prj_ui'").get()) d8.prepare("INSERT INTO projects (id,org_id,name,autopilot,created_at) VALUES ('prj_ui','org_root','UI',0,?)").run(Date.now());
    d8.prepare("INSERT INTO campaigns (id,project_id,name,status,autopilot,budget,created_at,sequence_json) VALUES ('cmp_ui','prj_ui','UI campaign','Active',0,0,?,?)").run(Date.now(), JSON.stringify([{ step: 1, subject: "s", body: "b" }]));
    d8.prepare("INSERT INTO companies (id,name,domain,origin) VALUES ('co_ui','UI FC','ui.example','import')").run();
    d8.prepare("INSERT INTO contacts (id,company_id,name,email,origin) VALUES ('ct_ui','co_ui','Uma Coach','uma@ui.example','import')").run();
    d8.prepare("INSERT INTO campaign_leads (id,campaign_id,contact_id,status,added_at,exit_reason) VALUES ('cl_ui','cmp_ui','ct_ui','Blocked',?,'not_armed')").run(Date.now());
    d8.close();
    pg.on('dialog', (dlg) => dlg.accept(/delivered/.test(dlg.message()) ? 'not_delivered' : 'Checked the mailbox for this test.'));
    await pg.reload(); await pg.waitForTimeout(1200);
    await pg.evaluate(() => window.__drd.go("golive")); await pg.waitForTimeout(1200);
    await pg.click('[data-resolve="al_ui"]'); await pg.waitForTimeout(800);
    const d9 = open(p);
    ok("Resolve asks for a reason and resolves the alert", d9.prepare("SELECT state FROM alerts WHERE id='al_ui'").get().state === "RESOLVED");
    d9.close();
    await pg.evaluate(() => window.__drd.openCampaign("cmp_ui")); await pg.waitForTimeout(1000);
    const listed = await pg.evaluate(() => (document.querySelector('#stopped-leads') || {}).innerText || "");
    ok("the campaign drawer lists the stopped lead and why", /Uma Coach/.test(listed) && /not_armed/.test(listed), listed);
    await pg.click('[data-resume="ct_ui"]'); await pg.waitForTimeout(800);
    const t8 = await pg.evaluate(() => [...document.querySelectorAll('.toast')].map((t) => t.textContent).join(" | "));
    ok("Resume reaches the server, which refuses while disarmed, and says so", /Not resumed: not_armed/.test(t8), t8);
  }

  // Themes: four looks over the same screens. Switching changes the look
  // only; the choice persists, a link can name one, and T cycles them.
  {
    await pg.evaluate(() => { window.__drd.closeDrawer(); window.__drd.go("overview"); }); await pg.waitForTimeout(700);
    const before = await pg.evaluate(() => document.querySelector("#page").innerText.length);
    await pg.click("#themebtn"); await pg.waitForTimeout(400);
    const opts = await pg.evaluate(() => [...document.querySelectorAll("#themepop [data-theme-pick]")].map((b) => b.dataset.themePick));
    ok("the theme menu offers four looks", opts.join(",") === "ledger,aluminium,layers,signal", opts.join(","));
    await pg.click('[data-theme-pick="aluminium"]'); await pg.waitForTimeout(1400);
    const th = await pg.evaluate(() => [document.documentElement.dataset.theme, localStorage.getItem("drd.theme"), !!document.querySelector("#themepop"),
      getComputedStyle(document.querySelector(".sidebar")).position, document.querySelector("#page").innerText.length]);
    ok("picking Aluminium applies it, keeps it and closes the menu", th[0] === "aluminium" && th[1] === "aluminium" && !th[2], th.join(","));
    ok("Aluminium moves the rail into a top bar and keeps the same screen", th[3] === "fixed" && Math.abs(th[4] - before) < 40, th[3] + " " + before + "/" + th[4]);
    // Widened from phone width, the pill must follow: the label on it is white.
    await pg.setViewportSize({ width: 500, height: 950 }); await pg.reload(); await pg.waitForTimeout(1400);
    await pg.setViewportSize({ width: 1440, height: 1100 }); await pg.waitForTimeout(500);
    const pill = await pg.evaluate(() => {
      const on = document.querySelector(".sidebar .js-nav button.on"), g = document.querySelector(".sidebar .js-nav .nav-glide");
      if (!on || !g) return { on: !!on, glide: !!g };
      const a = on.getBoundingClientRect(), z = g.getBoundingClientRect();
      return { on: true, glide: true, dx: Math.abs(a.left - z.left), dw: Math.abs(a.width - z.width) };
    });
    ok("widening from phone width keeps the current screen's highlight under its name",
      pill.glide && pill.dx < 2 && pill.dw < 2, JSON.stringify(pill));
    await pg.keyboard.press("t"); await pg.waitForTimeout(1400);
    ok("T cycles to the next theme", (await pg.evaluate(() => document.documentElement.dataset.theme)) === "layers");
    await pg.goto(base + "/?theme=signal"); await pg.waitForTimeout(1600);
    const sig = await pg.evaluate(() => [document.documentElement.dataset.theme, getComputedStyle(document.querySelector(".topbar")).bottom]);
    ok("?theme=signal opens straight into Signal, status line at the bottom", sig[0] === "signal" && sig[1] === "0px", sig.join(","));
    await pg.evaluate(() => { localStorage.setItem("drd.theme", "ledger"); }); await pg.goto(base + "/"); await pg.waitForTimeout(1400);
    ok("Ledger is the default look", (await pg.evaluate(() => document.documentElement.hasAttribute("data-theme"))) === false);
  }

  await pg.screenshot({ path: require('path').join(require('os').tmpdir(),'drd-uiflow.png') });
  console.log("\n" + "=".repeat(52));
  console.log(f===0 && errs.length===0 ? `ALL ${n} UI FLOW CHECKS PASSED` : `${n} passed, ${f} failed, ${errs.length} js errors`);
  errs.slice(0,4).forEach(e=>console.log(e));
  await b.close(); finish(f===0&&errs.length===0?0:1, srv);
});
