/* client/app/views/agent.js: the Agent screen.
 * A part of /app.js, not a standalone script: the parts listed in
 * client/app/parts.json are joined in order into one function scope.
 * See docs/ARCHITECTURE.md. */
  // ------------------------------------------------------------- AGENT
  VIEWS.agent = function () {
    const b = brand();
    const p = b.profile;
    return '<div class="page-head"><div><h2>AI Agent</h2>' +
      "<p>The business profile and target markets the agent works from, and whether it may act on its own.</p></div>" +
      '<div class="head-actions"><button class="btn ghost" data-act="reanalyze">Re-analyze website</button>' +
      simButton(true) + "</div></div>" +

      '<div class="brandcard">' +
        '<div class="rowflex" style="justify-content:space-between;align-items:flex-start">' +
          "<div><h3>" + esc(b.name) + '</h3><div class="dom">' + esc(b.domain) + "</div></div>" +
          '<span class="pill ' + (b.fit === "Strong" ? "good" : b.fit === "Partial" ? "warn" : "muted") + '">' +
          esc(b.fit) + " fit</span></div>" +
        '<div class="note">' + esc(b.note || "") + "</div>" +
        (b.productLines ? '<div class="pl">' + b.productLines.map((x) =>
          '<div class="it"><div class="rowflex" style="justify-content:space-between">' +
          "<h4>" + esc(x.name) + '</h4><span class="pill ' + (x.motion === "outbound" ? "gold" : "muted") + '">' +
          esc(sentence(x.motion)) + "</span></div><p>" + esc(x.what) + "<br><span style=\"color:var(--faint)\">Buyer: " +
          esc(x.buyers) + "</span></p></div>").join("") + "</div>" : "") +
        (b.buyerTypes ? '<div class="sec buyers" style="margin-top:16px;margin-bottom:0">' +
          '<span class="label">Who buys, and how we reach them</span>' +
          b.buyerTypes.map((t) =>
            '<div class="row2"><div class="who">' + esc(t.who) +
            (t.product ? '<div style="font-size:var(--t-micro);color:var(--faint);font-weight:500">' + esc(t.product) + "</div>" : "") +
            '</div><div class="how">' + esc(t.buys) + '<div style="color:var(--faint);margin-top:3px">' + esc(t.reach) + "</div></div>" +
            '<span class="pill ' + (t.motion === "outbound" ? "gold" : "muted") + '">' + esc(sentence(t.motion)) + "</span></div>").join("") +
          "</div>" : "") +
      "</div>" +

      '<div class="card pad" style="margin-bottom:16px">' +
        '<div class="rowflex" style="justify-content:space-between">' +
          "<div><div class=\"label\">Autonomy</div>" +
          '<div style="font-size:var(--t-body);margin-top:4px">Autopilot lets the agent prioritize campaigns, allocate volume and adjust budgets on its own.</div></div>' +
          '<label class="toggle"><input type="checkbox" id="autopilot" ' + (ws.autopilot ? "checked" : "") + '><span class="tr"></span>' +
          "<span>" + (ws.autopilot ? "On" : "Off") + "</span></label>" +
        "</div>" +
      "</div>" +

      '<div class="split">' +
        '<div class="card"><div class="card-h"><h3>What the agent knows about this business</h3>' +
          '<span class="grow"></span><span class="pill gold">Editable</span></div><div class="card-b">' +
          '<div class="kv" style="margin-bottom:16px">' +
            kv("Website", p.website) + kv("Company", p.company) +
            kv("Industry", p.industry) + kv("Geography", p.geography) +
            kv("Product", p.product) + kv("Likely buyer", p.likelyBuyer) +
          "</div>" +
          '<div class="sec"><span class="label">Target customer</span><div style="font-size:var(--t-body);color:var(--muted)">' + esc(p.targetCustomer) + "</div></div>" +
          '<div class="sec"><span class="label">Pain points it will write about</span><div class="chips">' + p.painPoints.map((x) => '<span class="chip">' + esc(x) + "</span>").join("") + "</div></div>" +
          '<div class="sec"><span class="label">Use cases</span><div class="chips">' + p.useCases.map((x) => '<span class="chip">' + esc(x) + "</span>").join("") + "</div></div>" +
          '<div class="sec"><span class="label">Differentiators</span><div class="chips">' + p.differentiators.map((x) => '<span class="chip">' + esc(x) + "</span>").join("") + "</div></div>" +
        "</div></div>" +

        '<div class="card"><div class="card-h"><h3>Agent state</h3></div><div class="card-b">' +
          '<div class="feed">' + feedRows(9) +
          "</div></div></div>" +
      "</div>" +

      '<div class="card pad" style="margin-top:16px">' +
        '<div class="label" style="margin-bottom:8px">Describe who you are looking for</div>' +
        '<div style="font-size:var(--t-fine);color:var(--muted);margin-bottom:10px">Plain language. It becomes a stored ICP for ' +
        esc(b.name) + ', and the criteria it extracts drive search.</div>' +
        '<div class="searchbar" style="margin-bottom:0">' + ico("agent") +
        '<input id="icpdesc" placeholder="e.g. youth hockey clubs in Ontario with more than 20 staff" />' +
        '<button class="btn" id="icpadd">Add ICP</button></div></div>' +

      '<div class="card" style="margin-top:16px"><div class="card-h"><h3>ICP hypotheses</h3>' +
        '<span class="grow"></span><span style="font-size:var(--t-micro);color:var(--faint)">' + bIcps().filter((i) => i.approved).length + " of " + bIcps().length + " approved</span></div>" +
        '<div class="card-b stack">' +
          bIcps().map((i) =>
            '<div class="icp-card ' + (i.approved ? "on" : "") + '"><div>' +
              '<div class="rowflex"><h4>' + esc(i.name) + '</h4><span class="pill ' + (i.fit >= 85 ? "gold" : "muted") + '">Fit ' + i.fit + "</span></div>" +
              '<div class="why">' + esc(i.why) + "</div>" +
              '<div class="chips" style="margin-top:8px">' + i.buyers.map((b) => '<span class="chip">' + esc(b) + "</span>").join("") + "</div>" +
            "</div>" +
            '<div style="display:flex;flex-direction:column;gap:6px">' +
              '<button class="btn sm ' + (i.approved ? "ghost" : "") + '" data-icp="' + i.id + '">' + (i.approved ? ico("check", 14) + "Approved" : "Approve") + "</button>" +
              '<button class="btn ghost sm" data-icpsearch="' + i.id + '">Find companies</button>' +
            "</div></div>").join("") +
        "</div></div>";
  };
  function kv(k, v) { return '<div><div class="k">' + esc(k) + '</div><div class="v">' + esc(v) + "</div></div>"; }
  WIRE.agent = function () {
    $("#autopilot").onchange = (e) => { ws.autopilot = e.target.checked; save(); wt(function () { return WS.push.autopilot(ws.autopilot); }); audit("autopilot", ws.autopilot ? "enabled" : "disabled"); toast("Autopilot " + (ws.autopilot ? "on" : "off")); go("agent"); };
    const r = $("[data-act='run-agent']"); if (r) r.onclick = runAgentCycle;
    const ra = $("[data-act='reanalyze']"); if (ra) ra.onclick = () => {
      ws.activity.unshift({ state: "ANALYZING", text: "Re-analyzed " + brand().profile.website + " and refreshed the business profile.", at: Date.now() });
      save(); localOnlyToast("Website re-analyzed"); go("agent");
    };
    const ia = $("#icpadd"), idesc = $("#icpdesc");
    if (ia) {
      const addIcp = () => {
        const text = idesc.value.trim();
        if (!text) { toast("Describe the target first"); return; }
        const c = E.parseQuery(text);
        const b2 = brand();
        const icp = {
          id: "icp_" + Date.now().toString(36),
          name: text.length > 52 ? text.slice(0, 52) + "\u2026" : text,
          fit: Math.min(95, 62 + c.industries.length * 9 + (c.country ? 6 : 0) + (c.sizeMin || c.sizeMax ? 5 : 0)),
          industry: c.industries[0] || (b2.industries || [])[0] || null,
          country: c.country === "__EUROPE__" ? null : c.country,
          sizeMin: c.sizeMin, approved: true,
          why: "Added from your description. Parsed: " +
            ([c.industries.length ? "industry " + c.industries.join(", ") : "",
              c.country && c.country !== "__EUROPE__" ? "country " + c.country : "",
              c.sizeMin ? "min size " + c.sizeMin : "",
              c.sizeMax ? "max size " + c.sizeMax : "",
              c.seniority.length ? "seniority " + c.seniority.join(", ") : ""]
              .filter(Boolean).join(" \u00b7 ") || "no structured criteria, keywords only"),
          buyers: c.seniority.length ? c.seniority : ["Decision maker"],
        };
        b2.icps.push(icp);
        save(); audit("icp.created", b2.name + ": " + icp.name);
        localOnlyToast("ICP added to " + b2.name);
        go("agent");
      };
      ia.onclick = addIcp;
      idesc.addEventListener("keydown", (e) => { if (e.key === "Enter") addIcp(); });
    }

    $$("[data-icp]").forEach((b) => (b.onclick = () => {
      const i = bIcps().find((x) => x.id === b.dataset.icp);
      i.approved = !i.approved; save(); wt(function () { return WS.push.icp(i.id, i.approved); }); audit("icp." + (i.approved ? "approved" : "rejected"), i.name);
      localOnlyToast(i.name + (i.approved ? " approved" : " rejected")); go("agent");
    }));
    $$("[data-icpsearch]").forEach((b) => (b.onclick = () => {
      const i = bIcps().find((x) => x.id === b.dataset.icpsearch);
      const q = [i.industry, i.country ? "in " + i.country : "", i.sizeMin ? "over " + i.sizeMin + " employees" : ""].filter(Boolean).join(" ");
      state.company.query = q; state.company.results = null;
      go("companies"); setTimeout(() => runCompanySearch(q, i), 30);
    }));
  };

