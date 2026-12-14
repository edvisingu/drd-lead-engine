/* client/app/views/analytics.js: the Analytics screen.
 * A part of /app.js, not a standalone script: the parts listed in
 * client/app/parts.json are joined in order into one function scope.
 * See docs/ARCHITECTURE.md. */
  // --------------------------------------------------------- ANALYTICS
  VIEWS.analytics = function () {
    const a = E.analytics({ campaigns: camps() });
    const sentCamps = a.byCampaign.filter((c) => c.sent > 0);
    CHART_DATA.replyRate = sentCamps;
    CHART_DATA.segments = a.segments;
    CHART_DATA.pipeline = a.byCampaign;
    const hotCount = convos().filter((c) => c.hot).length, meetCount = meets().filter((m) => m.at <= Date.now()).length;
    CHART_DATA.funnel = [
      { stage: "Enrolled", count: a.byCampaign.reduce((t, c) => t + (c.leads || 0), 0) },
      { stage: "Emailed", count: a.sent },
      { stage: "Hot", count: hotCount },
      { stage: "Meeting", count: meetCount },
    ];
    CHART_DATA.weekly = weeklyActivity(convos(), meets(), 8, ws.suppressions || []);
    const wk = CHART_DATA.weekly;
    const chartBox = (name, height, label) =>
      '<div class="chart" data-chart="' + name + '" style="height:' + height + 'px" role="img" aria-label="' + esc(label) + '"></div>';
    return '<div class="page-head"><div><h2>Analytics</h2>' +
      "<p>Outcome metrics, not vanity metrics: what it costs to produce a reply, a hot lead and a meeting.</p></div>" +
      '<div class="head-actions"><button class="btn ghost" data-act="exp-an">' + ico("down") + 'Export CSV</button></div></div>' +
      '<div class="stats four">' +
        tile("Emails sent", num(a.sent), "across all campaigns") +
        tile("Replies", num(a.replies), rateNote(a.replyRate, "% reply rate", "no sends yet")) +
        tile("Positive replies", num(a.positive), rateNote(a.positiveRate, "% of replies", "no replies yet")) +
        tile("Hot leads", num(convos().filter((c) => c.hot).length), "meaningful interest", true) +
        tile("Meetings", num(meets().length), "booked") +
        tile("Spend", money(a.spend), "total") +
        tile("Cost / reply", moneyOr(a.costPerLead, "\u2014"), a.costPerLead == null ? "no replies yet" : "blended") +
        tile("Cost / meeting", moneyOr(a.costPerMeeting, "\u2014"), a.costPerMeeting == null ? "no meetings yet" : "blended", true) +
      "</div>" +
      '<div class="metric-row">' +
        [["Replies", "replies", "area", "--gold", "received"], ["Meetings held", "meetings", "bar", "--up", "held so far"], ["Opt-outs", "optouts", "area", "--down", "asked to be removed"]]
          .map(([label, key, kind, color, what]) => {
            const total = wk[key].reduce((x, y) => x + y, 0), last = wk[key][wk[key].length - 1];
            return '<div class="card metric-card"><div class="metric-h">' + esc(label) + "</div>" +
              '<div class="metric-v">' + num(total) + "</div>" +
              '<div class="metric-d">' + esc(what) + ", last 8 weeks \u00b7 " + num(last) + " this week</div>" +
              '<div class="chart metric-spark" data-chart="spark" data-series="' + key + '" data-kind="' + kind + '" data-color="' + color +
                '" data-label="' + esc(label) + '" role="img" aria-label="' + esc(label + " by week, oldest first: " + wk[key].join(", ")) + '"></div></div>';
          }).join("") +
      "</div>" +
      '<div class="split" style="margin-bottom:16px">' +
        '<div class="card"><div class="card-h"><h3>Conversion funnel</h3><span class="grow"></span>' +
          '<span style="font-size:12px;color:var(--faint)">each stage as a share of the one before</span></div><div class="card-b">' +
          chartBox("funnel", 210, "Conversion funnel: " + CHART_DATA.funnel.map((r) => r.stage + " " + r.count).join(", ")) +
        "</div></div>" +
        '<div class="card"><div class="card-h"><h3>Replies and meetings by week</h3><span class="grow"></span>' +
          '<span style="font-size:12px;color:var(--faint)">last 8 weeks</span></div><div class="card-b">' +
          '<div class="chart-key"><span><i style="background:var(--gold)"></i>Replies</span><span><i class="dash" style="color:var(--up)"></i>Meetings held</span></div>' +
          '<div class="dot-grid">' + chartBox("weekly", 180, "Replies and meetings by week, oldest first: " +
            wk.labels.map((l, i) => l + " " + wk.replies[i] + " replies, " + wk.meetings[i] + " meetings").join("; ")) + "</div>" +
        "</div></div>" +
      "</div>" +
      '<div class="split">' +
        '<div class="card"><div class="card-h"><h3>Reply rate by campaign</h3></div><div class="card-b">' +
          (sentCamps.length
            ? chartBox("replyRate", Math.max(140, 44 * sentCamps.length + 30),
                "Reply rate by campaign: " + sentCamps.map((c) => c.name + " " + c.replyRate + "%").join(", "))
            : emptyBars("No campaign has sent anything yet. Reply rates appear here after the first sends.")) +
        "</div></div>" +
        '<div class="card"><div class="card-h"><h3>AI recommendations</h3></div><div class="card-b stack">' +
          a.insights.map((i) => '<div style="font-size:12.5px;color:var(--muted);display:flex;gap:9px"><span class="tick"></span><span>' + esc(i) + "</span></div>").join("") +
        "</div></div>" +
      "</div>" +
      '<div class="split" style="margin-top:16px">' +
        '<div class="card"><div class="card-h"><h3>Segment fit</h3><span class="grow"></span>' +
          '<span style="font-size:12px;color:var(--faint)">fit score out of 100</span></div><div class="card-b">' +
          chartBox("segments", Math.max(160, 40 * a.segments.length + 30),
            "Segment fit out of 100: " + a.segments.map((s) => s.name + " " + Math.round(s.fit)).join(", ")) +
        "</div></div>" +
        '<div class="card"><div class="card-h"><h3>Pipeline by campaign</h3></div><div class="card-b">' +
          (a.byCampaign.length
            ? pipelineKey() + chartBox("pipeline", Math.max(200, 64 * a.byCampaign.length + 50),
                "Leads, replies, hot leads and meetings by campaign: " +
                a.byCampaign.map((c) => c.name + " " + c.leads + " leads, " + c.replies + " replies, " + c.hot + " hot, " + c.meetings + " meetings").join("; "))
            : emptyBars("No campaigns yet.")) +
        "</div></div>" +
      "</div>";
  };
  WIRE.analytics = function () {
    const e = $("[data-act='exp-an']");
    if (e) e.onclick = () => {
      const a = E.analytics({ campaigns: camps() });
      const rows = [["Campaign", "Leads", "Sent", "Replies", "Reply rate %", "Hot", "Meetings", "Spend"]];
      a.byCampaign.forEach((c) => rows.push([c.name, c.leads, c.sent, c.replies, c.replyRate, c.hot, c.meetings, c.spend]));
      exportCSV("drd-analytics.csv", rows);
    };
  };

