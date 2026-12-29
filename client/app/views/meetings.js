/* client/app/views/meetings.js: the Meetings screen.
 * A part of /app.js, not a standalone script: the parts listed in
 * client/app/parts.json are joined in order into one function scope.
 * See docs/ARCHITECTURE.md. */
  // ---------------------------------------------------------- MEETINGS
  VIEWS.meetings = function () {
    const up = meets().filter((m) => m.at >= Date.now()).sort((a, b) => a.at - b.at);
    const past = meets().filter((m) => m.at < Date.now()).sort((a, b) => b.at - a.at);
    const row = (m) => {
      const co = E.companyById(m.companyId), p = E.personById(m.personId);
      const camp = ws.campaigns.find((c) => c.id === m.campaignId);
      return '<tr><td><div class="prime">' + esc(co.name) + '</div><div class="sub">' + esc(m.title) + "</div></td>" +
        '<td><div class="prime">' + esc(p.name) + '</div><div class="sub">' + esc(p.title) + "</div></td>" +
        "<td>" + timeStr(m.at) + '<div class="sub">' + m.duration + " min</div></td>" +
        "<td>" + (camp ? esc(camp.name) : "—") + "</td>" +
        '<td><span class="pill ' + (m.status === "Completed" ? "muted" : m.status === "Confirmed" ? "good" : "warn") + '">' + esc(m.status) + "</span></td></tr>";
    };
    return '<div class="page-head"><div><h2>Meetings</h2>' +
      "<p>Meetings booked from replies, upcoming first, then past.</p></div></div>" +
      '<div class="stats">' + tile("Upcoming", num(up.length), "confirmed + proposed", true) +
        tile("Completed", num(past.filter((m) => m.status === "Completed").length), "already run") +
        tile("Total booked", num(meets().length), "all time") + "</div>" +
      '<div class="card" style="margin-bottom:16px"><div class="card-h"><h3>Upcoming</h3></div>' +
        (up.length ? '<div class="tbl-wrap" style="border:none;border-radius:0"><table class="tbl"><thead><tr><th>Account</th><th>Contact</th><th>When</th><th>Campaign</th><th>Status</th></tr></thead><tbody>' + up.map(row).join("") + "</tbody></table></div>"
          : '<div class="card-b" style="color:var(--faint);font-size:var(--t-body)">Nothing scheduled.</div>') + "</div>" +
      '<div class="card"><div class="card-h"><h3>Past</h3></div>' +
        (past.length ? '<div class="tbl-wrap" style="border:none;border-radius:0"><table class="tbl"><thead><tr><th>Account</th><th>Contact</th><th>When</th><th>Campaign</th><th>Status</th></tr></thead><tbody>' + past.map(row).join("") + "</tbody></table></div>"
          : '<div class="card-b" style="color:var(--faint);font-size:var(--t-body)">No past meetings.</div>') + "</div>";
  };

