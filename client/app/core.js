/* client/app/core.js: state, helpers, icons, brands, navigation and the router.
 * A part of /app.js, not a standalone script: the parts listed in
 * client/app/parts.json are joined in order into one function scope.
 * See docs/ARCHITECTURE.md. */
/* Dr. D Lead Engineering System — application layer.
 * Router, all module views, drawers, and persistence wiring.
 */
(function () {
  "use strict";
  const D = window.DRD_DATA, E = window.DRD_ENGINE, WS = window.DRD_WORKSPACE;
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));

  let ws = WS.load();
  const state = {
    view: "overview",
    company: { query: "", results: null, criteria: null, sel: new Set(), sort: "score" },
    person: { query: "", results: null, criteria: null, sel: new Set() },
    inbox: { filter: "Need Reply", active: null, intents: [] },
    campaign: null,
    agentBusy: false,
  };

  // ---------------------------------------------------------------- utils
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (m) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[m]));
  const money = (n) => "$" + Number(n || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const num = (n) => Number(n || 0).toLocaleString();
  const sentence = (s) => { const t = String(s == null ? "" : s).replace(/_/g, " "); return (t.charAt(0).toUpperCase() + t.slice(1)).replace(/\burl\b/, "URL"); };
  const initials = (n) => String(n).split(/\s+/).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
  function ago(ts) {
    const d = Date.now() - ts, m = Math.round(d / 60000);
    if (m < 60) return m + "m ago";
    const h = Math.round(m / 60); if (h < 24) return h + "h ago";
    const dd = Math.round(h / 24); return dd + "d ago";
  }
  function dateStr(ts) { return new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }); }
  function timeStr(ts) { return new Date(ts).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }); }
  function save() { if (!ws.backend) WS.save(ws); }
  /* In live mode some screens still only change this browser: save() is a
   * no-op there and nothing reaches the server, yet they used to toast plain
   * success ("Campaign created", "API key created") and vanished on reload
   * (UI audit UI-3). Say what actually happened. */
  function localOnlyToast(done) {
    toast(ws.backend ? done + " in this browser only. Not saved to the server (this screen is a demo)." : done);
  }
  let serverUnreachable = false;
  let goliveLoaded = false; // alerts and jobs fetched by Go live, not only the boot readiness read

  // Mirror a local mutation to the server. The UI already updated optimistically,
  // so a failure surfaces as a toast rather than blocking the interaction.
  function wt(fn) {
    if (!ws.backend || !fn) return;
    try {
      const p = fn();
      if (p && p.catch) p.catch(function (e) { toast("Server rejected: " + (e.message || "error")); });
    } catch (e) { toast("Server error: " + e.message); }
  }
  let toasts = null;
  function toaster() {
    if (!toasts && window.DRDUI && window.DRDUI.toaster && $("#toasts")) toasts = window.DRDUI.toaster($("#toasts"));
    return toasts;
  }
  function toast(msg, o) {
    const t = toaster();
    if (t) return t.show(msg, o);
    const el = document.createElement("div");
    el.className = "toast"; el.innerHTML = '<span class="d"></span>' + esc(msg);
    $("#toasts").appendChild(el);
    setTimeout(() => el.remove(), 4200);
    return null;
  }
  /* One toast that follows a task from "working" to its result, with a
   * stopwatch, instead of silence and then a separate toast. */
  function toastTask(p, msgs) {
    const t = toaster();
    if (t) return t.promise(p, msgs);
    return Promise.resolve(p).then((v) => { toast(typeof msgs.success === "function" ? msgs.success(v) : msgs.success); return v; },
      (e) => { toast(typeof msgs.error === "function" ? msgs.error(e) : msgs.error); throw e; });
  }
  const mark = (st, label) => (window.DRDUI && window.DRDUI.statusMark ? window.DRDUI.statusMark(st, label) : "");
  /* A failed load is said where the content should be, with a way back. */
  const loadErr = {};
  function failedLoad(view, title) {
    const msg = loadErr[view];
    return msg && window.DRDUI ? window.DRDUI.inlineAlert({ title, detail: msg + ". Check the server is running, then try again." }) : "";
  }
  function clearErr(view) { loadErr[view] = null; }
  function wireRetry(fn) { $$("#page [data-retry]").forEach((b) => (b.onclick = fn)); }
  function audit(action, detail) {
    ws.audit.unshift({ at: Date.now(), action, detail });
    ws.audit = ws.audit.slice(0, 200); save();
  }
  function scoreCls(n) { return n >= 82 ? "hi" : n >= 62 ? "mid" : "lo"; }

  // ---- icons -------------------------------------------------------------
  // A single stroke set, drawn at one weight, instead of glyphs or emoji.
  const PATHS = {
    refresh: '<path d="M20 11a8 8 0 0 0-13.7-5.3L4 8"/><path d="M4 4v4h4"/><path d="M4 13a8 8 0 0 0 13.7 5.3L20 16"/><path d="M20 20v-4h-4"/>',
    send: '<path d="M4 12l16-8-7 16-2-6z"/>',
    trash: '<path d="M4 7h16"/><path d="M9 7V4h6v3"/><path d="M6 7l1 13h10l1-13"/>',
    up: '<path d="M12 20V5"/><path d="M6 11l6-6 6 6"/>',
    shield: '<path d="M12 3l7 3v5c0 4.2-2.8 7.8-7 9-4.2-1.2-7-4.8-7-9V6z"/><path d="M9 12l2 2 4-4"/>',
    overview: '<path d="M4 13h7V4H4zM13 20h7v-9h-7zM4 20h7v-4H4zM13 8h7V4h-7z"/>',
    // The agent is a cycle that runs work through a queue, drawn as one, not
    // as a sparkle standing in for "AI".
    agent: '<path d="M20 12a8 8 0 1 1-2.34-5.66"/><path d="M20 4v4h-4"/><path d="M9 10h6M9 14h4"/>',
    companies: '<path d="M4 20V7l8-4 8 4v13"/><path d="M9 20v-6h6v6"/><path d="M4 20h16"/>',
    people: '<circle cx="9" cy="8" r="3"/><path d="M3 20v-1a5 5 0 015-5h2a5 5 0 015 5v1"/><path d="M16 5.2a3 3 0 010 5.6M18 14h.5a4 4 0 014 4v2"/>',
    segments: '<path d="M12 3a9 9 0 109 9h-9z"/><path d="M12 3v9h9A9 9 0 0012 3z" opacity=".45"/>',
    campaigns: '<path d="M4 12l16-8-5 16-3-6z"/><path d="M12 14l-8-2"/>',
    inbox: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 8l9 6 9-6"/>',
    hot: '<path d="M12 3s5 4.5 5 9a5 5 0 01-10 0c0-2 1-3.5 2-5 0 2 1 3 2 3s1-4-1-7z"/>',
    meetings: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
    analytics: '<path d="M4 20V11M10 20V5M16 20v-6M22 20H2"/>',
    data: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="M9 12l2 2 4-4"/>',
    billing: '<rect x="2" y="6" width="20" height="12" rx="2"/><path d="M2 10h20M6 15h4"/>',
    api: '<path d="M9 7l-5 5 5 5M15 7l5 5-5 5"/>',
    settings: '<path d="M5 7h14M5 12h14M5 17h14"/><circle cx="9" cy="7" r="2"/><circle cx="15" cy="12" r="2"/><circle cx="10" cy="17" r="2"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4.3-4.3"/>',
    more: '<circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/>',
    down: '<path d="M12 4v12M7 11l5 5 5-5M4 20h16"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    play: '<path d="M7 4l12 8-12 8z"/>',
    pause: '<path d="M8 5v14M16 5v14"/>',
    copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 00-2-2H6a2 2 0 00-2 2v8a2 2 0 002 2h2"/>',
    similar: '<circle cx="8" cy="12" r="5"/><circle cx="16" cy="12" r="5" opacity=".5"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/>',
    check: '<path d="M4 12.5l5 5L20 6.5"/>',
    close: '<path d="M6 6l12 12M18 6L6 18"/>',
    empty: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4.3-4.3M8 11h6"/>',
    list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
    guide: '<path d="M5 4h11a3 3 0 013 3v13H8a3 3 0 01-3-3z"/><path d="M5 17a3 3 0 013-3h11"/><path d="M9 8h6"/>',
  };
  function ico(name, size) {
    const p = PATHS[name]; if (!p) return "";
    const n = size || 16;
    return '<svg class="ic" width="' + n + '" height="' + n + '" viewBox="0 0 24 24" fill="none" ' +
      'stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" ' +
      'aria-hidden="true" focusable="false">' + p + "</svg>";
  }

  // ---- brand scoping ----------------------------------------------------
  // Pipeline views show only the active brand. The portfolio brand (DRDverse)
  // is a roll-up, so it deliberately sees every brand at once.
  // Defensive by design: a missing or empty brand list must degrade to the seed
  // definitions rather than throw, because this runs before the first paint of
  // every view and an exception here blanks the whole page.
  function brandList() {
    if (ws && Array.isArray(ws.brands) && ws.brands.length) return ws.brands;
    return (window.DRD_DATA && window.DRD_DATA.brands) || [];
  }
  function brand() {
    const list = brandList();
    return list.find((b) => b.id === (ws && ws.activeBrand)) || list[0] || {};
  }
  function isRollup() { return brand().role === "portfolio"; }
  function bIcps() { return brand().icps || []; }
  function allIcps() { return brandList().reduce((a, b) => a.concat(b.icps || []), []); }
  const inBrand = (x) => isRollup() || x.brandId === ws.activeBrand;
  function camps() { return ws.campaigns.filter(inBrand); }
  function convos() { return ws.conversations.filter(inBrand); }
  function meets() { return ws.meetings.filter(inBrand); }
  function brandOf(id) { return brandList().find((b) => b.id === id) || { name: id, icps: [] }; }

  // CSV export — uses the hosted downloads capability, falls back to a blob.
  /* One CSV cell. A value starting with = + - @ is a formula to Excel and
   * Sheets; a leading tab, CR or LF can be stripped first, so those count too
   * (OWASP CSV Injection). These values come from imported lists, prospects'
   * replies and research (security audit SEC-9: "=HYPERLINK(...)" in a
   * company name ran when the export was opened). Such a value is prefixed
   * with an apostrophe so it is shown as text; quoting rules still apply. */
  function csvCell(v) {
    let s = String(v == null ? "" : v);
    if (/^[=+\-@\t\r\n]/.test(s)) s = "'" + s;
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  async function exportCSV(filename, rows) {
    const csv = rows.map((r) => r.map(csvCell).join(",")).join("\n");
    const dl = window.claude && window.claude.use ? await window.claude.use("downloads").catch(() => null) : null;
    if (dl) {
      try { await dl.save({ filename, data: csv }); toast("Exported " + (rows.length - 1) + " rows"); }
      catch (e) {
        if (e && e.code === "extension_not_enabled") {
          try { await dl.save({ filename: filename.replace(/\.csv$/, ".txt"), data: csv }); toast("Exported"); }
          catch (e2) { if (!e2 || e2.code !== "declined") toast("Export unavailable in this view"); }
        } else if (!e || e.code !== "declined") toast("Export unavailable in this view");
      }
      return;
    }
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 800);
    toast("Exported " + (rows.length - 1) + " rows");
  }

  // ---------------------------------------------------------------- nav
  // The daily loop comes first; admin screens fold under one control so the
  // rail is about the work, not the account.
  const NAV = [
    { g: "Today" },
    { id: "overview", ic: "overview", t: "Overview" },
    { id: "inbox", ic: "inbox", t: "Inbox", badge: () => convos().filter((c) => c.status === "Need Reply").length },
    { id: "hot", ic: "hot", t: "Hot leads", badge: () => convos().filter((c) => c.hot).length },
    { id: "campaigns", ic: "campaigns", t: "Campaigns" },
    { id: "meetings", ic: "meetings", t: "Meetings" },
    { g: "Prospecting" },
    { id: "companies", ic: "companies", t: "Companies" },
    { id: "people", ic: "people", t: "People" },
    { id: "segments", ic: "segments", t: "Segments" },
    { id: "agent", ic: "agent", t: "AI Agent" },
    { g: "Sending" },
    { id: "golive", ic: "shield", t: "Go live", badge: () => (ws.golive && ws.golive.blockingFailed) || 0 },
    { id: "queue", ic: "clock", t: "Job queue", badge: () => (ws.queue && ws.queue.stats &&
      ((ws.queue.stats.overdue || 0) + (ws.queue.stats.stalled || 0))) || 0 },
    { id: "pages", ic: "send", t: "Personal pages", badge: () => (ws.pages && (ws.pages.data || [])
      .filter((a) => a.status === "draft").length) || 0 },
    { id: "analytics", ic: "analytics", t: "Analytics" },
    { g: "Admin", fold: true },
    { id: "data", ic: "data", t: "Data & Compliance" },
    { id: "billing", ic: "billing", t: "Billing" },
    { id: "api", ic: "api", t: "API" },
    { id: "settings", ic: "settings", t: "Settings" },
  ];

  function renderBrandSwitch() {
    const els = $$(".js-brandswitch");
    if (!els.length) return;
    const b = brand();
    const html =
      "<label>Brand</label>" +
      '<select id="brandsel">' +
        brandList().map((x) =>
          '<option value="' + x.id + '" ' + (x.id === ws.activeBrand ? "selected" : "") + ">" +
          esc(x.name) + "</option>").join("") +
      "</select>" +
      '<div class="fitline"><b>' + esc(b.fit) + '</b> <span data-term="fit">fit for outbound</span> \u00b7 ' + esc(b.domain) + "</div>";
    els.forEach((el, i) => {
      el.innerHTML = html.replace('id="brandsel"', 'id="brandsel' + (i || "") + '"');
      applyTerms(el);
    });
    $$("[id^=brandsel]").forEach((sel) => (sel.onchange = (e) => {
      ws.activeBrand = e.target.value;
      state.inbox.active = null;
      state.company.results = null; state.person.results = null;
      save();
      toast("Switched to " + brand().name);
      renderBrandSwitch();
      closeSheet();
      go(isRollup() && state.view !== "overview" ? "overview" : state.view);
    }));
  }

  function renderNav() {
    renderBrandSwitch();
    // Items after a folding group sit in a list that opens on demand, and is
    // always open while one of its screens is the current one.
    const foldAt = NAV.findIndex((n) => n.fold);
    const inFold = foldAt > -1 && NAV.slice(foldAt + 1).some((n) => n.id === state.view);
    const open = !!state.adminOpen || inFold;
    let html = "";
    NAV.forEach((n, i) => {
      if (n.fold) {
        html += '<button type="button" class="admin-toggle" data-fold aria-expanded="' + open + '">' +
          ico("settings") + "<span>" + esc(n.g) + '</span><span class="caret" aria-hidden="true"></span></button>' +
          '<div class="admin-list"' + (open ? "" : " hidden") + ">";
        return;
      }
      if (n.g) { html += '<div class="group">' + esc(n.g) + "</div>"; return; }
      const b = n.badge ? n.badge() : 0;
      html += '<button data-nav="' + n.id + '" class="' + (state.view === n.id ? "on" : "") + '"' +
        (state.view === n.id ? ' aria-current="page"' : "") + ">" +
        ico(n.ic) + "<span>" + esc(n.t) + "</span>" +
        (b ? '<span class="badge num">' + b + "</span>" : "") + "</button>";
      if (foldAt > -1 && i === NAV.length - 1) html += "</div>";
    });
    $$(".js-nav").forEach((el) => (el.innerHTML = html));
    $$(".js-nav button[data-nav]").forEach((b) => (b.onclick = () => { closeSheet(); go(b.dataset.nav); }));
    placeNavGlide();
    $$(".js-nav [data-fold]").forEach((b) => (b.onclick = () => {
      const willOpen = b.getAttribute("aria-expanded") !== "true";
      state.adminOpen = willOpen;
      $$(".js-nav [data-fold]").forEach((x) => x.setAttribute("aria-expanded", String(willOpen)));
      $$(".js-nav .admin-list").forEach((l) => (l.hidden = !willOpen));
      navTops.length = 0; placeNavGlide();
    }));
    renderMobileBar();

    const c = ws.credits;
    const pct = Math.min(100, Math.round((c.used / c.included) * 100));
    const footHtml =
      '<div class="plan"><div class="row"><span>' + esc(c.plan) + " plan</span><b>" + pct + '%</b></div>' +
      '<div class="bar"><i style="width:' + pct + '%"></i></div>' +
      '<div class="row"><span class="num">' + num(c.used) + " / " + num(c.included) + "</span><span>credits</span></div></div>";
    $$(".js-sidefoot").forEach((el) => (el.innerHTML = footHtml));
  }

  // ---- mobile tab bar ----------------------------------------------------
  const TABS = [
    { id: "overview", ic: "overview", t: "Overview" },
    { id: "inbox", ic: "inbox", t: "Inbox", badge: () => convos().filter((c) => c.status === "Need Reply").length },
    { id: "hot", ic: "hot", t: "Hot leads", badge: () => convos().filter((c) => c.hot).length },
    { id: "campaigns", ic: "campaigns", t: "Campaigns" },
    { id: "__more", ic: "more", t: "More" },
  ];
  function renderMobileBar() {
    const el = $("#mobilebar");
    if (!el) return;
    el.innerHTML = TABS.map((t) => {
      const n = t.badge ? t.badge() : 0;
      const on = t.id === "__more" ? "" : (state.view === t.id ? "on" : "");
      return '<button data-tab="' + t.id + '" class="' + on + '">' + ico(t.ic, 20) +
        "<span>" + esc(t.t) + "</span>" +
        (n ? '<span class="badge num">' + n + "</span>" : "") + "</button>";
    }).join("");
    $$("#mobilebar button").forEach((b) => (b.onclick = () => {
      if (b.dataset.tab === "__more") return openSheet();
      closeSheet(); go(b.dataset.tab);
    }));
  }
  function openSheet() {
    $("#sheet").classList.add("on"); $("#sheetveil").classList.add("on");
    if (!REDUCED_MOTION) $$("#sheet .nav > *").slice(0, 24).forEach((el, i) => {
      el.style.setProperty("--si", i); el.classList.remove("s-in"); void el.offsetWidth; el.classList.add("s-in");
      el.addEventListener("animationend", () => el.classList.remove("s-in"), { once: true });
    });
  }
  function closeSheet() {
    const sh = $("#sheet"); if (!sh) return;
    sh.classList.remove("on"); $("#sheetveil").classList.remove("on");
  }

  /* The state of the system, said plainly on every screen.
   *
   * Two things an operator must never misread: that generated sample contacts
   * are real pipeline, and that a configured campaign is actually delivering.
   * Both are shown as a banner rather than buried in a settings page, because
   * every number on every other screen means something different depending on
   * them. */
  /* Whether sending is armed, and how many generated contacts are in the
   * database, is said once in the top bar strip (paintStatus), which every
   * screen shares. What changes per screen is where its figures come from, so
   * that is the one line said here: it names this screen's provenance first
   * and the full live/sample split after it. A server that could not be
   * reached is the exception and stays loud, because then nothing is saved. */
  const LIVE_VIEWS = { golive: 1, campaigns: 1, inbox: 1, queue: 1, pages: 1, data: 1 };
  const SAMPLE_VIEWS = { companies: 1, people: 1, segments: 1, agent: 1 };
  function modeBanner(view) {
    const s = systemState();
    if (s.unreachable) {
      return '<div class="banner bad"><span class="pill bad">SERVER UNREACHABLE</span>' +
        "<span>The engine could not be loaded, so everything shown is generated sample data and " +
        "nothing you do here is saved. Reload once the server is running.</span></div>";
    }
    if (!WS.hasApi()) {
      // The Go live screen explains the no-backend case in full.
      if (view === "golive") return "";
      return '<div class="notice"><span class="pill muted">LOCAL DEMO</span>' +
        "<span>A sample dataset in this browser. Nothing can send and nothing is stored on a server.</span></div>";
    }
    const here = LIVE_VIEWS[view] ? "This screen is live from the server."
      : SAMPLE_VIEWS[view] ? "This screen shows generated sample data, not your imported contacts."
      : "This screen mixes live and sample figures.";
    const demo = s.demo ? " Counts include <b class=\"num\">" + num(s.demo) + "</b> generated contacts; purge them before trusting a number." : "";
    return '<div class="notice" data-tone="' + (s.demo ? "bad" : "muted") + '"><span class="pill ' + (s.demo ? "bad" : "muted") + '" data-term="sample">PARTLY SAMPLE</span>' +
      "<span><b>" + here + "</b>" + demo + '<span class="notice-more"> Generated sample data appears on Companies, People, Search, ' +
      "Research, the Agent feed and the brand tiles; everything else is live.</span></span></div>";
  }

  let shownView = null, shownOnce = false;
  function go(view) {
    const changed = view !== shownView;
    shownView = view;
    state.view = view;
    renderNav();
    paintStatus();
    const t = NAV.find((n) => n.id === view);
    $("#ptitle").textContent = t ? t.t : view;
    // The brand scopes every pipeline screen, so it is named where the screen
    // is: "DRDverse / Inbox", not only in a select in the rail.
    const sc = $("#pscope");
    if (sc) { const was = sc.textContent; sc.textContent = brand().name || ""; if (was && was !== sc.textContent) rollIn(sc); }
    if (changed && shownOnce) rollIn($("#ptitle"));
    shownOnce = true;
    const fn = VIEWS[view];
    disposeCharts();
    // Entrance motion is for arriving at a screen. A filter, tab or toggle
    // re-renders the same screen and must not replay it.
    $("#page").classList.toggle("enter", changed);
    $("#page").innerHTML = modeBanner(view) + (fn ? fn() : '<div class="empty">Not found</div>');
    if (WIRE[view]) WIRE[view]();
    applyTerms($("#page"));
    $$("[data-banner]").forEach((b) => b.addEventListener("click", () => go(b.dataset.banner)));
    window.scrollTo(0, 0);
    finishPage(changed);
    motionIn(changed);
    drawCharts();
  }

