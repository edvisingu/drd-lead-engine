#!/usr/bin/env node
/* Async transports through the single gate.
 *
 *   node server/test/transport.test.js
 *
 * Every other suite drives sending.send() with the synchronous dryrun
 * transport. The Gmail transport is async. Before this suite existed,
 * sending.send() read .ok off the un-awaited Promise, so a Gmail draft that
 * really was created was recorded as FAILED with no thread id (replies could
 * never be matched to it), the lead advanced to its next step anyway, real
 * sends were invisible to the daily cap and minimum gap, and a network error
 * became an unhandled rejection that ends the Node process.
 *
 * The cases below use the real transports/gmail.js with node:https stubbed,
 * so nothing leaves this machine, plus small fakes for timing and failure.
 */
"use strict";
require("./support/clean-env.js"); // QA-17: no real credentials or auth settings from the shell
const { finish } = require("./support/exit.js");

const fs = require("fs");
const os = require("os");
const path = require("path");
const https = require("node:https");
const { EventEmitter } = require("events");
const { open, id } = require("../data/db.js");
const seqs = require("../sending/sequences.js");
const runner = require("../sending/runner.js");
const sending = require("../sending/sending.js");
const gmail = require("../sending/transports/gmail.js");
const readiness = require("../compliance/readiness.js");

let pass = 0, fail = 0;
const failures = [];
function ok(name, cond, detail) {
  if (cond) { pass++; console.log("  \x1b[32mPASS\x1b[0m " + name); }
  else { fail++; failures.push(name); console.log("  \x1b[31mFAIL\x1b[0m " + name + (detail ? " — " + detail : "")); }
}
const section = (t) => console.log("\n\x1b[1m" + t + "\x1b[0m");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A rejection that escapes would end the process on Node 22. Record it
// instead, so the suite can say so rather than just dying.
const unhandled = [];
process.on("unhandledRejection", (e) => unhandled.push(String((e && e.message) || e)));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "drd-transport-"));
const db = open(path.join(tmp, "t.db"));
process.env.DRD_PUBLIC_URL = "https://leads.example.invalid";
const ALWAYS = JSON.stringify({ days: [0, 1, 2, 3, 4, 5, 6], startHour: 0, endHour: 24 });
const SEQ2 = [
  { step: 1, subject: "{{company}} player records", body: "Hi {{first_name}},\n\nDr. D" },
  { step: 2, delayHours: 72, subject: "Re: {{company}} player records", body: "Hi {{first_name}}, following up.\n\nDr. D" },
];

/* ------------------------------------------------------------ fixtures */
function mkOrg() {
  const org = id("org");
  db.prepare("INSERT INTO organizations (id,name,plan,credits_included,credits_used,autopilot,created_at,send_armed,legal_name,mailing_address,contact_email) VALUES (?,?,'Growth',5000,0,1,?,1,?,?,?)")
    .run(org, "T", Date.now(), "T Inc.", "1 St, Toronto ON", "c@example.invalid");
  db.prepare("INSERT INTO projects (id,org_id,name,autopilot,created_at) VALUES (?,?,'P',1,?)")
    .run("prj_" + org, org, Date.now());
  return org;
}
function mkMailbox(org, provider, over) {
  const o = over || {};
  const mid = id("mb");
  db.prepare("INSERT INTO mailboxes (id,org_id,address,display_name,provider,credential_env,daily_cap,min_gap_seconds,timezone,status,created_at) VALUES (?,?,?,?,?,?,?,?,'UTC','Active',?)")
    .run(mid, org, mid + "@drdsports.com", "Dr. D", provider, o.credential_env || null,
      o.daily_cap === undefined ? 500 : o.daily_cap, o.min_gap_seconds || 0, Date.now());
  return mid;
}
function mkContact(org, email) {
  const co = id("co");
  db.prepare("INSERT INTO companies (id,name,domain,industry,sub,city,region,country,size,origin) VALUES (?,?,?,?,?,?,?,?,?,'import')")
    .run(co, "Northgate SC", email.split("@")[1], "Sports Club", "Soccer Club", "Oshawa", "Ontario", "Canada", 64);
  const ct = id("ct");
  db.prepare("INSERT INTO contacts (id,company_id,name,title,email,origin) VALUES (?,?,?,?,?,'import')")
    .run(ct, co, "Jane Coach", "Club Director", email);
  db.prepare("INSERT INTO consents (id,contact_id,org_id,brand_id,basis,source_url,evidence_ref,role_relevance,anti_solicitation_checked,captured_at,captured_by,expires_at,created_at) VALUES (?,?,?,'drdsports','implied_publication',?,?,?,1,?,?,NULL,?)")
    .run(id("cs"), ct, org, "https://club.example/staff", "evidence/s.png", "Website pitch", Date.now(), "test", Date.now());
  return ct;
}
function mkCampaign(org) {
  const cid = id("cmp");
  db.prepare("INSERT INTO campaigns (id,project_id,name,goal,tone,status,autopilot,budget,sequence_json,created_at,brand_id,send_window_json) VALUES (?,?,?,?,?,'Active',0,0,?,?,'drdsports',?)")
    .run(cid, "prj_" + org, "C " + cid, "Book a call", "direct", JSON.stringify(SEQ2), Date.now(), ALWAYS);
  return cid;
}
const sendRow = (sid) => db.prepare("SELECT * FROM sends WHERE id=?").get(sid);
const leadOf = (cid, ct) => db.prepare("SELECT * FROM campaign_leads WHERE campaign_id=? AND contact_id=?").get(cid, ct);
const step2Jobs = (cid, ct) => db.prepare("SELECT COUNT(*) n FROM jobs WHERE kind='sequence.step' AND payload_json LIKE ? AND payload_json LIKE ? AND payload_json LIKE '%\"step\":2%'")
  .get("%" + cid + "%", "%" + ct + "%").n;
const alertsOf = (org, kind) => db.prepare("SELECT COUNT(*) n FROM alerts WHERE org_id=? AND kind=?").get(org, kind).n;

/* A stand-in for Google's two endpoints, installed on node:https so the real
 * transports/gmail.js runs end to end with nothing leaving the machine. */
const google = { calls: [], draftStatus: 200, failNetwork: false };
const realRequest = https.request;
function fakeRequest(opts, onResponse) {
  const req = new EventEmitter();
  let body = "";
  req.write = (c) => { body += c; };
  req.destroy = (e) => req.emit("error", e);
  req.end = () => {
    setTimeout(() => {   // a real round trip yields to the event loop
      google.calls.push({ host: opts.host, path: opts.path, body });
      if (google.failNetwork && opts.host === "gmail.googleapis.com") {
        req.emit("error", new Error("socket hang up")); return;
      }
      let status = 200, json;
      if (opts.host === "oauth2.googleapis.com") json = { access_token: "at-test", expires_in: 3600 };
      else if (/\/drafts$/.test(opts.path)) {
        status = google.draftStatus;
        json = status === 200 ? { id: "r-draft-1", message: { id: "m-1", threadId: "t-thread-1" } }
          : { error: { message: "Insufficient Permission: scope" } };
      } else json = { id: "m-sent-1", threadId: "t-thread-2" };
      const res = new EventEmitter();
      res.statusCode = status;
      onResponse(res);
      res.emit("data", Buffer.from(JSON.stringify(json)));
      res.emit("end");
    }, 5);
  };
  return req;
}

seqs.registerJobs(runner);

(async () => {
https.request = fakeRequest;
try {

section("The real Gmail draft transport, through a sequence step");
{
  const org = mkOrg();
  sending.registerTransport("gmail-draft", gmail.createTransport({
    mode: "draft", clientId: "cid", clientSecret: "csec", refreshToken: "rt-draft" }));
  mkMailbox(org, "gmail-draft");
  const cid = mkCampaign(org);
  const ct = mkContact(org, "director@northgate.example");
  ok("contact enrolled", seqs.enrol(db, org, cid, [ct]).enrolled === 1);

  const res = await seqs.runStep(db, org, { campaignId: cid, contactId: ct, step: 1 });
  ok("the step reports a draft", res.decision === "drafted", JSON.stringify(res));
  ok("Google was asked to create a draft",
    google.calls.some((c) => c.host === "gmail.googleapis.com" && /\/drafts$/.test(c.path)));
  const row = sendRow(res.sendId);
  ok("the row is DRAFTED, not FAILED", row && row.state === "DRAFTED", row && row.state + " " + row.error);
  ok("the Gmail thread id is stored, so a reply can be matched",
    row && row.provider_thread_id === "t-thread-1", row && row.provider_thread_id);
  ok("the RFC Message-ID is stored", row && /^<.+@.+>$/.test(row.rfc_message_id || ""), row && row.rfc_message_id);
  ok("no send_failed alert was raised", alertsOf(org, "send_failed") === 0);
  ok("the lead advanced to step 1", leadOf(cid, ct).step === 1);
  ok("step 2 was queued", step2Jobs(cid, ct) === 1);
}

section("The real Gmail send transport: sent mail counts against the cap");
{
  const org = mkOrg();
  sending.registerTransport("gmail-send", gmail.createTransport({
    mode: "send", clientId: "cid", clientSecret: "csec", refreshToken: "rt-send" }));
  const mb = mkMailbox(org, "gmail-send", { daily_cap: 1 });
  const a = mkContact(org, "a@sendco.example");
  const b = mkContact(org, "b@sendco.example");

  const r1 = await sending.send(db, org, { contactId: a, subject: "s", body: "b", brandId: "drdsports" });
  ok("the message is recorded SENT", r1.state === "SENT", JSON.stringify(r1));
  ok("the provider's ids are returned", r1.messageId === "m-sent-1" && r1.threadId === "t-thread-2");
  ok("the daily cap sees it", sending.countSentToday(db, mb) === 1, "used=" + sending.countSentToday(db, mb));
  const r2 = await sending.send(db, org, { contactId: b, subject: "s", body: "b", brandId: "drdsports" });
  ok("the next message is refused at the cap", r2.state === "SKIPPED" && r2.skip_reason === "all_mailboxes_at_cap",
    JSON.stringify(r2));
}

section("A Gmail refusal is FAILED, keeps its reason, and stops the lead");
{
  const org = mkOrg();
  google.draftStatus = 403;
  sending.registerTransport("gmail-draft", gmail.createTransport({
    mode: "draft", clientId: "cid", clientSecret: "csec", refreshToken: "rt-403" }));
  mkMailbox(org, "gmail-draft");
  const cid = mkCampaign(org);
  const ct = mkContact(org, "scope@noscope.example");
  seqs.enrol(db, org, cid, [ct]);
  const before = db.prepare("SELECT sent FROM campaigns WHERE id=?").get(cid).sent;

  const res = await seqs.runStep(db, org, { campaignId: cid, contactId: ct, step: 1 });
  google.draftStatus = 200;
  ok("the step reports a failure", res.decision === "failed", JSON.stringify(res));
  const row = sendRow(res.sendId);
  ok("the row is FAILED", row && row.state === "FAILED");
  ok("Google's reason is kept, not 'unknown'", row && /gmail_403/.test(row.error || "") && /scope/.test(row.error),
    row && row.error);
  ok("a send_failed alert was raised", alertsOf(org, "send_failed") === 1);
  const lead = leadOf(cid, ct);
  ok("the lead is Blocked with reason send_failed", lead.status === "Blocked" && lead.exit_reason === "send_failed",
    lead.status + "/" + lead.exit_reason);
  ok("the lead did not advance", !lead.step);
  ok("no step 2 was queued", step2Jobs(cid, ct) === 0);
  ok("campaigns.sent did not move",
    db.prepare("SELECT sent FROM campaigns WHERE id=?").get(cid).sent === before);
}

section("Missing credentials: the real transport's own error is recorded");
{
  const org = mkOrg();
  sending.registerTransport("gmail-draft", gmail.createTransport({
    mode: "draft", credentialEnv: "GMAIL_REFRESH_TEST_UNSET", clientId: "cid", clientSecret: "csec" }));
  mkMailbox(org, "gmail-draft");
  const ct = mkContact(org, "nocreds@club.example");
  const r = await sending.send(db, org, { contactId: ct, subject: "s", body: "b", brandId: "drdsports" });
  ok("FAILED", r.state === "FAILED");
  ok("the error names the missing variable", /GMAIL_REFRESH_TEST_UNSET/.test(r.error || ""), r.error);
}

section("A network error is caught, not a process crash");
{
  const org = mkOrg();
  google.failNetwork = true;
  sending.registerTransport("gmail-draft", gmail.createTransport({
    mode: "draft", clientId: "cid", clientSecret: "csec", refreshToken: "rt-net" }));
  mkMailbox(org, "gmail-draft");
  const cid = mkCampaign(org);
  const ct = mkContact(org, "net@club.example");
  seqs.enrol(db, org, cid, [ct]);
  let threw = null, res = null;
  try { res = await seqs.runStep(db, org, { campaignId: cid, contactId: ct, step: 1 }); } catch (e) { threw = e; }
  await sleep(20);
  google.failNetwork = false;
  ok("runStep did not throw", !threw, threw && threw.message);
  ok("no unhandled rejection escaped", unhandled.length === 0, JSON.stringify(unhandled));
  ok("the row is FAILED with the network error",
    res && sendRow(res.sendId).state === "FAILED" && /socket hang up/.test(sendRow(res.sendId).error || ""),
    res && JSON.stringify(sendRow(res.sendId)));
  ok("the lead is Blocked, not advanced", leadOf(cid, ct).status === "Blocked" && step2Jobs(cid, ct) === 0);
}

section("Through the job runner: the handler's result is awaited");
{
  const org = mkOrg();
  sending.registerTransport("gmail-draft", gmail.createTransport({
    mode: "draft", clientId: "cid", clientSecret: "csec", refreshToken: "rt-runner" }));
  mkMailbox(org, "gmail-draft");
  const cid = mkCampaign(org);
  const ct = mkContact(org, "runner@club.example");
  seqs.enrol(db, org, cid, [ct]);
  const out = await runner.drain(db, { batchSize: 50 });
  const mine = out.results.find((j) => j.result && j.result.sendId &&
    db.prepare("SELECT contact_id FROM sends WHERE id=?").get(j.result.sendId).contact_id === ct);
  ok("the step job finished DONE", mine && mine.state === "DONE", JSON.stringify(out).slice(0, 200));
  ok("the job's stored result is the decision, not an empty Promise",
    mine && mine.result.decision === "drafted", mine && JSON.stringify(mine.result));
  ok("the sends row is DRAFTED", mine && sendRow(mine.result.sendId).state === "DRAFTED");
}

section("In-flight sends count against the cap and the minimum gap");
{
  // A slow async transport: both sends are checked before either settles.
  let inFlight = 0, peak = 0;
  sending.registerTransport("slow-async", {
    async send() {
      inFlight++; peak = Math.max(peak, inFlight);
      await sleep(30);
      inFlight--;
      return { ok: true, id: "slow-" + Math.random() };
    },
  });

  const org = mkOrg();
  mkMailbox(org, "slow-async", { daily_cap: 1 });
  const a = mkContact(org, "c1@capco.example"), b = mkContact(org, "c2@capco.example");
  const [r1, r2] = await Promise.all([
    sending.send(db, org, { contactId: a, subject: "s", body: "b", brandId: "drdsports" }),
    sending.send(db, org, { contactId: b, subject: "s", body: "b", brandId: "drdsports" }),
  ]);
  const states = [r1.state, r2.state].sort().join(",");
  ok("cap of 1 holds with two overlapping sends", states === "SENT,SKIPPED", states);
  ok("the refused one says why", [r1, r2].some((r) => r.skip_reason === "all_mailboxes_at_cap"),
    JSON.stringify([r1.skip_reason, r2.skip_reason]));

  const org2 = mkOrg();
  mkMailbox(org2, "slow-async", { daily_cap: 500, min_gap_seconds: 60 });
  const c = mkContact(org2, "g1@gapco.example"), d = mkContact(org2, "g2@gapco.example");
  const [g1, g2] = await Promise.all([
    sending.send(db, org2, { contactId: c, subject: "s", body: "b", brandId: "drdsports" }),
    sending.send(db, org2, { contactId: d, subject: "s", body: "b", brandId: "drdsports" }),
  ]);
  ok("a 60-second minimum gap holds with two overlapping sends",
    [g1.state, g2.state].sort().join(",") === "SENT,SKIPPED" &&
    [g1, g2].some((r) => r.skip_reason === "mailbox_throttled"),
    JSON.stringify([g1.state, g1.skip_reason, g2.state, g2.skip_reason]));
  ok("only one message was ever on the wire at a time", peak === 1, "peak=" + peak);
}

section("A step is never sent twice, whatever re-runs it");
{
  // Duplicate sends reproduced by the backend audit (BE-1..BE-6): a revived
  // job, a hand-made sequence.step job, a manual drain beside the runner, a
  // crash between the send and the lead update, and a Blocked lead whose
  // job runs again. runStep now checks the sends table for this step first.
  let wire = 0;
  sending.registerTransport("count-async", { async send() { wire++; await sleep(15); return { ok: true, id: "c-" + wire }; } });
  const org = mkOrg();
  mkMailbox(org, "count-async");
  const cid = mkCampaign(org);
  const stepSends = (ct) => db.prepare("SELECT state FROM sends WHERE campaign_id=? AND contact_id=? AND step=1 AND state!='SKIPPED'").all(cid, ct);

  // 1. Re-running a step that already went out (revive, POST /v1/jobs, drain).
  const a = mkContact(org, "rerun@club.example");
  seqs.enrol(db, org, cid, [a]);
  const first = await seqs.runStep(db, org, { campaignId: cid, contactId: a, step: 1 });
  const again = await seqs.runStep(db, org, { campaignId: cid, contactId: a, step: 1 });
  ok("the first run sends", first.decision === "sent", JSON.stringify(first));
  ok("a second run of the same step does not send", again.decision === "already_sent", JSON.stringify(again));
  ok("exactly one message went out", stepSends(a).length === 1 && wire === 1, "wire=" + wire);

  // 2. Two runs at once (manual drain beside the runner loop).
  const b = mkContact(org, "race@club.example");
  seqs.enrol(db, org, cid, [b]);
  const w0 = wire;
  const [r1, r2] = await Promise.all([
    seqs.runStep(db, org, { campaignId: cid, contactId: b, step: 1 }),
    seqs.runStep(db, org, { campaignId: cid, contactId: b, step: 1 }),
  ]);
  ok("two overlapping runs send once", wire - w0 === 1 && stepSends(b).length === 1,
    "wire=" + (wire - w0) + " " + JSON.stringify([r1.decision, r2.decision]));
  // Roadmap item 18 (FIX-2): the loser used to raise a critical
  // send_needs_review and leave exit_reason='prior_attempt_queued' on a lead
  // the winner had moved on, although the mail went out exactly once.
  ok("the loser sees the send in flight in this process", [r1.decision, r2.decision].sort().join() === "in_flight,sent",
    JSON.stringify([r1, r2]));
  ok("no critical send_needs_review is raised for it",
    !sending.openAlerts(db, org).some((a) => a.kind === "send_needs_review" && a.subject === cid + ":" + b + ":1"),
    JSON.stringify(sending.openAlerts(db, org)));
  ok("the lead is Active with no stale exit_reason", leadOf(cid, b).status === "Active" && leadOf(cid, b).exit_reason == null,
    JSON.stringify(leadOf(cid, b)));

  // 3. A crash after the send committed but before the lead was advanced.
  const c = mkContact(org, "crash@club.example");
  seqs.enrol(db, org, cid, [c]);
  await seqs.runStep(db, org, { campaignId: cid, contactId: c, step: 1 });
  db.prepare("UPDATE campaign_leads SET step=0, status='Queued' WHERE campaign_id=? AND contact_id=?").run(cid, c);
  db.prepare("DELETE FROM jobs WHERE payload_json LIKE ? AND payload_json LIKE '%\"step\":2%'").run("%" + c + "%");
  const w1 = wire;
  const retry = await seqs.runStep(db, org, { campaignId: cid, contactId: c, step: 1 });
  ok("the retry after a crash does not resend", retry.decision === "already_sent" && wire === w1, JSON.stringify(retry));
  ok("it repairs the lead's progress", leadOf(cid, c).step === 1 && leadOf(cid, c).status === "Active",
    JSON.stringify(leadOf(cid, c)));
  ok("and schedules the next step", step2Jobs(cid, c) === 1);

  // 4. An ambiguous earlier attempt: QUEUED (crashed mid-send) or FAILED
  //    (an error the provider may have accepted). A person decides.
  for (const [label, state] of [["left in flight by a crash", "QUEUED"], ["recorded as failed", "FAILED"]]) {
    const d = mkContact(org, state.toLowerCase() + "@club.example");
    seqs.enrol(db, org, cid, [d]);
    db.prepare("INSERT INTO sends (id,org_id,campaign_id,contact_id,step,state,dry_run,queued_at,attempted_at) VALUES (?,?,?,?,1,?,0,?,?)")
      .run(id("sn"), org, cid, d, state, Date.now(), Date.now());
    const w2 = wire;
    const res = await seqs.runStep(db, org, { campaignId: cid, contactId: d, step: 1 });
    ok("an attempt " + label + " is not retried blindly", res.decision === "needs_review" && wire === w2, JSON.stringify(res));
    ok("the lead waits for a person (" + state + ")", leadOf(cid, d).status === "NeedsReview", JSON.stringify(leadOf(cid, d)));
  }
  ok("a critical alert asks for review", db.prepare("SELECT COUNT(*) n FROM alerts WHERE org_id=? AND kind='send_needs_review' AND severity='critical'").get(org).n >= 1);

  // 5. A Blocked lead (for example after a FAILED send) stays stopped.
  const e = mkContact(org, "blocked@club.example");
  seqs.enrol(db, org, cid, [e]);
  db.prepare("UPDATE campaign_leads SET status='Blocked', exit_reason='send_failed' WHERE campaign_id=? AND contact_id=?").run(cid, e);
  const w3 = wire;
  const blocked = await seqs.runStep(db, org, { campaignId: cid, contactId: e, step: 1 });
  ok("a Blocked lead is not sent to by a later job", blocked.decision === "lead_stopped" && wire === w3, JSON.stringify(blocked));
  ok("and stays Blocked", leadOf(cid, e).status === "Blocked");
}

section("A response that stalls mid-body cannot hang the sender (IND-3)");
{
  // Headers and one chunk, then nothing, ever. Before the fix the Promise
  // never settled; the runner's single-flight flag then blocked every later
  // tick, stopping sends and reply polling (opt-outs) with no alert.
  const savedDeadline = process.env.DRD_HTTP_DEADLINE_MS;
  process.env.DRD_HTTP_DEADLINE_MS = "300";
  const stalled = https.request;
  https.request = (opts, onRes) => {
    const req = new EventEmitter();
    req.write = () => {}; req.destroy = () => {};
    req.end = () => setTimeout(() => {
      const res = new EventEmitter(); res.statusCode = 200; onRes(res);
      res.emit("data", Buffer.from('{"access_tok'));   // and then silence
    }, 5);
    return req;
  };
  const org = mkOrg();
  sending.registerTransport("gmail-draft", gmail.createTransport({ mode: "draft", clientId: "cid", clientSecret: "csec", refreshToken: "rt-stall" }));
  mkMailbox(org, "gmail-draft");
  const ct = mkContact(org, "stall@club.example");
  const t0 = Date.now();
  const outcome = await Promise.race([
    sending.send(db, org, { contactId: ct, subject: "s", body: "b", brandId: "drdsports" }),
    sleep(3000).then(() => ({ hung: true })),
  ]);
  https.request = stalled;
  if (savedDeadline === undefined) delete process.env.DRD_HTTP_DEADLINE_MS; else process.env.DRD_HTTP_DEADLINE_MS = savedDeadline;
  ok("the send settles instead of hanging", !outcome.hung, "hung after " + (Date.now() - t0) + "ms");
  ok("it is recorded FAILED with a deadline error", outcome.state === "FAILED" && /did not complete within/.test(outcome.error || ""),
    JSON.stringify(outcome));
}

section("The database itself allows one send per step (A1) and waits on locks (A2)");
{
  // runStep's check is atomic within one process only. A second process (a
  // second machine, a CLI script) could pass it at the same moment. The unique
  // index makes the second QUEUED insert fail, and the gate turns that into a
  // recorded skip without calling the transport.
  let wire = 0;
  sending.registerTransport("uniq-async", { async send() { wire++; await sleep(5); return { ok: true, id: "u-" + wire }; } });
  const org = mkOrg();
  mkMailbox(org, "uniq-async");
  const cid = mkCampaign(org);
  const ct = mkContact(org, "uniq@club.example");
  const msg = { contactId: ct, campaignId: cid, step: 1, subject: "s", body: "b", brandId: "drdsports" };
  const r1 = await sending.send(db, org, msg);
  const r2 = await sending.send(db, org, msg);   // as if another process raced runStep's check
  ok("the first send goes out", r1.state === "SENT", JSON.stringify(r1));
  ok("a second send of the same step is refused by the database", r2.state === "SKIPPED" && r2.skip_reason === "duplicate_step",
    JSON.stringify(r2));
  ok("and the transport was called once", wire === 1, "wire=" + wire);
  ok("a send with no campaign is unaffected", (await sending.send(db, org, { contactId: ct, subject: "s", body: "b", brandId: "drdsports" })).state === "SENT");

  // runStep must read duplicate_step as "the other run delivered", not as a
  // terminal refusal that blocks the lead.
  const ct2 = mkContact(org, "uniq2@club.example");
  seqs.enrol(db, org, cid, [ct2]);
  const realSend = sending.send;
  sending.send = async () => ({ id: "x", state: "SKIPPED", skip_reason: "duplicate_step" });
  let res;
  try { res = await seqs.runStep(db, org, { campaignId: cid, contactId: ct2, step: 1 }); } finally { sending.send = realSend; }
  ok("runStep treats duplicate_step as already sent", res.decision === "already_sent", JSON.stringify(res));
  ok("and does not block the lead", leadOf(cid, ct2).status !== "Blocked", JSON.stringify(leadOf(cid, ct2)));

  // An existing database that already holds duplicates must still start.
  const legacyFile = path.join(tmp, "legacy-dupes.db");
  const l1 = open(legacyFile);
  l1.exec("DROP INDEX IF EXISTS ux_sends_one_per_step");
  l1.prepare("INSERT INTO organizations (id,name,plan,credits_included,credits_used,autopilot,created_at) VALUES ('o','O','Growth',0,0,0,0)").run();
  l1.prepare("INSERT INTO companies (id,name,domain,origin) VALUES ('co','C','x.example','import')").run();
  l1.prepare("INSERT INTO contacts (id,company_id,name,email,origin) VALUES ('c','co','N','n@x.example','import')").run();
  l1.prepare("INSERT INTO projects (id,org_id,name,autopilot,created_at) VALUES ('p','o','P',0,0)").run();
  l1.prepare("INSERT INTO campaigns (id,project_id,name,status,autopilot,budget,created_at) VALUES ('cm','p','C','Active',0,0,0)").run();
  for (let i = 0; i < 2; i++) l1.prepare("INSERT INTO sends (id,org_id,campaign_id,contact_id,step,state,dry_run,queued_at) VALUES (?,?,?,?,1,'SENT',0,0)").run("d" + i, "o", "cm", "c");
  l1.close();
  const savedErr = console.error; const errs = []; console.error = (...a) => errs.push(a.join(" "));
  let l2 = null, threw = null;
  try { l2 = open(legacyFile); } catch (e) { threw = e; } finally { console.error = savedErr; }
  ok("a database with old duplicates still opens", !threw && !!l2, threw && threw.message);
  ok("and says loudly why the index is missing", errs.some((e) => /ux_sends_one_per_step/.test(e)), errs.join(" | "));
  if (l2) l2.close();

  const bt = db.prepare("PRAGMA busy_timeout").get();
  ok("every connection waits up to 5 s on a lock (A2)", Object.values(bt)[0] === 5000, JSON.stringify(bt));
}

section("Campaign numbers come from what was actually sent (ARCH-2)");
{
  // campaigns.sent was bumped for drafts too, so tiles and reply rates
  // counted drafts nobody received as sent mail.
  const org = mkOrg();
  sending.registerTransport("gmail-draft", gmail.createTransport({ mode: "draft", clientId: "cid", clientSecret: "csec", refreshToken: "rt-counts" }));
  mkMailbox(org, "gmail-draft");
  const cid = mkCampaign(org);
  const ct = mkContact(org, "counts@club.example");
  seqs.enrol(db, org, cid, [ct]);
  const res = await seqs.runStep(db, org, { campaignId: cid, contactId: ct, step: 1 });
  ok("the step was drafted", res.decision === "drafted", JSON.stringify(res));
  ok("a draft does not bump campaigns.sent", db.prepare("SELECT sent FROM campaigns WHERE id=?").get(cid).sent === 0);
  const counts = seqs.sendCounts(db, cid);
  ok("sendCounts separates drafted from sent", counts.drafted === 1 && counts.sent === 0, JSON.stringify(counts));
}

section("A synchronous transport still works (dryrun and older fakes)");
{
  const org = mkOrg();
  mkMailbox(org, "dryrun");
  const ct = mkContact(org, "sync@club.example");
  const r = await sending.send(db, org, { contactId: ct, subject: "s", body: "b", brandId: "drdsports" });
  ok("dryrun still records SENT", r.state === "SENT" && r.dryRun === true, JSON.stringify(r));
}

section("Each mailbox sends from the Google account named by its credential_env");
{
  const org = mkOrg();
  process.env.GMAIL_REFRESH_TOKEN_SAVED = process.env.GMAIL_REFRESH_TOKEN || "";
  process.env.GMAIL_REFRESH_TOKEN = "rt-default-account";
  process.env.GMAIL_REFRESH_TEST_OUTREACH = "rt-outreach-account";
  // Registered the way registerGmail() does it: no per-transport token.
  sending.registerTransport("gmail-draft", gmail.createTransport({ mode: "draft", clientId: "cid", clientSecret: "csec" }));
  mkMailbox(org, "gmail-draft", { credential_env: "GMAIL_REFRESH_TEST_OUTREACH" });
  const ct = mkContact(org, "acct@club.example");
  const mark = google.calls.length;
  const r = await sending.send(db, org, { contactId: ct, subject: "s", body: "b", brandId: "drdsports" });
  const tokenCalls = google.calls.slice(mark).filter((c) => c.host === "oauth2.googleapis.com");
  ok("the draft was created", r.state === "DRAFTED", JSON.stringify(r));
  ok("the mailbox's own refresh token was used",
    tokenCalls.length === 1 && /refresh_token=rt-outreach-account/.test(tokenCalls[0].body),
    tokenCalls.map((c) => c.body).join(" | "));
  ok("the default account's token was not used",
    !google.calls.slice(mark).some((c) => /rt-default-account/.test(c.body)));
  if (process.env.GMAIL_REFRESH_TOKEN_SAVED) process.env.GMAIL_REFRESH_TOKEN = process.env.GMAIL_REFRESH_TOKEN_SAVED;
  else delete process.env.GMAIL_REFRESH_TOKEN;
  delete process.env.GMAIL_REFRESH_TOKEN_SAVED;
  delete process.env.GMAIL_REFRESH_TEST_OUTREACH;
}

section("A stored credential_env outside the allowlist is never read");
{
  const org = mkOrg();
  process.env.DRD_FAKE_SECRET_FOR_TEST = "must-never-reach-google";
  sending.registerTransport("gmail-draft", gmail.createTransport({ mode: "draft", clientId: "cid", clientSecret: "csec" }));
  mkMailbox(org, "gmail-draft", { credential_env: "DRD_FAKE_SECRET_FOR_TEST" });
  const ct = mkContact(org, "allow@club.example");
  const mark = google.calls.length;
  const r = await sending.send(db, org, { contactId: ct, subject: "s", body: "b", brandId: "drdsports" });
  delete process.env.DRD_FAKE_SECRET_FOR_TEST;
  ok("the send is refused as invalid_credential_env", r.state === "FAILED" && /invalid_credential_env/.test(r.error || ""), JSON.stringify(r));
  ok("Google was never contacted, so the value went nowhere", google.calls.length === mark);
}

section("A provider with no registered transport delivers nothing and says so");
{
  const org = mkOrg();
  mkMailbox(org, "google");   // the old name readiness looked for; no transport has it
  const ct = mkContact(org, "noprov@club.example");
  const r = await sending.send(db, org, { contactId: ct, subject: "s", body: "b", brandId: "drdsports" });
  ok("the send is skipped as transport_unavailable", r.state === "SKIPPED" && r.skip_reason === "transport_unavailable",
    JSON.stringify(r));
  ok("the reason names the provider", /'google'/.test(r.detail || ""), r.detail);
  ok("nothing was recorded as sent (it used to be a silent dryrun SENT)",
    db.prepare("SELECT COUNT(*) n FROM sends WHERE org_id=? AND state IN ('SENT','QUEUED','DRAFTED')").get(org).n === 0);
  ok("a critical alert names the mailbox",
    db.prepare("SELECT COUNT(*) n FROM alerts WHERE org_id=? AND kind='transport_unavailable' AND severity='critical'").get(org).n === 1);

  const cid = mkCampaign(org);
  const ct2 = mkContact(org, "noprov2@club.example");
  seqs.enrol(db, org, cid, [ct2]);
  const step = await seqs.runStep(db, org, { campaignId: cid, contactId: ct2, step: 1 });
  ok("a sequence step waits for the setup to be fixed instead of giving up",
    step.decision === "retry_later" && step.reason === "transport_unavailable", JSON.stringify(step));
  ok("the lead did not advance or get blocked", leadOf(cid, ct2).status !== "Blocked" && !leadOf(cid, ct2).step,
    JSON.stringify(leadOf(cid, ct2)));

  const org2 = mkOrg();
  mkMailbox(org2, "google");
  mkMailbox(org2, "dryrun");
  const ct3 = mkContact(org2, "mixed@club.example");
  const r3 = await sending.send(db, org2, { contactId: ct3, subject: "s", body: "b", brandId: "drdsports" });
  ok("a working mailbox is still used when another is misconfigured", r3.state === "SENT" && r3.dryRun === true,
    JSON.stringify(r3));
}

section("Readiness checks the setup that actually sends");
{
  const org = mkOrg();
  mkMailbox(org, "google");
  const r = await readiness.evaluate(db, org, { skipDns: true });
  const tc = r.checks.find((c) => c.key === "transport_available");
  ok("an unregistered provider fails a blocking check", tc && tc.blocking && tc.status === "fail", JSON.stringify(tc));
  ok("it is not counted as a real transport",
    (r.checks.find((c) => c.key === "transport_configured") || {}).status !== "pass");
  ok("arming is refused", r.canArm === false);

  const org2 = mkOrg();
  sending.registerTransport("gmail-draft", gmail.createTransport({ mode: "draft", clientId: "cid", clientSecret: "csec" }));
  mkMailbox(org2, "gmail-draft", { credential_env: "GMAIL_REFRESH_TEST_NOT_SET" });
  const savedId = process.env.GOOGLE_CLIENT_ID;
  delete process.env.GOOGLE_CLIENT_ID;   // verifiedSendAs then stops before any request
  const r2 = await readiness.evaluate(db, org2, { skipDns: true });
  if (savedId) process.env.GOOGLE_CLIENT_ID = savedId;
  const sa = r2.checks.find((c) => c.key === "sender_send_as");
  ok("the send-as check now runs for a gmail-draft mailbox", !!sa, r2.checks.map((c) => c.key).join(","));
  ok("and blocks when that mailbox's credentials are missing, naming them",
    sa && sa.blocking && sa.status === "fail" && /GMAIL_REFRESH_TEST_NOT_SET/.test(sa.summary || ""), sa && sa.summary);
  ok("a registered gmail-draft mailbox passes transport_available",
    (r2.checks.find((c) => c.key === "transport_available") || {}).status === "pass");
}

section("Gmail failure matrix: every failure is FAILED, the lead waits for a person (QA-6)");
{
  // QA-6 asks for 429/5xx/timeout to retry later without blocking the lead.
  // That is deliberately NOT what happens: an automatic retry would make
  // sending easier, and a 5xx or timeout may mean Gmail accepted the message,
  // so a retry risks a second delivery. Every failure is FAILED, the lead is
  // Blocked (send_failed) and resumed by a person (roadmap 17). This pins that
  // safe behaviour; the retry question is left to the owner (NOTES.md).
  //
  // Each case: { token: [status, body] , api: [status, body] | "timeout" }.
  const CASES = [
    { name: "invalid_grant on token refresh", token: [400, '{"error":"invalid_grant","error_description":"Token has been expired or revoked."}'],
      expect: /token exchange failed \[400\].*invalid_grant.*re-run the authorisation/ },
    { name: "429 rate limit", api: [429, '{"error":{"code":429,"message":"User-rate limit exceeded"}}'],
      expect: /gmail_429: User-rate limit exceeded.*back off/ },
    { name: "500 server error", api: [500, '{"error":{"code":500,"message":"Backend Error"}}'], expect: /gmail_500: Backend Error/ },
    { name: "socket timeout", api: "timeout", expect: /gmail request timed out/ },
    { name: "non-JSON body (a 502 HTML page)", api: [502, "<html><body>Bad Gateway</body></html>"], expect: /gmail_502: <html>/ },
  ];
  const saved = https.request;
  let current = null;
  https.request = (opts, onRes) => {
    const req = new EventEmitter();
    req.write = () => {};
    req.destroy = (e) => { if (e) req.emit("error", e); };
    req.end = () => setTimeout(() => {
      const isToken = opts.host === "oauth2.googleapis.com";
      const spec = isToken ? (current.token || [200, '{"access_token":"at-qa6","expires_in":3600}'])
        : (current.api || [200, '{"id":"m-qa6","threadId":"t-qa6"}']);
      if (spec === "timeout") { req.emit("timeout"); return; }
      const res = new EventEmitter(); res.statusCode = spec[0]; onRes(res);
      res.emit("data", Buffer.from(spec[1])); res.emit("end");
    }, 2);
    return req;
  };
  try {
    for (const [i, c] of CASES.entries()) {
      current = c;
      const org = mkOrg();
      // A unique refresh token per case, so the cached access token from an
      // earlier case never skips the token exchange.
      sending.registerTransport("gmail-send", gmail.createTransport({
        mode: "send", clientId: "cid", clientSecret: "csec", refreshToken: "rt-qa6-" + i }));
      const mb = mkMailbox(org, "gmail-send", { daily_cap: 5 });
      const cid = mkCampaign(org);
      const ct = mkContact(org, "qa6-" + i + "@club.example");
      seqs.enrol(db, org, cid, [ct]);
      const unhandledBefore = unhandled.length;
      let threw = null, res = null;
      try { res = await seqs.runStep(db, org, { campaignId: cid, contactId: ct, step: 1 }); } catch (e) { threw = e; }
      await sleep(10);
      const row = res && res.sendId ? sendRow(res.sendId) : null;
      const lead = leadOf(cid, ct);
      ok(c.name + ": runStep settles without throwing", !threw && res && res.decision === "failed", threw ? threw.message : JSON.stringify(res));
      ok(c.name + ": no unhandled rejection", unhandled.length === unhandledBefore, JSON.stringify(unhandled.slice(unhandledBefore)));
      ok(c.name + ": the row is FAILED and keeps the reason and hint", row && row.state === "FAILED" && c.expect.test(row.error || ""),
        row && row.state + " " + row.error);
      ok(c.name + ": the lead is Blocked (send_failed), not advanced, no step 2 queued",
        lead.status === "Blocked" && lead.exit_reason === "send_failed" && !lead.step && step2Jobs(cid, ct) === 0,
        lead.status + "/" + lead.exit_reason + "/" + lead.step);
      ok(c.name + ": a send_failed alert was raised", alertsOf(org, "send_failed") === 1);
      ok(c.name + ": nothing counted against the daily cap", sending.countSentToday(db, mb) === 0, "used=" + sending.countSentToday(db, mb));
    }
  } finally {
    https.request = saved;
  }
}

} finally {
  https.request = realRequest;
}

section("A restart in the middle of a send never sends the step twice (QA-5)");
{
  // The transport never settles: the process is "killed" with the message
  // possibly on the wire and the sends row QUEUED. Its own database, so the
  // hung drain cannot hold up any other section's jobs. Kept last: it
  // re-registers the sequence.step handler from a fresh sequences.js.
  const qdb = open(path.join(tmp, "qa5.db"));
  let wire = 0;
  sending.registerTransport("hang-forever", { send() { wire++; return new Promise(() => {}); } });
  const run = (sql, ...a) => qdb.prepare(sql).run(...a);
  const org = id("org");
  run("INSERT INTO organizations (id,name,plan,credits_included,credits_used,autopilot,created_at,send_armed,legal_name,mailing_address,contact_email) VALUES (?,?,'Growth',5000,0,1,?,1,?,?,?)",
    org, "T", Date.now(), "T Inc.", "1 St, Toronto ON", "c@example.invalid");
  run("INSERT INTO projects (id,org_id,name,autopilot,created_at) VALUES (?,?,'P',1,?)", "prj_" + org, org, Date.now());
  run("INSERT INTO mailboxes (id,org_id,address,display_name,provider,credential_env,daily_cap,min_gap_seconds,timezone,status,created_at) VALUES (?,?,?,?,?,NULL,500,0,'UTC','Active',?)",
    id("mb"), org, "qa5@drdsports.com", "Dr. D", "hang-forever", Date.now());
  const cid = id("cmp");
  run("INSERT INTO campaigns (id,project_id,name,goal,tone,status,autopilot,budget,sequence_json,created_at,brand_id,send_window_json) VALUES (?,?,?,?,?,'Active',0,0,?,?,'drdsports',?)",
    cid, "prj_" + org, "QA5", "Book a call", "direct", JSON.stringify(SEQ2), Date.now(), ALWAYS);
  const contact = (email) => {
    const co = id("co"), ct = id("ct");
    run("INSERT INTO companies (id,name,domain,industry,sub,city,region,country,size,origin) VALUES (?,?,?,?,?,?,?,?,?,'import')",
      co, "Northgate SC", email.split("@")[1], "Sports Club", "Soccer Club", "Oshawa", "Ontario", "Canada", 64);
    run("INSERT INTO contacts (id,company_id,name,title,email,origin) VALUES (?,?,?,?,?,'import')", ct, co, "Jane Coach", "Club Director", email);
    run("INSERT INTO consents (id,contact_id,org_id,brand_id,basis,source_url,evidence_ref,role_relevance,anti_solicitation_checked,captured_at,captured_by,expires_at,created_at) VALUES (?,?,?,'drdsports','implied_publication',?,?,?,1,?,?,NULL,?)",
      id("cs"), ct, org, "https://club.example/staff", "evidence/s.png", "Website pitch", Date.now(), "test", Date.now());
    return ct;
  };
  const stepRows = (ct) => qdb.prepare("SELECT state FROM sends WHERE campaign_id=? AND contact_id=? AND step=1").all(cid, ct);
  const lead = (ct) => qdb.prepare("SELECT status, exit_reason FROM campaign_leads WHERE campaign_id=? AND contact_id=?").get(cid, ct);
  const reviewAlerts = (ct) => qdb.prepare("SELECT COUNT(*) n FROM alerts WHERE org_id=? AND kind='send_needs_review' AND subject=?").get(org, cid + ":" + ct + ":1").n;
  const expireLeases = () => qdb.prepare("UPDATE jobs SET lease_until=? WHERE state='RUNNING'").run(Date.now() - 1000);
  const waitQueued = async (ct) => { for (let i = 0; i < 200 && !stepRows(ct).some((r) => r.state === "QUEUED"); i++) await sleep(5); };

  // 1. Same process: the first run is still awaiting the transport when the
  //    lease lapses. The step is listed in flight, so the second run stands
  //    down without an alert (roadmap 18) and sends nothing.
  const a = contact("same@qa5.example");
  seqs.enrol(qdb, org, cid, [a]);
  runner.drain(qdb, { batchSize: 10 }); // never settles: the transport hangs
  await waitQueued(a);
  ok("the first run left the step QUEUED, mid-send", stepRows(a).map((r) => r.state).join() === "QUEUED" && wire === 1,
    JSON.stringify(stepRows(a)) + " wire=" + wire);
  expireLeases();
  const same = await runner.drain(qdb, { batchSize: 10 });
  const sameRes = same.results[0] && same.results[0].result;
  ok("in the same process the reclaimed job sees the send in flight", same.claimed === 1 && sameRes && sameRes.decision === "in_flight",
    JSON.stringify(same.results));
  ok("and sends nothing more", wire === 1 && stepRows(a).length === 1, "wire=" + wire);
  ok("and raises no alert (the run that holds the send decides)", reviewAlerts(a) === 0);

  // 2. A real restart: a fresh sequences.js has an empty in-flight set, as a
  //    new process would. The QUEUED row is now ambiguous: a person decides.
  const b = contact("restart@qa5.example");
  seqs.enrol(qdb, org, cid, [b]);
  runner.drain(qdb, { batchSize: 10 });
  await waitQueued(b);
  const wireBefore = wire;
  ok("the second lead's send is mid-flight too", stepRows(b).map((r) => r.state).join() === "QUEUED" && wire === 2, "wire=" + wire);
  delete require.cache[require.resolve("../sending/sequences.js")];
  const fresh = require("../sending/sequences.js");
  fresh.registerJobs(runner);
  ok("the restarted module is a new one", fresh !== seqs);
  expireLeases();
  const after = await runner.drain(qdb, { batchSize: 10 });
  const res = after.results[0] && after.results[0].result;
  ok("after the restart the reclaimed job goes to a person", after.claimed === 1 && res && res.decision === "needs_review",
    JSON.stringify(after.results));
  ok("no second wire call", wire === wireBefore, "wire=" + wire);
  ok("still one sends row for the step, never a second", stepRows(b).length === 1, JSON.stringify(stepRows(b)));
  ok("the lead waits for a person", lead(b).status === "NeedsReview", JSON.stringify(lead(b)));
  ok("exactly one critical send_needs_review alert", reviewAlerts(b) === 1, "alerts=" + reviewAlerts(b));

  const third = await runner.drain(qdb, { batchSize: 10 });
  ok("a third drain changes nothing", third.claimed === 0 && wire === wireBefore && stepRows(b).length === 1 &&
    reviewAlerts(b) === 1 && lead(b).status === "NeedsReview", JSON.stringify(third));
  qdb.close();
}

  ok("no unhandled rejection anywhere in the suite", unhandled.length === 0, JSON.stringify(unhandled));

  console.log("\n" + "=".repeat(60));
  if (fail === 0) {
    console.log("\x1b[1m\x1b[32m" + pass + " passed, 0 failed\x1b[0m");
    console.log("\nAsync transports are awaited: drafts keep their thread ids, failures");
    console.log("keep their reason and stop the lead, and in-flight mail counts.");
  } else {
    console.log("\x1b[1m\x1b[31m" + pass + " passed, " + fail + " FAILED\x1b[0m");
    failures.forEach((f) => console.log("  - " + f));
  }
  console.log("=".repeat(60));
  db.close();
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
  finish(fail === 0 ? 0 : 1);
})().catch((e) => {
  // The unhandledRejection recorder above must not turn a crashed suite into
  // a silent pass.
  console.error("\x1b[31mSUITE CRASHED\x1b[0m", e && e.stack || e);
  process.exit(1);
});
