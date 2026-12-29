/* client/app/views/segments.js: the Segments screen.
 * A part of /app.js, not a standalone script: the parts listed in
 * client/app/parts.json are joined in order into one function scope.
 * See docs/ARCHITECTURE.md. */
  // ---------------------------------------------------------- SEGMENTS
  VIEWS.segments = function () {
    const segs = E.segments();
    const max = Math.max.apply(null, segs.map((s) => s.companies));
    return '<div class="page-head"><div><h2>Segments</h2>' +
      "<p>The market by industry: how many companies and people are in reach, and how well each segment fits.</p></div></div>" +
      '<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Segment</th><th>Volume</th>' +
      "<th class='right'>Companies</th><th class='right'>People</th><th class='right'>Avg size</th><th>Top market</th>" +
      "<th class='right'>Email coverage</th><th class='right'>Signal rate</th><th class='right'>Fit</th></tr></thead><tbody>" +
      segs.map((s) =>
        '<tr data-seg="' + esc(s.name) + '">' +
        '<td><div class="prime">' + esc(s.name) + "</div>" + (s.icp ? '<div class="sub">ICP: ' + esc(s.icp.name) + "</div>" : "") + "</td>" +
        '<td style="min-width:120px"><div class="track" style="height:4px;background:var(--navy-600);border-radius:2px;overflow:hidden">' +
          '<i style="display:block;height:100%;width:' + Math.round((s.companies / max) * 100) + '%;background:var(--fg-4)"></i></div></td>' +
        '<td class="right num">' + num(s.companies) + "</td>" +
        '<td class="right num">' + num(s.people) + "</td>" +
        '<td class="right num">' + num(s.avgSize) + "</td>" +
        "<td>" + esc(s.topCountry) + "</td>" +
        '<td class="right num">' + s.coverage + "%</td>" +
        '<td class="right num">' + s.signalRate + "%</td>" +
        '<td class="right"><span class="score ' + scoreCls(s.fit) + '"><b>' + Math.round(s.fit) + "</b><span>/100</span></span></td>" +
        "</tr>").join("") + "</tbody></table></div>" +
      '<div style="font-size:var(--t-micro);color:var(--faint);margin-top:12px">Email coverage is the share of contacts with a verified address. Signal rate is the share of companies showing a public buying trigger.</div>';
  };
  WIRE.segments = function () {
    $$("[data-seg]").forEach((tr) => (tr.onclick = () => {
      state.company.query = tr.dataset.seg + " companies";
      go("companies"); setTimeout(() => runCompanySearch(tr.dataset.seg + " companies"), 30);
    }));
  };

