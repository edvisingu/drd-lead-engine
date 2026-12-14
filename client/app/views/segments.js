/* client/app/views/segments.js: the Segments screen.
 * A part of /app.js, not a standalone script: the parts listed in
 * client/app/parts.json are joined in order into one function scope.
 * See docs/ARCHITECTURE.md. */
  // ---------------------------------------------------------- SEGMENTS
  VIEWS.segments = function () {
    const segs = E.segments();
    const max = Math.max.apply(null, segs.map((s) => s.companies));
    return '<div class="page-head"><div><h2>Segments explorer</h2>' +
      "<p>Market clusters in your reachable graph, sized and scored so you can see where the addressable volume actually is.</p></div></div>" +
      '<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Segment</th><th>Volume</th>' +
      "<th class='right'>Companies</th><th class='right'>People</th><th class='right'>Avg size</th><th>Top market</th>" +
      "<th class='right'>Email coverage</th><th class='right'>Signal rate</th><th class='right'>Fit</th></tr></thead><tbody>" +
      segs.map((s) =>
        '<tr data-seg="' + esc(s.name) + '">' +
        '<td><div class="prime">' + esc(s.name) + "</div>" + (s.icp ? '<div class="sub">ICP: ' + esc(s.icp.name) + "</div>" : "") + "</td>" +
        '<td style="min-width:120px"><div class="track" style="height:7px;background:var(--navy-600);border-radius:5px;overflow:hidden">' +
          '<i style="display:block;height:100%;width:' + Math.round((s.companies / max) * 100) + '%;background:linear-gradient(90deg,var(--gold),var(--gold-bright));border-radius:5px"></i></div></td>' +
        '<td class="right num">' + num(s.companies) + "</td>" +
        '<td class="right num">' + num(s.people) + "</td>" +
        '<td class="right num">' + num(s.avgSize) + "</td>" +
        "<td>" + esc(s.topCountry) + "</td>" +
        '<td class="right num">' + s.coverage + "%</td>" +
        '<td class="right num">' + s.signalRate + "%</td>" +
        '<td class="right"><span class="score ' + scoreCls(s.fit) + '"><b>' + Math.round(s.fit) + "</b><span>/100</span></span></td>" +
        "</tr>").join("") + "</tbody></table></div>" +
      '<div style="font-size:12px;color:var(--faint);margin-top:12px">Email coverage = share of contacts with a verified address. Signal rate = share of companies showing a public buying trigger.</div>';
  };
  WIRE.segments = function () {
    $$("[data-seg]").forEach((tr) => (tr.onclick = () => {
      state.company.query = tr.dataset.seg + " companies";
      go("companies"); setTimeout(() => runCompanySearch(tr.dataset.seg + " companies"), 30);
    }));
  };

