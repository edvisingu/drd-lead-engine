/* Reply ingestion. Closes the loop that currently stops at "sent".
 *
 * Pulls replies from the outreach mailbox, threads them onto the conversation
 * they belong to, classifies the intent with the existing 12-intent engine,
 * and acts on the two intents that must not wait for a human: an opt-out
 * request suppresses the address immediately, and a hot reply raises an alert.
 *
 * Design decisions worth stating:
 *
 *   MATCH ON THREAD, THEN MESSAGE-ID, THEN ADDRESS. Gmail's threadId is the
 *   strongest signal and is returned when we send. A reply that arrives via a
 *   forward or a changed subject can lose the thread, so the fallbacks matter.
 *   Matching on address alone is last because two brands may hold the same
 *   address and attributing a reply to the wrong campaign corrupts the stats.
 *
 *   AN OPT-OUT IN PROSE IS STILL AN OPT-OUT. "Take me off your list" in a
 *   reply body is a withdrawal of consent. CASL does not require the recipient
 *   to find the unsubscribe link, so the classifier's Unsubscribe and
 *   DoNotContact intents write a suppression directly rather than queueing a
 *   human decision. Over-suppressing costs one prospect; under-suppressing is
 *   a breach.
 *
 *   OUT-OF-OFFICE IS NOT A REPLY. Counting auto-responders as replies inflates
 *   the only metric that tells you whether the message works. They are stored,
 *   flagged, and excluded from reply-rate maths.
 *
 *   IDEMPOTENT. Each Gmail message id is recorded, so re-running the poll
 *   never double-counts a reply or re-classifies one already handled.
 *
 * NOT LEGAL ADVICE — see docs/COMPLIANCE.md.
 */
"use strict";

const { id } = require("../data/db");

/* Phrases that are an opt-out regardless of what the classifier decides. The
 * classifier is good but it is a model; these are checked first because the
 * cost of missing one is a compliance breach rather than a lost deal. */
const OPT_OUT_PATTERNS = [
  /\b(unsubscribe|opt[\s-]?out)\b/i,
  /\b(remove|take)\s+(me|us|my name|this email)\s+(off|from)\b/i,
  // "remove my address from your list" was missed (AI-7).
  /\b(remove|take|delete)\s+(my|our)\s+(e-?mail(\s+address)?|address|details|contact details|information)\s+(off|from)\b/i,
  /\bdo not (contact|email|e-mail|write|send)\b/i,
  /\b(don'?t|dont|please never) (contact|email|e-mail|write to|send)\b/i,
  /\bstop (emailing|contacting|sending)\b/i,
  /\bno longer wish to (receive|be contacted)\b/i,
  /\bdésabonner\b/i,
  /\bretirez-moi\b/i,
];

/* Intent names. The classifier (engine.js INTENTS, and the AI provider, which
 * is constrained to the same list) emits "Meeting Request", "Pricing",
 * "Question"... This module used to look for MeetingRequest / PricingRequest /
 * InfoRequest, so meeting and pricing replies were never hot, while a referral
 * was (ARCH-3). Older spellings map onto the classifier's names, and whether an
 * intent is hot comes from the classifier's own table. */
const LEGACY_INTENTS = {
  MeetingRequest: "Meeting Request", PricingRequest: "Pricing", InfoRequest: "Question",
  DoNotContact: "Unsubscribe", NotNow: "Not Now", WrongPerson: "Wrong Person", OutOfOffice: "Out of Office",
};
function canonicalIntent(label) {
  if (label == null) return null;
  const s = String(label).trim();
  return LEGACY_INTENTS[s] || s;
}
function isHotIntent(intent, engine) {
  const E = engine || require("../data/shared.js").ENGINE;
  const meta = E && Array.isArray(E.INTENTS) ? E.INTENTS.find((i) => i.key === intent) : null;
  return !!(meta && meta.hot);
}

/* Auto-responder detection. Header-based first (reliable), then phrasing. */
function isAutoReply(msg) {
  const h = msg.headers || {};
  if (h["auto-submitted"] && !/^no$/i.test(h["auto-submitted"])) return true;
  if (h["x-autoreply"] || h["x-autorespond"] || h["x-auto-response-suppress"]) return true;
  if (/^(vacation|autoreply|auto-reply)$/i.test(h["precedence"] || "")) return true;
  const s = (msg.subject || "") + " " + (msg.body || "").slice(0, 400);
  return /\b(out of (the )?office|on (vacation|annual leave|parental leave)|automatic reply|réponse automatique|away from my desk|maternity leave|currently out)\b/i.test(s);
}

/* Best-effort return date from an out-of-office body, so a follow-up can be
 * rescheduled rather than landing in an empty inbox. Returns null when it
 * cannot be read confidently — a wrong date is worse than none. */
function returnDate(text, now) {
  const base = now || Date.now();
  const s = String(text || "");
  // "until 14 March", "back on March 14", "returning 2026-03-14"
  const iso = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(s);
  if (iso) {
    const t = Date.parse(iso[0] + "T09:00:00Z");
    if (Number.isFinite(t) && t > base) return t;
  }
  const m = /\b(?:until|back on|returning|return on|back in the office on)\s+(\d{1,2})?\s*(January|February|March|April|May|June|July|August|September|October|November|December)\s*(\d{1,2})?/i.exec(s);
  if (m) {
    const months = ["january","february","march","april","may","june","july","august","september","october","november","december"];
    const month = months.indexOf(m[2].toLowerCase());
    const day = Number(m[1] || m[3]);
    if (month >= 0 && day >= 1 && day <= 31) {
      const year = new Date(base).getUTCFullYear();
      let t = Date.UTC(year, month, day, 9);
      // A date already past means they meant next year.
      if (t < base) t = Date.UTC(year + 1, month, day, 9);
      // Beyond a year out is almost certainly a misparse.
      if (t - base < 400 * 86400000) return t;
    }
  }
  return null;
}

/* ------------------------------------------------------------ Gmail read */

function gmailGet(token, path) {
  // Shared helper with a hard deadline: a stalled response used to hang the
  // runner, and with it reply polling (opt-outs).
  return require("../lib/https-json.js").requestJson({ host: "gmail.googleapis.com", path, method: "GET",
    headers: { authorization: "Bearer " + token }, label: "gmail read" });
}

/* Flatten a Gmail message resource into the shape this module works with. */
function flatten(m) {
  const headers = {};
  const hs = (m.payload && m.payload.headers) || [];
  for (const h of hs) headers[String(h.name).toLowerCase()] = h.value;

  // Walk the MIME tree for the first text/plain part; fall back to text/html
  // stripped, then to the snippet, so a reply is never lost to an odd shape.
  let plain = null, html = null;
  const walk = (part) => {
    if (!part) return;
    const mime = part.mimeType || "";
    const data = part.body && part.body.data;
    if (data) {
      const text = Buffer.from(data.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
      if (mime === "text/plain" && plain === null) plain = text;
      else if (mime === "text/html" && html === null) html = text;
    }
    (part.parts || []).forEach(walk);
  };
  walk(m.payload);
  const body = plain
    || (html ? html.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim() : null)
    || m.snippet || "";

  const from = headers.from || "";
  const emailMatch = /<([^>]+)>/.exec(from) || [null, from.trim()];
  return {
    gmailId: m.id,
    threadId: m.threadId,
    headers,
    from: String(emailMatch[1] || "").toLowerCase().trim(),
    fromName: from.replace(/<[^>]*>/, "").replace(/"/g, "").trim() || null,
    subject: headers.subject || "",
    inReplyTo: headers["in-reply-to"] || null,
    references: headers.references || null,
    at: Number(m.internalDate) || Date.now(),
    body: stripQuoted(body),
    rawBody: body,
  };
}

/* Remove the quoted original so the classifier reads the reply, not our own
 * pitch quoted back at us. Getting this wrong makes every reply look positive,
 * because our own copy is in it. */
function stripQuoted(text) {
  const lines = String(text || "").split(/\r?\n/);
  const out = [];
  for (const line of lines) {
    if (/^\s*>/.test(line)) break;
    if (/^\s*On .{10,80}\bwrote:\s*$/.test(line)) break;
    if (/^\s*-{2,}\s*Original Message\s*-{2,}/i.test(line)) break;
    if (/^\s*From:\s.+@/.test(line) && out.length) break;
    if (/^\s*Le .{10,80}\ba écrit\s*:\s*$/.test(line)) break;
    out.push(line);
  }
  return out.join("\n").trim() || String(text || "").trim();
}

/* -------------------------------------------------------------- matching */

/* Find the send this reply answers. Strongest signal first. */
function matchSend(db, orgId, reply) {
  // 1. Gmail thread id, recorded when we sent.
  if (reply.threadId) {
    const byThread = db
      .prepare("SELECT * FROM sends WHERE org_id=? AND provider_thread_id=? ORDER BY queued_at DESC LIMIT 1")
      .get(orgId, reply.threadId);
    if (byThread) return { send: byThread, via: "thread" };
  }
  // 2. Our Message-ID echoed in In-Reply-To or References.
  const ids = [reply.inReplyTo, reply.references].filter(Boolean).join(" ");
  const found = ids.match(/<[^>]+>/g) || [];
  for (const mid of found) {
    const bySelf = db
      .prepare("SELECT * FROM sends WHERE org_id=? AND rfc_message_id=? LIMIT 1")
      .get(orgId, mid);
    if (bySelf) return { send: bySelf, via: "message-id" };
  }
  // 3. The sender's address against a contact we messaged. Last because the
  //    same address can exist under more than one brand, and attributing a
  //    reply to the wrong campaign corrupts that campaign's numbers.
  const byAddress = db
    .prepare(
      "SELECT s.* FROM sends s JOIN contacts c ON c.id = s.contact_id" +
        " WHERE s.org_id=? AND lower(c.email)=? AND s.state IN ('SENT','DRAFTED')" +
        " ORDER BY s.queued_at DESC LIMIT 1"
    )
    .get(orgId, reply.from);
  if (byAddress) return { send: byAddress, via: "address" };
  return { send: null, via: null };
}

/* ------------------------------------------------------------- ingestion */

/* Record one reply. Returns a summary of what was decided and why.
 * Pure with respect to the network: callers supply the reply object, so this
 * is fully testable without Gmail. */
function ingestOne(db, orgId, reply, opts) {
  const o = opts || {};
  const E = o.engine || (typeof window !== "undefined" ? window.DRD_ENGINE : null) || require("../data/shared.js").ENGINE;
  const sending = require("../sending/sending.js");
  const now = Date.now();

  // Idempotent: the same Gmail message is never processed twice.
  const seen = db.prepare("SELECT id FROM inbound_messages WHERE org_id=? AND gmail_id=?")
    .get(orgId, reply.gmailId);
  if (seen) return { gmailId: reply.gmailId, skipped: "already_ingested" };

  const { send, via } = matchSend(db, orgId, reply);
  const auto = isAutoReply(reply);

  // Classify. An auto-responder is not put through the intent model: it would
  // return something confident and meaningless.
  let intent = null, confidence = null;
  if (!auto && E && typeof E.classifyReply === "function") {
    try {
      const c = E.classifyReply(reply.body);
      intent = canonicalIntent(c && (c.intent || c.label || null));
      confidence = c && (c.confidence != null ? c.confidence : null);
    } catch (e) { /* classification is best-effort; the reply is still stored */ }
  }

  // An explicit opt-out in prose overrides whatever the model said.
  const optOut = OPT_OUT_PATTERNS.some((re) => re.test(reply.body)) ||
    intent === "Unsubscribe";

  const rowId = id("in");
  const outcome = { gmailId: reply.gmailId, id: rowId, matchedVia: via, intent, auto, optOut };

  /* Phase 1, atomic: the "already ingested" marker and the opt-out commit
   * together or not at all. The marker used to be written first, on its own;
   * if anything after it failed, the next poll saw "already_ingested" and the
   * person's request to be removed was never honoured. Now a failure here
   * rolls back the marker as well, the message is picked up again on the next
   * poll, and the error reaches the caller. A savepoint, not BEGIN, so this
   * also works inside a caller's transaction. */
  db.exec("SAVEPOINT ingest_optout");
  try {
    db.prepare(
      "INSERT INTO inbound_messages (id,org_id,gmail_id,thread_id,send_id,contact_id,from_email,from_name," +
        "subject,body,intent,confidence,auto_reply,opt_out,matched_via,received_at,created_at)" +
        " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)"
    ).run(rowId, orgId, reply.gmailId, reply.threadId || null, send ? send.id : null,
      send ? send.contact_id : null, reply.from, reply.fromName, reply.subject,
      reply.body, intent, confidence, auto ? 1 : 0, optOut ? 1 : 0, via, reply.at, now);


    // Act on an opt-out immediately. Not queued for review: under CASL a
    // withdrawal does not require the recipient to use our link, and the cost
    // of over-suppressing is one prospect while under-suppressing is a breach.
    if (optOut) {
      // Only "already suppressed" is safe to ignore. Anything else (a trigger
      // refusal, a schema problem) must fail loudly and roll back, instead of
      // being swallowed while the marker says the message was handled.
      const suppress = (value) => {
        try {
          db.prepare(
            "INSERT INTO suppressions (id,org_id,type,value,reason,scope,created_at,channel,honored_at)" +
              " VALUES (?,?,'Person',?,?,'Global',?,'email',?)"
          ).run(id("sup"), orgId, value, "Opt-out requested in a reply", now, now);
        } catch (e) {
          if (!/UNIQUE/i.test(String(e && e.message))) throw e;
        }
      };
      suppress(reply.from);
      if (send && send.contact_id) {
        // Suppression matching compares the exact stored address. Suppress the
        // address we actually hold for this contact as well, so a difference in
        // letter case (or a reply from another address on the same thread)
        // cannot leave the contact emailable. Consent is revoked for this
        // contact below in any case, so this suppresses no one new.
        const held = db.prepare("SELECT email FROM contacts WHERE id=?").get(send.contact_id);
        if (held && held.email && held.email !== reply.from) suppress(held.email);
        db.prepare("UPDATE consents SET revoked_at=?, revoke_reason='opt_out_in_reply' WHERE contact_id=? AND revoked_at IS NULL")
          .run(now, send.contact_id);
      }
      db.prepare("INSERT INTO audit_logs (id,org_id,actor,action,detail,at) VALUES (?,?,?,?,?,?)")
        .run(id("au"), orgId, "recipient", "opt_out_in_reply",
          reply.from + " asked to be removed in a reply; suppressed org-wide", now);
      outcome.suppressed = true;
    }
    db.exec("RELEASE ingest_optout");
  } catch (e) {
    db.exec("ROLLBACK TO ingest_optout");
    db.exec("RELEASE ingest_optout");
    throw e;
  }

  if (!send) {
    // A reply we cannot attribute is still worth knowing about: it may be a
    // forward to a colleague, which is a buying signal, or a bounce from an
    // address we never sent to, which is a bug.
    sending.raise(db, orgId, "reply_unmatched", "info", reply.from,
      "A reply arrived that could not be matched to a send. Subject: " + (reply.subject || "(none)"));
    outcome.unmatched = true;
  }

  /* Phase 2: inbox bookkeeping (out-of-office rescheduling, conversation,
   * hot-reply alert, campaign counters). A failure here is rolled back on its
   * own and reported. It cannot undo the opt-out above, and the reply itself
   * stays stored in inbound_messages for a person to read. */
  db.exec("SAVEPOINT ingest_inbox");
  try {
    const finished = (() => {
      // Out of office: reschedule rather than treating silence as disinterest.
      if (auto) {
        const back = returnDate(reply.rawBody, now);
        if (back && send) {
          outcome.rescheduledTo = back;
          try {
            require("../sending/runner.js").enqueue(db, orgId, "campaign.followup", {
              contactId: send.contact_id, campaignId: send.campaign_id,
              brandId: send.brand_id, step: (send.step || 0) + 1,
            }, {
              runAt: back + 86400000,   // the day after they are back, not the day of
              idempotencyKey: "ooo:" + send.id + ":" + back,
            });
          } catch (e) { /* the reply is recorded either way */ }
        }
        return Object.assign(outcome, { treatedAs: "auto_reply_not_a_reply" });
      }

      // Attach to a conversation so the reply shows up in the inbox view, and mark
      // hot intents for the operator.
      if (send && send.contact_id) {
        const hot = intent ? isHotIntent(intent, E) : false;
        let conv = db.prepare("SELECT * FROM conversations WHERE contact_id=? ORDER BY last_at DESC LIMIT 1")
          .get(send.contact_id);
        if (!conv) {
          const contact = db.prepare("SELECT company_id FROM contacts WHERE id=?").get(send.contact_id);
          const cid = id("cv");
          db.prepare(
            "INSERT INTO conversations (id,campaign_id,contact_id,company_id,subject,status,intent," +
              "intent_confidence,hot,last_at) VALUES (?,?,?,?,?,'Replied',?,?,?,?)"
          ).run(cid, send.campaign_id || null, send.contact_id,
            (contact && contact.company_id) || null, reply.subject, intent, confidence, hot ? 1 : 0, reply.at);
          conv = { id: cid };
        } else {
          db.prepare("UPDATE conversations SET status='Replied', intent=?, intent_confidence=?, hot=?, last_at=? WHERE id=?")
            .run(intent, confidence, hot ? 1 : 0, reply.at, conv.id);
        }
        db.prepare("INSERT INTO messages (id,conversation_id,direction,body,subject,at) VALUES (?,?,'in',?,?,?)")
          .run(id("ms"), conv.id, reply.body, reply.subject, reply.at);
        db.prepare("UPDATE inbound_messages SET conversation_id=? WHERE id=?").run(conv.id, rowId);
        outcome.conversationId = conv.id;
        outcome.hot = hot;

        if (hot) {
          const contact = db.prepare("SELECT name, email FROM contacts WHERE id=?").get(send.contact_id);
          sending.raise(db, orgId, "hot_reply", "warn", (contact && contact.email) || reply.from,
            (intent || "A positive reply") + " from " + ((contact && contact.name) || reply.from) +
            ': "' + reply.body.slice(0, 160).replace(/\s+/g, " ") + '"');
        }
        if (send.campaign_id) {
          db.prepare("UPDATE campaigns SET replies=replies+1, positive=positive+? WHERE id=?")
            .run(hot ? 1 : 0, send.campaign_id);
        }
      }
      return outcome;
    })();
    db.exec("RELEASE ingest_inbox");
    return finished;
  } catch (e) {
    db.exec("ROLLBACK TO ingest_inbox");
    db.exec("RELEASE ingest_inbox");
    sending.raise(db, orgId, "reply_ingest_partial", "warn", reply.from,
      "A reply from " + reply.from + " was stored" + (optOut ? " and the opt-out honoured" : "") +
      ", but attaching it to the inbox failed: " + ((e && e.message) || e) +
      ". Read it in inbound messages.");
    return Object.assign(outcome, { inboxError: (e && e.message) || String(e) });
  }
}

/* Poll the outreach mailbox and ingest anything new.
 * `query` is Gmail search syntax; the default takes unread inbox mail from the
 * last week, which is the window a campaign actually cares about. */
async function poll(db, orgId, opts) {
  const o = opts || {};
  const gmail = require("../sending/transports/gmail.js");
  // With a mailbox, read that mailbox's inbox using the credential it sends
  // with. The scheduled job and the HTTP route only ever pass a mailbox id, so
  // a caller cannot choose which environment variable is read. credentialEnv
  // stays for direct, in-process callers (tests).
  let credentialEnv = o.credentialEnv;
  if (o.mailboxId) {
    const mb = db.prepare("SELECT id, credential_env, provider FROM mailboxes WHERE id=? AND org_id=?")
      .get(o.mailboxId, orgId);
    if (!mb) {
      const e = new Error("Mailbox " + o.mailboxId + " not found for reply polling");
      e.permanent = true;
      throw e;
    }
    credentialEnv = mb.credential_env || undefined;
  }
  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  if (!gmail.isAllowedCredentialEnv(credentialEnv || "GMAIL_REFRESH_TOKEN")) {
    const e = new Error("Reply polling refused: " + gmail.CREDENTIAL_ENV_RULE);
    e.permanent = true;
    throw e;
  }
  const refresh = process.env[credentialEnv || "GMAIL_REFRESH_TOKEN"];
  if (!clientId || !clientSecret || !refresh) {
    const e = new Error("Gmail credentials not configured for reply polling (" +
      (credentialEnv || "GMAIL_REFRESH_TOKEN") + ")");
    e.permanent = true;   // waiting will not supply a credential
    throw e;
  }
  const token = await gmail.accessToken(refresh, clientId, clientSecret);
  // Every category (Gmail files some replies under Promotions or Updates),
  // minus our own sent mail, drafts and chat; the API already leaves out spam
  // and trash. All pages up to MAX_PAGES: an opt-out on page 2 used to be
  // missed for good (BE-15).
  const q = encodeURIComponent(o.query || "newer_than:14d -in:sent -in:drafts -in:chats");
  const pageSize = o.max || 50;
  const MAX_PAGES = 10;
  const ids = [];
  let pageToken = null, pages = 0;
  do {
    const list = await gmailGet(token, "/gmail/v1/users/me/messages?maxResults=" + pageSize + "&q=" + q +
      (pageToken ? "&pageToken=" + encodeURIComponent(pageToken) : ""));
    if (list.status !== 200) {
      throw new Error("gmail list failed [" + list.status + "]: " +
        ((list.json && list.json.error && list.json.error.message) || list.text.slice(0, 200)));
    }
    for (const m of (list.json && list.json.messages) || []) ids.push(m.id);
    pageToken = list.json && list.json.nextPageToken;
    pages++;
  } while (pageToken && pages < MAX_PAGES);
  if (pageToken) {
    require("../sending/sending.js").raise(db, orgId, "reply_poll_truncated", "warn", "reply polling",
      "More than " + (MAX_PAGES * pageSize) + " messages matched in one poll; only the newest were read. Older " +
      "ones may never be reached while this persists: poll more often (DRD_REPLY_POLL_MS) and check the inbox by hand.");
  }
  const results = [];
  const problems = [];
  const sending = require("../sending/sending.js");
  for (const mid of ids) {
    // Skip before fetching: one round trip saved per already-seen message.
    if (db.prepare("SELECT 1 FROM inbound_messages WHERE org_id=? AND gmail_id=?").get(orgId, mid)) continue;
    // One bad message must not stop the rest, and must not vanish quietly
    // either: it may be an opt-out. Nothing marks it ingested, so the next
    // poll tries it again; meanwhile a person is told.
    try {
      const got = await gmailGet(token, "/gmail/v1/users/me/messages/" + mid + "?format=full");
      if (got.status !== 200 || !got.json) {
        problems.push({ gmailId: mid, stage: "fetch", error: "status " + got.status });
        continue;
      }
      results.push(ingestOne(db, orgId, flatten(got.json), o));
    } catch (e) {
      problems.push({ gmailId: mid, stage: "ingest", error: (e && e.message) || String(e) });
    }
  }
  if (problems.length) {
    sending.raise(db, orgId, "reply_ingest_failed", "critical", "reply polling",
      problems.length + " message(s) could not be processed and will be retried on the next poll." +
      " Any of them may be an opt-out. First error (" + problems[0].stage + "): " + problems[0].error);
  }
  return {
    scanned: ids.length,
    ingested: results.length,
    failed: problems.length,
    problems,
    hot: results.filter((r) => r.hot).length,
    optOuts: results.filter((r) => r.optOut).length,
    autoReplies: results.filter((r) => r.auto).length,
    unmatched: results.filter((r) => r.unmatched).length,
    results,
  };
}

/* Only these fields of a job payload reach poll(). Payloads can come from
 * POST /v1/jobs, and a client-chosen credentialEnv would make the server read
 * any environment variable and send it to Google as a refresh token. */
function safePollOptions(p) {
  const x = p || {};
  const out = {};
  if (typeof x.mailboxId === "string") out.mailboxId = x.mailboxId;
  if (typeof x.query === "string" && x.query.length <= 200) out.query = x.query;
  const max = Number(x.max);
  if (Number.isFinite(max)) out.max = Math.min(100, Math.max(1, Math.floor(max)));
  return out;
}

/* Register the recurring poll with the job runner. */
function registerJobs(runner) {
  runner.register("replies.poll", async (payload, ctx) => {
    const o = safePollOptions(payload);
    if (o.mailboxId) {
      const mb = ctx.db.prepare("SELECT provider, status FROM mailboxes WHERE id=? AND org_id=?").get(o.mailboxId, ctx.orgId);
      // A mailbox that was disabled or moved off Gmail has nothing to read.
      // Paused mailboxes are still read: a pause stops sending, and replies,
      // opt-outs above all, still have to be honoured.
      if (mb && (!GMAIL_PROVIDERS.has(mb.provider) || mb.status === "Disabled")) {
        return { skipped: "mailbox_not_polled", provider: mb.provider, status: mb.status };
      }
    }
    return poll(ctx.db, ctx.orgId, o);
  });
}

const GMAIL_PROVIDERS = new Set(["gmail-draft", "gmail-send"]);

/* Make sure every Gmail mailbox has exactly one recurring poll.
 *
 * Nothing scheduled polling before: replies, and the opt-outs in them, were
 * read only when someone pressed a button. This runs at server start and when
 * a mailbox is added. It is idempotent (one job per mailbox, by key) and
 * revives a poll that went DEAD, because DEAD means it hit a permanent error
 * such as missing credentials, and a restart or a mailbox change is when that
 * gets fixed. Reading mail sends nothing, so this runs whether or not sending
 * is armed: replies to drafts that a person sent by hand still matter. */
function ensurePolling(db, runner, opts) {
  const o = opts || {};
  const every = Math.max(60000, Number(o.everyMs || process.env.DRD_REPLY_POLL_MS) || 5 * 60000);
  const boxes = db.prepare(
    "SELECT id, org_id FROM mailboxes WHERE provider IN ('gmail-draft','gmail-send') AND status != 'Disabled'" +
      (o.orgId ? " AND org_id=?" : "")
  ).all(...(o.orgId ? [o.orgId] : []));
  const out = [];
  for (const mb of boxes) {
    const r = runner.enqueue(db, mb.org_id, "replies.poll", { mailboxId: mb.id }, {
      idempotencyKey: "replies.poll:" + mb.id, repeatEveryMs: every,
    });
    let revived = false;
    if (r.duplicate && r.state === "DEAD") revived = !!runner.revive(db, mb.org_id, r.id).ok;
    if (r.duplicate) {
      // A poll enqueued once without a repeat (roadmap item 21, IND-14) ends
      // DONE and keeps the key, so this call found it and polling silently
      // stopped. Queue it again, and make every poll job recur. A RUNNING
      // job is left alone: the runner already holds its row.
      const done = db.prepare(
        "UPDATE jobs SET state='QUEUED', attempts=0, run_at=?, error=NULL, lease_until=NULL, repeat_every_ms=?, updated_at=?" +
          " WHERE id=? AND state='DONE'"
      ).run(Date.now(), every, Date.now(), r.id);
      if (done.changes) revived = true;
      db.prepare("UPDATE jobs SET repeat_every_ms=?, updated_at=? WHERE id=? AND state IN ('QUEUED','DEAD') AND repeat_every_ms IS NULL")
        .run(every, Date.now(), r.id);
    }
    out.push({ mailboxId: mb.id, jobId: r.id, created: !r.duplicate, revived });
  }
  return out;
}

module.exports = {
  poll, ingestOne, flatten, stripQuoted, isAutoReply, returnDate, matchSend,
  registerJobs, ensurePolling, safePollOptions, OPT_OUT_PATTERNS, canonicalIntent, isHotIntent,
};
