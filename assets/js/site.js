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
  //    The footer button cycles cumulus → radar → topo → off.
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
    const FONT = '13px ui-monospace, "SF Mono", Menlo, Consolas, monospace';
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

    // fillText is slow at a few thousand calls a frame. Draw each character
    // once to its own small canvas, then stamp copies of it.
    const stamps = new Map();
    let dpr = 1;
    const stamp = (ch) => {
      let s = stamps.get(ch);
      if (s) return s;
      s = document.createElement("canvas");
      s.width = Math.ceil((cellW + 2) * dpr);
      s.height = Math.ceil((cellH + 4) * dpr);
      const c = s.getContext("2d");
      c.scale(dpr, dpr);
      c.font = FONT;
      c.textBaseline = "top";
      c.fillStyle = "#f0ede6";
      c.fillText(ch, 0, 0);
      stamps.set(ch, s);
      return s;
    };

    const put = (ch, x, y, level = 1) => {
      if (x < 0 || y < 0 || x >= cols || y >= rows) return;
      ctx.globalAlpha = Math.min(1, mask[y * cols + x] * level);
      ctx.drawImage(stamp(ch), Math.round(x * cellW * dpr), Math.round(y * cellH * dpr));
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

    // The sky: two layers of cumulus with flat bases. Near clouds are large and
    // one of them is a tall tower; far ones are small, dim, slow and lower,
    // toward the horizon. A cumulonimbus stands on the near base, with its
    // anvil streaming downwind and rain under it. Shapes come from hash(), so a
    // resize does not reshuffle the sky. Clouds are listed front to back.
    let clouds = [];
    let taken = new Uint8Array(0);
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
    // Storm tower: [x in units, height as part of the whole storm, radius in units].
    const TOWER = [
      [-0.5, 0.07, 0.36],
      [0.44, 0.07, 0.38],
      [0, 0.16, 0.54],
      [-0.2, 0.37, 0.4],
      [0.2, 0.48, 0.42],
      [-0.06, 0.66, 0.38],
      [0.08, 0.8, 0.36],
    ];
    const puffField = (puffs, px, py) => {
      let v = -1e3;
      for (const [x, y, r] of puffs) v = Math.max(v, r - Math.hypot(px - x, py - y));
      return v;
    };

    const cumulus = (seed, u, base, tall) => {
      // Each cloud has its own size, and half of them are mirrored.
      const side = hash(seed, 9) < 0.5 ? -1 : 1;
      const puffs = PUFFS.map(([x, y, r], j) => [
        side * x * u,
        base + y * u * tall * (0.85 + hash(seed + j * 11, 1) * 0.35),
        r * u * (0.85 + hash(seed + j * 13, 3) * 0.3),
      ]);
      // A tall cloud needs a second puff on top, or it splits into a stalk.
      if (tall > 1) {
        puffs.push(
          [side * 0.02 * u, base - u * 0.55, u * 0.44],
          [side * -0.08 * u, base - u * 0.95, u * 0.36],
          [side * 0.04 * u, base - u * 1.3, u * 0.28],
        );
      }
      return {
        base,
        left: -u * 1.15,
        right: u * 1.15,
        top: base - u * (tall > 1 ? 1.75 : 1.3),
        // Distance inside the cloud in pixels (negative is outside).
        shape: (px, py, t) => puffField(puffs, px, py) + (noise(px * 0.07 + t * 0.12, py * 0.07) - 0.5) * u * 0.16,
        fill: (px, py, rim) => {
          const height = (base - py) / (u * 0.7);
          return [rim && height > 0.3 ? ":" : "\u00b7", Math.min(0.8, 0.2 + height * 0.55)];
        },
      };
    };

    const cumulonimbus = (unit, base, w, h) => {
      // Smaller on narrow screens, so the whole anvil fits.
      const u = Math.min(unit, w * 0.33);
      // Never taller than the sky above the base.
      const tallness = Math.min(base - cellH * 3, unit * 2.4, Math.max(u * 1.7, h * (w > 900 ? 0.37 : 0.33)));
      const top = Math.round((base - tallness) / cellH) * cellH;
      const thick = tallness * 0.17;
      const upwind = Math.min(u * 1.1, w * 0.3);
      const downwind = Math.min(u * 2.2, w * 0.55);
      const puffs = TOWER.map(([x, y, r]) => [x * u, base - y * tallness, r * u]);
      // The updraft pokes a small dome through the top of the anvil.
      const dome = [[0, top + u * 0.04, u * 0.2]];
      return {
        base,
        top: top - u * 0.25,
        left: -upwind,
        right: downwind,
        rain: { from: -u * 0.6, to: u * 0.55, rows: Math.round((h * 0.13) / cellH) },
        shape: (px, py, t) => {
          const over = puffField(dome, px, py);
          if (py <= top) return over;
          const tower = puffField(puffs, px, py) + (noise(px * 0.07, py * 0.07 + t * 0.3) - 0.5) * u * 0.2;
          // Anvil: flat on top, ragged underneath, thin toward both tips, and
          // flared where it meets the tower.
          const s = px < 0 ? -px / upwind : px / downwind;
          let anvil = -1e3;
          if (s < 1) {
            const flare = Math.exp(-((px / (u * 0.55)) ** 2));
            const ragged = (noise(px * 0.035 - t * 0.25, 7) - 0.5) * thick * 0.9;
            const under = top + thick * ((1 - s ** 1.6) + flare * 1.1) + ragged * (1 - flare) * (1 - s);
            anvil = under - py;
          }
          return Math.max(over, tower, anvil);
        },
        fill: (px, py, rim) => {
          // Ice in the anvil is streaks; the base of the tower is heavy.
          if (py < top + thick) return [rim ? "=" : "-", rim ? 0.75 : 0.45];
          const height = (base - py) / tallness;
          if (rim) return [":", 0.8];
          if (height < 0.22) return ["=", 0.35];
          return height < 0.45 ? [":", 0.45] : ["\u00b7", 0.6];
        },
      };
    };

    const buildClouds = (w, h) => {
      const unit = Math.min(190, Math.max(150, w * 0.3));
      const row = (y) => Math.round(y / cellH) * cellH;
      clouds = [];

      // Near layer. Positions are along a loop of length span; screen x is
      // position - pad.
      const nearBase = row(h * 0.64);
      const storms = Math.max(0, settings.storms ?? 1);
      const pad = storms ? unit * 2.3 : unit * 1.2;
      const span = w + pad * 2;
      const near = { base: nearBase, speed: 6, level: 1, span, pad };
      // The first storm starts on screen: right of the text on wide screens.
      const first = pad + w * (w > 900 ? 0.72 : 0.36);
      const stretch = span / Math.max(1, storms);
      const stormHalf = storms ? Math.min(unit, w * 0.33) * 0.9 : 0;
      for (let s = 0; s < Math.max(1, storms); s++) {
        // One stretch of the loop: a storm, then cumulus with uneven gaps.
        const start = first + s * stretch;
        if (storms) clouds.push({ ...near, ...cumulonimbus(unit, nearBase, w, h), x: start });
        const count = Math.max(2, Math.round((stretch - stormHalf * 2) / (unit * 2.6)));
        const tallAt = Math.floor(hash(s, 31) * count);
        const sizes = Array.from({ length: count }, (_, i) => {
          const seed = s * 17 + i;
          const tall = i === tallAt;
          return { seed, tall, u: unit * (tall ? 0.95 : 0.55 + hash(seed, 5) * 0.55) };
        });
        // Split the clear sky unevenly: some clouds bunch, some stand alone.
        const gaps = Array.from({ length: count + 1 }, (_, i) => 0.08 + hash(s * 23 + i, 37) ** 2);
        const total = gaps.reduce((sum, g) => sum + g, 0);
        const slack = Math.max(0, stretch - stormHalf * 2 - sizes.reduce((sum, c) => sum + c.u * 1.9, 0));
        let x = start + stormHalf;
        sizes.forEach((c, i) => {
          x += (slack * gaps[i]) / total + c.u * 0.95;
          clouds.push({ ...near, ...cumulus(c.seed, c.u, nearBase, c.tall ? 2.2 : 1), x });
          x += c.u * 0.95;
        });
      }

      // Far layer. Depth 0 is nearest; deeper clouds are smaller, dimmer,
      // slower and lower, toward the horizon.
      const farPad = unit * 0.6;
      const farSpan = w + farPad * 2;
      const farCount = Math.max(3, Math.round(farSpan / 230));
      const far = Array.from({ length: farCount }, (_, i) => {
        const seed = 50 + i;
        const depth = hash(seed, 41);
        const u = unit * (0.62 - depth * 0.28) * (0.75 + hash(seed, 5) * 0.45);
        return {
          ...cumulus(seed, u, row(h * (0.76 + depth * 0.09)), 1),
          depth,
          x: ((i + hash(seed, 8) * 0.9) * farSpan) / farCount,
          speed: 4 - depth * 2,
          level: 0.72 - depth * 0.28,
          span: farSpan,
          pad: farPad,
        };
      });
      clouds.push(...far.sort((m, n) => m.depth - n.depth));
    };

    // Draw one cloud, leaving out cells that a nearer cloud already covers.
    const drawCloud = (c, cx, t) => {
      const x0 = Math.max(0, Math.floor((cx + c.left) / cellW));
      const x1 = Math.min(cols, Math.ceil((cx + c.right) / cellW));
      const y0 = Math.max(0, Math.floor(c.top / cellH));
      const y1 = Math.min(rows, Math.ceil(c.base / cellH) + 1);
      if (x1 <= x0 || y1 <= y0) return;
      const w = x1 - x0 + 1;
      const field = [];
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const py = y * cellH;
          field.push(py >= c.base ? -1e4 : c.shape(x * cellW - cx, py, t));
        }
      }
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const i = (y - y0) * w + (x - x0);
          const a = field[i];
          const b = field[i + 1];
          const cc = field[i + w];
          const d = field[i + w + 1];
          if (Math.max(a, b, cc, d) <= 0 || taken[y * cols + x]) continue;
          taken[y * cols + x] = 1;
          if (Math.min(a, b, cc, d) <= 0) {
            lineCell(a, b, cc, d, 0, x, y, c.level);
            continue;
          }
          const [ch, level] = c.fill(x * cellW - cx, y * cellH, a < cellH * 1.3);
          put(ch, x, y, c.level * level);
        }
      }
    };

    // Rain: slanted streaks that fall along their own slope, fading with depth.
    const drawRain = (c, cx, t) => {
      const top = Math.round(c.base / cellH);
      const fall = Math.floor(t * 8);
      for (let k = 0; k < c.rain.rows; k++) {
        const y = top + k;
        const x0 = Math.floor((cx + c.rain.from) / cellW) + k;
        const x1 = Math.ceil((cx + c.rain.to) / cellW) + k;
        for (let x = Math.max(0, x0); x < Math.min(cols, x1); x++) {
          if (y >= rows || hash(x - y, y - fall) > 0.2) continue;
          taken[y * cols + x] = 1;
          put("\\", x, y, 0.9 * (1 - k / c.rain.rows));
        }
      }
    };

    const drawCumulus = (t) => {
      if (taken.length !== cols * rows) taken = new Uint8Array(cols * rows);
      taken.fill(0);
      for (const c of clouds) {
        const cx = ((c.x + t * c.speed) % c.span) - c.pad;
        drawCloud(c, cx, t);
        if (c.rain && settings.rain !== false) drawRain(c, cx, t);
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

    const layout = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      stamps.clear();
      const w = window.innerWidth;
      const h = window.innerHeight;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.font = FONT;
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
