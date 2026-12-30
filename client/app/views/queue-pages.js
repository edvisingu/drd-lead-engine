/* client/app/views/queue-pages.js: the send queue and personal pages screens, and the import report.
 * A part of /app.js, not a standalone script: the parts listed in
 * client/app/parts.json are joined in order into one function scope.
 * See docs/ARCHITECTURE.md. */
  const backendOnly = (title, what) =>
    '<div class="page-head"><div><h2>' + esc(title) + "</h2><p>" + esc(what) + "</p></div></div>" +
    '<div class="banner muted"><span class="pill muted">BACKEND REQUIRED</span>' +
    "<span>This build has no server. Run the API locally and this screen becomes live.</span></div>";

  /* The job queue (handoff Phase 3, item 1). The runner already computed
   * overdue and stalled counts; nobody could see them, so a stuck queue was
   * only ever inferred from work not happening. */
  VIEWS.queue = function () {
    if (!WS.hasApi()) return backendOnly("Job queue", "Scheduled sequence steps, reply polling and follow-ups.");
    const q = ws.queue;
    if (!q) return '<div class="page-head"><div><h2>Job queue</h2></div></div>' +
      (loadErr.queue ? failedLoad("queue", "Could not load the queue")
        : '<div class="card pad"><div class="loading"><div class="spin"></div>Loading the queue</div></div>');
    const s = q.stats || {}, by = s.byState || {};
    const jobs = q.data || [];
    const pill = (st) => '<span class="pill ' + ({ DONE: "good", DEAD: "bad", RUNNING: "warn", QUEUED: "muted" }[st] || "muted") +
      '">' + esc(st) + "</span>";
    const healthy = !s.overdue && !s.stalled && !(s.dead || []).length;
    return '<div class="page-head"><div><h2>Job queue</h2>' +
      "<p>Every scheduled step, reply poll and follow-up. Work survives a restart, runs once, and " +
      "gives up loudly. This is where you see it give up.</p></div>" +
      '<div class="head-actions"><button class="btn ghost" data-act="q-refresh">' + ico("refresh") + "Refresh</button></div></div>" +
      '<div class="card pad" style="margin-bottom:16px;border-color:' + (healthy ? "var(--rule)" : "color-mix(in oklab, var(--bad) 45%, var(--rule))") + '">' +
        '<div class="rowflex"><span class="pill ' + (healthy ? "good" : "bad") + '">' + (healthy ? "HEALTHY" : "NEEDS ATTENTION") +
        "</span><span>" + (healthy ? "Nothing overdue, stalled or given up." : [
          s.overdue ? num(s.overdue) + " overdue: no worker is draining the queue." : "",
          s.stalled ? num(s.stalled) + " stalled: a worker died mid-job." : "",
          (s.dead || []).length ? "Some jobs gave up. Fix the cause below before retrying." : "",
        ].filter(Boolean).join(" ")) +
        "</span></div></div>" +
      '<div class="stats">' +
        tile("Queued", num(by.QUEUED), "waiting for their time", true) +
        tile("Overdue", num(s.overdue), "due 5+ minutes ago") +
        tile("Stalled", num(s.stalled), "lease expired mid-job") +
        tile("Gave up", num(by.DEAD), "after bounded retries") +
      "</div>" +
      ((s.dead || []).length ? '<div class="sec"><span class="label">Gave up, by kind</span>' +
        '<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Kind</th><th>Count</th><th>Last error</th></tr></thead><tbody>' +
        s.dead.map((d) => '<tr><td data-l="Kind">' + esc(d.kind) + '</td><td data-l="Count">' + num(d.n) +
          '</td><td data-l="Last error"><div class="sub">' + esc(String(d.last_error || "").slice(0, 200)) + "</div></td></tr>").join("") +
        "</tbody></table></div></div>" : "") +
      '<div class="sec"><span class="label">Most recent 100 jobs</span>' +
        '<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Kind</th><th>State</th><th>Attempts</th><th>Runs at</th><th>Error</th><th></th></tr></thead><tbody>' +
        (jobs.length ? jobs.map((j) => "<tr>" +
          '<td data-l="Kind"><div class="prime">' + esc(j.kind) + '</div><div class="sub">' + esc(j.id) + "</div></td>" +
          '<td data-l="State">' + pill(j.state) + "</td>" +
          '<td data-l="Attempts">' + num(j.attempts) + (j.max_attempts ? " / " + num(j.max_attempts) : "") + "</td>" +
          '<td data-l="Runs at">' + (j.run_at ? esc(timeStr(j.run_at)) : "-") + "</td>" +
          '<td data-l="Error"><div class="sub">' + esc(String(j.error || "").slice(0, 140)) + "</div></td>" +
          '<td data-l="">' + (j.state === "DEAD"
            // Revive re-queues the job; a revived send step still goes through every gate check.
            ? '<button class="btn ghost sm" data-revive="' + esc(j.id) + '" title="Fix the cause first. A revived ' +
              'send step still goes through every gate check.">Retry</button>' : "") + "</td></tr>").join("")
          : '<tr><td colspan="6" style="color:var(--faint)">The queue is empty.</td></tr>') +
        "</tbody></table></div></div>";
  };

  WIRE.queue = function () {
    const refresh = async () => {
      if (!WS.hasApi()) return;
      try { ws.queue = await WS.api("GET", "/v1/jobs"); clearErr("queue"); }
      catch (e) { if (ws.queue) toast("Could not refresh the queue: " + e.message, { tone: "bad", mark: "fail" }); else loadErr.queue = e.message; }
      go("queue");
    };
    if (!ws.queue && !loadErr.queue && WS.hasApi()) refresh();
    wireRetry(() => { clearErr("queue"); go("queue"); });
    $$("[data-act='q-refresh']").forEach((b) => (b.onclick = refresh));
    $$("[data-revive]").forEach((b) => (b.onclick = async () => {
      try { await WS.api("POST", "/v1/jobs/" + b.dataset.revive + "/revive"); toast("Re-queued"); refresh(); }
      catch (e) { toast("Could not retry: " + e.message); }
    }));
  };

  /* Personal pages: the review queue for {{asset_link}}. Nothing here sends;
   * approving only makes a page viewable and lets the merge field resolve. */
  VIEWS.pages = function () {
    if (!WS.hasApi()) return backendOnly("Personal pages", "One reviewed page per prospect, linked from the email as {{asset_link}}.");
    const p = ws.pages;
    if (!p) return '<div class="page-head"><div><h2>Personal pages</h2></div></div>' +
      (loadErr.pages ? failedLoad("pages", "Could not load personal pages")
        : '<div class="card pad"><div class="loading"><div class="spin"></div>Loading pages</div></div>');
    const rows = p.data || [];
    const drafts = rows.filter((a) => a.status === "draft");
    const live = rows.filter((a) => a.status === "approved");
    // The research behind a draft, for the reviewer only (roadmap item 12).
    // GET /v1/assets carries it on drafts; the public page never does.
    const notes = (n) => '<div class="sub" style="margin-top:12px;padding:10px 12px;border:1px solid var(--border);border-radius:8px;line-height:1.6">' +
      '<div style="color:var(--gold);margin-bottom:6px">Research notes, for you only. Not shown on the page.</div>' +
      (n.whyNow ? "<div><b>Why now:</b> " + esc(n.whyNow) + "</div>" : "") +
      (n.productFit ? "<div><b>Product fit:</b> " + esc(n.productFit) + "</div>" : "") +
      ((n.angles || []).length ? "<div><b>Angles:</b></div><ul style=\"margin:4px 0 4px 18px\">" +
        n.angles.map((x) => "<li>" + esc(x) + "</li>").join("") + "</ul>" : "") +
      (n.warning ? '<div style="color:var(--faint)">' + esc(n.warning) + "</div>" : "") + "</div>";
    const card = (a) => '<div class="card" style="margin-bottom:14px"><div class="card-h">' +
      '<span class="pill ' + ({ draft: "warn", approved: "good", revoked: "muted" }[a.status]) + '">' + esc(a.status.toUpperCase()) + "</span>" +
      '<h3 style="margin-left:8px">' + esc(a.headline) + "</h3><span class=\"grow\"></span>" +
      '<span style="font-size:var(--t-micro);color:var(--faint)">' + esc(a.contact_name || "") + " · " + esc(a.contact_email || "") +
      " · " + esc(a.brand_id || "") + "</span></div>" +
      '<div class="card-b">' +
        (a.ai_assisted ? '<div class="sub" style="margin-bottom:8px;color:var(--gold)">Drafted from AI research. ' +
          "Check every claim against what you actually know about this account.</div>" : "") +
        (a.status === "draft"
          ? '<input class="input" data-f="headline" data-id="' + esc(a.id) + '" value="' + esc(a.headline) + '" style="width:100%;margin-bottom:8px">' +
            '<textarea class="ta" data-f="brief" data-id="' + esc(a.id) + '" data-keep style="min-height:160px">' + esc(a.brief) + "</textarea>" +
            '<input class="input" data-f="video_url" data-id="' + esc(a.id) + '" value="' + esc(a.video_url || "") +
              '" placeholder="https://' + esc((p.video_hosts || [])[0] || "your-domain") + '/segment-video.mp4" style="width:100%;margin-top:8px">' +
            '<input class="input" data-f="calendar_url" data-id="' + esc(a.id) + '" value="' + esc(a.calendar_url || "") +
              '" placeholder="https://booking link (optional)" style="width:100%;margin-top:8px">'
          : '<div style="white-space:pre-wrap;font-size:13px;color:var(--muted);line-height:1.6">' + esc(a.brief) + "</div>" +
            (a.video_url ? '<div class="sub" style="margin-top:8px">Video: ' + esc(a.video_url) + "</div>" : "")) +
        (a.status === "draft" && a.reviewer_notes ? notes(a.reviewer_notes) : "") +
        '<div class="rowflex" style="margin-top:12px">' +
          (a.status === "draft"
            ? '<button class="btn ghost sm" data-pg-save="' + esc(a.id) + '">Save draft</button>' +
              '<button class="btn sm" data-pg-approve="' + esc(a.id) + '">' + ico("check") + "I have read this. Approve</button>"
            : a.status === "approved"
              ? '<span class="sub">Approved by ' + esc(a.approved_by || "?") + " · " + esc(a.approved_at ? timeStr(a.approved_at) : "") +
                " · page loads (upper bound, includes link scanners): " + num(a.page_loads_upper_bound) + "</span>"
              : '<span class="sub">Revoked: ' + esc(a.revoke_reason || "") + "</span>") +
          '<span class="grow"></span>' +
          (a.status !== "revoked" ? '<button class="btn ghost sm" data-pg-revoke="' + esc(a.id) + '">' + ico("trash") + "Withdraw</button>" : "") +
        "</div></div></div>";
    return '<div class="page-head"><div><h2>Personal pages</h2>' +
      "<p>One page per prospect, reached from a single link in a plain-text email. A page is shown " +
      "only after a named person approves it and only while the contact could still be emailed. A " +
      "template that uses {{asset_link}} will not send to anyone without an approved page.</p></div>" +
      '<div class="head-actions"><button class="btn ghost" data-act="pg-refresh">' + ico("refresh") + "Refresh</button></div></div>" +
      '<div class="card pad" style="margin-bottom:16px"><span class="label">Draft a page for a contact</span>' +
        '<div class="rowflex" style="margin-top:10px">' +
          '<input class="input" id="pg-contact" placeholder="contact id (ct_...)" style="flex:1">' +
          '<input class="input" id="pg-brand" value="' + esc(ws.activeBrand && ws.activeBrand !== "all" ? ws.activeBrand : "") + '" placeholder="brand id" style="width:160px">' +
          '<button class="btn" data-act="pg-draft">' + ico("agent") + "Draft from research</button>" +
        '</div><div class="sub" style="margin-top:8px">Uses the account\'s remembered research. ' +
        "Only contacts with a live consent basis for that brand can have a page.</div></div>" +
      '<div class="stats">' + tile("Awaiting review", num(drafts.length), "drafts", true) +
        tile("Live", num(live.length), "approved pages") + "</div>" +
      (rows.length ? rows.map(card).join("") : '<div class="card pad" style="color:var(--faint)">No pages yet.</div>');
  };

  WIRE.pages = function () {
    const refresh = async () => {
      if (!WS.hasApi()) return;
      try { ws.pages = await WS.api("GET", "/v1/assets"); clearErr("pages"); }
      catch (e) { if (ws.pages) toast("Could not refresh pages: " + e.message, { tone: "bad", mark: "fail" }); else loadErr.pages = e.message; }
      go("pages");
    };
    if (!ws.pages && !loadErr.pages && WS.hasApi()) refresh();
    wireRetry(() => { clearErr("pages"); go("pages"); });
    const fieldsFor = (aid) => {
      const f = {};
      $$("[data-id='" + aid + "'][data-f]").forEach((el) => (f[el.dataset.f] = el.value));
      return f;
    };
    const why = (e) => (e.body && (e.body.errors || [e.body.reason || e.body.error]).join("; ")) || e.message;
    $$("[data-act='pg-refresh']").forEach((b) => (b.onclick = refresh));
    $$("[data-act='pg-draft']").forEach((b) => (b.onclick = async () => {
      const contact_id = (($("#pg-contact") || {}).value || "").trim();
      const brand_id = (($("#pg-brand") || {}).value || "").trim();
      if (!contact_id || !brand_id) return toast("Enter a contact id and a brand id");
      try { await WS.api("POST", "/v1/assets", { contact_id, brand_id }); toast("Draft created. Review it below."); refresh(); }
      catch (e) { toast("Refused: " + why(e)); }
    }));
    $$("[data-pg-save]").forEach((b) => (b.onclick = async () => {
      try { await WS.api("POST", "/v1/assets/" + b.dataset.pgSave, fieldsFor(b.dataset.pgSave)); toast("Saved"); refresh(); }
      catch (e) { toast("Refused: " + why(e)); }
    }));
    $$("[data-pg-approve]").forEach((b) => (b.onclick = async () => {
      const reviewer = window.prompt("Your name, recorded as the reviewer of this page:");
      if (!reviewer) return;
      try {
        // Save first, so what is approved is exactly what is on screen.
        await WS.api("POST", "/v1/assets/" + b.dataset.pgApprove, fieldsFor(b.dataset.pgApprove));
        await WS.api("POST", "/v1/assets/" + b.dataset.pgApprove + "/approve", { reviewer });
        toast("Approved"); refresh();
      } catch (e) { toast("Refused: " + why(e)); }
    }));
    $$("[data-pg-revoke]").forEach((b) => (b.onclick = async () => {
      const reason = window.prompt("Why is this page being withdrawn?", "withdrawn by operator");
      if (reason === null) return;
      try { await WS.api("POST", "/v1/assets/" + b.dataset.pgRevoke + "/revoke", { reason }); toast("Withdrawn"); refresh(); }
      catch (e) { toast("Could not withdraw: " + e.message); }
    }));
  };

  /* An import report that names every rejected row. The feature whose absence
   * produces "I imported 5,000 contacts and 1,200 vanished". */
  function importReport(r) {
    if (r && r.error === "missing_required_columns") {
      return '<div class="login-err">Missing required columns: ' + esc((r.missing || []).join(", ")) +
        '</div><div style="font-size:var(--t-micro);color:var(--muted);margin-top:8px">' + esc(r.message || "") + "</div>";
    }
    const reasons = Object.entries(r.rejectedByReason || {});
    return '<div class="stats" style="margin-bottom:12px">' +
      tile("Accepted", num(r.accepted), "with a live consent basis", true) +
      tile("Rejected", num(r.rejected), "nothing partial was written") +
      tile("New contacts", num(r.inserted), "inserted") +
      tile("Attached", num(r.attachedToExisting), "to existing records") +
      "</div>" +
      (r.verificationSkipped
        ? '<div style="font-size:var(--t-micro);color:var(--warn);margin-bottom:10px">' +
          "Verification was skipped: no verifier is registered. This is reported, not assumed to have passed." +
          "</div>" : "") +
      (r.rejectedByReason && r.rejectedByReason.domain_cannot_receive_mail
        ? '<div style="font-size:var(--t-micro);color:var(--muted);margin-bottom:10px;line-height:1.6;max-width:74ch">' +
          "<b>" + num(r.rejectedByReason.domain_cannot_receive_mail) + " row(s) rejected because the domain " +
          "has no MX record</b>, so it cannot receive mail at all. That is usually a typo in the domain, a " +
          "parked domain, or a reserved test domain. If DNS is unavailable here rather than the domain being " +
          "wrong, re-run with the deliverability check skipped." + "</div>" : "") +
      (reasons.length ? '<span class="label">Why rows were rejected</span>' +
        '<div class="bd" style="margin:8px 0 12px">' + reasons.map(([k, v]) =>
          '<div class="r"><span class="n">' + esc(k.replace(/_/g, " ")) +
          '</span><span class="t"><i style="width:' +
          Math.round((v / Math.max(1, r.rejected)) * 100) + '%"></i></span>' +
          '<span class="v">' + v + "</span></div>").join("") + "</div>" : "") +
      ((r.rejectedRows || []).length ? '<div class="tbl-wrap"><table class="tbl"><thead><tr>' +
        "<th>Line</th><th>Email</th><th>Reason</th><th>Detail</th></tr></thead><tbody>" +
        (r.rejectedRows || []).slice(0, 50).map((x) =>
          '<tr><td data-l="Line" class="num">' + x.line + '</td><td data-l="Email">' + esc(x.email || "") +
          '</td><td data-l="Reason">' + esc(x.reason) + '</td><td data-l="Detail">' +
          '<span style="font-size:var(--t-micro);color:var(--faint)">' + esc(String(x.detail || "").slice(0, 160)) +
          "</span></td></tr>").join("") + "</tbody></table></div>" +
        (r.rejectedTruncated ? '<div style="font-size:var(--t-micro);color:var(--faint);margin-top:6px">' +
          "First 500 shown.</div>" : "") : "");
  }

