#!/usr/bin/env node
/* Tests the sequence executor's five rules.
 *
 *   node server/test/sequences.test.js
 *
 * Every case here is a way a sequence embarrasses you or breaks the law:
 * an unresolved merge field, a follow-up after someone already replied, a
 * duplicate step, a 3am send, and a lead that silently stops with no record.
 */
"use strict";
require("./support/clean-env.js"); // QA-17: no real credentials or auth settings from the shell
const { finish } = require("./support/exit.js");

const fs = require("fs");
const os = require("os");
const path = require("path");
const { open, id } = require("../data/db.js");
const seqs = require("../sending/sequences.js");
const runner = require("../sending/runner.js");
const sending = require("../sending/sending.js");
const consent = require("../compliance/consent.js");

let pass = 0, fail = 0;
const failures = [];
function ok(name, cond, detail) {
  if (cond) { pass++; console.log("  \x1b[32mPASS\x1b[0m " + name); }
  else { fail++; failures.push(name); console.log("  \x1b[31mFAIL\x1b[0m " + name + (detail ? " — " + detail : "")); }
}
const section = (t) => console.log("\n\x1b[1m" + t + "\x1b[0m");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "drd-seq-"));
const db = open(path.join(tmp, "s.db"));
const ORG = "org_t";
process.env.DRD_PUBLIC_URL = "https://leads.example.invalid";

db.prepare("INSERT INTO organizations (id,name,plan,credits_included,credits_used,autopilot,created_at,send_armed,legal_name,mailing_address,contact_email) VALUES (?,?,'Growth',5000,0,1,?,1,?,?,?)")
  .run(ORG, "T", Date.now(), "T Inc.", "1 St, Toronto ON", "c@example.invalid");
db.prepare("INSERT INTO projects (id,org_id,name,autopilot,created_at) VALUES ('prj',?,'P',1,?)")
  .run(ORG, Date.now());
db.prepare("INSERT INTO mailboxes (id,org_id,address,provider,daily_cap,min_gap_seconds,timezone,status,created_at) VALUES ('mb_1',?,?,'dryrun',500,0,'UTC','Active',?)")
  .run(ORG, "outreach@drdsports.com", Date.now());

/* A window that is always open, so timing does not interfere with the tests
 * that are not about timing. */
const ALWAYS = JSON.stringify({ days: [0, 1, 2, 3, 4, 5, 6], startHour: 0, endHour: 24 });

function mkCampaign(sequence, over) {
  const o = over || {};
  const cid = id("cmp");
  db.prepare(
    "INSERT INTO campaigns (id,project_id,name,goal,tone,status,autopilot,budget,sequence_json,created_at,brand_id,send_window_json)" +
      " VALUES (?,'prj',?,?,?,?,0,0,?,?,?,?)"
  ).run(cid, o.name || "Campaign " + cid, "Book a call", "direct", o.status || "Active",
    JSON.stringify(sequence), Date.now(), o.brandId || "drdsports",
    o.window === undefined ? ALWAYS : o.window);
  return cid;
}

function mkContact(email, name, over) {
  const o = over || {};
  const co = id("co");
  db.prepare("INSERT INTO companies (id,name,domain,industry,sub,city,region,country,size,origin) VALUES (?,?,?,?,?,?,?,?,?,'import')")
    .run(co, o.company || "Northgate Soccer Club", email.split("@")[1], "Sports Club",
      "Soccer Club", o.city || "Oshawa", "Ontario", "Canada", 64);
  const ct = id("ct");
  db.prepare("INSERT INTO contacts (id,company_id,name,title,email,origin) VALUES (?,?,?,?,?,'import')")
    // A space, not null: contacts.name is NOT NULL, and a whitespace-only cell
    // is the realistic way this arrives from a spreadsheet.
    .run(ct, co, name === null ? " " : (name || "Jane Coach"), o.title || "Club Director", email);
  if (o.consent !== false) {
    db.prepare("INSERT INTO consents (id,contact_id,org_id,brand_id,basis,source_url,evidence_ref,role_relevance,anti_solicitation_checked,captured_at,captured_by,expires_at,created_at) VALUES (?,?,?,?,'implied_publication',?,?,?,1,?,?,NULL,?)")
      .run(id("cs"), ct, ORG, o.brandId || "drdsports", "https://club.example/staff",
        "evidence/s.png", "Website pitch", Date.now(), "test", Date.now());
  }
  return ct;
}

const SEQ2 = [
  { step: 1, subject: "{{company}} player records", body: "Hi {{first_name}},\n\nAbout {{company}} in {{city}}.\n\nDr. D" },
  { step: 2, delayHours: 72, subject: "Re: {{company}} player records", body: "Hi {{first_name}}, following up.\n\nDr. D" },
];

seqs.registerJobs(runner);

(async () => {

section("Templating — and refusing to send a half-rendered message");
{
  const r = seqs.render("Hi {{first_name}}, about {{company}}.", { first_name: "Jane", company: "Northgate" });
  ok("variables are substituted", r.text === "Hi Jane, about Northgate.", r.text);
  ok("nothing reported missing", r.missing.length === 0);

  const m = seqs.render("Hi {{first_name}}, your {{sport}} club", { first_name: "Jane" });
  ok("a missing variable is reported", m.missing.includes("sport"), m.missing.join(","));
  ok("the placeholder stays visible so it can be quoted", /\{\{\s*sport\s*\}\}/.test(m.text), m.text);

  const f = seqs.render("Hi {{first_name|there}},", {});
  ok("an explicit fallback is used", f.text === "Hi there,", f.text);
  ok("a fallback is not counted as missing", f.missing.length === 0);

  const blank = seqs.render("Hi {{first_name}},", { first_name: "   " });
  ok("whitespace counts as missing, not as a value", blank.missing.includes("first_name"));
}

section("Sequence validation");
{
  ok("an empty sequence is rejected", seqs.validateSequence([]).length > 0);
  ok("a step with no subject is rejected",
    seqs.validateSequence([{ body: "x" }]).some((e) => /subject/.test(e)));
  ok("a delay on step 1 is rejected",
    seqs.validateSequence([{ subject: "s", body: "b", delayHours: 24 }]).some((e) => /step 1/.test(e)));
  ok("a zero-delay follow-up is rejected",
    seqs.validateSequence([{ subject: "s", body: "b" }, { subject: "s", body: "b", delayHours: 0 }])
      .some((e) => /delayHours/.test(e)));
  const long = Array.from({ length: 8 }, (_, i) => ({ subject: "s", body: "b", delayHours: i ? 24 : 0 }));
  ok("a sequence over 6 steps is refused outright",
    seqs.validateSequence(long).some((e) => /harassment/.test(e)));
  ok("a good two-step sequence validates", seqs.validateSequence(SEQ2).length === 0,
    seqs.validateSequence(SEQ2).join("; "));
}

section("Enrolment screens before it enrols");
{
  const cid = mkCampaign(SEQ2);
  const good = mkContact("director@northgate.example", "Jane Coach");
  const noConsent = mkContact("noconsent@other.example", "No Consent", { consent: false });
  const noName = mkContact("noname@third.example", null);   // whitespace-only name

  const r = seqs.enrol(db, ORG, cid, [good, noConsent, noName]);
  ok("enrolment succeeded", r.ok === true, JSON.stringify(r).slice(0, 150));
  ok("only the eligible contact was enrolled", r.enrolled === 1, "enrolled=" + r.enrolled);
  ok("the contact with no consent was rejected", !!r.rejectedByReason.no_consent_record,
    JSON.stringify(r.rejectedByReason));
  // A contact with no name would render "Hi ," — caught at enrolment, not at
  // send time, which is the whole point of the dry run.
  ok("a contact that would break the template is rejected up front",
    !!r.rejectedByReason.unresolved_template_variable, JSON.stringify(r.rejectedByReason));
  ok("a first step was queued for the enrolled contact",
    db.prepare("SELECT COUNT(*) n FROM jobs WHERE kind='sequence.step' AND payload_json LIKE ?").get('%' + good + '%').n === 1);

  const again = seqs.enrol(db, ORG, cid, [good]);
  ok("re-enrolling the same contact is rejected", !!again.rejectedByReason.already_enrolled,
    JSON.stringify(again.rejectedByReason));
}

section("A full two-step run");
{
  const cid = mkCampaign(SEQ2);
  const ct = mkContact("run@runclub.example", "Sam Director");
  seqs.enrol(db, ORG, cid, [ct]);

  const r1 = await runner.drain(db, { batchSize: 10 });
  ok("step 1 ran", r1.done >= 1, JSON.stringify(r1).slice(0, 120));
  const send1 = db.prepare("SELECT * FROM sends WHERE campaign_id=? AND step=1").get(cid);
  ok("a send row exists for step 1", !!send1);
  ok("it was sent", send1.state === "SENT", send1.state + " " + (send1.skip_reason || ""));
  ok("the subject rendered with the company name",
    /Northgate Soccer Club player records/.test(send1.subject), send1.subject);
  ok("the body rendered the first name", /Hi Sam,/.test(send1.body), send1.body.slice(0, 60));
  ok("the body carries the city", /Oshawa/.test(send1.body));
  ok("no placeholder survived into the body", !/\{\{/.test(send1.body));
  ok("the footer and unsubscribe are present",
    /Unsubscribe here: https:\/\//.test(send1.body) && /T Inc\./.test(send1.body));

  const lead = db.prepare("SELECT * FROM campaign_leads WHERE campaign_id=? AND contact_id=?").get(cid, ct);
  ok("the lead advanced to step 1", lead.step === 1, "step=" + lead.step);
  ok("the lead is Active", lead.status === "Active", lead.status);

  const nextJob = db.prepare("SELECT * FROM jobs WHERE kind='sequence.step' AND payload_json LIKE ? AND payload_json LIKE '%\"step\":2%'").get('%' + ct + '%');
  ok("step 2 was queued", !!nextJob);
  ok("step 2 is scheduled ~72h out",
    nextJob && Math.abs((nextJob.run_at - Date.now()) - 72 * 3600000) < 60000,
    nextJob && Math.round((nextJob.run_at - Date.now()) / 3600000) + "h");

  // Fast-forward and run step 2.
  db.prepare("UPDATE jobs SET run_at=? WHERE id=?").run(Date.now() - 1, nextJob.id);
  await runner.drain(db, { batchSize: 10 });
  const send2 = db.prepare("SELECT * FROM sends WHERE campaign_id=? AND step=2").get(cid);
  ok("step 2 sent", send2 && send2.state === "SENT", send2 && send2.state);
  ok("the sequence is marked complete",
    db.prepare("SELECT status FROM campaign_leads WHERE campaign_id=? AND contact_id=?").get(cid, ct).status === "Done");
}

section("A reply ends the sequence");
{
  const cid = mkCampaign(SEQ2);
  const ct = mkContact("replier@replyclub.example", "Pat Director");
  seqs.enrol(db, ORG, cid, [ct]);
  await runner.drain(db, { batchSize: 10 });
  const send1 = db.prepare("SELECT * FROM sends WHERE campaign_id=? AND step=1").get(cid);
  ok("step 1 went out", send1 && send1.state === "SENT");

  // They reply.
  const replies = require("../intel/replies.js");
  replies.ingestOne(db, ORG, {
    gmailId: "gm_seq_1", threadId: null, headers: {}, from: "replier@replyclub.example",
    fromName: "Pat", subject: "Re: records", at: Date.now(),
    body: "Yes, interested. What does it cost?", rawBody: "Yes, interested.",
  });

  // Step 2 is due.
  const job = db.prepare("SELECT * FROM jobs WHERE kind='sequence.step' AND payload_json LIKE ? AND payload_json LIKE '%\"step\":2%'").get('%' + ct + '%');
  db.prepare("UPDATE jobs SET run_at=? WHERE id=?").run(Date.now() - 1, job.id);
  await runner.drain(db, { batchSize: 10 });

  const send2 = db.prepare("SELECT * FROM sends WHERE campaign_id=? AND step=2").get(cid);
  ok("step 2 did NOT send after a reply", !send2, send2 && send2.state);
  const lead = db.prepare("SELECT * FROM campaign_leads WHERE campaign_id=? AND contact_id=?").get(cid, ct);
  ok("the lead exited", lead.status === "Exited", lead.status);
  ok("the exit reason is recorded as replied", lead.exit_reason === "replied", lead.exit_reason);
  ok("the exit is timestamped", !!lead.exited_at);
}

section("An auto-reply does NOT end the sequence");
{
  const cid = mkCampaign(SEQ2);
  const ct = mkContact("away@awayclub.example", "Away Director");
  seqs.enrol(db, ORG, cid, [ct]);
  await runner.drain(db, { batchSize: 10 });

  require("../intel/replies.js").ingestOne(db, ORG, {
    gmailId: "gm_seq_ooo", threadId: null, headers: { "auto-submitted": "auto-replied" },
    from: "away@awayclub.example", fromName: "Away", subject: "Automatic reply",
    at: Date.now(), body: "I am out of the office.", rawBody: "I am out of the office.",
  });
  ok("out-of-office is not treated as a reply",
    seqs.exitReason(db, ORG, cid, ct) === null, String(seqs.exitReason(db, ORG, cid, ct)));
}

section("Suppression and opt-out stop the sequence");
{
  const cid = mkCampaign(SEQ2);
  const ct = mkContact("gone@goneclub.example", "Gone Director");
  seqs.enrol(db, ORG, cid, [ct]);
  await runner.drain(db, { batchSize: 10 });
  const tok = sending.unsubToken(db, ORG, ct);
  sending.unsubscribe(db, ORG, tok);
  ok("the exit reason is suppression", seqs.exitReason(db, ORG, cid, ct) === "suppressed");

  const job = db.prepare("SELECT * FROM jobs WHERE kind='sequence.step' AND payload_json LIKE ? AND payload_json LIKE '%\"step\":2%'").get('%' + ct + '%');
  db.prepare("UPDATE jobs SET run_at=? WHERE id=?").run(Date.now() - 1, job.id);
  await runner.drain(db, { batchSize: 10 });
  ok("no step 2 send exists",
    !db.prepare("SELECT 1 FROM sends WHERE campaign_id=? AND step=2").get(cid));
}

section("Rule 3 — a step cannot be sent twice");
{
  const cid = mkCampaign(SEQ2);
  const ct = mkContact("dupe@dupeclub.example", "Dupe Director");
  seqs.enrol(db, ORG, cid, [ct]);
  // Try hard to double-enqueue step 1 the way a retry or a second tick would.
  const key = "seq:" + cid + ":" + ct + ":1";
  const a = runner.enqueue(db, ORG, "sequence.step", { campaignId: cid, contactId: ct, step: 1 }, { idempotencyKey: key });
  const b = runner.enqueue(db, ORG, "sequence.step", { campaignId: cid, contactId: ct, step: 1 }, { idempotencyKey: key });
  ok("the duplicate enqueue is rejected", a.duplicate === true || b.duplicate === true);
  await runner.drain(db, { batchSize: 10 });
  await runner.drain(db, { batchSize: 10 });
  const n = db.prepare("SELECT COUNT(*) n FROM sends WHERE campaign_id=? AND contact_id=? AND step=1").get(cid, ct).n;
  ok("exactly one step-1 send exists", n === 1, "sends=" + n);
}

section("Rule 4 — the send window, in the mailbox timezone");
{
  // Monday 02:40 UTC: a weekday, but the middle of the night.
  const night = Date.UTC(2026, 9, 12, 2, 40);
  const w = { days: [1, 2, 3, 4, 5], startHour: 8, endHour: 16 };
  const closed = seqs.windowCheck(w, "UTC", night);
  ok("02:40 is outside an 08-16 window", closed.inside === false);
  ok("the next opening is computed", closed.nextOpen > night, String(closed.nextOpen));
  ok("the next opening is inside the window",
    seqs.windowCheck(w, "UTC", closed.nextOpen).inside === true);

  const day = Date.UTC(2026, 9, 12, 10, 0);
  ok("10:00 Monday is inside", seqs.windowCheck(w, "UTC", day).inside === true);

  const sat = Date.UTC(2026, 9, 17, 10, 0);
  ok("Saturday is outside a weekdays-only window", seqs.windowCheck(w, "UTC", sat).inside === false);

  // Timezone actually matters: 10:00 UTC is 06:00 in Toronto, before the window.
  ok("the window is evaluated in the mailbox timezone, not UTC",
    seqs.windowCheck(w, "America/Toronto", day).inside === false,
    "10:00 UTC = 06:00 Toronto");

  ok("an invalid timezone is treated as closed rather than sending anyway",
    seqs.windowCheck(w, "Not/AZone", day).inside === false);

  // End to end: a step due at night is deferred, not dropped or sent.
  const cid = mkCampaign(SEQ2, { window: JSON.stringify(w) });
  const ct = mkContact("night@nightclub.example", "Night Director");
  seqs.enrol(db, ORG, cid, [ct]);
  const job = db.prepare("SELECT * FROM jobs WHERE kind='sequence.step' AND payload_json LIKE ?").get('%' + ct + '%');
  const res = await seqs.runStep(db, ORG, { campaignId: cid, contactId: ct, step: 1 }, night);
  ok("the step is deferred outside the window", res.decision === "deferred_outside_window",
    JSON.stringify(res));
  ok("nothing was sent", !db.prepare("SELECT 1 FROM sends WHERE campaign_id=?").get(cid));
  ok("it was re-queued for the window opening",
    db.prepare("SELECT COUNT(*) n FROM jobs WHERE kind='sequence.step' AND payload_json LIKE ?").get('%' + ct + '%').n >= 1);
}

section("Rule 1 — an unresolved variable blocks the send and raises an alert");
{
  const badSeq = [{ step: 1, subject: "About {{company}}", body: "Hi {{first_name}}, your {{sport_name}} programme." }];
  const cid = mkCampaign(badSeq);
  const ct = mkContact("tmpl@tmplclub.example", "Tee Director");
  // Enrolment catches it first, which is correct.
  const r = seqs.enrol(db, ORG, cid, [ct]);
  ok("enrolment rejects a template with an unknown variable",
    !!r.rejectedByReason.unresolved_template_variable, JSON.stringify(r.rejectedByReason));

  // Force the runtime path: enrol by hand, bypassing the dry run, as would
  // happen if the template were edited after enrolment.
  db.prepare("INSERT INTO campaign_leads (id,campaign_id,contact_id,status,step,added_at) VALUES (?,?,?,'Queued',0,?)")
    .run(id("cl"), cid, ct, Date.now());
  const res = await seqs.runStep(db, ORG, { campaignId: cid, contactId: ct, step: 1 });
  ok("the run is blocked", res.decision === "blocked_unresolved_variable", JSON.stringify(res));
  ok("the missing variable is named", (res.missing || []).includes("sport_name"), JSON.stringify(res.missing));
  const skipped = db.prepare("SELECT * FROM sends WHERE campaign_id=? AND state='SKIPPED'").get(cid);
  ok("a skipped row records why", skipped && skipped.skip_reason === "unresolved_template_variable",
    skipped && skipped.skip_reason);
  ok("no body was stored for an unsent message", skipped && !skipped.body);
  ok("an alert names the campaign and the variable",
    sending.openAlerts(db, ORG).some((a) => a.kind === "template_variable_missing" && /sport_name/.test(a.detail || "")));
  ok("the lead is Blocked, not silently stuck",
    db.prepare("SELECT status FROM campaign_leads WHERE campaign_id=? AND contact_id=?").get(cid, ct).status === "Blocked");
}

section("A paused campaign stops sending");
{
  const cid = mkCampaign(SEQ2, { status: "Paused" });
  const ct = mkContact("paused@pausedclub.example", "Paused Director");
  db.prepare("INSERT INTO campaign_leads (id,campaign_id,contact_id,status,step,added_at) VALUES (?,?,?,'Queued',0,?)")
    .run(id("cl"), cid, ct, Date.now());
  const res = await seqs.runStep(db, ORG, { campaignId: cid, contactId: ct, step: 1 });
  ok("a paused campaign does not send", res.decision === "campaign_not_active", JSON.stringify(res));
  ok("nothing was sent", !db.prepare("SELECT 1 FROM sends WHERE campaign_id=?").get(cid));
  // Roadmap item 2 (ARCH-1): the step used to end there, its job DONE, so the
  // follow-up was lost for good once the campaign was resumed.
  ok("the step is deferred, not dropped", res.deferredUntil > Date.now() + 50 * 60000 &&
    res.deferredUntil <= Date.now() + 3600000, JSON.stringify(res));
  // The runner puts the same job row back for then (rescheduleAt), so runStep
  // itself enqueues nothing: an extra row each hour grew the jobs table for as
  // long as the campaign stayed paused.
  ok("it asks the runner to bring its job back then", res.rescheduleAt === res.deferredUntil, JSON.stringify(res));
  ok("runStep enqueued no job of its own",
    !db.prepare("SELECT 1 FROM jobs WHERE kind='sequence.step' AND payload_json LIKE ?").get("%" + ct + "%"));
  const key = "seq:" + cid + ":" + ct + ":1";
  const job = runner.enqueue(db, ORG, "sequence.step", { campaignId: cid, contactId: ct, step: 1 }, { idempotencyKey: key });
  await runner.drain(db, { batchSize: 10 });
  const row = db.prepare("SELECT state, run_at FROM jobs WHERE id=?").get(job.id);
  ok("through the runner, a queued job will run it again in about an hour", row.state === "QUEUED" &&
    row.run_at > Date.now() + 50 * 60000 && row.run_at <= Date.now() + 3600000, JSON.stringify(row));
  db.prepare("UPDATE jobs SET run_at=? WHERE id=?").run(Date.now() - 1, job.id);
  await runner.drain(db, { batchSize: 10 });
  ok("a second run queues no second job", db.prepare(
    "SELECT COUNT(*) n FROM jobs WHERE kind='sequence.step' AND payload_json LIKE ?").get("%" + ct + "%").n === 1);
  db.prepare("UPDATE campaigns SET status='Completed' WHERE id=?").run(cid); // let its job finish
  db.prepare("UPDATE jobs SET run_at=? WHERE id=?").run(Date.now() - 1, job.id);
  await runner.drain(db, { batchSize: 10 });
}

section("A campaign paused for days keeps one job per step, and sends once on resume");
{
  const tick = async (cid) => {
    db.prepare("UPDATE jobs SET run_at=? WHERE kind='sequence.step' AND state='QUEUED' AND payload_json LIKE ?")
      .run(Date.now() - 1, '%"campaignId":"' + cid + '"%');
    await runner.drain(db, { batchSize: 10 });
  };
  const cid = mkCampaign(SEQ2, { status: "Paused" });
  const ct = mkContact("longpause@longpauseclub.example", "Long Pause Director");
  ok("a lead can be staged on a paused campaign", seqs.enrol(db, ORG, cid, [ct]).enrolled === 1);
  const jobsOf = () => db.prepare("SELECT state, COUNT(*) n FROM jobs WHERE kind='sequence.step' AND payload_json LIKE ? GROUP BY state")
    .all('%"contactId":"' + ct + '"%');
  for (let i = 0; i < 48; i++) await tick(cid); // two days of hourly wake-ups
  const rows = jobsOf();
  ok("48 hourly ticks while paused leave exactly one sequence.step row for the lead",
    rows.length === 1 && rows[0].state === "QUEUED" && rows[0].n === 1, JSON.stringify(rows));
  ok("nothing was sent while paused", !db.prepare("SELECT 1 FROM sends WHERE campaign_id=?").get(cid));
  db.prepare("UPDATE campaigns SET status='Active' WHERE id=?").run(cid);
  await tick(cid);
  const sent = db.prepare("SELECT state FROM sends WHERE campaign_id=? AND step=1").all(cid);
  ok("after resuming, step 1 goes out exactly once", sent.map((s) => s.state).join() === "SENT", JSON.stringify(sent));
}

section("Enrolling before Active, and pausing mid-sequence, strand nobody (ARCH-1)");
{
  const tick = async (cid) => {
    db.prepare("UPDATE jobs SET run_at=? WHERE kind='sequence.step' AND state='QUEUED' AND payload_json LIKE ?")
      .run(Date.now() - 1, '%"campaignId":"' + cid + '"%');
    await runner.drain(db, { batchSize: 10 });
  };
  const sendsOf = (cid, step) => db.prepare("SELECT state FROM sends WHERE campaign_id=? AND step=?").all(cid, step);

  const cid = mkCampaign(SEQ2, { status: "Draft" });
  const ct = mkContact("staged@stagedclub.example", "Staged Director");
  ok("a Draft campaign can be staged", seqs.enrol(db, ORG, cid, [ct]).enrolled === 1);
  await runner.drain(db, { batchSize: 10 });
  ok("staged step 1 does not send while Draft", sendsOf(cid, 1).length === 0);
  ok("the lead is still Queued", db.prepare("SELECT status FROM campaign_leads WHERE campaign_id=?").get(cid).status === "Queued");
  db.prepare("UPDATE campaigns SET status='Active' WHERE id=?").run(cid);
  await tick(cid);
  ok("once Active, step 1 goes out", sendsOf(cid, 1).map((s) => s.state).join() === "SENT", JSON.stringify(sendsOf(cid, 1)));

  db.prepare("UPDATE campaigns SET status='Paused' WHERE id=?").run(cid);
  await tick(cid);
  ok("step 2 does not send while Paused", sendsOf(cid, 2).length === 0);
  db.prepare("UPDATE campaigns SET status='Active' WHERE id=?").run(cid);
  await tick(cid);
  ok("after resuming, step 2 goes out once", sendsOf(cid, 2).map((s) => s.state).join() === "SENT", JSON.stringify(sendsOf(cid, 2)));
  ok("and the lead finishes", db.prepare("SELECT status FROM campaign_leads WHERE campaign_id=?").get(cid).status === "Done");

  const done = mkCampaign(SEQ2, { status: "Completed" });
  const ct2 = mkContact("over@overclub.example", "Over Director");
  db.prepare("INSERT INTO campaign_leads (id,campaign_id,contact_id,status,step,added_at) VALUES (?,?,?,'Queued',0,?)")
    .run(id("cl"), done, ct2, Date.now());
  const r = await seqs.runStep(db, ORG, { campaignId: done, contactId: ct2, step: 1 });
  ok("a Completed campaign still drops the step", r.decision === "campaign_not_active" && !r.deferredUntil &&
    !db.prepare("SELECT 1 FROM jobs WHERE kind='sequence.step' AND payload_json LIKE ?").get("%" + ct2 + "%"), JSON.stringify(r));
}

section("An out-of-office reply defers the next step instead of sending into the void");
{
  const cid = mkCampaign(SEQ2);
  const ct = mkContact("away@awayclub.example", "Alex Away");
  seqs.enrol(db, ORG, cid, [ct]);
  await runner.drain(db, { batchSize: 10 });
  const send1 = db.prepare("SELECT * FROM sends WHERE campaign_id=? AND step=1").get(cid);
  ok("step 1 went out", send1 && send1.state === "SENT");

  // Relative date, so this test does not start failing once a fixed date passes.
  const back = new Date(Date.now() + 20 * 86400000).toISOString().slice(0, 10);
  const r = require("../intel/replies.js").ingestOne(db, ORG, {
    gmailId: "gm_seq_ooo_defer", threadId: send1.thread_id || null,
    headers: { "auto-submitted": "auto-replied" }, from: "away@awayclub.example",
    fromName: "Alex", subject: "Automatic reply", at: Date.now(),
    body: "Out of the office until " + back + ".", rawBody: "Out of the office until " + back + ".",
  });
  ok("the return date was read", !!r.rescheduledTo, JSON.stringify(r).slice(0, 160));

  // Step 2 comes due while they are still away.
  const job = db.prepare("SELECT * FROM jobs WHERE kind='sequence.step' AND payload_json LIKE ? AND payload_json LIKE '%\"step\":2%'").get('%' + ct + '%');
  db.prepare("UPDATE jobs SET run_at=? WHERE id=?").run(Date.now() - 1, job.id);
  await runner.drain(db, { batchSize: 10 });
  ok("step 2 did not go out while they are away",
    !db.prepare("SELECT 1 FROM sends WHERE campaign_id=? AND step=2").get(cid));
  const deferred = db.prepare("SELECT * FROM jobs WHERE kind='sequence.step' AND state='QUEUED' AND payload_json LIKE ? AND idempotency_key LIKE '%:ooo%'").get('%' + ct + '%');
  ok("step 2 was re-queued for after the return date",
    deferred && deferred.run_at > r.rescheduledTo, deferred && String(deferred.run_at - r.rescheduledTo));
  ok("the lead is still in the sequence, not exited",
    db.prepare("SELECT status FROM campaign_leads WHERE campaign_id=? AND contact_id=?").get(cid, ct).status === "Active");

  // They are back: the marker and the deferred step both come due.
  db.prepare("UPDATE jobs SET run_at=? WHERE kind IN ('sequence.step','campaign.followup') AND state='QUEUED' AND payload_json LIKE ?")
    .run(Date.now() - 1, '%' + ct + '%');
  await runner.drain(db, { batchSize: 20 });
  await runner.drain(db, { batchSize: 20 });
  const step2 = db.prepare("SELECT COUNT(*) n FROM sends WHERE campaign_id=? AND step=2").get(cid).n;
  ok("step 2 goes out exactly once after they are back", step2 === 1, "step 2 sends=" + step2);
  const marker = db.prepare("SELECT * FROM jobs WHERE kind='campaign.followup' AND payload_json LIKE ?").get('%' + ct + '%');
  ok("the return marker completed without sending anything itself",
    marker && marker.state === "DONE" && /sequence\.step/.test(marker.result_json || ""), marker && marker.state);
}

section("Status reporting answers 'where is everybody'");
{
  const cid = mkCampaign(SEQ2);
  const cts = [];
  for (let i = 0; i < 5; i++) cts.push(mkContact("st" + i + "@statusclub.example", "Person " + i));
  seqs.enrol(db, ORG, cid, cts);
  await runner.drain(db, { batchSize: 20 });
  const st = seqs.status(db, ORG, cid);
  ok("leads are counted by status", Object.keys(st.leadsByStatus).length > 0, JSON.stringify(st.leadsByStatus));
  ok("sends are counted by state", (st.sendsByState.SENT || 0) === 5, JSON.stringify(st.sendsByState));
  ok("pending steps are counted", st.stepsPending === 5, "pending=" + st.stepsPending);
  // QA-16 (F13): these accepted 0 or null, and any array.
  ok("reply rate is 0 with five sent and no reply", st.replyRatePct === 0 && st.realReplies === 0,
    String(st.replyRatePct));
  ok("no skip reasons when every send went out", Array.isArray(st.skipReasons) && st.skipReasons.length === 0,
    JSON.stringify(st.skipReasons));
  const idle = seqs.status(db, ORG, mkCampaign(SEQ2));
  ok("reply rate is null when nothing was sent", idle.replyRatePct === null, String(idle.replyRatePct));
}

section("A stopped lead can be resumed by a person, safely (FIX-3, ARCH-1)");
{
  // Blocked and NeedsReview are terminal for the engine (87d19b0), and enrol
  // refuses a contact already enrolled, so a stopped lead could only be
  // recovered with SQL. resume() is the reviewed way back. It never skips the
  // gate: the step it queues still goes through sending.send().
  const stepJobs = (cid, ct) => db.prepare("SELECT COUNT(*) n FROM jobs WHERE kind='sequence.step' AND state IN ('QUEUED','RUNNING') AND payload_json LIKE ? AND payload_json LIKE ?").get("%" + cid + "%", "%" + ct + "%").n;
  const sentRows = (cid, ct, step) => db.prepare("SELECT state FROM sends WHERE campaign_id=? AND contact_id=? AND step=? AND state!='SKIPPED'").all(cid, ct, step).map((r) => r.state);
  const leadRow = (cid, ct) => db.prepare("SELECT * FROM campaign_leads WHERE campaign_id=? AND contact_id=?").get(cid, ct);
  const clearJobs = (cid, ct) => db.prepare("DELETE FROM jobs WHERE payload_json LIKE ? AND payload_json LIKE ?").run("%" + cid + "%", "%" + ct + "%");

  // 1. Enrolled while disarmed -> Blocked (not_armed). After arming: resume.
  const cid = mkCampaign(SEQ2);
  const a = mkContact("resume-a@club.example", "Ann Coach");
  db.prepare("UPDATE organizations SET send_armed=0 WHERE id=?").run(ORG);
  seqs.enrol(db, ORG, cid, [a]);
  await seqs.runStep(db, ORG, { campaignId: cid, contactId: a, step: 1 });
  ok("a lead enrolled while disarmed is Blocked", leadRow(cid, a).status === "Blocked", JSON.stringify(leadRow(cid, a)));
  ok("resuming while still disarmed is refused", seqs.resume(db, ORG, cid, [a], { reason: "Armed now" }).results[0].error === "not_armed");
  db.prepare("UPDATE organizations SET send_armed=1 WHERE id=?").run(ORG);
  ok("a reason is required", seqs.resume(db, ORG, cid, [a], {}).error === "reason_required");
  const r1 = seqs.resume(db, ORG, cid, [a], { reason: "Sending was disarmed at enrolment; armed now.", actor: "Andre" });
  ok("resume queues the step again", r1.ok && r1.results[0].ok && r1.results[0].step === 1 && stepJobs(cid, a) === 1, JSON.stringify(r1));
  ok("and resets the lead to Queued", leadRow(cid, a).status === "Queued" && !leadRow(cid, a).exit_reason);
  ok("resuming twice is refused while a step is pending", seqs.resume(db, ORG, cid, [a], { reason: "again please" }).results[0].error === "already_scheduled");
  const run1 = await seqs.runStep(db, ORG, { campaignId: cid, contactId: a, step: 1 });
  ok("the resumed step goes through the gate and sends once", run1.decision === "sent" && sentRows(cid, a, 1).length === 1, JSON.stringify(run1));
  ok("the resume is in the audit log with its reason",
    db.prepare("SELECT COUNT(*) n FROM audit_logs WHERE action='lead.resumed' AND detail LIKE '%armed now%'").get().n === 1);

  // 2. A campaign that is not Active cannot be resumed into (the job would die).
  const paused = mkCampaign(SEQ2, { status: "Paused" });
  const p1 = mkContact("resume-p@club.example", "Pat Coach");
  db.prepare("INSERT INTO campaign_leads (id,campaign_id,contact_id,status,added_at) VALUES (?,?,?,'Blocked',?)").run(id("cl"), paused, p1, Date.now());
  ok("a paused campaign is refused", seqs.resume(db, ORG, paused, [p1], { reason: "try it" }).error === "campaign_not_active");

  // 3. Ambiguous earlier attempt: a person must say what the mailbox shows.
  for (const [label, prior, decision] of [["FAILED, not delivered", "FAILED", "not_delivered"], ["QUEUED, delivered", "QUEUED", "delivered"]]) {
    const c = mkContact("resume-" + prior.toLowerCase() + "@club.example", "Rae Coach");
    seqs.enrol(db, ORG, cid, [c]); clearJobs(cid, c);
    db.prepare("INSERT INTO sends (id,org_id,campaign_id,contact_id,step,state,error,dry_run,queued_at,attempted_at) VALUES (?,?,?,?,1,?,?,0,?,?)")
      .run(id("sn"), ORG, cid, c, prior, prior === "FAILED" ? "gmail_503: backend error" : null, Date.now(), Date.now());
    await seqs.runStep(db, ORG, { campaignId: cid, contactId: c, step: 1 });
    ok("[" + label + "] the lead is in NeedsReview", leadRow(cid, c).status === "NeedsReview");
    const noDecision = seqs.resume(db, ORG, cid, [c], { reason: "checked the mailbox" });
    ok("[" + label + "] resume without saying what the mailbox shows is refused",
      noDecision.results[0].error === "prior_attempt_decision_required", JSON.stringify(noDecision.results[0]));
    const res = seqs.resume(db, ORG, cid, [c], { reason: "Checked the Sent folder.", priorAttempt: decision, actor: "Andre" });
    ok("[" + label + "] resume with the decision works", res.results[0].ok, JSON.stringify(res.results[0]));
    if (decision === "not_delivered") {
      ok("  the old attempt is recorded as reviewed, not delivered",
        db.prepare("SELECT state, skip_reason FROM sends WHERE contact_id=? AND step=1 AND skip_reason='reviewed_not_delivered'").get(c));
      const again = await seqs.runStep(db, ORG, { campaignId: cid, contactId: c, step: 1 });
      ok("  and step 1 is sent again, once", again.decision === "sent" && sentRows(cid, c, 1).length === 1, JSON.stringify(again));
    } else {
      ok("  the attempt is recorded as sent, nothing is re-sent", sentRows(cid, c, 1).join() === "SENT");
      ok("  the lead moves on to step 2", leadRow(cid, c).step === 1 && stepJobs(cid, c) === 1, JSON.stringify(leadRow(cid, c)));
    }
  }

  // 4. Never resume someone the gate would refuse, or who replied.
  const sup = mkContact("resume-sup@club.example", "Sue Coach");
  seqs.enrol(db, ORG, cid, [sup]); clearJobs(cid, sup);
  db.prepare("UPDATE campaign_leads SET status='Blocked', exit_reason='send_failed' WHERE campaign_id=? AND contact_id=?").run(cid, sup);
  db.prepare("INSERT INTO suppressions (id,org_id,type,value,reason,scope,created_at) VALUES (?,?,'Person',?,'Unsubscribed','Global',?)").run(id("sup"), ORG, "resume-sup@club.example", Date.now());
  const rs = seqs.resume(db, ORG, cid, [sup], { reason: "please", priorAttempt: "not_delivered" });
  ok("a suppressed contact cannot be resumed", rs.results[0].error === "not_contactable" && rs.results[0].reason === "suppressed", JSON.stringify(rs.results[0]));
  const ex = mkContact("resume-ex@club.example", "Rex Coach");
  seqs.enrol(db, ORG, cid, [ex]); clearJobs(cid, ex);
  db.prepare("UPDATE campaign_leads SET status='Exited', exit_reason='replied' WHERE campaign_id=? AND contact_id=?").run(cid, ex);
  ok("a lead that ended because the person replied cannot be resumed",
    seqs.resume(db, ORG, cid, [ex], { reason: "please" }).results[0].error === "lead_finished");
  ok("a batch reports each lead", seqs.resume(db, ORG, cid, [sup, ex], { reason: "batch try" }).results.length === 2);
}

  console.log("\n" + "=".repeat(62));
  if (fail === 0) {
    console.log("\x1b[1m\x1b[32m" + pass + " passed, 0 failed\x1b[0m");
    console.log("\nA half-rendered message never sends, a reply ends the sequence,");
    console.log("a step cannot go twice, nothing goes out at 3am, and every stop");
    console.log("is recorded with a reason.");
  } else {
    console.log("\x1b[1m\x1b[31m" + pass + " passed, " + fail + " FAILED\x1b[0m");
    failures.forEach((f) => console.log("  - " + f));
  }
  console.log("=".repeat(62));
  db.close();
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
  finish(fail === 0 ? 0 : 1);
})().catch((e) => { console.error("sequence tests crashed:", e); process.exit(1); });
