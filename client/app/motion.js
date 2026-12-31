/* client/app/motion.js: entrance, scroll and list motion; the VIEWS and WIRE registries.
 * A part of /app.js, not a standalone script: the parts listed in
 * client/app/parts.json are joined in order into one function scope.
 * See docs/ARCHITECTURE.md. */
  // ---------------------------------------------------------------- motion
  /* Motion thesis. Overview's arrival is the one authored moment: the counts
   * of what needs you roll in like a mechanical counter while a gold rule
   * wipes under each row. Everything else is continuity: a highlight that
   * glides along the rail to the screen you chose, one short fade and rise
   * when a screen arrives, drawers whose contents follow them in, charts that
   * draw. A block moves once, never its children again. Go live never moves: a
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

  // A screen arriving: its blocks fade and rise once, one after another.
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
  // The rail is hidden on phones and relaid by width, so a resize measures the
  // highlight afresh. Without it, Aluminium's white label sits on no pill.
  let glideQueued = false;
  window.addEventListener("resize", () => {
    if (glideQueued) return;
    glideQueued = true;
    requestAnimationFrame(() => {
      glideQueued = false;
      $$(".js-nav .nav-glide").forEach((g) => g.remove());
      navTops.length = 0;
      placeNavGlide();
    });
  });

  // A word that changed in the top bar rolls in rather than swapping.
  function rollIn(el) { A({ targets: el, translateY: [10, 0], opacity: [0, 1], duration: 420, easing: "easeOutExpo" }); }

  // The first rows of the main table, as a key: when they change (a search,
  // a filter), the new results cascade in; a re-render of the same rows does not.
  let rowsKey = "";
  function currentRowsKey() {
    return state.view + "|" + $$("#page table.tbl tbody tr, #page .thread").slice(0, 3).map((r) => r.textContent.slice(0, 40)).join("|");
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
      drawIcons();
      if (state.view === "overview") enterTodo();
    } else if (rowsChanged) {
      cascade($$("#page table.tbl tbody tr").slice(0, 14), "r-in", "--ri");
      cascade($$("#page .thread").slice(0, 14), "r-in", "--ri");
      drawIcons();
    }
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
      });
    }, { passive: true });
  })();

  // ================================================================ VIEWS
  const VIEWS = {};
  const WIRE = {};


