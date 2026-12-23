#!/usr/bin/env node
/* Tests personalised asset pages.
 *
 *   node server/test/assets.test.js
 *
 * Each case is a way a personalised page could send more than the system
 * would otherwise send, show something nobody reviewed, or outlive an
 * unsubscribe. The one property that matters most: {{asset_link}} can only
 * ever make a step LESS likely to send.
 */
"use strict";
require("./support/clean-env.js"); // QA-17: no real credentials or auth settings from the shell
const { finish } = require("./support/exit.js");

const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.DRD_PUBLIC_URL = "https://leads.example.invalid";
process.env.DRD_VIDEO_HOSTS = "media.example.invalid";
process.env.DRD_ADMIN_PASSWORD = "assets-test-password";

const { open, id } = require("../data/db.js");
const assets = require("../sending/assets.js");
const seqs = require("../sending/sequences.js");
const runner = require("../sending/runner.js");
const sending = require("../sending/sending.js");

let pass = 0, fail = 0;
const failures = [];
function ok(name, cond, detail) {
  if (cond) { pass++; console.log("  \x1b[32mPASS\x1b[0m " + name); }
  else { fail++; failures.push(name); console.log("  \x1b[31mFAIL\x1b[0m " + name + (detail ? " — " + detail : "")); }
}
const section = (t) => console.log("\n\x1b[1m" + t + "\x1b[0m");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "drd-assets-"));
const DBFILE = path.join(tmp, "a.db");
const db = open(DBFILE);
const ORG = "org_root";
const BRAND = "drdsports";
const VIDEO = "https://media.example.invalid/segments/clubs-intro.mp4";

db.prepare("INSERT INTO organizations (id,name,plan,credits_included,credits_used,autopilot,created_at,send_armed,legal_name,mailing_address,contact_email) VALUES (?,?,'Growth',5000,0,1,?,1,?,?,?)")
  .run(ORG, "T", Date.now(), "T Inc.", "1 St, Toronto ON", "c@example.invalid");
db.prepare("INSERT INTO projects (id,org_id,name,autopilot,created_at) VALUES ('prj',?,'P',1,?)").run(ORG, Date.now());
db.prepare("INSERT INTO mailboxes (id,org_id,address,provider,daily_cap,min_gap_seconds,timezone,status,created_at) VALUES ('mb_1',?,?,'dryrun',500,0,'UTC','Active',?)")
  .run(ORG, "outreach@drdsports.com", Date.now());

function mkContact(email, name, over) {
  const o = over || {};
  const co = id("co");
  db.prepare("INSERT INTO companies (id,name,domain,industry,sub,city,region,country,size,origin) VALUES (?,?,?,?,?,?,?,?,?,?)")
    .run(co, o.company || "Northgate Soccer Club", email.split("@")[1], "Sports Club", "Soccer Club",
      "Oshawa", "Ontario", "Canada", 64, o.origin || "import");
  const ct = id("ct");
  db.prepare("INSERT INTO contacts (id,company_id,name,title,email,origin) VALUES (?,?,?,?,?,?)")
    .run(ct, co, name, "Club Director", email, o.origin || "import");
  if (o.consent !== false) {
    db.prepare("INSERT INTO consents (id,contact_id,org_id,brand_id,basis,source_url,evidence_ref,role_relevance,anti_solicitation_checked,captured_at,captured_by,expires_at,created_at) VALUES (?,?,?,?,'implied_publication',?,?,?,1,?,?,NULL,?)")
      .run(id("cs"), ct, ORG, BRAND, "https://club.example/staff", "evidence/s.png", "Website pitch", Date.now(), "test", Date.now());
  }
  return ct;
}

const ALWAYS = JSON.stringify({ days: [0, 1, 2, 3, 4, 5, 6], startHour: 0, endHour: 24 });
function mkCampaign(sequence) {
  const cid = id("cmp");
  db.prepare("INSERT INTO campaigns (id,project_id,name,goal,tone,status,autopilot,budget,sequence_json,created_at,brand_id,send_window_json) VALUES (?,'prj',?,?,?,'Active',0,0,?,?,?,?)")
    .run(cid, "C " + cid, "Book a call", "direct", JSON.stringify(sequence), Date.now(), BRAND, ALWAYS);
  return cid;
}
const SEQ = [{ step: 1, subject: "{{company}}", body: "Hi {{first_name}},\n\nI made you a page: {{asset_link}}\n\nDr. D" }];
const GOOD = { brand_id: BRAND, headline: "A note for Northgate", brief: "Hi Jane,\n\nShort and specific.", video_url: VIDEO };

seqs.registerJobs(runner);

(async () => {

section("Drafts are only created for contacts who could be emailed anyway");
{
  const demo = mkContact("demo@democlub.example", "Demo Person", { origin: "demo" });
  const r1 = assets.create(db, ORG, Object.assign({ contact_id: demo }, GOOD));
  ok("a generated sample contact gets no page", !r1.ok && r1.reason === "demo_contact", JSON.stringify(r1));
  const nc = mkContact("nc@ncclub.example", "No Consent", { consent: false });
  const r2 = assets.create(db, ORG, Object.assign({ contact_id: nc }, GOOD));
  ok("a contact with no consent gets no page", !r2.ok && r2.error === "contact_not_eligible", JSON.stringify(r2));
  const ct = mkContact("nb@nbclub.example", "No Brand");
  const r3 = assets.create(db, ORG, { contact_id: ct, headline: "h", brief: "b" });
  ok("a page must name its brand", !r3.ok && r3.error === "brand_id_required", JSON.stringify(r3));
}

section("Content rules");
{
  const ct = mkContact("rules@rulesclub.example", "Rules Person");
  const bad = (over) => assets.create(db, ORG, Object.assign({ contact_id: ct }, GOOD, over));
  ok("a third-party video host is refused",
    /allowlisted/.test((bad({ video_url: "https://www.youtube.com/watch.mp4" }).errors || []).join()));
  ok("plain http video is refused", /https/.test((bad({ video_url: "http://media.example.invalid/a.mp4" }).errors || []).join()));
  ok("a non-video file is refused", /mp4/.test((bad({ video_url: "https://media.example.invalid/a.html" }).errors || []).join()));
  ok("a leftover {{placeholder}} is refused", /placeholder/.test((bad({ brief: "Hi {{first_name}}" }).errors || []).join()));
  ok("a non-https calendar link is refused", /calendar_url/.test((bad({ calendar_url: "javascript:alert(1)" }).errors || []).join()));
}

section("A drafted brief never carries internal sales notes to the prospect");
{
  // The research report is written for the seller. Pasting it into the page
  // put lines like "Treat as a nurture-tier account rather than a priority
  // send." in front of the prospect (AI audit AI-4).
  const research = { id: "rr_1", source: "deterministic", report: {
    whyNow: "No urgent trigger. Treat as a nurture-tier account rather than a priority send.",
    angles: ["reference an integration-friendly rollout", "lead with board-defensible outcomes"],
    productFit: "Strong fit for the training cohort offer." } };
  const d = assets.draftFromResearch({ name: "Northgate SC" }, { name: "Jane Coach" }, research, { name: "DRD Sports" });
  ok("no internal note reaches the brief",
    !/nurture-tier|priority send|integration-friendly|board-defensible|training cohort/i.test(d.brief), d.brief);
  ok("the notes are handed to the reviewer instead",
    d.reviewer_notes && /nurture-tier/.test(d.reviewer_notes.whyNow || "") && d.reviewer_notes.angles.length === 2);
  const ct = mkContact("draft@draftclub.example", "Jane Coach");
  const c = assets.create(db, ORG, { contact_id: ct, brand_id: BRAND, headline: d.headline, brief: d.brief, video_url: VIDEO });
  ok("the unwritten draft can be saved", c.ok === true, JSON.stringify(c));
  const ap = c.ok ? assets.approve(db, ORG, c.id || (c.asset && c.asset.id), "Andre") : {};
  ok("but cannot be approved until a person writes it", ap.ok === false && ap.error === "unfinished_brief", JSON.stringify(ap));
}

section("{{asset_link}} can only make a step send LESS");
{
  const ct = mkContact("jane@northgate.example", "Jane Coach");
  const cid = mkCampaign(SEQ);
  const r0 = seqs.enrol(db, ORG, cid, [ct]);
  ok("with no page at all, enrolment refuses the contact",
    r0.enrolled === 0 && !!r0.rejectedByReason.unresolved_template_variable, JSON.stringify(r0.rejectedByReason));

  const d = assets.create(db, ORG, Object.assign({ contact_id: ct }, GOOD));
  ok("a draft is created", d.ok, JSON.stringify(d));
  ok("a draft does not resolve", assets.linkFor(db, ORG, ct, BRAND) === undefined);
  const r1 = seqs.enrol(db, ORG, mkCampaign(SEQ), [ct]);
  ok("with only a draft, enrolment still refuses", r1.enrolled === 0, JSON.stringify(r1.rejectedByReason));

  ok("approval needs a named reviewer", assets.approve(db, ORG, d.id, "").error === "reviewer_required");
  const ap = assets.approve(db, ORG, d.id, "Andre");
  ok("a named reviewer can approve", ap.ok, JSON.stringify(ap));
  const link = assets.linkFor(db, ORG, ct, BRAND);
  ok("an approved page resolves to our own domain", /^https:\/\/leads\.example\.invalid\/p\//.test(link || ""), link);
  ok("it does not resolve for a different brand", assets.linkFor(db, ORG, ct, "crediversity") === undefined);

  const r2 = seqs.enrol(db, ORG, cid, [ct]);
  ok("once approved, the contact can be enrolled", r2.enrolled === 1, JSON.stringify(r2));

  // Edited after approval, before the step runs: back to draft, so it blocks.
  assets.update(db, ORG, d.id, { brief: "Changed after review." });
  await runner.drain(db, { batchSize: 10 });
  ok("an edit after approval blocks the send instead of sending unreviewed copy",
    !db.prepare("SELECT 1 FROM sends WHERE campaign_id=? AND state='SENT'").get(cid));
  const lead = db.prepare("SELECT status FROM campaign_leads WHERE campaign_id=?").get(cid);
  ok("the lead is Blocked with a reason, not silently stuck", lead.status === "Blocked", lead.status);
}

section("A full send carries exactly one link, through the normal gate");
{
  const ct = mkContact("sam@eastside.example", "Sam Director", { company: "Eastside FC" });
  const d = assets.create(db, ORG, Object.assign({ contact_id: ct }, GOOD));
  assets.approve(db, ORG, d.id, "Andre");
  const cid = mkCampaign(SEQ);
  seqs.enrol(db, ORG, cid, [ct]);
  await runner.drain(db, { batchSize: 10 });
  const s = db.prepare("SELECT * FROM sends WHERE campaign_id=?").get(cid);
  ok("it was sent", s && s.state === "SENT", s && (s.state + " " + (s.skip_reason || "")));
  ok("the body carries the page link", s && s.body.includes(assets.linkFor(db, ORG, ct, BRAND)));
  ok("the CASL footer is still appended by the gate", s && /Unsubscribe here: https:\/\//.test(s.body) && /T Inc\./.test(s.body));
  ok("no image or tracking pixel is in the message", s && !/<img|<html/i.test(s.body));

  // Re-approval supersedes, so the link is never ambiguous.
  const d2 = assets.create(db, ORG, Object.assign({ contact_id: ct }, GOOD, { headline: "Second version" }));
  assets.approve(db, ORG, d2.id, "Andre");
  const rows = db.prepare("SELECT status FROM personal_assets WHERE contact_id=? ORDER BY created_at").all(ct).map((r) => r.status);
  ok("approving a new version retires the old one", rows.join(",") === "revoked,approved", rows.join(","));
}

section("The public page, over real HTTP");
{
  const srv = require("../api/server.js").create({ dbFile: DBFILE, quiet: true });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const base = "http://127.0.0.1:" + srv.address().port;
  const get = async (p) => { const r = await fetch(base + p); return { status: r.status, text: await r.text(), h: r.headers }; };

  const ct = mkContact("pat@westend.example", "Pat Lead", { company: "West End <Club>" });
  const d = assets.create(db, ORG, Object.assign({ contact_id: ct }, GOOD,
    { brief: "Hi Pat,\n\n<script>alert(1)</script>", ai_assisted: true, calendar_url: "https://cal.example.invalid/drd" }));
  const token = db.prepare("SELECT token FROM personal_assets WHERE id=?").get(d.id).token;

  let r = await get("/p/" + token);
  ok("a draft page is not shown to anyone", r.status === 410, r.status);
  const loads0 = db.prepare("SELECT loads FROM personal_assets WHERE id=?").get(d.id).loads;
  ok("an unshown page is not counted as a load", loads0 === 0, loads0);

  assets.approve(db, ORG, d.id, "Andre");
  r = await get("/p/" + token);
  ok("an approved page is public, no session needed", r.status === 200, r.status);
  ok("brief HTML is escaped, never executed", r.text.includes("&lt;script&gt;") && !r.text.includes("<script>"));
  ok("the page identifies the sender", r.text.includes("T Inc.") && r.text.includes("1 St, Toronto ON"));
  ok("the page carries the same org-wide opt-out", /href="https:\/\/leads\.example\.invalid\/u\/[\w-]+"/.test(r.text));
  ok("AI assistance is disclosed when used", /Written with AI assistance/.test(r.text));
  ok("the video is a plain self-hosted <video>", r.text.includes('<video controls preload=none playsinline src="' + VIDEO + '"'));
  ok("no script is permitted by the page's CSP", /default-src 'none'/.test(r.h.get("content-security-policy") || ""));
  ok("search engines are told not to index it", /noindex/.test(r.h.get("x-robots-tag") || ""));
  ok("a load is counted", db.prepare("SELECT loads FROM personal_assets WHERE id=?").get(d.id).loads === 1);

  ok("an unknown token is a 404", (await get("/p/not_a_real_token")).status === 404);
  ok("the asset API is not public", (await get("/v1/assets")).status === 401);

  // They unsubscribe from the email: the page goes, and the link stops resolving.
  const unsub = sending.unsubToken(db, ORG, ct);
  sending.unsubscribe(db, ORG, unsub);
  r = await get("/p/" + token);
  ok("after an unsubscribe the page is gone", r.status === 410, r.status);
  ok("and the brief is no longer shown", !r.text.includes("Hi Pat"));
  ok("and {{asset_link}} no longer resolves", assets.linkFor(db, ORG, ct, BRAND) === undefined);

  // Revocation and expiry.
  const ct2 = mkContact("rev@revclub.example", "Rev Person");
  const d2 = assets.create(db, ORG, Object.assign({ contact_id: ct2 }, GOOD));
  assets.approve(db, ORG, d2.id, "Andre");
  const t2 = db.prepare("SELECT token FROM personal_assets WHERE id=?").get(d2.id).token;
  assets.revoke(db, ORG, d2.id, "prospect asked");
  ok("a revoked page is gone", (await get("/p/" + t2)).status === 410);
  const ct3 = mkContact("exp@expclub.example", "Exp Person");
  const d3 = assets.create(db, ORG, Object.assign({ contact_id: ct3 }, GOOD, { ttl_days: 1 }));
  assets.approve(db, ORG, d3.id, "Andre");
  ok("an expired page does not resolve",
    assets.linkFor(db, ORG, ct3, BRAND, Date.now() + 2 * 86400000) === undefined);

  srv.close();
}

section("The reviewer sees the research notes; the prospect never does (roadmap 12)");
{
  // reviewer_notes came back once from POST /v1/assets and were then lost:
  // the Personal pages screen reloads GET /v1/assets, which never had them.
  const NOTE = "Zebra-note: treat as a nurture-tier account";
  const ANGLE = "Quokka-angle: reference an integration-friendly rollout";
  const memory = require("../intel/research-memory.js");
  const ct = mkContact("notes@notesclub.example", "Nora Notes", { company: "Notes Club" });
  const coId = db.prepare("SELECT company_id FROM contacts WHERE id=?").get(ct).company_id;
  memory.remember(db, coId, ct, { whyNow: NOTE, angles: [ANGLE], productFit: "Fit-note", _provider: "deterministic" });
  const research = memory.latest(db, coId, { contactId: ct });
  const draft = assets.draftFromResearch({ name: "Notes Club" }, { name: "Nora Notes" }, research, { name: "DRD Sports" });
  const c = assets.create(db, ORG, { contact_id: ct, brand_id: BRAND, headline: draft.headline, brief: draft.brief,
    research_id: draft.research_id, generator: draft.generator });
  ok("a draft from research is created", c.ok === true, JSON.stringify(c));

  const listed = assets.list(db, ORG, { contactId: ct })[0] || {};
  ok("the listed draft carries reviewer_notes", !!listed.reviewer_notes, JSON.stringify(listed).slice(0, 200));
  ok("they are the same notes POST returned", JSON.stringify(listed.reviewer_notes) === JSON.stringify(draft.reviewer_notes),
    JSON.stringify(listed.reviewer_notes));

  const hand = assets.create(db, ORG, Object.assign({ contact_id: mkContact("hand@handclub.example", "Hal Hand") }, GOOD));
  const handRow = assets.list(db, ORG).find((a) => a.id === hand.id) || {};
  ok("a hand-written draft (no research) has no reviewer_notes", hand.ok && !("reviewer_notes" in handRow), JSON.stringify(handRow).slice(0, 120));

  const broken = assets.create(db, ORG, Object.assign({ contact_id: mkContact("gone@goneclub.example", "Gil Gone") }, GOOD,
    { research_id: "rr_missing" }));
  const brokenRow = assets.list(db, ORG).find((a) => a.id === broken.id) || {};
  ok("a draft whose research is gone lists without notes, not an error", broken.ok && !("reviewer_notes" in brokenRow));

  // Review of e49ef65: POST /v1/assets with a headline and brief passes the
  // client's research_id through unchecked. The list must not then show
  // another company's research on this contact's draft.
  const other = assets.create(db, ORG, Object.assign({ contact_id: mkContact("b@otherclub.example", "Bea Other", { company: "Other Club" }) }, GOOD,
    { research_id: draft.research_id }));
  const otherRow = assets.list(db, ORG).find((a) => a.id === other.id) || {};
  ok("a draft pointing at another company's research lists without those notes",
    other.ok && !("reviewer_notes" in otherRow), JSON.stringify(otherRow.reviewer_notes || null));

  // Write the brief, approve it: the review is over and the notes go.
  const aid = c.id || (c.asset && c.asset.id);
  const up = assets.update(db, ORG, aid, { brief: "Hi Nora,\n\nA short note written by a person." });
  ok("the brief is written by a person", up.ok === true, JSON.stringify(up));
  const ap = assets.approve(db, ORG, aid, "Andre");
  ok("and approved", ap.ok === true, JSON.stringify(ap));
  const approvedRow = assets.list(db, ORG, { contactId: ct })[0] || {};
  ok("an approved page lists without reviewer_notes", approvedRow.status === "approved" && !("reviewer_notes" in approvedRow),
    JSON.stringify(approvedRow).slice(0, 160));

  const srv = require("../api/server.js").create({ dbFile: DBFILE, quiet: true });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const token = db.prepare("SELECT token FROM personal_assets WHERE id=?").get(aid).token;
  const r = await fetch("http://127.0.0.1:" + srv.address().port + "/p/" + token);
  const html = await r.text();
  ok("the public page is shown", r.status === 200, r.status);
  ok("the public page holds none of the note text",
    !/Zebra-note|Quokka-angle|Fit-note|nurture-tier|integration-friendly|Verify every claim/.test(html));
  srv.close();
}

section("Public page edge cases over HTTP (QA-13)");
{
  const srv = require("../api/server.js").create({ dbFile: DBFILE, quiet: true });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const base = "http://127.0.0.1:" + srv.address().port;
  const req = async (p, method) => { const r = await fetch(base + p, { method: method || "GET" });
    return { status: r.status, text: await r.text(), h: r.headers }; };
  const BRIEF = "Hi Quinn,\n\nThe Walrus-brief only this page should show.";
  const mkLive = (email, name, over) => {
    const ct = mkContact(email, name, over);
    const d = assets.create(db, ORG, Object.assign({ contact_id: ct }, GOOD, { brief: BRIEF }));
    assets.approve(db, ORG, d.id, "Andre");
    return { ct, id: d.id, token: db.prepare("SELECT token FROM personal_assets WHERE id=?").get(d.id).token };
  };
  const loads = (aid) => db.prepare("SELECT loads FROM personal_assets WHERE id=?").get(aid).loads;

  // Expired: the TTL has passed (the clock moved on, simulated by moving expires_at back).
  const ex = mkLive("quinn@expiredclub.example", "Quinn Ex");
  ok("before expiry the page is shown", (await req("/p/" + ex.token)).status === 200);
  db.prepare("UPDATE personal_assets SET expires_at=? WHERE id=?").run(Date.now() - 1000, ex.id);
  let r = await req("/p/" + ex.token);
  ok("an expired page is 410", r.status === 410, r.status);
  ok("an expired page shows no brief", !/Walrus-brief/.test(r.text));
  ok("an expired page is not counted as a load", loads(ex.id) === 1, loads(ex.id));

  // Consent lapsed, with no unsubscribe and no suppression.
  const cl = mkLive("quinn@lapsedclub.example", "Quinn Lapsed");
  ok("with live consent the page is shown", (await req("/p/" + cl.token)).status === 200);
  db.prepare("UPDATE consents SET expires_at=? WHERE contact_id=?").run(Date.now() - 1000, cl.ct);
  r = await req("/p/" + cl.token);
  ok("once consent expires the page is 410, with no unsubscribe needed", r.status === 410, r.status);
  ok("and shows no brief", !/Walrus-brief/.test(r.text));
  ok("and {{asset_link}} stops resolving", assets.linkFor(db, ORG, cl.ct, BRAND) === undefined);

  // Malformed and overlong tokens: never a 500, never anyone's brief.
  const bad = ["/p/" + "a".repeat(5000), "/p/" + ex.token.slice(0, -1), "/p/%00", "/p/..%2F..%2Fetc%2Fpasswd",
    "/p/" + cl.token + "%20", "/p/" + encodeURIComponent("' OR 1=1 --"), "/p/"];
  for (const p of bad) {
    r = await req(p);
    ok("bad token " + JSON.stringify(p.slice(0, 40)) + " is 404 with no brief", r.status === 404 && !/Walrus-brief/.test(r.text),
      r.status + " " + r.text.slice(0, 80));
  }

  // HEAD: no route answers it, so it is a 404 with no body, and no load counted.
  const hd = mkLive("quinn@headclub.example", "Quinn Head");
  r = await req("/p/" + hd.token, "HEAD");
  ok("HEAD on a live page is not served (404), with no body", r.status === 404 && r.text === "", r.status + " " + r.text.slice(0, 60));
  ok("HEAD does not count a load", loads(hd.id) === 0, loads(hd.id));

  // A brand's own legal name overrides the org's in the page footer.
  const lg = mkLive("quinn@legalclub.example", "Quinn Legal");
  db.prepare("INSERT INTO brand_identities (org_id,brand_id,legal_name,updated_at) VALUES (?,?,?,?)")
    .run(ORG, BRAND, "DRD Sports Legal Ltd.", Date.now());
  r = await req("/p/" + lg.token);
  ok("with a brand legal name, the page is shown", r.status === 200, r.status);
  const foot = (r.text.split("<footer>")[1] || "");
  ok("the footer names the brand's legal entity", foot.includes("DRD Sports Legal Ltd."), foot.slice(0, 200));
  ok("the footer still gives the mailing address", foot.includes("1 St, Toronto ON"), foot.slice(0, 200));
  db.prepare("DELETE FROM brand_identities WHERE org_id=? AND brand_id=?").run(ORG, BRAND);
  srv.close();
}

  console.log("\n" + "=".repeat(62));
  if (fail === 0) {
    console.log("\x1b[1m\x1b[32m" + pass + " passed, 0 failed\x1b[0m");
    console.log("\nA page is shown only after a named person approves it, only");
    console.log("while the contact could still be emailed, and {{asset_link}}");
    console.log("can only stop a send, never cause one.");
  } else {
    console.log("\x1b[1m\x1b[31m" + pass + " passed, " + fail + " FAILED\x1b[0m");
    failures.forEach((f) => console.log("  - " + f));
  }
  console.log("=".repeat(62));
  db.close();
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
  finish(fail === 0 ? 0 : 1);
})().catch((e) => { console.error("asset tests crashed:", e); process.exit(1); });
