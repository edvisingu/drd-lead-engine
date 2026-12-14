/* client/app/views/overview.js: the Overview screen.
 * A part of /app.js, not a standalone script: the parts listed in
 * client/app/parts.json are joined in order into one function scope.
 * See docs/ARCHITECTURE.md. */
  // ---------------------------------------------------------- OVERVIEW
  /* Overview answers "what needs me today?" before anything else: replies
   * waiting, leads that warmed up, and what is blocking sending, each one a
   * row you can act on. The figures follow as one ruled ledger line, and the
   * agent feed is labelled for what it is. */
  VIEWS.overview = function () {
    const a = E.analytics({ campaigns: camps() });
    const hotAll = convos().filter((c) => c.hot);
    const hot = hotAll.slice(0, 5);
    const needReply = convos().filter((c) => c.status === "Need Reply");
    const hotWaiting = needReply.filter((c) => c.hot).length;
    const upcoming = meets().filter((m) => m.at > Date.now()).sort((x, y) => x.at - y.at).slice(0, 4);
    const s = systemState();
    const g = ws.golive;

    // ---- what needs you
    const todo = [];
    if (needReply.length) todo.push({ n: needReply.length, go: "inbox", tone: hotWaiting ? "hot" : "",
      t: needReply.length === 1 ? "reply is waiting on you" : "replies are waiting on you",
      d: hotWaiting ? hotWaiting + " of them from hot leads. Drafts are ready to review." : "Each has a draft ready to review." });
    if (s.backend && g && g.blockingFailed) todo.push({ n: g.blockingFailed, go: "golive", tone: "risk",
      t: g.blockingFailed === 1 ? "check is blocking sending" : "checks are blocking sending",
      d: "Nothing can be delivered until every blocking check passes and sending is armed." });
    if (s.demo) todo.push({ n: num(s.demo), go: "golive", tone: "risk", t: "generated contacts to purge",
      d: "They can never be emailed, but every count on this page includes them." });
    if (hotAll.length) todo.push({ n: hotAll.length, go: "hot", tone: "",
      t: hotAll.length === 1 ? "hot lead to follow up" : "hot leads to follow up",
      d: "Ranked by how sure the classifier is, each with its next step." });
    if (upcoming.length) todo.push({ n: upcoming.length, go: "meetings", tone: "",
      t: upcoming.length === 1 ? "meeting coming up" : "meetings coming up",
      d: "Next: " + esc((E.companyById(upcoming[0].companyId) || {}).name || "") + ", " + timeStr(upcoming[0].at) + "." });
    const todoHtml = '<section class="todo" aria-labelledby="todo-h"><h3 id="todo-h" class="todo-h">What needs you</h3>' +
      (todo.length ? '<ol class="todo-list">' + todo.map((x) =>
        '<li><button class="todo-row' + (x.tone ? " " + x.tone : "") + '" data-nav2="' + x.go + '">' +
          '<span class="todo-n num">' + x.n + "</span>" +
          '<span class="todo-t"><b>' + esc(x.t) + "</b><span>" + x.d + "</span></span>" +
          '<span class="todo-go" aria-hidden="true"></span></button></li>').join("") + "</ol>"
        : '<p class="todo-clear">Nothing is waiting on you. New replies and blocking checks will appear here.</p>') +
      "</section>";

    // ---- roll-up: columns that are zero for every brand say nothing, so they go
    let rollup = "";
    if (isRollup()) {
      const rows = brandList().filter((b) => b.role !== "portfolio").map((b) => {
        const cs = ws.campaigns.filter((c) => c.brandId === b.id);
        const cv = ws.conversations.filter((c) => c.brandId === b.id);
        return { b, v: { icps: (b.icps || []).length, camps: cs.length, sent: cs.reduce((t, c) => t + c.sent, 0),
          replies: cv.length, hot: cv.filter((c) => c.hot).length, meets: ws.meetings.filter((m) => m.brandId === b.id).length } };
      });
      const COLS = [["icps", "ICPs"], ["camps", "Campaigns"], ["sent", "Sent"], ["replies", "Replies"], ["hot", "Hot"], ["meets", "Meetings"]]
        .filter(([k]) => rows.some((r) => r.v[k]));
      rollup = '<div class="card" style="margin-bottom:24px">' +
        '<div class="card-h"><h3>Across every brand</h3><span class="grow"></span>' +
        '<span style="font-size:var(--t-fine);color:var(--faint)">The portfolio roll-up; pick a brand to work its pipeline</span></div>' +
        '<div class="tbl-wrap" style="border:none;border-radius:0"><table class="tbl"><thead><tr>' +
        '<th>Brand</th><th><span data-term="fit">Outbound fit</span></th>' + COLS.map(([, h]) => '<th class="right">' + h + "</th>").join("") +
        "</tr></thead><tbody>" +
        rows.map(({ b, v }) => '<tr data-gobrand="' + b.id + '">' +
          '<td><div class="prime">' + esc(b.name) + '</div><div class="sub">' + esc(b.tagline) + "</div></td>" +
          '<td><span class="pill ' + (b.fit === "Strong" ? "good" : b.fit === "Partial" ? "warn" : "muted") + '">' + esc(b.fit) + "</span></td>" +
          COLS.map(([k]) => '<td class="right num">' + num(v[k]) + "</td>").join("") + "</tr>").join("") +
        "</tbody></table></div></div>";
    }

    const feedSample = !!ws.backend || !WS.hasApi();
    return '<div class="page-head"><div>' +
      "<h2>" + (isRollup() ? "Across the portfolio" : esc(brand().name)) + "</h2>" +
      "<p>" + (todo.length ? "Start at the top: replies first, then whatever is keeping mail from going out."
        : "A quiet day. Figures, the agent log and upcoming meetings are below.") + "</p>" +
      '</div><div class="head-actions">' +
      '<button class="btn ghost" data-act="tour">' + ico("guide") + "Take the tour</button>" +
      simButton() +
      (needReply.length ? '<button class="btn" data-nav2="inbox">' + ico("inbox") + "Open inbox</button>"
        : '<button class="btn" data-nav2="campaigns">View campaigns</button>') + "</div></div>" +

      todoHtml +
      rollup +
      '<div class="stats">' +
      tile("Sent", num(a.sent), a.sent ? "personalised, through the gate" : "nothing has been sent yet") +
      tile("Replies", num(a.replies), rateNote(a.replyRate, "% reply rate", a.replies ? "includes sample threads" : "none yet")) +
      tile("Hot leads", num(hotAll.length), "meaningful interest", true) +
      tile("Meetings", num(meets().length), "confirmed + completed") +
      tile("Spend", money(a.spend), a.costPerMeeting ? money(a.costPerMeeting) + " per meeting" : "no meetings to divide by") +
      "</div>" +

      '<div class="split">' +
        '<div class="stack">' +
          '<div class="card"><div class="card-h"><h3>Agent log</h3><span class="grow"></span>' +
            (feedSample ? '<span class="pill muted" title="Generated by the sample workspace. It is not a record of real sends.">SAMPLE</span>' : "") +
            "</div>" +
            '<div class="card-b">' +
              (feedSample ? '<p class="feed-note">Generated by the sample workspace to show how the agent reports its work. It is not a record of anything sent.</p>' : "") +
              '<div class="feed">' + feedRows(7) + "</div></div></div>" +
          (a.byCampaign.some((c) => c.sent) ?
          '<div class="card"><div class="card-h"><h3>Reply rate by campaign</h3></div><div class="card-b"><div class="bars">' +
            a.byCampaign.filter((c) => c.sent).map((c) => {
              const max = Math.max.apply(null, a.byCampaign.map((x) => x.replyRate || 0).concat([1]));
              return '<div class="b"><div><div class="lbl">' + esc(c.name) + ' · <span class="num">' + num(c.sent) + "</span> sent</div>" +
                '<div class="track"><i style="width:' + Math.round((c.replyRate / max) * 100) + '%"></i></div></div>' +
                '<div class="val num">' + c.replyRate + "%</div></div>";
            }).join("") +
          "</div></div></div>" : "") +
        "</div>" +

        '<div class="stack">' +
          '<div class="card"><div class="card-h"><h3>Hot leads</h3><span class="grow"></span>' +
            '<button class="btn ghost sm" data-nav2="hot">All ' + (hotAll.length ? '<span class="num">' + hotAll.length + "</span>" : "") + "</button></div>" +
            '<div class="card-b"><ul class="plainlist">' +
            (hot.length ? hot.map((c) => {
              const p = E.personById(c.personId), co = E.companyById(c.companyId);
              return '<li><div><div class="pl-name">' + esc(p.name) + '</div><div class="pl-sub">' + esc(co.name) + "</div></div>" +
                '<span class="pill good">' + esc(c.intent) + "</span></li>";
            }).join("") : '<li class="pl-empty">No hot leads yet. They appear when a reply reads as interested, asks about price or asks to meet.</li>') +
          "</ul></div></div>" +

          '<div class="card"><div class="card-h"><h3>Upcoming meetings</h3></div><div class="card-b"><ul class="plainlist">' +
            (upcoming.length ? upcoming.map((m) => {
              const co = E.companyById(m.companyId), p = E.personById(m.personId);
              return '<li><div><div class="pl-name">' + esc(co.name) + '</div><div class="pl-sub">' + esc(p.name) + "</div></div>" +
                '<span class="pl-when num">' + timeStr(m.at) + "</span></li>";
            }).join("") : '<li class="pl-empty">Nothing scheduled. Booking from a reply puts the meeting here.</li>') +
          "</ul></div></div>" +
        "</div>" +
      "</div>";
  };
  function simButton(primary) {
    const cls = primary ? "btn" : "btn ghost";
    return state.agentBusy
      ? '<button class="' + cls + ' is-busy" data-act="run-agent" disabled>' + mark("running") + "Simulating\u2026</button>"
      : '<button class="' + cls + '" data-act="run-agent">' + ico("agent") + "Simulate a cycle</button>";
  }
  /* The agent log, newest first: when, what kind of step, what happened. */
  let feedSeen = Date.now();
  function feedRows(n) {
    const rows = ws.activity.slice(0, n).map((f) =>
      '<div class="it' + (f.at > feedSeen ? " fresh" : "") + '"><div class="tm">' + ago(f.at) + '</div><div class="st">' + esc(f.state) + "</div>" +
      '<div class="tx">' + esc(f.text) + "</div></div>").join("");
    feedSeen = Math.max(feedSeen, ...ws.activity.slice(0, n).map((f) => f.at));
    return rows;
  }
  /* A figure with nothing to divide by reads as such, never as 0. */
  const rateNote = (rate, suffix, none) => (rate == null ? none : rate + suffix);
  const moneyOr = (v, none) => (v == null ? none : money(v));
  function emptyBars(text) { return '<div class="bars-empty">' + esc(text) + "</div>"; }
  function tile(k, v, d, accent) {
    return '<div class="stat' + (accent ? " accent" : "") + '"><div class="k">' + esc(k) + '</div><div class="v">' + esc(v) + '</div><div class="d">' + esc(d) + "</div></div>";
  }
  WIRE.overview = function () {
    $$("[data-nav2]").forEach((b) => (b.onclick = () => go(b.dataset.nav2)));
    $$("[data-gobrand]").forEach((tr) => (tr.onclick = () => {
      ws.activeBrand = tr.dataset.gobrand;
      state.inbox.active = null; state.company.results = null; state.person.results = null;
      save(); renderBrandSwitch(); toast("Switched to " + brand().name); go("overview");
    }));
    const r = $("[data-act='run-agent']"); if (r) r.onclick = runAgentCycle;
    const tb = $("[data-act='tour']"); if (tb) tb.onclick = startTour;
  };

  // Simulate one autonomous agent cycle: find → research → write → send.
  function runAgentCycle() {
    if (state.agentBusy) return;
    state.agentBusy = true;
    const steps = [
      ["ANALYZING", "Re-scored approved ICPs against the last 30 days of reply data."],
      ["FINDING LEADS", "Added " + (8 + Math.floor(Math.random() * 20)) + " companies matching your top ICP."],
      ["RESEARCHING", "Completed deep research on " + (4 + Math.floor(Math.random() * 9)) + " priority accounts."],
      ["WRITING", "Generated personalized openers anchored on live triggers."],
      ["SENDING", "Queued sends within your daily limit."],
    ];
    let i = 0;
    if (state.view === "overview" || state.view === "agent") go(state.view);
    localOnlyToast("Simulated agent cycle started");
    const tick = () => {
      if (i >= steps.length) {
        state.agentBusy = false;
        audit("agent.cycle", "Completed one autonomous cycle");
        localOnlyToast("Simulated agent cycle finished. Nothing was sent");
        if (state.view === "overview" || state.view === "agent") go(state.view);
        return;
      }
      const s = steps[i++];
      ws.activity.unshift({ state: s[0], text: s[1], at: Date.now() });
      ws.activity = ws.activity.slice(0, 40);
      const cnt = camps().filter((c) => c.status === "Active").length;
      if (s[0] === "SENDING" && cnt) {
        camps().filter((c) => c.status === "Active").forEach((c) => { c.sent += 6; c.spend = +(c.spend + 6 * ws.credits.emailRate).toFixed(2); });
        ws.credits.used += 6 * cnt;
      }
      save();
      if (state.view === "overview" || state.view === "agent") { go(state.view); }
      setTimeout(tick, 620);
    };
    setTimeout(tick, 300);
  }

