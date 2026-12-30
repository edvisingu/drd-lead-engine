#!/usr/bin/env node
/* Tests reply ingestion with no network: the caller supplies the reply object,
 * so everything except the Gmail fetch is exercised here.
 *
 *   node server/test/replies.test.js
 *
 * The cases that matter are the ones where being wrong is expensive:
 *   - a prose opt-out that must suppress immediately (compliance)
 *   - quoted text that must not be read as the prospect's words (every reply
 *     looks positive if our own pitch is still in it)
 *   - an auto-responder that must not count as a reply (it hides a message
 *     that is not landing)
 *   - re-running a poll that must not double-count
 */
"use strict";
require("./support/clean-env.js"); // QA-17: no real credentials or auth settings from the shell
const { finish } = require("./support/exit.js");

const https = require("node:https");

const fs = require("fs");
const os = require("os");
const path = require("path");
const { open, id } = require("../data/db.js");
const replies = require("../intel/replies.js");
const sending = require("../sending/sending.js");
const consent = require("../compliance/consent.js");

let pass = 0, fail = 0;
const failures = [];
function ok(name, cond, detail) {
  if (cond) { pass++; console.log("  \x1b[32mPASS\x1b[0m " + name); }
  else { fail++; failures.push(name); console.log("  \x1b[31mFAIL\x1b[0m " + name + (detail ? " — " + detail : "")); }
}
const section = (t) => console.log("\n\x1b[1m" + t + "\x1b[0m");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "drd-replies-"));
const db = open(path.join(tmp, "r.db"));
const ORG = "org_test";
process.env.DRD_PUBLIC_URL = "https://leads.example.invalid";

db.prepare("INSERT INTO organizations (id,name,plan,credits_included,credits_used,autopilot,created_at,send_armed,legal_name,mailing_address,contact_email) VALUES (?,?,'Growth',5000,0,1,?,1,?,?,?)")
  .run(ORG, "Test", Date.now(), "Test Inc.", "1 St, Toronto", "c@example.invalid");

const mb = id("mb");
db.prepare("INSERT INTO mailboxes (id,org_id,address,provider,daily_cap,min_gap_seconds,timezone,status,created_at) VALUES (?,?,?,'dryrun',500,0,'UTC','Active',?)")
  .run(mb, ORG, "outreach@example.invalid", Date.now());

function mkContact(email, name) {
  const co = id("co");
  db.prepare("INSERT INTO companies (id,name,domain,industry,country,origin) VALUES (?,?,?,?,?,'import')")
    .run(co, "Club " + co, email.split("@")[1], "Sports Club", "Canada");
  const ct = id("ct");
  db.prepare("INSERT INTO contacts (id,company_id,name,title,email,origin) VALUES (?,?,?,?,?,'import')")
    .run(ct, co, name || "Director", "Club Director", email);
  db.prepare("INSERT INTO consents (id,contact_id,org_id,brand_id,basis,source_url,evidence_ref,role_relevance,anti_solicitation_checked,captured_at,captured_by,expires_at,created_at) VALUES (?,?,?,'drdsports','implied_publication',?,?,?,1,?,?,NULL,?)")
    .run(id("cs"), ct, ORG, "https://club.example/staff", "evidence/s.png", "Website pitch", Date.now(), "test", Date.now());
  return ct;
}

/* Send for real through the dryrun transport so a sends row exists to match. */
function sendTo(ct) {
  return sending.send(db, ORG, { contactId: ct, subject: "Player records for your club", body: "Hello", brandId: "drdsports" });
}

let n = 0;
const reply = (over) => Object.assign({
  gmailId: "gm_" + (++n), threadId: null, headers: {},
  from: "x@club.example", fromName: "X", subject: "Re: Player records",
  at: Date.now(), body: "", rawBody: "",
}, over);

section("Quoted text is stripped before classification");
{
  const body = replies.stripQuoted(
    "This is interesting, tell me more.\n\nOn Mon, 13 Oct 2026 at 09:00, Dr. D <outreach@example.invalid> wrote:\n> We build player databases\n> and club websites"
  );
  ok("the reply keeps only the prospect's words", body === "This is interesting, tell me more.", JSON.stringify(body));
  ok("our quoted pitch is gone", !/player databases/i.test(body));

  const gmailStyle = replies.stripQuoted("Sounds good.\n\n--- Original Message ---\nFrom: outreach@example.invalid\nOur pitch here");
  ok("the Original Message separator is handled", gmailStyle === "Sounds good.", JSON.stringify(gmailStyle));

  const french = replies.stripQuoted("Merci, je suis intéressé.\n\nLe 13 oct. 2026 à 09:00, Dr. D a écrit :\n> notre offre");
  ok("the French quote separator is handled", french === "Merci, je suis intéressé.", JSON.stringify(french));

  const none = replies.stripQuoted("Just a plain reply with no quoting at all.");
  ok("an unquoted reply is untouched", none === "Just a plain reply with no quoting at all.");
}

/* Sends are async (sending.send awaits its transport), so everything from the
 * first send onward runs inside one async block, in the same order as before. */
(async () => {
section("Opt-out phrasings the patterns must catch");
{
  for (const t of ["Please remove my address from your list", "Remove my email address from this list.",
    "Don't contact me again", "please never email me", "Take us off your list", "Please do not email me again"]) {
    ok("caught: \"" + t + "\"", replies.OPT_OUT_PATTERNS.some((re) => re.test(t)));
  }
  for (const t of ["Can you send me the address of your office?", "I'll remove the old file and get back to you."]) {
    ok("not an opt-out: \"" + t + "\"", !replies.OPT_OUT_PATTERNS.some((re) => re.test(t)));
  }
}

section("A prose opt-out suppresses immediately, org-wide");
{
  const ct = mkContact("optout@club.example", "Opt Out");
  const s = await sendTo(ct);
  ok("the test send went", s.state === "SENT", s.state + " " + (s.skip_reason || ""));

  const r = replies.ingestOne(db, ORG, reply({
    from: "optout@club.example",
    body: "Please take me off your list. We are not interested.",
  }));
  ok("recognised as an opt-out", r.optOut === true, JSON.stringify(r));
  ok("suppression was written", r.suppressed === true);
  ok("the address is suppressed org-wide",
    db.prepare("SELECT COUNT(*) n FROM suppressions WHERE org_id=? AND value=? AND scope='Global'").get(ORG, "optout@club.example").n === 1);
  ok("consent was revoked",
    db.prepare("SELECT COUNT(*) n FROM consents WHERE contact_id=? AND revoked_at IS NOT NULL").get(ct).n === 1);
  ok("no further send is possible",
    (await sendTo(ct)).skip_reason === "suppressed", (await sendTo(ct)).skip_reason);
  ok("an audit row records it",
    db.prepare("SELECT COUNT(*) n FROM audit_logs WHERE org_id=? AND action='opt_out_in_reply'").get(ORG).n >= 1);

  // The phrasings a real person actually uses.
  const phrasings = [
    "unsubscribe", "Please remove me from your mailing list", "do not contact me again",
    "Stop emailing me", "I no longer wish to receive these", "opt out please",
    "Remove this email from your database",
  ];
  let caught = 0;
  for (const p of phrasings) if (replies.OPT_OUT_PATTERNS.some((re) => re.test(p))) caught++;
  ok("all " + phrasings.length + " common opt-out phrasings are caught", caught === phrasings.length,
    caught + "/" + phrasings.length);

  // And the inverse: an ordinary reply must not be mistaken for one.
  const notOptOuts = [
    "We are not interested right now but check back in the spring",
    "Can you remove the attachment and resend?",
    "I'll stop you there — what does it cost?",
  ];
  let falsePositives = 0;
  for (const p of notOptOuts) if (replies.OPT_OUT_PATTERNS.some((re) => re.test(p))) falsePositives++;
  ok("ordinary replies are not mistaken for opt-outs", falsePositives === 0,
    falsePositives + " false positives");
}

section("Auto-replies are stored but are not replies");
{
  const ct = mkContact("ooo@club.example", "Away");
  const s = await sendTo(ct);
  const r = replies.ingestOne(db, ORG, reply({
    from: "ooo@club.example", threadId: s.threadId,
    subject: "Automatic reply: Player records",
    headers: { "auto-submitted": "auto-replied" },
    body: "I am out of the office until 5 November with limited access to email.",
    rawBody: "I am out of the office until 5 November with limited access to email.",
  }));
  ok("detected as an auto-reply", r.auto === true, JSON.stringify(r));
  ok("treated as not-a-reply", r.treatedAs === "auto_reply_not_a_reply");
  ok("it is NOT classified for intent", r.intent === null, "intent=" + r.intent);
  ok("stored with the auto_reply flag",
    db.prepare("SELECT auto_reply FROM inbound_messages WHERE gmail_id=?").get(r.gmailId).auto_reply === 1);
  ok("no conversation was marked Replied", !r.conversationId);

  // Header-free detection by phrasing alone.
  ok("phrase-only out-of-office is detected",
    replies.isAutoReply({ subject: "Out of Office", body: "I'm away until Monday" }) === true);
  ok("a normal reply is not flagged",
    replies.isAutoReply({ subject: "Re: hi", body: "Yes let's talk Tuesday" }) === false);
}

section("Out-of-office return dates schedule a follow-up");
{
  const now = Date.UTC(2026, 9, 13);
  ok("reads 'until 5 November'",
    replies.returnDate("away until 5 November", now) === Date.UTC(2026, 10, 5, 9),
    String(replies.returnDate("away until 5 November", now)));
  ok("reads 'back on March 14' and rolls to next year",
    replies.returnDate("back on March 14", now) === Date.UTC(2027, 2, 14, 9),
    String(replies.returnDate("back on March 14", now)));
  ok("reads an ISO date", replies.returnDate("returning 2026-11-20", now) === Date.parse("2026-11-20T09:00:00Z"));
  ok("returns null rather than guessing",
    replies.returnDate("I am away for a while", now) === null);
  ok("ignores a nonsense day", replies.returnDate("back on February 47", now) === null);

  // End to end: a follow-up job is queued for after they return. The date is
  // relative to today: a fixed date here turns the suite red once it passes.
  const runner = require("../sending/runner.js");
  const ct = mkContact("ooo2@club.example", "Away Two");
  const s = await sendTo(ct);
  const back = new Date(Date.now() + 20 * 86400000).toISOString().slice(0, 10);
  const r = replies.ingestOne(db, ORG, reply({
    from: "ooo2@club.example", threadId: s.threadId,
    headers: { "auto-submitted": "auto-replied" },
    subject: "Automatic reply",
    body: "Out of the office until " + back + ".", rawBody: "Out of the office until " + back + ".",
  }));
  ok("a return date was parsed", !!r.rescheduledTo, String(r.rescheduledTo));
  const job = db.prepare("SELECT * FROM jobs WHERE org_id=? AND kind='campaign.followup' ORDER BY created_at DESC LIMIT 1").get(ORG);
  ok("a follow-up job was queued", !!job);
  ok("it is scheduled after they return", job && job.run_at > r.rescheduledTo, job && (job.run_at - r.rescheduledTo));
  ok("it carries an idempotency key so a re-poll cannot duplicate it",
    job && /^ooo:/.test(job.idempotency_key), job && job.idempotency_key);
}

section("A positive reply becomes a hot conversation");
{
  const ct = mkContact("keen@club.example", "Keen Director");
  const s = await sendTo(ct);
  const r = replies.ingestOne(db, ORG, reply({
    from: "keen@club.example", threadId: s.threadId,
    body: "This is timely. Can you send pricing for a club of about 300 players?",
  }));
  ok("matched to the send", r.matchedVia === "thread" || r.matchedVia === "address", r.matchedVia);
  ok("an intent was assigned", !!r.intent, "intent=" + r.intent);
  ok("a conversation exists", !!r.conversationId);
  const conv = db.prepare("SELECT * FROM conversations WHERE id=?").get(r.conversationId);
  ok("the conversation is marked Replied", conv.status === "Replied", conv.status);
  ok("the inbound message is attached to it",
    db.prepare("SELECT COUNT(*) n FROM messages WHERE conversation_id=? AND direction='in'").get(r.conversationId).n === 1);
  // QA-16 (F2): the hot-alert check used to vanish if the classifier stopped
  // marking a pricing question hot, and the other branch was ok(..., true).
  ok("a pricing question is marked hot", r.hot === true, "hot=" + r.hot + " intent=" + r.intent);
  ok("a hot reply raises an alert",
    sending.openAlerts(db, ORG).some((a) => a.kind === "hot_reply"));
}

section("Matching — thread, then Message-ID, then address");
{
  const ct = mkContact("match@club.example", "Match");
  const s = await sendTo(ct);
  const row = db.prepare("SELECT provider_thread_id, rfc_message_id FROM sends WHERE id=?").get(s.id);
  // The dryrun transport returns no ids, so set them as a real send would.
  db.prepare("UPDATE sends SET provider_thread_id='thr_1', rfc_message_id='<abc@example.invalid>' WHERE id=?").run(s.id);

  const byThread = replies.matchSend(db, ORG, { threadId: "thr_1", from: "someone.else@elsewhere.test" });
  ok("thread id wins even when the address is unknown", byThread.via === "thread", byThread.via);

  const byMid = replies.matchSend(db, ORG, {
    threadId: null, inReplyTo: "<abc@example.invalid>", from: "someone.else@elsewhere.test" });
  ok("Message-ID matches when the thread is lost", byMid.via === "message-id", byMid.via);

  const byAddr = replies.matchSend(db, ORG, { threadId: null, from: "match@club.example" });
  ok("address is the last resort", byAddr.via === "address", byAddr.via);

  const unmatched = replies.matchSend(db, ORG, { threadId: null, from: "nobody@nowhere.test" });
  ok("an unknown reply matches nothing rather than guessing", unmatched.send === null);
}

section("Ingestion is idempotent");
{
  const ct = mkContact("dup@club.example", "Dup");
  await sendTo(ct);
  const r1 = replies.ingestOne(db, ORG, reply({ gmailId: "gm_fixed", from: "dup@club.example", body: "Interested, send pricing." }));
  const r2 = replies.ingestOne(db, ORG, reply({ gmailId: "gm_fixed", from: "dup@club.example", body: "Interested, send pricing." }));
  ok("the first ingest is processed", !r1.skipped, JSON.stringify(r1).slice(0, 80));
  ok("the second is skipped", r2.skipped === "already_ingested", JSON.stringify(r2));
  ok("only one row exists",
    db.prepare("SELECT COUNT(*) n FROM inbound_messages WHERE gmail_id=?").get("gm_fixed").n === 1);
  ok("the reply counter was not incremented twice",
    db.prepare("SELECT COUNT(*) n FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE c.contact_id=? AND m.direction='in'").get(ct).n === 1);
}

section("An unmatched reply is surfaced, not dropped");
{
  const r = replies.ingestOne(db, ORG, reply({
    from: "stranger@unknown.test", body: "Who is this?", subject: "Re: something" }));
  ok("recorded even with no matching send", !!r.id);
  ok("flagged as unmatched", r.unmatched === true);
  ok("an alert is raised so it is not lost",
    sending.openAlerts(db, ORG).some((a) => a.kind === "reply_unmatched"));
}

section("Gmail payload flattening");
{
  const b64 = (s) => Buffer.from(s, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_");
  const flat = replies.flatten({
    id: "gm_x", threadId: "thr_x", internalDate: "1760000000000", snippet: "snip",
    payload: {
      headers: [
        { name: "From", value: '"Jane Coach" <jane@club.example>' },
        { name: "Subject", value: "Re: Player records" },
        { name: "In-Reply-To", value: "<orig@example.invalid>" },
      ],
      mimeType: "multipart/alternative",
      parts: [
        { mimeType: "text/plain", body: { data: b64("Yes please.\n\nOn Mon someone wrote:\n> old") } },
        { mimeType: "text/html", body: { data: b64("<p>Yes please.</p>") } },
      ],
    },
  });
  ok("the address is extracted from the From header", flat.from === "jane@club.example", flat.from);
  ok("the display name is extracted", flat.fromName === "Jane Coach", flat.fromName);
  ok("text/plain is preferred over html", flat.body === "Yes please.", JSON.stringify(flat.body));
  ok("In-Reply-To is carried", flat.inReplyTo === "<orig@example.invalid>");
  ok("internalDate becomes a timestamp", flat.at === 1760000000000, String(flat.at));

  // html-only, which some clients send
  const htmlOnly = replies.flatten({
    id: "gm_y", threadId: "t", internalDate: "1", snippet: "s",
    payload: { headers: [{ name: "From", value: "a@b.test" }], mimeType: "text/html",
      body: { data: b64("<div>Hello&nbsp;there</div>") } },
  });
  ok("html-only bodies are stripped to text", htmlOnly.body === "Hello there", JSON.stringify(htmlOnly.body));
}

section("An opt-out is never lost to a failure after it was seen");
{
  // Make the suppression insert fail for a reason that is NOT "already
  // suppressed". The marker must roll back with it, so the next poll retries.
  const ct = mkContact("rollback@club.example", "Roll Back");
  await sendTo(ct);
  db.exec("CREATE TEMP TRIGGER t_fail_sup BEFORE INSERT ON suppressions BEGIN SELECT RAISE(ABORT, 'simulated disk error'); END;");
  const msg = reply({ gmailId: "gm_rollback", from: "rollback@club.example", body: "Please remove me from your list." });
  let err = null;
  try { replies.ingestOne(db, ORG, msg); } catch (e) { err = e; }
  db.exec("DROP TRIGGER t_fail_sup");
  ok("the failure is raised, not swallowed", !!err && /simulated disk error/.test(err.message), err && err.message);
  ok("the message is NOT marked ingested",
    db.prepare("SELECT COUNT(*) n FROM inbound_messages WHERE gmail_id='gm_rollback'").get().n === 0);
  ok("consent was not half-revoked",
    db.prepare("SELECT COUNT(*) n FROM consents WHERE contact_id=? AND revoked_at IS NOT NULL").get(ct).n === 0);

  const again = replies.ingestOne(db, ORG, msg);
  ok("the retry processes it", again.suppressed === true && !again.skipped, JSON.stringify(again));
  ok("and the person is now suppressed", (await sendTo(ct)).skip_reason === "suppressed");
}

section("An inbox failure cannot undo an opt-out");
{
  const ct = mkContact("inboxfail@club.example", "Inbox Fail");
  await sendTo(ct);
  db.exec("CREATE TEMP TRIGGER t_fail_msg BEFORE INSERT ON messages BEGIN SELECT RAISE(ABORT, 'simulated inbox error'); END;");
  let r = null, err = null;
  try {
    r = replies.ingestOne(db, ORG, reply({ gmailId: "gm_inboxfail", from: "inboxfail@club.example",
      body: "Unsubscribe me please." }));
  } catch (e) { err = e; }
  db.exec("DROP TRIGGER t_fail_msg");
  ok("ingestion does not throw", !err, err && err.message);
  ok("the opt-out was honoured", r && r.suppressed === true &&
    db.prepare("SELECT COUNT(*) n FROM suppressions WHERE org_id=? AND value='inboxfail@club.example'").get(ORG).n === 1);
  ok("the reply is stored for a person to read",
    db.prepare("SELECT COUNT(*) n FROM inbound_messages WHERE gmail_id='gm_inboxfail'").get().n === 1);
  ok("the inbox error is reported back", r && /simulated inbox error/.test(r.inboxError || ""), r && r.inboxError);
  ok("an alert tells a person",
    db.prepare("SELECT COUNT(*) n FROM alerts WHERE org_id=? AND kind='reply_ingest_partial'").get(ORG).n === 1);
  ok("the half-written conversation was rolled back",
    db.prepare("SELECT COUNT(*) n FROM conversations WHERE contact_id=?").get(ct).n === 0);
}

section("An opt-out suppresses the address we hold, whatever its letter case");
{
  // Contacts created outside the importer can keep mixed case; replies are
  // lowercased. Suppression matching compares exact strings.
  const ct = mkContact("Coach.Mixed@Club.Example", "Mixed Case");
  const s = await sendTo(ct);
  const row = db.prepare("SELECT provider_thread_id FROM sends WHERE id=?").get(s.id);
  const r = replies.ingestOne(db, ORG, reply({ gmailId: "gm_case", from: "coach.mixed@club.example",
    threadId: row && row.provider_thread_id, body: "Please take me off your list." }));
  ok("the reply was matched to the send", !r.unmatched, JSON.stringify(r));
  ok("the stored address is suppressed exactly as held",
    db.prepare("SELECT COUNT(*) n FROM suppressions WHERE org_id=? AND value='Coach.Mixed@Club.Example'").get(ORG).n === 1);
  // Fresh consent (say, a re-import) must not make them emailable again.
  db.prepare("INSERT INTO consents (id,contact_id,org_id,brand_id,basis,source_url,evidence_ref,role_relevance,anti_solicitation_checked,captured_at,captured_by,expires_at,created_at) VALUES (?,?,?,'drdsports','implied_publication','https://club.example/staff','e.png','pitch',1,?,'test',NULL,?)")
    .run(id("cs"), ct, ORG, Date.now(), Date.now());
  ok("new consent does not override the opt-out", (await sendTo(ct)).skip_reason === "suppressed",
    (await sendTo(ct)).skip_reason);
}

section("Polling: one bad message does not stop the rest, and is not lost");
{
  const realRequest = https.request;
  const b64u = (t) => Buffer.from(t, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const message = (mid, from, body) => ({ id: mid, threadId: "t_" + mid, internalDate: String(Date.now()),
    payload: { mimeType: "text/plain", headers: [{ name: "From", value: from }, { name: "Subject", value: "Re: hi" }],
      body: { data: b64u(body) } } });
  const ctA = mkContact("polla@club.example", "Poll A");
  const ctC = mkContact("pollc@club.example", "Poll C");
  await sendTo(ctA); await sendTo(ctC);
  https.request = (opts, onRes) => {
    const req = new (require("events").EventEmitter)();
    req.write = () => {}; req.destroy = (e) => req.emit("error", e);
    req.end = () => setTimeout(() => {
      let status = 200, json;
      if (opts.host === "oauth2.googleapis.com") json = { access_token: "at", expires_in: 3600 };
      else if (/\/messages\?/.test(opts.path)) json = { messages: [{ id: "gp_a" }, { id: "gp_b" }, { id: "gp_c" }] };
      else if (/gp_a/.test(opts.path)) json = message("gp_a", "Poll A <polla@club.example>", "Remove me from your list.");
      else if (/gp_b/.test(opts.path)) { status = 500; json = { error: { message: "backend error" } }; }
      else json = message("gp_c", "Poll C <pollc@club.example>", "Please unsubscribe me.");
      const res = new (require("events").EventEmitter)();
      res.statusCode = status; onRes(res);
      res.emit("data", Buffer.from(JSON.stringify(json))); res.emit("end");
    }, 1);
    return req;
  };
  const saved = { id: process.env.GOOGLE_CLIENT_ID, sec: process.env.GOOGLE_CLIENT_SECRET, rt: process.env.GMAIL_REFRESH_TEST_POLL };
  process.env.GOOGLE_CLIENT_ID = "cid"; process.env.GOOGLE_CLIENT_SECRET = "csec"; process.env.GMAIL_REFRESH_TEST_POLL = "rt-poll";
  // gp_c will fail to ingest; gp_a must still be processed.
  db.exec("CREATE TEMP TRIGGER t_fail_c BEFORE INSERT ON inbound_messages WHEN NEW.gmail_id='gp_c' BEGIN SELECT RAISE(ABORT, 'simulated ingest error'); END;");
  let out = null, err = null;
  try { out = await replies.poll(db, ORG, { credentialEnv: "GMAIL_REFRESH_TEST_POLL" }); } catch (e) { err = e; }
  db.exec("DROP TRIGGER t_fail_c");
  ok("the poll completes", !err, err && err.message);
  ok("the good message was ingested and its opt-out honoured", out && out.ingested === 1 &&
    (await sendTo(ctA)).skip_reason === "suppressed", JSON.stringify(out && out.results));
  ok("both failures are reported, by stage", out && out.failed === 2 &&
    out.problems.some((p) => p.gmailId === "gp_b" && p.stage === "fetch") &&
    out.problems.some((p) => p.gmailId === "gp_c" && p.stage === "ingest"), JSON.stringify(out && out.problems));
  ok("a critical alert is raised",
    db.prepare("SELECT COUNT(*) n FROM alerts WHERE org_id=? AND kind='reply_ingest_failed' AND severity='critical'").get(ORG).n === 1);
  ok("the failed ones are not marked, so they are retried",
    db.prepare("SELECT COUNT(*) n FROM inbound_messages WHERE gmail_id IN ('gp_b','gp_c')").get().n === 0);
  const retry = await replies.poll(db, ORG, { credentialEnv: "GMAIL_REFRESH_TEST_POLL" });
  ok("on the next poll the ingest failure succeeds", retry.ingested === 1 &&
    (await sendTo(ctC)).skip_reason === "suppressed", JSON.stringify(retry.problems));
  https.request = realRequest;
  if (saved.id) process.env.GOOGLE_CLIENT_ID = saved.id; else delete process.env.GOOGLE_CLIENT_ID;
  if (saved.sec) process.env.GOOGLE_CLIENT_SECRET = saved.sec; else delete process.env.GOOGLE_CLIENT_SECRET;
  delete process.env.GMAIL_REFRESH_TEST_POLL;
}

section("Reply polling is scheduled, one job per Gmail mailbox");
{
  const runner = require("../sending/runner.js");
  replies.registerJobs(runner);
  const ORG2 = "org_poll";
  db.prepare("INSERT INTO organizations (id,name,plan,credits_included,credits_used,autopilot,created_at) VALUES (?,?,'Growth',5000,0,1,?)")
    .run(ORG2, "Poll Org", Date.now());
  const mkBox = (provider, status, cred) => {
    const m = id("mb");
    db.prepare("INSERT INTO mailboxes (id,org_id,address,provider,credential_env,daily_cap,min_gap_seconds,timezone,status,created_at) VALUES (?,?,?,?,?,500,0,'UTC',?,?)")
      .run(m, ORG2, m + "@poll.example", provider, cred || null, status, Date.now());
    return m;
  };
  const gDraft = mkBox("gmail-draft", "Active", "GMAIL_REFRESH_TEST_MB");
  const gPaused = mkBox("gmail-send", "Paused", "GMAIL_REFRESH_TEST_MB");
  mkBox("gmail-send", "Disabled");
  mkBox("dryrun", "Active");
  const pollJobs = () => db.prepare("SELECT * FROM jobs WHERE org_id=? AND kind='replies.poll'").all(ORG2);

  const first = replies.ensurePolling(db, runner, { orgId: ORG2 });
  ok("one poll per Gmail mailbox that is not disabled", first.length === 2 && pollJobs().length === 2,
    JSON.stringify(first));
  ok("a paused mailbox is still read (opt-outs must be honoured)", pollJobs().some((j) => j.payload_json.includes(gPaused)));
  ok("the jobs recur, no faster than once a minute", pollJobs().every((j) => j.repeat_every_ms >= 60000),
    pollJobs().map((j) => j.repeat_every_ms).join(","));
  ok("the payload is only the mailbox id", pollJobs().every((j) => Object.keys(JSON.parse(j.payload_json)).join() === "mailboxId"));
  replies.ensurePolling(db, runner, { orgId: ORG2 });
  ok("running it again creates no duplicates", pollJobs().length === 2);

  const draftJob = pollJobs().find((j) => j.payload_json.includes(gDraft));
  db.prepare("UPDATE jobs SET state='DEAD', error='credentials not configured' WHERE id=?").run(draftJob.id);
  const again = replies.ensurePolling(db, runner, { orgId: ORG2 });
  ok("a DEAD poll is revived (restart or mailbox change is when config gets fixed)",
    db.prepare("SELECT state FROM jobs WHERE id=?").get(draftJob.id).state === "QUEUED" &&
    again.some((r) => r.revived), JSON.stringify(again));

  // Roadmap item 21 (IND-14): a poll job enqueued once without a repeat ends
  // DONE and squats the idempotency key, so ensurePolling reported it as
  // scheduled and the mailbox was never read again.
  db.prepare("UPDATE jobs SET state='DONE', repeat_every_ms=NULL, lease_until=NULL WHERE id=?").run(draftJob.id);
  const third = replies.ensurePolling(db, runner, { orgId: ORG2 });
  const revivedRow = db.prepare("SELECT state, repeat_every_ms, run_at FROM jobs WHERE id=?").get(draftJob.id);
  ok("a DONE poll is queued again", revivedRow.state === "QUEUED" && revivedRow.run_at <= Date.now() &&
    third.some((r) => r.jobId === draftJob.id && r.revived), JSON.stringify([revivedRow, third]));
  ok("and it recurs from now on", revivedRow.repeat_every_ms >= 60000, String(revivedRow.repeat_every_ms));
  const pausedJob = pollJobs().find((j) => j.payload_json.includes(gPaused));
  db.prepare("UPDATE jobs SET repeat_every_ms=NULL WHERE id=?").run(pausedJob.id);
  replies.ensurePolling(db, runner, { orgId: ORG2 });
  const fixedRow = db.prepare("SELECT state, repeat_every_ms FROM jobs WHERE id=?").get(pausedJob.id);
  ok("a queued poll with no repeat is made to recur", fixedRow.state === pausedJob.state && fixedRow.repeat_every_ms >= 60000,
    JSON.stringify(fixedRow));
  ok("still one poll job per mailbox", pollJobs().length === 2);

  // The job uses the mailbox's own credential, whatever the payload says.
  const realRequest = https.request;
  const tokenBodies = [];
  https.request = (opts, onRes) => {
    const req = new (require("events").EventEmitter)();
    let body = "";
    req.write = (c) => { body += c; }; req.destroy = (e) => req.emit("error", e);
    req.end = () => setTimeout(() => {
      if (opts.host === "oauth2.googleapis.com") tokenBodies.push(body);
      const json = opts.host === "oauth2.googleapis.com" ? { access_token: "at-poll", expires_in: 3600 } : { messages: [] };
      const res = new (require("events").EventEmitter)();
      res.statusCode = 200; onRes(res);
      res.emit("data", Buffer.from(JSON.stringify(json))); res.emit("end");
    }, 1);
    return req;
  };
  const saved = { id: process.env.GOOGLE_CLIENT_ID, sec: process.env.GOOGLE_CLIENT_SECRET };
  process.env.GOOGLE_CLIENT_ID = "cid"; process.env.GOOGLE_CLIENT_SECRET = "csec";
  process.env.GMAIL_REFRESH_TEST_MB = "rt-mailbox-own";
  process.env.DRD_TEST_SECRET_VAR = "a-secret-that-must-not-leave";
  db.prepare("UPDATE jobs SET run_at=? WHERE id=?").run(Date.now() - 1, draftJob.id);
  db.prepare("UPDATE jobs SET payload_json=? WHERE id=?")
    .run(JSON.stringify({ mailboxId: gDraft, credentialEnv: "DRD_TEST_SECRET_VAR" }), draftJob.id);
  const ran = await runner.drain(db, { batchSize: 50 });
  https.request = realRequest;
  const mine = ran.results.find((r) => r.id === draftJob.id);
  ok("the scheduled poll ran and re-armed", mine && mine.state === "QUEUED" && mine.repeated === true, JSON.stringify(mine));
  ok("it used the mailbox's credential_env", tokenBodies.some((b) => /refresh_token=rt-mailbox-own/.test(b)),
    tokenBodies.join(" | "));
  ok("a credentialEnv in the payload is ignored, so no other variable is read and sent to Google",
    !tokenBodies.some((b) => /a-secret-that-must-not-leave/.test(b)));
  // The real attack sends no mailbox at all, only a variable name.
  https.request = (opts, onRes) => {
    const req = new (require("events").EventEmitter)();
    let body = "";
    req.write = (c) => { body += c; }; req.destroy = (e) => req.emit("error", e);
    req.end = () => setTimeout(() => {
      if (opts.host === "oauth2.googleapis.com") tokenBodies.push(body);
      const res = new (require("events").EventEmitter)();
      res.statusCode = 200; onRes(res);
      res.emit("data", Buffer.from(JSON.stringify(opts.host === "oauth2.googleapis.com" ? { access_token: "x", expires_in: 3600 } : { messages: [] })));
      res.emit("end");
    }, 1);
    return req;
  };
  const savedDefault = process.env.GMAIL_REFRESH_TOKEN;
  delete process.env.GMAIL_REFRESH_TOKEN;
  const inj = runner.enqueue(db, ORG2, "replies.poll", { credentialEnv: "DRD_TEST_SECRET_VAR" }, {});
  const injRun = await runner.drain(db, { batchSize: 50 });
  https.request = realRequest;
  if (savedDefault) process.env.GMAIL_REFRESH_TOKEN = savedDefault;
  const injRes = injRun.results.find((r) => r.id === inj.id);
  ok("a job carrying only a credentialEnv never reads that variable",
    !tokenBodies.some((b) => /a-secret-that-must-not-leave/.test(b)) &&
    injRes && injRes.state === "DEAD" && /GMAIL_REFRESH_TOKEN/.test(injRes.error || ""), JSON.stringify(injRes));
  delete process.env.GMAIL_REFRESH_TEST_MB; delete process.env.DRD_TEST_SECRET_VAR;
  if (saved.id) process.env.GOOGLE_CLIENT_ID = saved.id; else delete process.env.GOOGLE_CLIENT_ID;
  if (saved.sec) process.env.GOOGLE_CLIENT_SECRET = saved.sec; else delete process.env.GOOGLE_CLIENT_SECRET;

  const safe = replies.safePollOptions({ mailboxId: "mb_x", credentialEnv: "PATH", max: 1e9, query: "in:inbox" });
  ok("HTTP and job inputs are reduced to mailbox, query and a bounded size",
    !("credentialEnv" in safe) && safe.max === 100 && safe.mailboxId === "mb_x" && safe.query === "in:inbox",
    JSON.stringify(safe));

  const disabled = db.prepare("SELECT id FROM mailboxes WHERE org_id=? AND status='Disabled'").get(ORG2).id;
  const h = runner.handlers.get("replies.poll");
  const skipped = await h({ mailboxId: disabled }, { db, orgId: ORG2 });
  ok("a disabled mailbox is not read", skipped && skipped.skipped === "mailbox_not_polled", JSON.stringify(skipped));
}

section("Hot replies are flagged: intent names match the classifier (ARCH-3)");
{
  // replies.js looked for MeetingRequest / PricingRequest / InfoRequest, but
  // the classifier emits "Meeting Request", "Pricing", "Question". So a prospect
  // asking for a meeting or a price was never flagged hot and raised no alert.
  const cases = [
    ["meeting@hot.example", "Let's talk. What times are you free next week?", "Meeting Request", true],
    ["pricing@hot.example", "How much does it cost for a club our size?", "Pricing", true],
    ["interest@hot.example", "Interested, tell me more.", "Interested", true],
    ["colleague@hot.example", "I'll forward this to my colleague who handles it.", "Referral", false],
  ];
  for (const [email, body, intent, hot] of cases) {
    const ct = mkContact(email, "Hot Lead");
    await sendTo(ct);
    const r = replies.ingestOne(db, ORG, reply({ gmailId: "gm_hot_" + email, from: email, body }));
    ok("\"" + body.slice(0, 32) + "...\" is " + intent + (hot ? ", hot" : ", not hot"),
      r.intent === intent && r.hot === hot, JSON.stringify({ intent: r.intent, hot: r.hot }));
    const conv = r.conversationId && db.prepare("SELECT hot FROM conversations WHERE id=?").get(r.conversationId);
    ok("  and the conversation is marked " + (hot ? "hot" : "not hot"), !!conv && conv.hot === (hot ? 1 : 0));
  }
  ok("a hot reply raises a hot_reply alert for a person",
    db.prepare("SELECT COUNT(*) n FROM alerts WHERE org_id=? AND kind='hot_reply'").get(ORG).n >= 3);
  ok("legacy names are mapped onto the classifier's", replies.canonicalIntent("MeetingRequest") === "Meeting Request" &&
    replies.canonicalIntent("PricingRequest") === "Pricing" && replies.canonicalIntent("InfoRequest") === "Question" &&
    replies.canonicalIntent("DoNotContact") === "Unsubscribe" && replies.canonicalIntent("Interested") === "Interested");
}

section("Polling reads every page, and replies filed under Promotions (BE-15)");
{
  // Only the first 50 messages were read, and the query excluded the
  // Promotions tab, where Gmail files some replies. An opt-out on page 2 was
  // never seen.
  const realRequest = https.request;
  const b64u = (t) => Buffer.from(t, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const msg = (mid, from, body) => ({ id: mid, threadId: "t_" + mid, internalDate: String(Date.now()),
    payload: { mimeType: "text/plain", headers: [{ name: "From", value: from }, { name: "Subject", value: "Re: hi" }], body: { data: b64u(body) } } });
  const lists = [];
  https.request = (opts, onRes) => {
    const req = new (require("events").EventEmitter)();
    req.write = () => {}; req.destroy = (e) => req.emit("error", e);
    req.end = () => setTimeout(() => {
      let json;
      if (opts.host === "oauth2.googleapis.com") json = { access_token: "at-pages", expires_in: 3600 };
      else if (/\/messages\?/.test(opts.path)) {
        lists.push(decodeURIComponent(opts.path));
        json = /pageToken=p2/.test(opts.path) ? { messages: [{ id: "pg_3" }] } : { messages: [{ id: "pg_1" }, { id: "pg_2" }], nextPageToken: "p2" };
      } else {
        const mid = /messages\/([\w]+)/.exec(opts.path)[1];
        json = msg(mid, "Page Person <page" + mid + "@club.example>", mid === "pg_3" ? "Please unsubscribe me." : "Thanks, noted.");
      }
      const res = new (require("events").EventEmitter)(); res.statusCode = 200; onRes(res);
      res.emit("data", Buffer.from(JSON.stringify(json))); res.emit("end");
    }, 1);
    return req;
  };
  const ctP = mkContact("pagepg_3@club.example", "Page Three");
  await sendTo(ctP);
  const saved = { id: process.env.GOOGLE_CLIENT_ID, sec: process.env.GOOGLE_CLIENT_SECRET };
  process.env.GOOGLE_CLIENT_ID = "cid"; process.env.GOOGLE_CLIENT_SECRET = "csec"; process.env.GMAIL_REFRESH_TEST_PAGES = "rt-pages";
  let out = null, err = null;
  try { out = await replies.poll(db, ORG, { credentialEnv: "GMAIL_REFRESH_TEST_PAGES" }); } catch (e) { err = e; }
  https.request = realRequest;
  delete process.env.GMAIL_REFRESH_TEST_PAGES;
  if (saved.id) process.env.GOOGLE_CLIENT_ID = saved.id; else delete process.env.GOOGLE_CLIENT_ID;
  if (saved.sec) process.env.GOOGLE_CLIENT_SECRET = saved.sec; else delete process.env.GOOGLE_CLIENT_SECRET;
  ok("the poll completes", !err, err && err.message);
  ok("it followed the second page", lists.length === 2 && /pageToken=p2/.test(lists[1]), lists.join(" | "));
  ok("all three messages were read", out && out.scanned === 3 && out.ingested === 3, JSON.stringify(out && { scanned: out.scanned, ingested: out.ingested }));
  ok("the opt-out on page 2 was honoured", (await sendTo(ctP)).skip_reason === "suppressed");
  ok("the query no longer excludes Promotions", lists.length && !/-category:promotions/.test(lists[0]) && /-in:sent/.test(lists[0]), lists[0]);
}

section("Polling without credentials fails permanently, not forever");
{
  const saved = process.env.GOOGLE_CLIENT_ID;
  delete process.env.GOOGLE_CLIENT_ID;
  let err = null;
  try { await replies.poll(db, ORG, { credentialEnv: "GMAIL_REFRESH_NOT_SET_XYZ" }); } catch (e) { err = e; }
  ok("it throws", !!err);
  ok("the error is marked permanent so the runner does not retry forever",
    err && err.permanent === true, err && String(err.permanent));
  ok("the message names the missing variable", err && /GMAIL_REFRESH_NOT_SET_XYZ/.test(err.message), err && err.message);
  if (saved) process.env.GOOGLE_CLIENT_ID = saved;
}

  console.log("\n" + "=".repeat(60));
  if (fail === 0) {
    console.log("\x1b[1m\x1b[32m" + pass + " passed, 0 failed\x1b[0m");
    console.log("\nOpt-outs in prose suppress at once, auto-replies do not count as");
    console.log("replies, quoted text never reaches the classifier, and re-polling");
    console.log("cannot double-count. The Gmail fetch itself is untested here.");
  } else {
    console.log("\x1b[1m\x1b[31m" + pass + " passed, " + fail + " FAILED\x1b[0m");
    failures.forEach((f) => console.log("  - " + f));
  }
  console.log("=".repeat(60));
  db.close();
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
  finish(fail === 0 ? 0 : 1);
})();
