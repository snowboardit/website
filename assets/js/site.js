// maxlareau.com: small enhancements. The page works without this file.
(() => {
  // 1. Card handoff. The business card QR code goes to /c, which redirects
  //    to /?hi (static/_redirects). Show the welcome line, then drop the
  //    param so a refresh or a shared link looks normal. Nothing is logged.
  const params = new URLSearchParams(window.location.search);
  if (params.has("hi")) {
    const hello = document.querySelector(".hello");
    if (hello) hello.hidden = false;
    params.delete("hi");
    const query = params.toString();
    const url = window.location.pathname + (query ? `?${query}` : "") + window.location.hash;
    window.history.replaceState(null, "", url);
  }

  // 2. Photo links still open the image directly without dialog support.
  if (window.HTMLDialogElement?.prototype.showModal) {
    document.querySelectorAll(".photo-link").forEach((link) => {
      const dialog = link.nextElementSibling.content.querySelector("dialog");
      document.body.append(dialog);
      link.setAttribute("aria-haspopup", "dialog");
      link.addEventListener("click", (event) => {
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        dialog.showModal();
      });
      dialog.addEventListener("click", (event) => {
        if (event.target === dialog) dialog.close();
      });
    });
  }

  // 3. ASCII background, drawn as characters on a canvas.
  //    The footer button cycles cumulus → radar → topo → scope → off.
  //    A session starts on a random mode and keeps it across pages.
  //    Long-press jumps to "off", which is also the pause control for motion;
  //    "off" is remembered between visits. Paused when the tab is hidden, one
  //    still frame under prefers-reduced-motion. Settings: hugo.toml
  //    [params.background].
  const canvas = document.querySelector(".bg__field");
  const ctx = canvas && canvas.getContext("2d");
  const toggle = document.querySelector(".bg-toggle");
  if (ctx) {
    let settings = {};
    try {
      settings = JSON.parse(canvas.dataset.settings) || {};
    } catch {
      settings = {};
    }
    const FPS = settings.fps || 12;
    const ALPHA = settings.alpha ?? 0.4;
    const TEXT_ALPHA = settings.alpha_behind_text ?? 0.05;
    const SPEED = settings.speed || {};

    // Each mode has a still icon and an animated frame that follows the field.
    // Frames keep a fixed width so the button never shifts.
    const TAU = Math.PI * 2;
    const sweepAt = (t) => (t * 0.9) % TAU;
    const wave = "_/^\\_/^\\";
    const MODES = [
      {
        id: "cumulus",
        name: "Cumulus",
        icon: ".Oo ",
        frame: (t) => [".Oo ", " .Oo", "o .O", "Oo ."][Math.floor(t) % 4],
        draw: (t) => drawCumulus(t),
      },
      {
        id: "radar",
        name: "Radar",
        icon: "(/)",
        frame: (t) => `(${"-\\|/"[Math.round(sweepAt(t) / (Math.PI / 4)) % 4]})`,
        draw: (t) => drawRadar(t),
      },
      {
        id: "topo",
        name: "Topo",
        icon: "/\\/\\",
        frame: (t) => (Math.floor(t / 1.2) % 2 ? "\\/\\/" : "/\\/\\"),
        draw: (t) => drawTopo(t),
      },
      {
        id: "scope",
        name: "Scope",
        icon: "_/^\\",
        frame: (t) => wave.slice(Math.floor(t / 0.25) % 4, (Math.floor(t / 0.25) % 4) + 4),
        draw: (t) => drawScope(t),
      },
      { id: "off", name: "Off", icon: "[ ]" },
    ];
    const OFF = MODES.length - 1;

    // Storage can throw (private mode, storage off). Then the choice lasts
    // for this page only.
    const read = (store) => {
      try {
        return window[store].getItem("bg");
      } catch {
        return null;
      }
    };
    const write = (store, value) => {
      try {
        if (value === null) window[store].removeItem("bg");
        else window[store].setItem("bg", value);
      } catch {
        // Nothing to do.
      }
    };

    let modeIndex = read("localStorage") === "off" ? OFF : MODES.findIndex((m) => m.id === read("sessionStorage"));
    if (modeIndex < 0) {
      modeIndex = Math.floor(Math.random() * OFF);
      write("sessionStorage", MODES[modeIndex].id);
    }

    // Value noise, 0..1.
    const hash = (x, y) => {
      let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263);
      h = Math.imul(h ^ (h >>> 13), 1274126177);
      return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
    };
    const noise = (x, y) => {
      const xi = Math.floor(x);
      const yi = Math.floor(y);
      const xf = x - xi;
      const yf = y - yi;
      const u = xf * xf * (3 - 2 * xf);
      const v = yf * yf * (3 - 2 * yf);
      const a = hash(xi, yi);
      const b = hash(xi + 1, yi);
      const c = hash(xi, yi + 1);
      const d = hash(xi + 1, yi + 1);
      return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
    };

    const cellH = 16;
    let cellW = 8;
    let cols = 0;
    let rows = 0;

    // Text on the page, in document coordinates. The field is dim behind it.
    let textRects = [];
    let mask = new Float32Array(0);
    let maskDirty = true;
    const page = document.querySelector(".wrap");

    const measureText = () => {
      textRects = [];
      const range = document.createRange();
      const walker = document.createTreeWalker(page, NodeFilter.SHOW_TEXT);
      const add = (r) => {
        if (!r.width || !r.height) return;
        const x = window.scrollX;
        const y = window.scrollY;
        textRects.push([r.left + x, r.top + y, r.right + x, r.bottom + y]);
      };
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!node.nodeValue.trim()) continue;
        range.selectNodeContents(node);
        for (const r of range.getClientRects()) add(r);
      }
      page.querySelectorAll(".home svg").forEach((el) => add(el.getBoundingClientRect()));
      maskDirty = true;
    };

    // Per-cell alpha: full in empty space, low behind text, half between.
    const buildMask = () => {
      if (mask.length !== cols * rows) mask = new Float32Array(cols * rows);
      mask.fill(ALPHA);
      const edge = (ALPHA + TEXT_ALPHA) / 2;
      for (const [left, top, right, bottom] of textRects) {
        const x0 = Math.floor((left - window.scrollX) / cellW) - 1;
        const x1 = Math.ceil((right - window.scrollX) / cellW) + 1;
        const y0 = Math.floor((top - window.scrollY) / cellH);
        const y1 = Math.ceil((bottom - window.scrollY) / cellH);
        for (let y = Math.max(0, y0 - 1); y < Math.min(rows, y1 + 1); y++) {
          for (let x = Math.max(0, x0 - 1); x < Math.min(cols, x1 + 1); x++) {
            const inner = x >= x0 && x < x1 && y >= y0 && y < y1;
            mask[y * cols + x] = Math.min(mask[y * cols + x], inner ? TEXT_ALPHA : edge);
          }
        }
      }
      maskDirty = false;
    };

    const put = (ch, x, y, level = 1) => {
      if (x < 0 || y < 0 || x >= cols || y >= rows) return;
      ctx.globalAlpha = Math.min(1, mask[y * cols + x] * level);
      ctx.fillText(ch, x * cellW, y * cellH);
    };

    // A flat stroke at the top, middle or bottom of a cell (f is 0..1).
    const flat = (f) => (f < 0.34 ? "\u00af" : f > 0.66 ? "_" : "-");

    // Character for a line segment inside one cell, in cell units. The angle
    // is measured in pixels, because cells are about twice as tall as wide.
    const segment = (x1, y1, x2, y2) => {
      const dx = (x2 - x1) * cellW;
      const dy = (y2 - y1) * cellH;
      const steep = Math.atan2(Math.abs(dy), Math.abs(dx));
      if (steep < 0.74) return flat((y1 + y2) / 2);
      if (steep > 1.31) return "|";
      return dx * dy < 0 ? "/" : "\\";
    };

    // Draw where the line "height = at" passes through cell (x, y), given the
    // four corner heights: a top-left, b top-right, c bottom-left, d bottom-right.
    const lineCell = (a, b, c, d, at, x, y, level) => {
      const p = [];
      if (a < at !== b < at) p.push((at - a) / (b - a), 0);
      if (b < at !== d < at) p.push(1, (at - b) / (d - b));
      if (c < at !== d < at) p.push((at - c) / (d - c), 1);
      if (a < at !== c < at) p.push(0, (at - a) / (c - a));
      if (p.length >= 4) put(segment(p[0], p[1], p[2], p[3]), x, y, level);
    };

    // Level lines of a height field (0..1), sampled on cell corners.
    let grid = new Float32Array(0);
    const drawLines = (height, levels, levelOf) => {
      const gw = cols + 1;
      const gh = rows + 1;
      if (grid.length !== gw * gh) grid = new Float32Array(gw * gh);
      for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) grid[y * gw + x] = height(x, y);
      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < cols; x++) {
          const a = grid[y * gw + x];
          const b = grid[y * gw + x + 1];
          const c = grid[(y + 1) * gw + x];
          const d = grid[(y + 1) * gw + x + 1];
          const k = Math.floor(Math.max(a, b, c, d) * levels);
          if (k === Math.floor(Math.min(a, b, c, d) * levels)) continue;
          lineCell(a, b, c, d, k / levels, x, y, levelOf(k));
        }
      }
    };

    // Topo: contour lines. Every 5th level is a brighter index line. y is
    // scaled 2x in the noise because cells are 2:1.
    const drawTopo = (t) =>
      drawLines(
        (x, y) => noise(x * 0.016 + t * 0.004, y * 0.032) * 0.72 + noise(x * 0.04, y * 0.08 - t * 0.003) * 0.28,
        11,
        (k) => (k % 5 === 0 ? 1 : 0.6),
      );

    // Cumulus: two layers of clouds with flat bases. Near clouds are large;
    // far ones are small, dim, slow and lower, toward the horizon. Shapes come
    // from hash(), so a resize does not reshuffle the sky.
    let clouds = [];
    let span = 0;
    // Side puffs sit high, so the sides bulge out over the base. Two low puffs
    // fill the middle: [x, y, radius] in units.
    const PUFFS = [
      [-0.68, -0.22, 0.27],
      [-0.3, -0.46, 0.31],
      [0.14, -0.6, 0.38],
      [0.62, -0.26, 0.29],
      [-0.24, -0.14, 0.36],
      [0.24, -0.16, 0.38],
    ];
    const buildClouds = (w, h) => {
      const unit = Math.min(190, Math.max(150, w * 0.3));
      span = w + unit * 2;
      const layers = [
        { base: 0.64, size: 1, level: 1, speed: 7, gap: 500 },
        { base: 0.83, size: 0.5, level: 0.6, speed: 3, gap: 300 },
      ];
      clouds = layers.flatMap((layer, li) => {
        const count = Math.max(2, Math.round(span / (layer.gap * layer.size + 80)));
        const base = Math.round((h * layer.base) / cellH) * cellH;
        return Array.from({ length: count }, (_, i) => {
          // Each cloud has its own size, and half of them are mirrored.
          const u = unit * layer.size * (0.7 + hash(i, li + 5) * 0.45);
          const side = hash(i, li + 9) < 0.5 ? -1 : 1;
          return {
            x: ((i + 0.3 + li * 0.35 + hash(i, li + 7) * 0.35) * span) / count,
            base,
            u,
            speed: layer.speed,
            level: layer.level,
            puffs: PUFFS.map(([dx, dy, r], j) => [
              side * dx * u,
              dy * u * (0.85 + hash(i + j * 11, li + 1) * 0.35),
              r * u * (0.85 + hash(i + j * 13, li + 3) * 0.3),
            ]),
          };
        });
      });
    };

    const drawCumulus = (t) => {
      for (const c of clouds) {
        const cx = ((c.x + t * c.speed) % span) - c.u;
        const x0 = Math.max(0, Math.floor((cx - c.u * 1.15) / cellW));
        const x1 = Math.min(cols, Math.ceil((cx + c.u * 1.15) / cellW));
        const y0 = Math.max(0, Math.floor((c.base - c.u * 1.3) / cellH));
        const y1 = Math.min(rows, Math.ceil(c.base / cellH));
        if (x1 <= x0 || y1 <= y0) continue;
        // Distance inside the cloud in pixels (negative is outside).
        const inside = (x, y) => {
          const px = x * cellW - cx;
          const py = y * cellH;
          if (py >= c.base) return -1e4;
          let v = -1e3;
          for (const [dx, dy, r] of c.puffs) v = Math.max(v, r - Math.hypot(px - dx, py - c.base - dy));
          return v + (noise(px * 0.07 + t * 0.12, py * 0.07) - 0.5) * c.u * 0.16;
        };
        const w = x1 - x0 + 1;
        const field = [];
        for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) field.push(inside(x, y));
        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) {
            const i = (y - y0) * w + (x - x0);
            const a = field[i];
            const b = field[i + 1];
            const cc = field[i + w];
            const d = field[i + w + 1];
            if (Math.max(a, b, cc, d) <= 0) continue;
            if (Math.min(a, b, cc, d) <= 0) {
              lineCell(a, b, cc, d, 0, x, y, c.level);
              continue;
            }
            // Shading: bright under the sunlit top, thin toward the base.
            const height = (c.base - y * cellH) / (c.u * 0.7);
            const rim = a < cellH * 1.3 && height > 0.3;
            put(rim ? ":" : "\u00b7", x, y, c.level * Math.min(0.8, 0.2 + height * 0.55));
          }
        }
      }
    };

    // Radar: range rings, a thin sweep arm with a short fading trail, and
    // blips lit by the sweep.
    let radar = null;
    const buildRadar = (w, h) => {
      const r = Math.min(w, h) * 0.47;
      const cx = (w * 0.5) / cellW;
      const cy = (h * 0.58) / cellH;
      radar = {
        cx,
        cy,
        r,
        blips: Array.from({ length: 6 }, (_, i) => {
          const th = hash(i, 101) * TAU;
          const rr = (0.2 + hash(i, 202) * 0.75) * r;
          return {
            th,
            x: Math.round(cx + (Math.cos(th) * rr) / cellW),
            y: Math.round(cy + (Math.sin(th) * rr) / cellH),
          };
        }),
      };
    };

    const drawRadar = (t) => {
      const { cx, cy, r, blips } = radar;
      const sweep = sweepAt(t);
      const behind = (th) => (((sweep - th) % TAU) + TAU) % TAU;
      const radius = (x, y) => Math.hypot((x - cx) * cellW, (y - cy) * cellH);
      drawLines(
        (x, y) => Math.min(1.01, radius(x, y) / r),
        4,
        () => 0.55,
      );
      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < cols; x++) {
          if (radius(x + 0.5, y + 0.5) > r) continue;
          const d = behind(Math.atan2((y + 0.5 - cy) * cellH, (x + 0.5 - cx) * cellW));
          if (d < 0.7) put("\u00b7", x, y, 0.7 * (1 - d / 0.7));
        }
      }
      const cos = Math.cos(sweep);
      const sin = Math.sin(sweep);
      const arm = segment(0, 0.5, cos / cellW, 0.5 + sin / cellH);
      const seen = new Set();
      for (let s = 0; s <= r; s += 3) {
        const x = Math.floor(cx + (cos * s) / cellW);
        const y = Math.floor(cy + (sin * s) / cellH);
        const key = y * cols + x;
        if (seen.has(key)) continue;
        seen.add(key);
        put(arm, x, y, 1.5);
      }
      for (const b of blips) put("+", b.x, b.y, Math.max(0.3, 1.8 * Math.exp(-behind(b.th) * 0.5)));
    };

    // Scope: graticule plus two traces, drawn by a sweeping beam that leaves
    // a fading phosphor trail.
    const drawScope = (t) => {
      const gx = 12;
      const gy = 6;
      const midX = Math.round(cols / 2 / gx) * gx;
      const midY = Math.round(rows / 2 / gy) * gy;
      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < cols; x++) {
          const onX = x % gx === 0;
          const onY = y % gy === 0;
          if (onX && onY) put("+", x, y, 0.45);
          else if ((x === midX && !(y % 2)) || (y === midY && !(x % 2))) put("\u00b7", x, y, 0.45);
        }
      }
      // Trace heights are in rows; A is the swing.
      const A = rows * 0.09;
      const traces = [
        { y0: rows * 0.4, f: (x) => A * (Math.sin(x * 0.09 - t * 1.1) + 0.35 * Math.sin(x * 0.27 + t * 0.7)) },
        { y0: rows * 0.72, f: (x) => A * 0.8 * Math.tanh(3 * Math.sin(x * 0.05 + t * 0.6)) },
      ];
      const beam = ((t * cols) / 2.5) % cols;
      for (const tr of traces) {
        for (let x = 0; x < cols; x++) {
          const age = (beam - x + cols) % cols;
          const level = Math.max(0.55, 1.3 * Math.exp(-age / (cols * 0.5)));
          const y1 = tr.y0 + tr.f(x);
          const y2 = tr.y0 + tr.f(x + 1);
          const mid = (y1 + y2) / 2;
          const row = Math.floor(mid);
          if (Math.abs(y2 - y1) <= 1.5) {
            put(segment(0, mid - row - (y2 - y1) / 2, 1, mid - row + (y2 - y1) / 2), x, row, level);
          } else {
            for (let r = Math.floor(Math.min(y1, y2)); r <= Math.floor(Math.max(y1, y2)); r++) put("|", x, r, level);
          }
        }
      }
    };

    const layout = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = window.innerWidth;
      const h = window.innerHeight;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.font = '13px ui-monospace, "SF Mono", Menlo, Consolas, monospace';
      ctx.textBaseline = "top";
      ctx.fillStyle = "#f0ede6";
      cellW = Math.max(6, ctx.measureText("M").width);
      cols = Math.ceil(w / cellW);
      rows = Math.ceil(h / cellH);
      buildClouds(w, h);
      buildRadar(w, h);
      measureText();
    };

    let lastT = 0;
    const draw = (t) => {
      lastT = t;
      if (maskDirty) buildMask();
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const mode = MODES[modeIndex];
      if (mode.draw) mode.draw(t * (SPEED[mode.id] ?? 1));
      ctx.globalAlpha = 1;
    };

    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
    const start = performance.now();
    let timer = 0;
    const iconEl = toggle && toggle.querySelector(".bg-toggle__icon");
    const setIcon = (text) => {
      if (iconEl && iconEl.textContent !== text) iconEl.textContent = text;
    };
    const tick = () => {
      const t = (performance.now() - start) / 1000;
      draw(t);
      const m = MODES[modeIndex];
      if (m.frame) setIcon(m.frame(t));
      timer = window.setTimeout(tick, 1000 / FPS);
    };
    const run = () => {
      window.clearTimeout(timer);
      if (MODES[modeIndex].id === "off") draw(0);
      else if (reduce.matches) draw(8);
      else if (!document.hidden) tick();
    };

    const label = () => {
      if (!toggle) return;
      const m = MODES[modeIndex];
      setIcon(m.icon);
      toggle.setAttribute("aria-label", `Background: ${m.name}. Change background.`);
      toggle.title = `Background: ${m.name} (long-press for off)`;
    };

    const setMode = (i) => {
      modeIndex = i;
      write("sessionStorage", MODES[modeIndex].id);
      write("localStorage", modeIndex === OFF ? "off" : null);
      label();
      run();
    };

    if (toggle) {
      toggle.hidden = false;
      // Tap: next mode. Long-press (550 ms): straight to Off, the pause control.
      let pressTimer = 0;
      let longPressed = false;
      const cancelPress = () => window.clearTimeout(pressTimer);
      toggle.addEventListener("pointerdown", () => {
        longPressed = false;
        cancelPress();
        pressTimer = window.setTimeout(() => {
          longPressed = true;
          if (navigator.vibrate) navigator.vibrate(10);
          setMode(OFF);
        }, 550);
      });
      ["pointerup", "pointerleave", "pointercancel"].forEach((e) => toggle.addEventListener(e, cancelPress));
      toggle.addEventListener("contextmenu", (e) => e.preventDefault());
      toggle.addEventListener("click", () => {
        if (longPressed) {
          longPressed = false;
          return;
        }
        setMode((modeIndex + 1) % MODES.length);
      });
    }

    // Redraw the current frame now, so the dim areas follow the text.
    let pending = false;
    const redraw = () => {
      maskDirty = true;
      if (pending) return;
      pending = true;
      window.requestAnimationFrame(() => {
        pending = false;
        draw(lastT);
      });
    };
    window.addEventListener("scroll", redraw, { passive: true });

    let resizeTimer = 0;
    window.addEventListener("resize", () => {
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        layout();
        run();
      }, 150);
    });
    document.addEventListener("visibilitychange", run);
    reduce.addEventListener("change", run);
    layout();
    label();
    run();
    // Text moves when fonts load or the page content changes height.
    const remeasure = () => {
      measureText();
      redraw();
    };
    document.fonts?.ready.then(remeasure);
    if (window.ResizeObserver) new ResizeObserver(remeasure).observe(page);
  }

  // 4. Hello to anyone who opens devtools.
  const mark = [
    "    __  _____",
    "   /  |/  / /",
    "  / /|_/ / /",
    " / /  / / /___",
    "/_/  /_/_____/",
  ].join("\n");
  console.log(
    `%c${mark}\n\n%cLooking under the hood? The source is open:\nhttps://github.com/snowboardit/website`,
    "color:#ff4f00;font-weight:bold;line-height:1.2",
    "color:inherit",
  );
})();
