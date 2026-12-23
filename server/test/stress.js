#!/usr/bin/env node
/* Go-live stress test. Asserts the safety invariants under adversarial input.
 *
 *   node server/test/stress.js
 *
 * This is not a load test for its own sake. Every case here is a way the
 * system could leak a message it should not have sent, or silently fail to
 * send one it should. The three invariants under test:
 *
 *   1. Generated (demo) contacts are NEVER sent to.
 *   2. Contacts without a live consent basis are NEVER sent to.
 *   3. Nothing is sent while disarmed, and arming is refused until the
 *      readiness gate passes.
 *
 * Plus the operational properties: caps hold under concurrency, rates use the
 * right denominator, skips are always recorded, unsubscribe is immediate and
 * org-wide, and a large import stays correct and bounded in time.
 */
"use strict";
require("./support/clean-env.js"); // QA-17: no real credentials or auth settings from the shell
const { finish } = require("./support/exit.js");

const fs = require("fs");
const os = require("os");
const path = require("path");
const { open, id } = require("../data/db.js");
const consent = require("../compliance/consent.js");
const sending = require("../sending/sending.js");
const importer = require("../data/importer.js");
const readiness = require("../compliance/readiness.js");

let pass = 0, fail = 0;
const failures = [];
function ok(name, cond, detail) {
  if (cond) { pass++; console.log("  \x1b[32mPASS\x1b[0m " + name); }
  else {
    fail++; failures.push(name + (detail ? " — " + detail : ""));
    console.log("  \x1b[31mFAIL\x1b[0m " + name + (detail ? " — " + detail : ""));
  }
}
function section(t) { console.log("\n\x1b[1m" + t + "\x1b[0m"); }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "drd-stress-"));
const dbFile = path.join(tmp, "stress.db");

function freshOrg(db, opts) {
  const o = opts || {};
  const orgId = "org_" + Math.random().toString(36).slice(2, 8);
  db.prepare(
    "INSERT INTO organizations (id,name,plan,credits_included,credits_used,autopilot,created_at,send_armed,demo_data,legal_name,mailing_address,contact_email)" +
      " VALUES (?,?,'Growth',5000,0,1,?,?,0,?,?,?)"
  ).run(orgId, "Stress Org", Date.now(), o.armed ? 1 : 0,
    o.identified === false ? null : "Stress Org Inc.",
    o.identified === false ? null : "1 Example St, Toronto ON, Canada",
    o.identified === false ? null : "contact@example.invalid");
  return orgId;
}

function mkCompany(db, origin) {
  const cid = id("co");
  db.prepare("INSERT INTO companies (id,name,domain,industry,country,origin) VALUES (?,?,?,?,?,?)")
    .run(cid, "Co " + cid, cid + ".example", "EdTech", "Canada", origin);
  return cid;
}

function mkContact(db, companyId, origin, email) {
  const ctid = id("ct");
  db.prepare("INSERT INTO contacts (id,company_id,name,title,email,origin) VALUES (?,?,?,?,?,?)")
    .run(ctid, companyId, "Person " + ctid, "Director", email || ctid + "@" + companyId + ".example", origin);
  return ctid;
}

function grantConsent(db, orgId, contactId, basis, capturedAt, brandId) {
  const at = capturedAt || Date.now();
  db.prepare(
    "INSERT INTO consents (id,contact_id,org_id,brand_id,basis,source_url,source_note,evidence_ref,role_relevance," +
      "anti_solicitation_checked,captured_at,captured_by,expires_at,created_at)" +
      " VALUES (?,?,?,?,?,?,?,?,?,1,?,?,?,?)"
  ).run(id("cs"), contactId, orgId, brandId || null, basis, "https://example.invalid/staff", "stress",
    "evidence/x.png", "role relevant", at, "stress", consent.expiryFor(basis, at), Date.now());
}

function mkMailbox(db, orgId, over) {
  const o = over || {};
  const mid = id("mb");
  db.prepare(
    "INSERT INTO mailboxes (id,org_id,address,display_name,provider,daily_cap,min_gap_seconds,timezone,status,created_at)" +
      " VALUES (?,?,?,?,?,?,?,?,?,?)"
  ).run(mid, orgId, o.address || mid + "@sender.example", "Sender",
    o.provider || "dryrun", o.daily_cap === undefined ? 50 : o.daily_cap,
    o.min_gap_seconds === undefined ? 0 : o.min_gap_seconds,
    o.timezone || "UTC", o.status || "Active", Date.now());
  return mid;
}

(async function main() {
  const db = open(dbFile);
  process.env.DRD_PUBLIC_URL = "https://leads.example.invalid";

  // ============================================ 1. demo data is unsendable
  section("Invariant 1 — generated data can never be sent to");
  {
    const orgId = freshOrg(db, { armed: true });
    mkMailbox(db, orgId);
    const co = mkCompany(db, "demo");
    const demoContact = mkContact(db, co, "demo");
    // Deliberately give it every reason to be sendable: full consent, armed
    // org, active mailbox. Only `origin` should stop it.
    grantConsent(db, orgId, demoContact, "express");
    const r = await sending.send(db, orgId, { contactId: demoContact, subject: "hi", body: "hello" });
    ok("demo contact with express consent is still skipped", r.state === "SKIPPED", "state=" + r.state);
    ok("skip reason names demo data", r.skip_reason === "demo_contact", "reason=" + r.skip_reason);

    const sent = db.prepare("SELECT COUNT(*) n FROM sends WHERE contact_id=? AND state='SENT'").get(demoContact).n;
    ok("no SENT row exists for a demo contact", sent === 0, "sent rows=" + sent);

    // And the skip is recorded, not swallowed.
    const skips = db.prepare("SELECT COUNT(*) n FROM sends WHERE contact_id=? AND state='SKIPPED'").get(demoContact).n;
    ok("the refusal is recorded as a row", skips === 1, "skip rows=" + skips);
  }

  // ======================================= 2. consent gates every send
  section("Invariant 2 — no live consent basis, no send");
  {
    const orgId = freshOrg(db, { armed: true });
    mkMailbox(db, orgId);
    const co = mkCompany(db, "import");

    const noConsent = mkContact(db, co, "import");
    let r = await sending.send(db, orgId, { contactId: noConsent, subject: "s", body: "b" });
    ok("contact with no consent row is skipped", r.skip_reason === "no_consent_record", "reason=" + r.skip_reason);

    // Expired implied-inquiry consent: captured 200 days ago, 180-day clock.
    const expired = mkContact(db, co, "import");
    grantConsent(db, orgId, expired, "implied_inquiry", Date.now() - 200 * consent.DAY);
    r = await sending.send(db, orgId, { contactId: expired, subject: "s", body: "b" });
    ok("expired implied-inquiry consent is skipped", r.skip_reason === "consent_expired", "reason=" + r.skip_reason);

    // Still inside the window.
    const fresh = mkContact(db, co, "import");
    grantConsent(db, orgId, fresh, "implied_inquiry", Date.now() - 10 * consent.DAY);
    r = await sending.send(db, orgId, { contactId: fresh, subject: "s", body: "b" });
    ok("consent inside its window sends", r.state === "SENT", "state=" + r.state + " " + (r.skip_reason || ""));

    // Transaction basis: 24 months, so 400 days ago is still live.
    const txn = mkContact(db, co, "import");
    grantConsent(db, orgId, txn, "implied_transaction", Date.now() - 400 * consent.DAY);
    const e = consent.eligibility(db, txn);
    ok("24-month transaction basis still live at 400 days", e.eligible === true, e.reason);

    // ...but not at 800 days.
    const oldTxn = mkContact(db, co, "import");
    grantConsent(db, orgId, oldTxn, "implied_transaction", Date.now() - 800 * consent.DAY);
    ok("transaction basis expired at 800 days", consent.eligibility(db, oldTxn).reason === "consent_expired");

    // Revocation beats an unexpired basis.
    const revoked = mkContact(db, co, "import");
    grantConsent(db, orgId, revoked, "express");
    db.prepare("UPDATE consents SET revoked_at=? WHERE contact_id=?").run(Date.now(), revoked);
    ok("revoked consent blocks sending", consent.eligibility(db, revoked).reason === "consent_revoked");
  }

  // =============================================== 3. arming is a real gate
  section("Invariant 3 — disarmed means nothing leaves");
  {
    const orgId = freshOrg(db, { armed: false });
    mkMailbox(db, orgId);
    const co = mkCompany(db, "import");
    const c = mkContact(db, co, "import");
    grantConsent(db, orgId, c, "express");
    const r = await sending.send(db, orgId, { contactId: c, subject: "s", body: "b" });
    ok("fully eligible contact is skipped while disarmed", r.skip_reason === "not_armed", "reason=" + r.skip_reason);

    // Arming is refused while blocking checks fail (no clearance recorded,
    // demo data present elsewhere, DNS unverifiable in this sandbox).
    const armed = await readiness.arm(db, orgId, true, "stress", { skipDns: true });
    ok("arm() refuses while readiness checks fail", armed.ok === false && armed.armed === false,
      JSON.stringify(armed).slice(0, 120));
    const still = db.prepare("SELECT send_armed FROM organizations WHERE id=?").get(orgId).send_armed;
    ok("refused arm leaves send_armed at 0", still === 0, "send_armed=" + still);
  }

  // ====================================================== 4. caps hold
  section("Budget authority — caps hold and are counted in one place");
  {
    const orgId = freshOrg(db, { armed: true });
    const mb = mkMailbox(db, orgId, { daily_cap: 10, min_gap_seconds: 0 });
    const co = mkCompany(db, "import");
    const contacts = [];
    for (let i = 0; i < 25; i++) {
      const c = mkContact(db, co, "import", "cap" + i + "@capco.example");
      grantConsent(db, orgId, c, "express");
      contacts.push(c);
    }
    let sent = 0, skippedCap = 0;
    for (const c of contacts) {
      const r = await sending.send(db, orgId, { contactId: c, subject: "s", body: "b" });
      if (r.state === "SENT") sent++;
      else if (r.skip_reason === "all_mailboxes_at_cap" || r.skip_reason === "mailbox_throttled") skippedCap++;
    }
    ok("exactly the cap was sent, not one more", sent === 10, "sent=" + sent);
    ok("the other 15 were skipped with a cap reason", skippedCap === 15, "skipped=" + skippedCap);
    ok("countSentToday agrees with the cap", sending.countSentToday(db, mb) === 10,
      "counted=" + sending.countSentToday(db, mb));

    // A second campaign must NOT get its own fresh allowance — the documented
    // Smartlead behaviour this is designed to avoid.
    const extra = mkContact(db, co, "import", "extra@capco.example");
    grantConsent(db, orgId, extra, "express");
    const r2 = await sending.send(db, orgId, { contactId: extra, campaignId: null, subject: "s", body: "b" });
    ok("a different campaign does not reset the mailbox cap", r2.state === "SKIPPED", "state=" + r2.state);
  }

  // ============================================ 5. minimum gap is honoured
  section("Throttling — the minimum gap is enforced and reported");
  {
    const orgId = freshOrg(db, { armed: true });
    mkMailbox(db, orgId, { daily_cap: 100, min_gap_seconds: 3600 });
    const co = mkCompany(db, "import");
    const a = mkContact(db, co, "import", "gap1@gapco.example");
    const b = mkContact(db, co, "import", "gap2@gapco.example");
    grantConsent(db, orgId, a, "express");
    grantConsent(db, orgId, b, "express");
    const r1 = await sending.send(db, orgId, { contactId: a, subject: "s", body: "b" });
    const r2 = await sending.send(db, orgId, { contactId: b, subject: "s", body: "b" });
    ok("first send goes", r1.state === "SENT", r1.skip_reason || "");
    ok("second send inside the gap is skipped, not dropped", r2.state === "SKIPPED" && !!r2.skip_reason,
      "state=" + r2.state);
  }

  // ======================================= 6. rate denominators are correct
  section("Rates — denominator is messages sent, not list size");
  {
    const orgId = freshOrg(db, { armed: true });
    const mb = mkMailbox(db, orgId, { daily_cap: 1000, min_gap_seconds: 0 });
    const co = mkCompany(db, "import");
    // Send all 50 FIRST, then record one bounce. Order matters: earlier
    // versions bounced during the run and the mailbox correctly paused itself
    // the moment the rate became actionable (1/20 = 5%, over the 4% line).
    // That is the right behaviour, but it measures the pause, not the
    // denominator. Keep the two concerns apart.
    const sentIds = [];
    for (let i = 0; i < 50; i++) {
      const c = mkContact(db, co, "import", "rate" + i + "@rateco.example");
      grantConsent(db, orgId, c, "express");
      const r = await sending.send(db, orgId, { contactId: c, subject: "s", body: "b" });
      if (r.state === "SENT") sentIds.push(r.id);
    }
    ok("all 50 sent with no premature pause", sentIds.length === 50, "sent=" + sentIds.length);
    sending.settle(db, orgId, sentIds[0], "BOUNCED", "550 no such user");
    const rates = sending.rates(db, mb);
    // The point: 1/50 = 2%. A list-size denominator would report 1/10000 =
    // 0.01% and hide a real problem until the domain was already damaged.
    ok("bounce rate is 1/50 = 2%, not 1/10000 = 0.01%", Math.abs(rates.bouncePct - 2) < 0.01,
      "bouncePct=" + rates.bouncePct.toFixed(3));
    ok("2% stays below the 4% pause line, so the mailbox keeps running",
      db.prepare("SELECT status FROM mailboxes WHERE id=?").get(mb).status === "Active");
    ok("rate is actionable above the sample floor", rates.actionable === true, "sent=" + rates.sent);

    // Small samples must not trigger anything.
    const orgId2 = freshOrg(db, { armed: true });
    const mb2 = mkMailbox(db, orgId2, { min_gap_seconds: 0 });
    const co2 = mkCompany(db, "import");
    const one = mkContact(db, co2, "import", "solo@soloco.example");
    grantConsent(db, orgId2, one, "express");
    const sr = await sending.send(db, orgId2, { contactId: one, subject: "s", body: "b" });
    sending.settle(db, orgId2, sr.id, "BOUNCED", "550");
    const r2 = sending.rates(db, mb2);
    ok("1 bounce out of 1 send is 100% but not actionable", r2.bouncePct === 100 && r2.actionable === false);
    const mbState = db.prepare("SELECT status FROM mailboxes WHERE id=?").get(mb2).status;
    ok("a healthy mailbox is not paused by a tiny sample", mbState === "Active", "status=" + mbState);
  }

  // ================================== 7. auto-pause and alert on bad rates
  section("Warn before pause — and never pause silently");
  {
    const orgId = freshOrg(db, { armed: true });
    const mb = mkMailbox(db, orgId, { daily_cap: 1000, min_gap_seconds: 0, address: "pause@sender.example" });
    const co = mkCompany(db, "import");
    for (let i = 0; i < 40; i++) {
      const c = mkContact(db, co, "import", "p" + i + "@pauseco.example");
      grantConsent(db, orgId, c, "express");
      const r = await sending.send(db, orgId, { contactId: c, subject: "s", body: "b" });
      // 10% bounce: well past the 4% pause threshold.
      if (i % 10 === 0 && r.state === "SENT") sending.settle(db, orgId, r.id, "BOUNCED", "550");
    }
    const st = db.prepare("SELECT status,pause_reason FROM mailboxes WHERE id=?").get(mb);
    ok("mailbox paused once bounces passed the threshold", st.status === "Paused", "status=" + st.status);
    ok("the pause records a reason", !!st.pause_reason, "reason=" + st.pause_reason);
    const alerts = sending.openAlerts(db, orgId);
    ok("a critical alert was raised", alerts.some((a) => a.kind === "mailbox_paused" && a.severity === "critical"),
      "alerts=" + alerts.map((a) => a.kind).join(","));
    // And a paused mailbox stops being used.
    const nxt = mkContact(db, co, "import", "after@pauseco.example");
    grantConsent(db, orgId, nxt, "express");
    const r = await sending.send(db, orgId, { contactId: nxt, subject: "s", body: "b" });
    ok("no sends go through a paused mailbox", r.state === "SKIPPED" && r.skip_reason === "no_active_mailbox",
      "state=" + r.state + " reason=" + r.skip_reason);
  }

  // ============================ 7b. health thresholds at their exact lines
  // QA-4: enforceHealth at the boundaries. Rows are written straight into
  // sends so each case has an exact rate: 19 vs 20 sends (the sample floor),
  // bounce 1.99/2.00/3.99/4.00 %, complaint 0.1/0.3 %, and a window that
  // drops sends older than 7 days.
  section("Health thresholds hold at their exact lines (QA-4)");
  {
    const DAY = 86400000;
    const NOW = Date.now();
    const co = mkCompany(db, "import");
    const ct = mkContact(db, co, "import", "health@healthco.example");
    const ins = db.prepare("INSERT INTO sends (id,org_id,contact_id,mailbox_id,state,queued_at,attempted_at) VALUES (?,?,?,?,?,?,?)");
    // One fresh org and mailbox per case; rows as { state: count }, at `at`.
    const run = (label, rows, at) => {
      const orgId = freshOrg(db, { armed: true });
      const address = "qa4-" + label.replace(/[^\w]+/g, "-") + "@sender.example";
      const mb = mkMailbox(db, orgId, { address });
      db.exec("BEGIN");
      for (const [state, n] of Object.entries(rows)) {
        for (let i = 0; i < n; i++) ins.run(id("sn"), orgId, ct, mb, state, at || NOW, at || NOW);
      }
      db.exec("COMMIT");
      const res = sending.enforceHealth(db, orgId, mb, NOW);
      const kinds = db.prepare("SELECT kind FROM alerts WHERE org_id=? AND subject=?").all(orgId, address).map((a) => a.kind).sort();
      const status = db.prepare("SELECT status FROM mailboxes WHERE id=?").get(mb).status;
      return { res, kinds, status, detail: label + ": " + JSON.stringify({ kinds, status, rates: res.rates }) };
    };
    const none = (o) => o.kinds.length === 0 && o.status === "Active" && o.res.paused === false;

    // The sample floor: 20 sends.
    let o = run("floor-19", { SENT: 18, BOUNCED: 1 });
    ok("19 sends with one bounce (5.3%): below the floor, no alert and no pause", none(o) && o.res.rates.actionable === false, o.detail);
    o = run("floor-19-all-bounced", { BOUNCED: 19 });
    ok("19 sends all bounced: still below the floor, nothing fires", none(o), o.detail);
    o = run("floor-20", { SENT: 19, BOUNCED: 1 });
    ok("20 sends with one bounce (5%): actionable, and the mailbox pauses",
      o.res.rates.actionable === true && o.status === "Paused" && o.kinds.join() === "mailbox_paused", o.detail);

    // Bounce warn line 2%, pause line 4%.
    o = run("bounce-1.99", { SENT: 9801, BOUNCED: 199 });
    ok("bounce 1.99%: no alert", Math.abs(o.res.rates.bouncePct - 1.99) < 1e-9 && none(o), o.detail);
    o = run("bounce-2.00", { SENT: 49, BOUNCED: 1 });
    ok("bounce 2.00%: a warning, no pause", o.kinds.join() === "bounce_rate_warn" && o.status === "Active", o.detail);
    o = run("bounce-3.99", { SENT: 9601, BOUNCED: 399 });
    ok("bounce 3.99%: still a warning, no pause", Math.abs(o.res.rates.bouncePct - 3.99) < 1e-9 &&
      o.kinds.join() === "bounce_rate_warn" && o.status === "Active", o.detail);
    o = run("bounce-4.00", { SENT: 48, BOUNCED: 2 });
    ok("bounce 4.00%: paused, with a critical alert", o.status === "Paused" && o.res.reason === "Bounce" &&
      o.kinds.join() === "mailbox_paused", o.detail);

    // Complaint warn line 0.1%, pause line 0.3%.
    o = run("complaint-below-0.1", { SENT: 1000, COMPLAINED: 1 });
    ok("complaint 0.0999% (1 in 1001): no alert", o.res.rates.complaintPct < 0.1 && none(o), o.detail);
    o = run("complaint-0.1", { SENT: 999, COMPLAINED: 1 });
    ok("complaint 0.1%: a warning, no pause", o.kinds.join() === "complaint_rate_warn" && o.status === "Active", o.detail);
    o = run("complaint-below-0.3", { SENT: 998, COMPLAINED: 3 });
    ok("complaint 0.2997% (3 in 1001): a warning, no pause", o.res.rates.complaintPct < 0.3 &&
      o.kinds.join() === "complaint_rate_warn" && o.status === "Active", o.detail);
    o = run("complaint-0.3", { SENT: 997, COMPLAINED: 3 });
    ok("complaint 0.3%: paused, with a critical alert", o.status === "Paused" && o.res.reason === "Complaint" &&
      o.kinds.join() === "mailbox_paused", o.detail);

    // The 7-day window rolls: old sends drop out of both numerator and floor.
    o = run("window-old", { SENT: 40, BOUNCED: 10 }, NOW - 7 * DAY - 1000);
    ok("sends just over 7 days old drop out: 25% bounce, nothing fires", none(o) && o.res.rates.sent === 0, o.detail);
    o = run("window-edge", { SENT: 40, BOUNCED: 10 }, NOW - 7 * DAY + 1000);
    ok("the same sends just inside 7 days still pause the mailbox", o.status === "Paused" && o.res.rates.sent === 50, o.detail);
  }

  // ================================= 8. unsubscribe is immediate, org-wide
  section("Unsubscribe — immediate, and covers every brand");
  {
    const orgId = freshOrg(db, { armed: true });
    mkMailbox(db, orgId, { min_gap_seconds: 0 });
    const coA = mkCompany(db, "import");
    const shared = "shared.person@unsubco.example";
    const c1 = mkContact(db, coA, "import", shared);
    grantConsent(db, orgId, c1, "express");
    const s1 = await sending.send(db, orgId, { contactId: c1, subject: "s", body: "b" });
    ok("message sent before unsubscribe", s1.state === "SENT", s1.skip_reason || "");
    ok("body carries an unsubscribe link",
      /\/u\//.test(db.prepare("SELECT body FROM sends WHERE id=?").get(s1.id).body || ""));
    ok("body carries sender identification",
      /Stress Org Inc\./.test(db.prepare("SELECT body FROM sends WHERE id=?").get(s1.id).body || ""));

    const token = sending.unsubToken(db, orgId, c1);
    const u = sending.unsubscribe(db, orgId, token);
    ok("unsubscribe succeeds", u.ok === true, JSON.stringify(u));
    ok("unsubscribe is honoured immediately", !!u.at);

    const again = await sending.send(db, orgId, { contactId: c1, subject: "s", body: "b" });
    ok("no further sends after unsubscribe", again.state === "SKIPPED", "state=" + again.state);
    ok("the reason is suppression", again.skip_reason === "suppressed", "reason=" + again.skip_reason);

    // A second contact row with the SAME address, under a different brand's
    // company, must also be blocked — this is the cross-brand property.
    const coB = mkCompany(db, "import");
    const c2 = mkContact(db, coB, "import", shared);
    grantConsent(db, orgId, c2, "express");
    const other = await sending.send(db, orgId, { contactId: c2, subject: "s", body: "b" });
    ok("the same address under another brand is also suppressed",
      other.state === "SKIPPED" && other.skip_reason === "suppressed",
      "state=" + other.state + " reason=" + other.skip_reason);

    ok("consent rows were revoked by the unsubscribe",
      db.prepare("SELECT COUNT(*) n FROM consents WHERE contact_id=? AND revoked_at IS NOT NULL").get(c1).n === 1);
  }

  // ============================ 9. bounces and complaints suppress at once
  section("Bounces and complaints suppress immediately");
  {
    const orgId = freshOrg(db, { armed: true });
    mkMailbox(db, orgId, { min_gap_seconds: 0 });
    const co = mkCompany(db, "import");
    const c = mkContact(db, co, "import", "bouncer@bounceco.example");
    grantConsent(db, orgId, c, "express");
    const r = await sending.send(db, orgId, { contactId: c, subject: "s", body: "b" });
    sending.settle(db, orgId, r.id, "BOUNCED", "550 user unknown");
    const again = await sending.send(db, orgId, { contactId: c, subject: "s", body: "b" });
    ok("a bounced address is not retried", again.skip_reason === "suppressed", "reason=" + again.skip_reason);

    const c2 = mkContact(db, co, "import", "complainer@bounceco.example");
    grantConsent(db, orgId, c2, "express");
    const r2 = await sending.send(db, orgId, { contactId: c2, subject: "s", body: "b" });
    sending.settle(db, orgId, r2.id, "COMPLAINED", "spam report");
    ok("a complaining address is suppressed",
      (await sending.send(db, orgId, { contactId: c2, subject: "s", body: "b" })).skip_reason === "suppressed");
  }

  // ================================= 10. missing identification blocks send
  section("CASL identification is not optional");
  {
    const orgId = freshOrg(db, { armed: true, identified: false });
    mkMailbox(db, orgId, { min_gap_seconds: 0 });
    const co = mkCompany(db, "import");
    const c = mkContact(db, co, "import", "noid@noidco.example");
    grantConsent(db, orgId, c, "express");
    const r = await sending.send(db, orgId, { contactId: c, subject: "s", body: "b" });
    ok("send refused without sender identification",
      r.state === "SKIPPED" && r.skip_reason === "missing_sender_identification",
      "state=" + r.state + " reason=" + r.skip_reason);
    ok("a critical alert explains why",
      sending.openAlerts(db, orgId).some((a) => a.kind === "missing_identification"));
  }

  // =========================================== 11. import rejects bad rows
  section("Import — provenance required, every rejection explained");
  {
    const orgId = freshOrg(db);
    const noProv = "email,name,company\na@b.example,A,B\n";
    let res = await importer.importCsv(db, orgId, noProv, { skipMx: true });
    ok("a file without consent columns is rejected whole", res.ok === false && res.error === "missing_required_columns",
      JSON.stringify(res).slice(0, 100));
    ok("the missing columns are named", (res.missing || []).includes("consent_basis"));

    const today = new Date().toISOString().slice(0, 10);
    const csv = [
      "email,name,company,consent_basis,consent_captured_at,consent_source,consent_evidence,role_relevance,anti_solicitation_checked",
      // good: express
      "good1@importco.example,Good One,ImportCo,express," + today + ",Signed up at event,,,",
      // good: publication with full evidence
      "good2@importco.example,Good Two,ImportCo,implied_publication," + today + ",https://importco.example/staff,evidence/s.png,Role relevant,yes",
      // bad: publication missing the anti-solicitation check
      "bad1@importco.example,Bad One,ImportCo,implied_publication," + today + ",https://importco.example/staff,evidence/s.png,Role relevant,no",
      // bad: publication with a non-URL source
      "bad2@importco.example,Bad Two,ImportCo,implied_publication," + today + ",bought a list,evidence/s.png,Role,yes",
      // bad: unknown basis
      "bad3@importco.example,Bad Three,ImportCo,purchased_list," + today + ",a vendor,,,",
      // bad: already-expired inquiry consent
      "bad4@importco.example,Bad Four,ImportCo,implied_inquiry,2019-01-01,Enquired long ago,,,",
      // bad: malformed email
      "not-an-email,Bad Five,ImportCo,express," + today + ",Signed up,,,",
      // bad: missing name
      "bad6@importco.example,,ImportCo,express," + today + ",Signed up,,,",
      // bad: unparseable date
      "bad7@importco.example,Bad Seven,ImportCo,express,whenever,Signed up,,,",
      // bad: duplicate of good1
      "good1@importco.example,Dup,ImportCo,express," + today + ",Signed up,,,",
      "",
    ].join("\n");
    res = await importer.importCsv(db, orgId, csv, { skipMx: true, actor: "stress" });
    ok("import succeeded", res.ok === true, JSON.stringify(res).slice(0, 120));
    ok("exactly the 2 valid rows were accepted", res.accepted === 2, "accepted=" + res.accepted);
    ok("the 8 bad rows were rejected", res.rejected === 8, "rejected=" + res.rejected);
    ok("a purchased-list basis is rejected", !!res.rejectedByReason.consent_invalid, JSON.stringify(res.rejectedByReason));
    ok("already-expired consent is rejected", !!res.rejectedByReason.consent_already_expired);
    ok("a malformed address is rejected", !!res.rejectedByReason.invalid_email_syntax);
    ok("an in-file duplicate is rejected", !!res.rejectedByReason.duplicate_in_file);
    ok("every rejection carries a line number",
      res.rejectedRows.every((r) => Number.isFinite(r.line)));
    ok("verification is reported as skipped, not assumed", res.verificationSkipped === true);

    // The accepted rows are genuinely sendable; the rejected ones absent.
    const imported = db.prepare("SELECT id,email FROM contacts WHERE origin='import' AND email LIKE '%@importco.example'").all();
    ok("only accepted rows exist in the database", imported.length === 2, "found=" + imported.length);
    for (const c of imported) {
      const e = consent.eligibility(db, c.id);
      ok("imported contact " + c.email + " is eligible", e.eligible === true, e.reason);
    }
  }

  // =================================== 11b. CSV edge cases (QA-11)
  section("Import — CSV edge cases parse as RFC 4180 says (QA-11)");
  {
    const P = importer.parseCsv;
    const one = (text) => P(text).records;
    let r = one('email,name\n"a@x.example","Smith, Jane"\n');
    ok("a quoted comma stays in its field", r.length === 1 && r[0].name === "Smith, Jane", JSON.stringify(r));
    r = one('email,name\na@x.example,"Line one\nline two"\nb@x.example,B\n');
    ok("an embedded newline stays in its field, and the next row still parses",
      r.length === 2 && r[0].name === "Line one\nline two" && r[1].email === "b@x.example", JSON.stringify(r));
    r = one('email,name\na@x.example,"She said ""yes"""\n');
    ok("doubled quotes are one quote", r[0].name === 'She said "yes"', JSON.stringify(r));
    r = one("email,name\r\na@x.example,A\r\nb@x.example,B\r\n");
    ok("CRLF line endings", r.length === 2 && r[1].name === "B", JSON.stringify(r));
    r = one("email,name\ra@x.example,A\rb@x.example,B\r");
    ok("lone CR line endings (old Mac exports) are rows too", r.length === 2 && r[0].email === "a@x.example" && r[1].name === "B", JSON.stringify(r));
    r = one("email,name\r\na@x.example,\"A\r\nB\"\r\n");
    ok("a CRLF inside quotes is kept", r.length === 1 && r[0].name === "A\r\nB", JSON.stringify(r));
    const bom = P("﻿email,name\na@x.example,A\n");
    ok("a UTF-8 BOM does not hide the first column", bom.header[0] === "email" && bom.records[0].email === "a@x.example", JSON.stringify(bom.header));
    const hdr = P("  Email , Consent Basis ,NAME\na@x.example,express,A\n");
    ok("header whitespace and case are normalised", hdr.header.join() === "email,consent_basis,name" && hdr.records[0].consent_basis === "express",
      JSON.stringify(hdr.header));
    r = one("email,name\na@x.example,A\n\n,\nb@x.example,B\n");
    ok("blank and all-empty rows are skipped", r.length === 2, JSON.stringify(r));
    r = one("email,name,title\na@x.example,A\n");
    ok("a short row gets empty strings, not undefined", r[0].title === "", JSON.stringify(r));
    r = one("email,name\na@x.example,A");
    ok("a last row without a newline is kept", r.length === 1 && r[0].name === "A");

    // End to end through importCsv.
    const orgId = freshOrg(db);
    const today = new Date().toISOString().slice(0, 10);
    db.prepare("INSERT INTO suppressions (id,org_id,type,value,reason,scope,created_at) VALUES (?,?,'Person','gone@edgeco.example','Unsubscribed','Global',?)")
      .run("sup_" + orgId, orgId, Date.now());
    const head = "Email,Name,Company,Consent_Basis,Consent_Captured_At,Consent_Source";
    const csvText = "﻿" + [head,
      '"quoted@edgeco.example","Smith, Jane",EdgeCo,express,' + today + ',"Signed up, at an event"',
      'formula@edgeco.example,"=HYPERLINK(""http://x.example"")",EdgeCo,express,' + today + ",Signed up",
      "Gone@EdgeCo.example,Gone Person,EdgeCo,express," + today + ",Signed up",
      "crlf@edgeco.example,Crlf Person,EdgeCo,express," + today + ",Signed up",
    ].join("\r\n") + "\r\n";
    const res = await importer.importCsv(db, orgId, csvText, { skipMx: true });
    ok("a BOM, mixed-case headers and CRLF import cleanly", res.ok === true && res.accepted === 3, JSON.stringify(res).slice(0, 200));
    ok("a suppressed address in the file is rejected with a reason",
      res.rejectedByReason.suppressed === 1 && res.rejectedRows.some((x) => x.reason === "suppressed" && /gone@edgeco/i.test(JSON.stringify(x))),
      JSON.stringify(res.rejectedRows));
    const stored = db.prepare("SELECT name FROM contacts WHERE email='formula@edgeco.example'").get();
    // Formula cells are stored as given and neutralised on export (csvCell,
    // client.test.js QA-12). Pinned so a change either way is noticed.
    ok("a formula cell is stored verbatim (neutralised on export, not here)", stored && stored.name === '=HYPERLINK("http://x.example")', JSON.stringify(stored));
    ok("a quoted comma reaches the contact row", (db.prepare("SELECT name FROM contacts WHERE email='quoted@edgeco.example'").get() || {}).name === "Smith, Jane");

    // Not UTF-8: a Latin-1 file decoded as UTF-8 turns é into U+FFFD. The
    // importer receives a string, so it cannot recover the byte; pinned.
    const latin1 = Buffer.from(head + "\nlatin@edgeco.example,Jos\xe9 Latin,EdgeCo,express," + today + ",Signed up\n", "latin1").toString("utf8");
    const res3 = await importer.importCsv(db, orgId, latin1, { skipMx: true });
    const lat = db.prepare("SELECT name FROM contacts WHERE email='latin@edgeco.example'").get();
    ok("a Latin-1 file is accepted with U+FFFD in place of the lost character (pinned)",
      res3.ok === true && lat && lat.name === "Jos� Latin", JSON.stringify(lat));
  }

  // ======================================= 12. large import stays correct
  section("Scale — a large import stays correct and bounded");
  {
    const orgId = freshOrg(db);
    const today = new Date().toISOString().slice(0, 10);
    const N = 5000;
    const rows = ["email,name,company,consent_basis,consent_captured_at,consent_source"];
    for (let i = 0; i < N; i++) {
      rows.push("bulk" + i + "@bulkco" + (i % 50) + ".example,Person " + i + ",Bulk " + (i % 50) +
        ",express," + today + ",Signed up at conference");
    }
    // 100 deliberate duplicates of earlier rows.
    for (let i = 0; i < 100; i++) rows.push("bulk" + i + "@bulkco" + (i % 50) + ".example,Dup,Bulk,express," + today + ",Dup");
    const t0 = Date.now();
    const res = await importer.importCsv(db, orgId, rows.join("\n") + "\n", { skipMx: true });
    const ms = Date.now() - t0;
    ok(N + " unique rows accepted", res.accepted === N, "accepted=" + res.accepted);
    ok("100 duplicates rejected", res.rejectedByReason.duplicate_in_file === 100,
      "dups=" + res.rejectedByReason.duplicate_in_file);
    ok("companies deduplicated by domain to 50",
      db.prepare("SELECT COUNT(*) n FROM companies WHERE domain LIKE 'bulkco%'").get().n === 50,
      "companies=" + db.prepare("SELECT COUNT(*) n FROM companies WHERE domain LIKE 'bulkco%'").get().n);
    ok("import of " + N + " rows completed under 30s", ms < 30000, ms + "ms");
    console.log("       (" + N + " rows in " + ms + "ms, " + Math.round(N / (ms / 1000)) + " rows/sec)");

    // Re-importing the same file must attach, not duplicate.
    const res2 = await importer.importCsv(db, orgId, rows.slice(0, 101).join("\n") + "\n", { skipMx: true });
    ok("re-import attaches to existing contacts instead of duplicating",
      res2.inserted === 0 && res2.attachedToExisting === 100,
      "inserted=" + res2.inserted + " attached=" + res2.attachedToExisting);
  }

  // ========================================== 13. skip report is complete
  section("Observability — no skip is silent");
  {
    const orgId = freshOrg(db, { armed: false });
    const co = mkCompany(db, "import");
    for (let i = 0; i < 5; i++) {
      const c = mkContact(db, co, "import", "sk" + i + "@skipco.example");
      grantConsent(db, orgId, c, "express");
      await sending.send(db, orgId, { contactId: c, subject: "s", body: "b" });
    }
    const rep = sending.skipReport(db, orgId);
    const total = rep.reduce((s, r) => s + r.n, 0);
    ok("all 5 skips appear in the report", total === 5, "total=" + total);
    ok("the report names the reason", rep[0] && rep[0].reason === "not_armed", JSON.stringify(rep));
  }

  // ============================================ 14. readiness gate honesty
  section("Readiness gate — blocks for the right reasons");
  {
    const orgId = freshOrg(db, { identified: false });
    const r = await readiness.evaluate(db, orgId, { skipDns: true });
    ok("gate runs", r.ok === true);
    ok("gate refuses to arm an unconfigured org", r.canArm === false);
    const keys = r.checks.filter((c) => c.status !== "pass").map((c) => c.key);
    ok("identification failure is reported", keys.includes("sender_identification"), keys.join(","));
    ok("no real contacts is reported", keys.includes("has_real_contacts"), keys.join(","));
    ok("no mailbox is reported", keys.includes("has_active_mailbox"), keys.join(","));
    ok("missing clearance is reported", keys.includes("clearance_recorded"), keys.join(","));
    ok("every failing check carries a remedy",
      r.checks.filter((c) => c.status === "fail").every((c) => c.remedy && c.remedy.length > 20));
    ok("the gate states it is not a legal opinion", /not a legal opinion/i.test(r.disclaimer));

    // Now satisfy everything and confirm it can arm.
    const orgId2 = freshOrg(db);
    mkMailbox(db, orgId2, { min_gap_seconds: 0 });
    const co = mkCompany(db, "import");
    const c = mkContact(db, co, "import", "ready@readyco.example");
    grantConsent(db, orgId2, c, "express");
    db.prepare("INSERT INTO clearances (id,org_id,subject,granted_by,recorded_by,note,at) VALUES (?,?,?,?,?,?,?)")
      .run(id("cl"), orgId2, "Outbound activation", "Counsel and CPA", "stress", "recorded by stress test", Date.now());
    const r2 = await readiness.evaluate(db, orgId2, { skipDns: true });
    const blocking = r2.checks.filter((c2) => c2.blocking && c2.status !== "pass");
    // DNS is skipped in this sandbox, so email_authentication is unverified —
    // which must still block. That is the correct, conservative outcome.
    ok("DNS-unverifiable authentication still blocks arming",
      blocking.some((b) => b.key === "email_authentication"),
      blocking.map((b) => b.key + "=" + b.status).join(","));
    const armRes = await readiness.arm(db, orgId2, true, "stress", { skipDns: true });
    ok("arming is refused while authentication is unverified", armRes.ok === false);
  }

  // ================= 14b. every blocking check blocks on its own (QA-3)
  // Start from a gate that passes in full, break exactly one check, and
  // require arm() to refuse naming only that check. Each case gets its own
  // throwaway database: demo contacts count globally, and earlier sections
  // here create some. DNS and Gmail's send-as lookup are stubbed; nothing
  // leaves this machine, and every mailbox is dry-run or a fake transport.
  section("Readiness gate — each blocking check blocks on its own (QA-3)");
  {
    const dnsMod = require("node:dns");
    const gmailMod = require("../sending/transports/gmail.js");
    const realResolveTxt = dnsMod.resolveTxt, realSendAs = gmailMod.verifiedSendAs;
    const realPublicUrl = process.env.DRD_PUBLIC_URL;
    const prevGmailDraft = sending.transports["gmail-draft"];
    let dnsMode = "good";
    dnsMod.resolveTxt = (name, cb) => setImmediate(() => {
      if (dnsMode === "unreachable") return cb(Object.assign(new Error("no network"), { code: "ECONNREFUSED" }));
      if (/^_dmarc\./.test(name)) return cb(null, [["v=DMARC1; p=reject; rua=mailto:dmarc@gate.example"]]);
      cb(null, dnsMode === "no_spf" ? [["google-site-verification=x"]] : [["v=spf1 include:_spf.google.com -all"]]);
    });
    let sendAsList = [];
    gmailMod.verifiedSendAs = async () => ({ ok: true, addresses: sendAsList.map((a) => ({ address: a, pending: false })) });

    let n = 0;
    const passing = (opts) => {
      const o = opts || {};
      const gdb = open(path.join(tmp, "gate-" + (++n) + ".db"));
      const org = freshOrg(gdb);
      const mb = mkMailbox(gdb, org, { address: "out@gate.example", provider: o.provider });
      const c = mkContact(gdb, mkCompany(gdb, "import"), "import", "ready@readyco.example");
      grantConsent(gdb, org, c, "express");
      gdb.prepare("INSERT INTO clearances (id,org_id,subject,granted_by,recorded_by,note,at) VALUES (?,?,?,?,?,?,?)")
        .run(id("cl"), org, "Outbound activation", "Counsel and CPA", "stress", "QA-3 fixture", Date.now());
      return { gdb, org, mb, c };
    };
    const reset = () => { dnsMode = "good"; sendAsList = ["out@gate.example"]; process.env.DRD_PUBLIC_URL = "https://leads.example.invalid"; };
    try {
      reset();
      const base = passing();
      const full = await readiness.evaluate(base.gdb, base.org);
      ok("the fixture passes every blocking check", full.canArm === true,
        full.checks.filter((c) => c.blocking && c.status !== "pass").map((c) => c.key + "=" + c.status).join(","));
      const armed = await readiness.arm(base.gdb, base.org, true, "stress");
      ok("so arm() arms it", armed.ok === true && armed.armed === true &&
        base.gdb.prepare("SELECT send_armed FROM organizations WHERE id=?").get(base.org).send_armed === 1, JSON.stringify(armed).slice(0, 200));
      ok("and writes an arm audit row", !!base.gdb.prepare("SELECT 1 FROM audit_logs WHERE org_id=? AND action='arm'").get(base.org));
      const off = await readiness.arm(base.gdb, base.org, false, "stress");
      ok("disarm works and is audited", off.ok === true && off.armed === false &&
        base.gdb.prepare("SELECT send_armed FROM organizations WHERE id=?").get(base.org).send_armed === 0 &&
        !!base.gdb.prepare("SELECT 1 FROM audit_logs WHERE org_id=? AND action='disarm'").get(base.org));
      base.gdb.close();

      // [blocking key, how to break it, keys expected to fail]. Two checks
      // cannot fail alone: with no real contact there is no consent coverage,
      // and with no active mailbox there is no sending domain to check.
      const cases = [
        ["no_demo_data", (f) => mkContact(f.gdb, mkCompany(f.gdb, "demo"), "demo")],
        ["has_real_contacts", (f) => f.gdb.prepare("DELETE FROM consents").run(), ["consent_coverage", "has_real_contacts"]],
        ["consent_coverage", (f) => {
          const c2 = mkContact(f.gdb, mkCompany(f.gdb, "import"), "import", "lapsed@readyco.example");
          grantConsent(f.gdb, f.org, c2, "express");
          f.gdb.prepare("UPDATE consents SET revoked_at=? WHERE contact_id=?").run(Date.now(), c2);
        }],
        ["sender_identification", (f) => f.gdb.prepare("UPDATE organizations SET legal_name=NULL WHERE id=?").run(f.org)],
        ["has_active_mailbox", (f) => f.gdb.prepare("UPDATE mailboxes SET status='Disabled' WHERE id=?").run(f.mb),
          ["email_authentication", "has_active_mailbox"]],
        ["transport_available", (f) => f.gdb.prepare("UPDATE mailboxes SET provider='no-such-provider' WHERE id=?").run(f.mb)],
        ["mailbox_timezone", (f) => f.gdb.prepare("UPDATE mailboxes SET timezone='Mars/Olympus' WHERE id=?").run(f.mb)],
        ["sender_send_as", () => { sendAsList = ["someone-else@gate.example"]; }, null, { provider: "gmail-draft" }],
        ["no_critical_alerts", (f) => sending.raise(f.gdb, f.org, "qa3_probe", "critical", "probe", "QA-3 probe")],
        ["unsubscribe_url", () => { process.env.DRD_PUBLIC_URL = "http://leads.example.invalid"; }],
        ["email_authentication", () => { dnsMode = "no_spf"; }],
        ["clearance_recorded", (f) => f.gdb.prepare("DELETE FROM clearances WHERE org_id=?").run(f.org)],
      ];
      // A fake gmail-draft transport so the send-as case is not also a
      // transport_available failure. Put back exactly as found afterwards.
      sending.registerTransport("gmail-draft", { send() { return { ok: false, error: "QA-3 fake, never used" }; } });
      for (const [key, breakIt, expect, opts] of cases) {
        reset();
        const f = passing(opts);
        const pre = await readiness.evaluate(f.gdb, f.org);
        if (!pre.canArm) {
          ok(key + ": the fixture passed before breaking it", false,
            pre.checks.filter((c) => c.blocking && c.status !== "pass").map((c) => c.key).join(","));
          f.gdb.close(); continue;
        }
        breakIt(f);
        const r = await readiness.arm(f.gdb, f.org, true, "stress");
        const named = (r.checks || []).map((c) => c.key).sort().join(",");
        ok(key + ": arm() refuses, naming only " + (expect || [key]).join(" + "),
          r.ok === false && r.error === "readiness_failed" && named === (expect || [key]).join(","), named || JSON.stringify(r).slice(0, 160));
        ok(key + ": the org stays disarmed",
          f.gdb.prepare("SELECT send_armed FROM organizations WHERE id=?").get(f.org).send_armed === 0);
        f.gdb.close();
      }
      // Unverifiable DNS is not a pass.
      reset(); dnsMode = "unreachable";
      const u = passing();
      const ur = await readiness.arm(u.gdb, u.org, true, "stress");
      ok("email_authentication: unreachable DNS is unverified and still blocks",
        ur.ok === false && (ur.checks || []).map((c) => c.key + "=" + c.status).join() === "email_authentication=unverified",
        JSON.stringify(ur.checks || ur).slice(0, 160));
      u.gdb.close();
      // Every blocking key the gate produced on a passing fixture, plus the
      // conditional ones, has a case above.
      const covered = new Set(cases.map((c) => c[0]));
      const blockingKeys = full.checks.filter((c) => c.blocking).map((c) => c.key).concat(["mailbox_timezone", "sender_send_as"]);
      ok("every blocking check has a case", blockingKeys.every((k) => covered.has(k)),
        blockingKeys.filter((k) => !covered.has(k)).join(","));
    } finally {
      dnsMod.resolveTxt = realResolveTxt;
      gmailMod.verifiedSendAs = realSendAs;
      process.env.DRD_PUBLIC_URL = realPublicUrl;
      if (prevGmailDraft) sending.transports["gmail-draft"] = prevGmailDraft;
      else delete sending.transports["gmail-draft"];
    }
  }

  // ===================================== 15. concurrency on the same cap
  section("Concurrency — parallel sends cannot exceed a cap");
  {
    const orgId = freshOrg(db, { armed: true });
    const mb = mkMailbox(db, orgId, { daily_cap: 5, min_gap_seconds: 0 });
    const co = mkCompany(db, "import");
    const cs = [];
    for (let i = 0; i < 20; i++) {
      const c = mkContact(db, co, "import", "cc" + i + "@concco.example");
      grantConsent(db, orgId, c, "express");
      cs.push(c);
    }
    // node:sqlite is synchronous, so true parallelism is not available in one
    // process; this interleaves via microtasks, which is the realistic shape
    // for this server (single-threaded request handling).
    await Promise.all(cs.map((c) => Promise.resolve().then(() =>
      sending.send(db, orgId, { contactId: c, subject: "s", body: "b" }))));
    const sent = db.prepare("SELECT COUNT(*) n FROM sends WHERE mailbox_id=? AND state='SENT'").get(mb).n;
    ok("cap of 5 held under interleaved sends", sent === 5, "sent=" + sent);
    const skipped = db.prepare("SELECT COUNT(*) n FROM sends WHERE org_id=? AND state='SKIPPED'").get(orgId).n;
    ok("the remaining 15 are accounted for as skips", skipped === 15, "skipped=" + skipped);
  }

  // ================================ 16. consent is scoped per brand
  section("Brand scoping — consent for one brand does not carry to another");
  {
    const orgId = freshOrg(db, { armed: true });
    mkMailbox(db, orgId, { min_gap_seconds: 0, daily_cap: 500 });
    const co = mkCompany(db, "import");

    // An athletic director whose published address is relevant to the sports
    // brand and not to an unrelated credentials product.
    const ad = mkContact(db, co, "import", "ad@brandco.example");
    grantConsent(db, orgId, ad, "implied_publication", Date.now(), "drdsports");

    const forSports = await sending.send(db, orgId, { contactId: ad, subject: "s", body: "b", brandId: "drdsports" });
    ok("sends for the brand the basis names", forSports.state === "SENT",
      "state=" + forSports.state + " reason=" + (forSports.skip_reason || ""));

    const forOther = await sending.send(db, orgId, { contactId: ad, subject: "s", body: "b", brandId: "crediversity" });
    ok("refuses the same contact for a different brand",
      forOther.state === "SKIPPED" && forOther.skip_reason === "no_consent_for_brand",
      "state=" + forOther.state + " reason=" + forOther.skip_reason);

    // A blanket basis (no brand named) works for any brand.
    const blanket = mkContact(db, co, "import", "blanket@brandco.example");
    grantConsent(db, orgId, blanket, "express", Date.now(), null);
    ok("a blanket basis applies to any brand",
      (await sending.send(db, orgId, { contactId: blanket, subject: "s", body: "b", brandId: "crediversity" })).state === "SENT");

    // The reason distinguishes "none at all" from "none for this brand":
    // different remedies, so they must not collapse into one key.
    const none = mkContact(db, co, "import", "none@brandco.example");
    ok("no consent at all reports a different reason than wrong brand",
      consent.eligibility(db, none, Date.now(), "drdsports").reason === "no_consent_record");

    // An unsubscribe is org-wide even though consent is brand-scoped: consent
    // is narrow, withdrawal is broad. Asymmetric on purpose.
    const tok = sending.unsubToken(db, orgId, ad);
    sending.unsubscribe(db, orgId, tok);
    ok("unsubscribe from one brand blocks every brand",
      (await sending.send(db, orgId, { contactId: ad, subject: "s", body: "b", brandId: "drdsports" })).skip_reason === "suppressed");
    const other = mkContact(db, co, "import", "ad@brandco.example");
    grantConsent(db, orgId, other, "express", Date.now(), "edvisingu");
    ok("the same address re-added under another brand is still suppressed",
      (await sending.send(db, orgId, { contactId: other, subject: "s", body: "b", brandId: "edvisingu" })).skip_reason === "suppressed");
  }

  // ========================= 17. every send records the consent it relied on
  section("Auditability — each send names the consent record behind it");
  {
    const orgId = freshOrg(db, { armed: true });
    mkMailbox(db, orgId, { min_gap_seconds: 0 });
    const co = mkCompany(db, "import");
    const c = mkContact(db, co, "import", "audit@auditco.example");
    grantConsent(db, orgId, c, "implied_publication", Date.now(), "drdsports");
    const r = await sending.send(db, orgId, { contactId: c, subject: "s", body: "b", brandId: "drdsports" });
    const row = db.prepare("SELECT consent_id, brand_id FROM sends WHERE id=?").get(r.id);
    ok("the send stores the consent record id", !!row.consent_id, "consent_id=" + row.consent_id);
    ok("the send stores the brand", row.brand_id === "drdsports", "brand=" + row.brand_id);
    // And that record is still retrievable with its evidence.
    const cs = db.prepare("SELECT basis, source_url, evidence_ref FROM consents WHERE id=?").get(row.consent_id);
    ok("the stored consent carries its basis and evidence",
      cs && cs.basis === "implied_publication" && !!cs.source_url && !!cs.evidence_ref,
      JSON.stringify(cs));
  }


  // ============================== 18. a draft is not a delivery
  section("Draft mode — a draft reaches nobody and must not count as sent");
  {
    const orgId = freshOrg(db, { armed: true });
    // A fake draft transport standing in for gmail-draft, so the accounting
    // is tested without needing Google credentials.
    sending.registerTransport("faux-draft", {
      send: () => ({ ok: true, id: "draft_1", draft: true, delivered: false }),
    });
    const mb = mkMailbox(db, orgId, { provider: "faux-draft", daily_cap: 3, min_gap_seconds: 0 });
    const co = mkCompany(db, "import");
    const made = [];
    for (let i = 0; i < 6; i++) {
      const c = mkContact(db, co, "import", "dr" + i + "@draftco.example");
      grantConsent(db, orgId, c, "express");
      made.push(await sending.send(db, orgId, { contactId: c, subject: "s", body: "b" }));
    }
    ok("drafts are recorded as DRAFTED, not SENT",
      made.every((r) => r.state === "DRAFTED"), made.map((r) => r.state).join(","));
    ok("no row claims to have been SENT",
      db.prepare("SELECT COUNT(*) n FROM sends WHERE mailbox_id=? AND state='SENT'").get(mb).n === 0);
    // The crucial accounting property: drafting does not burn the daily cap,
    // because nothing was delivered. All 6 drafted despite a cap of 3.
    ok("drafting does not consume the daily cap", sending.countSentToday(db, mb) === 0,
      "countSentToday=" + sending.countSentToday(db, mb));
    ok("all 6 drafted even though the cap is 3",
      db.prepare("SELECT COUNT(*) n FROM sends WHERE mailbox_id=? AND state='DRAFTED'").get(mb).n === 6);
    const r = sending.rates(db, mb);
    ok("drafts are excluded from rate denominators", r.sent === 0, "sent=" + r.sent);
    ok("a draft still carries the full body with footer and unsubscribe",
      /Unsubscribe here: https:\/\//.test(db.prepare("SELECT body FROM sends WHERE id=?").get(made[0].id).body || ""));
  }


  // ================== 19. suppression scope cannot become brand-scoped
  section("Suppression stays org-wide, enforced by the database");
  {
    const orgId = freshOrg(db, { armed: true });
    mkMailbox(db, orgId, { min_gap_seconds: 0 });
    const co = mkCompany(db, "import");
    const c = mkContact(db, co, "import", "scope@scopeco.example");
    grantConsent(db, orgId, c, "express");
    const s = await sending.send(db, orgId, { contactId: c, subject: "s", body: "b" });
    sending.unsubscribe(db, orgId, sending.unsubToken(db, orgId, c));

    const row = db.prepare("SELECT scope FROM suppressions WHERE value=?").get("scope@scopeco.example");
    // A mutation test proved this was unprotected: changing the written scope
    // from Global to Brand passed all 93 checks, because the eligibility query
    // never read the column. The value is now asserted directly.
    ok("the written suppression is Global", row && row.scope === "Global", row && row.scope);

    let rejected = false;
    try {
      db.prepare("INSERT INTO suppressions (id,org_id,type,value,reason,scope,created_at) VALUES (?,?,'Person',?,'t','Brand',?)")
        .run(id("sup"), orgId, "brandscope@scopeco.example", Date.now());
    } catch (e) { rejected = /scope must be Global/.test(e.message); }
    ok("the database refuses a brand-scoped suppression", rejected);

    let updBlocked = false;
    try {
      db.prepare("UPDATE suppressions SET scope='Brand' WHERE value=?").run("scope@scopeco.example");
    } catch (e) { updBlocked = /scope must be Global/.test(e.message); }
    ok("and refuses to downgrade an existing one", updBlocked);

    // The behaviour that matters, restated so the guard has a reason.
    const co2 = mkCompany(db, "import");
    const c2 = mkContact(db, co2, "import", "scope@scopeco.example");
    grantConsent(db, orgId, c2, "express", Date.now(), "another-brand");
    ok("the same address under another brand is still blocked",
      (await sending.send(db, orgId, { contactId: c2, subject: "s", body: "b", brandId: "another-brand" }))
        .skip_reason === "suppressed");
  }

  // ============================ 20. purge removes demo data (runs LAST:
  // this section closes the database to exercise the standalone CLI path)
  section("Purge — demo data can be removed completely");
  {
    const { purge } = require("../data/purge-demo.js");
    const co = mkCompany(db, "demo");
    for (let i = 0; i < 10; i++) mkContact(db, co, "demo", "purge" + i + "@purgeco.example");
    const beforeDemo = db.prepare("SELECT COUNT(*) n FROM contacts WHERE origin='demo'").get().n;
    ok("demo contacts exist before purge", beforeDemo > 0, "demo=" + beforeDemo);
    const realBefore = db.prepare("SELECT COUNT(*) n FROM contacts WHERE origin!='demo'").get().n;
    db.close();
    const r = purge(dbFile);
    ok("purge removed every demo contact", r.remainingDemo === 0, "remaining=" + r.remainingDemo);
    const db2 = open(dbFile);
    const realAfter = db2.prepare("SELECT COUNT(*) n FROM contacts WHERE origin!='demo'").get().n;
    ok("purge did not touch real contacts", realAfter === realBefore,
      "before=" + realBefore + " after=" + realAfter);
    db2.close();
  }


  // ------------------------------------------------------------- summary
  console.log("\n" + "=".repeat(64));
  if (fail === 0) {
    console.log("\x1b[1m\x1b[32m" + pass + " passed, 0 failed\x1b[0m");
    console.log("\nInvariants hold: generated data is unsendable, consent gates every");
    console.log("send, nothing leaves while disarmed, caps and rates are computed in");
    console.log("one place with the right denominator, and no skip is silent.");
  } else {
    console.log("\x1b[1m\x1b[31m" + pass + " passed, " + fail + " FAILED\x1b[0m");
    failures.forEach((f) => console.log("  - " + f));
  }
  console.log("=".repeat(64));
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
  finish(fail === 0 ? 0 : 1);
})().catch((e) => {
  console.error("\nstress harness crashed:", e);
  process.exit(1);
});
