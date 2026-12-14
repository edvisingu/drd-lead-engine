/* TechText: dashed-outline display text that reacts to the pointer.
 *
 * An original vanilla-JS component with the option names of the React Bits
 * TechText the owner supplied (the React original could not be fetched here,
 * and this client has no React). Used once, as the decorative hero on the
 * sign-in screen.
 *
 *   TechText(container, { text: "Lead Engine", ...options }) -> { destroy() }
 *
 * Behaviour, by option:
 *   reveal "letter"        letters rise in one after another (Anime.js if loaded)
 *   lineStyle "dashed"     outline only, dashLength / dashGap / strokeWidth
 *   specks n               small drifting dots around the word
 *   reach, softness        letters within `reach` px of the pointer lean away
 *   clickKick              a click pushes nearby letters outward
 *   draggable, bounce      drag a letter; it springs home with that much bounce
 *   selection, labels      the hovered letter gets a frame and a small index label
 *   sweep                  a faint scan line passes across every few seconds
 *   speed                  scales every motion
 * prefers-reduced-motion: the word is drawn once, static, with no listeners.
 * The container should be aria-hidden: the words also appear as real text.
 */
(function () {
  "use strict";
  const SVG = "http://www.w3.org/2000/svg";
  const DEFAULTS = {
    text: "Text", fontWeight: 600, fontSize: 150, fontFamily: "", letterSpacing: -0.05,
    reveal: "letter", lineStyle: "dashed", dashLength: 4, dashGap: 2, strokeWidth: 1.5,
    specks: 15, reach: 200, softness: 0.7, clickKick: true, draggable: true, bounce: 0.4,
    selection: true, labels: true, sweep: true, speed: 1, align: "center",
    color: "currentColor", accentColor: "currentColor",
  };
  const el = (name, attrs) => {
    const n = document.createElementNS(SVG, name);
    for (const k in attrs || {}) n.setAttribute(k, attrs[k]);
    return n;
  };

  function TechText(host, options) {
    const o = Object.assign({}, DEFAULTS, options || {});
    const reduced = !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
    const family = o.fontFamily || getComputedStyle(host).fontFamily || "sans-serif";
    let svg = null, letters = [], specks = [], raf = 0, alive = true, sweepLine = null, sweepT = 0;
    const pointer = { x: -1e4, y: -1e4, inside: false };
    let drag = null, hovered = null, lastT = 0;

    function layout() {
      host.textContent = "";
      const W = Math.max(120, host.clientWidth), H = Math.max(60, host.clientHeight);
      // Fit the requested size to the box: measure at 100px, then scale.
      const ctx = document.createElement("canvas").getContext("2d");
      const chars = Array.from(o.text);
      ctx.font = o.fontWeight + " 100px " + family;
      const at100 = chars.map((c) => ctx.measureText(c).width);
      const fit = (track) => {
        const total100 = at100.reduce((a, w) => a + w, 0) + track * (chars.length - 1);
        return Math.min(o.fontSize, (W * 0.92) / (total100 / 100), H * 0.78);
      };
      // Tight tracking reads well large; small, the outlines collide, so the
      // tracking relaxes to normal below ~90px and the word is refitted.
      let track = o.letterSpacing * 100, size = fit(track);
      if (size < 90 && track < 0) { track = 0; size = fit(track); }
      // Dashes and stroke keep their proportion to the letters instead of a
      // fixed pixel size, which made small outlines look heavy.
      const k = Math.min(1, size / 110);
      const dashLen = Math.max(2, o.dashLength * k), dashGap = Math.max(1.2, o.dashGap * k);
      const stroke = Math.max(1, o.strokeWidth * k);
      const scale = size / 100;
      const widths = at100.map((w) => w * scale), gap = track * scale;
      const total = widths.reduce((a, w) => a + w, 0) + gap * (chars.length - 1);
      let x = o.align === "left" ? 0 : o.align === "right" ? W - total : (W - total) / 2;
      const baseline = H / 2 + size * 0.36;

      svg = el("svg", { viewBox: "0 0 " + W + " " + H, width: "100%", height: "100%", class: "tt-svg", focusable: "false" });
      const speckLayer = el("g", { class: "tt-specks" });
      const letterLayer = el("g", { class: "tt-letters" });
      svg.append(speckLayer, letterLayer);

      letters = chars.map((c, i) => {
        const g = el("g", { class: "tt-letter" });
        const t = el("text", {
          x: x.toFixed(1), y: baseline.toFixed(1), fill: "none", stroke: o.color,
          "stroke-width": stroke.toFixed(2), "font-size": size.toFixed(1), "font-weight": o.fontWeight,
          "font-family": family, "stroke-linejoin": "round",
        });
        if (o.lineStyle === "dashed") t.setAttribute("stroke-dasharray", +dashLen.toFixed(2) + " " + +dashGap.toFixed(2));
        t.textContent = c;
        g.appendChild(t);
        const cx = x + widths[i] / 2, cy = baseline - size * 0.36;
        let frame = null, label = null;
        if (o.selection && c.trim()) {
          frame = el("rect", { x: (x - 3).toFixed(1), y: (baseline - size * 0.78).toFixed(1), width: (widths[i] + 6).toFixed(1),
            height: (size * 0.9).toFixed(1), rx: 3, fill: "none", stroke: o.accentColor, "stroke-width": 1, opacity: 0 });
          g.appendChild(frame);
        }
        if (o.labels && c.trim()) {
          label = el("text", { x: (x - 3).toFixed(1), y: (baseline - size * 0.78 - 6).toFixed(1), fill: o.accentColor,
            "font-size": 10, "font-family": "ui-monospace, Menlo, monospace", opacity: 0 });
          label.textContent = String(i + 1).padStart(2, "0") + " " + c;
          g.appendChild(label);
        }
        letterLayer.appendChild(g);
        const L = { c, g, frame, label, cx, cy, w: widths[i], dx: 0, dy: 0, vx: 0, vy: 0, kx: 0, ky: 0 };
        x += widths[i] + gap;
        return L;
      });

      specks = [];
      const rnd = mulberry(chars.length * 7 + 3);
      for (let i = 0; i < (reduced ? 0 : o.specks); i++) {
        const s = { x: rnd() * W, y: rnd() * H, r: 0.8 + rnd() * 1.4, vx: (rnd() - 0.5) * 0.12, vy: (rnd() - 0.5) * 0.12,
          n: el("circle", { r: 1, fill: o.accentColor, opacity: (0.25 + rnd() * 0.45).toFixed(2) }) };
        s.n.setAttribute("r", s.r.toFixed(2));
        speckLayer.appendChild(s.n);
        specks.push(s);
      }
      if (o.sweep && !reduced) {
        sweepLine = el("line", { x1: -10, y1: 0, x2: -10, y2: H, stroke: o.accentColor, "stroke-width": 1, opacity: 0.35 });
        svg.appendChild(sweepLine);
      }
      host.appendChild(svg);
      svg.__dims = { W, H, size };

      if (!reduced && o.reveal === "letter") {
        letters.forEach((L) => { L.g.style.opacity = "0"; });
        if (window.anime) {
          window.anime({ targets: letters.map((L) => L.g), opacity: [0, 1], translateY: [10, 0],
            delay: window.anime.stagger(40), duration: 280, easing: "easeOutQuad",
            complete: () => letters.forEach((L) => { L.g.style.transform = ""; }) });
        } else letters.forEach((L) => { L.g.style.opacity = "1"; });
      }
    }

    function toLocal(ev) {
      const r = svg.getBoundingClientRect(), d = svg.__dims;
      return { x: (ev.clientX - r.left) * (d.W / r.width), y: (ev.clientY - r.top) * (d.H / r.height) };
    }
    function letterAt(p) {
      for (const L of letters) {
        if (!L.c.trim()) continue;
        if (Math.abs(p.x - (L.cx + L.dx)) <= L.w / 2 + 4 && Math.abs(p.y - (L.cy + L.dy)) <= svg.__dims.size * 0.45) return L;
      }
      return null;
    }
    function setHover(L) {
      if (hovered === L) return;
      [hovered, L].forEach((x, i) => {
        if (!x) return;
        const on = i === 1 ? "1" : "0";
        if (x.frame) x.frame.setAttribute("opacity", on);
        if (x.label) x.label.setAttribute("opacity", on);
      });
      hovered = L;
    }

    function step(t) {
      if (!alive) return;
      const dt = Math.min(2, lastT ? (t - lastT) / 16.67 : 1) * o.speed;
      lastT = t;
      const d = svg.__dims;
      const stiffness = 0.09, damping = 0.82 - o.bounce * 0.12;
      for (const L of letters) {
        let tx = L.kx, ty = L.ky;
        if (drag && drag.L === L) { tx = drag.x - L.cx; ty = drag.y - L.cy; }
        else if (pointer.inside && o.reach > 0) {
          const ex = L.cx - pointer.x, ey = L.cy - pointer.y, dist = Math.hypot(ex, ey) || 1;
          if (dist < o.reach) {
            const f = Math.pow(1 - dist / o.reach, 1 + o.softness) * d.size * 0.12;
            tx += (ex / dist) * f; ty += (ey / dist) * f;
          }
        }
        L.kx *= Math.pow(0.9, dt); L.ky *= Math.pow(0.9, dt);
        L.vx = (L.vx + (tx - L.dx) * stiffness * dt) * Math.pow(damping, dt);
        L.vy = (L.vy + (ty - L.dy) * stiffness * dt) * Math.pow(damping, dt);
        L.dx += L.vx * dt; L.dy += L.vy * dt;
        L.g.setAttribute("transform", "translate(" + L.dx.toFixed(2) + " " + L.dy.toFixed(2) + ")");
      }
      for (const s of specks) {
        s.x = (s.x + s.vx * dt + d.W) % d.W; s.y = (s.y + s.vy * dt + d.H) % d.H;
        s.n.setAttribute("cx", s.x.toFixed(1)); s.n.setAttribute("cy", s.y.toFixed(1));
      }
      if (sweepLine) {
        sweepT = (sweepT + dt * 0.006) % 1;            // about every 4.5 s at speed 1
        const sx = -20 + sweepT * 1.6 * (d.W + 40);     // visible for the first ~60% of the cycle
        sweepLine.setAttribute("x1", sx.toFixed(1)); sweepLine.setAttribute("x2", sx.toFixed(1));
      }
      raf = requestAnimationFrame(step);
    }

    const onMove = (ev) => {
      const p = toLocal(ev);
      pointer.x = p.x; pointer.y = p.y; pointer.inside = true;
      if (drag) { drag.x = p.x - drag.ox; drag.y = p.y - drag.oy; }
      else if (o.selection) setHover(letterAt(p));
    };
    const onLeave = () => { pointer.inside = false; if (!drag) setHover(null); };
    const onDown = (ev) => {
      const p = toLocal(ev), L = letterAt(p);
      if (o.draggable && L) {
        drag = { L, ox: p.x - (L.cx + L.dx), oy: p.y - (L.cy + L.dy), x: L.cx + L.dx, y: L.cy + L.dy };
        svg.setPointerCapture && svg.setPointerCapture(ev.pointerId);
        svg.classList.add("tt-dragging");
        ev.preventDefault();
      } else if (o.clickKick) {
        for (const K of letters) {
          const ex = K.cx - p.x, ey = K.cy - p.y, dist = Math.hypot(ex, ey) || 1;
          const f = Math.max(0, 1 - dist / (o.reach * 1.5)) * svg.__dims.size * 0.35;
          K.kx += (ex / dist) * f; K.ky += (ey / dist) * f;
        }
      }
    };
    const onUp = () => { if (drag) { drag = null; svg.classList.remove("tt-dragging"); } };

    function start() {
      layout();
      if (reduced) return;
      svg.addEventListener("pointermove", onMove);
      svg.addEventListener("pointerleave", onLeave);
      svg.addEventListener("pointerdown", onDown);
      window.addEventListener("pointerup", onUp);
      raf = requestAnimationFrame(step);
    }
    let resizeTimer = 0;
    const onResize = () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => { if (alive) { cancelAnimationFrame(raf); start(); } }, 150); };
    window.addEventListener("resize", onResize);
    // Lay out once the face is ready, so letters are measured in the real font.
    (document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve()).then(() => { if (alive) start(); });

    return {
      destroy() {
        alive = false;
        cancelAnimationFrame(raf);
        window.removeEventListener("resize", onResize);
        window.removeEventListener("pointerup", onUp);
        host.textContent = "";
      },
      letters: () => letters.length,
    };
  }

  // Deterministic specks: the same word draws the same field every time.
  function mulberry(a) {
    return function () {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  window.TechText = TechText;
})();
