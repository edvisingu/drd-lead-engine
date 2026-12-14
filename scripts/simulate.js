#!/usr/bin/env node
/* End-to-end simulation of one campaign, run against the real server modules
 * (send gate, sequences, job runner, reply ingestion, unsubscribe) on a
 * throwaway database under tmp/.
 *
 *   npm run simulate                 # readable report
 *   npm run simulate -- --json out.json   # also write the full trace
 *
 * Nothing leaves the process. The only transport is "sim-draft", which records
 * the exact message the gate hands it and answers like Gmail draft mode. No
 * Gmail, Calendar or AI call is made, whatever is in the environment.
 * Arming is a direct switch here; in production it needs readiness to pass.
 */
"use strict";
const fs = require("fs");
const path = require("path");
const REPO = path.resolve(__dirname, "..");
const jsonAt = process.argv.indexOf("--json");
const OUT = jsonAt > -1 ? process.argv[jsonAt + 1] : null;
const S = (m) => require(path.join(REPO, "server", m));

const { open, id } = S("data/db.js");
const seqs = S("sending/sequences.js");
const runner = S("sending/runner.js");
const sending = S("sending/sending.js");
const replies = S("intel/replies.js");

process.env.DRD_PUBLIC_URL = "https://leads.example.invalid";
const dbFile = path.join(REPO, "tmp", "simulation-" + Date.now() + ".db");
fs.mkdirSync(path.dirname(dbFile), { recursive: true });
const db = open(dbFile);
const ORG = "org_sim";
const T0 = Date.now();

// ---------------------------------------------------------------- recording
const trace = { generatedAt: new Date().toISOString(), dbFile: path.relative(REPO, dbFile), events: [], wire: [] };
let clockOffsetH = 0;
const ev = (phase, title, detail, data) =>
  trace.events.push({ n: trace.events.length + 1, phase, simHour: clockOffsetH, title, detail, data: data || null });

sending.registerTransport("sim-draft", {
  send: (msg) => {
    const n = trace.wire.length + 1;
    trace.wire.push({ n, simHour: clockOffsetH, from: msg.from, to: msg.to, toName: msg.toName,
      subject: msg.subject, body: msg.body, headers: msg.headers });
    return { ok: true, draft: true, id: "draft_" + n, threadId: "thr_" + msg.to.split("@")[0] };
  },
});

// ---------------------------------------------------------------- the world
const now = Date.now();
db.prepare("INSERT INTO organizations (id,name,plan,credits_included,credits_used,autopilot,created_at,send_armed,legal_name,mailing_address,contact_email) VALUES (?,?,'Growth',5000,0,1,?,0,?,?,?)")
  .run(ORG, "DRD Sports (simulation)", now, "Dr. D Sports Inc.", "100 King St W, Toronto ON", "hello@drdsports.example");
db.prepare("INSERT INTO projects (id,org_id,name,autopilot,created_at) VALUES ('prj_sim',?,'Ontario clubs',1,?)").run(ORG, now);
db.prepare("INSERT INTO mailboxes (id,org_id,address,provider,daily_cap,min_gap_seconds,timezone,status,created_at) VALUES ('mb_sim',?,?,'sim-draft',40,0,'America/Toronto','Active',?)")
  .run(ORG, "outreach@drdsports.example", now);

const SEQ = [
  { step: 1, subject: "{{company}} player records",
    body: "Hi {{first_name}},\n\nI work with youth clubs around {{city}} on keeping player records and registrations in one place. Would a 15-minute call be useful for {{company}}?\n\nDr. D" },
  { step: 2, delayHours: 72, subject: "Re: {{company}} player records",
    body: "Hi {{first_name}}, a short follow-up in case this got buried. Happy to send a one-page overview instead.\n\nDr. D" },
];
const ALWAYS = JSON.stringify({ days: [0, 1, 2, 3, 4, 5, 6], startHour: 0, endHour: 24 });
const CID = "cmp_sim";
db.prepare("INSERT INTO campaigns (id,project_id,name,goal,tone,status,autopilot,budget,sequence_json,created_at,brand_id,send_window_json) VALUES (?,'prj_sim',?,?,?,'Active',0,0,?,?,'drdsports',?)")
  .run(CID, "Ontario soccer clubs: autumn", "Book a call", "direct", JSON.stringify(SEQ), now, ALWAYS);

function contact(key, name, email, company, city, o) {
  o = o || {};
  const co = id("co"), ct = id("ct");
  db.prepare("INSERT INTO companies (id,name,domain,industry,sub,city,region,country,size,origin) VALUES (?,?,?,?,?,?,?,?,?,?)")
    .run(co, company, email.split("@")[1], "Sports Club", "Soccer Club", city, "Ontario", "Canada", 80, o.demo ? "demo" : "import");
  db.prepare("INSERT INTO contacts (id,company_id,name,title,email,origin) VALUES (?,?,?,?,?,?)")
    .run(ct, co, name, "Club Director", email, o.demo ? "demo" : "import");
  if (o.consent !== false) {
    db.prepare("INSERT INTO consents (id,contact_id,org_id,brand_id,basis,source_url,evidence_ref,role_relevance,anti_solicitation_checked,captured_at,captured_by,expires_at,created_at) VALUES (?,?,?,'drdsports','implied_publication',?,?,?,1,?,?,NULL,?)")
      .run(id("cs"), ct, ORG, "https://" + email.split("@")[1] + "/staff", "evidence/" + key + ".png", "Publishes director email on club staff page", now, "operator", now);
  }
  return { key, id: ct, name, email, company, city, consent: o.consent !== false, demo: !!o.demo };
}
const people = [
  contact("jane",   "Jane Okafor",   "jane@northgatesc.example",  "Northgate SC",        "Oshawa"),
  contact("sam",    "Sam Patel",     "sam@lakeshoreyouth.example", "Lakeshore Youth FC",  "Mississauga"),
  contact("riley",  "Riley Chen",    "riley@valleyunited.example", "Valley United",       "Guelph"),
  contact("alex",   "Alex Moreau",   "alex@rivercityfc.example",   "River City FC",       "Ottawa"),
  contact("casey",  "Casey Brooks",  "casey@harbourkickers.example","Harbour Kickers",    "Hamilton"),
  contact("morgan", "Morgan Lee",    "morgan@eastendsoccer.example","East End Soccer",    "Toronto", { consent: false }),
  contact("demo",   "Demo Person",   "demo@sample-club.example",   "Sample Club (demo)",  "Nowhere", { demo: true }),
];
const P = Object.fromEntries(people.map((p) => [p.key, p]));
trace.people = people;
trace.sequence = SEQ;
ev("setup", "Throwaway world created",
  "One organisation, one campaign with a 2-step sequence, one mailbox in draft mode, 7 contacts. Sending starts DISARMED.",
  { org: "DRD Sports (simulation)", mailbox: "outreach@drdsports.example (draft mode, 40/day cap)", campaign: "Ontario soccer clubs: autumn" });

seqs.registerJobs(runner);
const shift = (hours) => {
  // Move the world forward: every queued job becomes due `hours` sooner.
  clockOffsetH += hours;
  db.prepare("UPDATE jobs SET run_at = run_at - ? WHERE state='QUEUED'").run(hours * 3600000);
};
const lead = (p) => db.prepare("SELECT status,step,exit_reason FROM campaign_leads WHERE campaign_id=? AND contact_id=?").get(CID, p.id) || null;
const leadTable = () => people.map((p) => ({ key: p.key, name: p.name, lead: lead(p),
  suppressed: !!db.prepare("SELECT 1 FROM suppressions WHERE org_id=? AND lower(value)=lower(?)").get(ORG, p.email) }));

(async () => {
  // 1. Gate while disarmed
  const pre = sending.canSend(db, ORG, P.jane.id, CID, Date.now(), "drdsports");
  ev("gate", "The gate refuses while disarmed",
    "Before anyone arms sending, the single send gate refuses every contact, consented or not.",
    { canSend: { allow: pre.allow, reason: pre.reason, detail: pre.detail } });

  // 2. Enrolment screening
  const en = seqs.enrol(db, ORG, CID, people.map((p) => p.id));
  ev("enrol", "Enrolment screens every contact",
    en.enrolled + " of " + people.length + " contacts enrolled. Contacts with no consent record or demo origin are refused up front, before any message exists.",
    { enrolled: en.enrolled, rejectedByReason: en.rejectedByReason });

  // 3. Arm (in production: POST /v1/readiness/arm, which refuses until readiness is green)
  db.prepare("UPDATE organizations SET send_armed=1 WHERE id=?").run(ORG);
  ev("arm", "Owner arms sending",
    "In production this is POST /v1/readiness/arm, which refuses unless every blocking readiness check is green (sender identity, DNS, mailbox, legal + CPA clearance). The simulation flips the switch directly.", null);

  // 4. Step 1
  const r1 = await runner.drain(db, { batchSize: 20 });
  ev("step1", "Runner executes step 1",
    "Each enrolled lead's step-1 job runs through sequences.runStep → sending.send. Every message gets the legal footer and a one-click unsubscribe link, then lands as a Gmail draft (nothing delivered).",
    { jobs: r1.claimed, drafts: trace.wire.length, wireRange: [1, trace.wire.length], leads: leadTable() });

  // 5. Duplicate attempt
  const wireBefore = trace.wire.length;
  runner.enqueue(db, ORG, "sequence.step", { campaignId: CID, contactId: P.sam.id, step: 1 }, { idempotencyKey: "manual-retry-" + Date.now() });
  const dup = await runner.drain(db, { batchSize: 5 });
  const dupResult = dup.results[0] && dup.results[0].result;
  ev("guard", "Someone queues step 1 for Sam again",
    "A manual retry with a fresh idempotency key slips past the queue's own dedupe. The step guard sees the existing DRAFTED row and refuses; the transport is not called.",
    { outcome: dupResult, wireCallsBefore: wireBefore, wireCallsAfter: trace.wire.length,
      sendsForSamStep1: db.prepare("SELECT state,skip_reason FROM sends WHERE campaign_id=? AND contact_id=? AND step=1").all(CID, P.sam.id) });

  // 6. Replies arrive (hour 26)
  shift(26);
  const inbound = [
    { p: P.jane,  body: "Yes, this is timely. Can we book a call next Tuesday afternoon?", subject: "Re: Northgate SC player records" },
    { p: P.riley, body: "Please remove my address from your list.", subject: "Re: Valley United player records" },
    { p: P.alex,  body: "I am out of the office until Monday with limited access to email.", subject: "Automatic reply: River City FC player records", headers: { "auto-submitted": "auto-replied" } },
  ];
  for (const m of inbound) {
    const r = replies.ingestOne(db, ORG, {
      gmailId: "gm_" + m.p.key, threadId: "thr_" + m.p.email.split("@")[0], headers: m.headers || {},
      from: m.p.email, fromName: m.p.name, subject: m.subject, at: Date.now(), body: m.body, rawBody: m.body,
    });
    const row = db.prepare("SELECT * FROM inbound_messages WHERE gmail_id=?").get("gm_" + m.p.key) || {};
    ev("reply", m.p.name + " replies",
      "“" + m.body + "”",
      { result: r, intent: row.intent || null, hot: !!(r && r.hot), optOut: !!row.opt_out,
        autoReply: !!(m.headers && m.headers["auto-submitted"]), suppressed: !!db.prepare("SELECT 1 FROM suppressions WHERE org_id=? AND lower(value)=lower(?)").get(ORG, m.p.email) });
  }

  // 7. One-click unsubscribe from Casey (hour 40)
  shift(14);
  const tok = sending.unsubToken(db, ORG, P.casey.id);
  const u = sending.unsubscribe(db, ORG, tok);
  ev("unsub", "Casey clicks one-click unsubscribe",
    "Their mail client POSTs to the List-Unsubscribe URL (RFC 8058). The suppression is org-wide and immediate.",
    { result: u, suppressed: !!db.prepare("SELECT 1 FROM suppressions WHERE org_id=? AND lower(value)=lower(?)").get(ORG, P.casey.email) });

  // 8. Step 2 due (hour 72)
  shift(32);
  const w2 = trace.wire.length;
  const r2 = await runner.drain(db, { batchSize: 20 });
  r2.results.forEach(() => {});
  ev("step2", "72 hours later: step 2 is due",
    "Only leads with no reply and no opt-out get the follow-up. Jane (replied), Riley (opted out by reply) and Casey (one-click) are stopped; Alex's out-of-office does not count as a reply.",
    { jobs: r2.claimed, newDrafts: trace.wire.length - w2, wireRange: [w2 + 1, trace.wire.length],
      outcomes: r2.results.map((x) => x.result && (x.result.outcome || x.result.reason || x.result.state || x.result)).filter(Boolean),
      leads: leadTable() });

  // 9. Final state
  const sends = db.prepare("SELECT s.step, c.name, s.state, s.skip_reason FROM sends s JOIN contacts c ON c.id=s.contact_id WHERE s.campaign_id=? ORDER BY s.queued_at, c.name").all(CID);
  trace.final = {
    leads: leadTable(),
    sends,
    counts: seqs.sendCounts(db, CID),
    suppressions: db.prepare("SELECT type, value, reason FROM suppressions WHERE org_id=?").all(ORG),
    alerts: db.prepare("SELECT kind, severity, subject FROM alerts WHERE org_id=?").all(ORG),
    hot: db.prepare("SELECT c.name, v.intent FROM conversations v LEFT JOIN contacts c ON c.id=v.contact_id WHERE v.hot=1").all(),
    networkCalls: 0,
  };
  ev("done", "Simulation complete",
    trace.wire.length + " drafts were produced, all captured in memory. Zero network calls, zero real mail.", null);
  if (OUT) fs.writeFileSync(OUT, JSON.stringify(trace, null, 2));
  report(trace);
})().catch((e) => { console.error(e); process.exit(1); });

function report(t) {
  const out = (s) => process.stdout.write(s + "\n");
  out("\nDRD Lead Engine: simulated campaign (nothing is sent)\n");
  for (const e of t.events) {
    out("[+" + String(e.simHour).padStart(2, "0") + "h] " + e.title);
    out("       " + e.detail);
    const d = e.data || {};
    if (d.canSend) out("       gate says: " + d.canSend.reason);
    if (d.rejectedByReason) out("       enrolled " + d.enrolled + ", refused: " + JSON.stringify(d.rejectedByReason));
    if (d.outcome) out("       decision: " + d.outcome.decision + ", transport calls " + d.wireCallsBefore + " -> " + d.wireCallsAfter);
    if (d.result && e.phase === "reply") out("       intent: " + (d.intent || "none (auto-reply)") + ", hot: " + d.hot + ", opt-out: " + d.optOut + ", suppressed: " + d.suppressed);
    if (e.phase === "unsub") out("       suppressed: " + d.suppressed);
  }
  out("\nFinal lead states:");
  for (const l of t.final.leads) out("  " + l.name.padEnd(14) + (l.lead ? l.lead.status + (l.lead.exit_reason ? " (" + l.lead.exit_reason + ")" : "") : "not enrolled") + (l.suppressed ? ", suppressed" : ""));
  out("\nCampaign numbers: delivered " + t.final.counts.sent + ", drafted " + t.final.counts.drafted + ", failed " + t.final.counts.failed);
  out("Hot replies: " + t.final.hot.map((h) => h.name).join(", "));
  out("Suppressed: " + t.final.suppressions.map((s) => s.value).join(", "));
  out("\nFirst draft, exactly as the gate produced it:\n");
  const w = t.wire[0];
  out("  To: " + w.toName + " <" + w.to + ">\n  Subject: " + w.subject);
  for (const [k, v] of Object.entries(w.headers)) out("  " + k + ": " + v);
  out("\n" + w.body.split("\n").map((x) => "  | " + x).join("\n"));
  out("\nDatabase kept at " + t.dbFile + " (delete it whenever you like).\n");
}
