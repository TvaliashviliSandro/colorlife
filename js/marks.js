// What a marked cell shows: the player picks a set in Settings (all free).
// Colours always stay the same (red dies, yellow born, green survives); only the symbol changes.
import { icon, iconSVG } from "./icons.js";

export const MARK_SETS = [
  { id: "symbols", name: "Symbols", die: "close", born: "plus", survive: "dot" },
  { id: "life", name: "Life", die: "grave", born: "sprout", survive: "heart" },
  { id: "emoji", name: "Emoji", emoji: true, die: "💀", born: "🐣", survive: "💚" },
  // Births look different in shape, not just colour: a big yellow flag on an empty
  // square, like Minesweeper. Easy to spot from far away.
  { id: "flags", name: "Flags", die: "close", born: "flagfill", survive: "dot", bornFlag: true },
  { id: "colours", name: "Colours only", none: true },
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
  if (set.none) return "";
  if (set.emoji) return `<span class="emoji" aria-label="${WORD[m]}">${set[m]}</span>`;
  if (set.bornFlag && m === "born") return `<span class="flag-born">${icon("flagfill")}</span>`;
  return icon(set[m]);
}

// Canvas boards: an image of the symbol (null for emoji and colours only).
let images = {};
export function markImage(m, onLoad) {
  if (current.none || current.emoji) return null;
  if (!images[m]) {
    const img = new Image();
    img.onload = onLoad;
    img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(iconSVG(current[m], "rgba(0,0,0,0.45)"));
    images[m] = img;
  }
  return images[m].complete && images[m].naturalWidth ? images[m] : null;
}
