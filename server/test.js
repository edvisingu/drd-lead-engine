/* Integration tests: boots a real server against a real seeded database and
 * exercises the API over HTTP. No mocks. */
process.env.DRD_ADMIN_PASSWORD = "test-password-123";
process.env.DRD_SESSION_SECRET = "test-session-secret";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { seed } = require("./seed.js");
const { create } = require("./server.js");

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

  // send gated on status
  eq("send on Draft -> 409", (await api("POST", "/v1/campaigns/" + cid + "/send", { limit: 5 })).status, 409);
  eq("start campaign", (await api("POST", "/v1/campaigns/" + cid + "/start")).body.status, "Active");
  const sent = await api("POST", "/v1/campaigns/" + cid + "/send", { limit: 5 });
  eq("send 200", sent.status, 200);
  ok("sent at least one", sent.body.sent > 0, JSON.stringify(sent.body));
  const analytics1 = await api("GET", "/v1/campaigns/" + cid + "/analytics");
  eq("campaign analytics reflects sends", analytics1.body.data.sent, sent.body.sent);

  // budget ceiling actually stops sending
  const big = await api("POST", "/v1/campaigns", { name: "Budget Test", budget: 0.05 });
  await api("POST", "/v1/campaigns/" + big.body.data.id + "/start");
  await api("POST", "/v1/campaigns/" + big.body.data.id + "/import", { leads: ps.body.data.slice(3, 9).map((p) => ({ email: p.email })) });
  const bsend = await api("POST", "/v1/campaigns/" + big.body.data.id + "/send", { limit: 6 });
  ok("budget ceiling blocks sends", bsend.body.skipped_budget > 0, JSON.stringify(bsend.body));
  const bc = await api("GET", "/v1/campaigns/" + big.body.data.id);
  ok("spend never exceeds budget", bc.body.data.spend <= bc.body.data.budget, `spend=${bc.body.data.spend} budget=${bc.body.data.budget}`);

  eq("pause campaign", (await api("POST", "/v1/campaigns/" + cid + "/pause")).body.status, "Paused");

  // ------------------------------------------------------- inbox / intent
  section("Inbox & reply intelligence");
  const convs = await api("GET", "/v1/conversations?status=Need%20Reply");
  eq("conversations 200", convs.status, 200);
  ok("need-reply threads exist", convs.body.total > 0, "total=" + convs.body.total);

  const fresh = (await api("GET", "/v1/conversations")).body.data.find((c) => c.status === "Sent");
  ok("found a sent thread to reply into", !!fresh, "");

  const inb = await api("POST", "/v1/conversations/" + fresh.id + "/inbound", { body: "Let's talk. What times are you free next week?" });
  eq("inbound 200", inb.status, 200);
  eq("meeting intent classified", inb.body.classification.intent, "Meeting Request");
  eq("meeting intent marked hot", inb.body.classification.hot, true);

  const hot = await api("GET", "/v1/leads/hot");
  ok("hot lead surfaces in hot list", hot.body.data.some((h) => h.conversation_id === fresh.id), "");

  // compliance intent auto-suppresses
  const fresh2 = (await api("GET", "/v1/conversations")).body.data.find((c) => c.status === "Sent");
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

  // ------------------------------------------------- analytics / audit
  section("Analytics, audit & webhooks");
  const an = await api("GET", "/v1/analytics");
  eq("analytics 200", an.status, 200);
  ok("analytics has totals", an.body.data.sent > 0 && an.body.data.byCampaign.length > 0, "");
  ok("analytics produces insights", an.body.data.insights.length > 0, "");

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
  const fresh3 = (await api("GET", "/v1/conversations")).body.data.find((c) => c.status === "Sent");
  if (fresh3) {
    await api("POST", "/v1/conversations/" + fresh3.id + "/inbound", { body: "Thanks, I will take a look." });
    const whd2 = await api("GET", "/v1/webhooks/deliveries");
    ok("newly subscribed hook receives its event", whd2.body.data.some((d) => d.event === "lead.replied"), "");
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
    const sendingMod = require("./sending.js");

    const empty = await api("PUT", "/v1/org/brands/northwind", { legal_name: "  " });
    eq("refuses an empty brand legal name", empty.status, 400);

    const set = await api("PUT", "/v1/org/brands/northwind", {
      legal_name: "Northwind Sports, a trade name of 99999999 Canada Inc." });
    eq("stores a brand legal name", set.status, 200);
    eq("echoes it back", set.body.legal_name, "Northwind Sports, a trade name of 99999999 Canada Inc.");

    const list = await api("GET", "/v1/org/brands");
    eq("lists one brand identity", list.body.data.length, 1);
    eq("and reports the org fallback alongside it", typeof list.body.org_legal_name, "string");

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
  section("Whitelabel: operator identity");
  {
    const { DATA, ENGINE } = require("./shared.js");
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

  // ------------------------------------------- hardening (security review)
  section("Hardening: CSRF, sessions, limits, validation");
  {
    const post = (p, body, headers) => fetch(BASE + p, { method: "POST",
      headers: Object.assign({ "content-type": "application/json" }, headers || {}), body });

    const cross = await post("/v1/suppressions", '{"value":"csrf@probe.example"}',
      { cookie, origin: "https://evil.example", "content-type": "text/plain" });
    eq("cross-origin cookie POST -> 403", cross.status, 403);
    const same = await post("/v1/suppressions", '{"value":"  Same.Origin@Probe.Example "}',
      { cookie, origin: BASE });
    eq("same-origin cookie POST -> 201", same.status, 201);
    eq("suppression value is trimmed and lowercased", (await same.json()).value, "same.origin@probe.example");
    eq("leading @ is stored as a domain",
      (await api("POST", "/v1/suppressions", { value: "@AtDomain.example" })).body.value, "atdomain.example");
    eq("non-string suppression value -> 400", (await api("POST", "/v1/suppressions", { value: 42 })).status, 400);

    // A recipient's own opt-out cannot be deleted by the operator.
    const optOut = (await api("GET", "/v1/suppressions")).body.data.find((s) => s.reason === "Unsubscribe request");
    ok("an inbound opt-out suppression exists to test", !!optOut);
    if (optOut) eq("deleting a recipient opt-out -> 409",
      (await api("DELETE", "/v1/suppressions/" + optOut.id)).status, 409);

    eq("mailbox daily_cap above 2000 -> 400",
      (await api("POST", "/v1/mailboxes", { address: "big@sender.example", daily_cap: 1000000 })).status, 400);
    eq("negative daily_cap -> 400",
      (await api("POST", "/v1/mailboxes", { address: "neg@sender.example", daily_cap: -5 })).status, 400);
    eq("unknown provider -> 400",
      (await api("POST", "/v1/mailboxes", { address: "p@sender.example", provider: "smtp-anywhere" })).status, 400);
    eq("min_gap_seconds 0 is accepted",
      (await api("POST", "/v1/mailboxes", { address: "gap0@sender.example", min_gap_seconds: 0 })).status, 201);
    const mbs = (await api("GET", "/v1/mailboxes")).body.data;
    eq("min_gap_seconds 0 is stored as 0, not 180",
      (mbs.find((m) => m.address === "gap0@sender.example") || {}).min_gap_seconds, 0);

    eq("non-object JSON body -> 400", (await post("/v1/suppressions", '"text"', { authorization: "Bearer " + TOKEN })).status, 400);
    // The server answers 413 and closes the connection without reading the
    // upload, so a client still sending may see a reset rather than the reply.
    const bigStatus = await post("/v1/auth/login", JSON.stringify({ password: "x".repeat(11 * 1024 * 1024) }))
      .then((r) => r.status, () => "reset");
    ok("oversized body is refused before authentication", bigStatus === 413 || bigStatus === "reset", String(bigStatus));
    eq("the server is still healthy afterwards", (await api("GET", "/v1/health", null, null)).status, 200);
    const declared = await new Promise((resolve) => {
      const u = new URL(BASE);
      const sock = require("net").connect(+u.port, u.hostname, () =>
        sock.write("POST /v1/auth/login HTTP/1.1\r\nHost: " + u.host + "\r\nContent-Type: application/json\r\n" +
          "Content-Length: 999999999\r\n\r\n"));
      let buf = "";
      sock.on("data", (d) => { buf += d; });
      sock.on("close", () => resolve(buf.split("\r\n")[0]));
      sock.setTimeout(5000, () => sock.destroy());
    });
    ok("a declared oversized body gets 413 without being read", /^HTTP\/1\.1 413/.test(declared), declared);

    // Logout revokes the cookie server-side, not just in the browser.
    const login2 = await post("/v1/auth/login", JSON.stringify({ password: "test-password-123" }));
    const cookie2 = (login2.headers.get("set-cookie") || "").split(";")[0];
    eq("fresh session works", (await fetch(BASE + "/v1/org", { headers: { cookie: cookie2 } })).status, 200);
    await post("/v1/auth/logout", "", { cookie: cookie2, origin: BASE });
    eq("the cookie is rejected after logout", (await fetch(BASE + "/v1/org", { headers: { cookie: cookie2 } })).status, 401);

    // Runs last: it locks this address out of login for the rest of the run.
    const codes = [];
    for (let i = 0; i < 11; i++) codes.push((await post("/v1/auth/login", JSON.stringify({ password: "wrong" + i }))).status);
    eq("10 wrong passwords then 429", codes.slice(0, 10).every((c) => c === 401) && codes[10], 429);
    eq("even the right password is refused while locked out",
      (await post("/v1/auth/login", JSON.stringify({ password: "test-password-123" }))).status, 429);

    // The passwordless loopback fallback needs a server with no password, so
    // it runs in a child process.
    const child = require("child_process").spawnSync(process.execPath, ["--no-warnings", "-e", `
      const os=require("os"),fs=require("fs"),p=require("path");
      const db=p.join(fs.mkdtempSync(p.join(os.tmpdir(),"drd-lb-")),"l.db");
      require(${JSON.stringify(__dirname + "/seed.js")}).seed(db,{force:true});
      const srv=require(${JSON.stringify(__dirname + "/server.js")}).create({dbFile:db,quiet:true});
      srv.listen(0,"127.0.0.1",async()=>{
        const port=srv.address().port, b="http://127.0.0.1:"+port, out={};
        out.local=(await fetch(b+"/v1/org")).status;
        out.csrf=(await fetch(b+"/v1/suppressions",{method:"POST",headers:{"content-type":"text/plain",origin:"https://evil.example"},body:'{"value":"x@csrf.example"}'})).status;
        out.rebind=await new Promise(r=>require("http").get({host:"127.0.0.1",port,path:"/v1/org",headers:{host:"attacker.example:"+port}},x=>{x.resume();r(x.statusCode)}));
        let pub=0; for(let i=0;i<301;i++) pub=(await fetch(b+"/u/guess"+i,{method:"POST"})).status;
        out.publicLimited=pub; out.operatorAfter=(await fetch(b+"/v1/org")).status;
        console.log(JSON.stringify(out)); srv.close(()=>process.exit(0));
      });`], { env: Object.assign({}, process.env, { DRD_ADMIN_PASSWORD: "", DRD_SESSION_SECRET: "" }), encoding: "utf8", timeout: 60000 });
    let lb = {};
    try { lb = JSON.parse(child.stdout.trim().split("\n").pop()); } catch (e) {}
    eq("loopback fallback still serves the local operator", lb.local, 200);
    eq("cross-origin page cannot use the loopback fallback", lb.csrf, 401);
    eq("a rebound Host cannot use the loopback fallback", lb.rebind, 401);
    eq("public route traffic is rate limited per address", lb.publicLimited, 429);
    eq("public traffic does not use up the operator's allowance", lb.operatorAfter, 200);
  }

  console.log(`\n\x1b[1m${pass} passed, ${fail} failed\x1b[0m`);
  if (failures.length) { console.log("\nFailures:"); failures.forEach((f) => console.log(" - " + f)); }
  server.close();
  try { fs.unlinkSync(DB); fs.unlinkSync(DB + "-wal"); fs.unlinkSync(DB + "-shm"); } catch (e) {}
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("FATAL", e); try { server && server.close(); } catch (x) {} process.exit(1); });
