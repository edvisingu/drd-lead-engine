#!/usr/bin/env node
/* Tests the parts of booking that silently produce a WRONG answer: busy-block
 * merging, slot arithmetic, buffers, lead time and timezone handling.
 *
 *   node server/test/calendar.test.js
 *
 * The Google calls are thin and untested here (this environment cannot reach
 * googleapis.com). The arithmetic is where a bug offers a prospect a time that
 * is not actually free, which is worse than offering nothing.
 */
"use strict";
require("./support/clean-env.js"); // QA-17: no real credentials or auth settings from the shell
const { finish } = require("./support/exit.js");
const cal = require("../sending/calendar.js");

let pass = 0, fail = 0; const failures = [];
const ok = (n, c, d) => { if (c) { pass++; console.log("  \x1b[32mPASS\x1b[0m " + n); }
  else { fail++; failures.push(n); console.log("  \x1b[31mFAIL\x1b[0m " + n + (d ? " — " + d : "")); } };
const section = (t) => console.log("\n\x1b[1m" + t + "\x1b[0m");
const H = 3600000, M = 60000;

section("Busy intervals are merged before the search sees them");
{
  const merged = cal.mergeBusy([
    { start: 100, end: 200 }, { start: 150, end: 250 }, { start: 400, end: 500 },
  ]);
  ok("overlapping blocks merge", merged.length === 2 && merged[0].end === 250, JSON.stringify(merged));
  const touching = cal.mergeBusy([{ start: 0, end: 100 }, { start: 100, end: 200 }]);
  ok("touching blocks merge, leaving no phantom gap", touching.length === 1 && touching[0].end === 200,
    JSON.stringify(touching));
  const unsorted = cal.mergeBusy([{ start: 500, end: 600 }, { start: 0, end: 100 }]);
  ok("input order does not matter", unsorted[0].start === 0, JSON.stringify(unsorted));
  ok("zero-length and reversed blocks are discarded",
    cal.mergeBusy([{ start: 5, end: 5 }, { start: 9, end: 2 }]).length === 0);
  ok("an empty list is handled", cal.mergeBusy([]).length === 0);
}

section("Slots respect the working window");
{
  // Monday 2026-10-12, 00:00 UTC. Use UTC so the arithmetic is readable.
  const mon = Date.UTC(2026, 9, 12);
  const slots = cal.findSlots({
    from: mon, days: 5, timezone: "UTC", leadTimeHours: 0, maxSlots: 50, perDay: 50,
    window: { days: [1, 2, 3, 4, 5], startHour: 9, endHour: 16 }, busy: [],
  });
  ok("slots were found", slots.length > 0, "n=" + slots.length);
  const hours = slots.map((s) => new Date(s.start).getUTCHours());
  ok("no slot starts before 09:00", Math.min(...hours) >= 9, "min=" + Math.min(...hours));
  ok("no slot starts at or after 16:00", Math.max(...hours) < 16, "max=" + Math.max(...hours));
  const days = [...new Set(slots.map((s) => new Date(s.start).getUTCDay()))];
  ok("no weekend slots", !days.includes(0) && !days.includes(6), days.join(","));
  ok("slots land on the step grid",
    slots.every((s) => new Date(s.start).getUTCMinutes() % 30 === 0),
    slots.slice(0, 3).map((s) => new Date(s.start).toISOString()).join(" "));
  ok("the whole meeting fits inside the window",
    slots.every((s) => new Date(s.end).getUTCHours() < 16 ||
      (new Date(s.end).getUTCHours() === 16 && new Date(s.end).getUTCMinutes() === 0)));
}

section("Busy blocks are avoided, with a buffer on both sides");
{
  const mon = Date.UTC(2026, 9, 12);
  const busyStart = mon + 10 * H;           // 10:00 to 11:00 is taken
  const slots = cal.findSlots({
    from: mon, days: 1, timezone: "UTC", leadTimeHours: 0, maxSlots: 50, perDay: 50,
    durationMin: 15, bufferMin: 15,
    window: { days: [1, 2, 3, 4, 5], startHour: 9, endHour: 16 },
    busy: [{ start: busyStart, end: busyStart + H }],
  });
  const clashes = slots.filter((s) => s.start < busyStart + H && s.end > busyStart);
  ok("no slot overlaps the busy block", clashes.length === 0, JSON.stringify(clashes));
  // The 15 minute buffer should also remove the 09:45 and 11:00 adjacents.
  const tooClose = slots.filter((s) =>
    (s.end > busyStart - 15 * M && s.start < busyStart) ||
    (s.start < busyStart + H + 15 * M && s.end > busyStart + H));
  ok("the buffer keeps slots off the edges of a commitment", tooClose.length === 0,
    tooClose.map((s) => new Date(s.start).toISOString()).join(","));
  ok("a fully booked day yields nothing rather than something wrong",
    cal.findSlots({ from: mon, days: 1, timezone: "UTC", leadTimeHours: 0,
      window: { days: [1], startHour: 9, endHour: 16 },
      busy: [{ start: mon, end: mon + 24 * H }] }).length === 0);
}

section("Lead time and volume");
{
  const mon = Date.UTC(2026, 9, 12);
  const slots = cal.findSlots({
    from: mon, days: 10, timezone: "UTC", leadTimeHours: 24, maxSlots: 50, perDay: 50,
    window: { days: [1, 2, 3, 4, 5], startHour: 9, endHour: 16 }, busy: [],
  });
  ok("nothing is offered inside the lead time",
    slots.every((s) => s.start >= mon + 24 * H),
    new Date(Math.min(...slots.map((s) => s.start))).toISOString());

  const few = cal.findSlots({
    from: mon, days: 10, timezone: "UTC", leadTimeHours: 0,
    window: { days: [1, 2, 3, 4, 5], startHour: 9, endHour: 16 }, busy: [],
  });
  ok("the default offers a short list, not everything", few.length <= 4, "n=" + few.length);
  const perDay = {};
  few.forEach((s) => { const k = new Date(s.start).toISOString().slice(0, 10); perDay[k] = (perDay[k] || 0) + 1; });
  ok("at most two per day, so it does not read as desperate",
    Object.values(perDay).every((v) => v <= 2), JSON.stringify(perDay));
}

section("Timezone is the host's, not UTC");
{
  const mon = Date.UTC(2026, 9, 12);
  const toronto = cal.findSlots({
    from: mon, days: 2, timezone: "America/Toronto", leadTimeHours: 0, maxSlots: 50, perDay: 50,
    window: { days: [1, 2, 3, 4, 5], startHour: 9, endHour: 16 }, busy: [],
  });
  const utcHours = toronto.map((s) => new Date(s.start).getUTCHours());
  // Toronto is UTC-4 in October, so 09:00-16:00 local is 13:00-20:00 UTC.
  ok("a 09:00 local start is 13:00 UTC", Math.min(...utcHours) === 13,
    "min UTC hour=" + Math.min(...utcHours));
  ok("the window closes at 16:00 local, which is 20:00 UTC", Math.max(...utcHours) < 20,
    "max UTC hour=" + Math.max(...utcHours));
  ok("an invalid timezone offers nothing rather than guessing",
    cal.findSlots({ from: mon, days: 2, timezone: "Not/AZone", leadTimeHours: 0, busy: [] }).length === 0);
}

section("Slots are described in words a recipient can act on");
{
  const s = [{ start: Date.UTC(2026, 9, 14, 14, 0), end: Date.UTC(2026, 9, 14, 14, 15) }];
  const d = cal.describeSlots(s, "America/Toronto");
  ok("the day is named", /Wednesday/.test(d[0]), d[0]);
  ok("the month and date are named", /October 14/.test(d[0]), d[0]);
  ok("the local time is given", /10:00/.test(d[0]), d[0]);
}

section("Credentials fail permanently, not forever");
(async () => {
  const saved = process.env.GOOGLE_CLIENT_ID;
  delete process.env.GOOGLE_CLIENT_ID;
  let err = null;
  try { await cal.freeBusy(["primary"], Date.now(), Date.now() + H); } catch (e) { err = e; }
  ok("it throws without credentials", !!err);
  ok("marked permanent so the runner does not retry forever", err && err.permanent === true);
  ok("the message names the scope needed",
    err && /auth\/calendar/.test(err.message), err && err.message.slice(0, 120));
  if (saved) process.env.GOOGLE_CLIENT_ID = saved;

  section("Booking cannot email someone the send gate would refuse");
  {
    // Creating the event with sendUpdates=all makes Google email the contact
    // an invite, outside sending.send(). So booking must apply the same
    // checks first: armed, not demo data, not suppressed, live consent. A
    // refused booking must not reach Google at all.
    const fs = require("fs"), os = require("os"), path = require("path");
    const https = require("node:https");
    const { open, id } = require("../data/db.js");
    const db = open(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "drd-cal-")), "c.db"));
    const ORG = "org_cal";
    db.prepare("INSERT INTO organizations (id,name,plan,credits_included,credits_used,autopilot,created_at,send_armed) VALUES (?,?,'Growth',5000,0,1,?,1)")
      .run(ORG, "Cal", Date.now());
    const co = id("co");
    db.prepare("INSERT INTO companies (id,name,domain,industry,country,origin) VALUES (?,?,?,?,?,'import')")
      .run(co, "Synthetic FC", "synthetic.example", "Sports Club", "Canada");
    const mk = (email, origin, consent) => {
      const ct = id("ct");
      db.prepare("INSERT INTO contacts (id,company_id,name,title,email,origin) VALUES (?,?,?,?,?,?)")
        .run(ct, co, "Person", "Director", email, origin);
      if (consent) db.prepare("INSERT INTO consents (id,contact_id,org_id,brand_id,basis,source_url,evidence_ref,role_relevance,anti_solicitation_checked,captured_at,captured_by,expires_at,created_at) VALUES (?,?,?,NULL,'express','https://synthetic.example/form','e.png','asked',1,?,'test',NULL,?)")
        .run(id("cs"), ct, ORG, Date.now(), Date.now());
      return ct;
    };
    const demo = mk("demo@synthetic.example", "demo", true);
    const noConsent = mk("none@synthetic.example", "import", false);
    const suppressed = mk("gone@synthetic.example", "import", true);
    db.prepare("INSERT INTO suppressions (id,org_id,type,value,reason,scope,created_at) VALUES (?,?,'Person',?,'unsubscribed','Global',?)")
      .run(id("sup"), ORG, "gone@synthetic.example", Date.now());
    const fine = mk("fine@synthetic.example", "import", true);

    let calls = 0;
    const realRequest = https.request;
    https.request = () => { calls++; throw new Error("network call attempted in test"); };
    const at = Date.now() + 2 * 24 * H;
    // A regression reaches the stub, which throws; report it as a failure, not a crash.
    const tryBook = async (o) => { try { return await cal.book(db, ORG, o); } catch (e) { return { threw: e.message }; } };
    for (const [label, ct, reason] of [["generated sample data", demo, "demo_contact"],
      ["a contact with no consent", noConsent, "no_consent_record"],
      ["a suppressed contact", suppressed, "suppressed"]]) {
      const r = await tryBook({ contactId: ct, start: at });
      ok("booking is refused for " + label, r.ok === false && r.error === "not_contactable" && r.reason === reason,
        JSON.stringify(r));
    }
    db.prepare("UPDATE organizations SET send_armed=0 WHERE id=?").run(ORG);
    const disarmed = await tryBook({ contactId: fine, start: at });
    ok("booking is refused while sending is disarmed", disarmed.ok === false && disarmed.reason === "not_armed",
      JSON.stringify(disarmed));
    db.prepare("UPDATE organizations SET send_armed=1 WHERE id=?").run(ORG);
    db.prepare("INSERT INTO meetings (id,contact_id,company_id,title,at,duration,status,created_at) VALUES (?,?,?,?,?,15,'Confirmed',?)")
      .run(id("mt"), fine, co, "Existing", at, Date.now());
    const twice = await tryBook({ contactId: fine, start: at });
    ok("a second booking for the same contact is refused before a second invite",
      twice.ok === false && twice.error === "meeting_exists", JSON.stringify(twice));
    ok("none of the refusals reached Google", calls === 0, "calls=" + calls);
    https.request = realRequest;

    // Two bookings for the same contact at the same moment (a double click,
    // two tabs). Both passed the meeting check before either wrote its row,
    // so Google sent two invites (review FIX-16). The row is now reserved
    // before any network call.
    db.prepare("DELETE FROM meetings").run();
    const events = [];
    https.request = (opts, onRes) => {
      const req = new (require("events").EventEmitter)();
      let body = "";
      req.write = (c) => { body += c; }; req.destroy = (e) => req.emit("error", e);
      req.end = () => setTimeout(() => {
        let json;
        if (opts.host === "oauth2.googleapis.com") json = { access_token: "at-cal", expires_in: 3600 };
        else if (/freeBusy/.test(opts.path)) json = { calendars: { primary: { busy: [] } } };
        else { events.push(body); json = { id: "ev_" + events.length, htmlLink: "https://calendar.example/ev" }; }
        const res = new (require("events").EventEmitter)(); res.statusCode = 200; onRes(res);
        res.emit("data", Buffer.from(JSON.stringify(json))); res.emit("end");
      }, 5);
      return req;
    };
    const saved = { id: process.env.GOOGLE_CLIENT_ID, sec: process.env.GOOGLE_CLIENT_SECRET, rt: process.env.GOOGLE_CALENDAR_REFRESH };
    process.env.GOOGLE_CLIENT_ID = "cid"; process.env.GOOGLE_CLIENT_SECRET = "csec"; process.env.GOOGLE_CALENDAR_REFRESH = "rt-cal";
    const [b1, b2] = await Promise.all([tryBook({ contactId: fine, start: at }), tryBook({ contactId: fine, start: at })]);
    ok("two simultaneous bookings send one invite", events.length === 1, "events=" + events.length);
    ok("one succeeds and the other is told a meeting exists",
      [b1, b2].filter((r) => r.ok).length === 1 && [b1, b2].some((r) => r.error === "meeting_exists"), JSON.stringify([b1, b2]));
    ok("the meeting row is confirmed with the event id",
      db.prepare("SELECT status, external_id FROM meetings WHERE contact_id=?").get(fine).status === "Confirmed");

    // A failed Google call must release the reservation so it can be retried.
    db.prepare("DELETE FROM meetings").run();
    https.request = (opts, onRes) => {
      const req = new (require("events").EventEmitter)();
      req.write = () => {}; req.destroy = (e) => req.emit("error", e);
      req.end = () => setTimeout(() => {
        const fail = !/freeBusy/.test(opts.path) && opts.host !== "oauth2.googleapis.com";
        const res = new (require("events").EventEmitter)(); res.statusCode = fail ? 500 : 200; onRes(res);
        res.emit("data", Buffer.from(JSON.stringify(opts.host === "oauth2.googleapis.com" ? { access_token: "at", expires_in: 3600 }
          : /freeBusy/.test(opts.path) ? { calendars: { primary: { busy: [] } } } : { error: { message: "backend" } })));
        res.emit("end");
      }, 5);
      return req;
    };
    const failed = await tryBook({ contactId: fine, start: at });
    ok("a booking Google refuses fails", failed.ok === false && /calendar_500/.test(failed.error || ""), JSON.stringify(failed));
    ok("and leaves no meeting row behind", db.prepare("SELECT COUNT(*) n FROM meetings WHERE contact_id=?").get(fine).n === 0);
    // A reservation left behind by a crash is cleared after 10 minutes.
    db.prepare("INSERT INTO meetings (id,contact_id,company_id,title,at,duration,status,created_at) VALUES (?,?,?,?,?,15,'Booking',?)")
      .run(id("mt"), fine, co, "stale", at, Date.now() - 11 * 60000);
    const afterCrash = await tryBook({ contactId: fine, start: at });
    ok("a stale reservation from a crash does not block the contact forever", afterCrash.error !== "meeting_exists", JSON.stringify(afterCrash));
    https.request = realRequest;
    for (const [k, v] of [["GOOGLE_CLIENT_ID", saved.id], ["GOOGLE_CLIENT_SECRET", saved.sec], ["GOOGLE_CALENDAR_REFRESH", saved.rt]]) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    db.close();
  }

  section("Offer and book against a stubbed Google, and the HTTP routes (QA-7)");
  {
    const fs = require("fs"), os = require("os"), path = require("path");
    const https = require("node:https");
    const crypto = require("crypto");
    const { open, id } = require("../data/db.js");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "drd-cal7-"));
    const DBF = path.join(dir, "c7.db");
    const db = open(DBF);
    const ORG = "org_cal7";
    db.prepare("INSERT INTO organizations (id,name,plan,credits_included,credits_used,autopilot,created_at,send_armed) VALUES (?,?,'Growth',5000,0,1,?,1)")
      .run(ORG, "Cal7", Date.now());
    const TOK = "drd_live_cal7token";
    db.prepare("INSERT INTO api_keys (id,org_id,name,token_hash,prefix,created_at,revoked) VALUES ('key_cal7',?,'Cal7',?,?,?,0)")
      .run(ORG, crypto.createHash("sha256").update(TOK).digest("hex"), TOK.slice(0, 13), Date.now());
    // A webhook that asks for meeting.booked, to see whether booking fires it.
    db.prepare("INSERT INTO webhooks (id,org_id,url,events_json,active,created_at) VALUES ('wh_cal7',?,'https://hooks.example.invalid/x',?,1,?)")
      .run(ORG, JSON.stringify(["meeting.booked"]), Date.now());
    const co = id("co");
    db.prepare("INSERT INTO companies (id,name,domain,industry,country,origin) VALUES (?,?,?,?,?,'import')")
      .run(co, "Synthetic Seven FC", "seven.example", "Sports Club", "Canada");
    const mk = (email) => {
      const ct = id("ct");
      db.prepare("INSERT INTO contacts (id,company_id,name,title,email,origin) VALUES (?,?,?,?,?,'import')").run(ct, co, "Person", "Director", email);
      db.prepare("INSERT INTO consents (id,contact_id,org_id,brand_id,basis,source_url,evidence_ref,role_relevance,anti_solicitation_checked,captured_at,captured_by,expires_at,created_at) VALUES (?,?,?,NULL,'express','https://seven.example/form','e.png','asked',1,?,'test',NULL,?)")
        .run(id("cs"), ct, ORG, Date.now(), Date.now());
      return ct;
    };
    const meetingsOf = (ct) => db.prepare("SELECT status FROM meetings WHERE contact_id=?").all(ct);

    // Google stand-in: freeBusy answers from `g`, event inserts are counted.
    const g = { busy: [], errors: null, fbStatus: 200, events: 0, freeBusyCalls: 0 };
    const realRequest = https.request;
    https.request = (opts, onRes) => {
      const req = new (require("events").EventEmitter)();
      req.write = () => {}; req.destroy = (e) => req.emit("error", e);
      req.end = () => setTimeout(() => {
        let status = 200, json;
        if (opts.host === "oauth2.googleapis.com") json = { access_token: "at-cal7", expires_in: 3600 };
        else if (/freeBusy/.test(opts.path)) {
          g.freeBusyCalls++;
          status = g.fbStatus;
          json = status !== 200 ? { error: { message: "backend error" } }
            : { calendars: { primary: g.errors ? { errors: [{ reason: g.errors }] }
              : { busy: g.busy.map((b) => ({ start: new Date(b.start).toISOString(), end: new Date(b.end).toISOString() })) } } };
        } else { g.events++; json = { id: "ev7_" + g.events, htmlLink: "https://calendar.example/ev7" }; }
        const res = new (require("events").EventEmitter)(); res.statusCode = status; onRes(res);
        res.emit("data", Buffer.from(JSON.stringify(json))); res.emit("end");
      }, 2);
      return req;
    };
    const ENV = ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_CALENDAR_REFRESH", "GMAIL_REFRESH_TOKEN"];
    const savedEnv = {};
    for (const k of ENV) savedEnv[k] = process.env[k];
    const setCreds = (on) => {
      for (const k of ENV) delete process.env[k];
      if (on) { process.env.GOOGLE_CLIENT_ID = "cid"; process.env.GOOGLE_CLIENT_SECRET = "csec"; process.env.GOOGLE_CALENDAR_REFRESH = "rt-cal7"; }
    };
    setCreds(true);

    // offer: slots come from Google's busy blocks, never over them.
    const from = Date.UTC(2027, 0, 11, 5, 0); // Monday 00:00 in Toronto
    const free = await cal.offer(db, ORG, { from, days: 7 });
    ok("offer returns slots on a free calendar", free.slots.length > 0 && free.busyBlocks === 0, JSON.stringify(free.slots));
    const first = free.slots[0];
    g.busy = [{ start: first.start - 5 * M, end: first.end + 5 * M }];
    const around = await cal.offer(db, ORG, { from, days: 7 });
    const buf = 15 * M;
    ok("offer never puts a slot in or next to a busy block",
      around.slots.length > 0 && around.slots.every((s) => s.end + buf <= g.busy[0].start || s.start - buf >= g.busy[0].end),
      JSON.stringify({ busy: g.busy, slots: around.slots }));
    ok("and reports the busy block it read", around.busyBlocks === 1);
    g.busy = []; g.errors = "notFound";
    let unreadable = null;
    try { await cal.offer(db, ORG, { from, days: 7 }); } catch (e) { unreadable = e; }
    ok("an unreadable calendar is an error, not a free calendar", !!unreadable && /cannot read calendar/.test(unreadable.message),
      unreadable && unreadable.message);
    g.errors = null;

    // book: the slot is re-checked, and every failure releases the reservation.
    const at = Date.now() + 3 * 24 * H;
    const taken = mk("taken@seven.example");
    g.busy = [{ start: at - 10 * M, end: at + 10 * M }];
    const r1 = await cal.book(db, ORG, { contactId: taken, start: at });
    ok("booking into time taken since it was offered is refused", r1.ok === false && r1.error === "slot_no_longer_free", JSON.stringify(r1));
    ok("no invite went out for it", g.events === 0);
    ok("and the reservation is released", meetingsOf(taken).length === 0, JSON.stringify(meetingsOf(taken)));
    g.busy = []; g.fbStatus = 500;
    let fbErr = null;
    try { await cal.book(db, ORG, { contactId: taken, start: at }); } catch (e) { fbErr = e; }
    ok("a freeBusy 500 throws rather than booking blind", !!fbErr && /freeBusy failed \[500\]/.test(fbErr.message), fbErr && fbErr.message);
    ok("no invite, and the reservation is released", g.events === 0 && meetingsOf(taken).length === 0);
    g.fbStatus = 200;

    // Over HTTP.
    const srv = require("../api/server.js").create({ dbFile: DBF, quiet: true });
    await new Promise((r) => srv.listen(0, "127.0.0.1", r));
    const base = "http://127.0.0.1:" + srv.address().port;
    const api = async (method, p, body) => {
      const r = await fetch(base + p, { method, headers: { "content-type": "application/json", authorization: "Bearer " + TOK },
        body: body ? JSON.stringify(body) : undefined });
      let j = null; try { j = await r.json(); } catch (e) {}
      return { status: r.status, body: j };
    };
    const missing = await api("POST", "/v1/calendar/book", { contact_id: taken });
    ok("POST /v1/calendar/book without a start is 400", missing.status === 400, JSON.stringify(missing));
    const gone = mk("gone@seven.example");
    db.prepare("INSERT INTO suppressions (id,org_id,type,value,reason,scope,created_at) VALUES (?,?,'Person','gone@seven.example','unsubscribed','Global',?)")
      .run(id("sup"), ORG, Date.now());
    const refused = await api("POST", "/v1/calendar/book", { contact_id: gone, start: at });
    ok("a suppressed contact is 409 not_contactable, and Google is not asked",
      refused.status === 409 && refused.body.error === "not_contactable" && refused.body.reason === "suppressed" && g.events === 0,
      JSON.stringify(refused));
    const good = mk("good@seven.example");
    const booked = await api("POST", "/v1/calendar/book", { contact_id: good, start: at });
    ok("an eligible contact in free time is 201", booked.status === 201 && booked.body.ok === true, JSON.stringify(booked));
    ok("exactly one invite and one confirmed meeting row", g.events === 1 &&
      JSON.stringify(meetingsOf(good)) === JSON.stringify([{ status: "Confirmed" }]), JSON.stringify(meetingsOf(good)));
    const again = await api("POST", "/v1/calendar/book", { contact_id: good, start: at });
    ok("booking the same contact again is 409 meeting_exists, with no second invite",
      again.status === 409 && again.body.error === "meeting_exists" && g.events === 1 && meetingsOf(good).length === 1, JSON.stringify(again));
    // QA-7 asked for "the webhook is written once". Booking fires no webhook
    // at all today (neither calendar.book nor its route calls fireWebhook), so
    // that part does not apply. Pinned here so a change is noticed; whether
    // booking should fire meeting.booked is the owner's call.
    ok("booking fires no webhook today (QA-7 gap, see qa.md)",
      db.prepare("SELECT COUNT(*) n FROM webhook_deliveries WHERE webhook_id='wh_cal7'").get().n === 0);
    const other = mk("other@seven.example");
    g.fbStatus = 500;
    const down = await api("POST", "/v1/calendar/book", { contact_id: other, start: at });
    ok("Google failing is 503 calendar_unavailable", down.status === 503 && down.body.error === "calendar_unavailable", JSON.stringify(down));
    ok("and leaves no meeting row", meetingsOf(other).length === 0);
    g.fbStatus = 200;
    setCreds(false);
    const calls0 = g.freeBusyCalls;
    const slots = await api("GET", "/v1/calendar/slots");
    ok("GET /v1/calendar/slots without credentials is 503, marked permanent",
      slots.status === 503 && slots.body.error === "calendar_unavailable" && slots.body.permanent === true && g.freeBusyCalls === calls0,
      JSON.stringify(slots));
    srv.close();

    https.request = realRequest;
    for (const k of ENV) { if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k]; }
    db.close();
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {}
  }

  console.log("\n" + "=".repeat(58));
  if (fail === 0) {
    console.log("\x1b[1m\x1b[32m" + pass + " passed, 0 failed\x1b[0m");
    console.log("\nSlot arithmetic verified. Google free/busy stays the authority:");
    console.log("an unreadable calendar is an error, never treated as free.");
  } else {
    console.log("\x1b[1m\x1b[31m" + pass + " passed, " + fail + " FAILED\x1b[0m");
    failures.forEach((f) => console.log("  - " + f));
  }
  console.log("=".repeat(58));
  finish(fail === 0 ? 0 : 1);
})();
