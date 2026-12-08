/* UI components for the vanilla client, after React designs the owner supplied.
 *
 * The originals are React + Tailwind + Motion; this client has no build step
 * and no React, so each is re-implemented here with the same behaviour and the
 * app's own tokens. Each is a function that mounts into a container and
 * returns a small handle. All honour prefers-reduced-motion, and use Anime.js
 * (vendor/anime.min.js) only when it is loaded.
 *
 *   DRDUI.commandPalette(opts)  "Find..." palette: press F or Cmd/Ctrl+K
 *   DRDUI.fluidTabs(el, opts)   tabs with a sliding indicator
 *   DRDUI.filterDisclosure(el, opts)  a "Filter" button that opens into chips
 *   DRDUI.inlineEditCard(el, opts)    a details card edited one field at a time
 *   DRDUI.featureTour(opts)           a step-by-step tour in a dialog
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

  /* ----------------------------------------------------------- fluid tabs
   * opts: { key, label, tabs: [{ id, label, count? }], active, onChange(id) }
   * The app re-renders the page on every change, so the indicator remembers
   * where it was (per key) and slides from there to the new tab. */
  const lastTab = {};
  function fluidTabs(host, opts) {
    host.innerHTML = '<div class="ftabs" role="tablist" aria-label="' + esc(opts.label || "Tabs") + '">' +
      '<span class="ftabs-ind" aria-hidden="true"></span>' +
      opts.tabs.map((t) => '<button type="button" role="tab" class="ftabs-tab" data-id="' + esc(t.id) + '" aria-selected="' +
        (t.id === opts.active) + '" tabindex="' + (t.id === opts.active ? "0" : "-1") + '">' + esc(t.label) +
        (t.count != null ? '<span class="ftabs-count">' + esc(t.count) + "</span>" : "") + "</button>").join("") + "</div>";
    const bar = host.querySelector(".ftabs"), ind = host.querySelector(".ftabs-ind");
    const place = (btn, animated) => {
      ind.style.transition = animated && !REDUCED ? "" : "none";
      ind.style.width = btn.offsetWidth + "px";
      ind.style.transform = "translateX(" + btn.offsetLeft + "px)";
    };
    const cur = bar.querySelector('[aria-selected="true"]') || bar.querySelector(".ftabs-tab");
    const prev = lastTab[opts.key];
    if (prev && prev.id !== opts.active) {
      ind.style.transition = "none"; ind.style.width = prev.w + "px"; ind.style.transform = "translateX(" + prev.x + "px)";
      requestAnimationFrame(() => requestAnimationFrame(() => place(cur, true)));
    } else place(cur, false);
    lastTab[opts.key] = { id: opts.active, x: cur.offsetLeft, w: cur.offsetWidth };
    const pick = (btn) => {
      if (!btn || btn.dataset.id === opts.active) return;
      lastTab[opts.key] = { id: opts.active, x: cur.offsetLeft, w: cur.offsetWidth };
      opts.onChange(btn.dataset.id);
    };
    bar.addEventListener("click", (e) => pick(e.target.closest(".ftabs-tab")));
    bar.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
      const all = Array.from(bar.querySelectorAll(".ftabs-tab"));
      const i = all.indexOf(document.activeElement);
      if (i < 0) return;
      e.preventDefault();
      const next = all[(i + (e.key === "ArrowRight" ? 1 : all.length - 1)) % all.length];
      pick(next);
      // The page re-renders on change, so find the new tab in the live DOM,
      // not in this (now detached) host.
      const hostId = host.id;
      setTimeout(() => {
        const live = (hostId && document.getElementById(hostId)) || host;
        const n = live.querySelector('.ftabs-tab[data-id="' + next.dataset.id + '"]');
        if (n) n.focus();
      }, 0);
    });
    return { el: bar };
  }

  /* ----------------------------------------------------------- filter disclosure
   * opts: { key, label, items: [{ id, label, count, tone? }], selected: [ids], onChange(ids) }
   * A button that opens into toggle chips; stays open across re-renders. */
  const openState = {};
  function filterDisclosure(host, opts) {
    const sel = new Set(opts.selected || []);
    const open = !!openState[opts.key] || sel.size > 0;
    const pid = "fd" + (++uid);
    host.innerHTML = '<div class="fdisc' + (open ? " open" : "") + '">' +
      '<button type="button" class="fdisc-btn" aria-expanded="' + open + '" aria-controls="' + pid + '">' +
        '<span class="fdisc-caret" aria-hidden="true"></span>' + esc(opts.label) +
        (sel.size ? '<span class="fdisc-n">' + sel.size + "</span>" : "") + "</button>" +
      '<div class="fdisc-panel" id="' + pid + '" role="group" aria-label="' + esc(opts.label) + '"' + (open ? "" : " hidden") + ">" +
        opts.items.map((it) => '<button type="button" class="fdisc-chip' + (it.tone ? " t-" + esc(it.tone) : "") + '" data-id="' + esc(it.id) +
          '" aria-pressed="' + sel.has(it.id) + '"' + (it.count === 0 && !sel.has(it.id) ? " disabled" : "") + ">" +
          esc(it.label) + '<span class="fdisc-count">' + esc(it.count) + "</span></button>").join("") +
        (sel.size ? '<button type="button" class="fdisc-clear">Clear</button>' : "") +
      "</div></div>";
    const btn = host.querySelector(".fdisc-btn"), panel = host.querySelector(".fdisc-panel");
    btn.addEventListener("click", () => {
      openState[opts.key] = panel.hidden;
      panel.hidden = !panel.hidden;
      btn.setAttribute("aria-expanded", String(!panel.hidden));
      host.querySelector(".fdisc").classList.toggle("open", !panel.hidden);
      if (!panel.hidden) animate({ targets: panel.querySelectorAll(".fdisc-chip, .fdisc-clear"), opacity: [0, 1], translateY: [-4, 0],
        delay: window.anime ? window.anime.stagger(18) : 0, duration: 180, easing: "easeOutQuad" });
    });
    panel.addEventListener("click", (e) => {
      if (e.target.closest(".fdisc-clear")) { openState[opts.key] = true; opts.onChange([]); return; }
      const c = e.target.closest(".fdisc-chip");
      if (!c || c.disabled) return;
      sel.has(c.dataset.id) ? sel.delete(c.dataset.id) : sel.add(c.dataset.id);
      openState[opts.key] = true;
      opts.onChange(Array.from(sel));
    });
  }

  /* ----------------------------------------------------------- inline edit card
   * opts: { title, subtitle?, fields: [{ key, label, placeholder?, hint?, type? }], data,
   *         onSave(key, value) -> Promise<data>  (reject with an Error whose message is shown),
   *         preview?(data) -> html, disabled?: "reason" }
   * Click a value to edit it in place; Enter saves, Escape cancels. One field at
   * a time, so each save is one small, audited change. */
  function inlineEditCard(host, opts) {
    let data = Object.assign({}, opts.data), editing = null, saving = false, error = null, flash = null;
    function render() {
      host.innerHTML = '<div class="iecard">' +
        '<div class="iecard-head"><div><div class="iecard-title">' + esc(opts.title) + "</div>" +
          (opts.subtitle ? '<div class="iecard-sub">' + esc(opts.subtitle) + "</div>" : "") + "</div></div>" +
        (opts.disabled ? '<div class="iecard-note">' + esc(opts.disabled) + "</div>" : "") +
        '<dl class="iecard-rows">' + opts.fields.map((f) => {
          const v = data[f.key];
          if (editing === f.key) {
            return '<div class="iecard-row editing" data-key="' + esc(f.key) + '"><dt><label for="ie-' + esc(f.key) + '">' + esc(f.label) + "</label></dt><dd>" +
              '<input class="input iecard-input" id="ie-' + esc(f.key) + '" type="' + esc(f.type || "text") + '" value="' + esc(v || "") +
                '" placeholder="' + esc(f.placeholder || "") + '"' + (saving ? " disabled" : "") + ' autocomplete="off">' +
              '<div class="iecard-actions"><button type="button" class="btn sm iecard-save"' + (saving ? " disabled" : "") + ">" + (saving ? "Saving\u2026" : "Save") + "</button>" +
              '<button type="button" class="btn ghost sm iecard-cancel"' + (saving ? " disabled" : "") + ">Cancel</button>" +
              '<span class="iecard-keys">Enter to save \u00b7 Esc to cancel</span></div>' +
              (error ? '<div class="iecard-err" role="alert">' + esc(error) + "</div>" : "") +
              (f.hint ? '<div class="iecard-hint">' + esc(f.hint) + "</div>" : "") + "</dd></div>";
          }
          return '<div class="iecard-row' + (flash === f.key ? " saved" : "") + '" data-key="' + esc(f.key) + '"><dt>' + esc(f.label) + "</dt><dd>" +
            '<button type="button" class="iecard-value' + (v ? "" : " is-empty") + '"' + (opts.disabled ? " disabled" : "") +
              ' aria-label="Edit ' + esc(f.label) + (v ? ": " + esc(v) : ", not set") + '">' +
              (v ? esc(v) : "Not set") + '<span class="iecard-pen" aria-hidden="true">Edit</span></button></dd></div>';
        }).join("") + "</dl>" +
        (opts.preview ? '<div class="iecard-preview">' + opts.preview(data) + "</div>" : "") + "</div>";
      if (editing) {
        const input = host.querySelector(".iecard-input");
        if (input && !saving) {
          input.focus();
          // email and tel inputs do not support a selection range
          try { input.setSelectionRange(input.value.length, input.value.length); } catch (e) { /* not supported */ }
        }
        if (error) { const row = host.querySelector(".iecard-row.editing"); if (row) animate({ targets: row, translateX: [0, -5, 5, -2, 2, 0], duration: 240, easing: "easeInOutSine" }); }
      }
      if (flash) {
        const row = host.querySelector('.iecard-row[data-key="' + flash + '"]');
        if (row) animate({ targets: row, opacity: [0.4, 1], duration: 220, easing: "easeOutQuad" });
        flash = null;
      }
    }
    function start(key) { if (opts.disabled || saving) return; editing = key; error = null; render(); }
    function cancel() { const k = editing; editing = null; error = null; render(); focusValue(k); }
    function focusValue(k) { const b = k && host.querySelector('.iecard-row[data-key="' + k + '"] .iecard-value'); if (b) b.focus(); }
    function commit() {
      const input = host.querySelector(".iecard-input");
      if (!input || saving) return;
      const key = editing, value = input.value.trim();
      if (value === String(data[key] || "")) return cancel();
      saving = true; error = null; render();
      Promise.resolve(opts.onSave(key, value)).then((next) => {
        data = Object.assign(data, next || { [key]: value });
        saving = false; editing = null; flash = key; render(); focusValue(key);
      }).catch((e) => { saving = false; error = (e && e.message) || "Could not save."; render(); });
    }
    host.addEventListener("click", (e) => {
      const v = e.target.closest(".iecard-value"); if (v) return start(v.closest(".iecard-row").dataset.key);
      if (e.target.closest(".iecard-save")) return commit();
      if (e.target.closest(".iecard-cancel")) return cancel();
    });
    host.addEventListener("keydown", (e) => {
      if (!e.target.classList.contains("iecard-input")) return;
      if (e.key === "Enter") { e.preventDefault(); commit(); }
      else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); cancel(); }
    });
    render();
    return { data: () => Object.assign({}, data), edit: start };
  }

  /* ----------------------------------------------------------- feature tour
   * opts: { steps: [{ id, title, description, icon (html), badge? (html), learnMore?: { label, action() } }],
   *         onClose?() }
   * A modal dialog: arrows move between steps, Escape closes, Tab stays inside,
   * and focus returns to where it was. Never opens by itself. */
  function featureTour(opts) {
    const steps = opts.steps || [];
    if (!steps.length || document.querySelector(".tour-backdrop")) return null;
    const returnTo = document.activeElement;
    const tid = "tour" + (++uid);
    let i = 0;
    const backdrop = document.createElement("div");
    backdrop.className = "tour-backdrop";
    backdrop.innerHTML = '<div class="tour-card" role="dialog" aria-modal="true" aria-labelledby="' + tid + '-t" aria-describedby="' + tid + '-d">' +
      '<button type="button" class="tour-x" aria-label="Close the tour">\u00d7</button>' +
      '<div class="tour-body"></div>' +
      '<div class="tour-foot"><div class="tour-dots" aria-hidden="true">' + steps.map(() => "<i></i>").join("") + "</div>" +
        '<div class="tour-btns"><button type="button" class="btn ghost sm tour-back">Back</button>' +
        '<button type="button" class="btn sm tour-next">Next</button></div></div></div>';
    const card = backdrop.querySelector(".tour-card"), body = backdrop.querySelector(".tour-body");
    function paint(dir) {
      const s = steps[i];
      body.innerHTML =
        '<div class="tour-art" aria-hidden="true"><div class="tour-tile">' + (s.icon || "") + "</div>" +
          (s.badge ? '<div class="tour-badge">' + s.badge + "</div>" : "") + "</div>" +
        '<div class="tour-count">Step ' + (i + 1) + " of " + steps.length + "</div>" +
        '<h2 class="tour-title" id="' + tid + '-t">' + esc(s.title) + "</h2>" +
        '<p class="tour-desc" id="' + tid + '-d">' + esc(s.description) + "</p>" +
        (s.learnMore ? '<button type="button" class="tour-more">' + esc(s.learnMore.label) + " \u2192</button>" : "");
      backdrop.querySelectorAll(".tour-dots i").forEach((d, k) => d.classList.toggle("on", k === i));
      backdrop.querySelector(".tour-back").disabled = i === 0;
      backdrop.querySelector(".tour-next").textContent = i === steps.length - 1 ? "Done" : "Next";
      if (dir) animate({ targets: body, opacity: [0, 1], translateX: [dir * 14, 0], duration: 220, easing: "easeOutQuad" });
    }
    function go(d) { const n = i + d; if (n < 0) return; if (n >= steps.length) return close(); i = n; paint(d); }
    function close(then) {
      document.removeEventListener("keydown", onKey, true);
      backdrop.remove();
      if (opts.onClose) opts.onClose();
      if (typeof then === "function") then();
      else if (returnTo && returnTo.focus) returnTo.focus();
    }
    function onKey(e) {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); }
      else if (e.key === "ArrowRight") { e.preventDefault(); go(1); }
      else if (e.key === "ArrowLeft") { e.preventDefault(); go(-1); }
      else if (e.key === "Tab") {
        const f = Array.from(card.querySelectorAll("button:not([disabled])"));
        if (!f.length) return;
        const first = f[0], last = f[f.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    }
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop || e.target.closest(".tour-x")) return close();
      if (e.target.closest(".tour-next")) return go(1);
      if (e.target.closest(".tour-back")) return go(-1);
      if (e.target.closest(".tour-more")) { const s = steps[i]; return close(() => s.learnMore.action()); }
    });
    document.addEventListener("keydown", onKey, true);
    document.body.appendChild(backdrop);
    paint(0);
    animate({ targets: backdrop, opacity: [0, 1], duration: 160, easing: "easeOutQuad" });
    animate({ targets: card, opacity: [0, 1], translateY: [8, 0], duration: 200, easing: "easeOutQuad" });
    backdrop.querySelector(".tour-next").focus();
    return { close, step: () => i };
  }

  window.DRDUI = Object.assign(window.DRDUI || {}, { commandPalette, fluidTabs, filterDisclosure, inlineEditCard, featureTour });
})();
