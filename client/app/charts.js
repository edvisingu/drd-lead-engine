/* client/app/charts.js: ECharts loading, chart definitions, finishPage.
 * A part of /app.js, not a standalone script: the parts listed in
 * client/app/parts.json are joined in order into one function scope.
 * See docs/ARCHITECTURE.md. */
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
      surface: cssVar("--ink-2", "#122033"), accent: cssVar("--gold", "#D6AE55"),
      up: cssVar("--up", "#5CC79A"), quiet: cssVar("--fg-4", "#8C96A9"),
      font: getComputedStyle(document.body).fontFamily,
    };
  }
  function chartBase(t) {
    return {
      animation: !REDUCED_MOTION, animationDuration: 500, animationEasing: "cubicOut",
      animationDelay: (i) => i * 30, animationDurationUpdate: 500,
      textStyle: { fontFamily: t.font, color: t.text, fontSize: 12 },
      grid: { left: 8, right: 44, top: 12, bottom: 8, containLabel: true },
      tooltip: { trigger: "axis", axisPointer: { type: "shadow" }, backgroundColor: t.surface, borderColor: t.rule,
        textStyle: { color: t.strong, fontFamily: t.font, fontSize: 12 } },
    };
  }
  function hbar(t, names, values, opts) {
    const o = opts || {}, top = Math.max.apply(null, values);
    return Object.assign(chartBase(t), {
      xAxis: { type: "value", max: o.max, axisLabel: { color: t.text, formatter: o.unit ? "{value}" + o.unit : "{value}" },
        splitLine: { lineStyle: { color: t.rule } } },
      yAxis: { type: "category", inverse: true, data: names, axisTick: { show: false }, axisLine: { lineStyle: { color: t.rule } },
        axisLabel: { color: t.strong, width: 190, overflow: "truncate" } },
      series: [{ type: "bar", data: values, barMaxWidth: 14, itemStyle: { color: (p) => (p.value === top ? t.accent : t.quiet), borderRadius: [0, 2, 2, 0] },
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
  // Gold marks the series that needs a person (hot), green what was booked;
  // coral stays reserved for risk, as everywhere else.
  const PIPELINE_SERIES = [["Leads", "leads", "--fg-4"], ["Replies", "replies", "--fg-2"], ["Hot", "hot", "--gold"], ["Meetings", "meetings", "--up"]];
  function pipelineKey() {
    return '<div class="chart-key">' + PIPELINE_SERIES.map(([name, , token]) =>
      '<span><i style="background:var(' + token + ')"></i>' + esc(name) + "</span>").join("") + "</div>";
  }
  CHARTS.pipeline = (t) => {
    const rows = CHART_DATA.pipeline || [];
    const series = PIPELINE_SERIES.map(([name, key, token]) => ({ name, type: "bar", data: rows.map((c) => c[key] || 0), barMaxWidth: 10,
      itemStyle: { color: cssVar(token, t.accent), borderRadius: [0, 2, 2, 0] } }));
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
    // The stages lead up to one outcome, so only the outcome takes the accent.
    opt.series[0].itemStyle.color = (p) => (p.dataIndex === rows.length - 1 ? t.accent : t.quiet);
    return opt;
  };
  // Replies and meetings by week, from the dated records the client already
  // holds (no lead-capture date exists in the data model).
  CHARTS.weekly = (t) => {
    const w = CHART_DATA.weekly || { labels: [], replies: [], meetings: [] };
    return Object.assign(chartBase(t), {
      // The last week's label is centred on the right edge, so half of it needs room.
      grid: { left: 8, right: 32, top: 12, bottom: 8, containLabel: true },
      xAxis: { type: "category", boundaryGap: false, data: w.labels, axisTick: { show: false }, axisLine: { show: false }, axisLabel: { color: t.text } },
      yAxis: { type: "value", minInterval: 1, axisLabel: { color: t.text }, splitLine: { lineStyle: { color: t.rule } } },
      series: [
        { name: "Replies", type: "line", smooth: true, symbol: "none", data: w.replies, lineStyle: { width: 2.5, color: t.accent },
          itemStyle: { color: t.accent },
          areaStyle: { color: { type: "linear", x: 0, y: 0, x2: 0, y2: 1, colorStops: [{ offset: 0, color: t.accent + "33" }, { offset: 1, color: t.accent + "00" }] } } },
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
        ? { name: el.dataset.label, type: "bar", data: w[key], barMaxWidth: 14, itemStyle: { color, borderRadius: [2, 2, 0, 0] } }
        : { name: el.dataset.label, type: "line", smooth: true, symbol: "none", data: w[key], lineStyle: { width: 2, color }, itemStyle: { color },
            areaStyle: { color: { type: "linear", x: 0, y: 0, x2: 0, y2: 1, colorStops: [{ offset: 0, color: color + "33" }, { offset: 1, color: color + "00" }] } } }],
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

    // 3. Bar fills grow to their value, staggered (Anime.js). Never on Go
    //     live, where a bar caught mid-animation could be misread.
    if (viewChanged && !REDUCED_MOTION && window.anime && state.view !== "golive") {
      const fills = $$("#page .bars .track i");
      fills.forEach((el) => { el.style.transformOrigin = "0 50%"; });
      if (fills.length) window.anime({ targets: fills, scaleX: [0, 1],
        delay: window.anime.stagger(40, { start: 100 }), duration: 480, easing: "easeOutExpo" });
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

