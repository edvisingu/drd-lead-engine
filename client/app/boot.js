/* client/app/boot.js: sign-in, boot and init; closes the shared scope.
 * A part of /app.js, not a standalone script: the parts listed in
 * client/app/parts.json are joined in order into one function scope.
 * See docs/ARCHITECTURE.md. */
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
