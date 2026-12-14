/* Cross-process race: several OS processes drain the same SQLite database at once.
 *   npm run audit:race            (10 trials x 8 worker processes)
 * Internally: race.js setup <db> | worker <db> <wireLog> <n> | check <db> <wireLog>
 * The transport appends each message to wireLog and reports it delivered. Nothing leaves the machine. */
"use strict";
/* eslint-disable no-use-before-define */
const fs = require("fs"); const path = require("path");
const REPO = path.resolve(__dirname, "..", "..");
const [MODE, DBF, WIRE, WNO] = process.argv.slice(2);
if (!MODE) { run(); return; }
const S = (m) => require(path.join(REPO, "server", m));
const { open, id } = S("data/db.js");
process.env.DRD_PUBLIC_URL = "https://leads.example.invalid";
const ORG = "org_race", CID = "cmp_race", CAP = 25, N = 200;

if (MODE === "setup") {
  for (const s of ["", "-wal", "-shm"]) try { fs.unlinkSync(DBF + s); } catch (e) {}
  const db = open(DBF); const now = Date.now();
  db.prepare("INSERT INTO organizations (id,name,plan,credits_included,credits_used,autopilot,created_at,send_armed,legal_name,mailing_address,contact_email) VALUES (?,?,'Growth',5000,0,1,?,1,?,?,?)")
    .run(ORG, "Race", now, "Race Inc.", "1 St, Toronto ON", "c@race.example");
  db.prepare("INSERT INTO projects (id,org_id,name,autopilot,created_at) VALUES ('prj_r',?,'P',1,?)").run(ORG, now);
  db.prepare("INSERT INTO mailboxes (id,org_id,address,provider,daily_cap,min_gap_seconds,timezone,status,created_at) VALUES ('mb_r',?,?,'race-wire',?,0,'UTC','Active',?)").run(ORG, "out@race.example", CAP, now);
  const SEQ = [{ step: 1, subject: "{{company}} hello", body: "Hi {{first_name}},\n\nNote.\n\nR" }, { step: 2, delayHours: 1, subject: "Re: {{company}}", body: "Hi {{first_name}}, again.\n\nR" }];
  db.prepare("INSERT INTO campaigns (id,project_id,name,goal,tone,status,autopilot,budget,sequence_json,created_at,brand_id,send_window_json) VALUES (?,'prj_r','Race','g','t','Active',0,0,?,?,'drdsports',?)")
    .run(CID, JSON.stringify(SEQ), now, JSON.stringify({ days: [0, 1, 2, 3, 4, 5, 6], startHour: 0, endHour: 24 }));
  const ids = [];
  for (let i = 0; i < N; i++) {
    const co = id("co"), ct = id("ct");
    db.prepare("INSERT INTO companies (id,name,domain,industry,sub,city,region,country,size,origin) VALUES (?,?,?,?,?,?,?,?,?,'import')").run(co, "Club " + i, "club" + i + ".example", "Sports Club", "Soccer Club", "Oshawa", "Ontario", "Canada", 50);
    db.prepare("INSERT INTO contacts (id,company_id,name,title,email,origin) VALUES (?,?,?,?,?,'import')").run(ct, co, "Person " + i, "Director", "p" + i + "@club" + i + ".example");
    db.prepare("INSERT INTO consents (id,contact_id,org_id,brand_id,basis,source_url,evidence_ref,role_relevance,anti_solicitation_checked,captured_at,captured_by,expires_at,created_at) VALUES (?,?,?,'drdsports','implied_publication','https://x.example','e.png','r',1,?,'t',NULL,?)").run(id("cs"), ct, ORG, now, now);
    ids.push(ct);
  }
  S("sending/sequences.js").enrol(db, ORG, CID, ids);
  console.log(JSON.stringify({ setup: true, enrolled: db.prepare("SELECT COUNT(*) n FROM campaign_leads WHERE campaign_id=?").get(CID).n, jobs: db.prepare("SELECT COUNT(*) n FROM jobs").get().n }));
} else if (MODE === "worker") {
  const db = open(DBF); const runner = S("sending/runner.js"); const seqs = S("sending/sequences.js"); const sending = S("sending/sending.js");
  seqs.registerJobs(runner);
  sending.registerTransport("race-wire", { send: async (m) => {
    await new Promise((r) => setTimeout(r, Math.random() * 15));          // a realistic await, so processes interleave
    fs.appendFileSync(WIRE, JSON.stringify({ w: WNO, to: m.to, subject: m.subject }) + "\n");
    return { ok: true, id: "w" + WNO + "_" + Math.random().toString(36).slice(2) };
  } });
  (async () => {
    // Also inject duplicate step-1 jobs under fresh idempotency keys, as a manual retry would.
    const cts = db.prepare("SELECT contact_id FROM campaign_leads WHERE campaign_id=? ORDER BY contact_id LIMIT 40").all(CID);
    for (const c of cts) runner.enqueue(db, ORG, "sequence.step", { campaignId: CID, contactId: c.contact_id, step: 1 }, { idempotencyKey: "dup-w" + WNO + "-" + c.contact_id });
    let idle = 0, ran = 0, errs = 0;
    while (idle < 4) {
      let r;
      try { r = await runner.drain(db, { batchSize: 5, workerId: "proc" + WNO }); } catch (e) { errs++; await new Promise((x) => setTimeout(x, 20)); continue; }
      ran += r.claimed; idle = r.claimed ? 0 : idle + 1;
      if (!r.claimed) await new Promise((x) => setTimeout(x, 50));
    }
    console.log(JSON.stringify({ worker: WNO, jobsRun: ran, drainErrors: errs }));
  })();
} else if (MODE === "check") {
  const db = open(DBF);
  const wire = fs.existsSync(WIRE) ? fs.readFileSync(WIRE, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse) : [];
  const perKey = {}; for (const w of wire) { const k = w.to + "|" + w.subject; perKey[k] = (perKey[k] || 0) + 1; }
  const dupWire = Object.entries(perKey).filter(([, n]) => n > 1);
  const rows = db.prepare("SELECT state, skip_reason, COUNT(*) n FROM sends WHERE campaign_id=? GROUP BY state, skip_reason ORDER BY n DESC").all(CID);
  const dupRows = db.prepare("SELECT contact_id, step, COUNT(*) n FROM sends WHERE campaign_id=? AND state<>'SKIPPED' GROUP BY contact_id, step HAVING n>1").all(CID);
  const delivered = db.prepare("SELECT COUNT(*) n FROM sends WHERE campaign_id=? AND state IN ('SENT','QUEUED')").get(CID).n;
  const alerts = db.prepare("SELECT kind, severity, COUNT(*) n FROM alerts GROUP BY kind, severity").all();
  const byWorker = {}; for (const w of wire) byWorker[w.w] = (byWorker[w.w] || 0) + 1;
  const leads = db.prepare("SELECT status, COUNT(*) n FROM campaign_leads WHERE campaign_id=? GROUP BY status").all(CID);
  const jobs = db.prepare("SELECT state, COUNT(*) n FROM jobs GROUP BY state").all();
  console.log(JSON.stringify({ messagesOnWire: wire.length, byWorker, duplicateMessagesOnWire: dupWire.length, duplicateSendRows: dupRows.length,
    deliveredRows: delivered, dailyCap: CAP, capRespected: delivered <= CAP && wire.length <= CAP,
    sendsByState: rows.map((r) => ({ ...r })), leads: leads.map((r) => ({ ...r })), jobs: jobs.map((r) => ({ ...r })), alerts: alerts.map((r) => ({ ...r })) }, null, 1));
}

function run() {
  const { spawn, spawnSync } = require("child_process");
  const TRIALS = +(process.env.RACE_TRIALS || 10), WORKERS = +(process.env.RACE_WORKERS || 8);
  const tmp = path.join(REPO, "tmp"); fs.mkdirSync(tmp, { recursive: true });
  const self = __filename; const results = [];
  (async () => {
    for (let t = 1; t <= TRIALS; t++) {
      const db = path.join(tmp, "race-" + t + ".db"), wire = path.join(tmp, "race-" + t + ".wire");
      try { fs.unlinkSync(wire); } catch (e) {}
      spawnSync(process.execPath, ["--no-warnings", self, "setup", db], { stdio: "ignore" });
      await Promise.all(Array.from({ length: WORKERS }, (_, w) => new Promise((res) =>
        spawn(process.execPath, ["--no-warnings", self, "worker", db, wire, String(w + 1)], { stdio: "ignore" }).on("exit", res))));
      const out = JSON.parse(spawnSync(process.execPath, ["--no-warnings", self, "check", db, wire]).stdout.toString());
      results.push(out);
      console.log("trial " + t + ": messages " + out.messagesOnWire + " (cap " + out.dailyCap + "), duplicate messages " + out.duplicateMessagesOnWire + ", duplicate send rows " + out.duplicateSendRows);
      for (const f of [db, db + "-wal", db + "-shm", wire]) try { fs.unlinkSync(f); } catch (e) {}
    }
    const over = results.filter((r) => !r.capRespected).length, dups = results.reduce((a, r) => a + r.duplicateMessagesOnWire + r.duplicateSendRows, 0);
    console.log("\n" + WORKERS + " processes x " + TRIALS + " trials: duplicates " + dups + ", cap exceeded in " + over + " trial(s)");
    process.exitCode = dups ? 1 : 0;
  })();
}
