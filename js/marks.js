// What a marked cell shows: the player picks a set in Settings (all free).
// Colours always stay the same (red dies, yellow born, green survives); only the symbol changes.
import { icon, iconSVG } from "./icons.js";

export const MARK_SETS = [
  { id: "symbols", name: "Symbols", die: "close", born: "plus", survive: "dot" },
  { id: "life", name: "Life", die: "grave", born: "sprout", survive: "heart" },
  // Births look different in shape, not just colour: a big yellow shape on an empty
  // square (a flag, like Minesweeper). Easy to spot from far away.
  { id: "flags", name: "Flags", die: "close", born: "flagfill", survive: "dot", bornShape: true },
  { id: "sparkle", name: "Sparkle", die: "close", born: "sparkle", survive: "dot", bornShape: true },
  { id: "bubbles", name: "Bubbles", die: "close", born: "bubble", survive: "dot", bornShape: true },
  { id: "bigplus", name: "Big plus", die: "close", born: "bigplus", survive: "dot", bornShape: true },
  { id: "gems", name: "Gems", die: "close", born: "gem", survive: "dot", bornShape: true },
];
const WORD = { die: "dies", born: "born", survive: "survives" };

let current = MARK_SETS[0];
export const markSet = () => current;
export function setMarkSet(id) {
  current = MARK_SETS.find((m) => m.id === id) || MARK_SETS[0];
  images = {};
}

// HTML for the symbol of mark m ("die" | "born" | "survive").
export function markHTML(m, set = current) {
  if (set.bornShape && m === "born") return `<span class="flag-born" aria-label="${WORD[m]}">${icon(set.born)}</span>`;
  return icon(set[m]);
}

// Canvas boards: an image of the symbol, drawn in `color` (a dark tint by default).
let images = {};
export function markImage(m, onLoad, color = "rgba(0,0,0,0.45)") {
  const key = m + color;
  if (!images[key]) {
    const img = new Image();
    img.onload = onLoad;
    img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(iconSVG(current[m], color));
    images[key] = img;
  }
  return images[key].complete && images[key].naturalWidth ? images[key] : null;
}
