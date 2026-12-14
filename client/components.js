/* UI components for the vanilla client, after React designs the owner supplied.
 *
 * The originals are React + Tailwind + Motion; this client has no build step
 * and no React, so each is re-implemented here with the same behaviour and the
 * app's own tokens. Each is a function that mounts into a container and
 * returns a small handle. All honour prefers-reduced-motion, and use Anime.js
 * (client/vendor/anime.min.js) only when it is loaded.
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
      animate({ targets: backdrop, opacity: [0, 1], duration: 220, easing: "easeOutQuad" });
      animate({ targets: panel, opacity: [0, 1], scale: [0.94, 1], translateY: [-10, 0], filter: ["blur(6px)", "blur(0px)"],
        duration: 360, easing: "easeOutExpo", complete: () => { panel.style.filter = ""; } });
      animate({ targets: Array.from(panel.querySelectorAll(".cmdk-option")).slice(0, 9), opacity: [0, 1], translateY: [6, 0],
        delay: window.anime ? window.anime.stagger(22, { start: 90 }) : 0, duration: 320, easing: "easeOutExpo" });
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
    // Save status (KokonutUI save-status pill): the last outcome stays visible
    // in the card head, so a save is confirmed after the flash has gone.
    let saved = null; // { state: "saving" | "saved" | "error", at, label }
    const statusPill = () => !saved ? "" :
      '<span class="save-pill s-' + saved.state + '" role="status">' +
        statusMark(saved.state === "saving" ? "running" : saved.state === "saved" ? "pass" : "fail") +
        "<span>" + (saved.state === "saving" ? "Saving\u2026" : saved.state === "saved"
          ? "Saved " + esc(saved.label) + " \u00b7 " + new Date(saved.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
          : "Not saved") + "</span></span>";
    function render() {
      host.innerHTML = '<div class="iecard">' +
        '<div class="iecard-head"><div><div class="iecard-title">' + esc(opts.title) + "</div>" +
          (opts.subtitle ? '<div class="iecard-sub">' + esc(opts.subtitle) + "</div>" : "") + "</div>" + statusPill() + "</div>" +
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
      const label = (opts.fields.find((f) => f.key === key) || {}).label || key;
      saving = true; error = null; saved = { state: "saving" }; render();
      Promise.resolve(opts.onSave(key, value)).then((next) => {
        data = Object.assign(data, next || { [key]: value });
        saved = { state: "saved", at: Date.now(), label: label.toLowerCase() };
        saving = false; editing = null; flash = key; render(); focusValue(key);
      }).catch((e) => { saving = false; saved = { state: "error" }; error = (e && e.message) || "Could not save."; render(); });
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
      drawIn(body.querySelector(".tour-tile svg"));
      if (dir) animate({ targets: Array.from(body.children), opacity: [0, 1], translateX: [dir * 28, 0],
        delay: window.anime ? window.anime.stagger(40) : 0, duration: 420, easing: "easeOutExpo" });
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
    animate({ targets: backdrop, opacity: [0, 1], duration: 240, easing: "easeOutQuad" });
    animate({ targets: card, opacity: [0, 1], translateY: [18, 0], scale: [0.95, 1], filter: ["blur(8px)", "blur(0px)"],
      duration: 480, easing: "easeOutExpo", complete: () => { card.style.filter = ""; } });
    backdrop.querySelector(".tour-next").focus();
    return { close, step: () => i };
  }

  /* ============================================================ batch 2
   * Rebuilt from React Bits and KokonutUI designs (both React + Tailwind +
   * Motion; this client has neither), each in vanilla JS on the app's tokens
   * and each placed where it does a job. See docs/DECISIONS.md, ADR-016.
   *
   *   DRDUI.statusMark(state, label?)  pass / fail / unverified / running glyph   (React Bits Status Mark)
   *   DRDUI.holdButton(btn, opts)      press-and-hold to confirm                   (React Bits Hold Button)
   *   DRDUI.toaster(host)              toasts with a fuse, pause, dismiss, swipe   (React Bits Swipe Toast)
   *     .promise(p, msgs)              one toast that follows a task to its end    (KokonutUI promise toast)
   *   DRDUI.inlineAlert(opts)          an in-place failure with a Retry button     (KokonutUI inline alert)
   *   DRDUI.termTips(root, terms)      definitions on hover and focus              (React Bits Warm Tooltip)
   *   DRDUI.listNav(opts)              j/k and arrow keys through a list, gliding  (React Bits Animated List)
   *   DRDUI.edgeFade(el)               fades a scroll edge while more is below     (React Bits Gradual Blur)
   */

  /* ----------------------------------------------------------- status mark
   * A shape for each state, so a status never depends on colour alone. */
  const MARK = {
    pass: '<circle cx="8" cy="8" r="6.5"/><path d="M5 8.2l2 2 4-4.4"/>',
    fail: '<circle cx="8" cy="8" r="6.5"/><path d="M5.6 5.6l4.8 4.8M10.4 5.6l-4.8 4.8"/>',
    unverified: '<circle cx="8" cy="8" r="6.5" stroke-dasharray="2.4 2.2"/><path d="M8 5v3.4"/><path d="M8 10.9v.1"/>',
    running: '<circle cx="8" cy="8" r="6.5" opacity=".28"/><path d="M8 1.5a6.5 6.5 0 0 1 6.5 6.5"/>',
  };
  function statusMark(state, label) {
    const s = MARK[state] ? state : "unverified";
    return '<svg class="smark smark-' + s + '" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" ' +
      'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" ' +
      (label ? 'role="img" aria-label="' + esc(label) + '"' : 'aria-hidden="true"') + ">" + MARK[s] + "</svg>";
  }

  /* ----------------------------------------------------------- hold button
   * opts: { ms (default 1100), onConfirm(), hint? }
   * Enhances an existing <button>. The action runs only after a sustained press
   * (pointer, or Space/Enter held), with a fill that shows how long is left; a
   * release before the end cancels. For actions that are permanent or that let
   * mail leave. A plain click does nothing but say how it works. */
  function holdButton(btn, opts) {
    if (!btn || btn.dataset.hold) return null;
    const ms = opts.ms || 1100;
    btn.dataset.hold = "1";
    btn.classList.add("hold");
    const fill = document.createElement("span");
    fill.className = "hold-fill"; fill.setAttribute("aria-hidden", "true");
    btn.prepend(fill);
    const hintId = "hold" + (++uid);
    const hint = document.createElement("span");
    hint.id = hintId; hint.className = "sr-only";
    hint.textContent = opts.hint || "Press and hold to confirm.";
    btn.appendChild(hint);
    btn.setAttribute("aria-describedby", ((btn.getAttribute("aria-describedby") || "") + " " + hintId).trim());
    btn.title = btn.title || "Press and hold to confirm";
    let timer = null, done = false;
    function start(e) {
      if (btn.disabled || timer) return;
      if (e && e.type === "pointerdown") { if (e.button !== 0) return; try { btn.setPointerCapture(e.pointerId); } catch (x) { /* not capturable */ } }
      done = false;
      btn.classList.add("holding");
      fill.style.transition = "transform " + ms + "ms linear";
      fill.style.transform = "scaleX(1)";
      timer = setTimeout(() => {
        timer = null; done = true;
        btn.classList.remove("holding"); btn.classList.add("held");
        setTimeout(() => { btn.classList.remove("held"); reset(); }, 500);
        opts.onConfirm();
      }, ms);
    }
    function reset() { fill.style.transition = "transform 180ms ease-out"; fill.style.transform = "scaleX(0)"; }
    function cancel() {
      if (!timer) return;
      clearTimeout(timer); timer = null;
      btn.classList.remove("holding"); reset();
    }
    btn.addEventListener("pointerdown", start);
    ["pointerup", "pointercancel", "pointerleave", "blur"].forEach((ev) => btn.addEventListener(ev, cancel));
    btn.addEventListener("keydown", (e) => {
      if ((e.key === " " || e.key === "Enter") && !e.repeat) { e.preventDefault(); start(e); }
      else if (e.key === " " || e.key === "Enter") e.preventDefault();
    });
    btn.addEventListener("keyup", (e) => { if (e.key === " " || e.key === "Enter") cancel(); });
    // A click that was not a completed hold teaches the gesture instead of acting.
    btn.addEventListener("click", (e) => {
      e.preventDefault(); e.stopImmediatePropagation();
      if (!done && opts.onTap) opts.onTap();
      done = false;
    }, true);
    return { cancel };
  }

  /* ----------------------------------------------------------- toaster
   * toaster(host) -> { show(msg, { tone?, ms? }) -> handle, promise(p, msgs) }
   * Each toast carries a fuse that burns down to its dismissal. Hover or focus
   * pauses it; the close button or a sideways swipe dismisses it. A promise
   * toast shows a running mark and a stopwatch, then becomes the result. */
  function toaster(host) {
    const DEFAULT_MS = 4200;
    function show(msg, o) {
      o = o || {};
      const t = document.createElement("div");
      t.className = "toast" + (o.tone ? " t-" + o.tone : "");
      t.innerHTML = '<span class="toast-mark">' + (o.mark ? statusMark(o.mark) : '<span class="d"></span>') + "</span>" +
        '<span class="toast-msg">' + esc(msg) + "</span>" +
        '<span class="toast-time num" aria-hidden="true"></span>' +
        '<button type="button" class="toast-x" aria-label="Dismiss">' +
          '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M2.5 2.5l7 7M9.5 2.5l-7 7"/></svg></button>' +
        '<span class="toast-fuse" aria-hidden="true"></span>';
      host.appendChild(t);
      const fuse = t.querySelector(".toast-fuse");
      let left = o.ms == null ? DEFAULT_MS : o.ms, started = 0, timer = null, gone = false;
      function arm() {
        if (gone || left === Infinity) return;
        started = performance.now();
        fuse.style.transition = "transform " + left + "ms linear";
        requestAnimationFrame(() => { fuse.style.transform = "scaleX(0)"; });
        timer = setTimeout(dismiss, left);
      }
      function pause() {
        if (!timer) return;
        clearTimeout(timer); timer = null;
        left = Math.max(400, left - (performance.now() - started));
        const k = getComputedStyle(fuse).transform;
        fuse.style.transition = "none"; fuse.style.transform = k === "none" ? "scaleX(1)" : k;
      }
      function dismiss() {
        if (gone) return; gone = true; clearTimeout(timer);
        t.classList.add("out");
        setTimeout(() => t.remove(), REDUCED ? 0 : 200);
      }
      t.addEventListener("mouseenter", pause); t.addEventListener("mouseleave", arm);
      t.addEventListener("focusin", pause); t.addEventListener("focusout", arm);
      t.querySelector(".toast-x").addEventListener("click", dismiss);
      // Swipe sideways to dismiss (touch and mouse).
      let x0 = null;
      t.addEventListener("pointerdown", (e) => { if (e.target.closest(".toast-x")) return; x0 = e.clientX; t.style.transition = "none"; });
      t.addEventListener("pointermove", (e) => { if (x0 == null) return; const dx = e.clientX - x0; t.style.transform = "translateX(" + dx + "px)"; t.style.opacity = String(Math.max(0.2, 1 - Math.abs(dx) / 160)); });
      const end = (e) => {
        if (x0 == null) return; const dx = e.clientX - x0; x0 = null;
        t.style.transition = ""; if (Math.abs(dx) > 70) return dismiss();
        t.style.transform = ""; t.style.opacity = "";
      };
      t.addEventListener("pointerup", end); t.addEventListener("pointercancel", end);
      arm();
      return {
        el: t, dismiss,
        update(msg2, o2) {
          o2 = o2 || {};
          t.querySelector(".toast-msg").textContent = msg2;
          t.className = "toast" + (o2.tone ? " t-" + o2.tone : "");
          if (o2.mark) t.querySelector(".toast-mark").innerHTML = statusMark(o2.mark);
          clearTimeout(timer); timer = null;
          left = o2.ms == null ? DEFAULT_MS : o2.ms;
          fuse.style.transition = "none"; fuse.style.transform = "scaleX(1)";
          requestAnimationFrame(arm);
        },
      };
    }
    function promise(p, msgs) {
      const h = show(msgs.loading, { mark: "running", ms: Infinity });
      h.el.classList.add("working");
      const clock = h.el.querySelector(".toast-time"), t0 = performance.now();
      const tick = setInterval(() => { clock.textContent = ((performance.now() - t0) / 1000).toFixed(1) + "s"; }, 100);
      return Promise.resolve(p).then((v) => {
        clearInterval(tick); h.el.classList.remove("working");
        h.update(typeof msgs.success === "function" ? msgs.success(v) : msgs.success, { mark: "pass", tone: "good" });
        return v;
      }, (e) => {
        clearInterval(tick); h.el.classList.remove("working");
        h.update(typeof msgs.error === "function" ? msgs.error(e) : msgs.error, { mark: "fail", tone: "bad", ms: 7000 });
        throw e;
      });
    }
    return { show, promise };
  }

  /* ----------------------------------------------------------- inline alert
   * opts: { title, detail?, retryLabel? } -> html. Wire with [data-retry].
   * A failed load says so where the content should be, with the way back. */
  function inlineAlert(opts) {
    return '<div class="ialert" role="alert">' + statusMark("fail") +
      '<div class="ialert-t"><b>' + esc(opts.title) + "</b>" + (opts.detail ? "<span>" + esc(opts.detail) + "</span>" : "") + "</div>" +
      '<button type="button" class="btn ghost sm" data-retry>' + esc(opts.retryLabel || "Try again") + "</button></div>";
  }

  /* ----------------------------------------------------------- term tips
   * termTips(root, { key: "definition" }): every [data-term="key"] inside root
   * becomes a focusable term with a dotted underline whose definition shows on
   * hover and on keyboard focus, and hides on Escape. One tip element, reused. */
  let tipEl = null, tipFor = null;
  function hideTip() { if (tipEl) tipEl.hidden = true; if (tipFor) tipFor.removeAttribute("aria-describedby"); tipFor = null; }
  function showTip(el, text) {
    if (!tipEl) {
      tipEl = document.createElement("div");
      tipEl.className = "tip"; tipEl.id = "drd-tip"; tipEl.setAttribute("role", "tooltip"); tipEl.hidden = true;
      document.body.appendChild(tipEl);
      document.addEventListener("keydown", (e) => { if (e.key === "Escape" && tipFor) hideTip(); });
      window.addEventListener("scroll", hideTip, true);
    }
    tipEl.textContent = text; tipEl.hidden = false; tipFor = el;
    el.setAttribute("aria-describedby", "drd-tip");
    const r = el.getBoundingClientRect(), w = tipEl.offsetWidth, h = tipEl.offsetHeight;
    const left = Math.min(window.innerWidth - w - 8, Math.max(8, r.left + r.width / 2 - w / 2));
    const below = r.top - h - 10 < 0;
    tipEl.style.left = left + "px";
    tipEl.style.top = (below ? r.bottom + 8 : r.top - h - 8) + "px";
    tipEl.dataset.side = below ? "below" : "above";
  }
  function termTips(root, terms) {
    (root || document).querySelectorAll("[data-term]").forEach((el) => {
      const text = terms[el.dataset.term];
      if (!text || el.dataset.tipped) return;
      el.dataset.tipped = "1";
      el.classList.add("term");
      if (!el.matches("button, a, input, select, textarea, [tabindex]")) el.tabIndex = 0;
      let hold = null;
      const on = () => { clearTimeout(hold); hold = setTimeout(() => showTip(el, text), REDUCED ? 0 : 140); };
      const off = () => { clearTimeout(hold); if (tipFor === el) hideTip(); };
      el.addEventListener("mouseenter", on); el.addEventListener("mouseleave", off);
      el.addEventListener("focus", on); el.addEventListener("blur", off);
    });
  }

  /* ----------------------------------------------------------- list nav
   * opts: { list (element), item (selector), active (selector), onPick(el) }
   * Returns a keydown handler for j/k and the arrow keys. The selection marker
   * glides from the last row to the new one even though the list re-renders:
   * the previous offset is remembered between calls of place(). */
  function listNav(opts) {
    let lastTop = null;
    function place() {
      const list = typeof opts.list === "function" ? opts.list() : opts.list;
      if (!list) return;
      const on = list.querySelector(opts.active);
      let glide = list.querySelector(".lnav-glide");
      if (!on) { if (glide) glide.remove(); lastTop = null; return; }
      if (!glide) { glide = document.createElement("span"); glide.className = "lnav-glide"; glide.setAttribute("aria-hidden", "true"); list.prepend(glide); }
      const top = on.offsetTop, h = on.offsetHeight;
      glide.style.height = h + "px";
      if (lastTop == null || REDUCED || !window.anime) glide.style.transform = "translateY(" + top + "px)";
      else animate({ targets: glide, translateY: [lastTop, top], duration: 180, easing: "easeOutCubic" });
      lastTop = top;
      const lr = list.getBoundingClientRect(), r = on.getBoundingClientRect();
      if (r.top < lr.top || r.bottom > lr.bottom) on.scrollIntoView({ block: "nearest" });
    }
    function onKey(e) {
      if (e.metaKey || e.ctrlKey || e.altKey || typing(document.activeElement)) return;
      const dir = e.key === "j" || e.key === "ArrowDown" ? 1 : e.key === "k" || e.key === "ArrowUp" ? -1 : 0;
      if (!dir) return;
      const list = typeof opts.list === "function" ? opts.list() : opts.list;
      if (!list) return;
      const items = Array.from(list.querySelectorAll(opts.item));
      if (!items.length) return;
      // Arrow keys only steer the list when focus is in it, so they still
      // scroll the page elsewhere; j and k work from anywhere on the screen.
      if (e.key.startsWith("Arrow") && !list.contains(document.activeElement)) return;
      e.preventDefault();
      const i = items.findIndex((x) => x.matches(opts.active));
      const next = items[Math.min(items.length - 1, Math.max(0, (i < 0 ? -1 : i) + dir))];
      if (next && !next.matches(opts.active)) opts.onPick(next);
    }
    return { place, onKey };
  }

  /* ----------------------------------------------------------- edge fade
   * While a scroll box has more content below, its bottom edge fades out, so
   * the cut-off reads as "more" rather than "end". Gone at the bottom. */
  function edgeFade(el) {
    if (!el || el.dataset.fade) return;
    el.dataset.fade = "1";
    const set = () => el.toggleAttribute("data-more", el.scrollHeight - el.scrollTop - el.clientHeight > 4);
    el.addEventListener("scroll", set, { passive: true });
    if ("ResizeObserver" in window) new ResizeObserver(set).observe(el);
    set();
  }

  /* ----------------------------------------------------------- draw in
   * Gives each shape in an SVG icon a path length of 1 and the .draw class;
   * styles.css then strokes it in from nothing. Without CSS it is just there. */
  function drawIn(svg) {
    if (!svg || REDUCED) return;
    svg.querySelectorAll("path, circle, rect, line, polyline").forEach((el) => el.setAttribute("pathLength", "1"));
    svg.classList.remove("draw"); void svg.getBoundingClientRect(); svg.classList.add("draw");
  }

  window.DRDUI = Object.assign(window.DRDUI || {}, { commandPalette, fluidTabs, filterDisclosure, inlineEditCard, featureTour,
    statusMark, holdButton, toaster, inlineAlert, termTips, listNav, edgeFade, drawIn });
})();
