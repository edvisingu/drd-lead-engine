/* The sequence executor. Turns a campaign definition into timed sends.
 *
 * Driven entirely by the job runner, so a sequence survives a restart: each
 * lead's next step is a queued job with an idempotency key, not an entry in an
 * in-memory timer that vanishes when the process dies.
 *
 * Five rules, each one a failure mode seen in the research or in the wild:
 *
 *   1. AN UNRESOLVED MERGE FIELD IS A HARD STOP. A message that renders
 *      "Hi {{first_name}}," is worse than no message: it tells the recipient
 *      they are row 400 in a spreadsheet. Rendering collects every unresolved
 *      variable and the send is skipped with that reason rather than sent.
 *
 *   2. A REPLY ENDS THE SEQUENCE. Checked immediately before each step, not on
 *      a nightly sweep, because the embarrassing failure is a follow-up that
 *      lands after someone has already answered.
 *
 *   3. ONE STEP PER LEAD PER CAMPAIGN, EVER. The idempotency key is
 *      campaign + lead + step, enforced by a unique index. Two workers, a
 *      retry, or a double tick cannot produce two copies of step 2.
 *
 *   4. A SEND WINDOW, IN THE MAILBOX'S OWN TIMEZONE. An athletic director
 *      receiving a pitch at 02:40 knows it was automated. Outside the window
 *      the step is deferred, not dropped.
 *
 *   5. EVERY DECISION IS RECORDED. Deferred, skipped, exited, sent — each one
 *      writes a row. "Why did this lead stop getting emails" must be
 *      answerable from the database.
 *
 * Consent, suppression, caps and identification are NOT re-implemented here.
 * They live in sending.send(), which this calls, so there is exactly one gate.
 */
"use strict";

const { id } = require("../data/db");

const HOUR = 3600000;
const DAY = 24 * HOUR;

/* ----------------------------------------------------------- templating */

/* Render {{variable}} against a context.
 *
 * Returns {text, missing[], used[]}. `missing` is what the caller must treat
 * as fatal. Supports {{var|fallback}} for genuinely optional fields, because
 * the alternative is operators leaving a variable out of the template
 * entirely and losing the personalisation.
 */
function render(template, vars) {
  const missing = [], used = [];
  const text = String(template == null ? "" : template).replace(
    /\{\{\s*([a-zA-Z0-9_.]+)\s*(?:\|\s*([^}]*?)\s*)?\}\}/g,
    (whole, name, fallback) => {
      const value = name.split(".").reduce((o, k) => (o == null ? undefined : o[k]), vars);
      const present = value !== undefined && value !== null && String(value).trim() !== "";
      if (present) { used.push(name); return String(value); }
      if (fallback !== undefined) { used.push(name + "|fallback"); return fallback; }
      missing.push(name);
      return whole;   // left visible so the skip reason can quote it
    }
  );
  return { text, missing, used };
}

/* The variables available to a template, assembled from the contact, company
 * and brand. Kept deliberately small and explicit: a template can only use
 * what is listed, so a typo surfaces as a missing variable rather than
 * silently rendering empty. */
function contextFor(db, contactId, brandId) {
  const c = db
    .prepare(
      "SELECT ct.*, co.name company_name, co.domain company_domain, co.city company_city," +
        " co.region company_region, co.country company_country, co.industry, co.sub, co.size" +
        " FROM contacts ct LEFT JOIN companies co ON co.id = ct.company_id WHERE ct.id = ?"
    )
    .get(contactId);
  if (!c) return null;
  const first = String(c.name || "").trim().split(/\s+/)[0] || "";
  const last = String(c.name || "").trim().split(/\s+/).slice(1).join(" ");
  return {
    first_name: first,
    last_name: last,
    full_name: c.name,
    title: c.title,
    email: c.email,
    company: c.company_name,
    domain: c.company_domain,
    city: c.company_city,
    region: c.company_region,
    country: c.company_country,
    industry: c.industry,
    category: c.sub,
    staff: c.size,
    brand: brandId || "",
    // Only an approved, live page resolves. Anything else is undefined, which
    // render() treats as missing, so a template using it can only send less.
    asset_link: require("./assets.js").linkFor(db, null, contactId, brandId || null),
  };
}

/* -------------------------------------------------------- the definition */

/* A sequence is an array of steps:
 *   { step: 1, subject: "...", body: "...", delayHours: 0 }
 * delayHours is measured from the PREVIOUS step's send, not from enrolment,
 * so a pause in the middle does not compress everything after it.
 */
function validateSequence(seq) {
  const errors = [];
  if (!Array.isArray(seq) || seq.length === 0) {
    return ["sequence must be a non-empty array of steps"];
  }
  seq.forEach((s, i) => {
    const n = "step " + (i + 1);
    if (!s.subject || !String(s.subject).trim()) errors.push(n + ": subject is required");
    if (!s.body || !String(s.body).trim()) errors.push(n + ": body is required");
    if (i === 0 && s.delayHours) errors.push("step 1 must have no delay (it is the first contact)");
    if (i > 0 && (!s.delayHours || s.delayHours < 1)) {
      errors.push(n + ": needs delayHours of at least 1 — a same-moment follow-up reads as a bug");
    }
    // A sequence longer than this stops being outreach.
    if (i >= 6) errors.push("sequences longer than 6 steps are refused: past that it is harassment, not follow-up");
  });
  return errors;
}

/* Check every template in a sequence against one real contact, so a broken
 * merge field is found at setup rather than at send time. */
function dryRunSequence(db, seq, contactId, brandId) {
  const ctx = contextFor(db, contactId, brandId);
  if (!ctx) return { ok: false, error: "contact_not_found" };
  const issues = [];
  seq.forEach((s, i) => {
    const subj = render(s.subject, ctx);
    const body = render(s.body, ctx);
    const missing = [...new Set([...subj.missing, ...body.missing])];
    if (missing.length) issues.push({ step: i + 1, missing });
  });
  return { ok: issues.length === 0, issues, available: Object.keys(ctx) };
}

/* ------------------------------------------------------------ send window */

/* Is `at` inside the window, in `tz`? Pure predicate, no searching.
 *
 * Factored out deliberately: an earlier version had windowCheck() recurse into
 * itself while searching for the next opening, so each nested call ran the
 * same 192-iteration search again. That is exponential, and it hung the test
 * suite rather than failing it — the worst kind of bug, because it looks like
 * slowness. The search below calls this, never itself.
 */
function isInside(w, tz, at) {
  let parts;
  try {
    parts = new Intl.DateTimeFormat("en-US", {
      timeZone: tz || "UTC", weekday: "short", hour: "numeric", hour12: false,
    }).formatToParts(new Date(at));
  } catch (e) {
    return null;   // invalid timezone — caller decides, and must not send
  }
  const map = {};
  for (const p of parts) map[p.type] = p.value;
  const dayIndex = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }[map.weekday];
  const hour = Number(map.hour) % 24;
  return w.days.includes(dayIndex) && hour >= w.startHour && hour < w.endHour;
}

/* Is `at` inside the campaign's send window, in the mailbox's timezone?
 * Returns {inside, nextOpen}. Default window: weekdays 08:00-16:00. */
function windowCheck(window, timezone, at) {
  const w = Object.assign({ days: [1, 2, 3, 4, 5], startHour: 8, endHour: 16 }, window || {});
  const tz = timezone || "UTC";

  const inside = isInside(w, tz, at);
  if (inside === null) {
    // An invalid timezone must not silently send at the wrong hour. The
    // readiness gate blocks arming on this, so treat the window as closed and
    // re-check in an hour rather than guessing.
    return { inside: false, nextOpen: at + HOUR, reason: "invalid_timezone" };
  }
  if (inside) return { inside: true };

  // Walk forward hour by hour to the next opening. Bounded at eight days,
  // which covers any weekday-plus-hours window including a holiday gap.
  for (let i = 1; i <= 24 * 8; i++) {
    const t = at + i * HOUR;
    if (isInside(w, tz, t) === true) return { inside: false, nextOpen: t };
  }
  // A window that never opens is a configuration error, not a reason to send.
  return { inside: false, nextOpen: at + DAY, reason: "window_never_opens" };
}

/* ------------------------------------------------------------- execution */

/* Reasons a lead leaves a sequence before finishing. */
function exitReason(db, orgId, campaignId, contactId) {
  // A reply ends it. Checked against inbound_messages (excluding auto-replies,
  // which are not a reply) and against conversations, so a manually logged
  // reply counts too.
  const replied = db
    .prepare(
      "SELECT COUNT(*) n FROM inbound_messages WHERE org_id=? AND contact_id=? AND auto_reply=0"
    )
    .get(orgId, contactId).n;
  if (replied > 0) return "replied";

  const conv = db
    .prepare("SELECT status FROM conversations WHERE contact_id=? ORDER BY last_at DESC LIMIT 1")
    .get(contactId);
  if (conv && (conv.status === "Replied" || conv.status === "Meeting")) return "replied";

  const meeting = db.prepare("SELECT COUNT(*) n FROM meetings WHERE contact_id=?").get(contactId).n;
  if (meeting > 0) return "meeting_booked";

  // Suppression is checked here too so the sequence stops advancing rather
  // than generating a skipped row at every step forever.
  const ct = db.prepare("SELECT email FROM contacts WHERE id=?").get(contactId);
  const sup = ct && require("../compliance/suppression.js").find(db, ct.email, orgId);
  if (sup) return "suppressed";

  return null;
}

/* When replies.js reads a return date from an out-of-office reply it queues a
 * campaign.followup job for the day after. Returns that time if it is still
 * ahead of `at`, else null. */
function awayUntil(db, orgId, campaignId, contactId, at) {
  const rows = db
    .prepare("SELECT run_at, payload_json FROM jobs WHERE org_id=? AND kind='campaign.followup' AND state='QUEUED' AND run_at > ?")
    .all(orgId, at);
  let until = null;
  for (const r of rows) {
    let p = {};
    try { p = JSON.parse(r.payload_json || "{}"); } catch (e) {}
    if (p.contactId === contactId && p.campaignId === campaignId && (!until || r.run_at > until)) until = r.run_at;
  }
  return until;
}

/* After a step went out (SENT or DRAFTED): move the lead on and schedule the
 * next step, or mark it Done. Used by the normal path and to repair progress
 * when a crash landed between the send and this bookkeeping. */
function advanceLead(db, orgId, runner, campaignId, contactId, lead, seq, step, at) {
  // exit_reason cleared: the step went out, so a reason left by an overlapping
  // run is stale on an Active lead (roadmap item 18). Its alert stays open.
  db.prepare("UPDATE campaign_leads SET status='Active', exit_reason=NULL, step=?, last_sent_at=? WHERE id=?")
    .run(step, at, lead.id);
  const next = seq[step];
  let scheduled = null;
  if (next) {
    scheduled = at + (next.delayHours || 72) * HOUR;
    runner.enqueue(db, orgId, "sequence.step", { campaignId, contactId, step: step + 1 }, {
      runAt: scheduled,
      // Rule 3: one step per lead per campaign, ever.
      idempotencyKey: "seq:" + campaignId + ":" + contactId + ":" + (step + 1),
    });
  } else {
    db.prepare("UPDATE campaign_leads SET status='Done' WHERE id=?").run(lead.id);
  }
  return scheduled;
}

/* Steps whose sending.send() is running in this process, as
 * "campaign:contact:step". A second run that finds that step's QUEUED row
 * while it is listed here is an overlap (a manual drain beside the runner),
 * not a crash, so it stands down without an alert (roadmap item 18, FIX-2).
 * A QUEUED row not listed here (a crash, another process) is still ambiguous
 * and still goes to a person. */
const inFlight = new Set();

/* Execute one step for one lead. Called by the job runner.
 *
 * Async because sending.send is. Resolves to a decision object; never throws
 * for business reasons, because a business reason is data. Throws only on
 * genuine faults, so the runner can retry those.
 */
async function runStep(db, orgId, payload, now) {
  const at = now || Date.now();
  const sending = require("./sending.js");
  const runner = require("./runner.js");
  const { campaignId, contactId, step } = payload;

  const campaign = db.prepare("SELECT * FROM campaigns WHERE id=?").get(campaignId);
  if (!campaign) return { decision: "campaign_gone", campaignId };
  if (campaign.status !== "Active") {
    // Draft (staged before start) and Paused campaigns keep their steps: the
    // job comes back in an hour and runs then if the campaign is Active. It
    // used to finish DONE here, so enrolling before Active or pausing mid-
    // sequence lost the step for good (roadmap item 2, ARCH-1). This only
    // delays: the step still goes through every check below and the gate.
    // Any other status (Completed, Archived) ends the step as before.
    //
    // The runner re-queues this same job row (rescheduleAt) rather than this
    // code enqueueing a new one each hour, which grew the jobs table without
    // limit for as long as a campaign stayed paused. One row per step: none
    // lost, none duplicated, and its original idempotency key is kept.
    if (campaign.status === "Draft" || campaign.status === "Paused") {
      const deferredUntil = at + HOUR;
      return { decision: "campaign_not_active", status: campaign.status, deferredUntil, rescheduleAt: deferredUntil };
    }
    return { decision: "campaign_not_active", status: campaign.status };
  }

  const lead = db
    .prepare("SELECT * FROM campaign_leads WHERE campaign_id=? AND contact_id=?")
    .get(campaignId, contactId);
  if (!lead) return { decision: "lead_not_enrolled" };
  if (lead.status === "Exited" || lead.status === "Done") {
    return { decision: "already_exited", status: lead.status };
  }
  // Blocked (a terminal refusal, or a FAILED send that Gmail may in fact have
  // accepted) and NeedsReview stop the lead for good. A later job, whether a
  // revived one, a hand-made POST /v1/jobs or a stray retry, used to send anyway.
  if (lead.status === "Blocked" || lead.status === "NeedsReview") {
    return { decision: "lead_stopped", status: lead.status, reason: lead.exit_reason || null };
  }

  /* One message per (campaign, contact, step), checked against the sends
   * table, not only the job's idempotency key. The key does not stop a revived
   * DEAD job, a new POST /v1/jobs key, a manual drain beside the runner after a
   * lease lapsed, or the retry after a crash between the send and the lead
   * update; each of those sent the step again (backend audit BE-1..BE-6).
   *
   * Atomic within this process: there is no await between this check and
   * sending.send() writing its QUEUED row, so an overlapping run sees that row.
   * Across processes it is not; that needs a unique index in the frozen schema
   * (docs/PILOT-READINESS-ROADMAP.md, "Awaiting approval"). */
  const prior = db.prepare(
    "SELECT id, state, attempted_at FROM sends WHERE campaign_id=? AND contact_id=? AND step=?" +
      " AND state != 'SKIPPED' ORDER BY queued_at DESC LIMIT 1"
  ).get(campaignId, contactId, step);
  const flightKey = campaignId + ":" + contactId + ":" + step;
  if (prior) {
    if (prior.state === "QUEUED" && inFlight.has(flightKey)) {
      return { decision: "in_flight", priorSendId: prior.id };
    }
    if (prior.state === "QUEUED" || prior.state === "FAILED") {
      // Ambiguous: a crash mid-send, or an error that may have come after the
      // provider accepted the message. Never retry blindly; a person decides.
      db.prepare("UPDATE campaign_leads SET status='NeedsReview', exit_reason=? WHERE id=?")
        .run("prior_attempt_" + prior.state.toLowerCase(), lead.id);
      sending.raise(db, orgId, "send_needs_review", "critical", campaignId + ":" + contactId + ":" + step,
        "Step " + step + " already has a " + prior.state + " attempt (" + prior.id + "). It may or may not " +
        "have been delivered, so it was not sent again. Check the mailbox, then decide by hand.");
      return { decision: "needs_review", priorSendId: prior.id, priorState: prior.state };
    }
    // SENT, DRAFTED, or settled after sending: it went out. If a crash left the
    // lead behind, repair its progress; never send it again.
    let repaired = false;
    if ((lead.step || 0) < step) {
      let seqNow = [];
      try { seqNow = JSON.parse(campaign.sequence_json || "[]"); } catch (e) {}
      advanceLead(db, orgId, runner, campaignId, contactId, lead, seqNow, step, prior.attempted_at || at);
      repaired = true;
    }
    return { decision: "already_sent", priorSendId: prior.id, priorState: prior.state, repaired };
  }

  // Rule 2: a reply ends the sequence, checked immediately before sending.
  const exit = exitReason(db, orgId, campaignId, contactId);
  if (exit) {
    db.prepare("UPDATE campaign_leads SET status='Exited', exit_reason=?, exited_at=? WHERE id=?")
      .run(exit, at, lead.id);
    return { decision: "exited", reason: exit };
  }

  let seq = [];
  try { seq = JSON.parse(campaign.sequence_json || "[]"); } catch (e) {}
  const def = seq[step - 1];
  if (!def) {
    db.prepare("UPDATE campaign_leads SET status='Done', exited_at=? WHERE id=?").run(at, lead.id);
    return { decision: "sequence_complete", steps: seq.length };
  }

  // An out-of-office reply with a return date defers the step until then.
  // This can only delay or remove a send, never add one: the step keeps its
  // own job, and the follow-up job is a marker of when they are back.
  const away = awayUntil(db, orgId, campaignId, contactId, at);
  if (away) {
    runner.enqueue(db, orgId, "sequence.step", payload, {
      runAt: away,
      idempotencyKey: "seq:" + campaignId + ":" + contactId + ":" + step + ":ooo" + away,
    });
    return { decision: "deferred_out_of_office", until: away };
  }

  // Rule 4: the send window, in the mailbox's timezone.
  const mailbox = db
    .prepare("SELECT * FROM mailboxes WHERE org_id=? AND status='Active' ORDER BY id LIMIT 1")
    .get(orgId);
  let windowCfg = null;
  try { windowCfg = JSON.parse(campaign.send_window_json || "null"); } catch (e) {}
  const wc = windowCheck(windowCfg, mailbox && mailbox.timezone, at);
  if (!wc.inside) {
    // Deferred, not dropped: re-queue for when the window opens. A distinct
    // idempotency key per reschedule, or the duplicate check would block it.
    runner.enqueue(db, orgId, "sequence.step", payload, {
      runAt: wc.nextOpen,
      idempotencyKey: "seq:" + campaignId + ":" + contactId + ":" + step + ":w" + wc.nextOpen,
    });
    return { decision: "deferred_outside_window", nextOpen: wc.nextOpen, reason: wc.reason };
  }

  // Rule 1: an unresolved merge field is a hard stop.
  const ctx = contextFor(db, contactId, campaign.brand_id);
  if (!ctx) return { decision: "contact_gone" };
  const subject = render(def.subject, ctx);
  const body = render(def.body, ctx);
  const missing = [...new Set([...subject.missing, ...body.missing])];
  if (missing.length) {
    db.prepare(
      "INSERT INTO sends (id,org_id,campaign_id,contact_id,step,state,skip_reason,subject,dry_run,queued_at,settled_at,brand_id)" +
        " VALUES (?,?,?,?,?,'SKIPPED','unresolved_template_variable',?,1,?,?,?)"
    ).run(id("sn"), orgId, campaignId, contactId, step, def.subject, at, at, campaign.brand_id || null);
    sending.raise(db, orgId, "template_variable_missing", "warn", campaign.name,
      "Step " + step + " could not render for " + (ctx.email || contactId) + ": no value for " +
      missing.join(", ") + ". No message was sent. Fix the template or the contact record.");
    db.prepare("UPDATE campaign_leads SET status='Blocked' WHERE id=?").run(lead.id);
    return { decision: "blocked_unresolved_variable", missing };
  }

  // Hand to the single gate. Consent, suppression, caps, identification and
  // the footer all happen in there.
  // Listed before the call, with no await since the prior check above, so an
  // overlapping run in this process always sees either the key or nothing.
  inFlight.add(flightKey);
  let result;
  try {
    result = await sending.send(db, orgId, {
      contactId, campaignId, step,
      subject: subject.text, body: body.text,
      brandId: campaign.brand_id,
    }, { now: at });
  } finally {
    inFlight.delete(flightKey);
  }

  if (result.state === "SKIPPED" && result.skip_reason === "duplicate_step") {
    // The database refused a second send of this step: another run already
    // sent it. That run moves the lead on; do not block it here.
    return { decision: "already_sent", reason: "duplicate_step" };
  }
  if (result.state === "SKIPPED") {
    // A transient skip (cap reached, inside the minimum gap) should retry.
    // A terminal one (no consent, suppressed, demo data) should not.
    const TRANSIENT = new Set(["all_mailboxes_at_cap", "mailbox_throttled", "no_active_mailbox",
      // A mailbox set up with a provider that is not registered: an operator
      // problem, not a reason to give up on this contact.
      "transport_unavailable"]);
    if (TRANSIENT.has(result.skip_reason)) {
      runner.enqueue(db, orgId, "sequence.step", payload, {
        runAt: at + 2 * HOUR,
        idempotencyKey: "seq:" + campaignId + ":" + contactId + ":" + step + ":r" + Math.floor(at / HOUR),
      });
      return { decision: "retry_later", reason: result.skip_reason };
    }
    db.prepare("UPDATE campaign_leads SET status='Blocked', exit_reason=? WHERE id=?")
      .run(result.skip_reason, lead.id);
    return { decision: "blocked", reason: result.skip_reason };
  }

  if (result.state === "FAILED") {
    // The transport refused or errored. Do not advance: a follow-up that says
    // "following up" to someone who never got step 1 is worse than silence.
    // Do not retry automatically either: an error can arrive after the
    // provider accepted the message (a timeout on the response), and a blind
    // retry would then send it twice. The lead stops with a recorded reason
    // and sending.send has already raised a send_failed alert for a person.
    db.prepare("UPDATE campaign_leads SET status='Blocked', exit_reason='send_failed' WHERE id=?")
      .run(lead.id);
    return { decision: "failed", sendId: result.id, error: result.error };
  }

  // Sent or drafted: advance, and schedule the next step if there is one.
  // campaigns.sent counts delivered mail only; a draft has reached nobody.
  // Dashboards read sendCounts() from the sends table instead (ARCH-2).
  if (result.state === "SENT") db.prepare("UPDATE campaigns SET sent=sent+1 WHERE id=?").run(campaignId);
  const scheduled = advanceLead(db, orgId, runner, campaignId, contactId, lead, seq, step, at);
  return {
    decision: result.state === "DRAFTED" ? "drafted" : "sent",
    sendId: result.id, step, nextStepAt: scheduled,
  };
}

/* Enrol contacts into a campaign and queue their first step.
 *
 * Enrolment is separate from sending so a list can be staged, reviewed and
 * then started. It also refuses obviously wrong input early: demo contacts and
 * contacts with no consent for the brand never get enrolled, so the campaign's
 * lead count means something.
 */
function enrol(db, orgId, campaignId, contactIds, opts) {
  const o = opts || {};
  const at = o.now || Date.now();
  const consent = require("../compliance/consent.js");
  const runner = require("./runner.js");
  const campaign = db.prepare("SELECT * FROM campaigns WHERE id=?").get(campaignId);
  if (!campaign) return { ok: false, error: "campaign_not_found" };

  let seq = [];
  try { seq = JSON.parse(campaign.sequence_json || "[]"); } catch (e) {}
  const seqErrors = validateSequence(seq);
  if (seqErrors.length) return { ok: false, error: "invalid_sequence", errors: seqErrors };

  const enrolled = [], rejected = [];
  for (const contactId of contactIds) {
    const elig = consent.eligibility(db, contactId, at, campaign.brand_id);
    if (!elig.eligible) { rejected.push({ contactId, reason: elig.reason }); continue; }

    // Catch a broken template before enrolling the whole list.
    const dry = dryRunSequence(db, seq, contactId, campaign.brand_id);
    if (!dry.ok) {
      rejected.push({ contactId, reason: "unresolved_template_variable",
        detail: dry.issues.map((i) => "step " + i.step + ": " + i.missing.join(",")).join("; ") });
      continue;
    }

    try {
      db.prepare(
        "INSERT INTO campaign_leads (id,campaign_id,contact_id,status,step,score,added_at) VALUES (?,?,?,'Queued',0,?,?)"
      ).run(id("cl"), campaignId, contactId, o.score || null, at);
    } catch (e) {
      rejected.push({ contactId, reason: "already_enrolled" });
      continue;
    }
    runner.enqueue(db, orgId, "sequence.step", { campaignId, contactId, step: 1 }, {
      runAt: o.startAt || at,
      idempotencyKey: "seq:" + campaignId + ":" + contactId + ":1",
    });
    enrolled.push(contactId);
  }
  db.prepare("INSERT INTO audit_logs (id,org_id,actor,action,detail,at) VALUES (?,?,?,?,?,?)")
    .run(id("au"), orgId, o.actor || "system", "campaign.enrol",
      campaignId + ": " + enrolled.length + " enrolled, " + rejected.length + " rejected", at);
  return {
    ok: true, enrolled: enrolled.length, rejected: rejected.length,
    rejectedByReason: rejected.reduce((m, r) => { m[r.reason] = (m[r.reason] || 0) + 1; return m; }, {}),
    rejectedDetail: rejected.slice(0, 100),
  };
}

/* Per-campaign state, for the UI and for answering "where is everybody". */
/* Resume stopped leads after a person has looked at them (FIX-3, ARCH-1).
 *
 * Blocked and NeedsReview are terminal for the engine, enrol() refuses a
 * contact that is already enrolled, and a step job that ran while the campaign
 * was paused or before it was Active is spent. Each of those used to strand a
 * lead with no way back but SQL. This is the way back, with the same caution
 * as the rest of the engine:
 *
 *  - a reason is required and audited;
 *  - the campaign must be Active and the org armed, or the queued step would
 *    strand the lead again;
 *  - the contact must still pass consent.eligibility (not demo, not
 *    suppressed, live consent). Resume never contacts anyone the gate refuses,
 *    and the queued step goes through sending.send() regardless;
 *  - a lead that ended because the person replied or finished (Exited/Done)
 *    is never resumed;
 *  - an ambiguous earlier attempt (QUEUED or FAILED) needs the person to say
 *    what the mailbox shows: "delivered" records it as sent and moves on,
 *    "not_delivered" records the review and sends the step again.
 *
 * contactIds: up to 200. Returns { ok, results: [{ contactId, ok, ... }] }. */
function resume(db, orgId, campaignId, contactIds, opts) {
  const o = opts || {};
  const runner = require("./runner.js");
  const consent = require("../compliance/consent.js");
  const reason = String(o.reason || "").trim();
  if (reason.length < 5) return { ok: false, error: "reason_required" };
  const ids = Array.isArray(contactIds) ? contactIds.filter((x) => typeof x === "string") : [];
  if (!ids.length || ids.length > 200) return { ok: false, error: "contact_ids_required", message: "Give 1 to 200 contact ids." };
  if (o.priorAttempt != null && o.priorAttempt !== "delivered" && o.priorAttempt !== "not_delivered") {
    return { ok: false, error: "invalid_prior_attempt", message: "prior_attempt must be delivered or not_delivered." };
  }
  const campaign = db.prepare(
    "SELECT c.* FROM campaigns c JOIN projects p ON p.id = c.project_id WHERE c.id=? AND p.org_id=?"
  ).get(campaignId, orgId);
  if (!campaign) return { ok: false, error: "campaign_not_found" };
  if (campaign.status !== "Active") {
    return { ok: false, error: "campaign_not_active", message: "Set the campaign Active first; a step queued now would be dropped." };
  }
  const org = db.prepare("SELECT send_armed FROM organizations WHERE id=?").get(orgId);
  let seq = [];
  try { seq = JSON.parse(campaign.sequence_json || "[]"); } catch (e) {}
  const now = o.now || Date.now();
  const actor = o.actor || "operator";

  const results = ids.map((contactId) => {
    const out = { contactId, ok: false };
    const lead = db.prepare("SELECT * FROM campaign_leads WHERE campaign_id=? AND contact_id=?").get(campaignId, contactId);
    if (!lead) return Object.assign(out, { error: "lead_not_enrolled" });
    if (lead.status === "Exited" || lead.status === "Done") {
      return Object.assign(out, { error: "lead_finished", status: lead.status, reason: lead.exit_reason || null });
    }
    if (!org || !org.send_armed) return Object.assign(out, { error: "not_armed" });
    const pending = db.prepare(
      "SELECT 1 FROM jobs WHERE org_id=? AND kind='sequence.step' AND state IN ('QUEUED','RUNNING')" +
        " AND json_extract(payload_json,'$.campaignId')=? AND json_extract(payload_json,'$.contactId')=?"
    ).get(orgId, campaignId, contactId);
    const stopped = lead.status === "Blocked" || lead.status === "NeedsReview";
    // A lead that is not stopped and already has a step queued needs nothing.
    // A stopped lead may still have a job queued (it would end lead_stopped);
    // it is reused below rather than duplicated, and runStep's per-step check
    // keeps it from sending twice either way.
    if (pending && !stopped) return Object.assign(out, { error: "already_scheduled" });
    const elig = consent.eligibility(db, contactId, now, campaign.brand_id || undefined);
    if (!elig.eligible) return Object.assign(out, { error: "not_contactable", reason: elig.reason });

    const step = (lead.step || 0) + 1;
    if (!seq[step - 1]) return Object.assign(out, { error: "sequence_complete" });
    const prior = db.prepare(
      "SELECT id, state FROM sends WHERE campaign_id=? AND contact_id=? AND step=? AND state != 'SKIPPED'" +
        " ORDER BY queued_at DESC LIMIT 1"
    ).get(campaignId, contactId, step);

    let decision = "requeued";
    if (prior && (prior.state === "QUEUED" || prior.state === "FAILED")) {
      if (!o.priorAttempt) {
        return Object.assign(out, { error: "prior_attempt_decision_required", priorSendId: prior.id, priorState: prior.state,
          message: "Step " + step + " has a " + prior.state + " attempt. Check the mailbox, then resume with prior_attempt " +
            "delivered or not_delivered." });
      }
      const note = " [reviewed by " + actor + ": " + reason.slice(0, 200) + "]";
      if (o.priorAttempt === "delivered") {
        db.prepare("UPDATE sends SET state='SENT', error=COALESCE(error,'') || ?, settled_at=? WHERE id=?").run(note, now, prior.id);
        decision = "marked_delivered";
      } else {
        db.prepare("UPDATE sends SET state='SKIPPED', skip_reason='reviewed_not_delivered', error=COALESCE(error,'') || ?, settled_at=? WHERE id=?")
          .run(note, now, prior.id);
        decision = "marked_not_delivered";
      }
    } else if (prior) {
      decision = "already_sent";       // it went out; move on rather than resend
    }

    let scheduledStep = step;
    if (decision === "marked_delivered" || decision === "already_sent") {
      advanceLead(db, orgId, runner, campaignId, contactId, lead, seq, step, now);
      scheduledStep = seq[step] ? step + 1 : null;
      // advanceLead keys the next step "seq:c:ct:n"; if that key was already
      // spent, queue it under a resume key so the lead does not stall.
      if (scheduledStep && !db.prepare(
        "SELECT 1 FROM jobs WHERE org_id=? AND kind='sequence.step' AND state IN ('QUEUED','RUNNING')" +
          " AND json_extract(payload_json,'$.campaignId')=? AND json_extract(payload_json,'$.contactId')=?"
      ).get(orgId, campaignId, contactId)) {
        runner.enqueue(db, orgId, "sequence.step", { campaignId, contactId, step: scheduledStep }, {
          runAt: now + (seq[step].delayHours || 72) * HOUR,
          idempotencyKey: "seq:" + campaignId + ":" + contactId + ":" + scheduledStep + ":resume" + now,
        });
      }
    } else {
      db.prepare("UPDATE campaign_leads SET status='Queued', exit_reason=NULL WHERE id=?").run(lead.id);
      if (!pending) {
        runner.enqueue(db, orgId, "sequence.step", { campaignId, contactId, step }, {
          runAt: now, idempotencyKey: "seq:" + campaignId + ":" + contactId + ":" + step + ":resume" + now,
        });
      }
    }
    db.prepare("INSERT INTO audit_logs (id,org_id,actor,action,detail,at) VALUES (?,?,?,?,?,?)")
      .run(id("au"), orgId, actor, "lead.resumed",
        campaignId + "/" + contactId + " from " + lead.status + " (" + (lead.exit_reason || "-") + "), " + decision +
          ", step " + (scheduledStep || "none") + ": " + reason.slice(0, 500), now);
    return Object.assign(out, { ok: true, decision, step: scheduledStep, previousStatus: lead.status });
  });
  return { ok: true, results };
}

/* What actually happened for a campaign, from the gate's own record. "sent"
 * is mail that left: SENT, plus sends later settled as BOUNCED, COMPLAINED
 * or UNSUBSCRIBED (those were delivered first). "drafted" reached nobody until
 * a person sent it from Gmail. Counters on the campaigns row are not used:
 * they counted drafts, and the legacy bulk route inflated them (ARCH-2). */
function sendCounts(db, campaignId) {
  const r = db.prepare(
    "SELECT SUM(CASE WHEN state IN ('SENT','BOUNCED','COMPLAINED','UNSUBSCRIBED') THEN 1 ELSE 0 END) sent," +
      " SUM(CASE WHEN state='DRAFTED' THEN 1 ELSE 0 END) drafted," +
      " SUM(CASE WHEN state='FAILED' THEN 1 ELSE 0 END) failed" +
      " FROM sends WHERE campaign_id=?"
  ).get(campaignId) || {};
  return { sent: r.sent || 0, drafted: r.drafted || 0, failed: r.failed || 0 };
}

function status(db, orgId, campaignId) {
  const byStatus = db
    .prepare("SELECT status, COUNT(*) n FROM campaign_leads WHERE campaign_id=? GROUP BY status")
    .all(campaignId);
  const byExit = db
    .prepare("SELECT exit_reason, COUNT(*) n FROM campaign_leads WHERE campaign_id=? AND exit_reason IS NOT NULL GROUP BY exit_reason")
    .all(campaignId);
  const sends = db
    .prepare("SELECT state, COUNT(*) n FROM sends WHERE campaign_id=? GROUP BY state")
    .all(campaignId);
  const skips = db
    .prepare("SELECT skip_reason, COUNT(*) n FROM sends WHERE campaign_id=? AND state='SKIPPED' GROUP BY skip_reason ORDER BY n DESC")
    .all(campaignId);
  const pending = db
    .prepare("SELECT COUNT(*) n FROM jobs WHERE org_id=? AND kind='sequence.step' AND state='QUEUED' AND payload_json LIKE ?")
    .get(orgId, '%"' + campaignId + '"%').n;
  const replies = db
    .prepare(
      "SELECT COUNT(*) n FROM inbound_messages i JOIN sends s ON s.id=i.send_id" +
        " WHERE s.campaign_id=? AND i.auto_reply=0"
    )
    .get(campaignId).n;
  const sent = sends.filter((s) => s.state === "SENT").reduce((a, s) => a + s.n, 0);
  return {
    leadsByStatus: byStatus.reduce((m, r) => { m[r.status] = r.n; return m; }, {}),
    exits: byExit.reduce((m, r) => { m[r.exit_reason] = r.n; return m; }, {}),
    sendsByState: sends.reduce((m, r) => { m[r.state] = r.n; return m; }, {}),
    skipReasons: skips,
    stepsPending: pending,
    realReplies: replies,
    // Reply rate over messages actually sent, excluding auto-replies.
    replyRatePct: sent ? Math.round((replies / sent) * 1000) / 10 : null,
  };
}

function registerJobs(runner) {
  runner.register("sequence.step", async (payload, ctx) => runStep(ctx.db, ctx.orgId, payload));
  // The return-date marker. It deliberately sends nothing: the lead's own
  // sequence.step job was deferred to this moment by runStep and goes through
  // the gate as normal. Running a step from here as well would send it twice,
  // because runStep relies on the job's idempotency key, not on the sends table.
  runner.register("campaign.followup", async (payload, ctx) => {
    ctx.db.prepare("INSERT INTO audit_logs (id,org_id,actor,action,detail,at) VALUES (?,?,?,?,?,?)")
      .run(id("au"), ctx.orgId, "runner", "followup.due", JSON.stringify(payload), Date.now());
    return { noted: true, resumesVia: "sequence.step" };
  });
}

module.exports = {
  render, contextFor, validateSequence, dryRunSequence, windowCheck, isInside,
  exitReason, awayUntil, runStep, enrol, resume, status, sendCounts, registerJobs, HOUR, DAY,
};
