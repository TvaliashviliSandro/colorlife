// Playground patterns: saved on the device, and shared as a link.
// A pattern is written in the usual Life "RLE" text (b = empty, o = live, $ = next row,
// a number repeats what follows), e.g. a glider is "bo$2bo$3o". Short, and other
// Life programs can read it too.
import { key, parse } from "./life.js";

export const SHARE_MAX_CELLS = 2000;   // keeps links short enough for every chat app
const MAX_SIDE = 400;
const MAX_NAME = 30;
export const WEB_URL = "https://tvaliashvilisandro.github.io/colorlife/";

// Cells (a Set of "x,y") → { rle, w, h, count }, moved so the top-left is 0,0.
export function encode(cells) {
  if (!cells.size) return { rle: "", w: 0, h: 0, count: 0 };
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const pts = [...cells].map(parse);
  for (const [x, y] of pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  const rows = new Map();
  for (const [x, y] of pts) {
    if (!rows.has(y)) rows.set(y, []);
    rows.get(y).push(x - x0);
  }
  const run = (n, c) => (n > 1 ? n : "") + c;
  let out = "", blank = 0;
  for (let y = y0; y <= y1; y++) {
    const xs = (rows.get(y) || []).sort((a, b) => a - b);
    if (y > y0) blank++;
    if (!xs.length) continue;
    if (blank) { out += run(blank, "$"); blank = 0; }
    let pos = 0, i = 0;
    while (i < xs.length) {
      let j = i;
      while (j + 1 < xs.length && xs[j + 1] === xs[j] + 1) j++;
      if (xs[i] > pos) out += run(xs[i] - pos, "b");
      out += run(j - i + 1, "o");
      pos = xs[j] + 1; i = j + 1;
    }
  }
  return { rle: out, w: x1 - x0 + 1, h: y1 - y0 + 1, count: cells.size };
}

// RLE → Set of "x,y" (top-left at 0,0), or null if it isn't a pattern we can show.
export function decode(rle) {
  if (typeof rle !== "string") return null;
  rle = rle.replace(/\s+/g, "").replace(/!$/, "");
  if (!rle || !/^[0-9bo$]+$/.test(rle) || rle.length > 20000) return null;
  const cells = new Set();
  let x = 0, y = 0, n = "";
  for (const c of rle) {
    if (c >= "0" && c <= "9") { n += c; if (n.length > 4) return null; continue; }
    const k = n ? +n : 1; n = "";
    if (c === "b") x += k;
    else if (c === "o") { for (let i = 0; i < k; i++) cells.add(key(x + i, y)); x += k; }
    else { y += k; x = 0; }
    if (x > MAX_SIDE || y > MAX_SIDE || cells.size > SHARE_MAX_CELLS * 2) return null;
  }
  return cells.size ? cells : null;
}

export const cleanName = (s) => String(s || "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, MAX_NAME);

// The link a friend opens: the web version starts the playground with this pattern.
export function patternLink(rle, name) {
  const n = cleanName(name);       // RLE is already link-safe, so it stays readable
  return WEB_URL + "#pattern=" + rle + (n ? "&name=" + encodeURIComponent(n) : "");
}

// A pasted link (or bare RLE) → { cells, name }, or null.
export function readPatternLink(text) {
  text = String(text || "").trim();
  const hash = text.includes("#") ? text.slice(text.indexOf("#") + 1) : null;
  if (hash !== null) {
    const q = new URLSearchParams(hash);
    const cells = decode(q.get("pattern"));
    return cells ? { cells, name: cleanName(q.get("name")) } : null;
  }
  const cells = decode(text);
  return cells ? { cells, name: "" } : null;
}
