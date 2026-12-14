/* client/app/views/data.js: the Data & Compliance screen.
 * A part of /app.js, not a standalone script: the parts listed in
 * client/app/parts.json are joined in order into one function scope.
 * See docs/ARCHITECTURE.md. */
  // ----------------------------------------------- DATA & COMPLIANCE
  VIEWS.data = function () {
    return '<div class="page-head"><div><h2>Data &amp; compliance</h2>' +
      "<p>Suppression is a first-class control. Nothing sends to a suppressed person or domain, in any campaign.</p></div>" +
      '<div class="head-actions"><button class="btn ghost" data-act="exp-sup">' + ico("down") + 'Export list</button></div></div>' +
      '<div class="stats">' +
        tile("Suppressed", num(ws.suppressions.length), "people + domains", true) +
        tile("Unsubscribes", num(ws.suppressions.filter((s) => /unsub/i.test(s.reason)).length), "honoured permanently") +
        tile("Reachable contacts", num(D.people.filter((p) => !ws.suppressions.some((s) => s.value === p.email)).length), "after suppression") +
        tile("Verified share", Math.round(D.people.filter((p) => p.verified).length / D.people.length * 100) + "%", "of all contacts") +
      "</div>" +
      '<div class="split">' +
        '<div class="card"><div class="card-h"><h3>Suppression list</h3></div>' +
          '<div class="tbl-wrap" style="border:none;border-radius:0"><table class="tbl"><thead><tr><th>Value</th><th>Type</th><th>Reason</th><th>Scope</th><th>Added</th><th></th></tr></thead><tbody>' +
          ws.suppressions.map((s) => '<tr><td class="prime">' + esc(s.value) + "</td><td>" + esc(s.type) + "</td><td>" + esc(s.reason) + "</td>" +
            '<td><span class="pill muted">' + esc(s.scope) + "</span></td><td>" + dateStr(s.at) + "</td>" +
            '<td class="right"><button class="btn ghost sm" data-unsup="' + s.id + '">Remove</button></td></tr>').join("") +
          "</tbody></table></div></div>" +
        '<div class="stack">' +
          '<div class="card pad"><div class="label" style="margin-bottom:10px">Add suppression</div>' +
            '<label class="field"><span>Email or domain</span><input class="input" id="supval" placeholder="name@example.com or example.com"></label>' +
            '<label class="field"><span>Reason</span><input class="input" id="supreason" placeholder="Why this is suppressed"></label>' +
            '<button class="btn" id="addsup">Add to list</button></div>' +
          '<div class="card pad"><div class="label" style="margin-bottom:12px">Sending safeguards</div>' +
            ["Unsubscribe detection and permanent suppression", "Duplicate prevention across campaigns", "Daily sending limits per mailbox", "Bounce monitoring and auto-pause", "Human handoff for ambiguous replies"]
              .map((x) => '<div style="display:flex;gap:9px;font-size:12.5px;color:var(--muted);padding:5px 0"><span class="tick ok"></span>' + esc(x) + "</div>").join("") +
          "</div>" +
          '<div class="card"><div class="card-h"><h3>Audit log</h3></div><div class="card-b">' +
            (ws.audit.length ? ws.audit.slice(0, 12).map((a) =>
              '<div style="display:flex;gap:10px;padding:6px 0;border-bottom:1px solid var(--border-soft);font-size:12px">' +
              '<code class="k">' + esc(a.action) + "</code>" +
              '<span style="color:var(--muted);flex:1">' + esc(a.detail) + "</span>" +
              '<span style="color:var(--faint)">' + ago(a.at) + "</span></div>").join("")
              : '<div style="color:var(--faint);font-size:12.5px">No actions recorded yet. Every AI and outbound action lands here.</div>') +
          "</div></div>" +
        "</div>" +
      "</div>";
  };
  WIRE.data = function () {
    $("#addsup").onclick = async () => {
      const v = $("#supval").value.trim(); if (!v) { toast("Enter an email or domain"); return; }
      const reason = $("#supreason").value.trim() || "Manual entry";
      let sid = "sup_" + Date.now().toString(36);
      if (ws.backend) {
        try { const r = await WS.push.addSuppression(v, reason); sid = r.id; }
        catch (e) { toast(e.status === 409 ? "Already on the suppression list" : "Server rejected it"); return; }
      }
      ws.suppressions.unshift({ id: sid, type: v.includes("@") ? "Person" : "Domain",
        value: v, reason: reason, scope: "Global", at: Date.now() });
      save(); audit("suppression.added", v); toast("Added to suppression list"); go("data");
    };
    $$("[data-unsup]").forEach((b) => (b.onclick = async () => {
      if (ws.backend) {
        try { await WS.push.removeSuppression(b.dataset.unsup); }
        catch (e) { toast("Server rejected the removal"); return; }
      }
      ws.suppressions = ws.suppressions.filter((s) => s.id !== b.dataset.unsup);
      save(); audit("suppression.removed", b.dataset.unsup); toast("Removed"); go("data");
    }));
    const e = $("[data-act='exp-sup']");
    if (e) e.onclick = () => {
      const rows = [["Value", "Type", "Reason", "Scope", "Added"]];
      ws.suppressions.forEach((s) => rows.push([s.value, s.type, s.reason, s.scope, dateStr(s.at)]));
      exportCSV("drd-suppression.csv", rows);
    };
  };

