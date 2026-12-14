/* client/app/views/companies.js: the Companies screen.
 * A part of /app.js, not a standalone script: the parts listed in
 * client/app/parts.json are joined in order into one function scope.
 * See docs/ARCHITECTURE.md. */
  // --------------------------------------------------------- COMPANIES
  VIEWS.companies = function () {
    const r = state.company.results;
    return '<div class="page-head"><div><h2>Company search</h2>' +
      "<p>Describe the accounts you want in plain language. The agent converts it into structured criteria.</p></div>" +
      (r ? '<div class="head-actions">' +
        '<button class="btn ghost" data-act="exp-co">' + ico("down") + 'Export CSV</button>' +
        '<button class="btn" data-act="add-camp">' + ico("plus") + 'Add selected to campaign</button></div>' : "") +
      "</div>" +
      '<div class="searchbar">' + ico("search") +
      '<input id="coq" value="' + esc(state.company.query) + '" placeholder="e.g. Canadian colleges with more than 200 employees that use Canvas LMS" />' +
      '<button class="btn" id="cogo">Search</button></div>' +
      (r ? "" : '<div class="examples">' + [
        "Ontario colleges with more than 200 employees",
        "EdTech companies in Canada that use HubSpot",
        "Corporate training teams over 500 employees hiring AI roles",
        "Recently funded EdTech companies",
        "Professional services firms in the UK under 100 employees",
      ].map((q) => '<button data-ex="' + esc(q) + '">' + esc(q) + "</button>").join("") + "</div>") +
      '<div id="cores">' + (r ? companyResults() : emptySearch("companies")) + "</div>";
  };
  function emptySearch(kind) {
    const noun = { companies: "company", people: "person" }[kind] || kind;
    return '<div class="empty"><div class="big">' + ico("search", 30) + '</div><b>Describe your ideal ' + noun + " profile</b>" +
      "<div>The agent parses geography, size, industry, technology and buying signals from plain language.</div></div>";
  }
  function companyResults() {
    const { results, criteria } = state.company;
    const sel = state.company.sel;
    return critBar(criteria, results.length, "companies") +
      (results.length ? '<div class="tbl-wrap"><table class="tbl"><thead><tr>' +
        '<th style="width:34px"></th><th>Company</th><th>Industry</th><th>Location</th><th class="right">Size</th>' +
        "<th>Signals</th><th class=\"right\">Contacts</th><th class='right'>Fit</th></tr></thead><tbody>" +
        results.slice(0, 60).map((c) =>
          '<tr data-co="' + c.id + '">' +
          '<td><input type="checkbox" class="checkbox" data-selco="' + c.id + '" ' + (sel.has(c.id) ? "checked" : "") + "></td>" +
          '<td><div class="prime">' + esc(c.name) + '</div><div class="sub">' + esc(c.domain) + "</div></td>" +
          '<td data-l="Industry">' + esc(c.industry) + '<div class="sub">' + esc(c.sub) + "</div></td>" +
          '<td data-l="Location">' + esc(c.city) + '<div class="sub">' + esc(c.country) + "</div></td>" +
          '<td class="right num" data-l="Staff">' + num(c.size) + "</td>" +
          '<td data-l="Signals">' + (c.signals.length ? '<span class="pill warn">' + esc(c.signals[0]) + "</span>" + (c.signals.length > 1 ? ' <span class="chip">+' + (c.signals.length - 1) + "</span>" : "") : '<span style="color:var(--faint)">—</span>') + "</td>" +
          '<td class="right num" data-l="Contacts">' + c.contactCount + "</td>" +
          '<td class="right" data-l="Fit"><span class="score ' + scoreCls(c._score) + '"><b>' + c._score + "</b><span>/100</span></span></td>" +
          "</tr>").join("") +
        "</tbody></table></div>" : '<div class="empty"><div class="big">' + ico("empty", 30) + '</div><b>No companies match</b><div>Loosen a constraint — size and geography are the usual culprits.</div></div>');
  }
  function critBar(c, n, kind) {
    const t = [];
    c.industries.forEach((i) => t.push(crit("industry", i)));
    if (c.country) t.push(crit("country", c.country));
    if (c.region) t.push(crit("region", c.region));
    if (c.city) t.push(crit("city", c.city));
    if (c.sizeMin != null && c.sizeMax != null) t.push(crit("size", c.sizeMin + "–" + c.sizeMax));
    else if (c.sizeMin != null) t.push(crit("size", "≥ " + c.sizeMin));
    else if (c.sizeMax != null) t.push(crit("size", "≤ " + c.sizeMax));
    c.tech.forEach((x) => t.push(crit("tech", x)));
    c.signals.forEach((x) => t.push(crit("signal", x)));
    c.seniority.forEach((x) => t.push(crit("seniority", x)));
    c.departments.forEach((x) => t.push(crit("dept", x)));
    if (c.funded) t.push(crit("funding", "raised"));
    return '<div class="criteria"><span class="label" style="margin-right:2px">AI parsed</span>' + (t.join("") || '<span class="chip">broad match</span>') +
      '<span class="grow"></span><span style="font-size:12.5px;color:var(--muted)"><b style="color:var(--white)">' + num(n) + "</b> " + kind + "</span></div>";
  }
  function crit(k, v) { return '<span class="crit"><i>' + esc(k) + "</i>" + esc(v) + "</span>"; }

  function runCompanySearch(q, icp) {
    state.company.query = q;
    $("#cores").innerHTML = '<div class="loading"><div class="spin"></div>Scanning the company graph…</div>';
    setTimeout(() => {
      const out = E.searchCompanies(q, { icp: icp || null });
      state.company.results = out.results; state.company.criteria = out.criteria; state.company.sel = new Set();
      go("companies");
    }, 480);
  }
  WIRE.companies = function () {
    const inp = $("#coq");
    const run = () => { const q = inp.value.trim(); if (q) runCompanySearch(q); };
    $("#cogo").onclick = run;
    inp.onkeydown = (e) => { if (e.key === "Enter") run(); };
    $$("[data-ex]").forEach((b) => (b.onclick = () => { inp.value = b.dataset.ex; run(); }));
    $$("[data-co]").forEach((tr) => (tr.onclick = (e) => { if (e.target.closest("input")) return; openCompany(tr.dataset.co); }));
    $$("[data-selco]").forEach((cb) => (cb.onclick = (e) => {
      e.stopPropagation();
      cb.checked ? state.company.sel.add(cb.dataset.selco) : state.company.sel.delete(cb.dataset.selco);
    }));
    const ex = $("[data-act='exp-co']");
    if (ex) ex.onclick = () => {
      const rows = [["Company", "Domain", "Industry", "Sub-industry", "City", "Country", "Employees", "Revenue", "Founded", "Technologies", "Signals", "Contacts", "Fit score", "Why"]];
      state.company.results.forEach((c) => rows.push([c.name, c.domain, c.industry, c.sub, c.city, c.country, c.size, c.revenue, c.founded, c.tech.join(" | "), c.signals.join(" | "), c.contactCount, c._score, c._reason]));
      exportCSV("drd-companies.csv", rows);
    };
    const ac = $("[data-act='add-camp']");
    if (ac) ac.onclick = () => addSelectedToCampaign();
  };

  function addSelectedToCampaign() {
    const ids = Array.from(state.company.sel);
    if (!ids.length) { toast("Select companies first"); return; }
    const target = camps().find((c) => c.status === "Draft") || camps()[0];
    let added = 0;
    ids.forEach((cid) => (D.peopleByCompany[cid] || []).slice(0, 2).forEach((p) => {
      if (!target.leadIds.includes(p.id)) { target.leadIds.push(p.id); added++; }
    }));
    save(); audit("campaign.leads_added", added + " leads → " + target.name);
    localOnlyToast("Added " + added + " leads to " + target.name);
  }

