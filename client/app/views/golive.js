/* client/app/views/golive.js: the Go live screen.
 * A part of /app.js, not a standalone script: the parts listed in
 * client/app/parts.json are joined in order into one function scope.
 * See docs/ARCHITECTURE.md. */
  // ------------------------------------------------------------ GO LIVE
  // Everything that decides whether this system may contact a real person.
  // It was all reachable by API and invisible in the app, which is the same as
  // not existing: an operator cannot act on a gate they cannot see.
  VIEWS.golive = function () {
    const g = ws.golive || null;
    const cov = (g && g.coverage) || {};
    const checks = (g && g.checks) || [];
    const blocking = checks.filter((c) => c.blocking);
    const advisory = checks.filter((c) => !c.blocking);
    const armed = g && g.armed;

    // Without a backend there is nothing to check, and spinning forever is
    // worse than saying so. Explain what the gate does and what it needs.
    if (!WS.hasApi()) {
      const items = [
        ["No generated sample contacts present", "Fiction in the database makes every figure meaningless."],
        ["At least one real contact, imported with provenance", "Consent cannot be reconstructed after the fact."],
        ["Every contact has a live consent basis", "Scoped per brand, with its own expiry clock."],
        ["Sender identification set", "Legal name, mailing address and contact details in every message."],
        ["An active mailbox with a valid timezone", "Daily caps reset on the mailbox's own clock."],
        ["No open critical alerts", "A paused mailbox or missing identification blocks arming."],
        ["A reachable unsubscribe URL", "The opt-out link has to actually work."],
        ["SPF and DMARC present on every sending domain", "Unverifiable counts as not ready, not as fine."],
        ["A clearance record on file", "Who authorised activation, and when."],
      ];
      return '<div class="page-head"><div><h2>Go live</h2>' +
        "<p>The gate that decides whether this system may contact a real person. It runs against the " +
        "backend, so it is unavailable in this browser-only build.</p></div></div>" +
        '<div class="banner muted"><span class="pill muted">BACKEND REQUIRED</span>' +
        "<span>This build has no server, so there is nothing to arm and nothing that can send. " +
        "Run the API locally and the checks below become live.</span></div>" +
        '<div class="card"><div class="card-h"><h3>What must pass before sending is armed</h3>' +
          '<span class="grow"></span><span style="font-size:var(--t-micro);color:var(--faint)">' +
          items.length + " blocking checks</span></div>" +
          '<div class="card-b"><div class="stack">' +
          items.map((it, i) =>
            '<div class="rowflex" style="align-items:flex-start;gap:10px">' +
            '<span class="pill muted" style="margin-top:1px">' + (i + 1) + "</span>" +
            '<div class="grow"><div class="prime">' + esc(it[0]) + "</div>" +
            '<div class="sub" style="margin-top:2px">' + esc(it[1]) + "</div></div></div>").join("") +
          "</div>" +
          '<div style="margin-top:16px;padding-top:14px;border-top:1px solid var(--border-soft);' +
            'font-size:12px;color:var(--muted);line-height:1.6;max-width:74ch">' +
            "<b>A passing gate is not a legal opinion.</b> It means the system is configured correctly. " +
            "Qualified Canadian legal review of the consent basis for a list is required before sending. " +
            "See docs/GO-LIVE.md and docs/COMPLIANCE.md in the repository." +
          "</div></div></div>";
    }

    if (!g) {
      return '<div class="page-head"><div><h2>Go live</h2>' +
        "<p>The gate that decides whether this system may contact a real person.</p></div></div>" +
        '<div class="card pad"><div class="loading"><div class="spin"></div>' +
        "Running the readiness checks</div></div>";
    }

    /* Where a failing check gets fixed (tester feedback UX-03). Some are fixed on
     * this page; the rest are set up through the API following the campaign
     * setup guide, and say so, so nobody hunts for a screen that does not exist. */
    const FIX_HERE = { no_demo_data: "gl-import", has_real_contacts: "gl-import", consent_coverage: "gl-import",
      consent_expiring: "gl-import", no_critical_alerts: "gl-alerts" };
    const fixLink = (c) => {
      if (c.status === "pass") return "";
      if (c.key === "sender_identification")
        return '<div style="margin-top:8px"><button class="btn ghost sm" data-fixnav="settings" data-fixfocus="identity">Fix in Settings</button></div>';
      const target = FIX_HERE[c.key];
      return target
        ? '<div style="margin-top:8px"><button class="btn ghost sm" data-fix="' + target + '">Fix this below</button></div>'
        : '<div style="margin-top:8px;font-size:var(--t-micro);color:var(--faint)">Set up outside the app: see docs/CAMPAIGN-SETUP.md</div>';
    };
    const row = (c) => {
      const pill = '<span class="checkstate">' + mark(c.status === "pass" ? "pass" : c.status === "unverified" ? "unverified" : "fail") +
        (c.status === "pass" ? '<span class="pill good">PASS</span>'
        : c.status === "unverified" ? '<span class="pill warn">UNVERIFIED</span>'
        : '<span class="pill bad">FAIL</span>') + "</span>";
      return '<tr><td data-l="CHECK"><div class="prime">' + esc(c.key.replace(/_/g, " ")) + "</div>" +
        '<div class="sub">' + esc(c.summary || "") + "</div></td>" +
        '<td data-l="STATUS">' + pill + "</td>" +
        '<td data-l="WHAT TO DO">' + (c.remedy
          ? '<div style="font-size:12px;color:var(--muted);line-height:1.5;max-width:60ch">' + esc(c.remedy) + "</div>"
          : '<span style="color:var(--faint)">nothing to do</span>') + fixLink(c) + "</td></tr>";
    };

    return failedLoad("golive", "Could not re-run the checks") +
      '<div class="page-head"><div><h2>Go live</h2>' +
      '<p>Sending is refused until every <span data-term="blocking">blocking check</span> passes. A green gate means this system is ' +
      "configured correctly. It is not a legal opinion.</p></div>" +
      '<div class="head-actions">' +
        '<button class="btn ghost" data-act="gl-refresh">' + ico("refresh") + "Re-run checks</button>" +
        (armed
          ? '<button class="btn danger" data-act="gl-disarm">' + ico("pause") + "Disarm sending</button>"
          : '<button class="btn" data-act="gl-arm"' + (g.canArm ? "" : " disabled") + ">" +
            ico("send") + "Hold to arm sending</button>") +
      "</div></div>" +

      // The one thing an operator must never misread.
      '<div class="card pad" style="margin-bottom:18px;' + (armed
        ? "border-color:rgba(78,203,142,.4);background:linear-gradient(180deg,var(--up-wash),transparent 70%),var(--ink-1)"
        : "border-color:var(--gold-edge);background:linear-gradient(180deg,var(--gold-wash),transparent 70%),var(--ink-1)") + '">' +
        '<div class="rowflex"><span class="' + (armed ? "pill good" : "pill gold") + '">' +
          (armed ? "ARMED" : "DISARMED") + "</span>" +
          '<span style="font-weight:600">' + (armed
            ? "Messages can be delivered."
            : "Nothing will be delivered, whatever a campaign says.") + "</span>" +
          '<span class="grow"></span>' +
          '<span style="font-size:12px;color:var(--faint)">' +
            blocking.filter((c) => c.status === "pass").length + " of " + blocking.length +
            " blocking checks passing</span></div>" +
        (g.canArm || armed ? "" :
          '<div style="font-size:12px;color:var(--muted);margin-top:10px">' +
          esc(g.disclaimer || "") + "</div>") +
      "</div>" +

      '<div class="stats">' +
        tile("Real contacts", num(cov.realContacts), "imported with provenance", true) +
        tile("With live consent", num(cov.withLiveBasis), "may be contacted") +
        tile("Sample data", num(cov.demoContacts), cov.demoContacts ? "must be purged" : "none present") +
        tile("Expiring in 30 days", num(cov.expiringIn30Days), "implied consent clocks") +
      "</div>" +

      '<div class="sec"><span class="label">Blocking checks</span>' +
        '<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Check</th><th>Status</th>' +
        "<th>What to do</th></tr></thead><tbody>" +
        blocking.map(row).join("") + "</tbody></table></div></div>" +

      (advisory.length ? '<div class="sec"><span class="label">Advisory</span>' +
        '<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Check</th><th>Status</th>' +
        "<th>What to do</th></tr></thead><tbody>" +
        advisory.map(row).join("") + "</tbody></table></div></div>" : "") +

      '<div class="split">' +
        '<div class="card" id="gl-alerts" tabindex="-1"><div class="card-h"><h3>Open alerts</h3><span class="grow"></span>' +
          '<span style="font-size:var(--t-micro);color:var(--faint)">' + ((ws.alerts || []).length) + " open</span></div>" +
          '<div class="card-b">' + ((ws.alerts || []).length === 0
            ? '<div style="color:var(--faint);font-size:13px">Nothing outstanding.</div>'
            : (ws.alerts || []).map((a) =>
              '<div style="padding:10px 0;border-bottom:1px solid var(--border-soft)">' +
              '<div class="rowflex"><span class="pill ' +
                (a.severity === "critical" ? "bad" : a.severity === "warn" ? "warn" : "muted") + '">' +
                esc(a.severity) + "</span>" +
              '<span class="prime">' + esc(a.subject) + "</span>" +
              (a.count > 1 ? '<span class="chip">x' + a.count + "</span>" : "") +
              '<span class="grow"></span>' +
              '<button class="btn ghost sm" data-ack="' + esc(a.id) + '">Acknowledge</button>' +
              '<button class="btn ghost sm" data-resolve="' + esc(a.id) + '">Resolve…</button></div>' +
              '<div style="font-size:12px;color:var(--muted);margin-top:4px;line-height:1.5">' +
                esc(a.detail || "") + "</div></div>").join("")) + "</div></div>" +

        '<div class="stack">' +
          '<div class="card"><div class="card-h"><h3>Consent by basis</h3></div><div class="card-b">' +
            ((cov.byBasis || []).length === 0
              ? '<div style="color:var(--faint);font-size:13px">No consent recorded yet.</div>'
              : '<div class="bd">' + (cov.byBasis || []).map((b) => {
                  const pct = cov.withLiveBasis ? Math.round((b.n / cov.withLiveBasis) * 100) : 0;
                  return '<div class="r"><span class="n">' + esc(String(b.basis).replace(/_/g, " ")) +
                    '</span><span class="t"><i style="width:' + pct + '%"></i></span>' +
                    '<span class="v">' + b.n + "</span></div>";
                }).join("") + "</div>") + "</div></div>" +

          '<div class="card"><div class="card-h"><h3>Job queue</h3></div><div class="card-b">' +
            '<div class="kv">' +
              Object.entries((ws.jobs && ws.jobs.byState) || {}).map(([k, v]) =>
                '<div><div class="k">' + esc(k) + '</div><div class="v num">' + v + "</div></div>").join("") +
              '<div><div class="k">Overdue</div><div class="v num"' +
                (((ws.jobs || {}).overdue) ? ' style="color:var(--bad)"' : "") + ">" +
                num((ws.jobs || {}).overdue) + "</div></div>" +
              '<div><div class="k">Stalled</div><div class="v num"' +
                (((ws.jobs || {}).stalled) ? ' style="color:var(--bad)"' : "") + ">" +
                num((ws.jobs || {}).stalled) + "</div></div>" +
            "</div>" +
            ((ws.jobs && ws.jobs.dead && ws.jobs.dead.length)
              ? '<div style="margin-top:12px"><span class="label">Gave up</span>' +
                (ws.jobs.dead || []).map((d) => '<div style="font-size:12px;color:var(--muted);margin-top:6px">' +
                  esc(d.kind) + " x" + d.n + ": " + esc(String(d.last_error || "").slice(0, 120)) + "</div>").join("") + "</div>"
              : "") +
          "</div></div>" +
        "</div>" +
      "</div>" +

      '<div class="card pad" id="gl-import" tabindex="-1" style="margin-top:18px">' +
        '<span class="label">Import real contacts</span>' +
        '<p style="font-size:12px;color:var(--muted);margin:8px 0 12px;max-width:72ch;line-height:1.6">' +
        "Consent provenance is required at import because it cannot be reconstructed later. Paste CSV " +
        "with the template columns, or download the template first. Every rejected row comes back with " +
        "its line number and reason.</p>" +
        '<textarea class="ta" id="imp-csv" data-keep placeholder="email,name,company,consent_basis,consent_captured_at,consent_source&#10;..."></textarea>' +
        '<div class="rowflex" style="margin-top:10px">' +
          '<button class="btn" data-act="imp-run">' + ico("up") + "Import</button>" +
          '<button class="btn ghost" data-act="imp-template">' + ico("down") + "Get template</button>" +
          '<label class="toggle" title="A domain with no MX record cannot receive mail, so those rows ' +
            'are rejected. Skip only when testing, or when DNS is unavailable.">' +
            '<input type="checkbox" id="imp-skipmx"' + (ws.impSkipMx ? " checked" : "") +
            '><span class="tr"></span>' +
            '<span style="font-size:var(--t-micro);color:var(--faint)">Skip deliverability check</span></label>' +
          '<span class="grow"></span>' +
          (cov.demoContacts ? '<button class="btn danger" data-act="imp-purge">' +
            ico("trash") + "Purge " + num(cov.demoContacts) + " sample contacts</button>" : "") +
        "</div>" +
        '<div id="imp-out" style="margin-top:12px">' +
          (ws.lastImport ? importReport(ws.lastImport) : "") + "</div>" +
      "</div>";
  };

  WIRE.golive = function () {
    const load = () => Promise.all([
      WS.api("GET", "/v1/readiness"),
      WS.api("GET", "/v1/alerts"),
      WS.api("GET", "/v1/jobs"),
    ]).then(([rd, al, jb]) => {
      ws.golive = rd;
      ws.alerts = (al && al.data) || [];
      ws.jobs = (jb && jb.stats) || {};
      goliveLoaded = true;
      clearErr("golive");
      return rd;
    });
    const refresh = async (shown) => {
      if (!WS.hasApi()) return;
      try {
        await (shown ? toastTask(load(), {
          loading: "Re-running the readiness checks",
          success: (rd) => "Checks re-run: " + ((rd.checks || []).filter((c) => c.blocking && c.status === "pass").length) +
            " of " + ((rd.checks || []).filter((c) => c.blocking).length) + " blocking checks passing",
          error: (e) => "Could not re-run the checks: " + e.message,
        }) : load());
      } catch (e) { loadErr.golive = e.message; }
      go("golive");
    };
    wireRetry(() => refresh(true));
    // Arming lets mail leave, so it takes a sustained press (React Bits Hold
    // Button); a click alone only says how. Disarming is never held up.
    async function armOrDisarm(arming) {
      try {
        const r = await WS.api("POST", "/v1/readiness/arm", { armed: arming });
        toast(r.armed ? "Sending armed" : "Sending disarmed", { tone: r.armed ? "good" : "", mark: "pass" });
      } catch (e) {
        toast(arming ? "Refused: readiness checks still failing" : "Could not disarm", { tone: "bad", mark: "fail", ms: 7000 });
      }
      refresh();
    }
    const armBtn = $("[data-act='gl-arm']");
    if (armBtn && window.DRDUI) window.DRDUI.holdButton(armBtn, {
      ms: 1200, hint: "Press and hold to arm sending.",
      onTap: () => toast("Press and hold to arm sending. Letting go early cancels."),
      onConfirm: () => armOrDisarm(true),
    });
    // Boot reads the readiness verdict for the status strip, but alerts and
    // jobs are only fetched here, so the first visit always loads the full set.
    if (!goliveLoaded && WS.hasApi()) refresh();
    if (ws.impFeedback) { formFeedback($("#imp-out"), ws.impFeedback === "ok"); ws.impFeedback = null; }

    $$("[data-fixnav]").forEach((b) => b.addEventListener("click", () => {
      const focusId = b.dataset.fixfocus;
      go(b.dataset.fixnav);
      setTimeout(() => { const el = focusId && document.getElementById(focusId); if (el) { el.scrollIntoView({ block: "start" }); el.focus({ preventScroll: true }); } }, 60);
    }));
    $$("[data-fix]").forEach((b) => b.addEventListener("click", () => {
      const el = document.getElementById(b.dataset.fix);
      if (!el) return;
      el.scrollIntoView({ behavior: REDUCED_MOTION ? "auto" : "smooth", block: "start" });
      el.focus({ preventScroll: true });
    }));

    $$("[data-act]").forEach((b) => b.addEventListener("click", async () => {
      const act = b.dataset.act;
      if (act === "gl-refresh") return refresh(true);
      if (act === "gl-arm") return; // hold-to-confirm, wired above
      if (act === "gl-disarm") return armOrDisarm(false);
      if (act === "imp-template") {
        try {
          const t = await WS.api("GET", "/v1/import/template");
          const el = $("#imp-csv");
          if (el) el.value = t.csv || "";
          toast("Template loaded. Replace the example row.");
        } catch (e) { toast("Could not load the template"); }
        return;
      }
      if (act === "imp-run") {
        const csv = ($("#imp-csv") || {}).value || "";
        if (!csv.trim()) return toast("Paste some CSV first");
        const out = $("#imp-out");
        if (out) out.innerHTML = '<div class="loading"><div class="spin"></div>Importing</div>';
        try {
          // Remembered in state: a repaint recreates the control, and losing the
          // operator's choice on every action is its own small bug.
          ws.impSkipMx = !!(($("#imp-skipmx") || {}).checked);
          const r = await WS.api("POST", "/v1/import", { csv, skip_mx: ws.impSkipMx });
          // Held in state: refresh() repaints the whole view, and an earlier
          // version wrote the report straight into the DOM, so the repaint
          // destroyed the one thing the operator needed to read.
          ws.lastImport = r;
          ws.impFeedback = r && r.rejected ? "err" : "ok";
          refresh();
        } catch (e) {
          // The API attaches the parsed body to the error. Showing only
          // e.message loses the part that says what to fix.
          if (e.body) { ws.lastImport = e.body; ws.impFeedback = "err"; go("golive"); }
          else if (out) { out.innerHTML = '<div class="login-err" role="alert">' + esc(e.message) + "</div>"; formFeedback(out, false); }
        }
        return;
      }
      if (act === "imp-purge") {
        toast("Run `node server/data/purge-demo.js` on the server. Not exposed over the API on purpose.");
        return;
      }
    }));

    $$("[data-ack]").forEach((b) => b.addEventListener("click", async () => {
      try {
        await WS.api("POST", "/v1/alerts/" + b.dataset.ack + "/ack");
        refresh();
      } catch (e) { toast("Could not acknowledge"); }
    }));
    // Resolving clears the alert for the readiness gate, so it asks what was
    // checked or fixed; the reason is audited. Acknowledging alone does not
    // clear a critical alert.
    $$("[data-resolve]").forEach((b) => b.addEventListener("click", async () => {
      const reason = window.prompt("What did you check or fix? (recorded in the audit log)");
      if (reason == null) return;
      try {
        await WS.api("POST", "/v1/alerts/" + b.dataset.resolve + "/resolve", { reason });
        toast("Alert resolved");
        refresh();
      } catch (e) { toast("Not resolved: " + ((e.body && (e.body.message || e.body.error)) || e.message)); }
    }));
  };

