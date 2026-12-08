/* UI components for the vanilla client, after React designs the owner supplied.
 *
 * The originals are React + Tailwind + Motion; this client has no build step
 * and no React, so each is re-implemented here with the same behaviour and the
 * app's own tokens. Each is a function that mounts into a container and
 * returns a small handle. All honour prefers-reduced-motion, and use Anime.js
 * (vendor/anime.min.js) only when it is loaded.
 *
 *   DRDUI.commandPalette(opts)  "Find..." palette: press F or Cmd/Ctrl+K
 */
(function () {
  "use strict";
  const REDUCED = !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const animate = (opts) => { if (!REDUCED && window.anime) return window.anime(opts); if (opts.complete) opts.complete(); return null; };
  const typing = (el) => !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
  let uid = 0;

  /* ----------------------------------------------------------- command palette
   * opts.mount   element that holds the trigger button
   * opts.items() -> [{ id, title, section, icon (html), shortcut?, action() }]
   * opts.icon    html for the search glyph
   * Sections render in the order their first item appears. */
  function commandPalette(opts) {
    const id = "cmdk" + (++uid);
    let open = false, query = "", active = 0, items = [], filtered = [];
    const host = opts.mount;
    host.classList.add("cmdk-host");
    host.innerHTML =
      '<button type="button" class="cmdk-trigger" aria-haspopup="dialog" aria-expanded="false" aria-keyshortcuts="F Control+K Meta+K">' +
        opts.icon + '<span class="cmdk-trigger-text">Find…</span><kbd>F</kbd></button>';
    const trigger = host.querySelector(".cmdk-trigger");
    let backdrop = null, panel = null, input = null, list = null;

    function build() {
      backdrop = document.createElement("div");
      backdrop.className = "cmdk-backdrop";
      backdrop.addEventListener("click", close);
      panel = document.createElement("div");
      panel.className = "cmdk-panel";
      panel.setAttribute("role", "dialog");
      panel.setAttribute("aria-modal", "true");
      panel.setAttribute("aria-label", "Find a screen or action");
      panel.innerHTML =
        '<div class="cmdk-head">' + opts.icon +
          '<input class="cmdk-input" type="text" role="combobox" aria-expanded="true" aria-autocomplete="list" ' +
          'aria-controls="' + id + '-list" placeholder="Find…" autocomplete="off" spellcheck="false">' +
          '<kbd class="cmdk-esc">Esc</kbd></div>' +
        '<div class="cmdk-list" id="' + id + '-list" role="listbox" aria-label="Results"></div>';
      panel.addEventListener("click", (e) => e.stopPropagation());
      input = panel.querySelector(".cmdk-input");
      list = panel.querySelector(".cmdk-list");
      input.addEventListener("input", () => { query = input.value; active = 0; render(); });
      input.addEventListener("keydown", onInputKey);
      list.addEventListener("mousemove", (e) => {
        const o = e.target.closest("[data-i]");
        if (o && +o.dataset.i !== active) { active = +o.dataset.i; mark(); }
      });
      list.addEventListener("click", (e) => { const o = e.target.closest("[data-i]"); if (o) run(+o.dataset.i); });
    }

    function render() {
      const q = query.trim().toLowerCase();
      filtered = items.filter((it) => !q || it.title.toLowerCase().includes(q) || (it.keywords || "").toLowerCase().includes(q));
      if (!filtered.length) {
        list.innerHTML = '<div class="cmdk-empty">No results for “' + esc(query) + "”</div>";
        input.removeAttribute("aria-activedescendant");
        return;
      }
      const order = [], groups = {};
      filtered.forEach((it, i) => { if (!groups[it.section]) { groups[it.section] = []; order.push(it.section); } groups[it.section].push([it, i]); });
      list.innerHTML = order.map((s) =>
        '<div class="cmdk-section" role="group" aria-label="' + esc(s) + '"><div class="cmdk-section-title" aria-hidden="true">' + esc(s) + "</div>" +
        groups[s].map(([it, i]) =>
          '<div class="cmdk-option" role="option" id="' + id + "-o" + i + '" data-i="' + i + '" aria-selected="false">' +
            '<span class="cmdk-icon">' + (it.icon || "") + "</span>" +
            '<span class="cmdk-title">' + esc(it.title) + "</span>" +
            (it.shortcut ? '<kbd class="cmdk-kbd">' + esc(it.shortcut) + "</kbd>" : "") +
          "</div>").join("") + "</div>").join("");
      mark();
    }
    function mark() {
      list.querySelectorAll(".cmdk-option").forEach((o) => {
        const on = +o.dataset.i === active;
        o.classList.toggle("on", on);
        o.setAttribute("aria-selected", on ? "true" : "false");
        if (on) { input.setAttribute("aria-activedescendant", o.id); o.scrollIntoView({ block: "nearest" }); }
      });
    }
    function onInputKey(e) {
      if (!filtered.length) return;
      if (e.key === "ArrowDown") { e.preventDefault(); active = (active + 1) % filtered.length; mark(); }
      else if (e.key === "ArrowUp") { e.preventDefault(); active = (active - 1 + filtered.length) % filtered.length; mark(); }
      else if (e.key === "Enter") { e.preventDefault(); run(active); }
    }
    function run(i) {
      const it = filtered[i];
      if (!it) return;
      close(true);
      it.action();
    }

    function show() {
      if (open) return;
      if (!panel) build();
      open = true; query = ""; active = 0;
      items = (opts.items() || []).filter(Boolean);
      input.value = "";
      render();
      document.body.append(backdrop, panel);
      const r = trigger.getBoundingClientRect();
      // Grow out of the trigger: same top-left, as the original's shared
      // layout animation does; kept on screen on narrow viewports.
      const w = Math.min(400, window.innerWidth - 24);
      panel.style.width = w + "px";
      panel.style.top = Math.max(12, r.top - 8) + "px";
      panel.style.left = Math.max(12, Math.min(r.left - 8, window.innerWidth - w - 12)) + "px";
      trigger.setAttribute("aria-expanded", "true");
      animate({ targets: backdrop, opacity: [0, 1], duration: 150, easing: "easeOutQuad" });
      animate({ targets: panel, opacity: [0, 1], scale: [0.96, 1], translateY: [-4, 0], duration: 150, easing: "easeOutQuad" });
      setTimeout(() => input.focus(), 0);
    }
    function close(skipFocus) {
      if (!open) return;
      open = false;
      trigger.setAttribute("aria-expanded", "false");
      backdrop.remove(); panel.remove();
      if (skipFocus !== true) trigger.focus();
    }

    trigger.addEventListener("click", show);
    // Capture phase, as the original: Escape closes before anything else sees it.
    const onKey = (e) => {
      const k = (e.key || "").toLowerCase();
      if (!open && ((k === "f" && !e.metaKey && !e.ctrlKey && !e.altKey && !typing(document.activeElement)) ||
          (k === "k" && (e.metaKey || e.ctrlKey)))) {
        if (document.querySelector(".tour-backdrop, #drawer.open")) return;
        e.preventDefault(); show();
      } else if (open && e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); }
    };
    window.addEventListener("keydown", onKey, true);
    return { open: show, close, isOpen: () => open,
      destroy() { close(true); window.removeEventListener("keydown", onKey, true); host.innerHTML = ""; } };
  }

  window.DRDUI = Object.assign(window.DRDUI || {}, { commandPalette });
})();
