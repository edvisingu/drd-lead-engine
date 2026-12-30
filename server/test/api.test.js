/* Integration tests: boots a real server against a real seeded database and
 * exercises the API over HTTP. No mocks. */
require("./support/clean-env.js"); // QA-17: no real credentials or auth settings from the shell
const { finish } = require("./support/exit.js");
process.env.DRD_ADMIN_PASSWORD = "test-password-123";
process.env.DRD_SESSION_SECRET = "test-session-secret";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { seed } = require("../data/seed.js");
const { create } = require("../api/server.js");

const DB = path.join(os.tmpdir(), "drd-test-" + Date.now() + ".db");
let TOKEN, BASE, server;
let pass = 0, fail = 0;
const failures = [];

function ok(name, cond, detail) {
  if (cond) { pass++; console.log("  \x1b[32mPASS\x1b[0m " + name); }
  else { fail++; failures.push(name + (detail ? " — " + detail : "")); console.log("  \x1b[31mFAIL\x1b[0m " + name + (detail ? "  (" + detail + ")" : "")); }
}
const eq = (name, a, b) => ok(name, a === b, `expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);

async function api(method, p, body, token) {
  const res = await fetch(BASE + p, {
    method,
    headers: Object.assign({ "content-type": "application/json" },
      token === null ? {} : { authorization: "Bearer " + (token || TOKEN) }),
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch (e) {}
  return { status: res.status, body: json };
}

function section(t) { console.log("\n\x1b[1m" + t + "\x1b[0m"); }

(async () => {
  // force: the suite asserts against a known graph, so it needs the generated
  // one. Everything it creates is origin='demo' and therefore unsendable.
  const s = seed(DB, { apiToken: "drd_live_testtoken", force: true });
  TOKEN = s.token;
  console.log("seeded:", JSON.stringify(s.counts));

  server = create({ dbFile: DB, quiet: true });
  await new Promise((r) => server.listen(0, r));
  BASE = "http://127.0.0.1:" + server.address().port;

  // ---------------------------------------------------------------- auth
  section("Auth");
  eq("health is public", (await api("GET", "/v1/health", null, null)).status, 200);
  eq("no token -> 401", (await api("GET", "/v1/campaigns", null, null)).status, 401);
  eq("bad token -> 401", (await api("GET", "/v1/campaigns", null, "drd_live_wrong")).status, 401);
  eq("valid token -> 200", (await api("GET", "/v1/campaigns")).status, 200);

  // ---- browser session (httpOnly cookie), not a bearer key ----
  const meAnon = await api("GET", "/v1/auth/me", null, null);
  eq("auth/me is public", meAnon.status, 200);
  eq("login is required", meAnon.body.login_required, true);
  eq("anonymous is not authenticated", meAnon.body.authenticated, false);

  const badLogin = await fetch(BASE + "/v1/auth/login", { method: "POST",
    headers: { "content-type": "application/json" }, body: JSON.stringify({ password: "wrong" }) });
  eq("wrong password -> 401", badLogin.status, 401);

  const goodLogin = await fetch(BASE + "/v1/auth/login", { method: "POST",
    headers: { "content-type": "application/json" }, body: JSON.stringify({ password: "test-password-123" }) });
  eq("correct password -> 200", goodLogin.status, 200);
  const setCookie = goodLogin.headers.get("set-cookie") || "";
  ok("session cookie is issued", /drd_session=/.test(setCookie), setCookie.slice(0, 40));
  ok("cookie is httpOnly", /HttpOnly/i.test(setCookie), setCookie);
  ok("cookie is SameSite-scoped", /SameSite=Lax/i.test(setCookie), setCookie);
  const cookie = setCookie.split(";")[0];

  const viaCookie = await fetch(BASE + "/v1/campaigns", { headers: { cookie } });
  eq("session cookie authenticates", viaCookie.status, 200);
  const meAuthed = await fetch(BASE + "/v1/auth/me", { headers: { cookie } }).then((r) => r.json());
  eq("auth/me reports signed in", meAuthed.authenticated, true);

  const forged = await fetch(BASE + "/v1/campaigns", { headers: { cookie: "drd_session=9999999999999.deadbeef" } });
  eq("forged cookie rejected", forged.status, 401);
  const expired = await fetch(BASE + "/v1/campaigns", { headers: { cookie: "drd_session=1.abc" } });
  eq("expired cookie rejected", expired.status, 401);

  // the client config must never ship a key
  const cfg = await fetch(BASE + "/config.js").then((r) => r.text());
  ok("config.js ships no API token", !/drd_live_/.test(cfg) && !/DRD_API_TOKEN/.test(cfg), cfg.slice(0, 90));
  ok("config.js selects cookie auth", /DRD_AUTH="cookie"/.test(cfg), cfg.slice(0, 90));

  // security headers
  const hdr = await fetch(BASE + "/v1/health");
  eq("nosniff header set", hdr.headers.get("x-content-type-options"), "nosniff");
  eq("clickjacking blocked", hdr.headers.get("x-frame-options"), "DENY");

  // -------------------------------------------------------------- search
  section("Search");
  const cs = await api("GET", "/v1/search/companies?q=" + encodeURIComponent("Ontario colleges with more than 200 employees"));
  eq("company search 200", cs.status, 200);
  ok("company search returns rows", cs.body.total > 0, "total=" + cs.body.total);
  ok("parses industry", cs.body.criteria.industries.includes("Higher Education"), JSON.stringify(cs.body.criteria.industries));
  eq("parses region", cs.body.criteria.region, "Ontario");
  eq("parses size floor", cs.body.criteria.sizeMin, 200);
  ok("every result honours size floor", cs.body.data.every((c) => c.size >= 200), "min=" + Math.min(...cs.body.data.map((c) => c.size)));
  ok("every result honours industry", cs.body.data.every((c) => c.industry === "Higher Education"), "");
  ok("results carry score breakdown", !!cs.body.data[0].breakdown && cs.body.data[0].fit_score > 0, "");
  eq("empty query -> 400", (await api("GET", "/v1/search/companies")).status, 400);

  const ps = await api("GET", "/v1/search/people?q=" + encodeURIComponent("directors of teaching and learning at Ontario colleges"));
  eq("people search 200", ps.status, 200);
  ok("people search returns rows", ps.body.total > 0, "total=" + ps.body.total);

  const coId = cs.body.data[0].id;
  const detail = await api("GET", "/v1/companies/" + coId);
  eq("company detail 200", detail.status, 200);
  ok("company detail has contacts", detail.body.data.contacts.length > 0, "");
  eq("unknown company -> 404", (await api("GET", "/v1/companies/co_nope")).status, 404);

  const look = await api("GET", "/v1/companies/" + coId + "/lookalikes");
  eq("lookalikes 200", look.status, 200);
  ok("lookalikes returned with reasons", look.body.data.length > 0 && !!look.body.data[0].reason, "");
  ok("lookalikes exclude source", !look.body.data.some((x) => x.id === coId), "");

  // ------------------------------------------------------------ research
  section("Research & generation");
  const before = (await api("GET", "/v1/usage")).body.data.credits_used;
  const rr = await api("POST", "/v1/research", { company_id: coId });
  eq("research 201", rr.status, 201);
  ok("research has all sections", ["overview","whyNow","productFit","angles","recommendation"].every((k) => rr.body.data[k]), "");
  const after = (await api("GET", "/v1/usage")).body.data.credits_used;
  eq("research meters 4 credits", after - before, 4);
  eq("research is retrievable", (await api("GET", "/v1/research/" + rr.body.id)).status, 200);

  // Research memory: a fresh report is reused, not regenerated and re-billed.
  const again = await api("POST", "/v1/research", { company_id: coId });
  eq("a second research call reuses the remembered report", again.status, 200);
  eq("it is the same report", again.body.id, rr.body.id);
  ok("it says it came from memory", again.body.cached === true, JSON.stringify(again.body).slice(0, 80));
  eq("reuse costs no credits", (await api("GET", "/v1/usage")).body.data.credits_used, after);
  const refreshed = await api("POST", "/v1/research", { company_id: coId, refresh: true });
  eq("an explicit refresh generates a new report", refreshed.status, 201);
  ok("the refresh builds on the earlier conclusions", !!refreshed.body.built_on, String(refreshed.body.built_on));
  const hist = await api("GET", "/v1/companies/" + coId + "/research");
  eq("the account's research history lists both runs, newest first",
    hist.body.data.map((h) => h.id).join(","), [refreshed.body.id, rr.body.id].join(","));
  const stale = await api("POST", "/v1/research", { company_id: coId, max_age_days: 0 });
  eq("a report older than the allowed age is not reused", stale.status, 201);

  const contactId = detail.body.data.contacts[0].id;
  const em = await api("POST", "/v1/emails/generate", { contact_id: contactId, tone: "direct" });
  eq("email generate 200", em.status, 200);
  ok("email has subject and body", !!em.body.data.subject && em.body.data.body.length > 60, "");
  ok("email generation draws on the account's remembered research", !!em.body.research_id,
    String(em.body.research_id));

  // Roadmap item 6 (AI-3): the importer writes only name, domain, industry,
  // country and city. Research and email generation threw on co.sub being
  // null (500), and a partial row printed "null"/"undefined" into copy.
  section("Imported companies (partial rows)");
  {
    const raw = require("../data/db.js").open(DB);
    raw.prepare("INSERT INTO companies (id,name,domain,industry,country,city,origin) VALUES (?,?,?,?,?,?,'import')")
      .run("co_imp_part", "Riverside FC", "riverside.invalid", "Sports", "CA", "Toronto");
    raw.prepare("INSERT INTO companies (id,name,domain,origin) VALUES (?,?,?,'import')")
      .run("co_imp_bare", "Bare Org", "bare.invalid");
    raw.prepare("INSERT INTO contacts (id,company_id,name,email,origin) VALUES (?,?,?,?,'import')")
      .run("ct_imp_part", "co_imp_part", "Sam Rivers", "sam@riverside.invalid");
    raw.prepare("INSERT INTO contacts (id,company_id,name,email,origin) VALUES (?,?,?,?,'import')")
      .run("ct_imp_bare", "co_imp_bare", "Pat Bare", "pat@bare.invalid");
    raw.close();
    const textOf = (o) => JSON.stringify(Object.values(o || {}).filter((v) => typeof v === "string" ||
      (Array.isArray(v) && v.every((x) => typeof x === "string"))));
    for (const [co, ct] of [["co_imp_part", "ct_imp_part"], ["co_imp_bare", "ct_imp_bare"]]) {
      const ir = await api("POST", "/v1/research", { company_id: co });
      eq(co + ": research 201", ir.status, 201);
      const rtext = ir.body && ir.body.data ? textOf(ir.body.data) : "";
      ok(co + ": research prints no null/undefined/NaN", ir.status === 201 && !/\b(null|undefined|NaN)\b/.test(rtext), rtext.slice(0, 300));
      const ie = await api("POST", "/v1/emails/generate", { contact_id: ct });
      eq(co + ": email generate 200", ie.status, 200);
      const etext = ie.body && ie.body.data ? ie.body.data.subject + "\n" + ie.body.data.body : "";
      ok(co + ": email prints no null/undefined/NaN", ie.status === 200 && !/\b(null|undefined|NaN)\b/.test(etext), etext.slice(0, 300));
      eq(co + ": lookalikes 200", (await api("GET", "/v1/companies/" + co + "/lookalikes")).status, 200);
      const idet = await api("GET", "/v1/companies/" + co);
      eq(co + ": detail 200", idet.status, 200);
      ok(co + ": tech and signals come back as lists", idet.status === 200 &&
        Array.isArray(idet.body.data.tech) && Array.isArray(idet.body.data.signals), JSON.stringify(idet.body).slice(0, 200));
    }
  }

  // Roadmap item 7 (AI-1, AI-2): every report listed "site analysis", job
  // postings, press records and a technology fingerprint, none of which was
  // ever read, and the opener stated a synthetic signal as fact ("Saw X ...").
  section("Research names only what it read (roadmap 7)");
  {
    // The "No website, job board or press record was consulted" line is the
    // honest one; every other line must not name a source that was not read.
    const NEVER_READ = /^(?!No website).*(site analysis|job posting|press record|technology fingerprint|funding &)/i;
    const imp = await api("POST", "/v1/research", { company_id: "co_imp_part", refresh: true });
    const isrc = (imp.body && imp.body.data && imp.body.data.sources) || [];
    ok("imported: sources claim nothing that was not read", isrc.length > 0 && !isrc.some((x) => NEVER_READ.test(x)), JSON.stringify(isrc));
    ok("imported: sources say the data is your imported list", isrc.some((x) => /imported list/i.test(x)), JSON.stringify(isrc));
    ok("imported: sources say no website, job board or press record was consulted",
      isrc.some((x) => /no website, job board or press record was consulted/i.test(x)), JSON.stringify(isrc));

    // A seeded (demo) company that carries signals.
    const raw = require("../data/db.js").open(DB);
    const sig = raw.prepare("SELECT c.id AS co, c.signals_json, ct.id AS ct FROM companies c JOIN contacts ct ON ct.company_id=c.id " +
      "WHERE c.origin='demo' AND c.signals_json LIKE '[\"%' LIMIT 1").get();
    raw.close();
    ok("a seeded company with signals exists", !!sig, "");
    const signals = JSON.parse(sig.signals_json);
    const dr = await api("POST", "/v1/research", { company_id: sig.co, refresh: true });
    const dsrc = (dr.body && dr.body.data && dr.body.data.sources) || [];
    ok("demo: sources claim nothing that was not read", dsrc.length > 0 && !dsrc.some((x) => NEVER_READ.test(x)), JSON.stringify(dsrc));
    ok("demo: sources say this is sample data", dsrc.some((x) => /sample data/i.test(x)), JSON.stringify(dsrc));
    const inits = (dr.body && dr.body.data && dr.body.data.initiatives) || [];
    ok("demo: signals are reported as recorded and not verified, not as public fact",
      inits.length === signals.length && inits.every((x) => /^Recorded signal \(not verified\): /.test(x)), JSON.stringify(inits));
    ok("demo: the recommendation asks for a trigger to be verified first",
      /verify/i.test((dr.body && dr.body.data && dr.body.data.recommendation) || ""), dr.body && dr.body.data && dr.body.data.recommendation);

    const de = await api("POST", "/v1/emails/generate", { contact_id: sig.ct });
    eq("demo: email generate 200", de.status, 200);
    const d = (de.body && de.body.data) || {};
    ok("demo: the opener does not say 'Saw ...'", !/\bSaw\b/.test(d.body || ""), (d.body || "").slice(0, 200));
    ok("demo: no signal text appears in the subject or body",
      !signals.some((x) => (d.subject + "\n" + d.body).toLowerCase().includes(String(x).toLowerCase())), d.subject);
    ok("demo: strength does not claim a live trigger", /sector-level/.test(d.strength || "") && !/trigger/i.test(d.strength || ""), d.strength);
  }

  // The browser engine works only on the bundled sample data (no origin).
  {
    const { ENGINE, DATA } = require("../data/shared.js");
    const co = DATA.companies.find((c) => c.signals && c.signals.length);
    const r = ENGINE.deepResearch(co);
    ok("browser engine: sources label the bundled data as sample", r.sources.some((x) => /sample data/i.test(x)) &&
      !r.sources.some((x) => /^(?!No website).*(site analysis|job posting|press record|fingerprint)/i.test(x)), JSON.stringify(r.sources));
  }

  // ----------------------------------------------------------- campaigns
  section("Campaigns");
  const nc = await api("POST", "/v1/campaigns", { name: "Test Campaign", goal: "Book a call", budget: 5 });
  eq("create campaign 201", nc.status, 201);
  const cid = nc.body.data.id;
  eq("new campaign is Draft", nc.body.data.status, "Draft");
  eq("create without name -> 400", (await api("POST", "/v1/campaigns", {})).status, 400);

  // import: suppression + dedupe + unmatched all enforced
  const supEmail = detail.body.data.contacts[0].email;
  await api("POST", "/v1/suppressions", { value: supEmail, reason: "test suppression" });
  const others = ps.body.data.slice(0, 3).map((p) => ({ email: p.email }));
  const imp = await api("POST", "/v1/campaigns/" + cid + "/import", {
    leads: others.concat([{ email: supEmail }, { email: "nobody@nowhere.test" }, { notanemail: 1 }]),
  });
  eq("import 200", imp.status, 200);
  eq("suppressed lead rejected", imp.body.suppressed, 1);
  eq("unmatched lead reported", imp.body.unmatched, 1);
  eq("malformed row reported", imp.body.errors.length, 1);
  ok("valid leads imported", imp.body.imported === others.length, "imported=" + imp.body.imported);
  const imp2 = await api("POST", "/v1/campaigns/" + cid + "/import", { leads: others });
  eq("re-import dedupes", imp2.body.duplicate, others.length);
  eq("import without leads -> 400", (await api("POST", "/v1/campaigns/" + cid + "/import", {})).status, 400);

  // The legacy bulk "send" route never delivered anything, yet it marked
  // leads Contacted, wrote Sent conversations, bumped campaigns.sent and
  // billed credits, with no consent, suppression, demo-data or armed check.
  // Real sending only goes through sequences -> sending.send(). The route
  // must refuse and leave no trace.
  eq("start campaign", (await api("POST", "/v1/campaigns/" + cid + "/start")).body.status, "Active");
  const legacy = await api("POST", "/v1/campaigns/" + cid + "/send", { limit: 5 });
  eq("legacy bulk send is gone (410)", legacy.status, 410);
  eq("it names the real path", legacy.body && legacy.body.error, "legacy_send_removed");
  const afterLegacy = await api("GET", "/v1/campaigns/" + cid + "/analytics");
  eq("no send is counted", afterLegacy.body.data.sent, 0);
  const legacyLeads = await api("GET", "/v1/leads?campaign_id=" + cid);
  ok("no lead was marked Contacted",
    !(legacyLeads.body.data || []).some((l) => l.status === "Contacted"), JSON.stringify(legacyLeads.body.data).slice(0, 200));
  const legacyCamp = await api("GET", "/v1/campaigns/" + cid);
  eq("nothing was billed to the campaign", legacyCamp.body.data.spend, 0);

  eq("pause campaign", (await api("POST", "/v1/campaigns/" + cid + "/pause")).body.status, "Paused");

  // ------------------------------------------------------- inbox / intent
  section("Inbox & reply intelligence");
  const convs = await api("GET", "/v1/conversations?status=Need%20Reply");
  eq("conversations 200", convs.status, 200);
  ok("need-reply threads exist", convs.body.total > 0, "total=" + convs.body.total);

  // A seeded thread that is not already hot. (This used to take a "Sent"
  // thread created by the legacy bulk-send route, which no longer exists.)
  const threads = (await api("GET", "/v1/conversations")).body.data;
  const fresh = threads.find((c) => !c.hot);
  ok("found a thread to reply into", !!fresh, "");

  const inb = await api("POST", "/v1/conversations/" + fresh.id + "/inbound", { body: "Let's talk. What times are you free next week?" });
  eq("inbound 200", inb.status, 200);
  eq("meeting intent classified", inb.body.classification.intent, "Meeting Request");
  eq("meeting intent marked hot", inb.body.classification.hot, true);

  const hot = await api("GET", "/v1/leads/hot");
  ok("hot lead surfaces in hot list", hot.body.data.some((h) => h.conversation_id === fresh.id), "");

  // compliance intent auto-suppresses
  const fresh2 = threads.find((c) => !c.hot && c.id !== fresh.id);
  // QA-16 (F3): the block below used to vanish without a FAIL if the seed changed.
  ok("found a second thread for the unsubscribe checks", !!fresh2, "");
  if (fresh2) {
    const un = await api("POST", "/v1/conversations/" + fresh2.id + "/inbound", { body: "Please remove me from your list and do not contact me again." });
    eq("unsubscribe classified", un.body.classification.intent, "Unsubscribe");
    eq("unsubscribe auto-suppressed", un.body.suppressed, true);
    const sups = await api("GET", "/v1/suppressions");
    const email = (await api("GET", "/v1/conversations/" + fresh2.id)).body.data.contact.email;
    ok("suppression row written", sups.body.data.some((s) => s.value === email), "");
    const blocked = await api("POST", "/v1/conversations/" + fresh2.id + "/reply", { body: "hello again" });
    eq("reply to suppressed contact -> 409", blocked.status, 409);
  }

  // An opt-out must not depend on the classifier. These phrasings were
  // classified Neutral or Interested and the person was NOT suppressed (AI-7).
  const optOuts = [
    "Please remove my address from your list",
    "Sounds good, but please do not email me again",
    "Don't contact me about this.",
  ];
  const spare = threads.filter((c) => !c.hot && c.id !== fresh.id && (!fresh2 || c.id !== fresh2.id)).slice(0, optOuts.length);
  ok("enough seeded threads for the opt-out checks", spare.length === optOuts.length, "have " + spare.length);
  for (let i = 0; i < spare.length; i++) {
    const r = await api("POST", "/v1/conversations/" + spare[i].id + "/inbound", { body: optOuts[i] });
    const em = (await api("GET", "/v1/conversations/" + spare[i].id)).body.data.contact.email;
    const listed = (await api("GET", "/v1/suppressions")).body.data.some((s) => s.value === em);
    ok("opt-out honoured regardless of classifier: \"" + optOuts[i] + "\"", r.body.suppressed === true && listed,
      "intent=" + (r.body.classification && r.body.classification.intent) + " suppressed=" + r.body.suppressed);
  }
  const rep = await api("POST", "/v1/conversations/" + fresh.id + "/reply", { body: "Tuesday 10am works." });
  eq("reply 200", rep.status, 200);
  eq("reply marks thread Replied", (await api("GET", "/v1/conversations/" + fresh.id)).body.data.status, "Replied");

  // ------------------------------------------------------------ meetings
  section("Meetings");
  const mk = await api("POST", "/v1/meetings", { contact_id: fresh.contact.id, campaign_id: fresh.campaign_id });
  eq("book meeting 201", mk.status, 201);
  eq("double-book -> 409", (await api("POST", "/v1/meetings", { contact_id: fresh.contact.id })).status, 409);
  ok("meeting appears in list", (await api("GET", "/v1/meetings")).body.data.some((m) => m.id === mk.body.data.id), "");

  // --------------------------------------------------- suppression admin
  section("Suppression & compliance");
  const addDom = await api("POST", "/v1/suppressions", { value: "blocked-domain.test", reason: "QA" });
  eq("add domain suppression 201", addDom.status, 201);
  eq("duplicate suppression -> 409", (await api("POST", "/v1/suppressions", { value: "blocked-domain.test" })).status, 409);
  eq("delete suppression 200", (await api("DELETE", "/v1/suppressions/" + addDom.body.id)).status, 200);
  eq("delete unknown -> 404", (await api("DELETE", "/v1/suppressions/sup_nope")).status, 404);

  // A manual entry typed with different case or stray spaces used to return
  // 201 and then match nothing: suppression matching compares exact strings
  // and stored addresses are lowercase (IND-8).
  const typed = await api("POST", "/v1/suppressions", { value: "  Mixed.Case@Typed-Example.TEST " });
  eq("manual suppression 201", typed.status, 201);
  eq("it is stored trimmed and lowercased", typed.body.value, "mixed.case@typed-example.test");
  // Common pasted shapes used to be stored verbatim and match nobody (FIX-9).
  for (const [input, want] of [["mailto:Pasted@Typed-Example.test", "pasted@typed-example.test"],
    ["Jane Doe <Jane.Doe@typed-example.test>", "jane.doe@typed-example.test"], ["@whole-domain.test", "whole-domain.test"]]) {
    const r = await api("POST", "/v1/suppressions", { value: input });
    ok("pasted \"" + input + "\" is stored as " + want, r.status === 201 && r.body.value === want, r.status + " " + JSON.stringify(r.body));
  }
  const scoped = await api("POST", "/v1/suppressions", { value: "brand-only@typed-example.test", scope: "Brand" });
  ok("a non-Global scope is stored as Global, not refused as a fake duplicate", scoped.status === 201,
    scoped.status + " " + JSON.stringify(scoped.body));
  // A recipient's own opt-out cannot be deleted through the API.
  const optedOut = (await api("GET", "/v1/suppressions")).body.data
    .find((x) => /unsubscribe request|explicit negative reply/i.test(x.reason || ""));
  ok("there is a recipient opt-out to try", !!optedOut);
  if (optedOut) {
    const del = await api("DELETE", "/v1/suppressions/" + optedOut.id);
    eq("deleting a recipient's opt-out is refused", del.status, 403);
    ok("and the row is still there", (await api("GET", "/v1/suppressions")).body.data.some((x) => x.id === optedOut.id));
  }

  // ------------------------------------------------- analytics / audit
  section("Analytics, audit & webhooks");
  const an = await api("GET", "/v1/analytics");
  eq("analytics 200", an.status, 200);
  // "sent" is real delivered mail from the sends table. The seeded demo
  // campaigns carry counters but never sent anything, so the total is the
  // sum of real sends (0 here), not the old inflated counter.
  ok("analytics has totals", typeof an.body.data.sent === "number" && an.body.data.byCampaign.length > 0 &&
    an.body.data.sent === an.body.data.byCampaign.reduce((t, c) => t + (c.sent || 0), 0), JSON.stringify({ sent: an.body.data.sent }));
  ok("analytics produces insights", an.body.data.insights.length > 0, "");
  // A rate with nothing to divide by is not 0%: with no sends there is no
  // reply rate, and no insight may name a "best" campaign at 0%.
  if (an.body.data.sent === 0) {
    ok("with no sends the reply rate is null, not 0", an.body.data.replyRate === null, String(an.body.data.replyRate));
    ok("no insight ranks campaigns that never sent",
      !an.body.data.insights.some((t) => /reply rate\./.test(t) && /Best-performing/.test(t)), JSON.stringify(an.body.data.insights));
  }

  const aud = await api("GET", "/v1/audit");
  ok("audit log recorded actions", aud.body.data.length > 0, "n=" + aud.body.data.length);
  ok("audit captured the import", aud.body.data.some((a) => a.action === "campaign.import"), "");
  ok("audit captured auto-suppression", aud.body.data.some((a) => a.action === "suppression.auto"), "");

  const whd = await api("GET", "/v1/webhooks/deliveries");
  ok("webhook fired for hot lead", whd.body.data.some((d) => d.event === "lead.hot"), "");
  ok("webhook fired for meeting", whd.body.data.some((d) => d.event === "meeting.booked"), "");
  ok("webhook fired for unsubscribe", whd.body.data.some((d) => d.event === "unsubscribe.received"), "");
  // The default hook does NOT subscribe to lead.replied, so it must never receive it.
  ok("unsubscribed event is filtered out", !whd.body.data.some((d) => d.event === "lead.replied"),
    "lead.replied leaked to a hook that never subscribed to it");

  const wl = await api("GET", "/v1/webhooks");
  eq("list webhooks 200", wl.status, 200);
  ok("default hook listed with its events", wl.body.data.length > 0 && wl.body.data[0].events.includes("lead.hot"), "");
  const wnew = await api("POST", "/v1/webhooks", { url: "https://example.test/hook", events: ["lead.replied"] });
  eq("create webhook 201", wnew.status, 201);
  eq("reject unknown event", (await api("POST", "/v1/webhooks", { url: "https://x.test", events: ["nope.bad"] })).status, 400);
  eq("reject empty events", (await api("POST", "/v1/webhooks", { url: "https://x.test", events: [] })).status, 400);
  eq("reject missing url", (await api("POST", "/v1/webhooks", { events: ["lead.hot"] })).status, 400);

  // now that a hook subscribes to lead.replied, a new inbound must reach it
  // QA-16 (F3): this looked for status "Sent", which no seeded conversation
  // has, so the check below never ran. Any open thread takes an inbound reply.
  const fresh3 = (await api("GET", "/v1/conversations")).body.data
    .find((c) => c.status !== "Closed" && c.id !== fresh.id && (!fresh2 || c.id !== fresh2.id));
  ok("found an open thread for the webhook check", !!fresh3, "");
  if (fresh3) {
    const repliedBefore = (await api("GET", "/v1/webhooks/deliveries")).body.data.filter((d) => d.event === "lead.replied").length;
    await api("POST", "/v1/conversations/" + fresh3.id + "/inbound", { body: "Thanks, I will take a look." });
    const whd2 = await api("GET", "/v1/webhooks/deliveries");
    ok("newly subscribed hook receives its event",
      whd2.body.data.filter((d) => d.event === "lead.replied").length === repliedBefore + 1, "before=" + repliedBefore);
  }
  eq("delete webhook 200", (await api("DELETE", "/v1/webhooks/" + wnew.body.id)).status, 200);
  eq("delete unknown webhook -> 404", (await api("DELETE", "/v1/webhooks/wh_nope")).status, 404);

  // ------------------------------------------------------------- errors
  section("Error handling");
  eq("unknown route -> 404", (await api("GET", "/v1/nope")).status, 404);
  const badJson = await fetch(BASE + "/v1/campaigns", { method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + TOKEN }, body: "{oops" });
  eq("malformed JSON -> 400", badJson.status, 400);
  eq("unknown conversation -> 404", (await api("GET", "/v1/conversations/cnv_nope")).status, 404);

  // ------------------------------------------------------------- static
  section("Static client");
  const idx = await fetch(BASE + "/index.html");
  eq("serves the web client", idx.status, 200);
  ok("client html looks right", (await idx.text()).includes("Dr. D Lead"), "");

  // ------------------------------------------------ sender identity
  // These strings land in the footer of every commercial message, so the
  // tests care as much about what the endpoint REFUSES as what it stores.
  section("Sender identity (CASL)");
  {
    const before = await api("GET", "/v1/org");
    eq("org identity is readable", before.status, 200);
    ok("starts incomplete", before.body.identification_complete === false,
      JSON.stringify(before.body.missing));

    const bad = await api("PATCH", "/v1/org", { contact_email: "not an address" });
    eq("rejects a malformed contact email", bad.status, 400);
    eq("names the reason", bad.body.error, "contact_email_invalid");

    const empty = await api("PATCH", "/v1/org", { legal_name: "   " });
    eq("rejects a whitespace-only legal name", empty.status, 400);

    const none = await api("PATCH", "/v1/org", {});
    eq("rejects an empty patch", none.status, 400);

    // The one that would corrupt real mail: a newline restructures a footer
    // that is assembled by joining lines.
    const inj = await api("PATCH", "/v1/org", {
      legal_name: "Acme Inc.\nUnsubscribe: http://evil.test",
      mailing_address: "1 Road\r\nSomewhere",
    });
    eq("accepts but sanitises", inj.status, 200);
    ok("newlines are stripped from the legal name",
      !/[\r\n]/.test(inj.body.legal_name), JSON.stringify(inj.body.legal_name));
    ok("newlines are stripped from the address",
      !/[\r\n]/.test(inj.body.mailing_address), JSON.stringify(inj.body.mailing_address));

    const good = await api("PATCH", "/v1/org", {
      legal_name: "99999999 Canada Inc.",
      mailing_address: "1 Example Road, Toronto, ON, Canada, M1A 1A1",
      contact_email: "owner@example.invalid",
    });
    eq("accepts a complete identity", good.status, 200);
    ok("identification is now complete", good.body.identification_complete === true,
      JSON.stringify(good.body.missing));

    const after = await api("GET", "/v1/org");
    eq("the legal name persisted", after.body.legal_name, "99999999 Canada Inc.");
    ok("the address persisted", /Example Road/.test(after.body.mailing_address || ""),
      String(after.body.mailing_address));
  }

  // ---------------------------------------------- per-brand identity
  section("Per-brand legal identity");
  {
    const sendingMod = require("../sending/sending.js");

    const empty = await api("PUT", "/v1/org/brands/northwind", { legal_name: "  " });
    eq("refuses an empty brand legal name", empty.status, 400);

    const set = await api("PUT", "/v1/org/brands/northwind", {
      legal_name: "Northwind Sports, a trade name of 99999999 Canada Inc." });
    eq("stores a brand legal name", set.status, 200);
    eq("echoes it back", set.body.legal_name, "Northwind Sports, a trade name of 99999999 Canada Inc.");

    const list = await api("GET", "/v1/org/brands");
    eq("lists one brand identity", list.body.data.length, 1);
    // QA-16 (F15): typeof "string" passed for an empty string.
    const rawOrg = require("../data/db.js").open(DB);
    const orgLegal = rawOrg.prepare("SELECT legal_name FROM organizations WHERE id=(SELECT org_id FROM api_keys WHERE revoked=0 LIMIT 1)").get().legal_name;
    rawOrg.close();
    ok("and reports the org fallback alongside it", typeof list.body.org_legal_name === "string" &&
      list.body.org_legal_name.trim().length > 0 && list.body.org_legal_name === orgLegal,
      JSON.stringify([list.body.org_legal_name, orgLegal]));

    // The footer is where this has to show up, so assert there and not
    // only on the endpoint that wrote it.
    const org = { legal_name: "99999999 Canada Inc.",
      mailing_address: "1 Example Road, Toronto, ON", contact_email: "x@example.invalid" };

    const branded = sendingMod.footer(org, "https://e.test/u/t", "Northwind Sports, a trade name of 99999999 Canada Inc.");
    ok("a branded footer names the brand", branded.ok && /Northwind Sports/.test(branded.text), "");
    ok("and still carries the legal entity", /99999999 Canada Inc\./.test(branded.text), "");

    const plain = sendingMod.footer(org, "https://e.test/u/t");
    ok("with no brand it falls back to the organisation", plain.ok && /99999999 Canada Inc\./.test(plain.text), "");
    ok("and does not invent a brand name", !/Northwind Sports/.test(plain.text), "");

    // An org with no legal name and no brand override must still refuse.
    const naked = sendingMod.footer({ mailing_address: "x", contact_email: "a@b.co" }, "https://e.test/u/t");
    ok("refuses to build with no identity at all", naked.ok === false, JSON.stringify(naked.missing));
    // ...but a brand override alone is enough to identify the sender.
    const overrideOnly = sendingMod.footer({ mailing_address: "x", contact_email: "a@b.co" },
      "https://e.test/u/t", "Acme, a trade name of 1 Co.");
    ok("a brand override alone satisfies identification", overrideOnly.ok === true,
      JSON.stringify(overrideOnly.missing));

    const del = await api("DELETE", "/v1/org/brands/northwind");
    eq("clears a brand identity", del.status, 200);
    eq("and is gone", (await api("GET", "/v1/org/brands")).body.data.length, 0);
    eq("clearing a missing one is 404", (await api("DELETE", "/v1/org/brands/nope")).status, 404);
  }

  // --------------------------------------------------- whitelabel seam
  // The operator's name used to be hardcoded in ten places. This asserts
  // the seam behaviourally rather than by grepping for a name: change the
  // operator, and generated copy must follow. If someone re-inlines a
  // sign-off, the generated body stops tracking this and the test fails.
  // Issue #11. Two of six brands were deleted and every suite stayed green,
  // because nothing asserted the list. The UI reads brands straight from the
  // data layer, so this is the list a person sees. Changing the brands on
  // purpose means changing EXPECTED here in the same commit.
  section("Brand list");
  {
    const { DATA } = require("../data/shared.js");
    const EXPECTED = ["drdverse", "edvisingu", "drdsports", "crediversity"];
    const ids = (DATA.brands || []).map((b) => b.id);
    eq("exactly the expected brands, in order", ids.join(","), EXPECTED.join(","));
    eq("brand count", ids.length, EXPECTED.length);
    eq("the portfolio roll-up is first", DATA.brands[0] && DATA.brands[0].role, "portfolio");
    ok("retired brands stay gone", !ids.some((x) => x === "hireed" || x === "drdlearn"), ids.join(","));
    ok("every brand has a name, domain and ICPs",
      DATA.brands.every((b) => b.name && b.domain && Array.isArray(b.icps)),
      DATA.brands.filter((b) => !(b.name && b.domain && Array.isArray(b.icps))).map((b) => b.id).join(","));
  }

  section("Whitelabel: operator identity");
  {
    const { DATA, ENGINE } = require("../data/shared.js");
    ok("operator is declared in the data layer",
      !!(DATA.operator && DATA.operator.signOff), JSON.stringify(DATA.operator));

    const co = DATA.companies[0];
    const person = DATA.peopleByCompany[co.id][0];
    const original = DATA.operator.signOff;
    try {
      DATA.operator.signOff = "Zzyzx";
      const mail = ENGINE.generateEmail(co, person, { tone: "direct" });
      const body = String(mail.body || "");
      ok("generated email signs off with the configured operator",
        body.includes("Zzyzx"), body.slice(-80));
      ok("the previous operator name is gone from generated copy",
        !body.includes(original), body.slice(-80));
    } finally {
      DATA.operator.signOff = original;
    }
  }

  section("Hardening: tenancy, bodies, mailboxes, loopback");
  {
    // A second org's key must not reach the primary org's records.
    const { open } = require("../data/db.js");
    const crypto = require("crypto");
    const d = open(DB);
    d.prepare("INSERT INTO organizations (id,name,plan,credits_included,credits_used,autopilot,created_at) VALUES ('org_other','Other','Growth',0,0,0,?)")
      .run(Date.now() + 1000);
    d.prepare("INSERT INTO api_keys (id,org_id,name,token_hash,prefix,created_at,revoked) VALUES ('key_other','org_other','Other',?,?,?,0)")
      .run(crypto.createHash("sha256").update("drd_live_otherorg").digest("hex"), "drd_live_othe", Date.now());
    d.close();
    eq("a key for another organization -> 403", (await api("GET", "/v1/campaigns", null, "drd_live_otherorg")).status, 403);

    eq("non-object JSON body -> 400", (await api("POST", "/v1/suppressions", "just text")).status, 400);

    eq("min_gap_seconds 0 is accepted",
      (await api("POST", "/v1/mailboxes", { address: "gap0@sender.example", min_gap_seconds: 0 })).status, 201);
    eq("and stored as 0, not 180",
      ((await api("GET", "/v1/mailboxes")).body.data.find((m) => m.address === "gap0@sender.example") || {}).min_gap_seconds, 0);
    eq("an unknown timezone -> 400",
      (await api("POST", "/v1/mailboxes", { address: "tz@sender.example", timezone: "Mars/Olympus" })).status, 400);

    // The passwordless loopback fallback needs a server with no password.
    const child = require("child_process").spawnSync(process.execPath, ["--no-warnings", "-e", `
      const os=require("os"),fs=require("fs"),p=require("path"),http=require("http");
      const db=p.join(fs.mkdtempSync(p.join(os.tmpdir(),"drd-lb-")),"l.db");
      require(${JSON.stringify(__dirname + "/../data/seed.js")}).seed(db,{force:true});
      const srv=require(${JSON.stringify(__dirname + "/../api/server.js")}).create({dbFile:db,quiet:true});
      const get=(port,host)=>new Promise(r=>http.get({host:"127.0.0.1",port,path:"/v1/org",headers:host?{host}:{}},x=>{x.resume();r(x.statusCode)}));
      srv.listen(0,"127.0.0.1",async()=>{
        const port=srv.address().port, b="http://127.0.0.1:"+port, out={};
        out.local=await get(port);
        out.rebind=await get(port,"attacker.example:"+port);
        const o=require(${JSON.stringify(__dirname + "/../data/db.js")}).open(db); o.prepare("UPDATE organizations SET send_armed=1").run(); o.close();
        out.armedActive=(await fetch(b+"/v1/mailboxes",{method:"POST",headers:{"content-type":"application/json"},body:'{"address":"live@sender.example","status":"Active"}'})).status;
        let pub=0; for(let i=0;i<301;i++) pub=(await fetch(b+"/u/guess"+i,{method:"POST"})).status;
        out.publicLimited=pub; out.operatorAfter=await get(port);
        console.log(JSON.stringify(out)); process.exitCode=0; srv.closeAllConnections(); srv.close(); setTimeout(()=>process.exit(0),1500).unref();
      });`], { env: Object.assign({}, process.env, { DRD_ADMIN_PASSWORD: "", DRD_SESSION_SECRET: "", DRD_PUBLIC: "" }), encoding: "utf8", timeout: 90000 });
    let lb = {};
    try { lb = JSON.parse(child.stdout.trim().split("\n").pop()); } catch (e) { console.log(child.stderr); }
    eq("the loopback fallback still serves the local operator", lb.local, 200);
    eq("a rebound Host cannot use the loopback fallback", lb.rebind, 401);
    eq("an Active mailbox cannot be added while armed", lb.armedActive, 409);
    eq("public route traffic is rate limited per address", lb.publicLimited, 429);
    eq("public traffic does not use up the operator's allowance", lb.operatorAfter, 200);
  }

  section("Route table: the routes with no other HTTP test (QA-15)");
  {
    // qa.md §2 lists these as untested. Every one refuses an anonymous
    // caller, each one that validates its input gives a 400, and the reads
    // give a 200. There are no happy paths for drain, calendar, autopilot or
    // arming: those change what is sent or need Google.
    const raw = require("../data/db.js").open(DB);
    const camp = raw.prepare("SELECT id FROM campaigns LIMIT 1").get().id;
    const conv = raw.prepare("SELECT id, contact_id FROM conversations LIMIT 1").get();
    const icp = raw.prepare("SELECT id FROM icps LIMIT 1").get().id;
    const org = raw.prepare("SELECT org_id FROM api_keys WHERE revoked=0 LIMIT 1").get().org_id;
    raw.prepare("INSERT OR IGNORE INTO alerts (id,org_id,kind,severity,subject,detail,state,count,first_at,last_at) VALUES ('al_qa15',?,'qa15_probe','warn','qa15','route table probe','OPEN',1,?,?)")
      .run(org, Date.now(), Date.now());
    const before = {
      audit: raw.prepare("SELECT COUNT(*) n FROM audit_logs").get().n,
      autopilot: raw.prepare("SELECT autopilot, send_armed FROM organizations WHERE id=?").get(org),
      jobs: raw.prepare("SELECT COUNT(*) n FROM jobs WHERE state='QUEUED'").get().n,
    };
    raw.close();

    const ROUTES = [
      ["PATCH", "/v1/autopilot", { autopilot: false }],
      ["GET", "/v1/icps"], ["PATCH", "/v1/icps/" + icp, { approved: false }],
      ["GET", "/v1/segments"],
      ["GET", "/v1/alerts"], ["POST", "/v1/alerts/al_qa15/ack", {}], ["POST", "/v1/alerts/al_qa15/resolve", { reason: "checked it" }],
      ["GET", "/v1/sends/skip-report"],
      ["GET", "/v1/imports"], ["GET", "/v1/imports/imp_nope"], ["POST", "/v1/import", { csv: "email\n" }], ["GET", "/v1/import/template"],
      ["GET", "/v1/consent/bases"], ["GET", "/v1/consent/coverage"],
      ["GET", "/v1/contacts/" + conv.contact_id + "/consent"], ["POST", "/v1/contacts/" + conv.contact_id + "/consent", { basis: "express" }],
      ["GET", "/v1/pipeline"], ["PATCH", "/v1/conversations/" + conv.id + "/pipeline", { stage: "Won" }],
      ["POST", "/v1/campaigns/" + camp + "/sequence", { sequence: [] }], ["POST", "/v1/campaigns/" + camp + "/preview", { contact_id: conv.contact_id }],
      ["POST", "/v1/campaigns/" + camp + "/enrol", { contact_ids: [conv.contact_id] }], ["GET", "/v1/campaigns/" + camp + "/status"],
      ["POST", "/v1/jobs/drain", {}], ["POST", "/v1/jobs/job_nope/revive", {}],
      ["GET", "/v1/replies"], ["POST", "/v1/replies/poll", {}],
      ["GET", "/v1/calendar/slots"], ["POST", "/v1/calendar/book", { contact_id: conv.contact_id, start: Date.now() + 86400000 }],
      ["GET", "/v1/clearance"], ["POST", "/v1/clearance", { subject: "x", granted_by: "y" }],
      ["POST", "/v1/readiness/arm", { armed: true, skip_dns: true }],
    ];
    const anonFailures = [];
    for (const [m, p, b] of ROUTES) {
      const r = await api(m, p, b, null);
      if (r.status !== 401) anonFailures.push(m + " " + p + " -> " + r.status);
    }
    ok("every route in the table refuses an anonymous caller with 401 (" + ROUTES.length + " routes)", !anonFailures.length, anonFailures.join("; "));
    const after = require("../data/db.js").open(DB);
    const changed = {
      audit: after.prepare("SELECT COUNT(*) n FROM audit_logs").get().n,
      autopilot: after.prepare("SELECT autopilot, send_armed FROM organizations WHERE id=?").get(org),
      jobs: after.prepare("SELECT COUNT(*) n FROM jobs WHERE state='QUEUED'").get().n,
      alert: after.prepare("SELECT state FROM alerts WHERE id='al_qa15'").get().state,
    };
    after.close();
    ok("and the anonymous calls changed nothing (audit, autopilot, arming, jobs, the alert)",
      changed.audit === before.audit && JSON.stringify(changed.autopilot) === JSON.stringify(before.autopilot) &&
      changed.autopilot.send_armed === 0 && changed.jobs === before.jobs && changed.alert === "OPEN",
      JSON.stringify({ before, changed }));
    eq("logout is public by design: an anonymous logout is 200", (await api("POST", "/v1/auth/logout", {}, null)).status, 200);

    // Validation: each of these must refuse its bad input with a 400.
    const BAD = [
      ["POST", "/v1/clearance", {}, "missing_fields"],
      ["POST", "/v1/contacts/" + conv.contact_id + "/consent", {}, "consent_invalid"],
      ["POST", "/v1/alerts/al_qa15/resolve", { reason: "no" }, "reason_required"],
      ["PATCH", "/v1/conversations/" + conv.id + "/pipeline", { stage: "Bogus" }, "bad_stage"],
      ["POST", "/v1/campaigns/" + camp + "/sequence", { sequence: [] }, "invalid_sequence"],
      ["POST", "/v1/campaigns/" + camp + "/preview", {}, "missing_contact_id"],
      ["POST", "/v1/campaigns/" + camp + "/enrol", { contact_ids: [] }, "no_contact_ids"],
      ["POST", "/v1/import", {}, "missing_csv"],
      ["POST", "/v1/calendar/book", {}, null],
    ];
    for (const [m, p, b, code] of BAD) {
      const r = await api(m, p, b);
      ok(m + " " + p.replace(/\/(cmp|ct|pe|cnv|icp)_[\w-]*/g, "/:id") + " with bad input is 400" + (code ? " " + code : ""),
        r.status === 400 && (!code || (r.body && r.body.error === code)), r.status + " " + JSON.stringify(r.body).slice(0, 120));
    }
    // Unknown ids are 404 (or 409 for a job that cannot be revived), never 500.
    eq("PATCH /v1/icps/:unknown is 404", (await api("PATCH", "/v1/icps/icp_nope", { approved: true })).status, 404);
    eq("POST /v1/alerts/:unknown/ack is 404", (await api("POST", "/v1/alerts/al_nope/ack", {})).status, 404);
    eq("GET /v1/imports/:unknown is 404", (await api("GET", "/v1/imports/imp_nope")).status, 404);
    eq("POST /v1/jobs/:unknown/revive is 409", (await api("POST", "/v1/jobs/job_nope/revive", {})).status, 409);

    // Reads.
    const READS = ["/v1/icps", "/v1/segments", "/v1/alerts", "/v1/sends/skip-report", "/v1/imports", "/v1/import/template",
      "/v1/consent/bases", "/v1/consent/coverage", "/v1/contacts/" + conv.contact_id + "/consent", "/v1/pipeline",
      "/v1/campaigns/" + camp + "/status", "/v1/replies", "/v1/clearance"];
    const readFailures = [];
    for (const p of READS) {
      const r = await api("GET", p);
      if (r.status !== 200 || !r.body || typeof r.body !== "object") readFailures.push(p + " -> " + r.status);
    }
    ok("every read route in the table answers 200 with a JSON body (" + READS.length + " routes)", !readFailures.length, readFailures.join("; "));
    const alerts = (await api("GET", "/v1/alerts")).body.data || [];
    ok("the alert list includes the open probe alert", alerts.some((a) => a.id === "al_qa15"), JSON.stringify(alerts.map((a) => a.id)));
  }

  section("The Claude prompts never ask for an unverified trigger (roadmap item 7, AI-2)");
  {
    // A child process with a stand-in SDK and a fake key: the claude provider
    // is chosen, nothing leaves the machine.
    const probe = require("child_process").spawnSync(process.execPath,
      ["--no-warnings", path.join(__dirname, "support", "ai-prompt-probe.js")],
      { env: Object.assign({}, process.env, { ANTHROPIC_API_KEY: "fake-key-for-tests" }), encoding: "utf8", timeout: 20000 });
    let got = null;
    try { got = JSON.parse(probe.stdout.trim().split("\n").pop()); } catch (e) {}
    ok("the probe ran on the claude provider without falling back", !!got && got.provider === "claude" &&
      got.emailProvider === "claude" && got.researchProvider === "claude", (probe.stderr || "") + (probe.stdout || "").slice(0, 300));
    const emailCall = got && got.calls.find((c) => c.tool === "record_email");
    const researchCall = got && got.calls.find((c) => c.tool === "record_research");
    const sys = emailCall ? emailCall.system : "";
    const user = emailCall ? emailCall.user : "";
    ok("the email prompt no longer says to anchor the opener on a trigger", !!emailCall && !/anchor the opener|trigger when one exists/i.test(sys), sys);
    ok("the email prompt forbids citing or implying a trigger, signal, event or funding",
      /do not cite, mention or imply/i.test(sys) && /trigger/.test(sys) && /signal/.test(sys) && /event/.test(sys) && /funding/.test(sys), sys);
    let payload = {};
    try { payload = JSON.parse(user); } catch (e) {}
    ok("the email payload carries no signals, angles or why_now",
      !!emailCall && !("signals" in (payload.company || {})) && !("angles" in payload) && !("why_now" in payload), Object.keys(payload).join());
    ok("no recorded signal or funding detail reaches the email prompt in any field",
      !!emailCall && !/Hiring sales leaders|Published AI policy|hiring revenue|AI policy|Series B|\$12M|capital/i.test(user), user.slice(0, 300));
    ok("it carries pain points and product fit instead",
      Array.isArray(payload.painPoints) && payload.painPoints.length > 0 && typeof payload.productFit === "string" && payload.productFit.length > 0,
      JSON.stringify({ painPoints: payload.painPoints, productFit: payload.productFit }));
    ok("the research prompt labels signals 'Recorded signal (not verified)'",
      !!researchCall && /Recorded signal \(not verified\)/.test(researchCall.system), researchCall && researchCall.system);
  }

  console.log(`\n\x1b[1m${pass} passed, ${fail} failed\x1b[0m`);
  if (failures.length) { console.log("\nFailures:"); failures.forEach((f) => console.log(" - " + f)); }
  try { fs.unlinkSync(DB); fs.unlinkSync(DB + "-wal"); fs.unlinkSync(DB + "-shm"); } catch (e) {}
  finish(fail ? 1 : 0, server);
})().catch((e) => { console.error("FATAL", e); try { server && server.close(); } catch (x) {} process.exit(1); });
