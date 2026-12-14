/* client/app/themes.js: page-finish constants and the theme switcher.
 * A part of /app.js, not a standalone script: the parts listed in
 * client/app/parts.json are joined in order into one function scope.
 * See docs/ARCHITECTURE.md. */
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

