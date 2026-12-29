/* client/app/views/api.js: the API screen.
 * A part of /app.js, not a standalone script: the parts listed in
 * client/app/parts.json are joined in order into one function scope.
 * See docs/ARCHITECTURE.md. */
  // --------------------------------------------------------------- API
  VIEWS.api = function () {
    const eps = [
      ["GET", "/v1/projects", "List projects and settings"],
      ["POST", "/v1/campaigns", "Create a campaign"],
      ["POST", "/v1/campaigns/:id/start", "Start or resume a campaign"],
      ["POST", "/v1/campaigns/:id/pause", "Pause a campaign"],
      ["POST", "/v1/campaigns/:id/import", "Bulk import leads"],
      ["GET", "/v1/campaigns/:id/analytics", "Campaign performance"],
      ["GET", "/v1/leads", "List leads with filters"],
      ["GET", "/v1/leads/hot", "Hot leads only"],
      ["GET", "/v1/conversations", "Inbox threads"],
      ["POST", "/v1/conversations/:id/reply", "Send a reply"],
      ["GET", "/v1/search/companies", "Natural-language company search"],
      ["GET", "/v1/search/people", "Natural-language people search"],
      ["POST", "/v1/research", "Queue a deep research report"],
      ["GET", "/v1/suppressions", "Suppression list"],
      ["POST", "/v1/suppressions", "Add a suppression"],
      ["GET", "/v1/usage", "Credit usage and spend"],
      ["PATCH", "/v1/autopilot", "Autopilot and budget controls"],
    ];
    return '<div class="page-head"><div><h2>API</h2>' +
      "<p>Everything the interface does is available over HTTP, so the platform can sit inside your own workflows.</p></div></div>" +
      '<div class="split"><div class="stack">' +
        '<div class="card"><div class="card-h"><h3>Endpoints</h3></div>' +
          '<div class="tbl-wrap" style="border:none;border-radius:0"><table class="tbl" style="min-width:520px"><tbody>' +
          eps.map((e) => '<tr><td style="width:70px"><span class="pill ' + (e[0] === "GET" ? "muted" : "gold") + '">' + e[0] + "</span></td>" +
            '<td><code class="k">' + esc(e[1]) + "</code></td>" +
            '<td style="color:var(--muted)">' + esc(e[2]) + "</td></tr>").join("") +
          "</tbody></table></div></div>" +
        '<div class="card"><div class="card-h"><h3>Example: search and enroll</h3></div><div class="card-b">' +
          '<pre class="code">curl -X GET https://api.drdlead.dev/v1/search/companies \\\n' +
          '  -H "Authorization: Bearer $DRD_API_KEY" \\\n' +
          '  -G --data-urlencode \'q=Ontario colleges over 200 employees\'\n\n' +
          "# → { results: [ { id, name, domain, fit_score, breakdown, contacts } ] }\n\n" +
          "curl -X POST https://api.drdlead.dev/v1/campaigns/cmp_1/import \\\n" +
          '  -H "Authorization: Bearer $DRD_API_KEY" \\\n' +
          '  -d \'{ "leads": [ { "email": "...", "first_name": "...", "last_name": "...", "company_domain": "...", "job_title": "..." } ] }\'</pre>' +
        "</div></div>" +
      "</div>" +
      '<div class="stack">' +
        '<div class="card"><div class="card-h"><h3>API keys</h3></div><div class="card-b stack">' +
          ws.apiKeys.map((k) => '<div class="rowflex" style="justify-content:space-between">' +
            "<div><div style=\"font-size:var(--t-body);font-weight:600\">" + esc(k.name) + "</div>" +
            '<code class="k">' + esc(k.prefix) + "…</code></div>" +
            '<span style="font-size:var(--t-micro);color:var(--faint)">used ' + ago(k.lastUsed) + "</span></div>").join("") +
          '<button class="btn ghost sm" id="newkey">' + ico("plus") + 'Create key</button></div></div>' +
        '<div class="card"><div class="card-h"><h3>Webhooks</h3></div><div class="card-b stack">' +
          ws.webhooks.map((w) => '<div><div style="font-size:var(--t-micro);word-break:break-all;color:var(--muted)">' + esc(w.url) + "</div>" +
            '<div class="chips" style="margin-top:6px">' + w.events.map((e) => '<span class="chip">' + esc(e) + "</span>").join("") + "</div></div>").join("") +
          '<div class="label" style="margin-top:6px">Available events</div>' +
          '<div class="chips">' + ["lead.hot", "lead.replied", "meeting.booked", "campaign.started", "campaign.paused", "campaign.completed", "unsubscribe.received"]
            .map((e) => '<span class="chip">' + e + "</span>").join("") + "</div>" +
        "</div></div>" +
      "</div></div>";
  };
  WIRE.api = function () {
    const b = $("#newkey");
    if (b) b.onclick = () => {
      ws.apiKeys.push({ id: "key_" + Date.now().toString(36), name: "Key " + (ws.apiKeys.length + 1),
        prefix: "drd_live_" + Math.random().toString(36).slice(2, 6), created: Date.now(), lastUsed: Date.now() });
      save(); localOnlyToast("Example API key shown (it does not work)"); go("api");
    };
  };

