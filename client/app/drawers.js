/* client/app/drawers.js: the company, person and campaign drawers.
 * A part of /app.js, not a standalone script: the parts listed in
 * client/app/parts.json are joined in order into one function scope.
 * See docs/ARCHITECTURE.md. */
  // ============================================================ DRAWERS
  let drawerOpener = null;
  /* Plain definitions for the product's own words, shown on hover and focus. */
  const TERMS = {
    icp: "Ideal customer profile: the kind of organisation a campaign is aimed at, described by size, sector, location and buying signals.",
    fit: "How well a brand suits cold outbound email: Strong, Partial or Low. Roll-up means the portfolio view across every brand, not a pipeline of its own.",
    blocking: "A check that must pass before sending can be armed. Advisory checks warn but never block.",
    autopilot: "When on, replies the classifier marks safe may go without review. Replies held for review always wait for a person.",
    sample: "Generated contacts and data that ship with the demo. They can never be emailed, but every count includes them until they are purged.",
  };
  function applyTerms(root) { if (window.DRDUI && window.DRDUI.termTips && root) window.DRDUI.termTips(root, TERMS); }
  function openDrawer(html, footer) {
    // Keyboard users: move focus into the drawer and give it back on close
    // (UI audit: focus stayed behind the drawer and was lost on close).
    drawerOpener = document.activeElement;
    $("#drawer").innerHTML = html + (footer ? '<div class="drawer-f">' + footer + "</div>" : "");
    $("#drawer").classList.add("on"); $("#veil").classList.add("on");
    const x = $("#drawer .x"); if (x) { x.onclick = closeDrawer; x.focus(); }
    applyTerms($("#drawer"));
    // Its contents follow it in, staggered in CSS (styles.css, MOTION), so a
    // stalled script can never leave them invisible.
    $$("#drawer .drawer-h, #drawer .drawer-b > *, #drawer .drawer-f").slice(0, 10)
      .forEach((el, i) => { el.style.setProperty("--di", i); el.classList.add("d-in"); });
    if (window.DRDUI && window.DRDUI.edgeFade) { const b = $("#drawer .drawer-b"); if (b) { b.removeAttribute("data-fade"); window.DRDUI.edgeFade(b); } }
  }
  function closeDrawer() {
    const wasOpen = $("#drawer").classList.contains("on");
    $("#drawer").classList.remove("on"); $("#veil").classList.remove("on");
    if (wasOpen && drawerOpener && drawerOpener.focus) { try { drawerOpener.focus(); } catch (e) {} }
    drawerOpener = null;
  }

  function openCompany(id) {
    const co = E.companyById(id); if (!co) return;
    const scored = (state.company.results || []).find((c) => c.id === id);
    const sc = scored ? scored._breakdown : E.scoreCompany(co, E.parseQuery(""), null);
    const staff = D.peopleByCompany[co.id] || [];
    openDrawer(
      '<div class="drawer-h"><div><h3>' + esc(co.name) + "</h3>" +
        '<div class="sub">' + esc(co.sub) + " · " + esc(co.domain) + "</div></div>" +
        '<button class="x" aria-label="Close">×</button></div>' +
      '<div class="drawer-b">' +
        '<div class="rowflex" style="justify-content:space-between;margin-bottom:16px">' +
          '<span class="score ' + scoreCls(sc.total) + '"><b style="font-size:28px">' + sc.total + '</b><span>/100</span></span>' +
          '<span class="pill ' + (sc.total >= 82 ? "gold" : "muted") + '">' + esc(sc.band) + "</span></div>" +
        '<div class="sec"><span class="label">Score breakdown</span><div class="bd">' +
          bdRow("Company fit", sc.companyFit, 30) + bdRow("Buyer fit", sc.buyerFit, 20) +
          bdRow("Intent signal", sc.intent, 20) + bdRow("Timing", sc.timing, 10) +
          bdRow("Data confidence", sc.dataConfidence, 10) + bdRow("Personalization", sc.personalization, 10) +
        "</div></div>" +
        '<div class="sec"><span class="label">Firmographics</span><div class="kv">' +
          kv("Industry", co.industry) + kv("Headquarters", co.city + ", " + co.country) +
          kv("Employees", num(co.size)) + kv("Est. revenue", co.revenue) +
          kv("Founded", co.founded) + kv("Monthly traffic", num(co.traffic)) +
          (co.funding ? kv("Funding", co.funding.round + " " + co.funding.amount + " (" + co.funding.date + ")") : "") +
        "</div></div>" +
        (co.tech.length ? '<div class="sec"><span class="label">Technologies</span><div class="chips">' + co.tech.map((t) => '<span class="chip">' + esc(t) + "</span>").join("") + "</div></div>" : "") +
        (co.signals.length ? '<div class="sec"><span class="label">Buying signals</span><div class="chips">' + co.signals.map((s) => '<span class="pill muted">' + esc(s) + "</span>").join("") + "</div></div>" : "") +
        '<div class="sec"><span class="label">Decision makers (' + staff.length + ")</span>" +
          staff.map((p) => '<div class="rowflex" style="justify-content:space-between;padding:8px 0;border-top:1px solid var(--border-soft)">' +
            "<div><div style=\"font-size:var(--t-body);font-weight:600\">" + esc(p.name) + "</div>" +
            '<div style="font-size:var(--t-micro);color:var(--muted)">' + esc(p.title) + "</div>" +
            '<div style="font-size:var(--t-micro);color:var(--muted)">' + esc(p.email) + "</div></div>" +
            '<div style="display:flex;flex-direction:column;gap:4px;align-items:flex-end">' +
            '<span class="pill ' + (p.verified ? "good" : "warn") + '">' + esc(p.emailStatus) + "</span>" +
            '<button class="btn ghost sm" data-draft="' + p.id + '">' + ico("agent") + 'Draft email</button></div></div>').join("") +
        "</div>" +
        '<div id="draftzone"></div>' +
      "</div>",
      '<button class="btn" data-research="' + co.id + '">' + ico("agent") + 'Deep research</button>' +
      '<button class="btn ghost" data-look="' + co.id + '">' + ico("similar") + 'Find lookalikes</button>' +
      '<button class="btn ghost" data-addco="' + co.id + '">' + ico("plus") + 'Add to campaign</button>'
    );
    $$("[data-draft]").forEach((b) => (b.onclick = () => {
      const p = E.personById(b.dataset.draft);
      const em = E.generateEmail(co, p, { tone: "consultative" });
      $("#draftzone").innerHTML = '<div class="card pad" style="margin-top:6px">' +
        '<div class="label" style="margin-bottom:8px">AI draft for ' + esc(p.name) + "</div>" +
        '<div style="font-size:var(--t-micro);color:var(--faint);margin-bottom:4px">Subject</div>' +
        '<div style="font-size:var(--t-body);font-weight:600;margin-bottom:10px">' + esc(em.subject) + "</div>" +
        '<textarea class="ta">' + esc(em.body) + "</textarea>" +
        '<div style="font-size:var(--t-micro);color:var(--muted);margin-top:8px">Personalization: ' + esc(em.strength) + "</div></div>";
      $("#draftzone").scrollIntoView({ behavior: "smooth", block: "nearest" });
    }));
    $("[data-research]").onclick = () => openResearch(co.id);
    $("[data-look]").onclick = () => { closeDrawer(); state.company.query = "Companies like " + co.name;
      const r = E.lookalikes(co); state.company.results = r; state.company.criteria = E.parseQuery(co.industry);
      state.company.sel = new Set(); go("companies"); localOnlyToast("Found " + r.length + " sample lookalikes of " + co.name); };
    $("[data-addco]").onclick = () => { state.company.sel = new Set([co.id]); addSelectedToCampaign(); };
  }
  function bdRow(n, v, max) {
    return '<div class="r"><span class="n">' + esc(n) + '</span><span class="t"><i style="width:' + Math.round((v / max) * 100) + '%"></i></span>' +
      '<span class="v">' + v + "/" + max + "</span></div>";
  }

  function openResearch(coId) {
    const co = E.companyById(coId);
    const r = E.deepResearch(co);
    ws.research[coId] = { at: Date.now() };
    ws.credits.used += 4; save(); audit("research.generated", co.name);
    openDrawer(
      '<div class="drawer-h"><div><h3>Deep research: ' + esc(co.name) + "</h3>" +
        '<div class="sub">Generated ' + timeStr(r.generatedAt) + " · 4 credits</div></div><button class=\"x\" aria-label=\"Close\">×</button></div>" +
      '<div class="drawer-b">' +
        sec("Company overview", '<div style="font-size:var(--t-body);color:var(--muted);line-height:1.65">' + esc(r.overview) + "</div>") +
        sec("Buying signals", r.buyingSignals.map((b) => '<div class="rowflex" style="justify-content:space-between;padding:6px 0">' +
          '<span style="font-size:var(--t-body)">' + esc(b.signal) + '</span><span class="pill ' + (b.weight === "Strong" ? "good" : b.weight === "Moderate" ? "warn" : "muted") + '">' + esc(b.weight) + "</span></div>").join("")) +
        sec("Likely pain points", '<div class="chips">' + r.painPoints.map((p) => '<span class="chip">' + esc(p) + "</span>").join("") + "</div>") +
        sec("Product fit", '<div style="font-size:var(--t-body);color:var(--muted);line-height:1.65">' + esc(r.productFit) + "</div>") +
        sec("Why now", '<div style="font-size:var(--t-body);color:var(--muted);line-height:1.65">' + esc(r.whyNow) + "</div>") +
        (r.competitors.length ? sec("Competitive context", '<div class="chips">' + r.competitors.map((c) => '<span class="chip">' + esc(c) + "</span>").join("") + "</div>") : "") +
        (r.technologies.length ? sec("Relevant technologies", '<div class="chips">' + r.technologies.map((c) => '<span class="chip">' + esc(c) + "</span>").join("") + "</div>") : "") +
        (r.decisionMaker ? sec("Primary decision maker", '<div style="font-size:var(--t-body)">' + esc(r.decisionMaker.name) + ", " + esc(r.decisionMaker.title) +
          '<div style="color:var(--muted);font-size:var(--t-fine)">' + esc(r.decisionMaker.email) + "</div></div>") : "") +
        sec("Personalization angles", r.angles.map((a) => '<div style="display:flex;gap:8px;font-size:var(--t-fine);color:var(--muted);padding:4px 0"><span class="tick"></span><span>' + esc(a) + "</span></div>").join("")) +
        sec("Outreach recommendation", '<div style="font-size:var(--t-body);color:var(--white)">' + esc(r.recommendation) + "</div>") +
        sec("Sources", '<div class="chips">' + r.sources.map((s) => '<span class="chip">' + esc(s) + "</span>").join("") + "</div>") +
      "</div>",
      '<button class="btn ghost" data-back="' + co.id + '">Back to account</button>'
    );
    $("[data-back]").onclick = () => openCompany(co.id);
    localOnlyToast("Sample research complete");
  }
  function sec(t, body) { return '<div class="sec"><span class="label">' + esc(t) + "</span>" + body + "</div>"; }

  function openPerson(id) {
    const p = E.personById(id); if (!p) return;
    const co = E.companyById(p.companyId);
    const em = E.generateEmail(co, p, { tone: "consultative" });
    openDrawer(
      '<div class="drawer-h"><div><h3>' + esc(p.name) + "</h3>" +
        '<div class="sub">' + esc(p.title) + " · " + esc(co.name) + "</div></div><button class=\"x\" aria-label=\"Close\">×</button></div>" +
      '<div class="drawer-b">' +
        '<div class="sec"><div class="kv">' +
          kv("Seniority", p.seniority) + kv("Department", p.department) +
          kv("Email", p.email) + kv("Email status", p.emailStatus) +
          kv("Phone", p.phone || "Not available") + kv("Location", p.city + ", " + p.country) +
          kv("LinkedIn", "linkedin.com/" + p.linkedin) + kv("Company size", num(co.size)) +
        "</div></div>" +
        sec("Account", '<div style="font-size:var(--t-body);color:var(--muted);line-height:1.6">' + esc(co.desc) + "</div>" +
          '<div class="chips" style="margin-top:8px">' + co.signals.map((s) => '<span class="pill muted">' + esc(s) + "</span>").join("") + "</div>") +
        sec("AI outreach draft", '<div style="font-size:var(--t-micro);color:var(--faint);margin-bottom:4px">Subject</div>' +
          '<div style="font-size:var(--t-body);font-weight:600;margin-bottom:10px">' + esc(em.subject) + "</div>" +
          '<textarea class="ta" id="pdraft">' + esc(em.body) + "</textarea>" +
          '<div style="font-size:var(--t-micro);color:var(--muted);margin-top:8px">Strength: ' + esc(em.strength) + "</div>") +
      "</div>",
      '<button class="btn" data-openco2="' + co.id + '">View account</button>' +
      '<button class="btn ghost" data-copy="1">' + ico("copy") + 'Copy email</button>'
    );
    $("[data-openco2]").onclick = () => openCompany(co.id);
    $("[data-copy]").onclick = () => { const t = $("#pdraft").value; if (navigator.clipboard) navigator.clipboard.writeText(t).catch(() => {}); toast("Copied"); };
  }

  /* Stopped leads (Blocked / NeedsReview) for a campaign, live from the
   * server, each with a Resume button. Resume asks for a reason and, when an
   * earlier attempt is unclear, what the mailbox shows. The server re-applies
   * every check (Active, armed, consent, suppression) and the step still goes
   * through the send gate. */
  async function loadStoppedLeads(c) {
    const box = $("#stopped-leads"); if (!box) return;
    let rows = [];
    try {
      rows = ((await WS.api("GET", "/v1/leads?campaign_id=" + encodeURIComponent(c.id))).data || [])
        .filter((l) => l.status === "Blocked" || l.status === "NeedsReview");
    } catch (e) {
      box.innerHTML = '<span class="label">Stopped leads</span><div style="font-size:var(--t-micro);color:var(--bad)">Could not load: ' + esc(e.message) + "</div>";
      return;
    }
    box.innerHTML = '<span class="label">Stopped leads (' + rows.length + ")</span>" + (rows.length ? rows.map((l) =>
      '<div class="rowflex" style="justify-content:space-between;padding:8px 0;border-top:1px solid var(--border-soft)">' +
        '<div><div style="font-size:var(--t-fine);font-weight:600">' + esc(l.name || l.email) + "</div>" +
        '<div style="font-size:var(--t-micro);color:var(--faint)">' + esc(l.status) + " · " + esc(l.exit_reason || "no reason recorded") + "</div></div>" +
        '<button class="btn ghost sm" data-resume="' + esc(l.contact_id) + '" data-resume-status="' + esc(l.status) + '">Resume…</button></div>').join("")
      : '<div style="font-size:var(--t-micro);color:var(--faint)">None. Every lead is running or finished.</div>');
    $$("[data-resume]").forEach((b) => b.addEventListener("click", async () => {
      const reason = window.prompt("Why is it safe to resume this lead? (recorded in the audit log)");
      if (reason == null) return;
      const body = { contact_ids: [b.dataset.resume], reason };
      if (b.dataset.resumeStatus === "NeedsReview") {
        const seen = window.prompt("The earlier attempt is unclear. Check the mailbox's Sent folder, then type delivered or not_delivered.");
        if (seen == null) return;
        body.prior_attempt = seen.trim();
      }
      try {
        const r = await WS.api("POST", "/v1/campaigns/" + encodeURIComponent(c.id) + "/resume", body);
        const res = (r.results || [])[0] || {};
        toast(res.ok ? "Resumed: " + String(res.decision).replace(/_/g, " ") : "Not resumed: " + (res.message || res.error));
        loadStoppedLeads(c);
      } catch (e) { toast("Not resumed: " + ((e.body && (e.body.message || e.body.error)) || e.message)); }
    }));
  }

  function openCampaign(id) {
    const c = ws.campaigns.find((x) => x.id === id); if (!c) return;
    const icp = allIcps().find((i) => i.id === c.icpId);
    const leads = c.leadIds.map((lid) => E.personById(lid)).filter(Boolean).slice(0, 12);
    openDrawer(
      '<div class="drawer-h"><div><h3>' + esc(c.name) + "</h3>" +
        '<div class="sub">' + esc(c.goal) + " · " + (icp ? esc(icp.name) : "—") + "</div></div><button class=\"x\" aria-label=\"Close\">×</button></div>" +
      '<div class="drawer-b">' +
        '<div class="stats" style="grid-template-columns:repeat(3,1fr);margin-bottom:16px">' +
          tile("Sent", num(c.sent), "") + tile("Replies", num(c.replies), c.sent ? (c.replies / c.sent * 100).toFixed(1) + "%" : "—") +
          tile("Meetings", num(c.meetings), "booked") + "</div>" +
        '<div class="sec"><span class="label">Controls</span>' +
          '<div class="rowflex" style="margin-bottom:10px">' +
            '<button class="btn ' + (c.status === "Active" ? "ghost" : "") + ' sm" data-toggle="' + c.id + '">' + (c.status === "Active" ? ico("pause", 14) + "Pause" : ico("play", 14) + "Start") + "</button>" +
            '<span class="pill ' + (c.status === "Active" ? "good" : c.status === "Paused" ? "warn" : "muted") + '">' + esc(c.status) + "</span></div>" +
          '<label class="toggle"><input type="checkbox" id="campauto" ' + (c.autopilot ? "checked" : "") + '><span class="tr"></span>' +
          "<span>Autopilot controls this campaign</span></label></div>" +
        '<div class="sec"><span class="label">Budget</span>' +
          '<div class="plan"><div class="row"><span>' + money(c.spend) + " spent</span><span>" + money(c.budget) + " cap</span></div>" +
          '<div class="bar"><i style="width:' + Math.min(100, Math.round((c.spend / c.budget) * 100)) + '%"></i></div></div></div>' +
        '<div class="sec"><span class="label">Sequence</span>' +
          c.sequence.map((s) => '<div class="rowflex" style="justify-content:space-between;padding:8px 0;border-top:1px solid var(--border-soft)">' +
            '<div><div style="font-size:var(--t-body);font-weight:600">Step ' + s.step + " · " + esc(s.label) + "</div>" +
            '<div style="font-size:var(--t-micro);color:var(--faint)">' + (s.day === 0 ? "Sent immediately" : "Day " + s.day) + "</div></div>" +
            '<span class="pill muted">' + (c.status === "Active" ? "Running" : "Idle") + "</span></div>").join("") + "</div>" +
        '<div class="sec"><span class="label">Leads (' + c.leadIds.length + ")</span>" +
          leads.map((p) => { const co = E.companyById(p.companyId);
            return '<div class="rowflex" style="justify-content:space-between;padding:8px 0;border-top:1px solid var(--border-soft)">' +
              "<div><div style=\"font-size:var(--t-fine);font-weight:600\">" + esc(p.name) + "</div>" +
              '<div style="font-size:var(--t-micro);color:var(--faint)">' + esc(p.title) + " · " + esc(co.name) + "</div></div>" +
              '<span class="pill ' + (p.verified ? "good" : "muted") + '">' + esc(p.emailStatus) + "</span></div>"; }).join("") +
          (c.leadIds.length > 12 ? '<div style="font-size:var(--t-micro);color:var(--faint);padding-top:8px">+ ' + (c.leadIds.length - 12) + " more</div>" : "") +
        "</div>" +
        (ws.backend ? '<div class="sec" id="stopped-leads"><span class="label">Stopped leads</span>' +
          '<div style="font-size:var(--t-micro);color:var(--faint)">Loading…</div></div>' : "") +
      "</div>",
      '<button class="btn ghost" data-expcamp="' + c.id + '">' + ico("down") + 'Export leads</button>'
    );
    if (ws.backend) loadStoppedLeads(c);
    $("[data-toggle]").onclick = () => {
      c.status = c.status === "Active" ? "Paused" : "Active";
      save(); wt(function () { return WS.push.campaignStatus(c.id, c.status); });
      audit("campaign." + c.status.toLowerCase(), c.name);
      toast(c.name + " " + c.status.toLowerCase()); go("campaigns"); openCampaign(c.id);
    };
    $("#campauto").onchange = (e) => { c.autopilot = e.target.checked; save(); localOnlyToast("Autopilot " + (c.autopilot ? "on" : "off") + " for this campaign"); };
    $("[data-expcamp]").onclick = () => {
      const rows = [["Name", "Title", "Email", "Email status", "Company", "Domain", "Industry", "Employees", "City", "Country"]];
      c.leadIds.forEach((lid) => { const p = E.personById(lid); if (!p) return; const co = E.companyById(p.companyId);
        rows.push([p.name, p.title, p.email, p.emailStatus, co.name, co.domain, co.industry, co.size, co.city, co.country]); });
      exportCSV("drd-campaign-leads.csv", rows);
    };
  }

