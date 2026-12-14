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
    const n = size || 17;
    return '<svg class="ic" width="' + n + '" height="' + n + '" viewBox="0 0 24 24" fill="none" ' +
      'stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" ' +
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
  /* One CSV cell. A value starting with = + - @ tab or CR is a formula to
   * Excel and Sheets, and these values come from imported lists, prospects'
   * replies and research (security audit SEC-9: "=HYPERLINK(...)" in a
   * company name ran when the export was opened). Such a value is prefixed
   * with an apostrophe so it is shown as text; quoting rules still apply. */
  function csvCell(v) {
    let s = String(v == null ? "" : v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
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

  // ---------------------------------------------------------------- finish
  // Everything here is presentation and accessibility applied after a view has
  // rendered. It reads the DOM the view produced and never alters data, so a
  // view that is added later is covered without being edited.
  const REDUCED_MOTION = !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  const CLICKABLE_ROWS = "tr[data-gobrand], tr[data-co], tr[data-pe], tr[data-seg], tr[data-camp], tr[data-hot]";
  let revealIO = null;

  // ---------------------------------------------------------------- themes
  /* Four complete looks for one product, for presenting it. A theme changes
   * palette, type, layout and motion together and never content or behaviour:
   * every screen, figure and control is the same in each. CSS does the work
   * (html[data-theme] retokens the surfaces and moves the furniture); this
   * only picks one, loads its faces and plays the change. The choice is kept
   * in this browser, and ?theme=<id> opens a link straight into one.
   * Ledger is the product's own look and the default; the others take their
   * cues from big-platform product design, rebuilt here from the tokens up. */
  const THEMES = [
    { id: "ledger", name: "Ledger", note: "Navy and gold. A ruled operations ledger with a rail.",
      sw: ["#0A1220", "#D6AE55", "#F2EFE6"], bg: "#0A1220", scheme: "dark" },
    { id: "aluminium", name: "Aluminium", note: "Light and unhurried. A frosted bar across the top.",
      sw: ["#F5F5F7", "#0071E3", "#1D1D1F"], bg: "#F5F5F7", scheme: "light",
      fonts: "family=Hanken+Grotesk:wght@400..700", motion: 1.35 },
    { id: "layers", name: "Layers", note: "Panes on a soft ground. Desktop-app clarity.",
      sw: ["#EDF0F5", "#0F6CBD", "#1A1A1A"], bg: "#EDF0F5", scheme: "light",
      fonts: "family=Noto+Sans:wght@400;500;600;700", motion: 0.85 },
    { id: "signal", name: "Signal", note: "Black, lime, dot-matrix. A console with a status line.",
      sw: ["#050505", "#DFFF4F", "#F4F4F0"], bg: "#050505", scheme: "dark",
      fonts: "family=Doto:wght@700;900&family=Archivo:wght@400..700&family=Space+Mono:wght@400;700", motion: 0.8 },
  ];
  let MOTION_SCALE = 1;
  function motionMs(ms) { return Math.round(ms * MOTION_SCALE); }
  const themeById = (id) => THEMES.find((t) => t.id === id) || THEMES[0];
  const currentTheme = () => themeById(document.documentElement.dataset.theme || "ledger");
  function loadThemeFonts(t) {
    if (!t.fonts || document.querySelector('link[data-theme-fonts="' + t.id + '"]')) return;
    const l = document.createElement("link");
    l.rel = "stylesheet";
    l.dataset.themeFonts = t.id;
    l.href = "https://fonts.googleapis.com/css2?" + t.fonts + "&display=swap";
    document.head.appendChild(l);
  }
  function setTheme(id) {
    const t = themeById(id);
    loadThemeFonts(t);
    const root = document.documentElement;
    if (t.id === "ledger") root.removeAttribute("data-theme"); else root.dataset.theme = t.id;
    MOTION_SCALE = t.motion || 1;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = t.bg;
    const cs = document.querySelector('meta[name="color-scheme"]');
    if (cs) cs.content = t.scheme;
    try { localStorage.setItem("drd.theme", t.id); } catch (e) { /* storage off: the choice lasts this visit */ }
    paintThemeButton();
    return t;
  }
  function initialTheme() {
    const q = new URLSearchParams(location.search).get("theme");
    if (q && THEMES.some((t) => t.id === q)) return q;
    try { return localStorage.getItem("drd.theme") || "ledger"; } catch (e) { return "ledger"; }
  }
  const swatch = (t) => '<span class="tsw" aria-hidden="true">' +
    t.sw.map((c) => '<i style="background:' + c + '"></i>').join("") + "</span>";
  function paintThemeButton() {
    const b = document.getElementById("themebtn");
    if (!b) return;
    const t = currentTheme();
    b.innerHTML = swatch(t) + '<span class="tb-name">' + t.name + "</span>";
    b.setAttribute("aria-label", "Theme: " + t.name + ". Change theme (T)");
  }

  // The change itself is the one authored moment: the new look opens out of
  // the button as a circle, over the old one, with the screen's own entrance
  // playing inside it in the new theme's motion. Reduced motion: it just swaps.
  function switchTheme(id, origin) {
    if (id === currentTheme().id) return;
    const t = themeById(id);
    const apply = () => { setTheme(id); navTops.length = 0; shownView = null; go(state.view); };
    if (REDUCED_MOTION || !document.startViewTransition) { apply(); toast(t.name + " theme"); return; }
    const r = origin && origin.isConnected ? origin.getBoundingClientRect() : { left: innerWidth / 2, top: 0, width: 0, height: 0 };
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    const rad = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
    const vt = document.startViewTransition(async () => {
      apply();
      // Wait briefly for the new faces so the reveal does not land on a fallback.
      await Promise.race([document.fonts.ready, new Promise((res) => setTimeout(res, 600))]);
    });
    vt.ready.then(() => document.documentElement.animate(
      { clipPath: ["circle(0px at " + x + "px " + y + "px)", "circle(" + rad + "px at " + x + "px " + y + "px)"] },
      { duration: 900, easing: "cubic-bezier(.65, 0, .35, 1)", pseudoElement: "::view-transition-new(root)" })).catch(() => {});
  }
  function closeThemeMenu(refocus) {
    const pop = document.getElementById("themepop");
    if (!pop) return;
    pop.remove();
    const b = document.getElementById("themebtn");
    if (b) { b.setAttribute("aria-expanded", "false"); if (refocus) b.focus(); }
    document.removeEventListener("pointerdown", themeOutside, true);
  }
  function themeOutside(e) {
    if (!e.target.closest("#themepop, #themebtn")) closeThemeMenu(false);
  }
  function openThemeMenu() {
    const b = document.getElementById("themebtn");
    if (document.getElementById("themepop")) { closeThemeMenu(true); return; }
    THEMES.forEach(loadThemeFonts); // warm every face now, so a switch lands whole
    const cur = currentTheme().id;
    const pop = document.createElement("div");
    pop.id = "themepop";
    pop.className = "themepop";
    pop.setAttribute("role", "menu");
    pop.setAttribute("aria-label", "Theme");
    pop.innerHTML = '<div class="tp-h"><b>Theme</b><span>Same data, four looks. Press T to cycle.</span></div>' +
      THEMES.map((t, i) =>
        '<button type="button" role="menuitemradio" aria-checked="' + (t.id === cur) + '" data-theme-pick="' + t.id + '" style="--tpi:' + i + '">' +
        '<span class="tp-prev" data-l="' + t.id + '" aria-hidden="true"><i></i><i></i><i></i><i></i></span>' +
        '<span class="tp-txt"><b>' + t.name + "</b><small>" + t.note + "</small></span></button>").join("");
    document.body.appendChild(pop);
    const r = b.getBoundingClientRect();
    if (r.top > window.innerHeight / 2) pop.style.bottom = (window.innerHeight - r.top + 8) + "px";
    else pop.style.top = (r.bottom + 8) + "px";
    pop.style.right = Math.max(8, window.innerWidth - r.right) + "px";
    b.setAttribute("aria-expanded", "true");
    const items = Array.from(pop.querySelectorAll("[data-theme-pick]"));
    items.forEach((it) => (it.onclick = () => { closeThemeMenu(true); switchTheme(it.dataset.themePick, b); }));
    pop.addEventListener("keydown", (e) => {
      const i = items.indexOf(document.activeElement);
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        items[(i + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length].focus();
      } else if (e.key === "Escape") { e.stopPropagation(); closeThemeMenu(true); }
      else if (e.key === "Tab") closeThemeMenu(false);
    });
    (items.find((it) => it.getAttribute("aria-checked") === "true") || items[0]).focus();
    setTimeout(() => document.addEventListener("pointerdown", themeOutside, true), 0);
  }
  function wireThemes() {
    const b = document.getElementById("themebtn");
    if (b) b.onclick = openThemeMenu;
    document.addEventListener("keydown", (e) => {
      if (e.key !== "t" && e.key !== "T") return;
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
      if (e.target.closest("input, textarea, select, [contenteditable]")) return;
      if (document.querySelector(".cmdk-panel, .tour-backdrop, .drawer.on")) return;
      const i = THEMES.indexOf(currentTheme());
      closeThemeMenu(false);
      switchTheme(THEMES[(i + 1) % THEMES.length].id, b);
    });
  }
  setTheme(initialTheme());

  // Figures count up to their value once, when a summary view is first opened.
  // Only the overview and analytics tiles do this: on the Go live screen a
  // number that is momentarily wrong could be mistaken for a real reading of
  // the compliance gate, so those are never animated. The final text is always
  // restored verbatim from the original string.
  function countUp(el) {
    const text = el.textContent;
    const m = text.match(/^([^0-9-]*)(-?[0-9][0-9,]*(?:\.[0-9]+)?)(.*)$/);
    if (!m) return;
    const target = parseFloat(m[2].replace(/,/g, ""));
    if (!isFinite(target) || target === 0) return;
    const dec = (m[2].split(".")[1] || "").length;
    const grouped = m[2].indexOf(",") > -1;
    const fmt = (v) => m[1] + (grouped
      ? v.toLocaleString("en-US", { minimumFractionDigits: dec, maximumFractionDigits: dec })
      : v.toFixed(dec)) + m[3];
    // Anime.js (client/vendor/anime.min.js) drives it when loaded; the hand-rolled
    // loop below is the fallback if that file failed to load.
    if (window.anime) {
      const o = { v: 0 };
      window.anime({ targets: o, v: target, duration: 900, easing: "easeOutExpo",
        update: () => { el.textContent = fmt(o.v); }, complete: () => { el.textContent = text; } });
      return;
    }
    const t0 = performance.now(), dur = 900;
    (function step(now) {
      const k = Math.min(1, (now - t0) / dur);
      if (k >= 1) { el.textContent = text; return; }
      const v = target * (1 - Math.pow(2, -10 * k));
      el.textContent = m[1] + (grouped
        ? v.toLocaleString("en-US", { minimumFractionDigits: dec, maximumFractionDigits: dec })
        : v.toFixed(dec)) + m[3];
      requestAnimationFrame(step);
    })(t0);
  }

  // ---------------------------------------------------------------- charts
  // Apache ECharts (client/vendor/echarts.common.min.js, 649 KB) is fetched the first
  // time a screen with a chart opens, so other screens never pay for it. A
  // view marks a chart with <div class="chart" data-chart="name"> and puts its
  // rows in CHART_DATA; CHARTS[name] turns them into an ECharts option. Every
  // chart is disposed before the page is replaced, or each visit would leak.
  const CHART_DATA = {};
  const CHARTS = {};
  const liveCharts = [];
  let echartsLoading = null;
  function loadECharts() {
    if (window.echarts) return Promise.resolve(window.echarts);
    if (!echartsLoading) {
      echartsLoading = new Promise((resolve, reject) => {
        const s = document.createElement("script");
        s.src = "vendor/echarts.common.min.js";
        s.onload = () => (window.echarts ? resolve(window.echarts) : reject(new Error("no echarts")));
        s.onerror = () => { echartsLoading = null; reject(new Error("charts could not load")); };
        document.head.appendChild(s);
      });
    }
    return echartsLoading;
  }
  function disposeCharts() {
    while (liveCharts.length) { try { liveCharts.pop().dispose(); } catch (e) { /* already gone */ } }
  }
  function cssVar(name, fallback) {
    const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return v || fallback;
  }
  function chartTheme() {
    return {
      text: cssVar("--fg-3", "#A0A8B8"), strong: cssVar("--fg", "#F2EFE6"), rule: cssVar("--rule", "#1B2A42"),
      surface: cssVar("--ink-2", "#122033"), accent: cssVar("--gold", "#D6AE55"), accent2: cssVar("--gold-lift", "#E8C77E"),
      up: cssVar("--up", "#5CC79A"), mid: cssVar("--mid", "#F08A5D"),
      font: getComputedStyle(document.body).fontFamily,
    };
  }
  function chartBase(t) {
    return {
      animation: !REDUCED_MOTION, animationDuration: 1000, animationEasing: "cubicOut",
      animationDelay: (i) => i * 30, animationDurationUpdate: 500,
      textStyle: { fontFamily: t.font, color: t.text, fontSize: 12 },
      grid: { left: 8, right: 44, top: 12, bottom: 8, containLabel: true },
      tooltip: { trigger: "axis", axisPointer: { type: "shadow" }, backgroundColor: t.surface, borderColor: t.rule,
        textStyle: { color: t.strong, fontFamily: t.font, fontSize: 12 } },
    };
  }
  function hbar(t, names, values, opts) {
    const o = opts || {};
    return Object.assign(chartBase(t), {
      xAxis: { type: "value", max: o.max, axisLabel: { color: t.text, formatter: o.unit ? "{value}" + o.unit : "{value}" },
        splitLine: { lineStyle: { color: t.rule } } },
      yAxis: { type: "category", inverse: true, data: names, axisTick: { show: false }, axisLine: { lineStyle: { color: t.rule } },
        axisLabel: { color: t.strong, width: 190, overflow: "truncate" } },
      series: [{ type: "bar", data: values, barMaxWidth: 14, itemStyle: { color: t.accent, borderRadius: [0, 4, 4, 0] },
        label: { show: true, position: "right", color: t.strong, fontWeight: 600, formatter: o.unit ? "{c}" + o.unit : "{c}" } }],
    });
  }
  CHARTS.replyRate = (t) => {
    const rows = CHART_DATA.replyRate || [];
    return hbar(t, rows.map((c) => c.name), rows.map((c) => c.replyRate), { unit: "%" });
  };
  CHARTS.segments = (t) => {
    const rows = CHART_DATA.segments || [];
    const opt = hbar(t, rows.map((s) => s.name), rows.map((s) => Math.round(s.fit)), { max: 100 });
    opt.tooltip.formatter = (ps) => {
      const s = rows[ps[0].dataIndex];
      return esc(s.name) + "<br>Fit " + Math.round(s.fit) + " of 100<br>" + num(s.companies) + " companies · " + num(s.people) + " people";
    };
    return opt;
  };
  // The colour key is HTML (pipelineKey), drawn from this same list, so one
  // place names each colour and screen readers get it as text.
  const PIPELINE_SERIES = [["Leads", "leads", "--gold"], ["Replies", "replies", "--gold-lift"], ["Hot", "hot", "--up"], ["Meetings", "meetings", "--mid"]];
  function pipelineKey() {
    return '<div class="chart-key">' + PIPELINE_SERIES.map(([name, , token]) =>
      '<span><i style="background:var(' + token + ')"></i>' + esc(name) + "</span>").join("") + "</div>";
  }
  CHARTS.pipeline = (t) => {
    const rows = CHART_DATA.pipeline || [];
    const series = PIPELINE_SERIES.map(([name, key, token]) => ({ name, type: "bar", data: rows.map((c) => c[key] || 0), barMaxWidth: 10,
      itemStyle: { color: cssVar(token, t.accent), borderRadius: [0, 3, 3, 0] } }));
    return Object.assign(chartBase(t), {
      grid: { left: 8, right: 24, top: 8, bottom: 8, containLabel: true },
      xAxis: { type: "value", axisLabel: { color: t.text }, splitLine: { lineStyle: { color: t.rule } } },
      yAxis: { type: "category", inverse: true, data: rows.map((c) => c.name), axisTick: { show: false },
        axisLine: { lineStyle: { color: t.rule } }, axisLabel: { color: t.strong, width: 150, overflow: "break", lineHeight: 15 } },
      series,
    });
  };
  // Conversion funnel: enrolled -> emailed -> hot -> meeting. Drawn as bars,
  // not a funnel shape: each label carries its share of the stage before, and
  // demo data (replies without sends) is not monotonic, which a funnel shape
  // would misrepresent.
  CHARTS.funnel = (t) => {
    const rows = CHART_DATA.funnel || [];
    const opt = hbar(t, rows.map((r) => r.stage), rows.map((r) => r.count));
    opt.series[0].label.formatter = (p) => {
      const prev = p.dataIndex > 0 ? rows[p.dataIndex - 1].count : null;
      return num(p.value) + (prev == null ? "" : prev ? "  \u00b7  " + Math.round((p.value / prev) * 100) + "% of " + rows[p.dataIndex - 1].stage.toLowerCase() : "  \u00b7  \u2014");
    };
    opt.grid.right = 150;
    opt.series[0].itemStyle.color = (p) => [t.accent, t.accent2, t.up, t.up][p.dataIndex] || t.accent;
    return opt;
  };
  // Replies and meetings by week, from the dated records the client already
  // holds (no lead-capture date exists in the data model).
  CHARTS.weekly = (t) => {
    const w = CHART_DATA.weekly || { labels: [], replies: [], meetings: [] };
    return Object.assign(chartBase(t), {
      grid: { left: 8, right: 16, top: 12, bottom: 8, containLabel: true },
      xAxis: { type: "category", boundaryGap: false, data: w.labels, axisTick: { show: false }, axisLine: { show: false }, axisLabel: { color: t.text } },
      yAxis: { type: "value", minInterval: 1, axisLabel: { color: t.text }, splitLine: { lineStyle: { color: t.rule } } },
      series: [
        { name: "Replies", type: "line", smooth: true, symbol: "none", data: w.replies, lineStyle: { width: 2.5, color: t.accent },
          itemStyle: { color: t.accent },
          areaStyle: { color: { type: "linear", x: 0, y: 0, x2: 0, y2: 1, colorStops: [{ offset: 0, color: t.accent + "6B" }, { offset: 1, color: t.accent + "00" }] } } },
        { name: "Meetings held", type: "line", smooth: true, symbol: "none", data: w.meetings,
          lineStyle: { width: 2, color: t.up, type: [6, 6] }, itemStyle: { color: t.up } },
      ],
    });
  };
  function weeklyActivity(convs, meetings, weeks, sups) {
    const DAY = 864e5, now = Date.now();
    const start = new Date(); start.setHours(0, 0, 0, 0);
    start.setDate(start.getDate() - ((start.getDay() + 6) % 7) - 7 * (weeks - 1));   // Monday, weeks-1 back
    const t0 = start.getTime();
    const idx = (at) => (at >= t0 && at <= now ? Math.floor((at - t0) / (7 * DAY)) : -1);
    const out = { labels: [], replies: Array(weeks).fill(0), meetings: Array(weeks).fill(0), optouts: Array(weeks).fill(0) };
    for (let i = 0; i < weeks; i++) out.labels.push(new Date(t0 + i * 7 * DAY).toLocaleDateString("en-CA", { month: "short", day: "numeric" }));
    convs.forEach((c) => { const i = idx(c.at); if (i >= 0 && i < weeks) out.replies[i]++; });
    meetings.forEach((m) => { const i = idx(m.at); if (i >= 0 && i < weeks) out.meetings[i]++; });
    // Opt-outs: suppressions the recipient asked for (unsubscribe, opt-out,
    // negative reply), not domains an operator blocked by hand.
    (sups || []).filter((s) => /unsub|opt-?out|negative/i.test(s.reason || ""))
      .forEach((s) => { const i = idx(s.at); if (i >= 0 && i < weeks) out.optouts[i]++; });
    return out;
  }
  // Sparkline in a metric card: no axes, one series from CHART_DATA.weekly.
  CHARTS.spark = (t, el) => {
    const w = CHART_DATA.weekly || { labels: [], replies: [], meetings: [], optouts: [] };
    const key = el.dataset.series, color = cssVar(el.dataset.color || "--gold", t.accent), bars = el.dataset.kind === "bar";
    return Object.assign(chartBase(t), {
      grid: { left: 0, right: 0, top: 4, bottom: 0 },
      tooltip: Object.assign(chartBase(t).tooltip, { axisPointer: { type: bars ? "shadow" : "line", lineStyle: { color: t.rule } } }),
      xAxis: { type: "category", data: w.labels, show: false, boundaryGap: bars },
      yAxis: { type: "value", show: false, min: 0, minInterval: 1 },
      series: [bars
        ? { name: el.dataset.label, type: "bar", data: w[key], barMaxWidth: 14, itemStyle: { color, borderRadius: [4, 4, 0, 0] } }
        : { name: el.dataset.label, type: "line", smooth: true, symbol: "none", data: w[key], lineStyle: { width: 2, color }, itemStyle: { color },
            areaStyle: { color: { type: "linear", x: 0, y: 0, x2: 0, y2: 1, colorStops: [{ offset: 0, color: color + "6B" }, { offset: 1, color: color + "00" }] } } }],
    });
  };
  function drawCharts() {
    const els = $$("#page [data-chart]");
    if (!els.length) return;
    loadECharts().then((ec) => {
      const t = chartTheme();
      els.forEach((el) => {
        if (!el.isConnected || !CHARTS[el.dataset.chart]) return;
        const c = ec.init(el, null, { renderer: "canvas" });
        c.setOption(CHARTS[el.dataset.chart](t, el));
        liveCharts.push(c);
      });
    }).catch(() => {
      els.forEach((el) => {
        el.classList.add("chart-failed");
        el.textContent = "The chart could not load. The figures are in the CSV export.";
      });
    });
  }
  let resizeQueued = false;
  window.addEventListener("resize", () => {
    if (resizeQueued) return;
    resizeQueued = true;
    requestAnimationFrame(() => { resizeQueued = false; liveCharts.forEach((c) => c.resize()); });
  });

  /* Form feedback (Anime.js): a short rise on success, a small nudge on an
   * error. Under 300 ms, nothing when reduced motion is on or the library is
   * missing. Opacity and position only: no figure changes value, so it is
   * also safe on the Go live screen. */
  function formFeedback(el, ok) {
    if (!el || REDUCED_MOTION || !window.anime) return;
    if (ok) window.anime({ targets: el, opacity: [0, 1], translateY: [6, 0], duration: 220, easing: "easeOutQuad" });
    else window.anime({ targets: el, translateX: [0, -6, 6, -3, 3, 0], duration: 260, easing: "easeInOutSine" });
  }

  function finishPage(viewChanged) {
    // 1. Stacked phone tables take their cell labels from the header row, so a
    //    column of bare numbers never appears without saying what it counts.
    //    The first column is the record's name and stays unlabelled.
    $$("#page table.tbl").forEach((t) => {
      const heads = Array.from(t.querySelectorAll("thead th")).map((h) => h.textContent.trim());
      t.querySelectorAll("tbody tr").forEach((tr) => {
        Array.from(tr.children).forEach((td, i) => {
          if (i > 0 && heads[i] && !td.hasAttribute("data-l") && !td.hasAttribute("colspan")) td.setAttribute("data-l", heads[i]);
        });
      });
    });

    // 2. Rows that open a record are reachable and operable from the keyboard.
    $$(CLICKABLE_ROWS, $("#page")).forEach((tr) => tr.setAttribute("tabindex", "0"));

    // 3. Figures count up on first arrival at a summary view.
    if (viewChanged && !REDUCED_MOTION && (state.view === "overview" || state.view === "analytics")) {
      $$("#page .stat .v").forEach((v) => { if (v.getBoundingClientRect().top < window.innerHeight) countUp(v); });
    }

    // 3b. Bar fills grow to their value, staggered (Anime.js). Never on Go
    //     live, where a bar caught mid-animation could be misread.
    if (viewChanged && !REDUCED_MOTION && window.anime && state.view !== "golive") {
      const fills = $$("#page .bars .track i");
      if (fills.length) window.anime({ targets: fills, width: (el) => ["0%", el.style.width],
        delay: window.anime.stagger(60, { start: 200 }), duration: 800, easing: "easeOutExpo" });
    }

    // 4. Scroll reveal. Only what starts below the fold is hidden, and only by
    //    this script: with JS off, or reduced motion on, everything is simply
    //    there. Items arriving together are staggered, then the animation
    //    classes are removed so nothing keeps a stacking context it no longer needs.
    if (revealIO) { revealIO.disconnect(); revealIO = null; }
    if (REDUCED_MOTION || !("IntersectionObserver" in window)) return;
    const fold = window.innerHeight * 0.92;
    const marked = [];
    $$("#page > *, #page .card, #page .stats, #page .brandcard, #page .icp-card, #page table.tbl tbody tr, #page .feed .it, #page .plainlist li, #page .chart").forEach((el) => {
      if (el.getBoundingClientRect().top < fold) return;
      if (marked.some((m) => m.contains(el))) return;
      el.classList.add("rv");
      marked.push(el);
    });
    if (!marked.length) return;
    revealIO = new IntersectionObserver((entries) => {
      entries.filter((en) => en.isIntersecting).forEach((en, i) => {
        const el = en.target;
        revealIO.unobserve(el);
        el.style.setProperty("--rv-d", Math.min(i, 8) * motionMs(45) + "ms");
        el.classList.add("in");
        // Cleared on a timer, not transitionend: a theme's reveal can be a
        // keyframe animation instead of a transition.
        setTimeout(() => {
          el.classList.remove("rv", "in");
          el.style.removeProperty("--rv-d");
        }, motionMs(1400) + Math.min(i, 8) * motionMs(45));
      });
    // No negative margin: a short element at the very bottom of a page can never
    // scroll further into view, so any inset would leave it hidden for good.
    }, { threshold: 0 });
    marked.forEach((el) => revealIO.observe(el));
  }

  // ---------------------------------------------------------------- motion
  /* Motion thesis. Overview's arrival is the one authored moment: the counts
   * of what needs you roll in like a mechanical counter while a gold rule
   * wipes under each row. Everything else is continuity: a highlight that
   * glides along the rail to the screen you chose, screens that rise into
   * focus, drawers whose contents follow them in, a conversation that slides
   * in when you change thread, charts that draw. Go live never moves: a
   * reading caught mid-animation there could be misread. With reduced motion
   * on, none of this runs; state changes simply happen. */
  const A = (o) => (window.anime && !REDUCED_MOTION ? window.anime(o) : null);
  const stagger = (ms, o) => (window.anime ? window.anime.stagger(ms, o) : 0);

  // Rolling digits (after React Bits Counter): each digit is a column 0-9
  // that scrolls to its value. The plain number is restored when it lands.
  function odometer(el, delay) {
    const text = el.textContent;
    if (!/\d/.test(text) || !window.anime || REDUCED_MOTION) return;
    const digits = text.replace(/\D/g, "").split("").map(Number);
    el.setAttribute("aria-label", text);
    el.innerHTML = text.split("").map((ch) => /\d/.test(ch)
      ? '<span class="odo" aria-hidden="true"><span class="odo-col">' +
        "0123456789".split("").map((d) => "<span>" + d + "</span>").join("") + "</span></span>"
      : '<span aria-hidden="true">' + esc(ch) + "</span>").join("");
    A({ targets: el.querySelectorAll(".odo-col"), translateY: (c, i) => ["0em", -digits[i] + "em"],
      duration: 950, delay: stagger(70, { start: delay || 0 }), easing: "easeOutExpo",
      complete: () => { el.textContent = text; el.removeAttribute("aria-label"); } });
  }

  // A screen arriving: its blocks rise and come into focus, one after another.
  // Staggered in CSS (styles.css, MOTION) so content is never left hidden.
  function cascade(els, cls, prop) {
    els.forEach((el, i) => {
      el.style.setProperty(prop, i);
      el.classList.remove(cls); void el.offsetWidth; el.classList.add(cls);
      el.addEventListener("animationend", () => el.classList.remove(cls), { once: true });
    });
  }
  function enterPage() {
    cascade($$("#page > *").filter((el) => !el.classList.contains("rv")).slice(0, 8), "p-in", "--pi");
  }

  // Overview's moment: each row of "What needs you" wipes in behind a gold
  // rule, and its count rolls up.
  function enterTodo() {
    const rows = $$("#page .todo-list li");
    rows.forEach((li, i) => {
      const d = 160 + i * 80;
      li.style.setProperty("--wipe-d", d + "ms");
      li.classList.add("wipe");
      setTimeout(() => li.classList.remove("wipe"), d + 950);
      const n = li.querySelector(".todo-n");
      if (n) odometer(n, d + 40);
    });
  }

  // The rail: a highlight slides from the last screen to the new one. The nav
  // is re-rendered on every go(), so the previous position is remembered.
  const navTops = [];
  function placeNavGlide() {
    $$(".js-nav").forEach((nav, i) => {
      const on = nav.querySelector("button.on");
      let g = nav.querySelector(".nav-glide");
      if (!on || !on.offsetParent) { if (g) g.remove(); return; }
      if (!g) { g = document.createElement("span"); g.className = "nav-glide"; g.setAttribute("aria-hidden", "true"); nav.prepend(g); }
      // Measured, not assumed: the rail is a column in most themes and a row
      // in Aluminium, so the highlight travels whichever way the nav runs.
      const to = { x: on.offsetLeft, y: on.offsetTop, w: on.offsetWidth, h: on.offsetHeight };
      const from = navTops[i];
      g.style.height = to.h + "px";
      // A nav laid out as a row can overflow; keep the current screen in view.
      if (nav.scrollWidth > nav.clientWidth + 1 && getComputedStyle(nav).flexDirection === "row")
        nav.scrollTo({ left: Math.max(0, to.x - (nav.clientWidth - to.w) / 2), behavior: REDUCED_MOTION ? "auto" : "smooth" });
      const same = from && from.x === to.x && from.y === to.y && from.w === to.w;
      if (!from || same || !window.anime || REDUCED_MOTION) {
        g.style.width = to.w + "px"; g.style.transform = "translate(" + to.x + "px," + to.y + "px)";
      } else {
        window.anime({ targets: g, translateX: [from.x, to.x], translateY: [from.y, to.y], width: [from.w, to.w],
          duration: motionMs(420), easing: "easeOutExpo" });
      }
      navTops[i] = to;
    });
  }

  // A word that changed in the top bar rolls in rather than swapping.
  function rollIn(el) { A({ targets: el, translateY: [10, 0], opacity: [0, 1], duration: 420, easing: "easeOutExpo" }); }

  // Lists arrive as lists: rows cascade, capped so the last starts by ~300 ms.
  const LISTS = ["#page table.tbl tbody tr", "#page .plainlist li", "#page .feed .it", "#page .icp-card",
    "#page .thread", "#page .examples button", "#page .criteria .crit", "#page .bd .r"];
  function cascadeLists() {
    LISTS.forEach((sel) => cascade($$(sel).slice(0, 14), "r-in", "--ri"));
  }
  // The first rows of the main table, as a key: when they change (a search,
  // a filter), the new results cascade in; a re-render of the same rows does not.
  let rowsKey = "";
  function currentRowsKey() {
    return state.view + "|" + $$("#page table.tbl tbody tr, #page .thread").slice(0, 3).map((r) => r.textContent.slice(0, 40)).join("|");
  }
  // Serif headlines rise out of a mask: the editorial voice, given an entrance.
  function riseHeadline() {
    const h = $("#page .page-head h2");
    if (h) { h.classList.remove("h-in"); void h.offsetWidth; h.classList.add("h-in"); }
  }
  // Empty-state icons draw their strokes in.
  function drawIcons() {
    if (window.DRDUI && window.DRDUI.drawIn) $$("#page .empty .big svg").forEach((svg) => window.DRDUI.drawIn(svg));
  }
  function motionIn(viewChanged) {
    const key = currentRowsKey();
    const rowsChanged = key !== rowsKey;
    rowsKey = key;
    if (REDUCED_MOTION) return;
    if (viewChanged) {
      enterPage();
      riseHeadline();
      cascadeLists();
      drawIcons();
      if (state.view === "overview") enterTodo();
    } else if (rowsChanged) {
      cascade($$("#page table.tbl tbody tr").slice(0, 14), "r-in", "--ri");
      cascade($$("#page .thread").slice(0, 14), "r-in", "--ri");
      drawIcons();
    }
  }
  // First load only: the rail builds itself, mark first, then its links.
  function bootRail() {
    if (REDUCED_MOTION) return;
    const items = $$(".sidebar .brand, .sidebar .brandswitch, .sidebar .nav > *, .sidebar .side-foot").slice(0, 30);
    items.forEach((el, i) => {
      el.style.setProperty("--bi", i);
      el.classList.add("b-in");
      el.addEventListener("animationend", () => el.classList.remove("b-in"), { once: true });
    });
  }

  // Enter or Space on a focused row does what a click does. Checkboxes and
  // buttons inside a row keep their own behaviour because only the row itself
  // is matched.
  $("#page").addEventListener("keydown", (e) => {
    if ((e.key === "Enter" || e.key === " ") && e.target.matches && e.target.matches("tr[tabindex]")) {
      e.preventDefault();
      e.target.click();
    }
  });

  // The top bar picks up a shadow once content scrolls beneath it.
  (function watchScroll() {
    const bar = $(".topbar");
    if (!bar) return;
    let queued = false;
    window.addEventListener("scroll", () => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => {
        queued = false;
        const y = window.scrollY;
        bar.toggleAttribute("data-scrolled", y > 4);
        const max = document.documentElement.scrollHeight - window.innerHeight;
        const root = document.documentElement.style;
        root.setProperty("--sp", max > 0 ? Math.min(1, y / max).toFixed(4) : "0");
        root.setProperty("--sy", Math.min(1, y / 240).toFixed(3));
      });
    }, { passive: true });
  })();

  // ================================================================ VIEWS
  const VIEWS = {};
  const WIRE = {};


  // ------------------------------------------------------------ GO LIVE
  // Everything that decides whether this system may contact a real person.
  // It was all reachable by API and invisible in the app, which is the same as
  // not existing: an operator cannot act on a gate they cannot see.
  VIEWS.golive = function () {
    const g = ws.golive || null;
    const cov = (g && g.coverage) || {};
    const checks = (g && g.checks) || [];
    const blocking = checks.filter((c) => c.blocking);
    const advisory = checks.filter((c) => !c.blocking);
    const armed = g && g.armed;

    // Without a backend there is nothing to check, and spinning forever is
    // worse than saying so. Explain what the gate does and what it needs.
    if (!WS.hasApi()) {
      const items = [
        ["No generated sample contacts present", "Fiction in the database makes every figure meaningless."],
        ["At least one real contact, imported with provenance", "Consent cannot be reconstructed after the fact."],
        ["Every contact has a live consent basis", "Scoped per brand, with its own expiry clock."],
        ["Sender identification set", "Legal name, mailing address and contact details in every message."],
        ["An active mailbox with a valid timezone", "Daily caps reset on the mailbox's own clock."],
        ["No open critical alerts", "A paused mailbox or missing identification blocks arming."],
        ["A reachable unsubscribe URL", "The opt-out link has to actually work."],
        ["SPF and DMARC present on every sending domain", "Unverifiable counts as not ready, not as fine."],
        ["A clearance record on file", "Who authorised activation, and when."],
      ];
      return '<div class="page-head"><div><h2>Go live</h2>' +
        "<p>The gate that decides whether this system may contact a real person. It runs against the " +
        "backend, so it is unavailable in this browser-only build.</p></div></div>" +
        '<div class="banner muted"><span class="pill muted">BACKEND REQUIRED</span>' +
        "<span>This build has no server, so there is nothing to arm and nothing that can send. " +
        "Run the API locally and the checks below become live.</span></div>" +
        '<div class="card"><div class="card-h"><h3>What must pass before sending is armed</h3>' +
          '<span class="grow"></span><span style="font-size:var(--t-micro);color:var(--faint)">' +
          items.length + " blocking checks</span></div>" +
          '<div class="card-b"><div class="stack">' +
          items.map((it, i) =>
            '<div class="rowflex" style="align-items:flex-start;gap:10px">' +
            '<span class="pill muted" style="margin-top:1px">' + (i + 1) + "</span>" +
            '<div class="grow"><div class="prime">' + esc(it[0]) + "</div>" +
            '<div class="sub" style="margin-top:2px">' + esc(it[1]) + "</div></div></div>").join("") +
          "</div>" +
          '<div style="margin-top:16px;padding-top:14px;border-top:1px solid var(--border-soft);' +
            'font-size:12px;color:var(--muted);line-height:1.6;max-width:74ch">' +
            "<b>A passing gate is not a legal opinion.</b> It means the system is configured correctly. " +
            "Qualified Canadian legal review of the consent basis for a list is required before sending. " +
            "See docs/GO-LIVE.md and docs/COMPLIANCE.md in the repository." +
          "</div></div></div>";
    }

    if (!g) {
      return '<div class="page-head"><div><h2>Go live</h2>' +
        "<p>The gate that decides whether this system may contact a real person.</p></div></div>" +
        '<div class="card pad"><div class="loading"><div class="spin"></div>' +
        "Running the readiness checks</div></div>";
    }

    /* Where a failing check gets fixed (tester feedback UX-03). Some are fixed on
     * this page; the rest are set up through the API following the campaign
     * setup guide, and say so, so nobody hunts for a screen that does not exist. */
    const FIX_HERE = { no_demo_data: "gl-import", has_real_contacts: "gl-import", consent_coverage: "gl-import",
      consent_expiring: "gl-import", no_critical_alerts: "gl-alerts" };
    const fixLink = (c) => {
      if (c.status === "pass") return "";
      if (c.key === "sender_identification")
        return '<div style="margin-top:8px"><button class="btn ghost sm" data-fixnav="settings" data-fixfocus="identity">Fix in Settings</button></div>';
      const target = FIX_HERE[c.key];
      return target
        ? '<div style="margin-top:8px"><button class="btn ghost sm" data-fix="' + target + '">Fix this below</button></div>'
        : '<div style="margin-top:8px;font-size:var(--t-micro);color:var(--faint)">Set up outside the app: see docs/CAMPAIGN-SETUP.md</div>';
    };
    const row = (c) => {
      const pill = '<span class="checkstate">' + mark(c.status === "pass" ? "pass" : c.status === "unverified" ? "unverified" : "fail") +
        (c.status === "pass" ? '<span class="pill good">PASS</span>'
        : c.status === "unverified" ? '<span class="pill warn">UNVERIFIED</span>'
        : '<span class="pill bad">FAIL</span>') + "</span>";
      return '<tr><td data-l="CHECK"><div class="prime">' + esc(c.key.replace(/_/g, " ")) + "</div>" +
        '<div class="sub">' + esc(c.summary || "") + "</div></td>" +
        '<td data-l="STATUS">' + pill + "</td>" +
        '<td data-l="WHAT TO DO">' + (c.remedy
          ? '<div style="font-size:12px;color:var(--muted);line-height:1.5;max-width:60ch">' + esc(c.remedy) + "</div>"
          : '<span style="color:var(--faint)">nothing to do</span>') + fixLink(c) + "</td></tr>";
    };

    return failedLoad("golive", "Could not re-run the checks") +
      '<div class="page-head"><div><h2>Go live</h2>' +
      '<p>Sending is refused until every <span data-term="blocking">blocking check</span> passes. A green gate means this system is ' +
      "configured correctly. It is not a legal opinion.</p></div>" +
      '<div class="head-actions">' +
        '<button class="btn ghost" data-act="gl-refresh">' + ico("refresh") + "Re-run checks</button>" +
        (armed
          ? '<button class="btn danger" data-act="gl-disarm">' + ico("pause") + "Disarm sending</button>"
          : '<button class="btn" data-act="gl-arm"' + (g.canArm ? "" : " disabled") + ">" +
            ico("send") + "Hold to arm sending</button>") +
      "</div></div>" +

      // The one thing an operator must never misread.
      '<div class="card pad" style="margin-bottom:18px;' + (armed
        ? "border-color:rgba(78,203,142,.4);background:linear-gradient(180deg,var(--up-wash),transparent 70%),var(--ink-1)"
        : "border-color:var(--gold-edge);background:linear-gradient(180deg,var(--gold-wash),transparent 70%),var(--ink-1)") + '">' +
        '<div class="rowflex"><span class="' + (armed ? "pill good" : "pill gold") + '">' +
          (armed ? "ARMED" : "DISARMED") + "</span>" +
          '<span style="font-weight:600">' + (armed
            ? "Messages can be delivered."
            : "Nothing will be delivered, whatever a campaign says.") + "</span>" +
          '<span class="grow"></span>' +
          '<span style="font-size:12px;color:var(--faint)">' +
            blocking.filter((c) => c.status === "pass").length + " of " + blocking.length +
            " blocking checks passing</span></div>" +
        (g.canArm || armed ? "" :
          '<div style="font-size:12px;color:var(--muted);margin-top:10px">' +
          esc(g.disclaimer || "") + "</div>") +
      "</div>" +

      '<div class="stats">' +
        tile("Real contacts", num(cov.realContacts), "imported with provenance", true) +
        tile("With live consent", num(cov.withLiveBasis), "may be contacted") +
        tile("Sample data", num(cov.demoContacts), cov.demoContacts ? "must be purged" : "none present") +
        tile("Expiring in 30 days", num(cov.expiringIn30Days), "implied consent clocks") +
      "</div>" +

      '<div class="sec"><span class="label">Blocking checks</span>' +
        '<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Check</th><th>Status</th>' +
        "<th>What to do</th></tr></thead><tbody>" +
        blocking.map(row).join("") + "</tbody></table></div></div>" +

      (advisory.length ? '<div class="sec"><span class="label">Advisory</span>' +
        '<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Check</th><th>Status</th>' +
        "<th>What to do</th></tr></thead><tbody>" +
        advisory.map(row).join("") + "</tbody></table></div></div>" : "") +

      '<div class="split">' +
        '<div class="card" id="gl-alerts" tabindex="-1"><div class="card-h"><h3>Open alerts</h3><span class="grow"></span>' +
          '<span style="font-size:var(--t-micro);color:var(--faint)">' + ((ws.alerts || []).length) + " open</span></div>" +
          '<div class="card-b">' + ((ws.alerts || []).length === 0
            ? '<div style="color:var(--faint);font-size:13px">Nothing outstanding.</div>'
            : (ws.alerts || []).map((a) =>
              '<div style="padding:10px 0;border-bottom:1px solid var(--border-soft)">' +
              '<div class="rowflex"><span class="pill ' +
                (a.severity === "critical" ? "bad" : a.severity === "warn" ? "warn" : "muted") + '">' +
                esc(a.severity) + "</span>" +
              '<span class="prime">' + esc(a.subject) + "</span>" +
              (a.count > 1 ? '<span class="chip">x' + a.count + "</span>" : "") +
              '<span class="grow"></span>' +
              '<button class="btn ghost sm" data-ack="' + esc(a.id) + '">Acknowledge</button>' +
              '<button class="btn ghost sm" data-resolve="' + esc(a.id) + '">Resolve…</button></div>' +
              '<div style="font-size:12px;color:var(--muted);margin-top:4px;line-height:1.5">' +
                esc(a.detail || "") + "</div></div>").join("")) + "</div></div>" +

        '<div class="stack">' +
          '<div class="card"><div class="card-h"><h3>Consent by basis</h3></div><div class="card-b">' +
            ((cov.byBasis || []).length === 0
              ? '<div style="color:var(--faint);font-size:13px">No consent recorded yet.</div>'
              : '<div class="bd">' + (cov.byBasis || []).map((b) => {
                  const pct = cov.withLiveBasis ? Math.round((b.n / cov.withLiveBasis) * 100) : 0;
                  return '<div class="r"><span class="n">' + esc(String(b.basis).replace(/_/g, " ")) +
                    '</span><span class="t"><i style="width:' + pct + '%"></i></span>' +
                    '<span class="v">' + b.n + "</span></div>";
                }).join("") + "</div>") + "</div></div>" +

          '<div class="card"><div class="card-h"><h3>Job queue</h3></div><div class="card-b">' +
            '<div class="kv">' +
              Object.entries((ws.jobs && ws.jobs.byState) || {}).map(([k, v]) =>
                '<div><div class="k">' + esc(k) + '</div><div class="v num">' + v + "</div></div>").join("") +
              '<div><div class="k">Overdue</div><div class="v num"' +
                (((ws.jobs || {}).overdue) ? ' style="color:var(--bad)"' : "") + ">" +
                num((ws.jobs || {}).overdue) + "</div></div>" +
              '<div><div class="k">Stalled</div><div class="v num"' +
                (((ws.jobs || {}).stalled) ? ' style="color:var(--bad)"' : "") + ">" +
                num((ws.jobs || {}).stalled) + "</div></div>" +
            "</div>" +
            ((ws.jobs && ws.jobs.dead && ws.jobs.dead.length)
              ? '<div style="margin-top:12px"><span class="label">Gave up</span>' +
                (ws.jobs.dead || []).map((d) => '<div style="font-size:12px;color:var(--muted);margin-top:6px">' +
                  esc(d.kind) + " x" + d.n + ": " + esc(String(d.last_error || "").slice(0, 120)) + "</div>").join("") + "</div>"
              : "") +
          "</div></div>" +
        "</div>" +
      "</div>" +

      '<div class="card pad" id="gl-import" tabindex="-1" style="margin-top:18px">' +
        '<span class="label">Import real contacts</span>' +
        '<p style="font-size:12px;color:var(--muted);margin:8px 0 12px;max-width:72ch;line-height:1.6">' +
        "Consent provenance is required at import because it cannot be reconstructed later. Paste CSV " +
        "with the template columns, or download the template first. Every rejected row comes back with " +
        "its line number and reason.</p>" +
        '<textarea class="ta" id="imp-csv" data-keep placeholder="email,name,company,consent_basis,consent_captured_at,consent_source&#10;..."></textarea>' +
        '<div class="rowflex" style="margin-top:10px">' +
          '<button class="btn" data-act="imp-run">' + ico("up") + "Import</button>" +
          '<button class="btn ghost" data-act="imp-template">' + ico("down") + "Get template</button>" +
          '<label class="toggle" title="A domain with no MX record cannot receive mail, so those rows ' +
            'are rejected. Skip only when testing, or when DNS is unavailable.">' +
            '<input type="checkbox" id="imp-skipmx"' + (ws.impSkipMx ? " checked" : "") +
            '><span class="tr"></span>' +
            '<span style="font-size:var(--t-micro);color:var(--faint)">Skip deliverability check</span></label>' +
          '<span class="grow"></span>' +
          (cov.demoContacts ? '<button class="btn danger" data-act="imp-purge">' +
            ico("trash") + "Purge " + num(cov.demoContacts) + " sample contacts</button>" : "") +
        "</div>" +
        '<div id="imp-out" style="margin-top:12px">' +
          (ws.lastImport ? importReport(ws.lastImport) : "") + "</div>" +
      "</div>";
  };

  WIRE.golive = function () {
    const load = () => Promise.all([
      WS.api("GET", "/v1/readiness"),
      WS.api("GET", "/v1/alerts"),
      WS.api("GET", "/v1/jobs"),
    ]).then(([rd, al, jb]) => {
      ws.golive = rd;
      ws.alerts = (al && al.data) || [];
      ws.jobs = (jb && jb.stats) || {};
      goliveLoaded = true;
      clearErr("golive");
      return rd;
    });
    const refresh = async (shown) => {
      if (!WS.hasApi()) return;
      try {
        await (shown ? toastTask(load(), {
          loading: "Re-running the readiness checks",
          success: (rd) => "Checks re-run: " + ((rd.checks || []).filter((c) => c.blocking && c.status === "pass").length) +
            " of " + ((rd.checks || []).filter((c) => c.blocking).length) + " blocking checks passing",
          error: (e) => "Could not re-run the checks: " + e.message,
        }) : load());
      } catch (e) { loadErr.golive = e.message; }
      go("golive");
    };
    wireRetry(() => refresh(true));
    // Arming lets mail leave, so it takes a sustained press (React Bits Hold
    // Button); a click alone only says how. Disarming is never held up.
    async function armOrDisarm(arming) {
      try {
        const r = await WS.api("POST", "/v1/readiness/arm", { armed: arming });
        toast(r.armed ? "Sending armed" : "Sending disarmed", { tone: r.armed ? "good" : "", mark: "pass" });
      } catch (e) {
        toast(arming ? "Refused: readiness checks still failing" : "Could not disarm", { tone: "bad", mark: "fail", ms: 7000 });
      }
      refresh();
    }
    const armBtn = $("[data-act='gl-arm']");
    if (armBtn && window.DRDUI) window.DRDUI.holdButton(armBtn, {
      ms: 1200, hint: "Press and hold to arm sending.",
      onTap: () => toast("Press and hold to arm sending. Letting go early cancels."),
      onConfirm: () => armOrDisarm(true),
    });
    // Boot reads the readiness verdict for the status strip, but alerts and
    // jobs are only fetched here, so the first visit always loads the full set.
    if (!goliveLoaded && WS.hasApi()) refresh();
    if (ws.impFeedback) { formFeedback($("#imp-out"), ws.impFeedback === "ok"); ws.impFeedback = null; }

    $$("[data-fixnav]").forEach((b) => b.addEventListener("click", () => {
      const focusId = b.dataset.fixfocus;
      go(b.dataset.fixnav);
      setTimeout(() => { const el = focusId && document.getElementById(focusId); if (el) { el.scrollIntoView({ block: "start" }); el.focus({ preventScroll: true }); } }, 60);
    }));
    $$("[data-fix]").forEach((b) => b.addEventListener("click", () => {
      const el = document.getElementById(b.dataset.fix);
      if (!el) return;
      el.scrollIntoView({ behavior: REDUCED_MOTION ? "auto" : "smooth", block: "start" });
      el.focus({ preventScroll: true });
    }));

    $$("[data-act]").forEach((b) => b.addEventListener("click", async () => {
      const act = b.dataset.act;
      if (act === "gl-refresh") return refresh(true);
      if (act === "gl-arm") return; // hold-to-confirm, wired above
      if (act === "gl-disarm") return armOrDisarm(false);
      if (act === "imp-template") {
        try {
          const t = await WS.api("GET", "/v1/import/template");
          const el = $("#imp-csv");
          if (el) el.value = t.csv || "";
          toast("Template loaded. Replace the example row.");
        } catch (e) { toast("Could not load the template"); }
        return;
      }
      if (act === "imp-run") {
        const csv = ($("#imp-csv") || {}).value || "";
        if (!csv.trim()) return toast("Paste some CSV first");
        const out = $("#imp-out");
        if (out) out.innerHTML = '<div class="loading"><div class="spin"></div>Importing</div>';
        try {
          // Remembered in state: a repaint recreates the control, and losing the
          // operator's choice on every action is its own small bug.
          ws.impSkipMx = !!(($("#imp-skipmx") || {}).checked);
          const r = await WS.api("POST", "/v1/import", { csv, skip_mx: ws.impSkipMx });
          // Held in state: refresh() repaints the whole view, and an earlier
          // version wrote the report straight into the DOM, so the repaint
          // destroyed the one thing the operator needed to read.
          ws.lastImport = r;
          ws.impFeedback = r && r.rejected ? "err" : "ok";
          refresh();
        } catch (e) {
          // The API attaches the parsed body to the error. Showing only
          // e.message loses the part that says what to fix.
          if (e.body) { ws.lastImport = e.body; ws.impFeedback = "err"; go("golive"); }
          else if (out) { out.innerHTML = '<div class="login-err" role="alert">' + esc(e.message) + "</div>"; formFeedback(out, false); }
        }
        return;
      }
      if (act === "imp-purge") {
        toast("Run `node server/data/purge-demo.js` on the server. Not exposed over the API on purpose.");
        return;
      }
    }));

    $$("[data-ack]").forEach((b) => b.addEventListener("click", async () => {
      try {
        await WS.api("POST", "/v1/alerts/" + b.dataset.ack + "/ack");
        refresh();
      } catch (e) { toast("Could not acknowledge"); }
    }));
    // Resolving clears the alert for the readiness gate, so it asks what was
    // checked or fixed; the reason is audited. Acknowledging alone does not
    // clear a critical alert.
    $$("[data-resolve]").forEach((b) => b.addEventListener("click", async () => {
      const reason = window.prompt("What did you check or fix? (recorded in the audit log)");
      if (reason == null) return;
      try {
        await WS.api("POST", "/v1/alerts/" + b.dataset.resolve + "/resolve", { reason });
        toast("Alert resolved");
        refresh();
      } catch (e) { toast("Not resolved: " + ((e.body && (e.body.message || e.body.error)) || e.message)); }
    }));
  };

  const backendOnly = (title, what) =>
    '<div class="page-head"><div><h2>' + esc(title) + "</h2><p>" + esc(what) + "</p></div></div>" +
    '<div class="banner muted"><span class="pill muted">BACKEND REQUIRED</span>' +
    "<span>This build has no server. Run the API locally and this screen becomes live.</span></div>";

  /* The job queue (handoff Phase 3, item 1). The runner already computed
   * overdue and stalled counts; nobody could see them, so a stuck queue was
   * only ever inferred from work not happening. */
  VIEWS.queue = function () {
    if (!WS.hasApi()) return backendOnly("Job queue", "Scheduled sequence steps, reply polling and follow-ups.");
    const q = ws.queue;
    if (!q) return '<div class="page-head"><div><h2>Job queue</h2></div></div>' +
      (loadErr.queue ? failedLoad("queue", "Could not load the queue")
        : '<div class="card pad"><div class="loading"><div class="spin"></div>Loading the queue</div></div>');
    const s = q.stats || {}, by = s.byState || {};
    const jobs = q.data || [];
    const pill = (st) => '<span class="pill ' + ({ DONE: "good", DEAD: "bad", RUNNING: "warn", QUEUED: "muted" }[st] || "muted") +
      '">' + esc(st) + "</span>";
    const healthy = !s.overdue && !s.stalled && !(s.dead || []).length;
    return '<div class="page-head"><div><h2>Job queue</h2>' +
      "<p>Every scheduled step, reply poll and follow-up. Work survives a restart, runs once, and " +
      "gives up loudly. This is where you see it give up.</p></div>" +
      '<div class="head-actions"><button class="btn ghost" data-act="q-refresh">' + ico("refresh") + "Refresh</button></div></div>" +
      '<div class="card pad" style="margin-bottom:18px;border-left:2px solid ' + (healthy ? "var(--good)" : "var(--bad)") + '">' +
        '<div class="rowflex"><span class="pill ' + (healthy ? "good" : "bad") + '">' + (healthy ? "HEALTHY" : "NEEDS ATTENTION") +
        "</span><span>" + (healthy ? "Nothing overdue, stalled or given up." : [
          s.overdue ? num(s.overdue) + " overdue: no worker is draining the queue." : "",
          s.stalled ? num(s.stalled) + " stalled: a worker died mid-job." : "",
          (s.dead || []).length ? "Some jobs gave up. Fix the cause below before retrying." : "",
        ].filter(Boolean).join(" ")) +
        "</span></div></div>" +
      '<div class="stats">' +
        tile("Queued", num(by.QUEUED), "waiting for their time", true) +
        tile("Overdue", num(s.overdue), "due 5+ minutes ago") +
        tile("Stalled", num(s.stalled), "lease expired mid-job") +
        tile("Gave up", num(by.DEAD), "after bounded retries") +
      "</div>" +
      ((s.dead || []).length ? '<div class="sec"><span class="label">Gave up, by kind</span>' +
        '<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Kind</th><th>Count</th><th>Last error</th></tr></thead><tbody>' +
        s.dead.map((d) => '<tr><td data-l="KIND">' + esc(d.kind) + '</td><td data-l="COUNT">' + num(d.n) +
          '</td><td data-l="LAST ERROR"><div class="sub">' + esc(String(d.last_error || "").slice(0, 200)) + "</div></td></tr>").join("") +
        "</tbody></table></div></div>" : "") +
      '<div class="sec"><span class="label">Most recent 100 jobs</span>' +
        '<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Kind</th><th>State</th><th>Attempts</th><th>Runs at</th><th>Error</th><th></th></tr></thead><tbody>' +
        (jobs.length ? jobs.map((j) => "<tr>" +
          '<td data-l="KIND"><div class="prime">' + esc(j.kind) + '</div><div class="sub">' + esc(j.id) + "</div></td>" +
          '<td data-l="STATE">' + pill(j.state) + "</td>" +
          '<td data-l="ATTEMPTS">' + num(j.attempts) + (j.max_attempts ? " / " + num(j.max_attempts) : "") + "</td>" +
          '<td data-l="RUNS AT">' + (j.run_at ? esc(timeStr(j.run_at)) : "-") + "</td>" +
          '<td data-l="ERROR"><div class="sub">' + esc(String(j.error || "").slice(0, 140)) + "</div></td>" +
          '<td data-l="">' + (j.state === "DEAD"
            // Revive re-queues the job; a revived send step still goes through every gate check.
            ? '<button class="btn ghost sm" data-revive="' + esc(j.id) + '" title="Fix the cause first. A revived ' +
              'send step still goes through every gate check.">Retry</button>' : "") + "</td></tr>").join("")
          : '<tr><td colspan="6" style="color:var(--faint)">The queue is empty.</td></tr>') +
        "</tbody></table></div></div>";
  };

  WIRE.queue = function () {
    const refresh = async () => {
      if (!WS.hasApi()) return;
      try { ws.queue = await WS.api("GET", "/v1/jobs"); clearErr("queue"); }
      catch (e) { if (ws.queue) toast("Could not refresh the queue: " + e.message, { tone: "bad", mark: "fail" }); else loadErr.queue = e.message; }
      go("queue");
    };
    if (!ws.queue && !loadErr.queue && WS.hasApi()) refresh();
    wireRetry(() => { clearErr("queue"); go("queue"); });
    $$("[data-act='q-refresh']").forEach((b) => (b.onclick = refresh));
    $$("[data-revive]").forEach((b) => (b.onclick = async () => {
      try { await WS.api("POST", "/v1/jobs/" + b.dataset.revive + "/revive"); toast("Re-queued"); refresh(); }
      catch (e) { toast("Could not retry: " + e.message); }
    }));
  };

  /* Personal pages: the review queue for {{asset_link}}. Nothing here sends;
   * approving only makes a page viewable and lets the merge field resolve. */
  VIEWS.pages = function () {
    if (!WS.hasApi()) return backendOnly("Personal pages", "One reviewed page per prospect, linked from the email as {{asset_link}}.");
    const p = ws.pages;
    if (!p) return '<div class="page-head"><div><h2>Personal pages</h2></div></div>' +
      (loadErr.pages ? failedLoad("pages", "Could not load personal pages")
        : '<div class="card pad"><div class="loading"><div class="spin"></div>Loading pages</div></div>');
    const rows = p.data || [];
    const drafts = rows.filter((a) => a.status === "draft");
    const live = rows.filter((a) => a.status === "approved");
    const card = (a) => '<div class="card" style="margin-bottom:14px"><div class="card-h">' +
      '<span class="pill ' + ({ draft: "warn", approved: "good", revoked: "muted" }[a.status]) + '">' + esc(a.status.toUpperCase()) + "</span>" +
      '<h3 style="margin-left:8px">' + esc(a.headline) + "</h3><span class=\"grow\"></span>" +
      '<span style="font-size:var(--t-micro);color:var(--faint)">' + esc(a.contact_name || "") + " · " + esc(a.contact_email || "") +
      " · " + esc(a.brand_id || "") + "</span></div>" +
      '<div class="card-b">' +
        (a.ai_assisted ? '<div class="sub" style="margin-bottom:8px;color:var(--gold)">Drafted from AI research. ' +
          "Check every claim against what you actually know about this account.</div>" : "") +
        (a.status === "draft"
          ? '<input class="input" data-f="headline" data-id="' + esc(a.id) + '" value="' + esc(a.headline) + '" style="width:100%;margin-bottom:8px">' +
            '<textarea class="ta" data-f="brief" data-id="' + esc(a.id) + '" data-keep style="min-height:160px">' + esc(a.brief) + "</textarea>" +
            '<input class="input" data-f="video_url" data-id="' + esc(a.id) + '" value="' + esc(a.video_url || "") +
              '" placeholder="https://' + esc((p.video_hosts || [])[0] || "your-domain") + '/segment-video.mp4" style="width:100%;margin-top:8px">' +
            '<input class="input" data-f="calendar_url" data-id="' + esc(a.id) + '" value="' + esc(a.calendar_url || "") +
              '" placeholder="https://booking link (optional)" style="width:100%;margin-top:8px">'
          : '<div style="white-space:pre-wrap;font-size:13px;color:var(--muted);line-height:1.6">' + esc(a.brief) + "</div>" +
            (a.video_url ? '<div class="sub" style="margin-top:8px">Video: ' + esc(a.video_url) + "</div>" : "")) +
        '<div class="rowflex" style="margin-top:12px">' +
          (a.status === "draft"
            ? '<button class="btn ghost sm" data-pg-save="' + esc(a.id) + '">Save draft</button>' +
              '<button class="btn sm" data-pg-approve="' + esc(a.id) + '">' + ico("check") + "I have read this. Approve</button>"
            : a.status === "approved"
              ? '<span class="sub">Approved by ' + esc(a.approved_by || "?") + " · " + esc(a.approved_at ? timeStr(a.approved_at) : "") +
                " · page loads (upper bound, includes link scanners): " + num(a.page_loads_upper_bound) + "</span>"
              : '<span class="sub">Revoked: ' + esc(a.revoke_reason || "") + "</span>") +
          '<span class="grow"></span>' +
          (a.status !== "revoked" ? '<button class="btn ghost sm" data-pg-revoke="' + esc(a.id) + '">' + ico("trash") + "Withdraw</button>" : "") +
        "</div></div></div>";
    return '<div class="page-head"><div><h2>Personal pages</h2>' +
      "<p>One page per prospect, reached from a single link in a plain-text email. A page is shown " +
      "only after a named person approves it and only while the contact could still be emailed. A " +
      "template that uses {{asset_link}} will not send to anyone without an approved page.</p></div>" +
      '<div class="head-actions"><button class="btn ghost" data-act="pg-refresh">' + ico("refresh") + "Refresh</button></div></div>" +
      '<div class="card pad" style="margin-bottom:18px"><span class="label">Draft a page for a contact</span>' +
        '<div class="rowflex" style="margin-top:10px">' +
          '<input class="input" id="pg-contact" placeholder="contact id (ct_...)" style="flex:1">' +
          '<input class="input" id="pg-brand" value="' + esc(ws.activeBrand && ws.activeBrand !== "all" ? ws.activeBrand : "") + '" placeholder="brand id" style="width:160px">' +
          '<button class="btn" data-act="pg-draft">' + ico("agent") + "Draft from research</button>" +
        '</div><div class="sub" style="margin-top:8px">Uses the account\'s remembered research. ' +
        "Only contacts with a live consent basis for that brand can have a page.</div></div>" +
      '<div class="stats">' + tile("Awaiting review", num(drafts.length), "drafts", true) +
        tile("Live", num(live.length), "approved pages") + "</div>" +
      (rows.length ? rows.map(card).join("") : '<div class="card pad" style="color:var(--faint)">No pages yet.</div>');
  };

  WIRE.pages = function () {
    const refresh = async () => {
      if (!WS.hasApi()) return;
      try { ws.pages = await WS.api("GET", "/v1/assets"); clearErr("pages"); }
      catch (e) { if (ws.pages) toast("Could not refresh pages: " + e.message, { tone: "bad", mark: "fail" }); else loadErr.pages = e.message; }
      go("pages");
    };
    if (!ws.pages && !loadErr.pages && WS.hasApi()) refresh();
    wireRetry(() => { clearErr("pages"); go("pages"); });
    const fieldsFor = (aid) => {
      const f = {};
      $$("[data-id='" + aid + "'][data-f]").forEach((el) => (f[el.dataset.f] = el.value));
      return f;
    };
    const why = (e) => (e.body && (e.body.errors || [e.body.reason || e.body.error]).join("; ")) || e.message;
    $$("[data-act='pg-refresh']").forEach((b) => (b.onclick = refresh));
    $$("[data-act='pg-draft']").forEach((b) => (b.onclick = async () => {
      const contact_id = (($("#pg-contact") || {}).value || "").trim();
      const brand_id = (($("#pg-brand") || {}).value || "").trim();
      if (!contact_id || !brand_id) return toast("Enter a contact id and a brand id");
      try { await WS.api("POST", "/v1/assets", { contact_id, brand_id }); toast("Draft created. Review it below."); refresh(); }
      catch (e) { toast("Refused: " + why(e)); }
    }));
    $$("[data-pg-save]").forEach((b) => (b.onclick = async () => {
      try { await WS.api("POST", "/v1/assets/" + b.dataset.pgSave, fieldsFor(b.dataset.pgSave)); toast("Saved"); refresh(); }
      catch (e) { toast("Refused: " + why(e)); }
    }));
    $$("[data-pg-approve]").forEach((b) => (b.onclick = async () => {
      const reviewer = window.prompt("Your name, recorded as the reviewer of this page:");
      if (!reviewer) return;
      try {
        // Save first, so what is approved is exactly what is on screen.
        await WS.api("POST", "/v1/assets/" + b.dataset.pgApprove, fieldsFor(b.dataset.pgApprove));
        await WS.api("POST", "/v1/assets/" + b.dataset.pgApprove + "/approve", { reviewer });
        toast("Approved"); refresh();
      } catch (e) { toast("Refused: " + why(e)); }
    }));
    $$("[data-pg-revoke]").forEach((b) => (b.onclick = async () => {
      const reason = window.prompt("Why is this page being withdrawn?", "withdrawn by operator");
      if (reason === null) return;
      try { await WS.api("POST", "/v1/assets/" + b.dataset.pgRevoke + "/revoke", { reason }); toast("Withdrawn"); refresh(); }
      catch (e) { toast("Could not withdraw: " + e.message); }
    }));
  };

  /* An import report that names every rejected row. The feature whose absence
   * produces "I imported 5,000 contacts and 1,200 vanished". */
  function importReport(r) {
    if (r && r.error === "missing_required_columns") {
      return '<div class="login-err">Missing required columns: ' + esc((r.missing || []).join(", ")) +
        '</div><div style="font-size:12px;color:var(--muted);margin-top:8px">' + esc(r.message || "") + "</div>";
    }
    const reasons = Object.entries(r.rejectedByReason || {});
    return '<div class="stats" style="margin-bottom:12px">' +
      tile("Accepted", num(r.accepted), "with a live consent basis", true) +
      tile("Rejected", num(r.rejected), "nothing partial was written") +
      tile("New contacts", num(r.inserted), "inserted") +
      tile("Attached", num(r.attachedToExisting), "to existing records") +
      "</div>" +
      (r.verificationSkipped
        ? '<div style="font-size:12px;color:var(--warn);margin-bottom:10px">' +
          "Verification was skipped: no verifier is registered. This is reported, not assumed to have passed." +
          "</div>" : "") +
      (r.rejectedByReason && r.rejectedByReason.domain_cannot_receive_mail
        ? '<div style="font-size:12px;color:var(--muted);margin-bottom:10px;line-height:1.6;max-width:74ch">' +
          "<b>" + num(r.rejectedByReason.domain_cannot_receive_mail) + " row(s) rejected because the domain " +
          "has no MX record</b>, so it cannot receive mail at all. That is usually a typo in the domain, a " +
          "parked domain, or a reserved test domain. If DNS is unavailable here rather than the domain being " +
          "wrong, re-run with the deliverability check skipped." + "</div>" : "") +
      (reasons.length ? '<span class="label">Why rows were rejected</span>' +
        '<div class="bd" style="margin:8px 0 12px">' + reasons.map(([k, v]) =>
          '<div class="r"><span class="n">' + esc(k.replace(/_/g, " ")) +
          '</span><span class="t"><i style="width:' +
          Math.round((v / Math.max(1, r.rejected)) * 100) + '%"></i></span>' +
          '<span class="v">' + v + "</span></div>").join("") + "</div>" : "") +
      ((r.rejectedRows || []).length ? '<div class="tbl-wrap"><table class="tbl"><thead><tr>' +
        "<th>Line</th><th>Email</th><th>Reason</th><th>Detail</th></tr></thead><tbody>" +
        (r.rejectedRows || []).slice(0, 50).map((x) =>
          '<tr><td data-l="LINE" class="num">' + x.line + '</td><td data-l="EMAIL">' + esc(x.email || "") +
          '</td><td data-l="REASON">' + esc(x.reason) + '</td><td data-l="DETAIL">' +
          '<span style="font-size:var(--t-micro);color:var(--faint)">' + esc(String(x.detail || "").slice(0, 160)) +
          "</span></td></tr>").join("") + "</tbody></table></div>" +
        (r.rejectedTruncated ? '<div style="font-size:var(--t-micro);color:var(--faint);margin-top:6px">' +
          "First 500 shown.</div>" : "") : "");
  }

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

  // ------------------------------------------------------------- AGENT
  VIEWS.agent = function () {
    const b = brand();
    const p = b.profile;
    return '<div class="page-head"><div><h2>AI Agent</h2>' +
      "<p>What the agent understands about your business, the markets it selected, and how much control it has.</p></div>" +
      '<div class="head-actions"><button class="btn ghost" data-act="reanalyze">Re-analyze website</button>' +
      simButton(true) + "</div></div>" +

      '<div class="brandcard">' +
        '<div class="rowflex" style="justify-content:space-between;align-items:flex-start">' +
          "<div><h3>" + esc(b.name) + '</h3><div class="dom">' + esc(b.domain) + "</div></div>" +
          '<span class="pill ' + (b.fit === "Strong" ? "good" : b.fit === "Partial" ? "warn" : "muted") + '">' +
          esc(b.fit) + " fit</span></div>" +
        '<div class="note">' + esc(b.note || "") + "</div>" +
        (b.productLines ? '<div class="pl">' + b.productLines.map((x) =>
          '<div class="it"><div class="rowflex" style="justify-content:space-between">' +
          "<h4>" + esc(x.name) + '</h4><span class="pill ' + (x.motion === "outbound" ? "gold" : "muted") + '">' +
          esc(x.motion) + "</span></div><p>" + esc(x.what) + "<br><span style=\"color:var(--faint)\">Buyer: " +
          esc(x.buyers) + "</span></p></div>").join("") + "</div>" : "") +
        (b.buyerTypes ? '<div class="sec buyers" style="margin-top:16px;margin-bottom:0">' +
          '<span class="label">Who purchases, and how we reach them</span>' +
          b.buyerTypes.map((t) =>
            '<div class="row2"><div class="who">' + esc(t.who) +
            (t.product ? '<div style="font-size:var(--t-micro);color:var(--faint);font-weight:500">' + esc(t.product) + "</div>" : "") +
            '</div><div class="how">' + esc(t.buys) + '<div style="color:var(--faint);margin-top:3px">' + esc(t.reach) + "</div></div>" +
            '<span class="pill ' + (t.motion === "outbound" ? "gold" : "muted") + '">' + esc(t.motion) + "</span></div>").join("") +
          "</div>" : "") +
      "</div>" +

      '<div class="card pad" style="margin-bottom:16px">' +
        '<div class="rowflex" style="justify-content:space-between">' +
          "<div><div class=\"label\">Autonomy</div>" +
          '<div style="font-size:14px;margin-top:4px">Autopilot lets the agent prioritize campaigns, allocate volume and adjust budgets on its own.</div></div>' +
          '<label class="toggle"><input type="checkbox" id="autopilot" ' + (ws.autopilot ? "checked" : "") + '><span class="tr"></span>' +
          "<span>" + (ws.autopilot ? "On" : "Off") + "</span></label>" +
        "</div>" +
      "</div>" +

      '<div class="split">' +
        '<div class="card"><div class="card-h"><h3>AI understanding of your business</h3>' +
          '<span class="grow"></span><span class="pill gold">Editable</span></div><div class="card-b">' +
          '<div class="kv" style="margin-bottom:18px">' +
            kv("Website", p.website) + kv("Company", p.company) +
            kv("Industry", p.industry) + kv("Geography", p.geography) +
            kv("Product", p.product) + kv("Likely buyer", p.likelyBuyer) +
          "</div>" +
          '<div class="sec"><span class="label">Target customer</span><div style="font-size:13px;color:var(--muted)">' + esc(p.targetCustomer) + "</div></div>" +
          '<div class="sec"><span class="label">Pain points it will write about</span><div class="chips">' + p.painPoints.map((x) => '<span class="chip">' + esc(x) + "</span>").join("") + "</div></div>" +
          '<div class="sec"><span class="label">Use cases</span><div class="chips">' + p.useCases.map((x) => '<span class="chip">' + esc(x) + "</span>").join("") + "</div></div>" +
          '<div class="sec"><span class="label">Differentiators</span><div class="chips">' + p.differentiators.map((x) => '<span class="chip">' + esc(x) + "</span>").join("") + "</div></div>" +
        "</div></div>" +

        '<div class="card"><div class="card-h"><h3>Agent state</h3></div><div class="card-b">' +
          '<div class="feed">' + feedRows(9) +
          "</div></div></div>" +
      "</div>" +

      '<div class="card pad" style="margin-top:16px">' +
        '<div class="label" style="margin-bottom:8px">Describe who you are looking for</div>' +
        '<div style="font-size:12.5px;color:var(--muted);margin-bottom:10px">Plain language. It becomes a stored ICP for ' +
        esc(b.name) + ', and the criteria it extracts drive search.</div>' +
        '<div class="searchbar" style="margin-bottom:0"' + ico("agent") +
        '<input id="icpdesc" placeholder="e.g. youth hockey clubs in Ontario with more than 20 staff" />' +
        '<button class="btn" id="icpadd">Add ICP</button></div></div>' +

      '<div class="card" style="margin-top:16px"><div class="card-h"><h3>ICP hypotheses</h3>' +
        '<span class="grow"></span><span style="font-size:12px;color:var(--faint)">' + bIcps().filter((i) => i.approved).length + " of " + bIcps().length + " approved</span></div>" +
        '<div class="card-b stack">' +
          bIcps().map((i) =>
            '<div class="icp-card ' + (i.approved ? "on" : "") + '"><div>' +
              '<div class="rowflex"><h4>' + esc(i.name) + '</h4><span class="pill ' + (i.fit >= 85 ? "gold" : "muted") + '">Fit ' + i.fit + "</span></div>" +
              '<div class="why">' + esc(i.why) + "</div>" +
              '<div class="chips" style="margin-top:9px">' + i.buyers.map((b) => '<span class="chip">' + esc(b) + "</span>").join("") + "</div>" +
            "</div>" +
            '<div style="display:flex;flex-direction:column;gap:6px">' +
              '<button class="btn sm ' + (i.approved ? "ghost" : "") + '" data-icp="' + i.id + '">' + (i.approved ? ico("check", 14) + "Approved" : "Approve") + "</button>" +
              '<button class="btn ghost sm" data-icpsearch="' + i.id + '">Find companies</button>' +
            "</div></div>").join("") +
        "</div></div>";
  };
  function kv(k, v) { return '<div><div class="k">' + esc(k) + '</div><div class="v">' + esc(v) + "</div></div>"; }
  WIRE.agent = function () {
    $("#autopilot").onchange = (e) => { ws.autopilot = e.target.checked; save(); wt(function () { return WS.push.autopilot(ws.autopilot); }); audit("autopilot", ws.autopilot ? "enabled" : "disabled"); toast("Autopilot " + (ws.autopilot ? "on" : "off")); go("agent"); };
    const r = $("[data-act='run-agent']"); if (r) r.onclick = runAgentCycle;
    const ra = $("[data-act='reanalyze']"); if (ra) ra.onclick = () => {
      ws.activity.unshift({ state: "ANALYZING", text: "Re-analyzed " + brand().profile.website + " and refreshed the business profile.", at: Date.now() });
      save(); localOnlyToast("Website re-analyzed"); go("agent");
    };
    const ia = $("#icpadd"), idesc = $("#icpdesc");
    if (ia) {
      const addIcp = () => {
        const text = idesc.value.trim();
        if (!text) { toast("Describe the target first"); return; }
        const c = E.parseQuery(text);
        const b2 = brand();
        const icp = {
          id: "icp_" + Date.now().toString(36),
          name: text.length > 52 ? text.slice(0, 52) + "\u2026" : text,
          fit: Math.min(95, 62 + c.industries.length * 9 + (c.country ? 6 : 0) + (c.sizeMin || c.sizeMax ? 5 : 0)),
          industry: c.industries[0] || (b2.industries || [])[0] || null,
          country: c.country === "__EUROPE__" ? null : c.country,
          sizeMin: c.sizeMin, approved: true,
          why: "Added from your description. Parsed: " +
            ([c.industries.length ? "industry " + c.industries.join(", ") : "",
              c.country && c.country !== "__EUROPE__" ? "country " + c.country : "",
              c.sizeMin ? "min size " + c.sizeMin : "",
              c.sizeMax ? "max size " + c.sizeMax : "",
              c.seniority.length ? "seniority " + c.seniority.join(", ") : ""]
              .filter(Boolean).join(" \u00b7 ") || "no structured criteria, keywords only"),
          buyers: c.seniority.length ? c.seniority : ["Decision maker"],
        };
        b2.icps.push(icp);
        save(); audit("icp.created", b2.name + ": " + icp.name);
        localOnlyToast("ICP added to " + b2.name);
        go("agent");
      };
      ia.onclick = addIcp;
      idesc.addEventListener("keydown", (e) => { if (e.key === "Enter") addIcp(); });
    }

    $$("[data-icp]").forEach((b) => (b.onclick = () => {
      const i = bIcps().find((x) => x.id === b.dataset.icp);
      i.approved = !i.approved; save(); wt(function () { return WS.push.icp(i.id, i.approved); }); audit("icp." + (i.approved ? "approved" : "rejected"), i.name);
      localOnlyToast(i.name + (i.approved ? " approved" : " rejected")); go("agent");
    }));
    $$("[data-icpsearch]").forEach((b) => (b.onclick = () => {
      const i = bIcps().find((x) => x.id === b.dataset.icpsearch);
      const q = [i.industry, i.country ? "in " + i.country : "", i.sizeMin ? "over " + i.sizeMin + " employees" : ""].filter(Boolean).join(" ");
      state.company.query = q; state.company.results = null;
      go("companies"); setTimeout(() => runCompanySearch(q, i), 30);
    }));
  };

  // --------------------------------------------------------- COMPANIES
  VIEWS.companies = function () {
    const r = state.company.results;
    return '<div class="page-head"><div><h2>Company search</h2>' +
      "<p>Describe the accounts you want in plain language. The agent converts it into structured criteria.</p></div>" +
      (r ? '<div class="head-actions">' +
        '<button class="btn ghost" data-act="exp-co">' + ico("down") + 'Export CSV</button>' +
        '<button class="btn" data-act="add-camp">' + ico("plus") + 'Add selected to campaign</button></div>' : "") +
      "</div>" +
      '<div class="searchbar">' + ico("search") +
      '<input id="coq" value="' + esc(state.company.query) + '" placeholder="e.g. Canadian colleges with more than 200 employees that use Canvas LMS" />' +
      '<button class="btn" id="cogo">Search</button></div>' +
      (r ? "" : '<div class="examples">' + [
        "Ontario colleges with more than 200 employees",
        "EdTech companies in Canada that use HubSpot",
        "Corporate training teams over 500 employees hiring AI roles",
        "Recently funded EdTech companies",
        "Professional services firms in the UK under 100 employees",
      ].map((q) => '<button data-ex="' + esc(q) + '">' + esc(q) + "</button>").join("") + "</div>") +
      '<div id="cores">' + (r ? companyResults() : emptySearch("companies")) + "</div>";
  };
  function emptySearch(kind) {
    const noun = { companies: "company", people: "person" }[kind] || kind;
    return '<div class="empty"><div class="big">' + ico("search", 30) + '</div><b>Describe your ideal ' + noun + " profile</b>" +
      "<div>The agent parses geography, size, industry, technology and buying signals from plain language.</div></div>";
  }
  function companyResults() {
    const { results, criteria } = state.company;
    const sel = state.company.sel;
    return critBar(criteria, results.length, "companies") +
      (results.length ? '<div class="tbl-wrap"><table class="tbl"><thead><tr>' +
        '<th style="width:34px"></th><th>Company</th><th>Industry</th><th>Location</th><th class="right">Size</th>' +
        "<th>Signals</th><th class=\"right\">Contacts</th><th class='right'>Fit</th></tr></thead><tbody>" +
        results.slice(0, 60).map((c) =>
          '<tr data-co="' + c.id + '">' +
          '<td><input type="checkbox" class="checkbox" data-selco="' + c.id + '" ' + (sel.has(c.id) ? "checked" : "") + "></td>" +
          '<td><div class="prime">' + esc(c.name) + '</div><div class="sub">' + esc(c.domain) + "</div></td>" +
          '<td data-l="Industry">' + esc(c.industry) + '<div class="sub">' + esc(c.sub) + "</div></td>" +
          '<td data-l="Location">' + esc(c.city) + '<div class="sub">' + esc(c.country) + "</div></td>" +
          '<td class="right num" data-l="Staff">' + num(c.size) + "</td>" +
          '<td data-l="Signals">' + (c.signals.length ? '<span class="pill warn">' + esc(c.signals[0]) + "</span>" + (c.signals.length > 1 ? ' <span class="chip">+' + (c.signals.length - 1) + "</span>" : "") : '<span style="color:var(--faint)">—</span>') + "</td>" +
          '<td class="right num" data-l="Contacts">' + c.contactCount + "</td>" +
          '<td class="right" data-l="Fit"><span class="score ' + scoreCls(c._score) + '"><b>' + c._score + "</b><span>/100</span></span></td>" +
          "</tr>").join("") +
        "</tbody></table></div>" : '<div class="empty"><div class="big">' + ico("empty", 30) + '</div><b>No companies match</b><div>Loosen a constraint — size and geography are the usual culprits.</div></div>');
  }
  function critBar(c, n, kind) {
    const t = [];
    c.industries.forEach((i) => t.push(crit("industry", i)));
    if (c.country) t.push(crit("country", c.country));
    if (c.region) t.push(crit("region", c.region));
    if (c.city) t.push(crit("city", c.city));
    if (c.sizeMin != null && c.sizeMax != null) t.push(crit("size", c.sizeMin + "–" + c.sizeMax));
    else if (c.sizeMin != null) t.push(crit("size", "≥ " + c.sizeMin));
    else if (c.sizeMax != null) t.push(crit("size", "≤ " + c.sizeMax));
    c.tech.forEach((x) => t.push(crit("tech", x)));
    c.signals.forEach((x) => t.push(crit("signal", x)));
    c.seniority.forEach((x) => t.push(crit("seniority", x)));
    c.departments.forEach((x) => t.push(crit("dept", x)));
    if (c.funded) t.push(crit("funding", "raised"));
    return '<div class="criteria"><span class="label" style="margin-right:2px">AI parsed</span>' + (t.join("") || '<span class="chip">broad match</span>') +
      '<span class="grow"></span><span style="font-size:12.5px;color:var(--muted)"><b style="color:var(--white)">' + num(n) + "</b> " + kind + "</span></div>";
  }
  function crit(k, v) { return '<span class="crit"><i>' + esc(k) + "</i>" + esc(v) + "</span>"; }

  function runCompanySearch(q, icp) {
    state.company.query = q;
    $("#cores").innerHTML = '<div class="loading"><div class="spin"></div>Scanning the company graph…</div>';
    setTimeout(() => {
      const out = E.searchCompanies(q, { icp: icp || null });
      state.company.results = out.results; state.company.criteria = out.criteria; state.company.sel = new Set();
      go("companies");
    }, 480);
  }
  WIRE.companies = function () {
    const inp = $("#coq");
    const run = () => { const q = inp.value.trim(); if (q) runCompanySearch(q); };
    $("#cogo").onclick = run;
    inp.onkeydown = (e) => { if (e.key === "Enter") run(); };
    $$("[data-ex]").forEach((b) => (b.onclick = () => { inp.value = b.dataset.ex; run(); }));
    $$("[data-co]").forEach((tr) => (tr.onclick = (e) => { if (e.target.closest("input")) return; openCompany(tr.dataset.co); }));
    $$("[data-selco]").forEach((cb) => (cb.onclick = (e) => {
      e.stopPropagation();
      cb.checked ? state.company.sel.add(cb.dataset.selco) : state.company.sel.delete(cb.dataset.selco);
    }));
    const ex = $("[data-act='exp-co']");
    if (ex) ex.onclick = () => {
      const rows = [["Company", "Domain", "Industry", "Sub-industry", "City", "Country", "Employees", "Revenue", "Founded", "Technologies", "Signals", "Contacts", "Fit score", "Why"]];
      state.company.results.forEach((c) => rows.push([c.name, c.domain, c.industry, c.sub, c.city, c.country, c.size, c.revenue, c.founded, c.tech.join(" | "), c.signals.join(" | "), c.contactCount, c._score, c._reason]));
      exportCSV("drd-companies.csv", rows);
    };
    const ac = $("[data-act='add-camp']");
    if (ac) ac.onclick = () => addSelectedToCampaign();
  };

  function addSelectedToCampaign() {
    const ids = Array.from(state.company.sel);
    if (!ids.length) { toast("Select companies first"); return; }
    const target = camps().find((c) => c.status === "Draft") || camps()[0];
    let added = 0;
    ids.forEach((cid) => (D.peopleByCompany[cid] || []).slice(0, 2).forEach((p) => {
      if (!target.leadIds.includes(p.id)) { target.leadIds.push(p.id); added++; }
    }));
    save(); audit("campaign.leads_added", added + " leads → " + target.name);
    localOnlyToast("Added " + added + " leads to " + target.name);
  }

  // ------------------------------------------------------------ PEOPLE
  VIEWS.people = function () {
    const r = state.person.results;
    return '<div class="page-head"><div><h2>People search</h2>' +
      "<p>Find the decision-makers inside those accounts by role, seniority, function and geography.</p></div>" +
      (r ? '<div class="head-actions"><button class="btn ghost" data-act="exp-pe">' + ico("down") + 'Export CSV</button></div>' : "") + "</div>" +
      '<div class="searchbar">' + ico("search") +
      '<input id="peq" value="' + esc(state.person.query) + '" placeholder="e.g. VP Academic at Canadian colleges over 200 employees" />' +
      '<button class="btn" id="pego">Search</button></div>' +
      (r ? "" : '<div class="examples">' + [
        "Directors of teaching and learning at Ontario colleges",
        "Heads of L&D at companies over 500 employees",
        "CEOs at EdTech companies in Canada",
        "Managing partners at professional services firms",
      ].map((q) => '<button data-ex2="' + esc(q) + '">' + esc(q) + "</button>").join("") + "</div>") +
      '<div id="peres">' + (r ? peopleResults() : emptySearch("people")) + "</div>";
  };
  function peopleResults() {
    const { results, criteria } = state.person;
    return critBar(criteria, results.length, "people") +
      (results.length ? '<div class="tbl-wrap"><table class="tbl"><thead><tr>' +
        "<th>Person</th><th>Title</th><th>Company</th><th>Location</th><th>Email</th><th class='right'>Fit</th></tr></thead><tbody>" +
        results.slice(0, 60).map((p) =>
          '<tr data-pe="' + p.id + '">' +
          '<td><div class="prime">' + esc(p.name) + '</div><div class="sub">' + esc(p.seniority) + " · " + esc(p.department) + "</div></td>" +
          '<td data-l="Title">' + esc(p.title) + "</td>" +
          '<td data-l="Company"><div class="prime">' + esc(p.company.name) + '</div><div class="sub">' + num(p.company.size) + " emp · " + esc(p.company.industry) + "</div></td>" +
          '<td data-l="Location">' + esc(p.city) + '<div class="sub">' + esc(p.country) + "</div></td>" +
          '<td data-l="Email"><div style="font-size:12px">' + esc(p.email) + "</div>" +
          '<span class="pill ' + (p.emailStatus === "Verified" ? "good" : p.emailStatus === "Catch-all" ? "warn" : "muted") + '">' + esc(p.emailStatus) + "</span></td>" +
          '<td class="right" data-l="Fit"><span class="score ' + scoreCls(p._score) + '"><b>' + p._score + "</b><span>/100</span></span></td>" +
          "</tr>").join("") + "</tbody></table></div>"
        : '<div class="empty"><div class="big">' + ico("empty", 30) + '</div><b>No people match</b><div>Try a broader title or drop the seniority filter.</div></div>');
  }
  WIRE.people = function () {
    const inp = $("#peq");
    const run = () => {
      const q = inp.value.trim(); if (!q) return;
      state.person.query = q;
      $("#peres").innerHTML = '<div class="loading"><div class="spin"></div>Searching contact graph…</div>';
      setTimeout(() => {
        const out = E.searchPeople(q);
        state.person.results = out.results; state.person.criteria = out.criteria;
        go("people");
      }, 460);
    };
    $("#pego").onclick = run;
    inp.onkeydown = (e) => { if (e.key === "Enter") run(); };
    $$("[data-ex2]").forEach((b) => (b.onclick = () => { inp.value = b.dataset.ex2; run(); }));
    $$("[data-pe]").forEach((tr) => (tr.onclick = () => openPerson(tr.dataset.pe)));
    const ex = $("[data-act='exp-pe']");
    if (ex) ex.onclick = () => {
      const rows = [["Name", "Title", "Seniority", "Department", "Company", "Domain", "Industry", "Employees", "City", "Country", "Email", "Email status", "Phone", "LinkedIn", "Fit score"]];
      state.person.results.forEach((p) => rows.push([p.name, p.title, p.seniority, p.department, p.company.name, p.company.domain, p.company.industry, p.company.size, p.city, p.country, p.email, p.emailStatus, p.phone || "", "linkedin.com/" + p.linkedin, p._score]));
      exportCSV("drd-people.csv", rows);
    };
  };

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
    return '<div class="rowflex" style="justify-content:space-between;margin-bottom:14px">' +
      '<div><div class="thread-name">' + esc(p.name) + "</div>" +
      '<div style="font-size:12.5px;color:var(--muted)">' + esc(p.title) + " · " + esc(co.name) + "</div>" +
      '<div style="font-size:var(--t-micro);color:var(--faint)">' + esc(p.email) + (camp ? " · " + esc(camp.name) : "") + "</div></div>" +
      '<button class="btn ghost sm" data-open-co="' + co.id + '">View account</button></div>' +

      '<div class="card pad" style="margin-bottom:14px">' +
        '<div class="rowflex" style="justify-content:space-between;margin-bottom:10px">' +
          '<span class="label">Reply intelligence</span>' +
          '<span class="pill ' + m.color + '">' + esc(c.intent) + " · " + m.confidence + "% confidence</span></div>" +
        '<div style="font-size:12.5px;color:var(--muted);margin-bottom:10px">' + esc(m.rationale) + "</div>" +
        '<div class="label" style="margin-bottom:5px">Recommended action</div>' +
        '<div style="font-size:13px;color:var(--white)">' + esc(m.action) + "</div>" +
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

  // --------------------------------------------------------- HOT LEADS
  VIEWS.hot = function () {
    const hot = convos().filter((c) => c.hot).sort((a, b) => b.intentMeta.confidence - a.intentMeta.confidence);
    return '<div class="page-head"><div><h2>Hot leads</h2>' +
      "<p>Prospects who replied with meaningful interest, ranked by classifier confidence, with the next action for each.</p></div>" +
      '<div class="head-actions"><button class="btn ghost" data-act="exp-hot">' + ico("down") + 'Export CSV</button></div></div>' +
      (hot.length ? '<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Person</th><th>Company</th>' +
        "<th>Intent</th><th>Why it is hot</th><th>Recommended action</th><th>Meeting</th></tr></thead><tbody>" +
        hot.map((c) => {
          const p = E.personById(c.personId), co = E.companyById(c.companyId);
          const m = ws.meetings.find((x) => x.personId === c.personId);
          return '<tr data-hot="' + c.id + '">' +
            '<td><div class="prime">' + esc(p.name) + '</div><div class="sub">' + esc(p.title) + "</div></td>" +
            '<td><div class="prime">' + esc(co.name) + '</div><div class="sub">' + esc(co.industry) + " · " + num(co.size) + " emp</div></td>" +
            '<td><span class="pill good">' + esc(c.intent) + '</span><div class="sub">' + c.intentMeta.confidence + "% conf.</div></td>" +
            '<td style="max-width:280px">' + esc(lastText(c).slice(0, 110)) + "…</td>" +
            "<td>" + esc(c.intentMeta.action) + "</td>" +
            "<td>" + (m ? '<span class="pill good">' + esc(m.status) + "</span>" : '<span class="pill warn">Not booked</span>') + "</td>" +
            "</tr>";
        }).join("") + "</tbody></table></div>"
        : '<div class="empty"><div class="big">' + ico("hot", 30) + '</div><b>No hot leads yet</b><div>They appear here as soon as a reply classifies as interested, pricing or a meeting request.</div></div>');
  };
  WIRE.hot = function () {
    $$("[data-hot]").forEach((tr) => (tr.onclick = () => { state.inbox.active = tr.dataset.hot; state.inbox.filter = "All"; go("inbox"); }));
    const e = $("[data-act='exp-hot']");
    if (e) e.onclick = () => {
      const rows = [["Person", "Title", "Email", "Company", "Industry", "Employees", "Intent", "Confidence", "Recommended action", "Meeting status"]];
      convos().filter((c) => c.hot).forEach((c) => {
        const p = E.personById(c.personId), co = E.companyById(c.companyId);
        const m = ws.meetings.find((x) => x.personId === c.personId);
        rows.push([p.name, p.title, p.email, co.name, co.industry, co.size, c.intent, c.intentMeta.confidence + "%", c.intentMeta.action, m ? m.status : "Not booked"]);
      });
      exportCSV("drd-hot-leads.csv", rows);
    };
  };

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
      "<p>Everything the agent booked out of a reply, plus what it has already run.</p></div></div>" +
      '<div class="stats">' + tile("Upcoming", num(up.length), "confirmed + proposed", true) +
        tile("Completed", num(past.filter((m) => m.status === "Completed").length), "already run") +
        tile("Total booked", num(meets().length), "all time") + "</div>" +
      '<div class="card" style="margin-bottom:16px"><div class="card-h"><h3>Upcoming</h3></div>' +
        (up.length ? '<div class="tbl-wrap" style="border:none;border-radius:0"><table class="tbl"><thead><tr><th>Account</th><th>Contact</th><th>When</th><th>Campaign</th><th>Status</th></tr></thead><tbody>' + up.map(row).join("") + "</tbody></table></div>"
          : '<div class="card-b" style="color:var(--faint);font-size:13px">Nothing scheduled.</div>') + "</div>" +
      '<div class="card"><div class="card-h"><h3>Past</h3></div>' +
        (past.length ? '<div class="tbl-wrap" style="border:none;border-radius:0"><table class="tbl"><thead><tr><th>Account</th><th>Contact</th><th>When</th><th>Campaign</th><th>Status</th></tr></thead><tbody>' + past.map(row).join("") + "</tbody></table></div>"
          : '<div class="card-b" style="color:var(--faint);font-size:13px">No past meetings.</div>') + "</div>";
  };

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
        '<span style="font-size:12.5px;color:var(--muted)" class="num">' + num(c.used) + " / " + num(c.included) + " (" + pct + "%)</span></div>" +
        '<div class="plan"><div class="bar" style="height:8px"><i style="width:' + pct + '%"></i></div></div></div>' +
      '<div class="grid2">' + plans.map((p) =>
        '<div class="card pad" ' + (p.n === c.plan ? 'style="border-color:var(--gold-line)"' : "") + ">" +
        '<div class="rowflex" style="justify-content:space-between"><h3 style="font-size:15px;font-weight:700">' + esc(p.n) + "</h3>" +
        (p.n === c.plan ? '<span class="pill gold">Current</span>' : "") + "</div>" +
        '<div style="font-size:26px;font-weight:800;margin:8px 0 2px">' + esc(p.p) + '<span style="font-size:12px;color:var(--faint);font-weight:500">/mo</span></div>' +
        '<div style="font-size:12px;color:var(--muted);margin-bottom:12px">' + esc(p.inc) + " included</div>" +
        p.f.map((f) => '<div style="display:flex;gap:8px;font-size:12.5px;color:var(--muted);padding:3px 0"><span class="tick"></span>' + esc(f) + "</div>").join("") +
        "</div>").join("") + "</div>";
  };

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
        '<div class="card"><div class="card-h"><h3>Example — search and enroll</h3></div><div class="card-b">' +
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
            "<div><div style=\"font-size:13px;font-weight:600\">" + esc(k.name) + "</div>" +
            '<code class="k">' + esc(k.prefix) + "…</code></div>" +
            '<span style="font-size:var(--t-micro);color:var(--faint)">used ' + ago(k.lastUsed) + "</span></div>").join("") +
          '<button class="btn ghost sm" id="newkey">' + ico("plus") + 'Create key</button></div></div>' +
        '<div class="card"><div class="card-h"><h3>Webhooks</h3></div><div class="card-b stack">' +
          ws.webhooks.map((w) => '<div><div style="font-size:12px;word-break:break-all;color:var(--muted)">' + esc(w.url) + "</div>" +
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

  // ---------------------------------------------------------- SETTINGS
  VIEWS.settings = function () {
    return '<div class="page-head"><div><h2>Settings</h2><p>Sending posture, defaults and workspace controls.</p></div></div>' +
      '<div class="card pad" id="identity" tabindex="-1" style="margin-bottom:16px"><div class="loading"><div class="spin"></div>Loading sender identity</div></div>' +
      '<div class="split"><div class="stack">' +
        '<div class="card pad"><div class="label" style="margin-bottom:12px">Business profile</div>' +
          '<label class="field"><span>Website</span><input class="input" id="s_site" value="' + esc(brand().profile.website) + '"></label>' +
          '<label class="field"><span>Company</span><input class="input" id="s_co" value="' + esc(brand().profile.company) + '"></label>' +
          '<label class="field"><span>What you sell</span><textarea class="ta" id="s_prod" style="min-height:80px">' + esc(brand().profile.product) + "</textarea></label>" +
          '<button class="btn" id="s_save">Save profile</button></div>' +
        '<div class="card pad"><div class="label" style="margin-bottom:12px">Sending limits</div>' +
          '<label class="field"><span>Daily sends per mailbox</span><input class="input" id="s_limit" type="number" value="50"></label>' +
          '<label class="field"><span>Default tone</span><select class="select" id="s_tone">' +
            Object.keys(E.TONES).map((t) => '<option value="' + t + '">' + t[0].toUpperCase() + t.slice(1) + "</option>").join("") + "</select></label>" +
          '<label class="toggle" style="margin-top:6px"><input type="checkbox" checked><span class="tr"></span><span>Pause campaign automatically on bounce spike</span></label>' +
        "</div>" +
      "</div>" +
      '<div class="stack">' +
        '<div class="card pad"><div class="label" style="margin-bottom:10px">Workspace</div>' +
          '<div style="font-size:12.5px;color:var(--muted);margin-bottom:12px">Reset restores the seeded demo workspace: campaigns, conversations, meetings and suppression return to their original state. Your searches are unaffected.</div>' +
          '<button class="btn danger" id="s_reset">Hold to reset demo workspace</button></div>' +
        '<div class="card pad"><div class="label" style="margin-bottom:10px">Data sources</div>' +
          '<div style="font-size:12.5px;color:var(--muted);line-height:1.6">This build ships a seeded graph of <b style="color:var(--white)">' + num(D.companies.length) + " companies</b> and <b style=\"color:var(--white)\">" + num(D.people.length) + " contacts</b> so every module is demonstrable end to end. " +
          "The search, scoring, research and classification layers are real and provider-agnostic: point them at a licensed B2B data API and nothing above them changes.</div></div>" +
      "</div></div>";
  };
  /* Sender identity (CASL) as an inline-edit card (components.js), on the
   * existing GET/PATCH /v1/org. Each field saves on its own, validated and
   * audited by the server; the preview is the identity block every message's
   * footer carries. */
  async function mountIdentity() {
    const host = $("#identity");
    if (!host || !window.DRDUI) return;
    const fields = [
      { key: "legal_name", label: "Legal name", placeholder: "Dr. D Learning Inc.", hint: "The registered name of the business that sends." },
      { key: "mailing_address", label: "Mailing address", placeholder: "Street, city, province, postal code", hint: "A real address where mail is received." },
      { key: "contact_email", label: "Contact email", type: "email", placeholder: "hello@example.com", hint: "An email or a phone number is required." },
      { key: "contact_phone", label: "Contact phone", type: "tel", placeholder: "+1 416 555 0100" },
    ];
    const preview = (d) => {
      const lines = [d.legal_name, d.mailing_address, d.contact_email, d.contact_phone].filter(Boolean);
      const ok = d.legal_name && d.mailing_address && (d.contact_email || d.contact_phone);
      return '<div class="iecard-preview-h">' + (ok ? '<span class="pill good">COMPLETE</span>' : '<span class="pill bad">INCOMPLETE</span>') +
        "<span>How it appears in every email footer</span></div>" +
        '<pre class="iecard-footer">' + (lines.length ? esc(lines.join("\n")) : "Nothing set yet: sending stays blocked until it is.") + "</pre>";
    };
    const card = (data, disabled) => window.DRDUI.inlineEditCard(host, {
      title: "Sender identity", subtitle: "Required in every commercial message (CASL). Click a value to edit it.",
      fields, data, preview, disabled,
      onSave: async (key, value) => {
        try { return await WS.api("PATCH", "/v1/org", { [key]: value }); }
        catch (e) {
          const code = e.body && e.body.error;
          const plain = { contact_email_invalid: "That isn't a valid email address.", contact_phone_invalid: "A phone number needs digits." }[code];
          throw new Error(plain || (e.body && e.body.detail) || e.message);
        }
      },
    });
    host.classList.remove("pad");
    if (!WS.hasApi()) return card({}, "This browser-only demo has no server to save to. Run the app with npm run demo to edit the sender identity.");
    try { card(await WS.api("GET", "/v1/org")); }
    catch (e) { host.innerHTML = '<div class="login-err" role="alert" style="margin:16px">Could not load the sender identity: ' + esc(e.message) + "</div>"; }
  }
  WIRE.settings = function () {
    mountIdentity();
    $("#s_save").onclick = () => {
      brand().profile.website = $("#s_site").value; brand().profile.company = $("#s_co").value; brand().profile.product = $("#s_prod").value;
      save(); audit("profile.updated", brand().profile.company); localOnlyToast("Profile updated");
    };
    const rs = $("#s_reset");
    const doReset = () => { ws = WS.reset(); toast("Workspace reset to its seeded state"); go("overview"); };
    if (rs && window.DRDUI) window.DRDUI.holdButton(rs, {
      ms: 1100, hint: "Press and hold to reset the demo workspace to its seeded state.",
      onTap: () => toast("Press and hold to reset the demo workspace. Letting go early cancels."),
      onConfirm: doReset,
    });
    else if (rs) rs.onclick = () => { if (confirm("Reset the demo workspace to its seeded state?")) doReset(); };
  };

  // ============================================================ DRAWERS
  let drawerOpener = null;
  /* Plain definitions for the product's own words, shown on hover and focus. */
  const TERMS = {
    icp: "Ideal customer profile: the kind of organisation a campaign is aimed at, described by size, sector, location and buying signals.",
    fit: "How well a brand suits cold outbound email: Strong, Partial or Low. Roll-up means the portfolio view across every brand, not a pipeline of its own.",
    blocking: "A check that must pass before sending can be armed. Advisory checks warn but never block.",
    autopilot: "When on, replies the classifier marks safe may go without review. Replies held for review always wait for a person.",
    sample: "Generated contacts and data that ship with the demo. They can never be emailed, but every count includes them until they are purged.",
  };
  function applyTerms(root) { if (window.DRDUI && window.DRDUI.termTips && root) window.DRDUI.termTips(root, TERMS); }
  function openDrawer(html, footer) {
    // Keyboard users: move focus into the drawer and give it back on close
    // (UI audit: focus stayed behind the drawer and was lost on close).
    drawerOpener = document.activeElement;
    $("#drawer").innerHTML = html + (footer ? '<div class="drawer-f">' + footer + "</div>" : "");
    $("#drawer").classList.add("on"); $("#veil").classList.add("on");
    const x = $("#drawer .x"); if (x) { x.onclick = closeDrawer; x.focus(); }
    applyTerms($("#drawer"));
    // Its contents follow it in, staggered in CSS (styles.css, MOTION), so a
    // stalled script can never leave them invisible.
    $$("#drawer .drawer-h, #drawer .drawer-b > *, #drawer .drawer-f").slice(0, 10)
      .forEach((el, i) => { el.style.setProperty("--di", i); el.classList.add("d-in"); });
    if (window.DRDUI && window.DRDUI.edgeFade) { const b = $("#drawer .drawer-b"); if (b) { b.removeAttribute("data-fade"); window.DRDUI.edgeFade(b); } }
  }
  function closeDrawer() {
    const wasOpen = $("#drawer").classList.contains("on");
    $("#drawer").classList.remove("on"); $("#veil").classList.remove("on");
    if (wasOpen && drawerOpener && drawerOpener.focus) { try { drawerOpener.focus(); } catch (e) {} }
    drawerOpener = null;
  }

  function openCompany(id) {
    const co = E.companyById(id); if (!co) return;
    const scored = (state.company.results || []).find((c) => c.id === id);
    const sc = scored ? scored._breakdown : E.scoreCompany(co, E.parseQuery(""), null);
    const staff = D.peopleByCompany[co.id] || [];
    openDrawer(
      '<div class="drawer-h"><div><h3>' + esc(co.name) + "</h3>" +
        '<div class="sub">' + esc(co.sub) + " · " + esc(co.domain) + "</div></div>" +
        '<button class="x" aria-label="Close">×</button></div>' +
      '<div class="drawer-b">' +
        '<div class="rowflex" style="justify-content:space-between;margin-bottom:18px">' +
          '<span class="score ' + scoreCls(sc.total) + '"><b style="font-size:28px">' + sc.total + '</b><span>/100</span></span>' +
          '<span class="pill ' + (sc.total >= 82 ? "gold" : "muted") + '">' + esc(sc.band) + "</span></div>" +
        '<div class="sec"><span class="label">Score breakdown</span><div class="bd">' +
          bdRow("Company fit", sc.companyFit, 30) + bdRow("Buyer fit", sc.buyerFit, 20) +
          bdRow("Intent signal", sc.intent, 20) + bdRow("Timing", sc.timing, 10) +
          bdRow("Data confidence", sc.dataConfidence, 10) + bdRow("Personalization", sc.personalization, 10) +
        "</div></div>" +
        '<div class="sec"><span class="label">Firmographics</span><div class="kv">' +
          kv("Industry", co.industry) + kv("Headquarters", co.city + ", " + co.country) +
          kv("Employees", num(co.size)) + kv("Est. revenue", co.revenue) +
          kv("Founded", co.founded) + kv("Monthly traffic", num(co.traffic)) +
          (co.funding ? kv("Funding", co.funding.round + " " + co.funding.amount + " (" + co.funding.date + ")") : "") +
        "</div></div>" +
        (co.tech.length ? '<div class="sec"><span class="label">Technologies</span><div class="chips">' + co.tech.map((t) => '<span class="chip">' + esc(t) + "</span>").join("") + "</div></div>" : "") +
        (co.signals.length ? '<div class="sec"><span class="label">Buying signals</span><div class="chips">' + co.signals.map((s) => '<span class="pill warn">' + esc(s) + "</span>").join("") + "</div></div>" : "") +
        '<div class="sec"><span class="label">Decision makers (' + staff.length + ")</span>" +
          staff.map((p) => '<div class="rowflex" style="justify-content:space-between;padding:9px 0;border-top:1px solid var(--border-soft)">' +
            "<div><div style=\"font-size:13px;font-weight:600\">" + esc(p.name) + "</div>" +
            '<div style="font-size:12px;color:var(--muted)">' + esc(p.title) + "</div>" +
            '<div style="font-size:12px;color:var(--gold-bright)">' + esc(p.email) + "</div></div>" +
            '<div style="display:flex;flex-direction:column;gap:5px;align-items:flex-end">' +
            '<span class="pill ' + (p.verified ? "good" : "warn") + '">' + esc(p.emailStatus) + "</span>" +
            '<button class="btn ghost sm" data-draft="' + p.id + '">' + ico("agent") + 'Draft email</button></div></div>').join("") +
        "</div>" +
        '<div id="draftzone"></div>' +
      "</div>",
      '<button class="btn" data-research="' + co.id + '">' + ico("agent") + 'Deep research</button>' +
      '<button class="btn ghost" data-look="' + co.id + '">' + ico("similar") + 'Find lookalikes</button>' +
      '<button class="btn ghost" data-addco="' + co.id + '">' + ico("plus") + 'Add to campaign</button>'
    );
    $$("[data-draft]").forEach((b) => (b.onclick = () => {
      const p = E.personById(b.dataset.draft);
      const em = E.generateEmail(co, p, { tone: "consultative" });
      $("#draftzone").innerHTML = '<div class="card pad" style="margin-top:6px">' +
        '<div class="label" style="margin-bottom:8px">AI draft — ' + esc(p.name) + "</div>" +
        '<div style="font-size:12px;color:var(--faint);margin-bottom:4px">Subject</div>' +
        '<div style="font-size:13.5px;font-weight:600;margin-bottom:10px">' + esc(em.subject) + "</div>" +
        '<textarea class="ta">' + esc(em.body) + "</textarea>" +
        '<div style="font-size:var(--t-micro);color:var(--muted);margin-top:8px">Personalization: ' + esc(em.strength) + "</div></div>";
      $("#draftzone").scrollIntoView({ behavior: "smooth", block: "nearest" });
    }));
    $("[data-research]").onclick = () => openResearch(co.id);
    $("[data-look]").onclick = () => { closeDrawer(); state.company.query = "Companies like " + co.name;
      const r = E.lookalikes(co); state.company.results = r; state.company.criteria = E.parseQuery(co.industry);
      state.company.sel = new Set(); go("companies"); localOnlyToast("Found " + r.length + " sample lookalikes of " + co.name); };
    $("[data-addco]").onclick = () => { state.company.sel = new Set([co.id]); addSelectedToCampaign(); };
  }
  function bdRow(n, v, max) {
    return '<div class="r"><span class="n">' + esc(n) + '</span><span class="t"><i style="width:' + Math.round((v / max) * 100) + '%"></i></span>' +
      '<span class="v">' + v + "/" + max + "</span></div>";
  }

  function openResearch(coId) {
    const co = E.companyById(coId);
    const r = E.deepResearch(co);
    ws.research[coId] = { at: Date.now() };
    ws.credits.used += 4; save(); audit("research.generated", co.name);
    openDrawer(
      '<div class="drawer-h"><div><h3>Deep research — ' + esc(co.name) + "</h3>" +
        '<div class="sub">Generated ' + timeStr(r.generatedAt) + " · 4 credits</div></div><button class=\"x\" aria-label=\"Close\">×</button></div>" +
      '<div class="drawer-b">' +
        sec("Company overview", '<div style="font-size:13px;color:var(--muted);line-height:1.65">' + esc(r.overview) + "</div>") +
        sec("Buying signals", r.buyingSignals.map((b) => '<div class="rowflex" style="justify-content:space-between;padding:6px 0">' +
          '<span style="font-size:13px">' + esc(b.signal) + '</span><span class="pill ' + (b.weight === "Strong" ? "good" : b.weight === "Moderate" ? "warn" : "muted") + '">' + esc(b.weight) + "</span></div>").join("")) +
        sec("Likely pain points", '<div class="chips">' + r.painPoints.map((p) => '<span class="chip">' + esc(p) + "</span>").join("") + "</div>") +
        sec("Product fit", '<div style="font-size:13px;color:var(--muted);line-height:1.65">' + esc(r.productFit) + "</div>") +
        sec("Why now", '<div style="font-size:13px;color:var(--muted);line-height:1.65">' + esc(r.whyNow) + "</div>") +
        (r.competitors.length ? sec("Competitive context", '<div class="chips">' + r.competitors.map((c) => '<span class="chip">' + esc(c) + "</span>").join("") + "</div>") : "") +
        (r.technologies.length ? sec("Relevant technologies", '<div class="chips">' + r.technologies.map((c) => '<span class="chip">' + esc(c) + "</span>").join("") + "</div>") : "") +
        (r.decisionMaker ? sec("Primary decision maker", '<div style="font-size:13px">' + esc(r.decisionMaker.name) + " — " + esc(r.decisionMaker.title) +
          '<div style="color:var(--gold-bright);font-size:12.5px">' + esc(r.decisionMaker.email) + "</div></div>") : "") +
        sec("Personalization angles", r.angles.map((a) => '<div style="display:flex;gap:9px;font-size:12.5px;color:var(--muted);padding:4px 0"><span class="tick"></span><span>' + esc(a) + "</span></div>").join("")) +
        sec("Outreach recommendation", '<div style="font-size:13px;color:var(--white)">' + esc(r.recommendation) + "</div>") +
        sec("Sources", '<div class="chips">' + r.sources.map((s) => '<span class="chip">' + esc(s) + "</span>").join("") + "</div>") +
      "</div>",
      '<button class="btn ghost" data-back="' + co.id + '">← Back to account</button>'
    );
    $("[data-back]").onclick = () => openCompany(co.id);
    localOnlyToast("Sample research complete");
  }
  function sec(t, body) { return '<div class="sec"><span class="label">' + esc(t) + "</span>" + body + "</div>"; }

  function openPerson(id) {
    const p = E.personById(id); if (!p) return;
    const co = E.companyById(p.companyId);
    const em = E.generateEmail(co, p, { tone: "consultative" });
    openDrawer(
      '<div class="drawer-h"><div><h3>' + esc(p.name) + "</h3>" +
        '<div class="sub">' + esc(p.title) + " · " + esc(co.name) + "</div></div><button class=\"x\" aria-label=\"Close\">×</button></div>" +
      '<div class="drawer-b">' +
        '<div class="sec"><div class="kv">' +
          kv("Seniority", p.seniority) + kv("Department", p.department) +
          kv("Email", p.email) + kv("Email status", p.emailStatus) +
          kv("Phone", p.phone || "Not available") + kv("Location", p.city + ", " + p.country) +
          kv("LinkedIn", "linkedin.com/" + p.linkedin) + kv("Company size", num(co.size)) +
        "</div></div>" +
        sec("Account", '<div style="font-size:13px;color:var(--muted);line-height:1.6">' + esc(co.desc) + "</div>" +
          '<div class="chips" style="margin-top:8px">' + co.signals.map((s) => '<span class="pill warn">' + esc(s) + "</span>").join("") + "</div>") +
        sec("AI outreach draft", '<div style="font-size:12px;color:var(--faint);margin-bottom:4px">Subject</div>' +
          '<div style="font-size:13.5px;font-weight:600;margin-bottom:10px">' + esc(em.subject) + "</div>" +
          '<textarea class="ta" id="pdraft">' + esc(em.body) + "</textarea>" +
          '<div style="font-size:var(--t-micro);color:var(--muted);margin-top:8px">Strength: ' + esc(em.strength) + "</div>") +
      "</div>",
      '<button class="btn" data-openco2="' + co.id + '">View account</button>' +
      '<button class="btn ghost" data-copy="1">' + ico("copy") + 'Copy email</button>'
    );
    $("[data-openco2]").onclick = () => openCompany(co.id);
    $("[data-copy]").onclick = () => { const t = $("#pdraft").value; if (navigator.clipboard) navigator.clipboard.writeText(t).catch(() => {}); toast("Copied"); };
  }

  /* Stopped leads (Blocked / NeedsReview) for a campaign, live from the
   * server, each with a Resume button. Resume asks for a reason and, when an
   * earlier attempt is unclear, what the mailbox shows. The server re-applies
   * every check (Active, armed, consent, suppression) and the step still goes
   * through the send gate. */
  async function loadStoppedLeads(c) {
    const box = $("#stopped-leads"); if (!box) return;
    let rows = [];
    try {
      rows = ((await WS.api("GET", "/v1/leads?campaign_id=" + encodeURIComponent(c.id))).data || [])
        .filter((l) => l.status === "Blocked" || l.status === "NeedsReview");
    } catch (e) {
      box.innerHTML = '<span class="label">Stopped leads</span><div style="font-size:12px;color:var(--bad)">Could not load: ' + esc(e.message) + "</div>";
      return;
    }
    box.innerHTML = '<span class="label">Stopped leads (' + rows.length + ")</span>" + (rows.length ? rows.map((l) =>
      '<div class="rowflex" style="justify-content:space-between;padding:7px 0;border-top:1px solid var(--border-soft)">' +
        '<div><div style="font-size:12.5px;font-weight:600">' + esc(l.name || l.email) + "</div>" +
        '<div style="font-size:var(--t-micro);color:var(--faint)">' + esc(l.status) + " · " + esc(l.exit_reason || "no reason recorded") + "</div></div>" +
        '<button class="btn ghost sm" data-resume="' + esc(l.contact_id) + '" data-resume-status="' + esc(l.status) + '">Resume…</button></div>').join("")
      : '<div style="font-size:12px;color:var(--faint)">None. Every lead is running or finished.</div>');
    $$("[data-resume]").forEach((b) => b.addEventListener("click", async () => {
      const reason = window.prompt("Why is it safe to resume this lead? (recorded in the audit log)");
      if (reason == null) return;
      const body = { contact_ids: [b.dataset.resume], reason };
      if (b.dataset.resumeStatus === "NeedsReview") {
        const seen = window.prompt("The earlier attempt is unclear. Check the mailbox's Sent folder, then type delivered or not_delivered.");
        if (seen == null) return;
        body.prior_attempt = seen.trim();
      }
      try {
        const r = await WS.api("POST", "/v1/campaigns/" + encodeURIComponent(c.id) + "/resume", body);
        const res = (r.results || [])[0] || {};
        toast(res.ok ? "Resumed: " + String(res.decision).replace(/_/g, " ") : "Not resumed: " + (res.message || res.error));
        loadStoppedLeads(c);
      } catch (e) { toast("Not resumed: " + ((e.body && (e.body.message || e.body.error)) || e.message)); }
    }));
  }

  function openCampaign(id) {
    const c = ws.campaigns.find((x) => x.id === id); if (!c) return;
    const icp = allIcps().find((i) => i.id === c.icpId);
    const leads = c.leadIds.map((lid) => E.personById(lid)).filter(Boolean).slice(0, 12);
    openDrawer(
      '<div class="drawer-h"><div><h3>' + esc(c.name) + "</h3>" +
        '<div class="sub">' + esc(c.goal) + " · " + (icp ? esc(icp.name) : "—") + "</div></div><button class=\"x\" aria-label=\"Close\">×</button></div>" +
      '<div class="drawer-b">' +
        '<div class="stats" style="grid-template-columns:repeat(3,1fr);margin-bottom:18px">' +
          tile("Sent", num(c.sent), "") + tile("Replies", num(c.replies), c.sent ? (c.replies / c.sent * 100).toFixed(1) + "%" : "—") +
          tile("Meetings", num(c.meetings), "booked") + "</div>" +
        '<div class="sec"><span class="label">Controls</span>' +
          '<div class="rowflex" style="margin-bottom:10px">' +
            '<button class="btn ' + (c.status === "Active" ? "ghost" : "") + ' sm" data-toggle="' + c.id + '">' + (c.status === "Active" ? ico("pause", 14) + "Pause" : ico("play", 14) + "Start") + "</button>" +
            '<span class="pill ' + (c.status === "Active" ? "good" : c.status === "Paused" ? "warn" : "muted") + '">' + esc(c.status) + "</span></div>" +
          '<label class="toggle"><input type="checkbox" id="campauto" ' + (c.autopilot ? "checked" : "") + '><span class="tr"></span>' +
          "<span>Autopilot controls this campaign</span></label></div>" +
        '<div class="sec"><span class="label">Budget</span>' +
          '<div class="plan"><div class="row"><span>' + money(c.spend) + " spent</span><span>" + money(c.budget) + " cap</span></div>" +
          '<div class="bar"><i style="width:' + Math.min(100, Math.round((c.spend / c.budget) * 100)) + '%"></i></div></div></div>' +
        '<div class="sec"><span class="label">Sequence</span>' +
          c.sequence.map((s) => '<div class="rowflex" style="justify-content:space-between;padding:8px 0;border-top:1px solid var(--border-soft)">' +
            '<div><div style="font-size:13px;font-weight:600">Step ' + s.step + " · " + esc(s.label) + "</div>" +
            '<div style="font-size:var(--t-micro);color:var(--faint)">' + (s.day === 0 ? "Sent immediately" : "Day " + s.day) + "</div></div>" +
            '<span class="pill muted">' + (c.status === "Active" ? "Running" : "Idle") + "</span></div>").join("") + "</div>" +
        '<div class="sec"><span class="label">Leads (' + c.leadIds.length + ")</span>" +
          leads.map((p) => { const co = E.companyById(p.companyId);
            return '<div class="rowflex" style="justify-content:space-between;padding:7px 0;border-top:1px solid var(--border-soft)">' +
              "<div><div style=\"font-size:12.5px;font-weight:600\">" + esc(p.name) + "</div>" +
              '<div style="font-size:var(--t-micro);color:var(--faint)">' + esc(p.title) + " · " + esc(co.name) + "</div></div>" +
              '<span class="pill ' + (p.verified ? "good" : "muted") + '">' + esc(p.emailStatus) + "</span></div>"; }).join("") +
          (c.leadIds.length > 12 ? '<div style="font-size:12px;color:var(--faint);padding-top:8px">+ ' + (c.leadIds.length - 12) + " more</div>" : "") +
        "</div>" +
        (ws.backend ? '<div class="sec" id="stopped-leads"><span class="label">Stopped leads</span>' +
          '<div style="font-size:12px;color:var(--faint)">Loading…</div></div>' : "") +
      "</div>",
      '<button class="btn ghost" data-expcamp="' + c.id + '">' + ico("down") + 'Export leads</button>'
    );
    if (ws.backend) loadStoppedLeads(c);
    $("[data-toggle]").onclick = () => {
      c.status = c.status === "Active" ? "Paused" : "Active";
      save(); wt(function () { return WS.push.campaignStatus(c.id, c.status); });
      audit("campaign." + c.status.toLowerCase(), c.name);
      toast(c.name + " " + c.status.toLowerCase()); go("campaigns"); openCampaign(c.id);
    };
    $("#campauto").onchange = (e) => { c.autopilot = e.target.checked; save(); localOnlyToast("Autopilot " + (c.autopilot ? "on" : "off") + " for this campaign"); };
    $("[data-expcamp]").onclick = () => {
      const rows = [["Name", "Title", "Email", "Email status", "Company", "Domain", "Industry", "Employees", "City", "Country"]];
      c.leadIds.forEach((lid) => { const p = E.personById(lid); if (!p) return; const co = E.companyById(p.companyId);
        rows.push([p.name, p.title, p.email, p.emailStatus, co.name, co.domain, co.industry, co.size, co.city, co.country]); });
      exportCSV("drd-campaign-leads.csv", rows);
    };
  }

  // ============================================================== INIT
  /* One reading of the system's state, used by the top bar strip and by the
   * page notice so the two can never disagree. The tone is the worst thing
   * true right now: it is only ever "good" when sending is armed AND the
   * database holds no generated contacts. Nothing else earns green. */
  function systemState() {
    const g = ws.golive || null;
    const checks = (g && g.checks) || [];
    const blocking = checks.filter((c) => c.blocking);
    const s = {
      backend: !!ws.backend && !serverUnreachable,
      unreachable: serverUnreachable,
      known: !!g,
      armed: !!(g && g.armed),
      demo: (g && g.coverage && g.coverage.demoContacts) || 0,
      passing: blocking.filter((c) => c.status === "pass").length,
      total: blocking.length,
    };
    s.tone = s.unreachable || s.demo > 0 ? "bad"
      : !s.backend ? "muted"
      : s.armed ? "good" : "warn";
    return s;
  }
  function paintStatus() {
    const s = systemState();
    const strip = $("#sysstate");
    if (!strip) return;
    const mode = $("#modepill"), rest = $("#ssrest");
    if (strip.dataset.tone && strip.dataset.tone !== s.tone && !REDUCED_MOTION) {
      strip.classList.remove("ss-flash"); void strip.offsetWidth; strip.classList.add("ss-flash");
    }
    strip.dataset.tone = s.tone;
    mode.textContent = s.unreachable ? "Server unreachable" : s.backend ? "Partly sample" : "Local demo";
    const bits = [], words = [mode.textContent];
    const add = (cls, text) => { bits.push('<span class="' + cls + '">' + esc(text) + "</span>"); words.push(text); };
    if (s.backend) {
      add("ss-send", s.armed ? "Sending on" : "Sending off");
      if (s.known && s.total) add("ss-sub num", s.passing + "/" + s.total + " checks");
      if (s.demo) add("ss-sub num", num(s.demo) + " sample contacts");
    } else {
      add("ss-send", "Nothing can send");
    }
    rest.innerHTML = bits.join("");
    const said = words.join(", ") + ".";
    strip.title = s.unreachable
      ? "The server could not be loaded. Showing generated sample data; nothing is saved."
      : s.backend
      ? "Go live, campaigns, inbox replies, jobs, pages and suppressions are live. Some screens still show generated sample data. Open Go live for the full gate."
      : "Running on seeded data in this browser. Start the server for live mode.";
    strip.setAttribute("aria-label", said + (s.backend ? " Open Go live." : ""));
    strip.onclick = () => { if (WS.hasApi()) go("golive"); };
    strip.disabled = !WS.hasApi();
  }

  // The sign-in hero (techtext.js). One instance at a time: destroyed before
  // the screen is redrawn (a wrong password redraws it) and after sign-in, so
  // its animation loop never runs behind the app.
  let loginHero = null;
  function stopLoginHero() { if (loginHero) { loginHero.destroy(); loginHero = null; } }
  function renderLogin(message) {
    document.querySelector(".app").style.display = "none";
    stopLoginHero();
    let el = $("#loginscreen");
    if (!el) {
      el = document.createElement("div");
      el.id = "loginscreen";
      document.body.appendChild(el);
    }
    el.innerHTML =
      '<div class="login-wrap"><div class="login-hero" id="loginhero" aria-hidden="true"></div>' +
      '<form class="login-card" id="loginform">' +
        '<div class="login-brand"><span class="mono">DD</span></div>' +
        "<h1>Dr.&nbsp;D Lead Engineering System</h1>" +
        "<p>Sign in to reach the engine.</p>" +
        '<label class="field"><span>Password</span>' +
        '<input class="input" type="password" id="loginpw" autocomplete="current-password" autofocus></label>' +
        (message ? '<div class="login-err" role="alert">' + esc(message) + "</div>" : "") +
        '<button class="btn" type="submit" style="width:100%;justify-content:center">Sign in</button>' +
      "</form></div>";
    if (message) formFeedback(el.querySelector(".login-err"), false);
    if (window.TechText) {
      loginHero = window.TechText($("#loginhero"), {
        text: "Lead Engine", fontWeight: 600, fontSize: 150, reveal: "letter", dashLength: 4, dashGap: 2,
        specks: 15, clickKick: true, letterSpacing: -0.05, reach: 200, softness: 0.7, lineStyle: "dashed",
        strokeWidth: 1.5, speed: 1, bounce: 0.4, selection: true, labels: true, align: "center",
        draggable: true, sweep: true, color: "currentColor", accentColor: "var(--gold)",
      });
    }
    $("#loginform").onsubmit = async (e) => {
      e.preventDefault();
      const pw = $("#loginpw").value;
      try {
        await WS.auth.login(pw);
        stopLoginHero();
        el.remove();
        document.querySelector(".app").style.display = "";
        await boot();
      } catch (err) {
        renderLogin(err.status === 401 ? "That password is not right." : "Sign-in failed. Try again.");
      }
    };
  }

  // "Find..." command palette (components.js), mounted once. Its items are the
  // sidebar's own groups and screens, plus words people search by.
  let palette = null;
  // The engine tour (components.js featureTour). Opened from Overview or Find;
  // it never opens by itself.
  function startTour() {
    if (!window.DRDUI) return;
    const focusAfter = (view, id) => () => {
      go(view);
      if (id) setTimeout(() => { const el = document.getElementById(id); if (el) { el.scrollIntoView({ block: "start" }); el.focus({ preventScroll: true }); } }, 60);
    };
    window.DRDUI.featureTour({ steps: [
      { id: "gate", title: "Nothing sends until you arm it", icon: ico("shield", 44), badge: ico("check", 20),
        description: "Every message passes one gate: consent, suppression, daily caps and sender identity. Sending stays off until the Go live checks pass and you arm it.",
        learnMore: { label: "Show me Go live", action: focusAfter("golive") } },
      { id: "import", title: "Import contacts with consent", icon: ico("up", 44), badge: ico("list", 20),
        description: "Each contact needs a consent record: where the address was published, when, and why it fits. Rows without one are refused, each with its reason.",
        learnMore: { label: "Show me the import", action: focusAfter("golive", "gl-import") } },
      { id: "campaigns", title: "Campaigns run sequences", icon: ico("campaigns", 44), badge: ico("clock", 20),
        description: "Enrol contacts and each step goes through the gate on schedule, as a Gmail draft a person reviews before anything is sent.",
        learnMore: { label: "Show me campaigns", action: focusAfter("campaigns") } },
      { id: "inbox", title: "Replies sort themselves", icon: ico("inbox", 44), badge: ico("hot", 20),
        description: "Replies are classified by intent. Opt-outs suppress the address everywhere at once; interested replies are flagged as hot.",
        learnMore: { label: "Show me the inbox", action: focusAfter("inbox") } },
      { id: "find", title: "Find anything", icon: ico("search", 44), badge: "F",
        description: "Press F, or Ctrl+K, to jump to any screen by typing its name or what it does.",
        learnMore: { label: "Open Find", action: () => palette && palette.open() } },
    ] });
  }
  const FIND_WORDS = {
    golive: "readiness arm disarm gate clearance checks", data: "suppression unsubscribe opt-out import consent compliance",
    queue: "jobs runner retries dead", pages: "personal page asset brief", inbox: "replies conversations",
    hot: "interested leads", analytics: "charts funnel reply rate", campaigns: "sequence enrol leads",
  };
  function mountPalette() {
    if (palette || !window.DRDUI || !$("#cmdk")) return;
    palette = window.DRDUI.commandPalette({
      mount: $("#cmdk"), icon: ico("search", 16),
      items: () => {
        let group = "";
        return NAV.map((n) => {
          if (n.g) { group = n.g; return null; }
          return { id: n.id, title: n.t, section: group, icon: ico(n.ic, 16), keywords: FIND_WORDS[n.id] || "", action: () => go(n.id) };
        }).filter(Boolean).concat([
          { id: "tour", title: "Take the tour", section: "Help", icon: ico("guide", 16), keywords: "help guide onboarding how", action: startTour },
        ]).concat(THEMES.map((t) => ({ id: "theme-" + t.id, title: t.name + " theme", section: "Theme", icon: swatch(t),
          keywords: "theme look colour color palette layout present " + t.note, action: () => switchTheme(t.id, $("#themebtn")) })));
      },
    });
  }
  async function boot() {
    try {
      $("#page").innerHTML = '<div class="loading"><div class="spin"></div>Connecting to the engine\u2026</div>';
      ws = await WS.hydrate();
    } catch (e) {
      // A toast disappeared after 2.8 s and the app then looked live (UI-1).
      serverUnreachable = true;
      toast("Server unreachable. Showing sample data; nothing will be saved.");
    }
    // The gate's state is read before the first screen paints. It used to load
    // only when Go live was opened, so every other screen showed a green
    // "live" state with no word of sample data or disarmed sending until the
    // operator happened to visit it.
    if (!serverUnreachable && WS.hasApi()) {
      try { ws.golive = await WS.api("GET", "/v1/readiness"); } catch (e) { /* Go live retries and says why */ }
    }
    renderNav();
    paintStatus();
    mountPalette();
    go("overview");
    A({ targets: $$("#sysstate > *"), opacity: [0, 1], translateX: [-10, 0], delay: stagger(90, { start: 350 }), duration: 560, easing: "easeOutExpo" });
    bootRail();
    window.__drd = { ws, state, go, E, D, WS, openDrawer, closeDrawer, csvCell, openCampaign, liveChartCount: () => liveCharts.length };
  }

  async function init() {
    wireThemes();
    $("#veil").onclick = closeDrawer;
    const sv = $("#sheetveil");
    if (sv) sv.onclick = closeSheet;
    const sx = $("#sheetclose");
    if (sx) sx.onclick = closeSheet;
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") { closeDrawer(); closeSheet(); }
    });

    // Served by the API? Check the session, then hydrate from the database.
    // Opened straight off disk it falls back to the seeded local workspace.
    if (WS.hasApi()) {
      let me = null;
      try { me = await WS.auth.me(); } catch (e) {}
      if (me && me.login_required && !me.authenticated) return renderLogin("");
      return boot();
    }

    renderNav();
    paintStatus();
    mountPalette();
    go("overview");
    window.__drd = { ws, state, go, E, D, WS, openDrawer, closeDrawer, csvCell, openCampaign, liveChartCount: () => liveCharts.length };
  }
  document.addEventListener("DOMContentLoaded", init);
})();
