// Custom boards (10×10 up to 1000×1000): one connected puzzle, not many small ones.
// The board is covered by chunks about 10×10 on a jittered grid. Neighbouring chunks
// overlap by 2–3 cells, so their patterns run into each other. Each chunk is searched
// like a normal puzzle (see puzzles.js), with the cells already placed around it fixed:
// it has to work together with what's there. A few grid slots stay empty, so the
// board has some open ground too.
// Everything runs on flat byte arrays: a 1000×1000 board is a million cells.
import { makeRng } from "./rng.js";

// Each chunk aims for roughly a "Very hard" puzzle's mix of changes.
const HIDE = 1.5, TRAP = 0.8, DIE_RATIO = 0.7;
const EVAL_BUDGET = 400_000;        // total board checks: keeps a 1000×1000 board to a few seconds

export function makeCustom(seed, W, H, onProgress) {
  const rng = makeRng(`custom:${W}x${H}:${seed}`);
  const live = new Uint8Array(W * H);
  const covered = new Uint8Array(W * H);       // part of an earlier chunk
  const boxes = layout(rng, W, H);
  const iters = Math.max(30, Math.min(260, Math.floor(EVAL_BUDGET / boxes.length)));
  let lastReport = 0;
  for (let i = 0; i < boxes.length; i++) {
    chunk(rng, live, covered, W, H, boxes[i], iters);
    const [x0, y0, x1, y1] = boxes[i];
    for (let y = y0; y < y1; y++) covered.fill(1, y * W + x0, y * W + x1);
    if (onProgress && i - lastReport >= 200) { lastReport = i; onProgress(i / boxes.length); }
  }
  return finish(live, W, H);
}

// Chunk boxes [x0, y0, x1, y1) inside the border, so births always stay on the board.
function layout(rng, W, H) {
  const IW = W - 2, IH = H - 2, boxes = [];
  const positions = (inner, size) => {
    const stride = 8, n = Math.max(1, Math.ceil((inner - size) / stride) + 1), out = [];
    for (let i = 0; i < n; i++) out.push(1 + (n === 1 ? Math.floor((inner - size) / 2) : Math.round(i * (inner - size) / (n - 1))));
    return out;
  };
  const A = 10;
  const ys = positions(IH, Math.min(A, IH)), xs = positions(IW, Math.min(A, IW));
  for (const by of ys) for (const bx of xs) {
    if (xs.length * ys.length > 2 && rng.chance(0.15)) continue;          // open ground
    const w = Math.min(IW, 9 + rng.int(3)), h = Math.min(IH, 9 + rng.int(3));
    const jx = rng.int(3) - 1, jy = rng.int(3) - 1;
    const x0 = Math.max(1, Math.min(1 + IW - w, bx + jx)), y0 = Math.max(1, Math.min(1 + IH - h, by + jy));
    boxes.push([x0, y0, x0 + w, y0 + h]);
  }
  if (!boxes.length) boxes.push([1, 1, 1 + Math.min(IW, 10), 1 + Math.min(IH, 10)]);
  return boxes;
}

// Searches one chunk: moves its own cells around (cells from earlier chunks stay put),
// scoring everything the move can affect (the box plus a 1-cell ring).
function chunk(rng, live, covered, W, H, [x0, y0, x1, y1], iters) {
  const free = [];
  let existing = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const i = y * W + x;
    if (live[i]) existing++;
    else if (!covered[i]) free.push(i);
  }
  if (free.length < 4) return;
  const rx0 = Math.max(0, x0 - 1), ry0 = Math.max(0, y0 - 1), rx1 = Math.min(W, x1 + 1), ry1 = Math.min(H, y1 + 1);
  const ringCells = (rx1 - rx0) * (ry1 - ry0);
  const cfg = {
    crowd: Math.max(1, Math.round(ringCells / 60)),
    lo: Math.round(ringCells * 0.13), hi: Math.round(ringCells * 0.22),
  };
  const area = (x1 - x0) * (y1 - y0);
  const target = Math.round(area * (0.16 + rng.next() * 0.07));
  const want = Math.min(Math.floor(free.length * 0.6), Math.max(3, target - existing));
  const inBox = (x, y) => x >= x0 && y >= y0 && x < x1 && y < y1;

  // Start: a loose scatter, mostly near cells already placed.
  const own = [];
  for (let t = 0; own.length < want && t < want * 30; t++) {
    let i;
    if (!own.length || rng.chance(0.3)) i = free[rng.int(free.length)];
    else {
      const j = own[rng.int(own.length)], x = (j % W) + rng.int(5) - 2, y = ((j / W) | 0) + rng.int(5) - 2;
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
      if (rng.chance(0.15)) i = free[rng.int(free.length)];
      else {
        const j = own[rng.int(own.length)], x = (j % W) + rng.int(5) - 2, y = ((j / W) | 0) + rng.int(5) - 2;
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
  s -= Math.max(0, a.lonely - a.born * DIE_RATIO) * 4;
  s -= a.isolated * 6;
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
