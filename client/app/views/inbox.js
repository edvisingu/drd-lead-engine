/* client/app/views/inbox.js: the Inbox screen.
 * A part of /app.js, not a standalone script: the parts listed in
 * client/app/parts.json are joined in order into one function scope.
 * See docs/ARCHITECTURE.md. */
  // ------------------------------------------------------------- INBOX
  VIEWS.inbox = function () {
    const list = inboxList();
    if (!state.inbox.active && list.length) state.inbox.active = list[0].id;
    const act = ws.conversations.find((c) => c.id === state.inbox.active) || list[0];
    return '<div class="page-head"><div><h2>Inbox</h2>' +
      "<p>Every reply is classified by intent, given a recommended action, and routed. Compliance intents suppress automatically. " +
      '<span class="keyhint"><kbd>j</kbd> <kbd>k</kbd> move between threads</span></p></div>' +
      '<div class="head-actions" id="inbox-tabs"></div></div>' +
      '<div class="inbox-filters" id="inbox-intents"></div>' +
      '<div class="inbox"><div class="thread-list">' +
        (list.length ? list.map((c) => {
          const p = E.personById(c.personId), co = E.companyById(c.companyId);
          const last = c.messages && c.messages.length ? c.messages[c.messages.length - 1] : { text: c.preview || "" };
          return '<div class="thread ' + (act && c.id === act.id ? "on" : "") + '" data-th="' + c.id + '" tabindex="0"' +
            (act && c.id === act.id ? ' aria-current="true"' : "") + ">" +
            '<div class="t1"><span class="nm">' + esc(p.name) + '</span><span class="grow"></span>' +
            '<span class="pill ' + c.intentMeta.color + '">' + esc(c.intent) + "</span></div>" +
            '<div class="co">' + esc(co.name) + " · " + ago(c.at) + "</div>" +
            '<div class="pv">' + esc(last.text.slice(0, 120)) + "</div></div>";
        }).join("") : '<div class="empty" style="padding:40px 16px"><b>Nothing here</b><div>No conversations match this filter.</div></div>') +
      "</div>" +
      '<div class="thread-view">' + (act ? threadView(act) : '<div class="empty"><b>Select a conversation</b></div>') + "</div></div>";
  };
  // A conversation's messages load lazily in backend mode, so anything that
  // needs the latest text falls back to the preview the list endpoint returns.
  function lastText(c) {
    if (c.messages && c.messages.length) return c.messages[c.messages.length - 1].text;
    return c.preview || "";
  }

  function inboxByStatus(filter) {
    let l = convos().slice().sort((a, b) => b.at - a.at);
    if (filter === "Need Reply") l = l.filter((c) => c.status === "Need Reply");
    if (filter === "Replied") l = l.filter((c) => c.status === "Replied");
    return l;
  }
  function inboxList() {
    const l = inboxByStatus(state.inbox.filter), want = state.inbox.intents || [];
    return want.length ? l.filter((c) => want.indexOf(c.intent) > -1) : l;
  }
  function threadView(c) {
    // The shape of a thread is known before it lands, so show that shape.
    if (c.messages === null) return '<div class="thread-sk" role="status" aria-label="Loading conversation">' +
      '<div class="sk title"></div><div class="sk line short"></div><div class="sk block"></div>' +
      '<div class="sk block"></div><div class="sk block tall"></div></div>';
    const p = E.personById(c.personId), co = E.companyById(c.companyId);
    const m = c.intentMeta;
    const camp = ws.campaigns.find((x) => x.id === c.campaignId);
    const booked = ws.meetings.find((x) => x.personId === c.personId);
    return '<div class="rowflex" style="justify-content:space-between;margin-bottom:16px">' +
      '<div><div class="thread-name">' + esc(p.name) + "</div>" +
      '<div style="font-size:var(--t-fine);color:var(--muted)">' + esc(p.title) + " · " + esc(co.name) + "</div>" +
      '<div style="font-size:var(--t-micro);color:var(--faint)">' + esc(p.email) + (camp ? " · " + esc(camp.name) : "") + "</div></div>" +
      '<button class="btn ghost sm" data-open-co="' + co.id + '">View account</button></div>' +

      '<div class="card pad" style="margin-bottom:16px">' +
        '<div class="rowflex" style="justify-content:space-between;margin-bottom:10px">' +
          '<span class="label">Reply intelligence</span>' +
          '<span class="pill ' + m.color + '">' + esc(c.intent) + " · " + m.confidence + "% confidence</span></div>" +
        '<div style="font-size:var(--t-fine);color:var(--muted);margin-bottom:10px">' + esc(m.rationale) + "</div>" +
        '<div class="label" style="margin-bottom:4px">Recommended action</div>' +
        '<div style="font-size:var(--t-body);color:var(--white)">' + esc(m.action) + "</div>" +
        (booked ? '<div style="margin-top:10px"><span class="pill good">Meeting ' + esc(booked.status.toLowerCase()) + " · " + timeStr(booked.at) + "</span></div>" : "") +
      "</div>" +

      c.messages.map((msg) =>
        '<div class="msg ' + (msg.dir === "in" ? "in" : "") + '"><div class="mh">' +
        '<span class="who2">' + (msg.dir === "in" ? esc(p.name) : "You (AI-generated)") + "</span>" +
        '<span class="when">' + timeStr(msg.at) + "</span></div><pre>" + esc(msg.text) + "</pre></div>").join("") +

      // The draft says what will happen before the click, not in a toast after
      // it: who it is to, who it is from, whether autopilot may send it, and
      // that the button saves to the thread rather than emailing anyone.
      '<div class="card pad draft" style="margin-top:6px">' +
        '<div class="draft-status ' + (m.autoReplySafe ? "safe" : "held") + '">' +
          (m.autoReplySafe
            ? '<span class="pill good">AUTOPILOT MAY SEND</span><span>Safe to go without review.</span>'
            : '<span class="pill warn">HELD FOR REVIEW</span><span>Autopilot will not send this one. A person decides.</span>') +
        "</div>" +
        '<dl class="envelope"><div><dt>To</dt><dd>' + esc(p.name) + ' <span class="num">&lt;' + esc(p.email) + "&gt;</span></dd></div>" +
          "<div><dt>From</dt><dd>" + esc(D.operator.name) + " · " + esc(brandOf(c.brandId || ws.activeBrand).name) + "</dd></div></dl>" +
        '<label class="label" for="replybox" style="display:block;margin-bottom:6px">Draft reply</label>' +
        '<textarea class="ta" id="replybox">' + esc(draftReply(c, p, co)) + "</textarea>" +
        '<div class="rowflex" style="margin-top:10px">' +
          '<button class="btn" data-send="' + c.id + '">' + (ws.backend ? "Save reply to thread" : "Add reply (demo)") + "</button>" +
          '<button class="btn ghost" data-book="' + c.id + '">' + ico("meetings") + 'Book meeting</button>' +
          '<button class="btn ghost" data-regen="' + c.id + '">' + ico("refresh") + 'Regenerate</button>' +
          '<span class="grow"></span>' +
          '<button class="btn danger sm" data-supp="' + c.id + '" aria-describedby="supp-note">Hold to suppress</button>' +
        "</div>" +
        '<p class="draft-foot">' + (ws.backend ? "Saving records the reply on this thread. Nothing is emailed from here: send it from the mailbox." : "Demo mode: nothing is saved to a server or emailed.") +
          ' <span id="supp-note">Suppress stops all mail to ' + esc(p.email) + " on every brand, permanently.</span></p>" +
      "</div>";
  }
  function draftReply(c, p, co) {
    const first = p.name.split(" ")[0];
    switch (c.intent) {
      case "Meeting Request": return "Hi " + first + ",\n\nGreat — I'll send an invite. Two options:\n\n• Tuesday 10:00–10:30\n• Thursday 14:00–14:30\n\nReply with whichever suits and I'll confirm. I'll come with a one-page outline of how the readiness audit runs at an institution your size.\n\n— " + D.operator.signOff;
      case "Pricing": return "Hi " + first + ",\n\nHappy to give you real numbers rather than a range.\n\nFor a group of your size the readiness audit typically runs three weeks and produces a board-ready findings document plus a faculty adoption plan. Training cohorts are priced per participant with a floor.\n\nQuickest path is 15 minutes to scope it properly — do you have time this week?\n\n— " + D.operator.signOff;
      case "Interested": return "Hi " + first + ",\n\nGlad it landed. The usual starting point is a short readiness audit: I look at your current policy position, where staff actually are, and what the gaps mean for assessment.\n\nOutput is a document you can take to a board, not a slide deck.\n\nWorth 15 minutes to see whether it fits?\n\n— " + D.operator.signOff;
      case "Question": return "Hi " + first + ",\n\nFair question, and it's the right one to ask.\n\nThe work covers both: the policy position and the practical adoption path behind it. Most institutions have the first and not the second, which is where the inconsistency shows up.\n\nHappy to walk through how that's structured — 15 minutes?\n\n— " + D.operator.signOff;
      case "Referral": return "Hi " + first + ",\n\nThank you — that's helpful. I'll reach out directly.\n\nIf it's easier, feel free to forward this thread along with any context you think matters.\n\nAppreciate the pointer.\n\n— " + D.operator.signOff;
      case "Not Now": return "Hi " + first + ",\n\nCompletely understood, and thanks for the straight answer.\n\nI'll follow up when your budget cycle reopens. If anything shifts before then, my line is open.\n\n— " + D.operator.signOff;
      case "Objection": return "Hi " + first + ",\n\nThat's reasonable — an internal working group is the right first move.\n\nWhere I usually add value is after that: turning the group's position into something faculty actually apply consistently. If the group stalls on adoption, that's the moment to talk.\n\nI'll leave it with you.\n\n— " + D.operator.signOff;
      case "Out of Office": return "(Auto-snoozed — the agent will resume this thread after the return date. No reply sent.)";
      case "Wrong Person": return "Hi " + first + ",\n\nApologies for the misdirect, and thanks for flagging it.\n\nCould you point me to whoever owns this file? I'll take you off this thread either way.\n\n— " + D.operator.signOff;
      case "Unsubscribe": case "Negative": return "(No reply will be sent. This contact is suppressed permanently.)";
      default: return "Hi " + first + ",\n\nThanks for coming back to me. Just so I use your time well — is this something you're actively looking at, or better parked for later?\n\n— " + D.operator.signOff;
    }
  }
  // Keyboard triage (React Bits Animated List): j/k from anywhere on Inbox,
  // arrows inside the list; the selection marker glides between rows.
  const inboxNav = window.DRDUI && window.DRDUI.listNav ? window.DRDUI.listNav({
    list: () => $(".thread-list"), item: ".thread", active: ".thread.on",
    onPick: (el) => { state.inbox.kbd = true; el.click(); },
  }) : null;
  document.addEventListener("keydown", (e) => { if (inboxNav && state.view === "inbox" && !document.querySelector(".cmdk-panel, .tour-backdrop")) inboxNav.onKey(e); });
  async function loadThread(conv) {
    conv.loading = true;
    try {
      const full = await WS.push.conversation(conv.id);
      conv.messages = full.data.messages.map(function (m) { return { dir: m.direction, text: m.body, at: m.at }; });
      conv.intentMeta = Object.assign({}, conv.intentMeta, full.data.intent_meta || {});
    } catch (e) { conv.messages = []; toast("Could not load this conversation" + (e.message ? " (" + e.message + ")" : "") + ". Select it again to retry."); }
    conv.loading = false;
    if (state.view === "inbox" && state.inbox.active === conv.id) go("inbox");
  }
  let shownThread = null;
  WIRE.inbox = function () {
    if (inboxNav) inboxNav.place();
    if (shownThread && state.inbox.active && shownThread !== state.inbox.active && !REDUCED_MOTION)
      cascade($$(".thread-view > *").slice(0, 8), "t-in", "--ti");
    shownThread = state.inbox.active;
    if (window.DRDUI && window.DRDUI.edgeFade) { window.DRDUI.edgeFade($(".thread-list")); window.DRDUI.edgeFade($(".thread-view")); }
    if (state.inbox.kbd) { state.inbox.kbd = false; const on = $(".thread.on"); if (on) on.focus({ preventScroll: true }); }
    $$(".thread[data-th]").forEach((t) => t.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); t.click(); } }));
    // Status tabs (FluidTabs) and the intent filter (FilterDisclosure), components.js.
    if (window.DRDUI && $("#inbox-tabs")) {
      window.DRDUI.fluidTabs($("#inbox-tabs"), {
        key: "inbox-status", label: "Conversations", active: state.inbox.filter,
        tabs: ["Need Reply", "Replied", "All"].map((f) => ({ id: f, label: f, count: inboxByStatus(f).length })),
        onChange: (id) => { state.inbox.filter = id; state.inbox.active = null; go("inbox"); },
      });
      const base = inboxByStatus(state.inbox.filter);
      window.DRDUI.filterDisclosure($("#inbox-intents"), {
        key: "inbox-intents", label: "Filter by intent", selected: state.inbox.intents,
        // The classifier's intents, plus any label on a conversation that is not
        // one of them ("Neutral" for replies it could not place), so every
        // conversation can be reached by a chip.
        items: E.INTENTS.map((i) => ({ id: i.key, label: i.key, tone: i.color }))
          .concat([...new Set(base.map((c) => c.intent))].filter((k) => k && !E.INTENTS.some((i) => i.key === k))
            .map((k) => ({ id: k, label: k, tone: "muted" })))
          .map((it) => Object.assign(it, { count: base.filter((c) => c.intent === it.id).length })),
        onChange: (ids) => { state.inbox.intents = ids; state.inbox.active = null; go("inbox"); },
      });
    }
    $$("[data-th]").forEach(function (d) {
      d.onclick = function () {
        state.inbox.active = d.dataset.th;
        go("inbox");
      };
    });
    // The selected thread's messages load whenever it is shown without them,
    // including the thread Inbox selects for you on arrival. They used to load
    // only on a click, so the first thread sat on "Loading" until one.
    const shown = ws.conversations.find((x) => x.id === state.inbox.active);
    if (shown && shown.messages === null && !shown.loading) loadThread(shown);
    const oc = $("[data-open-co]"); if (oc) oc.onclick = () => openCompany(oc.dataset.openCo);
    const send = $("[data-send]");
    if (send) send.onclick = async () => {
      const c = ws.conversations.find((x) => x.id === send.dataset.send);
      const text = $("#replybox").value;
      if (ws.backend) {
        try {
          await toastTask(WS.push.reply(c.id, text), {
            loading: "Saving the reply to the thread",
            success: "Reply saved to the thread. Nothing was emailed: send it from the mailbox.",
            error: (e) => e.status === 409 ? "Not saved: this contact is suppressed, so no reply can go to them."
              : "Not saved: the server refused the reply" + (e.message ? " (" + e.message + ")" : "") + ". Your draft is still in the box; try again.",
          });
        } catch (e) { return; }
      } else toast("Reply added (demo)");
      if (!c.messages) c.messages = [];
      c.messages.push({ dir: "out", text: text, at: Date.now() });
      c.status = "Replied"; save(); audit("inbox.reply", c.id);
      go("inbox");
    };
    const bk = $("[data-book]");
    if (bk) bk.onclick = async () => {
      const c = ws.conversations.find((x) => x.id === bk.dataset.book);
      if (ws.meetings.some((m) => m.personId === c.personId)) { toast("Meeting already booked"); return; }
      const co = E.companyById(c.companyId);
      let mid = "mtg_" + Date.now().toString(36);
      if (ws.backend) {
        try { const r = await WS.push.bookMeeting(c.personId, c.campaignId); mid = r.data.id; }
        catch (e) { toast(e.status === 409 ? "Meeting already booked" : "Not booked: the server refused it" + (e.message ? " (" + e.message + ")" : "") + ". Try again."); return; }
      }
      ws.meetings.push({ id: mid, brandId: c.brandId || ws.activeBrand, personId: c.personId, companyId: c.companyId,
        campaignId: c.campaignId, at: Date.now() + 5 * 86400000, duration: 30, status: "Confirmed",
        title: co.name + " — AI readiness intro" });
      const camp = ws.campaigns.find((x) => x.id === c.campaignId); if (camp) camp.meetings++;
      c.status = "Replied"; save(); audit("meeting.booked", co.name);
      toast(ws.backend ? "Meeting noted. No calendar invite was sent." : "Meeting added (demo)"); go("inbox");
    };
    const rg = $("[data-regen]");
    if (rg) rg.onclick = () => { localOnlyToast("Sample draft regenerated"); $("#replybox").value = draftReply(
      ws.conversations.find((x) => x.id === rg.dataset.regen),
      E.personById(ws.conversations.find((x) => x.id === rg.dataset.regen).personId),
      E.companyById(ws.conversations.find((x) => x.id === rg.dataset.regen).companyId)); };
    const sp = $("[data-supp]");
    // Suppression is permanent and global, so it takes a sustained press
    // (React Bits Hold Button). A click alone only says how.
    const suppress = async () => {
      const c = ws.conversations.find((x) => x.id === sp.dataset.supp);
      const p = E.personById(c.personId);
      if (!ws.suppressions.some((s) => s.value === p.email)) {
        let sid = "sup_" + Date.now().toString(36);
        if (ws.backend) {
          try { const r = await WS.push.addSuppression(p.email, "Manually suppressed from inbox"); sid = r.id; }
          catch (e) { if (e.status !== 409) { toast("Not suppressed: the server refused it" + (e.message ? " (" + e.message + ")" : "") + ". Try again."); return; } }
        }
        ws.suppressions.push({ id: sid, type: "Person", value: p.email,
          reason: "Manually suppressed from inbox", scope: "Global", at: Date.now() });
      }
      c.status = "Closed"; c.hot = false; save(); audit("suppression.added", p.email);
      toast(p.email + " suppressed on every brand", { mark: "pass" }); go("inbox");
    };
    if (sp && window.DRDUI) window.DRDUI.holdButton(sp, {
      ms: 1000, hint: "Press and hold to suppress this address permanently.",
      onTap: () => toast("Press and hold Suppress to stop all mail to this address. Letting go early cancels."),
      onConfirm: suppress,
    });
    else if (sp) sp.onclick = () => { if (confirm("Suppress this address on every brand, permanently?")) suppress(); };
  };

