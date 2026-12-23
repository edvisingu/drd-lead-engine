#!/usr/bin/env node
/* Tests the job runner's guarantees, not its happy path.
 *
 *   node server/test/runner.test.js
 *
 * The cases that matter are the ones where a naive queue loses or duplicates
 * work: a worker dying mid-job, two workers racing for the same job, a
 * duplicate enqueue, a handler that always fails, and a recurring job that
 * must survive a restart. In this domain duplicate work means a second email
 * to a prospect, so these are correctness tests rather than polish.
 */
"use strict";
require("./support/clean-env.js"); // QA-17: no real credentials or auth settings from the shell
const { finish } = require("./support/exit.js");

const fs = require("fs");
const os = require("os");
const path = require("path");
const { open } = require("../data/db.js");
const runner = require("../sending/runner.js");

let pass = 0, fail = 0;
const failures = [];
function ok(name, cond, detail) {
  if (cond) { pass++; console.log("  \x1b[32mPASS\x1b[0m " + name); }
  else { fail++; failures.push(name); console.log("  \x1b[31mFAIL\x1b[0m " + name + (detail ? " — " + detail : "")); }
}
const section = (t) => console.log("\n\x1b[1m" + t + "\x1b[0m");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "drd-runner-"));
const db = open(path.join(tmp, "r.db"));
const ORG = "org_test";
db.prepare("INSERT INTO organizations (id,name,plan,credits_included,credits_used,autopilot,created_at) VALUES (?,?,'Growth',5000,0,1,?)")
  .run(ORG, "Test", Date.now());

(async () => {

section("Basic lifecycle");
{
  const seen = [];
  runner.register("echo", async (payload) => { seen.push(payload.n); return { got: payload.n }; });
  const e = runner.enqueue(db, ORG, "echo", { n: 1 });
  ok("enqueue returns an id", !!e.id);
  ok("not flagged duplicate", e.duplicate === false);
  const r = await runner.drain(db);
  ok("one job claimed and run", r.claimed === 1 && r.done === 1, JSON.stringify(r).slice(0, 120));
  ok("the handler actually ran", seen[0] === 1);
  const row = db.prepare("SELECT state, result_json FROM jobs WHERE id=?").get(e.id);
  ok("state is DONE", row.state === "DONE", row.state);
  ok("the result is stored", JSON.parse(row.result_json).got === 1);
  const again = await runner.drain(db);
  ok("a DONE job is not re-run", again.claimed === 0, "claimed=" + again.claimed);
}

section("Scheduling — a future job is not run early");
{
  runner.register("later", async () => "ran");
  const e = runner.enqueue(db, ORG, "later", {}, { runAt: Date.now() + 60000 });
  const r = await runner.drain(db);
  ok("a job scheduled for the future is not claimed", r.claimed === 0, "claimed=" + r.claimed);
  // Move it into the past and confirm it then runs.
  db.prepare("UPDATE jobs SET run_at=? WHERE id=?").run(Date.now() - 1, e.id);
  const r2 = await runner.drain(db);
  ok("it runs once due", r2.done === 1, JSON.stringify(r2).slice(0, 100));
}

section("Idempotency — a repeated enqueue does not duplicate work");
{
  let runs = 0;
  runner.register("once", async () => { runs++; return runs; });
  const key = "followup:contact_42:step_2";
  const a = runner.enqueue(db, ORG, "once", {}, { idempotencyKey: key });
  const b = runner.enqueue(db, ORG, "once", {}, { idempotencyKey: key });
  const c = runner.enqueue(db, ORG, "once", {}, { idempotencyKey: key });
  ok("the second enqueue is reported as a duplicate", b.duplicate === true);
  ok("the third too", c.duplicate === true);
  ok("all three refer to one job", a.id === b.id && b.id === c.id, a.id + " " + b.id + " " + c.id);
  ok("only one row exists",
    db.prepare("SELECT COUNT(*) n FROM jobs WHERE idempotency_key=?").get(key).n === 1);
  await runner.drain(db);
  ok("the handler ran exactly once", runs === 1, "runs=" + runs);

  // The database enforces it, not just the application check.
  let threw = false;
  try {
    db.prepare("INSERT INTO jobs (id,org_id,kind,payload_json,state,attempts,created_at,updated_at,run_at,max_attempts,idempotency_key,priority) VALUES ('job_x',?,?,'{}','QUEUED',0,?,?,?,5,?,0)")
      .run(ORG, "once", Date.now(), Date.now(), Date.now(), key);
  } catch (e) { threw = /UNIQUE/i.test(e.message); }
  ok("a direct duplicate insert is rejected by the unique index", threw);
}

section("Retries — transient failure backs off, then gives up");
{
  let attempts = 0;
  runner.register("flaky", async () => { attempts++; throw new Error("upstream 503"); });
  const e = runner.enqueue(db, ORG, "flaky", {}, { maxAttempts: 3 });

  const r1 = await runner.drain(db);
  ok("first failure schedules a retry", r1.retried === 1, JSON.stringify(r1).slice(0, 120));
  let row = db.prepare("SELECT state, attempts, error, run_at FROM jobs WHERE id=?").get(e.id);
  ok("state back to QUEUED", row.state === "QUEUED", row.state);
  ok("the error is recorded", /upstream 503/.test(row.error), row.error);
  ok("the retry is scheduled in the future", row.run_at > Date.now(), row.run_at - Date.now() + "ms");

  // Fast-forward through the remaining attempts.
  for (let i = 0; i < 2; i++) {
    db.prepare("UPDATE jobs SET run_at=? WHERE id=?").run(Date.now() - 1, e.id);
    await runner.drain(db);
  }
  row = db.prepare("SELECT state, attempts, error FROM jobs WHERE id=?").get(e.id);
  ok("after maxAttempts the job is DEAD", row.state === "DEAD", row.state);
  ok("it attempted exactly 3 times", attempts === 3, "attempts=" + attempts);
  ok("the final error is kept", /upstream 503/.test(row.error));
  const alerts = require("../sending/sending.js").openAlerts(db, ORG);
  ok("a dead job raises an alert", alerts.some((a) => a.kind === "job_dead"),
    alerts.map((a) => a.kind).join(","));

  const rev = runner.revive(db, ORG, e.id);
  ok("a dead job can be revived once the cause is fixed", rev.ok === true);
  ok("revival resets the attempt count",
    db.prepare("SELECT attempts, state FROM jobs WHERE id=?").get(e.id).attempts === 0);
}

section("Permanent failure skips the retry budget");
{
  let runs = 0;
  runner.register("nope", async () => {
    runs++;
    const e = new Error("contact has no email address");
    e.permanent = true;   // a bad row will not become good by waiting
    throw e;
  });
  const e = runner.enqueue(db, ORG, "nope", {}, { maxAttempts: 5 });
  await runner.drain(db);
  const row = db.prepare("SELECT state FROM jobs WHERE id=?").get(e.id);
  ok("a permanent error goes straight to DEAD", row.state === "DEAD", row.state);
  ok("it did not burn the retry budget", runs === 1, "runs=" + runs);
}

section("An unregistered kind is a deployment error, not a retry loop");
{
  const e = runner.enqueue(db, ORG, "kind_that_does_not_exist", {});
  await runner.drain(db);
  const row = db.prepare("SELECT state, error FROM jobs WHERE id=?").get(e.id);
  ok("goes straight to DEAD", row.state === "DEAD", row.state);
  ok("the error names the missing kind", /no handler registered/.test(row.error), row.error);
  ok("a critical alert is raised",
    require("../sending/sending.js").openAlerts(db, ORG).some((a) => a.kind === "job_no_handler"));
}

section("Crash safety — an expired lease is reclaimed");
{
  runner.register("slow", async () => "finished");
  const e = runner.enqueue(db, ORG, "slow", {});
  // Simulate a worker claiming the job and then dying: RUNNING with a lease
  // that has already lapsed, which is exactly the state a killed process
  // leaves behind.
  const claimed = runner.claim(db, "worker_that_dies", 1);
  ok("the job was claimed", claimed.length === 1);
  ok("state is RUNNING", db.prepare("SELECT state FROM jobs WHERE id=?").get(e.id).state === "RUNNING");

  const fresh = await runner.drain(db);
  ok("a live lease is not stolen by another worker", fresh.claimed === 0, "claimed=" + fresh.claimed);

  db.prepare("UPDATE jobs SET lease_until=? WHERE id=?").run(Date.now() - 1000, e.id);
  const st = runner.stats(db, ORG);
  ok("stats surface the stalled job", st.stalled >= 1, "stalled=" + st.stalled);

  const recovered = await runner.drain(db);
  ok("the expired lease is reclaimed and the job completes", recovered.done === 1,
    JSON.stringify(recovered).slice(0, 120));
  ok("work was not lost", db.prepare("SELECT state FROM jobs WHERE id=?").get(e.id).state === "DONE");
}

section("A handler can ask for its job to come back later, on the same row");
{
  let runs = 0;
  const later = Date.now() + 3600000;
  runner.register("not_yet", async () => { runs++; return { decision: "not_yet", rescheduleAt: later }; });
  const e = runner.enqueue(db, ORG, "not_yet", { n: 7 }, { idempotencyKey: "not_yet:7" });
  const before = db.prepare("SELECT COUNT(*) n FROM jobs").get().n;
  const r = await runner.drain(db);
  ok("the handler ran once", runs === 1, "runs=" + runs);
  ok("the summary counts it as rescheduled, not done or retried", r.rescheduled === 1 && r.done === 0 && r.retried === 0,
    JSON.stringify(r).slice(0, 160));
  const row = db.prepare("SELECT state, run_at, attempts, error, idempotency_key, lease_until, worker FROM jobs WHERE id=?").get(e.id);
  ok("the same row is QUEUED again at the requested time", row.state === "QUEUED" && row.run_at === later, JSON.stringify(row));
  ok("attempts are reset, so waiting never burns retries", row.attempts === 0, "attempts=" + row.attempts);
  ok("no error, no lease, no worker", row.error === null && row.lease_until === null && row.worker === null, JSON.stringify(row));
  ok("it keeps its idempotency key", row.idempotency_key === "not_yet:7");
  ok("no new row was created", db.prepare("SELECT COUNT(*) n FROM jobs").get().n === before);
  ok("a repeated enqueue is still a duplicate of that row",
    runner.enqueue(db, ORG, "not_yet", { n: 7 }, { idempotencyKey: "not_yet:7" }).id === e.id);
  const again = await runner.drain(db);
  ok("it is not run again before that time", again.claimed === 0 && runs === 1, "claimed=" + again.claimed);
  for (let i = 0; i < 5; i++) {
    db.prepare("UPDATE jobs SET run_at=? WHERE id=?").run(Date.now() - 1, e.id);
    await runner.drain(db);
  }
  const after = db.prepare("SELECT state, attempts FROM jobs WHERE id=?").get(e.id);
  ok("five more deferrals: still QUEUED, never DEAD, still one row", runs === 6 && after.state === "QUEUED" &&
    after.attempts === 0 && db.prepare("SELECT COUNT(*) n FROM jobs WHERE kind='not_yet'").get().n === 1, JSON.stringify(after));
  db.prepare("UPDATE jobs SET state='DONE' WHERE id=?").run(e.id); // out of the way of later sections
}

section("Two workers cannot claim the same job");
{
  runner.register("contended", async () => "ok");
  for (let i = 0; i < 8; i++) runner.enqueue(db, ORG, "contended", { i });
  const a = runner.claim(db, "worker_a", 8);
  const b = runner.claim(db, "worker_b", 8);
  const overlap = a.filter((j) => b.some((k) => k.id === j.id));
  ok("worker A claimed the batch", a.length === 8, "a=" + a.length);
  ok("worker B claimed nothing already held", b.length === 0, "b=" + b.length);
  ok("no job was claimed twice", overlap.length === 0, "overlap=" + overlap.length);
  for (const j of a) await runner.runOne(db, j);
}

section("Recurring jobs re-arm themselves");
{
  let ticks = 0;
  runner.register("poll", async () => { ticks++; return ticks; });
  const e = runner.enqueue(db, ORG, "poll", {}, { repeatEveryMs: 60000 });
  await runner.drain(db);
  let row = db.prepare("SELECT state, run_at, attempts FROM jobs WHERE id=?").get(e.id);
  ok("after running, a recurring job returns to QUEUED", row.state === "QUEUED", row.state);
  ok("it is rescheduled into the future", row.run_at > Date.now(), row.run_at - Date.now() + "ms");
  ok("its attempt count is reset", row.attempts === 0, "attempts=" + row.attempts);
  ok("it ran once so far", ticks === 1, "ticks=" + ticks);

  db.prepare("UPDATE jobs SET run_at=? WHERE id=?").run(Date.now() - 1, e.id);
  await runner.drain(db);
  ok("it runs again when next due", ticks === 2, "ticks=" + ticks);
  ok("there is still exactly one row for it",
    db.prepare("SELECT COUNT(*) n FROM jobs WHERE id=?").get(e.id).n === 1);
}

section("A recurring job that keeps failing re-arms instead of dying");
{
  // A recurring job is a schedule. Before, a run of transient failures (a
  // one-hour Gmail outage) killed it for good, and reply polling with it.
  let calls = 0;
  runner.register("recurring-flaky", async () => { calls++; throw new Error("gmail 503"); });
  const e = runner.enqueue(db, ORG, "recurring-flaky", {}, { repeatEveryMs: 120000, maxAttempts: 2 });
  await runner.drain(db);
  db.prepare("UPDATE jobs SET run_at=? WHERE id=?").run(Date.now() - 1, e.id);
  const before = Date.now();
  await runner.drain(db);
  const row = db.prepare("SELECT state, attempts, run_at, error FROM jobs WHERE id=?").get(e.id);
  ok("it is not DEAD after exhausting its attempts", row.state === "QUEUED", row.state);
  ok("its attempts are reset", row.attempts === 0, "attempts=" + row.attempts);
  ok("it waits for its normal interval", row.run_at >= before + 120000 - 50, (row.run_at - before) + "ms");
  ok("the last error is kept", /gmail 503/.test(row.error || ""), row.error);
  ok("a person is told", require("../sending/sending.js").openAlerts(db, ORG)
    .some((a) => a.kind === "job_repeating_failing" && a.subject === "recurring-flaky"));

  runner.register("recurring-permanent", async () => {
    const err = new Error("credentials not configured"); err.permanent = true; throw err; });
  const p = runner.enqueue(db, ORG, "recurring-permanent", {}, { repeatEveryMs: 120000 });
  await runner.drain(db);
  ok("a permanent error still stops a recurring job",
    db.prepare("SELECT state FROM jobs WHERE id=?").get(p.id).state === "DEAD");
}

section("Priority and ordering");
{
  runner.register("ordered", async () => "ok");
  const order = [];
  runner.register("ordered", async (p) => { order.push(p.tag); return "ok"; });
  runner.enqueue(db, ORG, "ordered", { tag: "low" }, { priority: 0 });
  runner.enqueue(db, ORG, "ordered", { tag: "high" }, { priority: 10 });
  runner.enqueue(db, ORG, "ordered", { tag: "mid" }, { priority: 5 });
  await runner.drain(db, { batchSize: 3 });
  ok("higher priority runs first", order[0] === "high" && order[1] === "mid" && order[2] === "low",
    order.join(","));
}

section("Backoff is bounded and jittered");
{
  const o = runner.DEFAULTS;
  const d1 = runner.backoffFor(1, o), d5 = runner.backoffFor(5, o), d20 = runner.backoffFor(20, o);
  ok("backoff grows with attempts", d5 > d1, d1 + " -> " + d5);
  ok("backoff is capped", d20 <= o.backoffMaxMs * (1 + o.jitter), d20 + " vs cap " + o.backoffMaxMs);
  const samples = new Set();
  for (let i = 0; i < 20; i++) samples.add(runner.backoffFor(3, o));
  ok("jitter means retries do not fire in lockstep", samples.size > 1, "distinct=" + samples.size);
}

section("Queue health is observable");
{
  const st = runner.stats(db, ORG);
  ok("states are counted", typeof st.byState === "object" && Object.keys(st.byState).length > 0,
    JSON.stringify(st.byState));
  // QA-16 (F13): was Array.isArray(st.dead). Earlier sections left DEAD jobs.
  const deadInDb = db.prepare("SELECT kind, COUNT(*) n FROM jobs WHERE org_id=? AND state='DEAD' GROUP BY kind ORDER BY kind").all(ORG)
    .map((r) => r.kind + ":" + r.n).join(",");
  const deadInStats = st.dead.slice().sort((a, b) => (a.kind < b.kind ? -1 : 1)).map((r) => r.kind + ":" + r.n).join(",");
  ok("dead jobs are grouped by kind", deadInDb.length > 0 && deadInStats === deadInDb, deadInStats + " vs " + deadInDb);
  ok("registered handlers are listed", st.handlers.includes("echo"));
  // Make something overdue and confirm it is reported: this is how "nothing is
  // draining" becomes visible instead of being inferred from silence.
  runner.register("stuck", async () => "ok");
  const e = runner.enqueue(db, ORG, "stuck", {});
  db.prepare("UPDATE jobs SET run_at=? WHERE id=?").run(Date.now() - 10 * 60 * 1000, e.id);
  ok("an overdue job is reported", runner.stats(db, ORG).overdue >= 1,
    "overdue=" + runner.stats(db, ORG).overdue);
}

section("A handler throwing does not stop the batch");
{
  const done = [];
  runner.register("mixed", async (p) => {
    if (p.bad) throw new Error("this one fails");
    done.push(p.i);
    return "ok";
  });
  for (let i = 0; i < 5; i++) runner.enqueue(db, ORG, "mixed", { i, bad: i === 2 });
  const r = await runner.drain(db, { batchSize: 10 });
  ok("the good jobs still completed", done.length >= 4, "done=" + done.join(","));
  ok("the failure was recorded as a retry, not a crash", r.retried >= 1, JSON.stringify(r).slice(0, 140));
}

section("Two connections in two threads never claim the same job (QA-14)");
{
  // The "two workers" section above shares one connection in one thread. Here
  // each worker thread opens its own connection to the same file, the way two
  // processes would, and both claim one job at a time as fast as they can.
  const { Worker } = require("node:worker_threads");
  const file = path.join(tmp, "race.db");
  const rdb = open(file);
  rdb.prepare("INSERT INTO organizations (id,name,plan,credits_included,credits_used,autopilot,created_at) VALUES ('org_race','Race','Growth',0,0,0,?)").run(Date.now());
  const N = 200;
  const ids = [];
  for (let i = 0; i < N; i++) ids.push(runner.enqueue(rdb, "org_race", "race.job", { i }).id);
  rdb.close();

  const gate = new Int32Array(new SharedArrayBuffer(8));
  const code = `
    const { workerData, parentPort } = require("node:worker_threads");
    const { open } = require(workerData.dbModule);
    const runner = require(workerData.runnerModule);
    const gate = new Int32Array(workerData.gate);
    // The connections are opened one after the other. Two open() calls at the
    // same moment can fail with "database is locked": db.js runs
    // PRAGMA journal_mode before PRAGMA busy_timeout. db.js is frozen; the
    // proposed one-line diff is in NOTES.md. Only the claims race here.
    while (Atomics.load(gate, 0) !== workerData.order) {}
    const db = open(workerData.file);
    Atomics.add(gate, 0, 1);
    while (Atomics.load(gate, 0) < 2) {}          // both threads start claiming together
    const claimed = [], errors = [];
    let empty = 0;
    while (empty < 3) {
      try {
        const got = runner.claim(db, workerData.name, 1);
        if (got.length) { empty = 0; for (const j of got) claimed.push(j.id); }
        else empty++;
        // A 1 ms pause between claims. Without it, SQLite's busy handler
        // sleeps while the other thread re-takes the lock in a tight loop,
        // one thread claims all 200, and the race this tests never happens.
        Atomics.wait(gate, 1, 0, 1);
      } catch (e) { errors.push(String(e && (e.code || e.message))); if (errors.length > 50) break; }
    }
    db.close();
    parentPort.postMessage({ claimed, errors });`;
  const run = (name, order) => new Promise((resolve, reject) => {
    const w = new Worker(code, { eval: true, workerData: { name, order, file, gate: gate.buffer,
      dbModule: require.resolve("../data/db.js"), runnerModule: require.resolve("../sending/runner.js") } });
    w.once("message", resolve);
    w.once("error", reject);
  });
  const [a, b] = await Promise.all([run("thread_a", 0), run("thread_b", 1)]);
  const all = a.claimed.concat(b.claimed);
  const dupes = all.filter((x, i) => all.indexOf(x) !== i);
  ok("no job id is claimed by both connections", dupes.length === 0, "dupes=" + dupes.slice(0, 5).join(","));
  ok("every one of the " + N + " jobs is claimed", all.length === N && ids.every((x) => all.includes(x)), "claimed=" + all.length);
  ok("both threads did claim work (the race was real)", a.claimed.length > 0 && b.claimed.length > 0,
    "a=" + a.claimed.length + " b=" + b.claimed.length);
  ok("no SQLITE_BUSY or other error in either thread", a.errors.length === 0 && b.errors.length === 0,
    JSON.stringify(a.errors.concat(b.errors).slice(0, 3)));
  const check = open(file);
  const rows = check.prepare("SELECT worker, attempts, COUNT(*) n FROM jobs WHERE org_id='org_race' GROUP BY worker, attempts").all();
  check.close();
  ok("the database agrees: each job is RUNNING once, owned by the thread that claimed it",
    rows.every((r) => r.attempts === 1) &&
    rows.find((r) => r.worker === "thread_a").n === a.claimed.length && rows.find((r) => r.worker === "thread_b").n === b.claimed.length,
    JSON.stringify(rows));
  console.log("       (thread A claimed " + a.claimed.length + ", thread B " + b.claimed.length + ")");
}

  console.log("\n" + "=".repeat(60));
  if (fail === 0) {
    console.log("\x1b[1m\x1b[32m" + pass + " passed, 0 failed\x1b[0m");
    console.log("\nWork survives a crash, runs once, retries with bounded backoff,");
    console.log("and gives up loudly. Duplicate enqueues are rejected by the database.");
  } else {
    console.log("\x1b[1m\x1b[31m" + pass + " passed, " + fail + " FAILED\x1b[0m");
    failures.forEach((f) => console.log("  - " + f));
  }
  console.log("=".repeat(60));
  db.close();
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
  finish(fail === 0 ? 0 : 1);
})().catch((e) => { console.error("runner tests crashed:", e); process.exit(1); });
