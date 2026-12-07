// Custom boards are drawn on a canvas instead of one element per cell:
// a 200×200 board is 40,000 cells.
// · Far away: a 1-pixel-per-cell picture of the board (the "bitmap"), scaled to fit.
// · Close up: only the visible cells, drawn like the normal board (marks, rings, badges).
// The camera (scale, tx, ty) belongs to app.js; this file only draws and finds cells.
import { parse, neighbours } from "./life.js";
import { markSet, markImage } from "./marks.js";

export function createBoardCanvas(canvas) {
  const ctx = canvas.getContext("2d");
  let W = 0, H = 0, live = new Set(), o = {};
  let bitmap = null, bctx = null, img = null, px32 = null;
  let col = null, raf = 0, view = null;

  // Theme colours, resolved to real rgb() values (the CSS uses color-mix()).
  function readColors() {
    const probe = document.createElement("span");
    probe.style.display = "none";
    document.body.appendChild(probe);
    // Computed colours come back as rgb(…) or, for color-mix(), as color(srgb 0–1 …).
    const get = (css) => {
      probe.style.color = css;
      const c = getComputedStyle(probe).color, n = (c.match(/[\d.]+/g) || [0, 0, 0]).map(Number);
      const rgb = c.startsWith("color(") ? n.slice(0, 3).map((v) => Math.round(v * 255)) : n.slice(0, 3).map(Math.round);
      return rgb;
    };
    const list = {
      empty: "var(--empty)", live: "var(--live)", survive: "var(--survive)", die: "var(--die)", born: "var(--born)",
      panel: "var(--panel)", accent: "var(--accent)", bg: "var(--bg)", "on-accent": "var(--on-accent)",
      dieTint: "color-mix(in srgb, var(--die) 16%, var(--empty))", scanTint: "color-mix(in srgb, var(--born) 22%, var(--empty))",
    };
    col = { px: {} };
    for (const [name, css] of Object.entries(list)) {
      const [r, g, b] = get(css);
      col[name] = `rgb(${r},${g},${b})`;
      col.px[name] = ((255 << 24) | (b << 16) | (g << 8) | r) >>> 0;     // ImageData is RGBA, little-endian
    }
    probe.remove();
  }

  // The colour a cell shows. far: the 1-pixel picture, where a wrong cell is simply red
  // (close up it keeps its mark's colour and gets a red ring instead).
  function fill(k, far = true) {
    const r = o.results?.get(k) || (o.flags?.has(k) ? "wrong" : null);
    if (r === "wrong" && far) return "die";
    const m = o.marks?.get(k);
    if (m === "born" && !far && markSet().bornFlag) return "empty";   // the flag is drawn on an empty square
    if (m) return m;
    if (r === "missed") return missedDeath(k) ? "die" : "born";
    const out = o.outcome?.get(k);
    if (out === "die") return "dieTint";
    if (live.has(k)) return out === "born" ? "born" : "live";
    if (o.scan?.has(k)) return "scanTint";
    return "empty";
  }

  // A missed change is either a death (a live cell left unmarked) or a birth.
  // Once the answer is shown, `live` is the next step, so ask the outcome instead.
  const missedDeath = (k) => (o.outcome ? o.outcome.get(k) === "die" : live.has(k));

  function setBoard(w, h) {
    W = w; H = h;
    bitmap = document.createElement("canvas");
    bitmap.width = W; bitmap.height = H;
    bctx = bitmap.getContext("2d");
    img = bctx.createImageData(W, H);
    px32 = new Uint32Array(img.data.buffer);
  }

  // Everything that can colour a cell; only those need a pixel besides "empty".
  function interesting() {
    const keys = new Set(live);
    for (const src of [o.marks, o.outcome, o.results]) if (src) for (const k of src.keys()) keys.add(k);
    for (const src of [o.flags, o.scan]) if (src) for (const k of src) keys.add(k);
    return keys;
  }

  function setState(cells, options = {}) {
    live = cells; o = options;
    readColors();
    px32.fill(col.px.empty);
    for (const k of interesting()) {
      const [x, y] = parse(k);
      if (x >= 0 && y >= 0 && x < W && y < H) px32[y * W + x] = col.px[fill(k)];
    }
    bctx.putImageData(img, 0, 0);
    redraw();
  }

  function updateCells(keys) {
    for (const k of keys) {
      const [x, y] = parse(k);
      if (x < 0 || y < 0 || x >= W || y >= H) continue;
      px32[y * W + x] = col.px[fill(k)];
      bctx.putImageData(img, 0, 0, x, y, 1, 1);
    }
    redraw();
  }

  // v: { c0 (cell size at scale 1), scale, tx, ty } in CSS pixels.
  function draw(v) { view = v; redraw(); }
  function redraw() {
    if (raf || !view) return;
    raf = requestAnimationFrame(() => { raf = 0; paint(); });
  }

  function paint() {
    const dpr = window.devicePixelRatio || 1, vw = canvas.clientWidth, vh = canvas.clientHeight;
    if (!vw || !bitmap) return;
    if (canvas.width !== Math.round(vw * dpr) || canvas.height !== Math.round(vh * dpr)) {
      canvas.width = Math.round(vw * dpr); canvas.height = Math.round(vh * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = col.panel;
    ctx.fillRect(0, 0, vw, vh);
    const cell = view.c0 * view.scale, ox = view.tx, oy = view.ty;
    if (cell < 5) {
      ctx.imageSmoothingEnabled = cell < 1;          // smaller than a pixel: blend, so cells don't vanish
      ctx.drawImage(bitmap, ox, oy, W * cell, H * cell);
      return;
    }
    const x0 = Math.max(0, Math.floor(-ox / cell)), x1 = Math.min(W, Math.ceil((vw - ox) / cell));
    const y0 = Math.max(0, Math.floor(-oy / cell)), y1 = Math.min(H, Math.ceil((vh - oy) / cell));
    const gap = Math.max(1, cell * 0.08), s = cell - gap, rad = cell >= 10 ? s * 0.22 : 0;
    const detail = cell >= 14, flags = markSet().bornFlag;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const k = x + "," + y, sx = ox + x * cell + gap / 2, sy = oy + y * cell + gap / 2;
      ctx.fillStyle = col[fill(k, false)];
      if (rad) { ctx.beginPath(); ctx.roundRect(sx, sy, s, s, rad); ctx.fill(); }
      else ctx.fillRect(sx, sy, s, s);
      if (flags && o.marks?.get(k) === "born") drawFlag(sx, sy, s);
      if (detail) decorate(k, x, y, sx, sy, s);
    }
  }

  // Close up: the same symbols as the normal board.
  function decorate(k, x, y, sx, sy, s) {
    const cx = sx + s / 2, cy = sy + s / 2, g = s * 0.2;
    const m = o.marks?.get(k);
    ctx.lineCap = "round";
    if (m && !(m === "born" && markSet().bornFlag)) {   // the player's chosen symbol set (see marks.js)
      const set = markSet();
      if (set.emoji) {
        ctx.font = `${Math.round(s * 0.5)}px system-ui, sans-serif`;
        ctx.textAlign = "center"; ctx.textBaseline = "middle";
        ctx.fillText(set[m], cx, cy + 1);
      } else {
        const img = markImage(m, redraw);
        if (img) ctx.drawImage(img, cx - s * 0.24, cy - s * 0.24, s * 0.48, s * 0.48);
      }
    }
    const out = o.outcome?.get(k);
    if (out) ring(sx, sy, s, col[out], Math.max(2, s * 0.08), false);
    const r = o.results?.get(k) || (o.flags?.has(k) ? "wrong" : null);
    if (r === "wrong") ring(sx, sy, s, col.die, Math.max(2, s * 0.09), false);
    if (r === "missed") ring(sx, sy, s, missedDeath(k) ? col.die : col.born, Math.max(2, s * 0.09), true);
    if (o.results && r) {                              // corner badge after the answer is shown
      ctx.fillStyle = col[r === "ok" ? "survive" : r === "wrong" || missedDeath(k) ? "die" : "born"];
      ctx.beginPath(); ctx.arc(sx + s - s * 0.12, sy + s * 0.12, s * 0.16, 0, Math.PI * 2); ctx.fill();
    }
    if (o.scan?.has(k) && !m) ring(sx, sy, s, col.born, Math.max(1.5, s * 0.06), true);
    if (o.locked?.has(k)) {
      ctx.fillStyle = col.accent;
      ctx.beginPath(); ctx.arc(sx + s * 0.16, sy + s * 0.16, s * 0.08, 0, Math.PI * 2); ctx.fill();
    }
    if (o.counts && s >= 16) {
      const n = neighbours(o.counts, x, y);
      ctx.fillStyle = live.has(k) || m ? col["on-accent"] : col.live;
      ctx.font = `600 ${Math.round(s * (o.countStyle === "corner" ? 0.3 : 0.45))}px system-ui, sans-serif`;
      ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.fillText(String(n), cx, cy + 1);
    }
  }

  // "Flags" symbol set: a born cell is a big yellow flag, not a block.
  function drawFlag(sx, sy, s) {
    ctx.fillStyle = ctx.strokeStyle = col.born;
    ctx.lineWidth = Math.max(1, s * 0.09);
    ctx.lineCap = "round";
    const x = sx + s * 0.25;
    ctx.beginPath(); ctx.moveTo(x, sy + s * 0.9); ctx.lineTo(x, sy + s * 0.1); ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x, sy + s * 0.12); ctx.lineTo(sx + s * 0.88, sy + s * 0.12);
    ctx.lineTo(sx + s * 0.7, sy + s * 0.33); ctx.lineTo(sx + s * 0.88, sy + s * 0.54); ctx.lineTo(x, sy + s * 0.54);
    ctx.closePath(); ctx.fill();
  }

  function ring(sx, sy, s, color, lw, dashed) {
    ctx.strokeStyle = color; ctx.lineWidth = lw;
    if (dashed) ctx.setLineDash([lw * 1.6, lw * 1.2]);
    ctx.beginPath(); ctx.roundRect(sx + lw / 2, sy + lw / 2, s - lw, s - lw, s * 0.2); ctx.stroke();
    if (dashed) ctx.setLineDash([]);
  }

  // The cell under a screen point, or null.
  function cellAt(clientX, clientY) {
    if (!view) return null;
    const r = canvas.getBoundingClientRect(), cell = view.c0 * view.scale;
    const x = Math.floor((clientX - r.left - view.tx) / cell), y = Math.floor((clientY - r.top - view.ty) / cell);
    return x >= 0 && y >= 0 && x < W && y < H ? x + "," + y : null;
  }

  // The minimap: the whole board, with a frame around what's on screen.
  function overview(cv) {
    const size = cv.clientWidth, dpr = window.devicePixelRatio || 1;
    if (!size || !bitmap) return null;
    if (cv.width !== Math.round(size * dpr)) cv.width = cv.height = Math.round(size * dpr);
    const c = cv.getContext("2d");
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.fillStyle = col.bg; c.fillRect(0, 0, size, size);
    const f = size / Math.max(W, H), bw = W * f, bh = H * f, bx = (size - bw) / 2, by = (size - bh) / 2;
    c.imageSmoothingEnabled = f < 1;
    c.drawImage(bitmap, bx, by, bw, bh);
    if (view && view.scale > 1.05) {
      const k = f / view.c0;
      c.strokeStyle = col.accent; c.lineWidth = 1.5;
      c.strokeRect(bx - view.tx * k / view.scale + 0.75, by - view.ty * k / view.scale + 0.75,
        canvas.clientWidth * k / view.scale - 1.5, canvas.clientHeight * k / view.scale - 1.5);
    }
    return { bx, by, bw, bh };
  }

  return { setBoard, setState, updateCells, draw, cellAt, overview, size: () => [W, H] };
}
