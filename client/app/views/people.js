/* client/app/views/people.js: the People screen.
 * A part of /app.js, not a standalone script: the parts listed in
 * client/app/parts.json are joined in order into one function scope.
 * See docs/ARCHITECTURE.md. */
  // ------------------------------------------------------------ PEOPLE
  VIEWS.people = function () {
    const r = state.person.results;
    return '<div class="page-head"><div><h2>People search</h2>' +
      "<p>Find the decision-makers inside those accounts by role, seniority, function and geography.</p></div>" +
      (r ? '<div class="head-actions"><button class="btn ghost" data-act="exp-pe">' + ico("down") + 'Export CSV</button></div>' : "") + "</div>" +
      '<div class="searchbar">' + ico("search") +
      '<input id="peq" value="' + esc(state.person.query) + '" placeholder="e.g. VP Academic at Canadian colleges over 200 employees" />' +
      '<button class="btn" id="pego">Search</button></div>' +
      (r ? "" : '<div class="examples">' + [
        "Directors of teaching and learning at Ontario colleges",
        "Heads of L&D at companies over 500 employees",
        "CEOs at EdTech companies in Canada",
        "Managing partners at professional services firms",
      ].map((q) => '<button data-ex2="' + esc(q) + '">' + esc(q) + "</button>").join("") + "</div>") +
      '<div id="peres">' + (r ? peopleResults() : emptySearch("people")) + "</div>";
  };
  function peopleResults() {
    const { results, criteria } = state.person;
    return critBar(criteria, results.length, "people") +
      (results.length ? '<div class="tbl-wrap"><table class="tbl"><thead><tr>' +
        "<th>Person</th><th>Title</th><th>Company</th><th>Location</th><th>Email</th><th class='right'>Fit</th></tr></thead><tbody>" +
        results.slice(0, 60).map((p) =>
          '<tr data-pe="' + p.id + '">' +
          '<td><div class="prime">' + esc(p.name) + '</div><div class="sub">' + esc(p.seniority) + " · " + esc(p.department) + "</div></td>" +
          '<td data-l="Title">' + esc(p.title) + "</td>" +
          '<td data-l="Company"><div class="prime">' + esc(p.company.name) + '</div><div class="sub">' + num(p.company.size) + " staff · " + esc(p.company.industry) + "</div></td>" +
          '<td data-l="Location">' + esc(p.city) + '<div class="sub">' + esc(p.country) + "</div></td>" +
          '<td data-l="Email"><div style="font-size:var(--t-micro)">' + esc(p.email) + "</div>" +
          '<span class="pill ' + (p.emailStatus === "Verified" ? "good" : p.emailStatus === "Catch-all" ? "warn" : "muted") + '">' + esc(p.emailStatus) + "</span></td>" +
          '<td class="right" data-l="Fit"><span class="score ' + scoreCls(p._score) + '"><b>' + p._score + "</b><span>/100</span></span></td>" +
          "</tr>").join("") + "</tbody></table></div>"
        : '<div class="empty"><div class="big">' + ico("empty", 30) + '</div><b>No people match</b><div>Try a broader title or drop the seniority filter.</div></div>');
  }
  WIRE.people = function () {
    const inp = $("#peq");
    const run = () => {
      const q = inp.value.trim(); if (!q) return;
      state.person.query = q;
      $("#peres").innerHTML = '<div class="loading"><div class="spin"></div>Searching contact graph…</div>';
      setTimeout(() => {
        const out = E.searchPeople(q);
        state.person.results = out.results; state.person.criteria = out.criteria;
        go("people");
      }, 460);
    };
    $("#pego").onclick = run;
    inp.onkeydown = (e) => { if (e.key === "Enter") run(); };
    $$("[data-ex2]").forEach((b) => (b.onclick = () => { inp.value = b.dataset.ex2; run(); }));
    $$("[data-pe]").forEach((tr) => (tr.onclick = () => openPerson(tr.dataset.pe)));
    const ex = $("[data-act='exp-pe']");
    if (ex) ex.onclick = () => {
      const rows = [["Name", "Title", "Seniority", "Department", "Company", "Domain", "Industry", "Employees", "City", "Country", "Email", "Email status", "Phone", "LinkedIn", "Fit score"]];
      state.person.results.forEach((p) => rows.push([p.name, p.title, p.seniority, p.department, p.company.name, p.company.domain, p.company.industry, p.company.size, p.city, p.country, p.email, p.emailStatus, p.phone || "", "linkedin.com/" + p.linkedin, p._score]));
      exportCSV("drd-people.csv", rows);
    };
  };

