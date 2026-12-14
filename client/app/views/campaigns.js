/* client/app/views/campaigns.js: the Campaigns screen.
 * A part of /app.js, not a standalone script: the parts listed in
 * client/app/parts.json are joined in order into one function scope.
 * See docs/ARCHITECTURE.md. */
  // --------------------------------------------------------- CAMPAIGNS
  VIEWS.campaigns = function () {
    return '<div class="page-head"><div><h2>Campaigns</h2>' +
      '<p>Each campaign runs one <span data-term="icp">ICP</span> through a personalized sequence. <span data-term="autopilot">Autopilot</span> can allocate volume and budget between them.</p></div>' +
      '<div class="head-actions"><button class="btn" data-act="new-camp">' + ico("plus") + 'New campaign</button></div></div>' +
      '<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Campaign</th><th>Status</th><th class="right">Leads</th>' +
      '<th class="right">Sent</th><th class="right">Replies</th><th class="right">Hot</th><th class="right">Meetings</th>' +
      '<th class="right">Spend</th><th>Autopilot</th></tr></thead><tbody>' +
      camps().map((c) =>
        '<tr data-camp="' + c.id + '">' +
        '<td><div class="prime">' + esc(c.name) + '</div><div class="sub">' + esc(c.goal) + "</div></td>" +
        '<td><span class="pill ' + (c.status === "Active" ? "good" : c.status === "Paused" ? "warn" : "muted") + '">' + esc(c.status) + "</span></td>" +
        '<td class="right num">' + num(c.leadIds.length) + "</td>" +
        '<td class="right num">' + num(c.sent) + "</td>" +
        '<td class="right num">' + num(c.replies) + (c.sent ? '<div class="sub">' + (c.replies / c.sent * 100).toFixed(1) + "%</div>" : "") + "</td>" +
        '<td class="right num">' + num(c.hot) + "</td>" +
        '<td class="right num">' + num(c.meetings) + "</td>" +
        '<td class="right num">' + money(c.spend) + '<div class="sub">of ' + money(c.budget) + "</div></td>" +
        "<td>" + (c.autopilot ? '<span class="pill gold">Auto</span>' : '<span class="pill muted">Manual</span>') + "</td>" +
        "</tr>").join("") + "</tbody></table></div>";
  };
  WIRE.campaigns = function () {
    $$("[data-camp]").forEach((tr) => (tr.onclick = () => openCampaign(tr.dataset.camp)));
    $("[data-act='new-camp']").onclick = () => {
      const approved = bIcps().filter((i) => i.approved);
      const icp = approved[0] || bIcps()[0];
      // On an empty live database there is no ICP, and this threw (UI audit).
      // Live campaigns are created on the server, not here.
      if (!icp || ws.backend) {
        toast(ws.backend
          ? "Not saved to the server: live campaigns are created on the server (npm run load:drdsports, " +
            "or POST /v1/campaigns), then contacts are enrolled. This screen cannot create one yet."
          : "Add an ICP first");
        return;
      }
      const c = { id: "cmp_" + (ws.campaigns.length + 1) + "_" + Date.now().toString(36), brandId: ws.activeBrand,
        name: icp.name + " — new campaign", icpId: icp.id, goal: "Book a short call", tone: "consultative",
        status: "Draft", autopilot: false, budget: 300, spend: 0, leadIds: [], sent: 0, replies: 0, positive: 0, hot: 0, meetings: 0,
        createdAt: Date.now(), sequence: [{ step: 1, day: 0, label: "Personalized opener" }, { step: 2, day: 3, label: "Follow-up" }, { step: 3, day: 8, label: "Close the loop" }] };
      ws.campaigns.push(c); save(); audit("campaign.created", c.name);
      localOnlyToast("Campaign created"); go("campaigns"); openCampaign(c.id);
    };
  };

