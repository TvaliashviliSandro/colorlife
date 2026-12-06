// Custom boards (10×10 up to 200×200): one connected puzzle, not a random scatter.
// The board is split into a few big areas with empty space between them. Each area
// grows one big blob of patterns out of overlapping ~10×10 chunks. Neighbouring blobs
// are joined by 1, 3 or 5 thin bridges, where the pattern on one side continues into
// the other. Each chunk (and bridge) is searched like a normal puzzle (see puzzles.js)
// with the cells already placed around it fixed, so it has to work with what's there.
import { makeRng } from "./rng.js";

// Each chunk aims for roughly a "Very hard" puzzle's mix of changes.
const HIDE = 1.5, TRAP = 0.8, DIE_RATIO = 0.35;   // few lonely deaths: lone dots are what makes a board look random
const GAP = 5;            // empty space between blobs
const AREA = 30;          // target size of one blob's area
const SUB = 10;           // chunk size inside a blob
const ITERS = 400;

export function makeCustom(seed, W, H, onProgress) {
  const rng = makeRng(`custom:${W}x${H}:${seed}`);
  const live = new Uint8Array(W * H);
  const covered = new Uint8Array(W * H);       // part of an earlier chunk
  const areas = layoutAreas(W, H);
  const blobs = areas.map((a) => blobBoxes(rng, a));
  const total = blobs.reduce((t, b) => t + b.length, 0);
  let done = 0;
  const run = (box) => {
    chunk(rng, live, covered, W, H, box, ITERS);
    const [x0, y0, x1, y1] = box;
    for (let y = y0; y < y1; y++) covered.fill(1, y * W + x0, y * W + x1);
  };
  for (const boxes of blobs) for (const box of boxes) {
    run(box);
    if (onProgress && ++done % 20 === 0) onProgress(0.9 * done / total);
  }
  for (const box of bridges(rng, areas, covered, W)) run(box);
  return finish(live, W, H);
}

// Splits [1, 1 + inner) into n areas separated by GAP.
function split(inner) {
  const n = inner < 2 * 12 + GAP ? 1 : Math.max(2, Math.round((inner + GAP) / (AREA + GAP)));
  const size = Math.floor((inner - GAP * (n - 1)) / n), extra = inner - GAP * (n - 1) - size * n;
  const out = [];
  let at = 1;
  for (let i = 0; i < n; i++) {
    const len = size + (i < extra ? 1 : 0);
    out.push([at, at + len]);
    at += len + GAP;
  }
  return out;
}
// Areas inside the 1-cell border, so births always stay on the board.
function layoutAreas(W, H) {
  const xs = split(W - 2), ys = split(H - 2), areas = [];
  ys.forEach(([y0, y1], gy) => xs.forEach(([x0, x1], gx) => areas.push({ x0, y0, x1, y1, gx, gy })));
  return areas;
}

// One blob: chunks on a grid inside the area, grown outwards from a random start
// (every new chunk overlaps one already placed), covering about 70% of the grid.
function blobBoxes(rng, a) {
  const w = Math.min(SUB, a.x1 - a.x0), h = Math.min(SUB, a.y1 - a.y0);
  const pos = (lo, hi, size) => {
    const span = hi - lo - size, n = Math.max(1, Math.ceil(span / 7) + 1), out = [];
    for (let i = 0; i < n; i++) out.push(lo + (n === 1 ? Math.floor(span / 2) : Math.round(i * span / (n - 1))));
    return out;
  };
  const xs = pos(a.x0, a.x1, w), ys = pos(a.y0, a.y1, h);
  const want = Math.max(1, Math.round(xs.length * ys.length * 0.7));
  const taken = new Set(), order = [];
  const keyOf = (i, j) => j * xs.length + i;
  let frontier = [[rng.int(xs.length), rng.int(ys.length)]];
  while (order.length < want && frontier.length) {
    const [i, j] = frontier.splice(rng.int(frontier.length), 1)[0];
    if (taken.has(keyOf(i, j))) continue;
    taken.add(keyOf(i, j));
    order.push([i, j]);
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const ni = i + di, nj = j + dj;
      if (ni >= 0 && nj >= 0 && ni < xs.length && nj < ys.length && !taken.has(keyOf(ni, nj))) frontier.push([ni, nj]);
    }
  }
  return order.map(([i, j]) => {
    const x0 = Math.max(a.x0, Math.min(a.x1 - w, xs[i] + rng.int(3) - 1));
    const y0 = Math.max(a.y0, Math.min(a.y1 - h, ys[j] + rng.int(3) - 1));
    return [x0, y0, x0 + w, y0 + h];
  });
}

// Bridges between side-by-side blobs: a thin band across the gap, reaching 2 cells
// into both blobs, so the patterns on either side meet and continue each other.
function bridges(rng, areas, covered, W) {
  const out = [];
  const find = (gx, gy) => areas.find((a) => a.gx === gx && a.gy === gy);
  for (const a of areas) {
    for (const [b, across] of [[find(a.gx + 1, a.gy), true], [find(a.gx, a.gy + 1), false]]) {
      if (!b) continue;
      // along: the shared side's direction; across: from a to b
      const lo = across ? Math.max(a.y0, b.y0) : Math.max(a.x0, b.x0);
      const hi = across ? Math.min(a.y1, b.y1) : Math.min(a.x1, b.x1);
      const span = hi - lo;
      const k = span >= 24 ? [1, 1, 3, 3, 5][rng.int(5)] : span >= 12 ? [1, 3][rng.int(2)] : 1;
      const cov = (u, v) => (across ? covered[v * W + u] : covered[u * W + v]);   // u across, v along
      const aEnd = across ? a.x1 : a.y1, bStart = across ? b.x0 : b.y0;
      const aStart = across ? a.x0 : a.y0, bEnd = across ? b.x1 : b.y1;
      const made = [];
      for (let i = 0; i < k; i++) {
        const segLo = lo + Math.floor(i * span / k), segHi = lo + Math.floor((i + 1) * span / k);
        let best = null;
        for (let t = 0; t < 8; t++) {
          const thick = 3 + rng.int(3), v0 = segLo + rng.int(Math.max(1, segHi - segLo - thick + 1)), v1 = Math.min(hi, v0 + thick);
          // where each blob really ends inside this band
          let ua = -1, ub = -1;
          for (let u = aEnd - 1; u >= aStart && ua < 0; u--) for (let v = v0; v < v1; v++) if (cov(u, v)) { ua = u; break; }
          for (let u = bStart; u < bEnd && ub < 0; u++) for (let v = v0; v < v1; v++) if (cov(u, v)) { ub = u; break; }
          if (ua < 0 || ub < 0) continue;
          const len = ub - ua;
          if (!best || len < best.len) best = { len, u0: ua - 1, u1: ub + 2, v0, v1 };
        }
        if (best && best.len <= GAP + 12) made.push(best);
      }
      for (const m of made) out.push(across ? [m.u0, m.v0, m.u1, m.v1] : [m.v0, m.u0, m.v1, m.u1]);
    }
  }
  return out;
}

// Searches one chunk: moves its own cells around (cells from earlier chunks stay put),
// scoring everything the move can affect (the box plus a 1-cell ring).
function chunk(rng, live, covered, W, H, [x0, y0, x1, y1], iters) {
  const free = [], placed = [];         // placed: cells from earlier chunks inside this box
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const i = y * W + x;
    if (live[i]) placed.push(i);
    else if (!covered[i]) free.push(i);
  }
  const existing = placed.length;
  if (free.length < 4) return;
  const rx0 = Math.max(0, x0 - 1), ry0 = Math.max(0, y0 - 1), rx1 = Math.min(W, x1 + 1), ry1 = Math.min(H, y1 + 1);
  const ringCells = (rx1 - rx0) * (ry1 - ry0);
  const cfg = {
    crowd: Math.max(1, Math.round(ringCells / 60)),
    lo: Math.round(ringCells * 0.13), hi: Math.round(ringCells * 0.22),
  };
  const area = (x1 - x0) * (y1 - y0);
  const target = Math.round(area * (0.19 + rng.next() * 0.05));
  const want = Math.min(Math.floor(free.length * 0.6), Math.max(3, target - existing));
  const inBox = (x, y) => x >= x0 && y >= y0 && x < x1 && y < y1;

  // Start: a loose scatter, mostly near cells already placed (ours or an earlier chunk's),
  // so the new patterns grow out of what's there instead of starting from scratch.
  const own = [];
  const anchor = () => {
    const n = own.length + placed.length, r = rng.int(n);
    return r < own.length ? own[r] : placed[r - own.length];
  };
  for (let t = 0; own.length < want && t < want * 30; t++) {
    let i;
    if ((!own.length && !placed.length) || rng.chance(0.12)) i = free[rng.int(free.length)];
    else {
      const j = anchor(), x = (j % W) + rng.int(5) - 2, y = ((j / W) | 0) + rng.int(5) - 2;
      if (!inBox(x, y)) continue;
      i = y * W + x;
    }
    if (live[i] || covered[i]) continue;
    live[i] = 1; own.push(i);
  }
  if (!own.length) return;

  const evaluate = () => score(stats(live, W, H, rx0, ry0, rx1, ry1), cfg);
  let cur = evaluate(), best = cur, bestOwn = own.slice();
  for (let it = 0; it < iters; it++) {
    const vi = rng.int(own.length), victim = own[vi];
    let add = -1;
    for (let t = 0; t < 20; t++) {
      let i;
      if (rng.chance(0.08)) i = free[rng.int(free.length)];
      else {
        const j = anchor(), x = (j % W) + rng.int(5) - 2, y = ((j / W) | 0) + rng.int(5) - 2;
        if (!inBox(x, y)) continue;
        i = y * W + x;
      }
      if (!live[i] && !covered[i] && i !== victim) { add = i; break; }
    }
    if (add < 0) continue;
    live[victim] = 0; live[add] = 1; own[vi] = add;
    const sc = evaluate();
    const temp = 2 * (1 - it / iters);
    if (sc >= cur || rng.next() < Math.exp((sc - cur) / Math.max(0.01, temp))) {
      cur = sc;
      if (sc > best) { best = sc; bestOwn = own.slice(); }
    } else {
      live[add] = 0; live[victim] = 1; own[vi] = victim;
    }
  }
  for (const i of own) live[i] = 0;
  for (const i of bestOwn) live[i] = 1;
}

const count = (live, W, H, x, y) => {
  let n = 0;
  for (let dy = -1; dy <= 1; dy++) {
    const yy = y + dy;
    if (yy < 0 || yy >= H) continue;
    for (let dx = -1; dx <= 1; dx++) {
      const xx = x + dx;
      if ((dx || dy) && xx >= 0 && xx < W && live[yy * W + xx]) n++;
    }
  }
  return n;
};

// What happens in the rectangle [x0, x1) × [y0, y1) next step.
function stats(live, W, H, x0, y0, x1, y1) {
  let born = 0, survive = 0, crowded = 0, lonely = 0, isolated = 0, traps = 0, hidden = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const n = count(live, W, H, x, y);
    if (live[y * W + x]) {
      if (n < 2) { lonely++; if (!n) isolated++; } else if (n > 3) crowded++; else survive++;
    } else if (n === 3) {
      born++;
      // Hidden birth: its three parents don't form a connected little group.
      const ps = [];
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, yy = y + dy;
        if ((dx || dy) && xx >= 0 && yy >= 0 && xx < W && yy < H && live[yy * W + xx]) ps.push(dx, dy);
      }
      const touch = (a, b) => Math.max(Math.abs(ps[a] - ps[b]), Math.abs(ps[a + 1] - ps[b + 1])) === 1;
      if ((touch(0, 2) ? 1 : 0) + (touch(0, 4) ? 1 : 0) + (touch(2, 4) ? 1 : 0) < 2) hidden++;
    } else if (n === 2 || n === 4) traps++;
  }
  return { born, survive, crowded, lonely, isolated, traps, hidden, die: crowded + lonely };
}

function score(a, cfg) {
  const changes = a.born + a.die;
  let s = a.born * 3 + a.hidden * HIDE + a.traps * TRAP * 0.5;
  s += Math.min(a.crowded, cfg.crowd) * 3 - Math.max(0, a.crowded - cfg.crowd) * 3;
  if (!a.crowded) s -= 10;
  if (!a.lonely) s -= 10;
  s -= Math.max(0, a.lonely - a.born * DIE_RATIO) * 6;
  s -= a.isolated * 10;
  if (!a.survive) s -= 8;
  if (changes < cfg.lo) s -= (cfg.lo - changes) * 6;
  if (changes > cfg.hi) s -= (changes - cfg.hi) * 6;
  return s;
}

// The finished board as lists of "x,y" keys, plus the answer.
function finish(live, W, H) {
  const start = [], next = [], survive = [], die = [], born = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x, n = count(live, W, H, x, y), k = x + "," + y;
    if (live[i]) {
      start.push(k);
      if (n === 2 || n === 3) { next.push(k); survive.push(k); } else die.push(k);
    } else if (n === 3) { next.push(k); born.push(k); }
  }
  return { start, next, survive, die, born };
}
