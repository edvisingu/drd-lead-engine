/* client/app/views/hot.js: the Hot leads screen.
 * A part of /app.js, not a standalone script: the parts listed in
 * client/app/parts.json are joined in order into one function scope.
 * See docs/ARCHITECTURE.md. */
  // --------------------------------------------------------- HOT LEADS
  VIEWS.hot = function () {
    const hot = convos().filter((c) => c.hot).sort((a, b) => b.intentMeta.confidence - a.intentMeta.confidence);
    return '<div class="page-head"><div><h2>Hot leads</h2>' +
      "<p>Prospects who replied with meaningful interest, ranked by classifier confidence, with the next action for each.</p></div>" +
      '<div class="head-actions"><button class="btn ghost" data-act="exp-hot">' + ico("down") + 'Export CSV</button></div></div>' +
      (hot.length ? '<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Person</th><th>Company</th>' +
        "<th>Intent</th><th>Why it is hot</th><th>Recommended action</th><th>Meeting</th></tr></thead><tbody>" +
        hot.map((c) => {
          const p = E.personById(c.personId), co = E.companyById(c.companyId);
          const m = ws.meetings.find((x) => x.personId === c.personId);
          return '<tr data-hot="' + c.id + '">' +
            '<td><div class="prime">' + esc(p.name) + '</div><div class="sub">' + esc(p.title) + "</div></td>" +
            '<td><div class="prime">' + esc(co.name) + '</div><div class="sub">' + esc(co.industry) + " · " + num(co.size) + " staff</div></td>" +
            '<td><span class="pill good">' + esc(c.intent) + '</span><div class="sub">' + c.intentMeta.confidence + "% confidence</div></td>" +
            '<td style="max-width:280px">' + esc(lastText(c).slice(0, 110)) + "…</td>" +
            "<td>" + esc(c.intentMeta.action) + "</td>" +
            "<td>" + (m ? '<span class="pill good">' + esc(m.status) + "</span>" : '<span class="pill warn">Not booked</span>') + "</td>" +
            "</tr>";
        }).join("") + "</tbody></table></div>"
        : '<div class="empty"><div class="big">' + ico("hot", 30) + '</div><b>No hot leads yet</b><div>They appear here as soon as a reply classifies as interested, pricing or a meeting request.</div></div>');
  };
  WIRE.hot = function () {
    $$("[data-hot]").forEach((tr) => (tr.onclick = () => { state.inbox.active = tr.dataset.hot; state.inbox.filter = "All"; go("inbox"); }));
    const e = $("[data-act='exp-hot']");
    if (e) e.onclick = () => {
      const rows = [["Person", "Title", "Email", "Company", "Industry", "Employees", "Intent", "Confidence", "Recommended action", "Meeting status"]];
      convos().filter((c) => c.hot).forEach((c) => {
        const p = E.personById(c.personId), co = E.companyById(c.companyId);
        const m = ws.meetings.find((x) => x.personId === c.personId);
        rows.push([p.name, p.title, p.email, co.name, co.industry, co.size, c.intent, c.intentMeta.confidence + "%", c.intentMeta.action, m ? m.status : "Not booked"]);
      });
      exportCSV("drd-hot-leads.csv", rows);
    };
  };

