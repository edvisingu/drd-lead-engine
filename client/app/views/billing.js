/* client/app/views/billing.js: the Billing screen.
 * A part of /app.js, not a standalone script: the parts listed in
 * client/app/parts.json are joined in order into one function scope.
 * See docs/ARCHITECTURE.md. */
  // ----------------------------------------------------------- BILLING
  VIEWS.billing = function () {
    const c = ws.credits, a = E.analytics({ campaigns: camps() });
    const pct = Math.min(100, Math.round((c.used / c.included) * 100));
    const plans = [
      { n: "Starter", p: "$49", inc: "1,000 credits", f: ["Company + people search", "CSV export", "1 campaign"] },
      { n: "Growth", p: "$199", inc: "5,000 credits", f: ["Everything in Starter", "Deep research", "Autopilot", "5 campaigns"] },
      { n: "Scale", p: "$599", inc: "20,000 credits", f: ["Everything in Growth", "API access", "Webhooks", "Unlimited campaigns"] },
      { n: "Enterprise", p: "Custom", inc: "Custom", f: ["SSO + roles", "Dedicated infrastructure", "Custom data sources", "SLA"] },
    ];
    return '<div class="page-head"><div><h2>Billing &amp; usage</h2>' +
      "<p>Usage-based credits for sending and research, on top of a subscription for search and data.</p></div></div>" +
      '<div class="stats">' +
        tile("Plan", c.plan, "current subscription", true) +
        tile("Credits used", num(c.used), "of " + num(c.included)) +
        tile("Email rate", "$" + c.emailRate.toFixed(3), "per send") +
        tile("Research rate", "$" + c.researchRate.toFixed(2), "per deep report") +
        tile("Spend this period", money(a.spend), "outbound") +
      "</div>" +
      '<div class="card pad" style="margin-bottom:16px">' +
        '<div class="rowflex" style="justify-content:space-between;margin-bottom:8px"><span class="label">Credit usage</span>' +
        '<span style="font-size:var(--t-fine);color:var(--muted)" class="num">' + num(c.used) + " / " + num(c.included) + " (" + pct + "%)</span></div>" +
        '<div class="plan"><div class="bar" style="height:4px"><i style="width:' + pct + '%"></i></div></div></div>' +
      '<div class="grid2">' + plans.map((p) =>
        '<div class="card pad" ' + (p.n === c.plan ? 'style="border-color:var(--gold-line)"' : "") + ">" +
        '<div class="rowflex" style="justify-content:space-between"><h3 style="font-size:var(--t-lead);font-weight:600">' + esc(p.n) + "</h3>" +
        (p.n === c.plan ? '<span class="pill gold">Current</span>' : "") + "</div>" +
        '<div style="font-size:var(--t-display);font-weight:500;margin:8px 0 4px" class="num">' + esc(p.p) + '<span style="font-size:var(--t-micro);color:var(--faint)">' + (/^\$/.test(p.p) ? "/mo" : "") + "</span></div>" +
        '<div style="font-size:var(--t-micro);color:var(--muted);margin-bottom:12px">' + esc(p.inc) + " included</div>" +
        p.f.map((f) => '<div style="display:flex;gap:8px;font-size:var(--t-fine);color:var(--muted);padding:3px 0"><span class="tick"></span>' + esc(f) + "</div>").join("") +
        "</div>").join("") + "</div>";
  };

