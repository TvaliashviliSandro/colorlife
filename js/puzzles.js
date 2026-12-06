// Puzzle generation. Every puzzle comes from a seed, so it can be rebuilt
// exactly (the daily puzzle uses the date as its seed).
import { makeRng, hashString } from "./rng.js";
import { key, parse, fromList, step, inBoard, sameCells, outcome, neighbours, shapeKey } from "./life.js";
import { makeCustom } from "./bigpuzzle.js";

// ---------- Difficulties ----------
// size: board width · area: the centred square where live cells are placed
// live: how many live cells · changes: cells that die or are born
// slack: mistakes allowed per star (2★ ≤ slack, 1★ ≤ 2×slack)
// The rest steers the generator (see "Board generation"):
//   hide  – reward births whose three parents don't touch each other (hard to spot)
//   trap  – reward empty cells with 2 or 4 neighbours (look like births, aren't)
//   crowd – overcrowded deaths (4+ neighbours) wanted on each board
//   all   – every rule must show up: survive, lonely death, crowded death, birth
//   dieRatio – lonely deaths allowed per birth (below 1 = more births than deaths)
export const DIFFICULTIES = [
  { id: "very-easy", name: "Very easy", size: 5, area: 3, live: [3, 4], changes: [1, 3], slack: 1, hide: 0, trap: 0, crowd: 0, dieRatio: 1.5, iters: 150 },
  { id: "easy", name: "Easy", size: 6, area: 4, live: [5, 7], changes: [3, 6], slack: 1, hide: 0, trap: 0.2, crowd: 1, all: true, dieRatio: 1.2, iters: 250 },
  { id: "medium", name: "Medium", size: 7, area: 5, live: [6, 9], changes: [5, 9], slack: 1, hide: 0.5, trap: 0.4, crowd: 1, all: true, dieRatio: 1, iters: 350 },
  { id: "hard", name: "Hard", size: 8, area: 6, live: [8, 12], changes: [7, 13], slack: 2, hide: 1, trap: 0.6, crowd: 2, all: true, dieRatio: 0.8, iters: 450 },
  { id: "very-hard", name: "Very hard", size: 9, area: 7, live: [10, 15], changes: [10, 17], slack: 3, hide: 1.5, trap: 0.8, crowd: 2, all: true, dieRatio: 0.7, iters: 550 },
  { id: "extreme", name: "Extreme", size: 10, area: 8, live: [13, 19], changes: [14, 23], slack: 3, hide: 2, trap: 1, crowd: 3, all: true, dieRatio: 0.6, iters: 650 },
  // Custom: any width × height from 10 to 200. One connected puzzle made of
  // overlapping chunks (see bigpuzzle.js); the player picks the size.
  { id: "custom", name: "Custom", custom: true },
];
export const difficulty = (id) => DIFFICULTIES.find((d) => d.id === id) || DIFFICULTIES[0];
export const CUSTOM_MIN = 10, CUSTOM_MAX = 200;
export const clampDim = (n) => Math.max(CUSTOM_MIN, Math.min(CUSTOM_MAX, Math.round(+n) || CUSTOM_MIN));
// The settings for one puzzle: a difficulty, plus the size for Custom.
export function puzzleConfig(diffId, dims) {
  const d = difficulty(diffId);
  if (!d.custom) return d;
  const w = clampDim(dims?.w), h = clampDim(dims?.h);
  return { ...d, w, h, size: Math.max(w, h) };
}

// ---------- Tutorial: one rule at a time ----------
export const TUTORIAL = [
  { title: "Survive", size: 5, cells: [[1, 1], [2, 1], [1, 2], [2, 2]] },
  { title: "Lonely cells die", size: 5, cells: [[0, 0], [1, 0], [0, 1], [1, 1], [3, 3]] },
  { title: "Birth", size: 5, cells: [[1, 1], [2, 1], [1, 2]] },
  { title: "Crowded cells die", size: 5, cells: [[1, 1], [2, 1], [3, 1], [1, 2], [2, 2], [3, 2]] },
  { title: "Put it together", size: 5, cells: [[2, 1], [2, 2], [2, 3]] },
];

// ---------- Board generation ----------
// A seeded search: start from a loose random scatter, then keep moving one cell
// at a time, keeping changes that make the board more interesting:
//  · more births than deaths (adding is harder to see than killing),
//  · births whose three parents don't touch each other ("hidden" births),
//  · empty cells with 2 or 4 neighbours (near misses that look like births),
//  · few overcrowded deaths (the old boards were dense blobs you mostly had to kill).
// Harder difficulties weigh the hard-to-see parts more.

// Everything the scorer needs to know about a starting board.
export function analyse(start) {
  const next = step(start);
  const o = outcome(start, next);
  let crowded = 0, lonely = 0, isolated = 0, traps = 0, hidden = 0;
  for (const k of o.die) {
    const [x, y] = parse(k), n = neighbours(start, x, y);
    if (n >= 4) crowded++; else lonely++;
    if (n === 0) isolated++;
  }
  const seen = new Set();
  for (const k of start) {
    const [x, y] = parse(k);
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const kk = key(x + dx, y + dy);
      if (start.has(kk) || seen.has(kk)) continue;
      seen.add(kk);
      const n = neighbours(start, x + dx, y + dy);
      if (n === 2 || n === 4) traps++;
    }
  }
  const touch = (a, b) => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1])) === 1;
  for (const k of o.born) {
    const [x, y] = parse(k), ps = [];
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++)
      if ((dx || dy) && start.has(key(x + dx, y + dy))) ps.push([x + dx, y + dy]);
    const links = [touch(ps[0], ps[1]), touch(ps[0], ps[2]), touch(ps[1], ps[2])].filter(Boolean).length;
    if (links < 2) hidden++;
  }
  return { next, o, born: o.born.size, die: o.die.size, survive: o.survive.size, crowded, lonely, isolated, traps, hidden };
}

export function score(a, cfg) {
  const changes = a.born + a.die;
  let s = a.born * 3 + a.hidden * cfg.hide + a.traps * cfg.trap;
  // Overcrowding: up to cfg.crowd crowded deaths are welcome, more turn the board into a blob.
  s += Math.min(a.crowded, cfg.crowd) * 3 - Math.max(0, a.crowded - cfg.crowd) * 3;
  if (cfg.all && !a.crowded) s -= 10;
  if (cfg.all && !a.lonely) s -= 10;
  s -= Math.max(0, a.lonely - a.born * cfg.dieRatio) * 4;
  s -= a.isolated * 6;
  if (!a.survive) s -= 8;
  if (changes >= 3 && !a.die) s -= 6;
  if (changes < cfg.changes[0]) s -= (cfg.changes[0] - changes) * 6;
  if (changes > cfg.changes[1]) s -= (changes - cfg.changes[1]) * 6;
  return s;
}

// The area leaves a 1-cell border, so births always stay on the board.
function search(rng, cfg) {
  const lo = Math.floor((cfg.size - cfg.area) / 2), hi = lo + cfg.area;
  const inArea = (x, y) => x >= lo && y >= lo && x < hi && y < hi;
  const want = cfg.live[0] + rng.int(cfg.live[1] - cfg.live[0] + 1);
  const cells = new Set();
  while (cells.size < want) {
    if (!cells.size || rng.chance(0.25)) cells.add(key(lo + rng.int(cfg.area), lo + rng.int(cfg.area)));
    else {
      const [x, y] = parse([...cells][rng.int(cells.size)]);
      const nx = x + rng.int(5) - 2, ny = y + rng.int(5) - 2;
      if (inArea(nx, ny)) cells.add(key(nx, ny));
    }
  }
  let cur = { cells, a: analyse(cells) };
  cur.s = score(cur.a, cfg);
  let best = cur;
  for (let it = 0; it < cfg.iters; it++) {
    const c = new Set(cur.cells), list = [...c];
    const victim = list[rng.int(list.length)];
    c.delete(victim);
    for (let t = 0; t < 20; t++) {
      let x, y;
      if (rng.chance(0.15)) { x = lo + rng.int(cfg.area); y = lo + rng.int(cfg.area); }
      else { const [bx, by] = parse(list[rng.int(list.length)]); x = bx + rng.int(5) - 2; y = by + rng.int(5) - 2; }
      const k = key(x, y);
      if (inArea(x, y) && !c.has(k) && k !== victim) { c.add(k); break; }
    }
    if (c.size !== cur.cells.size) continue;
    const a = analyse(c), sc = score(a, cfg);
    const temp = 2 * (1 - it / cfg.iters);       // accept a few worse moves early on, to explore
    if (sc >= cur.s || rng.next() < Math.exp((sc - cur.s) / Math.max(0.01, temp))) {
      cur = { cells: c, a, s: sc };
      if (sc > best.s) best = cur;
    }
  }
  return best;
}

const lonelyCells = (cells) => [...cells].filter((k) => { const [x, y] = parse(k); return neighbours(cells, x, y) === 0; }).length;

// Hard rules every puzzle must meet.
function acceptable(start, a, cfg) {
  if (start.size < cfg.live[0] || start.size > cfg.live[1]) return false;
  if (!a.next.size || !inBoard(a.next, cfg.size) || sameCells(start, a.next)) return false;
  if (a.isolated > 1) return false;
  const changes = a.born + a.die;
  if (changes < cfg.changes[0] || changes > cfg.changes[1]) return false;
  if (changes >= 3 && (!a.survive || !a.die || !a.born)) return false;
  if (cfg.all && (!a.crowded || !a.lonely)) return false;
  return true;
}

// Same seed + same difficulty = same puzzle, always (that's what makes puzzle codes work).
export function makePuzzle(seed, cfg, onProgress) {
  if (cfg.custom) {
    const r = makeCustom(seed, cfg.w, cfg.h, onProgress);
    const changes = r.born.length + r.die.length;
    return {
      size: cfg.size, w: cfg.w, h: cfg.h, custom: true, slack: Math.max(6, Math.round(changes * 0.02)),
      frames: [r.start, r.next], answer: { survive: r.survive, die: r.die, born: r.born },
    };
  }
  const rng = makeRng(`${cfg.id}:${seed}`);
  for (let tries = 0; tries < 60; tries++) {
    const r = search(rng, cfg);
    if (acceptable(r.cells, r.a, cfg)) return build(r.cells, r.a.next, cfg.size, cfg.slack);
  }
  return fromTutorial(TUTORIAL[4]);   // never expected; keeps the game playable
}

function build(start, next, size, slack = 1) {
  const o = outcome(start, next);
  return {
    size, w: size, h: size, slack,
    frames: [[...start], [...next]],
    answer: { survive: [...o.survive], die: [...o.die], born: [...o.born] },
  };
}

export function fromTutorial(t) {
  const start = fromList(t.cells);
  return { ...build(start, step(start), t.size), title: t.title };
}

export const puzzleShape = (p) => shapeKey(new Set(p.frames[0]));
// The daily gets harder through the week: Easy on Monday up to Extreme on Sunday.
const DAILY_WEEK = ["extreme", "easy", "medium", "medium", "hard", "hard", "very-hard"];   // Sunday first
export function dailyDifficulty(dateStr) {
  const [y, m, d] = dateStr.split("-").map(Number);
  return difficulty(DAILY_WEEK[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]);
}
export const dailyPuzzle = (dateStr) => makePuzzle(`daily-${dateStr}`, dailyDifficulty(dateStr));

// Rush starts very easy and gets harder as you go.
export const rushConfig = (index) => difficulty(index < 5 ? "very-easy" : index < 12 ? "easy" : "medium");

// ---------- Endless: one pattern, step after step ----------
// The board edge is a wall: cells outside it never exist.
export const ENDLESS_SIZE = 8;
export const ENDLESS_SLACK = 2;

export function stepWalled(cells, size) {
  const next = step(cells);
  for (const k of next) {
    const [x, y] = parse(k);
    if (x < 0 || y < 0 || x >= size || y >= size) next.delete(k);
  }
  return next;
}

const signature = (cells) => [...cells].sort().join(";");

// How many steps a pattern keeps changing before it dies or repeats itself.
export function lifetime(cells, size, cap = 60) {
  const seen = new Set([signature(cells)]);
  let c = cells;
  for (let g = 0; g < cap; g++) {
    const next = stepWalled(c, size);
    const sig = signature(next);
    if (!next.size || seen.has(sig)) return g;
    seen.add(sig);
    c = next;
  }
  return cap;
}

// Picks a starting pattern that evolves for a long time (30–60 steps).
export function endlessStart(seed, size = ENDLESS_SIZE) {
  const rng = makeRng(seed);
  let best = null;
  for (let tries = 0, found = 0; tries < 400 && found < 6; tries++) {
    const cells = new Set();
    const want = Math.round(size * size * (0.2 + rng.next() * 0.12));
    for (let t = 0; t < 400 && cells.size < want; t++) cells.add(key(1 + rng.int(size - 2), 1 + rng.int(size - 2)));
    if (lonelyCells(cells) > 2) continue;
    const life = lifetime(cells, size);
    if (!best || life > best.life) best = { cells, life };
    if (life >= 30) found++;
  }
  return best.cells;
}

// One Endless round: predict the next step of `cells`. Null when the pattern has died out.
export function endlessRound(cells, size = ENDLESS_SIZE) {
  const next = stepWalled(cells, size);
  if (!next.size) return null;
  return build(cells, next, size, ENDLESS_SLACK);
}

// ---------- Scoring ----------
// marks: Map<"x,y", "survive" | "die" | "born">
export function grade(puzzle, marks) {
  const ans = puzzle.answer;
  const truth = new Map();
  for (const k of ans.survive) truth.set(k, "survive");
  for (const k of ans.die) truth.set(k, "die");
  for (const k of ans.born) truth.set(k, "born");
  const cells = new Map();          // "x,y" -> "ok" | "wrong" | "missed"
  for (const [k, t] of truth) {
    const m = marks.get(k);
    // Live cells count as surviving unless marked: an unmarked survivor is right
    // (no badge needed); green on a survivor is right too.
    if (t === "survive" && !m) continue;
    cells.set(k, m === t ? "ok" : m ? "wrong" : "missed");
  }
  for (const [k, m] of marks) if (!truth.has(k)) cells.set(k, "wrong");   // false birth
  let mistakes = 0;
  for (const v of cells.values()) if (v !== "ok") mistakes++;
  return { cells, mistakes, stars: starsFor(mistakes, puzzle.slack || 1) };
}

export function starsFor(mistakes, slack = 1) {
  if (mistakes === 0) return 3;
  if (mistakes <= slack) return 2;
  if (mistakes <= 2 * slack) return 1;
  return 0;
}

// ---------- Puzzle codes ----------
// A friend's puzzle is shared as a short code like HARD-K3QP-9MZ2X:
// the difficulty, an 8-character seed, and 1 check character (catches typos).
// Custom boards add their size: CUSTOM-75X100-K3QP-9MZ2X.
// The game rebuilds the exact board from the seed, so no links or servers are needed.
// If the generator ever changes, bump GENERATOR_VERSION: old codes then fail the
// check and the player is told the code is from another version.
export const GENERATOR_VERSION = 4;
const B32 = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";            // Crockford base32: no I, L, O, U
const WORDS = { "very-easy": "VEASY", easy: "EASY", medium: "MEDIUM", hard: "HARD", "very-hard": "VHARD", extreme: "EXTREME", custom: "CUSTOM" };
const WORD_TO_ID = Object.fromEntries(Object.entries(WORDS).map(([id, w]) => [w, id]));

export function newSeed(random = Math.random) {
  let s = "";
  for (let i = 0; i < 8; i++) s += B32[Math.floor(random() * 32)];
  return s;
}
const checkChar = (word, seed) => B32[hashString(`v${GENERATOR_VERSION}|${word}|${seed}`) % 32];

// dims: { w, h } for Custom boards.
export function puzzleCode(diffId, seed, dims) {
  const w = WORDS[diffId];
  const word = diffId === "custom" ? `${w}-${dims.w}X${dims.h}` : w;
  return `${word}-${seed.slice(0, 4)}-${seed.slice(4)}${checkChar(word, seed)}`;
}

// Finds a puzzle code in whatever was pasted. Returns { diffId, seed, dims? } or { error }.
export function readPuzzleCode(text) {
  const t = String(text || "").trim();
  if (!t) return { error: "Type or paste a puzzle code." };
  if (/https?:|:\/\/|www\./i.test(t)) return { error: "Links don't work here. Paste just the code, like HARD-K3QP-9MZ2X." };
  const up = t.toUpperCase();
  const fix = (s) => s.replace(/O/g, "0").replace(/[IL]/g, "1");
  let word, seed, check, dims;
  const c = up.match(/\bCUSTOM[\s-]*(\d{2,4})\s*[X×*]\s*(\d{2,4})[\s-]*([0-9A-Z]{4})[\s-]*([0-9A-Z]{4})([0-9A-Z])\b/);
  if (c) {
    dims = { w: +c[1], h: +c[2] };
    if (dims.w !== clampDim(dims.w) || dims.h !== clampDim(dims.h)) return { error: `Custom boards are ${CUSTOM_MIN} to ${CUSTOM_MAX} cells wide. Check the code.` };
    word = `CUSTOM-${dims.w}X${dims.h}`; seed = fix(c[3] + c[4]); check = fix(c[5]);
  } else {
    const m = up.match(/\b(VEASY|EASY|MEDIUM|HARD|VHARD|EXTREME)[\s-]*([0-9A-Z]{4})[\s-]*([0-9A-Z]{4})([0-9A-Z])\b/);
    if (!m) return { error: "That isn't a puzzle code. Codes look like HARD-K3QP-9MZ2X." };
    word = m[1]; seed = fix(m[2] + m[3]); check = fix(m[4]);
  }
  if ([...seed].some((ch) => !B32.includes(ch)) || checkChar(word, seed) !== check)
    return { error: "That code has a typo, or it's from a different version of the game." };
  return dims ? { diffId: "custom", seed, dims } : { diffId: WORD_TO_ID[word], seed };
}
