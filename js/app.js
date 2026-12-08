// Color Life — "predict the next step" puzzle game.
// PLAYTEST BUILD: ads and purchases are mocked (fake ad screen, fake Google Play sheet),
// and every player gets a big pile of coins to try abilities and continues.
import {
  DIFFICULTIES, difficulty, TUTORIAL, fromTutorial, makePuzzle, puzzleShape, dailyPuzzle, dailyDifficulty, rushConfig, grade,
  endlessStart, endlessRound, ENDLESS_SIZE, puzzleCode, readPuzzleCode, newSeed, puzzleConfig, clampDim, CUSTOM_MIN, CUSTOM_MAX,
} from "./puzzles.js";
import { createBoardCanvas } from "./boardcanvas.js";
import { MARK_SETS, markSet, setMarkSet, markHTML } from "./marks.js";
import { key, parse, neighbours, step } from "./life.js";
import * as store from "./store.js";
import { THEMES, APPEARANCES, FREE, applyTheme, previewVars } from "./themes.js";
import { openPlayground, closePlayground, playgroundCells, loadPattern } from "./playground.js";
import { encode, decode, patternLink, readPatternLink, cleanName, SHARE_MAX_CELLS } from "./patterns.js";
import { createSim } from "./sim.js";
import { icon, hydrateIcons } from "./icons.js";
import { canRemind, askReminderPermission, scheduleReminders } from "./notify.js";
import { NATIVE, initAds, showRewardedAd, initBilling, PACKS, priceOf, buyPack as buyPackNative } from "./monetize.js";

const $ = (id) => document.getElementById(id);
const RUSH_MS = 60_000;
const HEARTS = 3;
const AD_COINS = 50, AD_COINS_PER_DAY = 5, DAILY_BONUS = 100;
const PLAY_COINS = { "very-easy": 6, easy: 8, medium: 12, hard: 18, "very-hard": 25, extreme: 35, custom: 10 };
// Custom boards pay by how much changes on them: about 1 coin for every 3 changes.
const playCoins = () => {
  if (G.diff !== "custom") return PLAY_COINS[G.diff];
  const a = G.puzzle.answer;
  return Math.max(10, Math.min(3000, Math.round((a.die.length + a.born.length) / 3)));
};

hydrateIcons();
const S = store.load();
applyTheme(S.theme);
setMarkSet(S.markSet);
S.markSet = markSet().id;     // sets that were removed fall back to Symbols
store.save(S);

let G = null;              // the puzzle / run being played
let current = "home";
let rushTimer = null;

// ---------- Helpers ----------
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const buzz = (ms) => { try { navigator.vibrate?.(ms); } catch (_) {} };
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const coinsHTML = (n) => `<span class="coins-val">${icon("coin", "coin")}${n.toLocaleString()}</span>`;
const heartsRow = (n, max = HEARTS) =>
  icon("heart", "fill heart-on").repeat(Math.max(0, n)) + icon("heart", "heart-off").repeat(Math.max(0, max - n));
const setStars = (el, n) => {
  el.hidden = n === null;
  [...el.children].forEach((s, i) => s.classList.toggle("on", n !== null && i < n));
};

let toastTimer;
function toast(msg, ms = 1900) {
  const t = $("toast");
  t.innerHTML = msg;
  t.hidden = false;
  t.style.animation = "none"; void t.offsetWidth; t.style.animation = "";
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), ms);
}
function spend(cost) {
  if (S.coins < cost) return false;
  S.coins -= cost;
  store.save(S);
  refreshCoins();
  return true;
}
function earn(n) {
  S.coins += n;
  store.save(S);
  refreshCoins();
}

// ---------- Navigation (also makes Android's back button work) ----------
const SCREENS = ["home", "game", "themes", "playground", "difficulty", "shop", "leaders"];
const MODALS = ["rules", "lesson", "continueModal", "endModal", "buyModal", "intro", "resumeModal", "codeModal", "customModal", "repairModal", "remindModal", "setupModal"];
// Page changes: a transparent layer blocks extra taps for a moment, and a spinner
// appears if the change takes longer than a blink (e.g. rewinding history on Android).
let navTimer, navGuard, awaitingPop = false;
function navBusy(maxMs = 1200) {
  const l = $("loader");
  l.hidden = false;
  l.classList.remove("visible");
  clearTimeout(navTimer); clearTimeout(navGuard);
  navTimer = setTimeout(() => l.classList.add("visible"), 250);
  navGuard = setTimeout(navDone, maxMs);
}
function navDone() {
  clearTimeout(navTimer); clearTimeout(navGuard);
  awaitingPop = false;
  $("loader").hidden = true;
  $("loader").classList.remove("visible");
}
function show(id) {
  for (const s of SCREENS) $(s).hidden = s !== id;
  current = id;
  refresh();
  if (!awaitingPop) { clearTimeout(navGuard); navGuard = setTimeout(navDone, 220); }
}
function go(id) {
  navBusy();
  if (id !== current) history.pushState({ s: id, d: (history.state?.d || 0) + 1 }, "");
  show(id);
}
function back() {
  navBusy();
  awaitingPop = true;
  history.back();
}
function leaveScreen() {
  loadToken++;                 // a board still being built is no longer wanted
  saveProgress();
  stopRush();
  closePlayground();
  endSim.stop();
  G = null;
  for (const m of MODALS) $(m).hidden = true;
}
// Home shows instantly; the browser history catches up in the background.
function goHomeNow() {
  const d = history.state?.d || 0;
  navBusy();
  leaveScreen();
  if (d > 0) awaitingPop = true;
  show("home");
  if (d > 0) history.go(-d);
}
history.replaceState({ s: "home", d: 0 }, "");
window.addEventListener("popstate", (e) => {
  if (awaitingPop) setTimeout(navDone, 150);
  const target = e.state?.s || "home";
  if (target === "game" && G) {             // back from the shop to a puzzle in progress
    show("game");
    if (G.reopenContinue) { G.reopenContinue = false; showContinue(); }
    return;
  }
  leaveScreen();
  show(["home", "difficulty", "themes", "shop", "leaders"].includes(target) ? target : "home");
});
document.querySelectorAll("[data-back]").forEach((b) => (b.onclick = back));
document.querySelectorAll("[data-shop]").forEach((b) => (b.onclick = openShop));

// ---------- Status ----------
function refreshCoins() {
  for (const id of ["homeCoins", "diffCoins", "themeCoins", "shopCoins", "gameCoins"]) $(id).innerHTML = coinsHTML(S.coins);
  if (current === "game" && G) renderAbilities();
}

function refresh() {
  refreshCoins();
  if (current === "home") refreshHome();
  if (current === "themes") renderThemes();
  if (current === "difficulty") renderDifficulties();
  if (current === "leaders") renderLeaders();
  if (current === "shop") renderShop();
  if (current === "game" && G?.puzzle) updateBar();
}

function refreshHome() {
  $("playSub").textContent = S.tutorialDone
    ? `Choose a difficulty · last: ${difficulty(S.lastDifficulty).name}`
    : "Starts with a quick 4-step tutorial";
  const d = store.today(), n = store.dailyNumber(d), done = S.daily.results[d];
  $("dailySub").textContent = done ? `#${n} done · ${done.stars}/3 stars · new one tomorrow` : `#${n} · ${dailyDifficulty(d).name} · today's puzzle is ready`;
  $("dailyBtn").classList.toggle("done", !!done);
  $("endlessSub").textContent = S.endlessBest ? `One pattern, step after step · best ${plural(S.endlessBest, "step")}` : "One pattern, step after step";
  $("rushSub").textContent = `60 seconds · best ${S.rushBest}`;
  $("statDaily").textContent = store.currentDailyStreak(S, d);
  $("shopPing").hidden = S.dailyBonus === d;          // red dot: today's free 100 coins are waiting (ads never get one)
  const broken = store.repairableStreak(S, d);
  $("repairCard").hidden = !broken;
  if (broken) {
    $("repairCardTitle").textContent = `Repair your ${broken}-day streak`;
    $("repairCardText").textContent = store.freeRepairLeft(S, d) ? "You missed yesterday. Your free monthly repair is ready." : `You missed yesterday. Repair it for ${store.REPAIR_COST} coins.`;
  }
  // After the first daily: offer the evening reminder once (Android app only).
  if (done && S.reminders === null && canRemind() && $("endModal").hidden) setTimeout(() => { if (current === "home") $("remindModal").hidden = false; }, 400);
  $("statPerfect").textContent = S.perfectStreak;
  $("statStars").textContent = S.totalStars;
}

// ---------- Board rendering ----------
const outcomeMap = (p) => {
  const m = new Map();
  for (const t of ["survive", "die", "born"]) for (const k of p.answer[t]) m.set(k, t);
  return m;
};
const changedCells = (a, b) => {
  const out = new Set();
  for (const k of a) if (!b.has(k)) out.add(k);
  for (const k of b) if (!a.has(k)) out.add(k);
  return out;
};
const BADGE = { ok: "check", wrong: "close", missed: "plus" };

function cellHTML(k, x, y, live, o, delay) {
      let cls = "cell";
      if (live.has(k)) cls += " live";
      const m = o.marks?.get(k); if (m) cls += " m-" + m;
      const out = o.outcome?.get(k); if (out) cls += " o-" + out;
      if (o.flip?.has(k)) cls += " flip";
      if (o.locked?.has(k)) cls += " locked";
      if (o.scan?.has(k)) cls += " scan";
      const r = o.results?.get(k) || (o.flags?.has(k) ? "wrong" : null);
      // A missed change is a death (live cell left unmarked) or a birth: show which.
      const missedDie = r === "missed" && (o.outcome ? o.outcome.get(k) === "die" : live.has(k));
      if (r === "missed") cls += missedDie ? " missed missed-die" : " missed";
      if (r === "wrong") cls += " is-wrong";
      let inner = m ? `<span class="glyph">${markHTML(m)}</span>` : "";
      if (r) inner += `<span class="badge ${r}${missedDie ? " die" : ""}">${icon(missedDie ? "close" : BADGE[r])}</span>`;
      if (o.locked?.has(k)) inner += `<span class="lock-dot">${icon("lock")}</span>`;
      if (o.counts) inner += `<span class="count${o.countStyle ? " " + o.countStyle : ""}">${neighbours(o.counts, x, y)}</span>`;
      return `<div class="${cls}" data-k="${k}"${delay ? ` style="--d:${(x + y) * 35}ms"` : ""}>${inner}</div>`;
}
function renderBoard(el, size, live, o = {}) {
  el.style.setProperty("--n", size);
  let html = "";
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) html += cellHTML(key(x, y), x, y, live, o, true);
  el.innerHTML = html;
}
// Custom boards are drawn on a canvas (see boardcanvas.js); the rest use one element per cell.
const bigBoard = createBoardCanvas($("bigBoard"));
const isBig = () => !!G?.puzzle?.custom;
function paintBoard(live, o = {}) {
  if (isBig()) bigBoard.setState(live, o);
  else renderBoard($("board"), G.puzzle.size, live, o);
}

function solveOptions() {
  const counter = Date.now() < G.countUntil;
  return {
    marks: G.marks, flags: G.flags, locked: G.locked,
    scan: G.scan,
    // The Counter ability shows big numbers; the tutorial always shows small ones in the corner.
    counts: counter || G.mode === "tutorial" ? G.start : null,
    countStyle: counter ? "" : "corner",
  };
}
function renderSolve() {
  if (G.comparing) { paintBoard(G.start); return; }
  paintBoard(G.start, solveOptions());
  if (isBig()) drawMiniOverview();
}
// Redraws just one cell (after a tap).
function renderCell(k) {
  if (isBig()) { bigBoard.updateCells([k]); drawMiniOverview(); return; }
  const [x, y] = parse(k), n = G.puzzle.size;
  const el = $("board").children[y * n + x];
  if (!el || G.comparing) return renderSolve();
  el.outerHTML = cellHTML(k, x, y, G.start, solveOptions(), false);
}

// ---------- Minimap: the starting white blocks, following the board's zoom ----------
function renderMini() {
  $("minimap").classList.toggle("big", isBig());
  if (isBig()) {
    // Custom boards: an overview of the whole board with a frame around what you're looking at.
    $("miniBoard").style.setProperty("--n", 1);
    $("miniBoard").innerHTML = '<canvas class="mini-canvas"></canvas>';
  } else renderBoard($("miniBoard"), G.puzzle.size, G.start);
  syncMini();
}
function syncMini() {
  if (isBig()) { $("miniBoard").style.transform = ""; drawMiniOverview(); return; }
  const f = $("miniViewport").clientWidth / ($("boardViewport").clientWidth || 1);
  $("miniBoard").style.transform = zoom.scale === 1 ? "" : `translate(${zoom.tx * f}px, ${zoom.ty * f}px) scale(${zoom.scale})`;
}
let miniBox = null;
function drawMiniOverview() {
  const cv = $("miniBoard").querySelector("canvas");
  if (cv && G?.puzzle) miniBox = bigBoard.overview(cv);
}
// Press and hold the minimap to show the starting board on the big board too.
(() => {
  const mm = $("minimap");
  let downAt = 0, holdTimer = null;
  const on = () => {
    downAt = Date.now();
    clearTimeout(holdTimer);
    if (!G?.puzzle || !["solve", "target"].includes(G.phase)) return;
    holdTimer = setTimeout(() => {
      G.comparing = true;
      $("boardViewport").classList.add("comparing");
      renderSolve();
    }, 220);
  };
  const off = () => {
    clearTimeout(holdTimer);
    if (!G?.comparing) return;
    G.comparing = false;
    $("boardViewport").classList.remove("comparing");
    renderSolve();
  };
  mm.addEventListener("pointerdown", on);
  for (const ev of ["pointerup", "pointerleave", "pointercancel"]) mm.addEventListener(ev, off);
  mm.addEventListener("click", (e) => {
    if (Date.now() - downAt >= 300) return;
    if (!isBig()) { toast("This is how the board started. Hold it to compare on the big board."); return; }
    // Custom board: jump to the spot you tapped.
    if (!miniBox) return;
    const r = $("miniViewport").getBoundingClientRect();
    const fx = (e.clientX - r.left - miniBox.bx) / miniBox.bw, fy = (e.clientY - r.top - miniBox.by) / miniBox.bh;
    const vp = $("boardViewport"), c0 = baseCell(), p = G.puzzle;
    zoom.scale = Math.max(zoom.scale, comfyZoom());
    zoom.tx = vp.clientWidth / 2 - fx * p.w * c0 * zoom.scale;
    zoom.ty = vp.clientHeight / 2 - fy * p.h * c0 * zoom.scale;
    applyZoom(true);
  });
  mm.addEventListener("contextmenu", (e) => e.preventDefault());
})();

// ---------- Tutorial lessons (popup before each of the 4 tutorial puzzles) ----------
// Each popup plays a little demo on a 3×3 grid: count the middle cell's neighbours,
// tap it, see the next step. Then the player does the same on the real board.
// Grids: middle cell = index 4. "on" = live, "" = empty.
const TAP = {
  survive: () => `<span class="tap-demo"><span class="on"></span>${icon("chevron", "tiny")}<span class="on"></span></span><span>Live cells <b>survive</b> unless you tap them</span>`,
  die: () => `<span class="tap-demo"><span class="on"></span>${icon("chevron", "tiny")}<span class="die">${markHTML("die")}</span></span><span>Tap a live cell <b>once</b>: dies</span>`,
  born: () => `<span class="tap-demo"><span></span>${icon("chevron", "tiny")}<span class="born">${markHTML("born")}</span></span><span>Tap an <b>empty</b> square: born</span>`,
};
const LESSONS = [
  { title: "Lonely cells die",
    before: ["on", "", "", "", "on", "", "", "", ""], result: "die", why: "only 1 neighbour", tap: "Tap it once: it dies",
    body: "Each cell counts its <b>8 neighbours</b>. <b>0 or 1</b>? It dies.",
    how: ["die", "survive"] },
  { title: "Birth",
    before: ["on", "", "on", "", "", "", "", "on", ""], result: "born", why: "exactly 3 neighbours", tap: "Tap it: it's born",
    body: "An empty square with <b>exactly 3</b> neighbours comes to life.",
    how: ["born", "survive"] },
  { title: "Crowded cells die",
    before: ["on", "", "on", "", "on", "", "on", "", "on"], result: "die", why: "4 neighbours: too many", tap: "Tap it once: it dies",
    body: "<b>4 or more</b> neighbours: dies. <b>2 or 3</b>: survives.",
    how: ["die", "born"] },
  { title: "Put it all together",
    rules: true,
    body: "Use every rule at once. A wrong Check shows your mistakes.",
    how: ["die", "born", "survive"] },
];

function lessonExample(L) {
  if (L.rules) {
    return `<ul class="lesson-rules">
      <li><i class="sw die"></i><span><b>0–1</b> neighbours: dies</span></li>
      <li><i class="sw survive"></i><span><b>2–3</b> neighbours: survives</span></li>
      <li><i class="sw die"></i><span><b>4+</b> neighbours: dies</span></li>
      <li><i class="sw born"></i><span>empty + <b>exactly 3</b>: born</span></li></ul>`;
  }
  return `<div class="lesson-demo"><div class="mini big demo" id="lessonDemo"></div><p class="demo-caption" id="lessonCaption"></p></div>`;
}

// The demo loop: 0 look · 1 count the neighbours · 2 tap · 3 next step.
let demoTimer = null;
function startLessonDemo(L) {
  clearInterval(demoTimer);
  if (L.rules) return;
  const n = L.before.filter((c, i) => c && i !== 4).length;
  let f = 0;
  const draw = () => {
    const cells = L.before.map((c, i) => {
      if (i === 4) {
        if (f === 2) return `<i class="${L.result} tapped">${markHTML(L.result)}</i>`;
        if (f === 3) return `<i class="${L.result === "born" ? "on pop" : "gone"}"></i>`;
        return `<i class="${c}${f === 1 ? " focus" : ""}">${f === 1 ? `<b class="nb-count">${n}</b>` : ""}</i>`;
      }
      return `<i class="${c}${f === 1 && c ? " nb" : ""}"></i>`;
    });
    $("lessonDemo").innerHTML = cells.join("");
    $("lessonCaption").innerHTML = [
      "Look at the middle square",
      `It has <b>${L.why}</b>…`,
      `…so: <b>${L.tap}</b>`,
      L.result === "born" ? "Next step: a new cell!" : "Next step: it's gone",
    ][f];
    f = (f + 1) % 4;
  };
  draw();
  demoTimer = setInterval(() => { if ($("lesson").hidden) clearInterval(demoTimer); else draw(); }, 1500);
}

function showLesson(n) {
  const L = LESSONS[n - 1];
  showPopup({
    step: `Lesson ${n} of ${LESSONS.length}`, title: L.title, example: lessonExample(L),
    body: L.body, how: L.how.map((t) => `<p>${TAP[t]()}</p>`).join(""), button: "Let's try",
  });
  startLessonDemo(L);
}

function showPopup({ step, title, example = "", body, how, button }) {
  $("lessonStep").textContent = step;
  $("lessonTitle").textContent = title;
  $("lessonExample").innerHTML = example;
  $("lessonBody").innerHTML = body;
  $("lessonHow").innerHTML = how;
  $("lessonGo").textContent = button;
  const m = $("lesson");
  m.hidden = false;
  m.firstElementChild.style.animation = "none"; void m.offsetWidth; m.firstElementChild.style.animation = "";
  $("lessonGo").focus();
}
const closeLesson = () => { $("lesson").hidden = true; clearInterval(demoTimer); };
$("lessonGo").onclick = closeLesson;

// ---------- Abilities ----------
const ABILITIES = [
  { id: "peek", name: "Peek", icon: "search", cost: 15, target: "cell", desc: "Reveals the answer for one cell." },
  { id: "counter", name: "Counter", icon: "hash", cost: 20, desc: "Shows every cell's live-neighbour count for 6 seconds." },
  { id: "paintball", name: "Paintball", icon: "splat", cost: 40, target: "cell", desc: "Reveals a 3×3 area around the cell you tap." },
  { id: "rocket", name: "Rocket", icon: "rocket", cost: 45, target: "line", desc: "Reveals a whole row or column (on big boards: the part on screen)." },
  { id: "scan", name: "Birth scan", icon: "radar", cost: 50, desc: "Outlines every cell that will be born (on big boards: the ones on screen)." },
  { id: "shield", name: "Shield", icon: "shield", cost: 30, desc: "Your next wrong Check doesn't cost a heart." },
];
const STARTER_GIFT = { peek: 3, paintball: 2, shield: 1 };
const abilityById = (id) => ABILITIES.find((a) => a.id === id);
const abilitiesOn = () => G && ["play", "shared", "daily", "endless"].includes(G.mode);

$("abilityHelp").innerHTML = ABILITIES.map((a) =>
  `<li><span class="mode-dot">${icon(a.icon)}</span><span><b>${a.name}</b> ${a.desc} <span class="cost">${coinsHTML(a.cost)}</span></span></li>`).join("")
  + `<li><span class="mode-dot">${icon("bolt")}</span><span>Abilities can't be used in Rush. A shared Daily result says how many you used.</span></li>`;

function renderAbilities() {
  const bar = $("abilities");
  bar.hidden = !abilitiesOn() || G.phase === "target" || G.phase === "done";
  if (bar.hidden) return;
  const busy = G.phase !== "solve";
  bar.innerHTML = ABILITIES.map((a) => {
    const active = (a.id === "shield" && G.shield) || (a.id === "scan" && G.scan && !isBig()) || (a.id === "counter" && Date.now() < G.countUntil);
    const free = freeLeft(a.id), poor = !active && !free && S.coins < a.cost;
    return `<button class="ability${active ? " active" : ""}${poor ? " poor" : ""}" data-ability="${a.id}" ${busy ? "disabled" : ""}>
      ${icon(a.icon)}<span class="ab-name">${a.name}</span><span class="ab-cost">${free ? `<span class="ab-free">Free ×${free}</span>` : coinsHTML(a.cost)}</span></button>`;
  }).join("");
  bar.querySelectorAll("[data-ability]").forEach((b) => (b.onclick = () => useAbility(b.dataset.ability)));
}

function useAbility(id) {
  const a = abilityById(id);
  if (G.phase !== "solve") return;
  if ((id === "shield" && G.shield) || (id === "scan" && G.scan && !isBig())) { toast(`${a.name} is already active`); return; }
  // Big boards: Birth scan and Rocket only cover what's on screen, so zoom in first.
  if (isBig() && (id === "scan" || id === "rocket")) {
    const v = visibleCells();
    if ((v.x1 - v.x0) * (v.y1 - v.y0) > ON_SCREEN_MAX ** 2) { toast(`Zoom in first: on big boards ${a.name} only covers what's on screen (up to ${ON_SCREEN_MAX}×${ON_SCREEN_MAX} cells).`, 3200); return; }
  }
  if (!freeLeft(a.id) && S.coins < a.cost) { toast("Not enough coins"); openShop(); return; }
  if (a.target) {
    G.phase = "target";
    G.target = { id, orient: "row" };
    $("targetText").innerHTML = `${icon(a.icon)}<span>${id === "rocket" ? "Tap a cell to reveal its whole" : id === "paintball" ? "Tap the centre of a 3×3 area" : "Tap a cell to reveal it"}</span>`;
    $("targetFlip").hidden = id !== "rocket";
    $("targetFlip").textContent = "row";
    $("targetBanner").hidden = false;
    renderAbilities();
    return;
  }
  charge(a);
  if (id === "counter") {
    G.countUntil = Date.now() + 6000;
    const game = G;
    setTimeout(() => { if (G === game && G.phase !== "done") { renderSolve(); renderAbilities(); } }, 6050);
  }
  if (id === "scan") {
    const v = visibleCells(), inView = (k) => { const [x, y] = parse(k); return x >= v.x0 && x < v.x1 && y >= v.y0 && y < v.y1; };
    G.scan = new Set([...(G.scan || []), ...G.puzzle.answer.born.filter(inView)]);
  }
  if (id === "shield") { G.shield = true; updateBar(); }
  toast(`${a.name}: ${a.desc}`);
  renderSolve();
  renderAbilities();
}

// The cells currently on screen (the whole board unless it's a zoomed custom board).
const ON_SCREEN_MAX = 40;
function visibleCells() {
  const { w, h } = G.puzzle;
  if (!isBig()) return { x0: 0, y0: 0, x1: w, y1: h };
  const vp = $("boardViewport"), cell = baseCell() * zoom.scale;
  return {
    x0: Math.max(0, Math.floor(-zoom.tx / cell)), x1: Math.min(w, Math.ceil((vp.clientWidth - zoom.tx) / cell)),
    y0: Math.max(0, Math.floor(-zoom.ty / cell)), y1: Math.min(h, Math.ceil((vp.clientHeight - zoom.ty) / cell)),
  };
}

const freeLeft = (id) => S.freeAbilities?.[id] || 0;
function charge(a) {
  if (freeLeft(a.id)) S.freeAbilities[a.id]--;      // starter gift first, then coins
  else spend(a.cost);
  G.used.push(a.id);
  S.abilityUses[a.id] = (S.abilityUses[a.id] || 0) + 1;
  store.save(S);
}

$("targetFlip").onclick = () => {
  G.target.orient = G.target.orient === "row" ? "column" : "row";
  $("targetFlip").textContent = G.target.orient;
};
$("targetCancel").onclick = cancelTarget;
function cancelTarget() {
  if (!G || G.phase !== "target") return;
  G.phase = "solve";
  $("targetBanner").hidden = true;
  renderAbilities();
}

function applyTarget(k) {
  const a = abilityById(G.target.id), { w, h } = G.puzzle;
  const [x, y] = parse(k);
  let cells = [];
  if (a.id === "peek") cells = [k];
  if (a.id === "paintball") for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) cells.push(key(x + dx, y + dy));
  if (a.id === "rocket") {
    const v = visibleCells();      // big boards: only the part of the line that's on screen
    if (G.target.orient === "row") for (let i = v.x0; i < v.x1; i++) cells.push(key(i, y));
    else for (let i = v.y0; i < v.y1; i++) cells.push(key(x, i));
  }
  cells = cells.filter((c) => { const [cx, cy] = parse(c); return cx >= 0 && cy >= 0 && cx < w && cy < h && !G.locked.has(c); });
  if (!cells.length) { toast("Those cells are already revealed"); return; }
  charge(a);
  for (const c of cells) {
    const t = G.truth.get(c);
    t ? G.marks.set(c, t) : G.marks.delete(c);
    G.locked.add(c);
    G.flags.delete(c);
  }
  G.phase = "solve";
  $("targetBanner").hidden = true;
  toast(`${a.name} revealed ${plural(cells.length, "cell")}`);
  renderSolve();
  renderAbilities();
}

// ---------- Puzzle setup ----------
function startPuzzle(puzzle) {
  Object.assign(G, {
    puzzle, start: new Set(puzzle.frames[0]), truth: outcomeMap(puzzle),
    marks: new Map(), flags: new Set(), locked: new Set(), scan: null, countUntil: 0,
    phase: "solve", target: null,
  });
  for (const m of ["endModal", "continueModal"]) $(m).hidden = true;
  endSim.stop();
  $("controls").hidden = false;
  $("doneBar").hidden = true;
  G.exploring = false;
  $("targetBanner").hidden = true;
  $("board").classList.remove("locked");
  G.comparing = false;
  $("board").hidden = isBig();
  $("bigBoard").hidden = !isBig();
  if (isBig()) bigBoard.setBoard(puzzle.w, puzzle.h);
  resetZoom();
  renderSolve();
  renderMini();
  renderAbilities();
  $("hint").innerHTML = hintFor();
  updateBar();
  if (G.mode === "tutorial") showLesson(G.step + 1);
  maybeZoomTip();
}

// ---------- Board zoom: pinch / wheel to zoom, drag to move ----------
const zoom = { scale: 1, tx: 0, ty: 0, pointers: new Map(), pinch: null, drag: null, suppressClick: false };
// Cell size in px with the whole board in view (custom boards).
const baseCell = () => {
  const vp = $("boardViewport"), p = G?.puzzle;
  return p ? Math.min(vp.clientWidth / p.w, vp.clientHeight / p.h) : 1;
};
// Small boards zoom up to 2.5×; custom boards until a cell is about 56 px wide.
const maxZoom = () => isBig() ? Math.max(2.5, 56 / baseCell()) : 2.5;
// Zoom where a custom board's cells are comfortable to tap (~40 px).
const comfyZoom = () => Math.min(maxZoom(), 40 / baseCell());

function applyZoom() {
  const vp = $("boardViewport"), w = vp.clientWidth, h = vp.clientHeight;
  zoom.scale = Math.min(maxZoom(), Math.max(1, zoom.scale));
  if (isBig()) {
    // Canvas board: centred while it fits, otherwise no empty space at the edges.
    const c0 = baseCell(), bw = G.puzzle.w * c0 * zoom.scale, bh = G.puzzle.h * c0 * zoom.scale;
    zoom.tx = bw <= w ? (w - bw) / 2 : Math.min(0, Math.max(w - bw, zoom.tx));
    zoom.ty = bh <= h ? (h - bh) / 2 : Math.min(0, Math.max(h - bh, zoom.ty));
    bigBoard.draw({ c0, scale: zoom.scale, tx: zoom.tx, ty: zoom.ty });
  } else {
    // keep the board covering the viewport: no empty space at the edges
    zoom.tx = Math.min(0, Math.max(w - w * zoom.scale, zoom.tx));
    zoom.ty = Math.min(0, Math.max(h - h * zoom.scale, zoom.ty));
    $("board").style.transform = zoom.scale === 1 ? "" : `translate(${zoom.tx}px, ${zoom.ty}px) scale(${zoom.scale})`;
  }
  $("zoomReset").hidden = zoom.scale < 1.05;
  vp.classList.toggle("zoomed", zoom.scale > 1.05);
  syncMini();
}
function resetZoom() {
  Object.assign(zoom, { scale: 1, tx: 0, ty: 0, pinch: null, drag: null });
  zoom.pointers.clear();
  applyZoom();
}
// Zoom to `scale`, keeping the board point under (px, py) in place.
function zoomAt(scale, px, py, from = zoom) {
  const bx = (px - from.tx) / from.scale, by = (py - from.ty) / from.scale;
  zoom.scale = Math.min(maxZoom(), Math.max(1, scale));
  zoom.tx = px - bx * zoom.scale;
  zoom.ty = py - by * zoom.scale;
  applyZoom();
}

(() => {
  const vp = $("boardViewport");
  const pos = (e) => { const r = vp.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  vp.addEventListener("pointerdown", (e) => {
    zoom.pointers.set(e.pointerId, pos(e));
    if (zoom.pointers.size === 1) { zoom.suppressClick = false; zoom.drag = { start: pos(e), tx: zoom.tx, ty: zoom.ty, moving: false }; }
    if (zoom.pointers.size === 2) {
      const [a, b] = [...zoom.pointers.values()];
      zoom.pinch = { dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, scale: zoom.scale, tx: zoom.tx, ty: zoom.ty };
      zoom.drag = null;
      zoom.suppressClick = true;
      try { vp.setPointerCapture(e.pointerId); } catch (_) {}
    }
  });
  vp.addEventListener("pointermove", (e) => {
    if (!zoom.pointers.has(e.pointerId)) return;
    const p = pos(e);
    zoom.pointers.set(e.pointerId, p);
    if (zoom.pinch && zoom.pointers.size >= 2) {
      const [a, b] = [...zoom.pointers.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      zoomAt(zoom.pinch.scale * dist / zoom.pinch.dist, (a.x + b.x) / 2, (a.y + b.y) / 2, zoom.pinch);
      hideZoomTip(true);
    } else if (zoom.drag && zoom.scale > 1.05) {
      const dx = p.x - zoom.drag.start.x, dy = p.y - zoom.drag.start.y;
      if (!zoom.drag.moving && Math.hypot(dx, dy) > 8) {
        zoom.drag.moving = true;
        zoom.suppressClick = true;
        try { vp.setPointerCapture(e.pointerId); } catch (_) {}
      }
      if (zoom.drag.moving) { zoom.tx = zoom.drag.tx + dx; zoom.ty = zoom.drag.ty + dy; applyZoom(); }
    }
  });
  const end = (e) => {
    zoom.pointers.delete(e.pointerId);
    if (zoom.pointers.size < 2) zoom.pinch = null;
    if (zoom.pointers.size === 0) {
      zoom.drag = null;
      if (zoom.scale < 1.05 && zoom.scale !== 1) resetZoom();
    }
  };
  vp.addEventListener("pointerup", end);
  vp.addEventListener("pointercancel", end);
  vp.addEventListener("wheel", (e) => {
    e.preventDefault();
    const p = pos(e);
    zoomAt(zoom.scale * Math.exp(-e.deltaY * 0.004), p.x, p.y);
    hideZoomTip(true);
  }, { passive: false });
  $("zoomReset").addEventListener("click", (e) => { e.stopPropagation(); resetZoom(); });
  $("zoomTipOk").addEventListener("click", (e) => { e.stopPropagation(); hideZoomTip(true); });
  window.addEventListener("resize", () => { if (G?.puzzle) applyZoom(); });
})();

// One-time hint the first time a big board (8×8 and up) appears.
function maybeZoomTip() {
  if (S.seenZoomTip || !G?.puzzle || G.puzzle.size < 8 || G.mode === "rush") return;
  $("zoomTip").hidden = false;
}
function hideZoomTip(seen) {
  if ($("zoomTip").hidden) return;
  $("zoomTip").hidden = true;
  if (seen) { S.seenZoomTip = true; store.save(S); }
}

// The hint above the board: small pictures with a few words, not sentences.
const chip = (visual, label) => `<span class="hint-chip">${visual}<span>${label}</span></span>`;
const tapPic = (from, to) => `<span class="tap-demo"><span class="${from}"></span>${icon("chevron", "tiny")}<span class="${to}">${markHTML(to)}</span></span>`;
const iconPic = (name) => `<span class="hint-ic">${icon(name)}</span>`;
function hintFor() {
  if (G.mode === "tutorial")
    return chip('<span class="tap-demo"><span class="count-pic">3</span></span>', "= live neighbours");
  if (G.mode === "endless" && G.endless.steps === 0)
    return chip(iconPic("infinity"), "Your answer is the next board") + chip(iconPic("lock"), "Edges are walls");
  if (isBig() && (G.mode === "shared" || (S.diffStats[G.diff]?.solved || 0) < 2))
    return chip(iconPic("search"), "Tap to zoom") + chip(iconPic("fit"), "Pinch out: see all") + chip(iconPic("eye"), "Minimap: tap to jump");
  const taps = chip(tapPic("on", "die"), "1 tap") + chip(tapPic("on", "survive"), "2 taps") + chip(tapPic("", "born"), "tap empty");
  if (G.mode === "shared") return chip(iconPic("hash"), "A friend's puzzle") + taps;
  if (G.mode === "daily" || (G.mode === "play" && (S.diffStats[G.diff]?.solved || 0) < 2))
    return taps + chip(icon("heart", "fill heart-on"), "wrong Check: −1");
  return "";
}

function updateBar() {
  const p = G.puzzle;
  // Hearts sit right above the board; the top bar keeps the title and a short status.
  const showHearts = ["play", "shared", "daily", "endless"].includes(G.mode);
  $("heartsRow").hidden = !showHearts;
  if (showHearts) $("heartsRow").innerHTML = heartsRow(G.hearts)
    + (G.shield ? `<span class="shield-on">${icon("shield")}Shield</span>` : "");
  if (G.mode === "tutorial") {
    $("gameTitle").textContent = "Tutorial";
    $("gameSub").textContent = `Lesson ${G.step + 1} of ${TUTORIAL.length} · ${TUTORIAL[G.step].title}`;
    $("gameStatus").innerHTML = icon("book");
  } else if (G.mode === "play" || G.mode === "shared") {
    const d = difficulty(G.diff);
    $("gameTitle").textContent = G.mode === "shared" ? `Friend's puzzle · ${d.name}` : d.name;
    $("gameSub").textContent = `${p.w}×${p.h} board · ${p.frames[0].length.toLocaleString()} blocks`;
    $("gameStatus").innerHTML = "";
  } else if (G.mode === "endless") {
    $("gameTitle").textContent = "Endless";
    $("gameSub").textContent = `Step ${G.endless.steps + 1}` + (S.endlessBest ? ` · best ${S.endlessBest}` : "");
    $("gameStatus").innerHTML = "";
  } else if (G.mode === "daily") {
    $("gameTitle").textContent = `Daily #${store.dailyNumber(G.date)}`;
    $("gameSub").textContent = new Date(G.date + "T12:00").toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" }) + ` · ${dailyDifficulty(G.date).name}`;
    $("gameStatus").innerHTML = `${icon("flame")}${store.currentDailyStreak(S, G.date)}`;
  } else {
    $("gameTitle").textContent = "Rush";
    $("gameSub").textContent = `Solved ${G.rush.score} · no abilities`;
    const now = G.rush.pausedAt || Date.now();
    $("gameStatus").innerHTML = `${icon("timer")}${Math.ceil(Math.max(0, G.rush.endAt - now) / 1000)}`;
  }
  $("gameStatus").hidden = !$("gameStatus").innerHTML.trim();   // no empty pill where the hearts used to be
  $("gameCoins").hidden = !abilitiesOn();                       // coins matter where abilities and continues do
}

// ---------- Painting ----------
$("board").addEventListener("click", (e) => {
  if (zoom.suppressClick) { zoom.suppressClick = false; return; }
  const c = e.target.closest(".cell");
  if (c && G) tapCell(c.dataset.k);
});
$("bigBoard").addEventListener("click", (e) => {
  if (zoom.suppressClick) { zoom.suppressClick = false; return; }
  if (!G?.puzzle || !isBig()) return;
  // Seen from far away: the first tap zooms in on that spot.
  if ((["solve", "target"].includes(G.phase) || G.exploring) && zoom.scale < comfyZoom() * 0.6) {
    const r = $("boardViewport").getBoundingClientRect();
    zoomAt(comfyZoom(), e.clientX - r.left, e.clientY - r.top);
    hideZoomTip(true);
    return;
  }
  const k = bigBoard.cellAt(e.clientX, e.clientY);
  if (k) tapCell(k);
});
function tapCell(k) {
  if (G.phase === "done" && G.exploring) { toast(explain(k, G.start, G.marks.get(k)), 4200); return; }
  if (G.phase === "target") { applyTarget(k); return; }
  if (G.phase !== "solve") return;
  if (G.locked.has(k)) { toast("Revealed by an ability"); return; }
  const cur = G.marks.get(k);
  // Live cell: die → survive (optional; unmarked already counts as surviving) → unmarked.
  // Empty cell: born → unmarked.
  const next = G.start.has(k)
    ? (cur === undefined ? "die" : cur === "die" ? "survive" : undefined)
    : (cur ? undefined : "born");
  next ? G.marks.set(k, next) : G.marks.delete(k);
  G.flags.delete(k);
  buzz(5);
  renderCell(k);
}

$("clearBtn").onclick = () => {
  if (G?.phase !== "solve") return;
  for (const k of [...G.marks.keys()]) if (!G.locked.has(k)) G.marks.delete(k);
  G.flags.clear();
  renderSolve();
};

// ---------- Checking ----------
$("checkBtn").onclick = check;

async function check() {
  if (!G || G.phase !== "solve") return;
  const p = G.puzzle;
  const res = grade(p, G.marks);
  if (G.mode === "rush") return rushChecked(res);
  if (res.mistakes === 0) return solved();

  // A wrong Check: flag the wrong marks (missed changes only as a count) and take a heart.
  const wrong = [], missed = [];
  for (const [k, v] of res.cells) (v === "wrong" ? wrong : v === "missed" ? missed : []).push(k);
  // Custom boards keep only the counts: a copy of a million-cell board per check is too much to save.
  G.attempts.push(isBig() ? { wrong: wrong.length, missed: missed.length } : {
    label: G.mode === "endless" ? `Step ${G.endless.steps + 1}` : "",
    start: [...G.start], size: p.size, marks: [...G.marks], wrong, missed,
  });
  G.flags = new Set(wrong);
  buzz([30, 40, 30]);
  const msg = [wrong.length ? `${plural(wrong.length, "wrong cell")} flagged` : "", missed.length ? `${plural(missed.length, "change")} missed somewhere` : ""].filter(Boolean).join(" · ");
  if (G.mode === "tutorial") {
    toast(`${msg}. Fix them and check again.`, 2600);
  } else if (G.shield) {
    G.shield = false;
    toast(`${icon("shield")} Shield saved your heart · ${msg}`, 2600);
  } else {
    G.hearts--;
    toast(`${msg} · −1 ${icon("heart", "fill heart-on")}`, 2600);
  }
  renderSolve();
  renderAbilities();
  updateBar();
  if (G.hearts <= 0) {
    G.phase = "out";
    renderAbilities();
    setTimeout(showContinue, 700);
  }
}

// ---------- Out of hearts: continue (ad first, then rising coin cost) ----------
const continueCost = () => 50 * 2 ** Math.max(0, G.continues - 1);

function showContinue() {
  if (!G || G.phase !== "out") return;
  const free = G.continues === 0;
  const cost = continueCost();
  $("continueText").textContent = free
    ? "Watch a short ad to get 1 more heart."
    : "Get 1 more heart. Each continue on this puzzle costs more.";
  const btn = $("continueBtn");
  btn.innerHTML = free ? `${icon("tv")}Watch ad · +1 heart` : S.coins >= cost ? `+1 heart for ${coinsHTML(cost)}` : `${icon("bag")}Get coins (need ${coinsHTML(cost)})`;
  btn.onclick = () => {
    if (free) {
      $("continueModal").hidden = true;
      showAd(() => restoreHearts(), "1 heart");
    } else if (spend(cost)) {
      $("continueModal").hidden = true;
      restoreHearts();
    } else {
      openShop();
    }
  };
  $("giveUpBtn").textContent = G.mode === "endless" ? "End the run" : "Give up and see the answer";
  $("continueModal").hidden = false;
}
function restoreHearts() {
  G.hearts = 1;
  G.continues++;
  G.phase = "solve";
  updateBar();
  renderAbilities();
  toast(`${icon("heart", "fill heart-on")} +1 heart`);
}
$("giveUpBtn").onclick = () => {
  $("continueModal").hidden = true;
  if (G.mode === "endless") endEndless();
  else finish(false);
};

// ---------- Mock rewarded ad ----------
const FAKE_ADS = [
  ["Totally Real Game 3", "Build your dream farm. Then build another one. Then another."],
  ["Crunchy Snacks Co.", "Snacks so crunchy you can hear them from here."],
  ["Mega Merge Saga", "Merge two things into a slightly bigger thing!"],
  ["Cloud Storage Pro", "Your photos, safely somewhere else."],
];
let adTimer;
async function showAd(onReward, reward) {
  if (NATIVE) {
    navBusy(30000);                           // block taps while the ad loads and plays
    const ok = await showRewardedAd();
    navDone();
    if (ok) onReward();
    else toast("No ad available right now. Try again in a moment.");
    return;
  }
  const [title, text] = FAKE_ADS[Math.floor(Math.random() * FAKE_ADS.length)];
  $("adTitle").textContent = title;
  $("adText").textContent = `${text} (Test ad: in the real app a 15–30 second video plays here.)`;
  const close = $("adClose");
  close.disabled = true;
  let left = 5;
  $("adTimer").textContent = `Reward in ${left}`;
  close.textContent = `Reward: ${reward}`;
  $("adModal").hidden = false;
  clearInterval(adTimer);
  adTimer = setInterval(() => {
    left--;
    $("adTimer").textContent = left > 0 ? `Reward in ${left}` : "Reward ready";
    if (left <= 0) { clearInterval(adTimer); close.disabled = false; close.innerHTML = `${icon("close")}Close ad · get ${reward}`; }
  }, 1000);
  close.onclick = () => { $("adModal").hidden = true; onReward(); };
}

// ---------- Finishing a puzzle ----------
const endSim = createSim($("endSim"), $("endSimCaption"));
function playEndSim() {
  endSim.play(new Set(G.puzzle.frames[1]), G.puzzle.w, G.puzzle.h);
  paintPause();
}

function revealAnswer() {
  const p = G.puzzle;
  const last = grade(p, G.marks);
  paintBoard(new Set(p.frames[1]), {
    outcome: G.truth, results: last.cells, flip: isBig() ? null : changedCells(G.start, new Set(p.frames[1])),
  });
  if (isBig()) drawMiniOverview();
  $("board").classList.add("locked");
  $("controls").hidden = true;
  $("abilities").hidden = true;
  $("targetBanner").hidden = true;
}

function solved() {
  if (G.mode === "endless") return endlessSolved();
  finish(true);
}

function finish(win) {
  G.phase = "done";
  if (G.mode === "play" || G.mode === "shared") { S.inProgress = null; store.save(S); }
  revealAnswer();
  const stars = !win ? 0 : G.mode === "tutorial" ? Math.max(1, 3 - G.attempts.length) : G.continues ? 1 : G.hearts;
  const lines = [];
  let title = win ? (stars === 3 ? "Perfect!" : "Solved!") : "Puzzle failed";
  if (win && G.continues) title = "Solved with a continue";
  let buttons;

  if (G.mode === "tutorial") {
    const last = G.step === TUTORIAL.length - 1;
    if (last) { S.tutorialDone = true; title = "Tutorial complete"; }
    lines.push(["Lesson reward", 5]);
    // Finishing the tutorial: a starter gift of free abilities, once.
    if (last && !S.starterGift) {
      S.starterGift = true;
      for (const [id, n] of Object.entries(STARTER_GIFT)) S.freeAbilities[id] = (S.freeAbilities[id] || 0) + n;
      G.gift = true;
    }
    buttons = last
      ? [["Home", goHomeNow, false, "back"], ["Choose difficulty", () => { goHomeNow(); setTimeout(() => go("difficulty"), 80); }, true, "next"]]
      : [["Skip tutorial", skipTutorial], ["Next lesson", () => playTutorial(G.step + 1), true, "next"]];
  }

  if (G.mode === "play" || G.mode === "shared") {
    store.recordPerfect(S, stars === 3);
    store.recordDifficulty(S, G.diff, stars);
    S.totalStars += stars;
    if (win) {
      lines.push([`Solved ${G.diff === "custom" ? `${G.puzzle.w}×${G.puzzle.h}` : difficulty(G.diff).name}`, playCoins()]);
      if (stars === 3) lines.push(["Perfect bonus", Math.round(playCoins() / 2)]);
      if (stars === 3 && S.perfectStreak >= 3) lines.push([`${S.perfectStreak} perfect in a row`, 5]);
    }
    buttons = G.mode === "shared"
      ? [["Home", goHomeNow, false, "back"], [`More ${difficulty(G.diff).name}`, () => playDifficulty(G.diff, true), true, "next"]]
      : [["Home", goHomeNow, false, "back"], ["Next puzzle", () => playDifficulty(G.diff, true, G.dims), true, "next"]];
  }

  if (G.mode === "daily") {
    store.recordPerfect(S, stars === 3);
    S.totalStars += stars;
    if (win) {
      lines.push(["Daily puzzle", 20]);
      if (!G.continues) lines.push([plural(G.hearts, "heart") + " left", 10 * G.hearts]);
    }
    queueMicrotask(() => scheduleReminders(S, store.today()));
    store.recordDaily(S, G.date, {
      stars, win, checks: G.attempts.length + (win ? 1 : 0), firstMarks: G.attempts[0]?.marks || [...G.marks],
      attempts: G.attempts, used: G.used, finalMarks: [...G.marks], continues: G.continues,
    });
    buttons = [["Home", goHomeNow, false, "back"], ["Share", shareDaily, true, "share"]];
  }

  const earned = lines.reduce((t, [, n]) => t + n, 0);
  if (earned) earn(earned);
  store.save(S);
  updateBar();
  G.lastStars = stars;
  const text = G.gift ? `${icon("gift")} <b>Starter gift:</b> ${Object.entries(STARTER_GIFT).map(([id, n]) => `${n} free ${abilityById(id).name}`).join(", ")}. Find them under the board.`
    : G.mode === "daily" && G.used.length ? `${plural(G.used.length, "ability")} used: your shared result will say so`
    : win ? "" : "Here's the right answer and where it goes next.";
  const game = G;
  setTimeout(() => { if (G === game) openEnd({ stars, title, text, lines, preview: true, buttons }); }, 800);
}

// ---------- End-of-puzzle popup: replay window, coins, mistakes ----------
function openEnd({ stars, title, text = "", lines = [], preview, buttons }) {
  const game = G;
  setStars($("endStars"), stars);
  $("endTitle").textContent = title;
  $("endText").innerHTML = text;
  $("endText").hidden = !text;
  const earned = lines.reduce((t, [, n]) => t + n, 0);
  $("endCoins").innerHTML = lines.map(([l, n]) => `<div><span>${l}</span><span>+${coinsHTML(n)}</span></div>`).join("")
    + `<div class="total"><span>${earned ? "Coins earned" : "No coins this time"}</span><span>${earned ? "+" + coinsHTML(earned) : ""}</span></div>`
    + `<div class="balance"><span>Balance</span><span>${coinsHTML(S.coins)}</span></div>`;

  // A huge custom board would make the replay crawl: skip it there.
  G.preview = preview && G.puzzle.frames[1].length <= 6000;
  $("endMistakes").hidden = G.attempts.length === 0;
  $("endChallenge").hidden = !["play", "shared"].includes(G.mode);
  $("endMistakes").onclick = () => toggleReview(!G.reviewing);
  toggleReview(false, true);
  if (isBig()) {
    // A custom board is too big to review inside the popup: look at it on the real board instead.
    $("endMistakes").hidden = false;
    $("endMistakesLabel").textContent = "Look around the board";
    $("endMistakes").onclick = exploreBoard;
  }

  const box = $("endButtons");
  box.innerHTML = "";
  for (const [label, fn, primary, ic] of buttons) {
    const b = document.createElement("button");
    b.innerHTML = ic === "next" ? label + icon(ic) : (ic && ic !== "back" ? icon(ic) : "") + label;
    b.className = primary ? "primary" : "soft";
    b.onclick = fn;
    box.appendChild(b);
  }
  $("endModal").hidden = false;
  $("endModal").firstElementChild.scrollTop = 0;
  if (preview) requestAnimationFrame(() => { if (G === game && !G.reviewing) playEndSim(); });
}

function toggleReview(on, quiet = false) {
  G.reviewing = on;
  $("endReview").hidden = !on;
  $("endPreview").hidden = on || !G.preview;
  $("endMistakesLabel").textContent = on ? (G.preview ? "Back to the replay" : "Hide mistakes") : `Check mistakes (${plural(G.attempts.length, "wrong check")})`;
  if (on) { endSim.stop(); showAttempt(0); }
  else if (G.preview && !quiet) playEndSim();
}

const MARK_WORD = { survive: "survives", die: "dies", born: "born" };
// Why a cell does what it does, in plain words.
function explain(k, start, marked) {
  const [x, y] = parse(k);
  const n = neighbours(start, x, y), alive = start.has(k);
  const nb = `${n} live ${n === 1 ? "neighbour" : "neighbours"}`;
  let why;
  if (alive) why = n < 2 ? `${nb}: too lonely, so it dies` : n <= 3 ? `${nb}, so it survives` : `${nb}: too crowded, so it dies`;
  else why = n === 3 ? "exactly 3 live neighbours, so it's born" : `${nb}; it needs exactly 3 to be born, so it stays empty`;
  const yours = marked ? `you marked it <b>${MARK_WORD[marked]}</b>` : alive ? "you left it unmarked (counts as survives)" : "you left it empty";
  return `<b>Row ${y + 1}, column ${x + 1}</b>: ${yours}. It has ${why}.`;
}

function showAttempt(i) {
  const list = G.attempts;
  const a = list[i];
  G.reviewIndex = i;
  const start = new Set(a.start), marks = new Map(a.marks);
  const results = new Map([...a.wrong.map((k) => [k, "wrong"]), ...a.missed.map((k) => [k, "missed"])]);
  $("revTitle").textContent = `${a.label ? a.label + " · " : ""}Wrong check ${i + 1} of ${list.length}`;
  $("revPrev").disabled = i === 0;
  $("revNext").disabled = i === list.length - 1;
  renderBoard($("revBoard"), a.size, start, { marks, results });
  const nWrong = a.wrong.length, nMissedDie = a.missed.filter((k) => start.has(k)).length, nMissedBorn = a.missed.length - nMissedDie;
  $("revWhy").innerHTML = `<span class="prompt">${icon("search")}Tap the outlined cells to see what went wrong`
    + `<small>${[nWrong ? plural(nWrong, "wrong cell") : "", nMissedDie ? plural(nMissedDie, "missed death") : "", nMissedBorn ? plural(nMissedBorn, "missed birth") : ""].filter(Boolean).join(" · ")}</small></span>`;
  $("revBoard").onclick = (e) => {
    const c = e.target.closest(".cell");
    if (!c) return;
    $("revBoard").querySelectorAll(".picked").forEach((el) => el.classList.remove("picked"));
    c.classList.add("picked");
    $("revWhy").innerHTML = explain(c.dataset.k, start, marks.get(c.dataset.k));
  };
}
$("endReplay").onclick = () => { endSim.replay(); paintPause(); };
// Pause the replay to look at the pattern at this step.
function paintPause() {
  const p = endSim.isPaused();
  $("endPause").innerHTML = p ? `${icon("play")}Play` : `${icon("pause")}Pause`;
}
$("endPause").onclick = () => { endSim.pause(!endSim.isPaused()); paintPause(); };

// Custom boards: close the popup and pan around the answer; tap a cell to see why.
function exploreBoard() {
  endSim.stop();
  G.exploring = true;
  $("endModal").hidden = true;
  $("board").classList.remove("locked");
  $("doneBar").hidden = false;
}
$("showResults").onclick = () => {
  G.exploring = false;
  $("board").classList.add("locked");
  $("doneBar").hidden = true;
  $("endModal").hidden = false;
  if (G.preview && !G.reviewing) playEndSim();
};

// Replay speed: 0.5× / 1× / 2× / 3×, remembered between games.
function setSimSpeed(m) {
  S.simSpeed = m;
  store.save(S);
  endSim.speed(m);
  $("simSpeed").querySelectorAll("button").forEach((b) => b.classList.toggle("on", +b.dataset.s === m));
}
$("simSpeed").querySelectorAll("button").forEach((b) => (b.onclick = () => setSimSpeed(+b.dataset.s)));
setSimSpeed(S.simSpeed || 1);
$("revPrev").onclick = () => showAttempt(Math.max(0, G.reviewIndex - 1));
$("revNext").onclick = () => showAttempt(Math.min(G.attempts.length - 1, G.reviewIndex + 1));

// ---------- Play: tutorial, then pick a difficulty ----------
function startPlay() {
  if (!S.tutorialDone) return playTutorial(0);
  if (hasSave()) return showResume();
  go("difficulty");
}

// ---------- Unfinished puzzles are saved, so backing out by accident loses nothing ----------
function saveProgress() {
  if (!G?.puzzle || !G.seed || !["play", "shared"].includes(G.mode)) return;
  if (!["solve", "target", "out"].includes(G.phase)) return;
  S.inProgress = {
    mode: G.mode, diff: G.diff, seed: G.seed, dims: G.dims || null,
    marks: [...G.marks], flags: [...G.flags], locked: [...G.locked], scan: G.scan ? [...G.scan] : null,
    hearts: G.hearts, continues: G.continues, attempts: G.attempts, used: G.used, shield: !!G.shield,
  };
  store.save(S);
}
document.addEventListener("visibilitychange", () => { if (document.hidden) saveProgress(); });
window.addEventListener("pagehide", saveProgress);

const sizeLabel = (diffId, dims) => {
  const c = puzzleConfig(diffId, dims);
  return `${c.w || c.size}×${c.h || c.size}`;
};
const hasSave = () => S.inProgress && DIFFICULTIES.some((d) => d.id === S.inProgress.diff);

// next: the difficulty the player just picked (from the difficulty page), if any.
let resumeNext = null, resumeDeclined = false;
function showResume(next = null) {
  resumeNext = next;
  const sv = S.inProgress, d = difficulty(sv.diff);
  const marked = sv.marks.length;
  $("resumeText").innerHTML = `${sv.mode === "shared" ? "Friend's puzzle · " : ""}<b>${d.name}</b> · ${sizeLabel(sv.diff, sv.dims)} board<br>`
    + `${plural(marked, "cell")} marked · ${plural(Math.max(0, sv.hearts), "heart")} left`;
  $("resumeNew").textContent = resumeNext ? `New ${difficulty(resumeNext).name} puzzle` : "New puzzle";
  $("resumeModal").hidden = false;
}
$("resumeGo").onclick = () => { $("resumeModal").hidden = true; resumePuzzle(); };
$("resumeNew").onclick = () => {
  $("resumeModal").hidden = true;
  if (resumeNext) playDifficulty(resumeNext, true);
  else { resumeDeclined = true; go("difficulty"); }      // already answered: don't ask again on the next tap
};

async function resumePuzzle() {
  const sv = S.inProgress;
  if (!sv) return;
  const p = await loadPuzzle(sv.seed, sv.diff, sv.dims);
  if (!p) return;
  newGame(sv.mode, {
    diff: sv.diff, seed: sv.seed, dims: sv.dims || null, hearts: sv.hearts, continues: sv.continues,
    attempts: sv.attempts || [], used: sv.used || [], shield: !!sv.shield,
  });
  go("game");
  startPuzzle(p);
  G.marks = new Map(sv.marks);
  G.flags = new Set(sv.flags);
  G.locked = new Set(sv.locked);
  G.scan = Array.isArray(sv.scan) ? new Set(sv.scan) : sv.scan ? new Set(p.answer.born) : null;
  renderSolve();
  renderAbilities();
  updateBar();
  if (G.hearts <= 0) { G.phase = "out"; renderAbilities(); showContinue(); }
}

// ---------- Building puzzles ----------
// Normal puzzles take milliseconds. Custom boards are built in a background worker
// (up to a few seconds for 1000×1000) while the loader shows how far along it is.
let genWorker = null, genId = 0;
function buildInWorker(seed, diffId, dims, onProgress) {
  return new Promise((resolve, reject) => {
    try { genWorker ||= new Worker(new URL("./gen-worker.js", import.meta.url), { type: "module" }); }
    catch (e) { reject(e); return; }
    const id = ++genId;
    const onMsg = (e) => {
      if (e.data.id !== id) return;
      if (e.data.progress !== undefined) { onProgress(e.data.progress); return; }
      genWorker.removeEventListener("message", onMsg);
      genWorker.removeEventListener("error", onErr);
      e.data.puzzle ? resolve(e.data.puzzle) : reject(new Error(e.data.error));
    };
    const onErr = (e) => { genWorker.removeEventListener("message", onMsg); genWorker.removeEventListener("error", onErr); genWorker = null; reject(e); };
    genWorker.addEventListener("message", onMsg);
    genWorker.addEventListener("error", onErr);
    genWorker.postMessage({ id, seed, diffId, dims });
  });
}
// Resolves to the puzzle, or null if the player left (back button) while it was building.
let loadToken = 0;
async function loadPuzzle(seed, diffId, dims) {
  const cfg = puzzleConfig(diffId, dims);
  if (!cfg.custom) return makePuzzle(seed, cfg);
  const token = ++loadToken;
  navBusy(600000);
  const text = $("loaderText");
  const big = cfg.w * cfg.h >= 40000;
  text.textContent = big ? "Building the board…" : "";
  const progress = (f) => { if (big) text.textContent = `Building the board… ${Math.round(f * 100)}%`; };
  let p;
  try { p = await buildInWorker(seed, diffId, dims, progress); }
  catch (_) { await wait(30); p = makePuzzle(seed, cfg); }          // no worker support: build here
  text.textContent = "";
  navDone();
  return token === loadToken ? p : null;
}
$("playBtn").onclick = startPlay;

function newGame(mode, extra = {}) {
  G = { mode, hearts: HEARTS, continues: 0, attempts: [], used: [], shield: false, ...extra };
  return G;
}

function playTutorial(stepIndex) {
  newGame("tutorial", { step: stepIndex, hearts: Infinity });
  go("game");
  startPuzzle(fromTutorial(TUTORIAL[stepIndex]));
}
function skipTutorial() {
  S.tutorialDone = true;
  store.save(S);
  goHomeNow();
  setTimeout(() => go("difficulty"), 80);
}
$("tutorialBtn").onclick = () => playTutorial(0);

// Little 3×3 badges that fill up as the difficulty rises.
const TINTS = ["survive", "survive", "born", "born", "die", "die", "accent"];
const DOTS = [
  [0, 0, 0, 0, 1, 1, 0, 0, 0],
  [0, 1, 0, 0, 1, 1, 0, 0, 0],
  [0, 1, 0, 0, 1, 1, 1, 0, 0],
  [1, 1, 0, 0, 1, 1, 1, 0, 0],
  [1, 1, 0, 1, 1, 1, 1, 0, 1],
  [1, 1, 1, 1, 1, 1, 1, 1, 1],
  [1, 0, 1, 0, 1, 0, 1, 0, 1],
].map((row) => row.map(Boolean));

function renderDifficulties() {
  const list = $("diffList");
  if (list.childElementCount !== DIFFICULTIES.length) {
    list.innerHTML = DIFFICULTIES.map((d, i) => `
      <button class="diff" data-id="${d.id}" style="--tint: var(--${TINTS[i]})">
        <span class="diff-badge"><span>${DOTS[i].map((on) => `<i${on ? ' class="on"' : ""}></i>`).join("")}</span></span>
        <span class="diff-text"><b>${d.name}</b><small>${d.custom ? `Any size up to ${CUSTOM_MAX}×${CUSTOM_MAX} · one big puzzle` : `${d.size}×${d.size} board · ${d.live[0]}–${d.live[1]} blocks`}</small></span>
        <span class="diff-stats"></span>
        <span class="diff-meter">${DIFFICULTIES.map((_, j) => `<i${j <= i ? ' class="on"' : ""}></i>`).join("")}</span>
      </button>`).join("");
    list.querySelectorAll(".diff").forEach((b) => (b.onclick = () => playDifficulty(b.dataset.id)));
  }
  list.querySelectorAll(".diff").forEach((b) => {
    const st = S.diffStats[b.dataset.id];
    b.querySelector(".diff-stats").innerHTML = st?.solved ? `${icon("star", "fill")}${st.solved} solved` : coinsHTML(PLAY_COINS[b.dataset.id]) + "+";
    b.classList.toggle("last", b.dataset.id === S.lastDifficulty);
  });
}

// Recent shapes per difficulty, so puzzles don't repeat.
const recent = {};
// dims: { w, h } for Custom; without it, Custom opens the size picker first.
async function playDifficulty(id, fresh = false, dims = null) {
  // Picking a difficulty with an unfinished puzzle waiting: ask first.
  if (!fresh && !resumeDeclined && current === "difficulty" && hasSave()) return showResume(id);
  resumeDeclined = false;
  if (difficulty(id).custom && !dims) return openCustom();
  S.lastDifficulty = id;
  S.inProgress = null;               // a new puzzle replaces the unfinished one
  store.save(S);
  let seed, p;
  if (difficulty(id).custom) {
    seed = newSeed();
    p = await loadPuzzle(seed, id, dims);
    if (!p) return;
  } else {
    const list = (recent[id] ||= []);
    for (let t = 0; t < 12; t++) {
      seed = newSeed();
      p = makePuzzle(seed, difficulty(id));
      if (!list.includes(puzzleShape(p))) break;
    }
    list.push(puzzleShape(p));
    if (list.length > 12) list.shift();
  }
  newGame("play", { diff: id, seed, dims: dims || null });
  go("game");
  startPuzzle(p);
}

// ---------- Custom size picker ----------
const CUSTOM_PRESETS = [[20, 20], [30, 30], [50, 50], [75, 100], [100, 100], [150, 150], [200, 200]];
function openCustom() {
  const last = S.customSize || { w: 50, h: 50 };
  $("customW").value = last.w;
  $("customH").value = last.h;
  $("customPresets").innerHTML = CUSTOM_PRESETS.map(([w, h]) => `<button class="chip" data-w="${w}" data-h="${h}">${w}×${h}</button>`).join("");
  $("customPresets").querySelectorAll("button").forEach((b) => (b.onclick = () => {
    $("customW").value = b.dataset.w; $("customH").value = b.dataset.h; customInfo();
  }));
  customInfo();
  $("customModal").hidden = false;
}
function customDims() { return { w: clampDim($("customW").value), h: clampDim($("customH").value) }; }
function customInfo() {
  const { w, h } = customDims(), cells = w * h;
  const blocks = Math.round(cells * 0.15), changes = Math.round(cells * 0.18);
  const time = cells <= 900 ? "a few minutes" : cells <= 2500 ? "10–20 minutes" : cells <= 7500 ? "30–60 minutes"
    : cells <= 22500 ? "a few hours" : "an evening or more";
  $("customInfo").innerHTML = `<b>${w}×${h}</b> · about ${blocks.toLocaleString()} blocks and ${changes.toLocaleString()} changes<br>`
    + `Takes ${time} · up to ${coinsHTML(Math.max(10, Math.min(3000, Math.round(changes / 3))))} + perfect bonus`;
  for (const id of ["customW", "customH"]) {
    const v = +$(id).value;
    $(id).classList.toggle("bad", !(v >= CUSTOM_MIN && v <= CUSTOM_MAX));
  }
}
for (const id of ["customW", "customH"]) {
  $(id).addEventListener("input", customInfo);
  $(id).addEventListener("blur", () => { $(id).value = clampDim($(id).value); customInfo(); });
}
$("customGo").onclick = () => {
  const dims = customDims();
  S.customSize = dims;
  store.save(S);
  $("customModal").hidden = true;
  playDifficulty("custom", true, dims);
};
$("customClose").onclick = () => { $("customModal").hidden = true; };

// ---------- Endless: your answer becomes the next puzzle ----------
const signature = (cells) => [...cells].sort().join(";");

function playEndless() {
  newGame("endless", { endless: { steps: 0, cells: null, seen: new Set(), coins: 0 } });
  go("game");
  newEndlessPattern();
}
$("endlessBtn").onclick = playEndless;

function newEndlessPattern() {
  const e = G.endless;
  e.cells = endlessStart(`endless-${Date.now()}-${Math.random()}`, ENDLESS_SIZE);
  e.seen = new Set();
  nextEndlessRound();
}

function nextEndlessRound() {
  const e = G.endless;
  const sig = signature(e.cells);
  const round = e.seen.has(sig) ? null : endlessRound(e.cells, ENDLESS_SIZE);
  if (!round) {
    toast("The pattern settled down. Here's a fresh one", 2200);
    return newEndlessPattern();
  }
  e.seen.add(sig);
  startPuzzle(round);
}

async function endlessSolved() {
  const e = G.endless, game = G;
  G.phase = "done";
  e.steps++;
  e.coins += 4;
  earn(4);
  revealAnswer();
  toast(`Step ${e.steps} done · +${coinsHTML(4)}`, 1100);
  updateBar();
  await wait(1100);
  if (G !== game) return;
  e.cells = new Set(G.puzzle.frames[1]);
  nextEndlessRound();
}

// Endless ends when you're out of hearts and choose to stop.
function endEndless() {
  const e = G.endless;
  G.phase = "done";
  revealAnswer();
  const best = e.steps > S.endlessBest;
  S.endlessBest = Math.max(S.endlessBest, e.steps);
  store.save(S);
  openEnd({
    stars: null, title: best && e.steps ? "New best!" : "Run over",
    text: `You predicted ${plural(e.steps, "step")} · best ${S.endlessBest}`,
    lines: e.coins ? [[`${plural(e.steps, "step")} predicted`, e.coins]] : [], preview: false,
    buttons: [["Home", goHomeNow, false, "back"], ["New run", playEndless, true, "replay"]],
  });
}

// ---------- Daily ----------
function playDaily(skipRepair = false) {
  stopRush();
  const date = store.today();
  if (!skipRepair && store.repairableStreak(S, date)) return showRepair(true);
  const saved = S.daily.results[date];
  newGame("daily", { date });
  go("game");
  startPuzzle(dailyPuzzle(date));
  if (saved) {
    // Already played today: show the answer, replay, mistakes and share again.
    G.attempts = saved.attempts || [];
    G.used = saved.used || [];
    G.marks = new Map(saved.finalMarks || []);
    G.phase = "done";
    revealAnswer();
    openEnd({
      stars: saved.stars, title: "Come back tomorrow",
      text: `Next puzzle in ${hoursLeft()}` + (G.used.length ? ` · ${plural(G.used.length, "ability")} used` : ""),
      lines: [], preview: true,
      buttons: [["Home", goHomeNow, false, "back"], ["Share", shareDaily, true, "share"]],
    });
  }
}
const hoursLeft = () => {
  const t = new Date(); t.setHours(24, 0, 0, 0);
  const m = Math.ceil((t - Date.now()) / 60000);
  return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;
};
$("dailyBtn").onclick = () => playDaily();

// ---------- Missed a day: repair the streak (free once a month, then coins) ----------
let repairThenDaily = false;
function showRepair(thenDaily = false) {
  const d = store.today(), broken = store.repairableStreak(S, d);
  if (!broken) return thenDaily ? playDaily(true) : undefined;
  repairThenDaily = thenDaily;
  const free = store.freeRepairLeft(S, d);
  $("repairTitle").textContent = `Save your ${broken}-day streak?`;
  $("repairText").innerHTML = `You missed yesterday's daily puzzle. ${free
    ? "You get <b>one free repair every month</b>, and this month's is still unused."
    : `This month's free repair is used up. Repairing costs ${coinsHTML(store.REPAIR_COST)}.`}`;
  $("repairGo").innerHTML = free ? `${icon("flame")}Repair for free` : S.coins >= store.REPAIR_COST
    ? `${icon("flame")}Repair for ${coinsHTML(store.REPAIR_COST)}` : `${icon("bag")}Get coins (need ${coinsHTML(store.REPAIR_COST)})`;
  $("repairSkip").textContent = thenDaily ? "Let it go and play" : "Not now";
  $("repairModal").hidden = false;
}
$("repairGo").onclick = () => {
  const d = store.today(), free = store.freeRepairLeft(S, d);
  if (!free && S.coins < store.REPAIR_COST) { $("repairModal").hidden = true; openShop(); return; }
  if (!free && !spend(store.REPAIR_COST)) return;
  store.repairStreak(S, d, free);
  store.save(S);
  $("repairModal").hidden = true;
  toast(`${icon("flame")} Streak saved: ${store.currentDailyStreak(S, d)} days`, 2200);
  scheduleReminders(S, d);
  refresh();
  if (repairThenDaily) playDaily(true);
};
$("repairSkip").onclick = () => {
  $("repairModal").hidden = true;
  if (repairThenDaily) playDaily(true);
};
$("repairCard").onclick = () => showRepair(false);

// ---------- Streak reminder (Android app): asked once, can be switched in Settings ----------
async function setReminders(on) {
  if (on && !(await askReminderPermission())) {
    on = false;
    toast("Notifications are turned off for Color Life in your phone's settings.", 3000);
  }
  S.reminders = on;
  store.save(S);
  scheduleReminders(S, store.today());
  renderReminderSetting();
}
function renderReminderSetting() {
  $("reminderSetting").hidden = !canRemind();
  $("reminderSwitch").classList.toggle("on", !!S.reminders);
  $("reminderSub").textContent = S.reminders ? "At 7 pm, only if you haven't played the daily yet" : "Off";
}
$("reminderToggle").onclick = () => setReminders(!S.reminders);
$("remindYes").onclick = () => { $("remindModal").hidden = true; setReminders(true); };
$("remindNo").onclick = () => { $("remindModal").hidden = true; S.reminders = false; store.save(S); renderReminderSetting(); };

// Wordle-style result, cropped to the cells that mattered:
// green = right on the first check, yellow = fixed on a later check, red = never right.
function dailyShareText() {
  const date = G.date, saved = S.daily.results[date], p = G.puzzle;
  const first = grade(p, new Map(saved.firstMarks)).cells;
  const final = grade(p, new Map(saved.finalMarks || saved.firstMarks)).cells;
  const cells = new Set([...first.keys(), ...final.keys()]);
  let x0 = p.size, y0 = p.size, x1 = -1, y1 = -1;
  for (const k of cells) {
    const [x, y] = parse(k);
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  }
  const rows = [];
  for (let y = y0; y <= y1; y++) {
    let row = "";
    for (let x = x0; x <= x1; x++) {
      const k = key(x, y);
      if (!cells.has(k)) row += "⬛";
      else if (first.get(k) === "ok") row += "🟩";
      else if (saved.win || final.get(k) === "ok") row += "🟨";
      else row += "🟥";
    }
    rows.push(row);
  }
  const headline = !saved.win ? "Not solved this time"
    : saved.continues ? `Solved in ${plural(saved.checks, "check")}, with a continue`
    : saved.checks === 1 ? `Solved on the first check · ${saved.stars}/3 hearts`
    : `Solved in ${saved.checks} checks · ${saved.stars}/3 hearts`;
  const used = [...new Set(saved.used || [])].map((id) => abilityById(id).name);
  const streak = store.currentDailyStreak(S, date);
  return [
    `Color Life · Daily #${store.dailyNumber(date)}`,
    headline,
    ...rows,
    ...(used.length ? [`Help used: ${used.join(", ")}`] : []),
    ...(streak > 1 ? [`Streak: ${streak} days`] : []),
  ].join("\n");
}

async function shareDaily() {
  const text = dailyShareText();
  const native = window.Capacitor?.Plugins?.Share;
  try {
    if (native) { await native.share({ text, dialogTitle: "Share your result" }); return; }
    if (navigator.share) { await navigator.share({ text }); return; }
  } catch (e) {
    if (/cancel|abort/i.test(String(e?.message || e?.name))) return;
  }
  copyText(text);
}

async function copyText(text, msg = "Result copied: paste it anywhere") {
  try {
    await navigator.clipboard.writeText(text);
  } catch (_) {
    const ta = document.createElement("textarea");
    ta.value = text; document.body.appendChild(ta); ta.select();
    try { document.execCommand("copy"); } catch (_) {}
    ta.remove();
  }
  toast(msg);
}

// ---------- Rush (no hearts, no abilities) ----------
function playRush() {
  stopRush();
  newGame("rush", { hearts: Infinity, rush: { seed: Date.now().toString(36), index: 0, score: 0, endAt: Date.now() + RUSH_MS, over: false, recent: [] } });
  go("game");
  nextRush();
  rushTimer = setInterval(() => {
    if (!G || G.mode !== "rush") return stopRush();
    if (G.rush.pausedAt) return;
    updateBar();
    if (Date.now() >= G.rush.endAt) endRush();
  }, 200);
}
$("rushBtn").onclick = playRush;

function nextRush() {
  const r = G.rush;
  const p = makePuzzle(`rush-${r.seed}-${r.index}`, rushConfig(r.index++), new Set(r.recent));
  r.recent.push(puzzleShape(p));
  if (r.recent.length > 10) r.recent.shift();
  startPuzzle(p);
}

async function rushChecked(res) {
  const game = G;
  G.phase = "done";
  if (res.stars === 3) { G.rush.score++; toast("+1", 600); } else buzz([30, 40, 30]);
  renderBoard($("board"), G.puzzle.size, new Set(G.puzzle.frames[1]), { outcome: G.truth, results: res.cells });
  updateBar();
  await wait(450);
  if (G === game && !G.rush.over) nextRush();
}

function endRush() {
  stopRush();
  const r = G.rush;
  r.over = true;
  G.phase = "done";
  $("controls").hidden = true;
  $("board").classList.add("locked");
  const best = r.score > S.rushBest;
  S.rushBest = Math.max(S.rushBest, r.score);
  if (r.score) earn(r.score * 3);
  store.save(S);
  updateBar();
  openEnd({
    stars: null, title: best && r.score ? "New best!" : "Time's up",
    text: `You solved ${plural(r.score, "puzzle")} · best ${S.rushBest}`,
    lines: r.score ? [[`${plural(r.score, "puzzle")} solved`, r.score * 3]] : [], preview: false,
    buttons: [["Home", goHomeNow, false, "back"], ["Play again", playRush, true, "replay"]],
  });
}

function stopRush() { clearInterval(rushTimer); rushTimer = null; }

// ---------- Shop: Google Play Billing in the app, test mock on the web ----------
// Each completed Play purchase grants its coins exactly once.
initBilling((pack, txId) => {
  S.granted ||= [];
  if (txId && S.granted.includes(txId)) return;
  if (txId) { S.granted.push(txId); S.granted = S.granted.slice(-100); }
  earn(pack.coins);
  if (current === "shop") renderShop();
  toast(`Purchase complete · +${coinsHTML(pack.coins)}`, 2400);
}, () => { if (current === "shop") renderShop(true); });
initAds();

function openShop() {
  if (current === "game" && G && !$("continueModal").hidden) { G.reopenContinue = true; $("continueModal").hidden = true; }
  go("shop");
}

function adCoinsLeft() {
  const d = store.today();
  if (S.adCoins.date !== d) S.adCoins = { date: d, count: 0 };
  return AD_COINS_PER_DAY - S.adCoins.count;
}

function renderShop(pricesChanged = false) {
  const left = adCoinsLeft();
  $("adCoinsSub").innerHTML = left > 0 ? `+${coinsHTML(AD_COINS)} · ${left} left today` : "Come back tomorrow";
  $("adCoinsBtn").disabled = left <= 0;
  const claimed = S.dailyBonus === store.today();
  $("dailyBonusSub").innerHTML = claimed ? "Claimed today · come back tomorrow" : `+${coinsHTML(DAILY_BONUS)} once a day`;
  $("dailyBonusBtn").disabled = claimed;
  $("bonusPing").hidden = claimed;
  const packs = $("packs");
  if (pricesChanged) packs.innerHTML = "";
  if (!packs.childElementCount) {
    packs.innerHTML = PACKS.map((p, i) => `
      <button class="pack" data-i="${i}">
        ${p.tag ? `<span class="pack-tag">${p.tag}</span>` : ""}
        <span class="pack-coins">${Array.from({ length: i + 1 }, () => icon("coin", "coin")).join("")}</span>
        <b>${p.coins.toLocaleString()}</b><small>coins</small>
        <span class="pack-price">${priceOf(p) || "Not available yet"}</span>
      </button>`).join("");
    packs.querySelectorAll(".pack").forEach((b) => (b.onclick = () => buyPack(PACKS[+b.dataset.i])));
  }
}

$("adCoinsBtn").onclick = () => {
  if (adCoinsLeft() <= 0) return;
  showAd(() => {
    S.adCoins.count++;
    earn(AD_COINS);
    renderShop();
    toast(`+${coinsHTML(AD_COINS)} from the ad`);
  }, `${AD_COINS} coins`);
};
$("dailyBonusBtn").onclick = () => {
  if (S.dailyBonus === store.today()) return;
  S.dailyBonus = store.today();
  earn(DAILY_BONUS);
  renderShop();
  toast(`Daily bonus · +${coinsHTML(DAILY_BONUS)}`);
};

async function buyPack(p) {
  if (NATIVE) {
    const r = await buyPackNative(p);     // Google Play shows its own purchase sheet
    if (r === "unavailable") toast("This coin pack isn't available yet. Try again later.");
    return;                                // coins arrive through initBilling once Play confirms
  }
  $("buyName").textContent = `${p.coins.toLocaleString()} coins`;
  $("buyPrice").textContent = p.mockPrice;
  const btn = $("buyGo");
  btn.disabled = false;
  btn.textContent = `Buy · ${p.mockPrice}`;
  btn.onclick = async () => {
    btn.disabled = true;
    btn.textContent = "Processing…";
    await wait(1100);
    $("buyModal").hidden = true;
    earn(p.coins);
    renderShop();
    toast(`Test purchase complete · +${coinsHTML(p.coins)}`, 2400);
  };
  $("buyModal").hidden = false;
}
$("buyCancel").onclick = () => ($("buyModal").hidden = true);

// ---------- Themes ----------
function setTheme(id) {
  S.theme = id;
  applyTheme(id);
  store.save(S);
  renderThemes();
}

function renderThemes() {
  renderReminderSetting();
  renderMarkPicker($("markList"));
  $("appearance").innerHTML = APPEARANCES.map((a) =>
    `<button class="${S.theme === a.id ? "on" : ""}" data-id="${a.id}">${icon(a.icon)}<span>${a.name}</span></button>`).join("");
  $("appearance").querySelectorAll("button").forEach((b) => (b.onclick = () => setTheme(b.dataset.id)));
  const list = $("themeList");
  list.innerHTML = "";
  for (const t of THEMES) {
    const owned = FREE.includes(t.id) || S.themes.includes(t.id), on = S.theme === t.id;
    const b = document.createElement("button");
    b.className = "theme" + (on ? " on" : "");
    const v = previewVars(t.id);
    b.innerHTML = `<span class="swatches" style="background:${v.bg}"><i style="background:${v.live}"></i><i style="background:${v.survive}"></i><i style="background:${v.die}"></i><i style="background:${v.born}"></i></span>
      <b>${t.name}</b><small>${on ? icon("check") + "In use" : owned ? "Use" : coinsHTML(t.price)}</small>`;
    b.onclick = () => {
      if (!owned) {
        if (!spend(t.price)) { toast(`You need ${t.price - S.coins} more coins`); return; }
        S.themes.push(t.id);
        toast(`${t.name} unlocked!`);
      }
      setTheme(t.id);
    };
    list.appendChild(b);
  }
}
$("themesBtn").onclick = () => go("themes");

// ---------- Cell symbols (Settings, and the first-launch setup) ----------
function setMarks(id) {
  S.markSet = id;
  setMarkSet(id);
  store.save(S);
  paintMarkDemos();
  if (current === "themes") renderThemes();
  if (!$("setupModal").hidden) renderSetup();
}
function renderMarkPicker(box) {
  box.innerHTML = MARK_SETS.map((m) => `
    <button class="mark-set${markSet().id === m.id ? " on" : ""}" data-id="${m.id}">
      <span class="mark-cells">${["die", "born", "survive"].map((t) => `<i class="${t}">${markHTML(t, m)}</i>`).join("")}</span>
      <b>${m.name}</b></button>`).join("");
  box.querySelectorAll("button").forEach((b) => (b.onclick = () => setMarks(b.dataset.id)));
}
// The little example cells in the rules.
function paintMarkDemos() {
  document.querySelectorAll("[data-mark]").forEach((el) => { el.innerHTML = markHTML(el.dataset.mark); });
}
paintMarkDemos();

// First launch (and once for players who had the game before): pick a look.
function renderSetup() {
  $("setupAppearance").innerHTML = APPEARANCES.map((a) =>
    `<button class="${S.theme === a.id ? "on" : ""}" data-id="${a.id}">${icon(a.icon)}<span>${a.name}</span></button>`).join("");
  $("setupAppearance").querySelectorAll("button").forEach((b) => (b.onclick = () => { S.theme = b.dataset.id; applyTheme(S.theme); store.save(S); renderSetup(); }));
  renderMarkPicker($("setupMarks"));
}
let afterSetup = null;
function showSetup(then = null) {
  afterSetup = then;
  renderSetup();
  $("setupModal").hidden = false;
}
$("setupGo").onclick = () => {
  $("setupModal").hidden = true;
  S.seenSetup = true;
  store.save(S);
  const next = afterSetup; afterSetup = null;
  next?.();
};

// ---------- Playground ----------
$("playgroundBtn").onclick = () => {
  go("playground");
  openPlayground();
  if (!S.seenPlayground) {
    S.seenPlayground = true;
    store.save(S);
    showPopup({
      step: "Free play", title: "Playground",
      body: "No levels and no score. Draw any pattern on an endless board and watch the rules of life play out, step by step.",
      how: [
        ["pencil", "<b>Tap</b> squares to draw or erase cells, then press <b>Start</b> to watch them evolve."],
        ["steps", "Use <b>Next</b> and <b>Undo</b> to go one step at a time: guess first, then check."],
        ["eye", 'Turn on <b>Colour hints</b> to see what survives <i class="sw survive"></i>, dies <i class="sw die"></i> and is born <i class="sw born"></i> next.'],
        ["orbit", "Watch the starter patterns: the <b>glider</b> walks across the board, the <b>blinker</b> flips forever."],
        ["dice", "<b>Random</b> fills the screen. See what's left standing after a few hundred steps."],
      ].map(([ic, text]) => `<p><span class="how-icon">${icon(ic)}</span><span>${text}</span></p>`).join(""),
      button: "Start playing",
    });
  }
};

// ---------- Playground patterns: save them, share them as a link ----------
const MAX_SAVED = 40;
const escapeHTML = (t) => t.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// A tiny picture of a pattern for the list.
function patternThumb(cells) {
  const cv = document.createElement("canvas"), size = 44, dpr = window.devicePixelRatio || 1;
  cv.width = cv.height = size * dpr; cv.className = "pattern-thumb";
  let w = 1, h = 1;
  for (const k of cells) { const [x, y] = k.split(",").map(Number); w = Math.max(w, x + 1); h = Math.max(h, y + 1); }
  const c = cv.getContext("2d"), f = Math.min(size / w, size / h) * dpr;
  c.fillStyle = getComputedStyle(document.documentElement).getPropertyValue("--live").trim() || "#333";
  const ox = (size * dpr - w * f) / 2, oy = (size * dpr - h * f) / 2;
  for (const k of cells) { const [x, y] = k.split(",").map(Number); c.fillRect(ox + x * f, oy + y * f, Math.max(1, f - (f > 3 ? 1 : 0)), Math.max(1, f - (f > 3 ? 1 : 0))); }
  return cv;
}

function renderPatterns() {
  const box = $("patternList");
  box.innerHTML = "";
  if (!S.patterns.length) { box.innerHTML = `<p class="pattern-empty">Draw something, name it and press Save.</p>`; return; }
  S.patterns.forEach((p, i) => {
    const row = document.createElement("div");
    row.className = "pattern-row";
    const open = document.createElement("button");
    open.className = "pattern-open-btn";
    open.appendChild(patternThumb(decode(p.rle) || new Set()));
    open.insertAdjacentHTML("beforeend", `<span><b>${escapeHTML(p.name)}</b><small>${p.count} cells</small></span>`);
    open.onclick = () => { loadPattern(decode(p.rle)); $("patternsModal").hidden = true; toast(`Loaded "${p.name}"`); };
    const share = document.createElement("button");
    share.className = "icon-btn"; share.setAttribute("aria-label", "Share"); share.innerHTML = icon("share");
    share.onclick = () => sharePattern(p.rle, p.name, p.count);
    const del = document.createElement("button");
    del.className = "icon-btn"; del.setAttribute("aria-label", "Delete"); del.innerHTML = icon("trash");
    del.onclick = () => {
      if (del.classList.contains("confirm")) { S.patterns.splice(i, 1); store.save(S); renderPatterns(); return; }
      del.classList.add("confirm"); del.innerHTML = "Delete?";
    };
    row.append(open, share, del);
    box.appendChild(row);
  });
}

async function sharePattern(rle, name, count) {
  if (!rle) { toast("Draw a pattern first"); return; }
  if (count > SHARE_MAX_CELLS) { toast(`Too big to share: keep it under ${SHARE_MAX_CELLS} cells`, 2600); return; }
  const url = patternLink(rle, name);
  const title = name ? `"${name}"` : "this pattern";
  const text = `I drew ${title} in Color Life. Tap to watch it come alive:`;
  const native = window.Capacitor?.Plugins?.Share;
  try {
    if (native) { await native.share({ title: "Color Life pattern", text, url, dialogTitle: "Share your pattern" }); return; }
    if (navigator.share) { await navigator.share({ title: "Color Life pattern", text, url }); return; }
  } catch (e) {
    if (/cancel|abort/i.test(String(e?.message || e?.name))) return;
  }
  copyText(`${text} ${url}`, "Link copied: send it to a friend");
}

$("pgShare").onclick = () => {
  const p = encode(playgroundCells());
  sharePattern(p.rle, "", p.count);
};
$("pgSaved").onclick = () => {
  $("patternName").value = "";
  $("patternLinkInput").value = "";
  renderPatterns();
  $("patternsModal").hidden = false;
};
$("patternsClose").onclick = () => ($("patternsModal").hidden = true);
$("patternSave").onclick = () => {
  const p = encode(playgroundCells());
  if (!p.count) { toast("Draw a pattern first"); return; }
  if (p.count > 20000) { toast("Too big to save", 2200); return; }
  const name = cleanName($("patternName").value) || `Pattern ${S.patterns.length + 1}`;
  S.patterns.unshift({ name, rle: p.rle, count: p.count, at: Date.now() });
  S.patterns.length = Math.min(S.patterns.length, MAX_SAVED);
  store.save(S);
  $("patternName").value = "";
  renderPatterns();
  toast(`Saved "${name}"`);
};
$("patternOpen").onclick = () => {
  const r = readPatternLink($("patternLinkInput").value);
  if (!r) { toast("That doesn't look like a pattern link", 2200); return; }
  loadPattern(r.cells);
  $("patternsModal").hidden = true;
  toast(r.name ? `Opened "${r.name}"` : "Pattern opened");
};

// Opened from a shared link (web): start the playground with the friend's pattern.
function openSharedPattern() {
  if (!location.hash.includes("pattern=")) return false;
  const r = readPatternLink(location.hash);
  history.replaceState(history.state, "", location.pathname + location.search);   // keep the screen history
  if (!r) { toast("That pattern link is broken", 2200); return false; }
  S.seenPlayground = true;
  $("playgroundBtn").onclick();
  loadPattern(r.cells);
  toast(r.name ? `A friend's pattern: "${r.name}". Press Start` : "A friend's pattern. Press Start", 3200);
  return true;
}

// ---------- How to play (home button and the ? in the game bar) ----------
function openRules() {
  if (current === "game" && G?.mode === "rush" && !G.rush.over) G.rush.pausedAt = Date.now();   // pause the clock
  $("rules").hidden = false;
}
function closeRules() {
  $("rules").hidden = true;
  if (G?.rush?.pausedAt) { G.rush.endAt += Date.now() - G.rush.pausedAt; G.rush.pausedAt = null; }
  if (!S.seenRules) { S.seenRules = true; store.save(S); }
}
$("rulesBtn").onclick = openRules;
document.querySelectorAll("[data-rules]").forEach((b) => (b.onclick = openRules));
$("rulesClose").onclick = closeRules;
$("rulesOk").onclick = closeRules;
$("rules").addEventListener("click", (e) => { if (e.target === $("rules")) closeRules(); });
window.addEventListener("keydown", (e) => {
  if (!$("lesson").hidden) { if (e.key === "Escape" || e.key === "Enter") { e.preventDefault(); closeLesson(); } return; }
  if (!$("rules").hidden) { if (e.key === "Escape") closeRules(); return; }
  if (e.key === "Escape" && G?.phase === "target") cancelTarget();
  if (e.key === "Enter" && current === "game" && G?.phase === "solve") check();
});

// ---------- Intro: what the game is, and why ----------
const INTRO = [
  { title: "A tiny world of cells", demo: "life",
    caption: "Watch it run: every tick is one step.",
    body: "Each square is a <b>cell</b>. Filled squares are <b>live cells</b>. Every <b>step</b>, all cells change at once, following four simple rules." },
  { title: "Four simple rules", demo: "rules",
    body: "A cell only looks at its <b>8 neighbours</b>: the squares touching it, diagonals too." },
  { title: "Your job: predict the next step", demo: "predict",
    body: 'Before the step happens, mark what each cell will do: <i class="sw die"></i> <b>dies</b>, <i class="sw born"></i> <b>is born</b>, and <i class="sw survive"></i> <b>survives</b> if you like (live cells survive by default). Then press <b>Check</b> and watch it happen.' },
  { title: "Why play?", demo: "why",
    body: "It's a puzzle about reading patterns. Every board is new, you get quicker at seeing what comes next, and after each puzzle you watch where your pattern goes." },
];
let introIndex = 0, introTimer = null;

function showIntro(i = 0) {
  introIndex = i;
  const s = INTRO[i];
  $("introStep").textContent = `${i + 1} of ${INTRO.length}`;
  $("introTitle").textContent = s.title;
  $("introBody").innerHTML = s.body;
  $("introCaption").textContent = s.caption || "";
  $("introCaption").hidden = !s.caption;
  $("introDots").innerHTML = INTRO.map((_, j) => `<i class="${j === i ? "on" : ""}"></i>`).join("");
  $("introBack").hidden = i === 0;       // first page: Next fills the whole row
  $("introNext").innerHTML = i < INTRO.length - 1 ? `Next${icon("next")}` : S.tutorialDone ? "Let's play" : `Start the tutorial${icon("next")}`;
  $("introSkip").hidden = i === INTRO.length - 1;
  clearInterval(introTimer);
  playIntroDemo(s.demo);
  $("intro").hidden = false;
}
function closeIntro(start) {
  clearInterval(introTimer);
  $("intro").hidden = true;
  if (!S.seenIntro) { S.seenIntro = true; store.save(S); }
  const next = start && !S.tutorialDone ? () => playTutorial(0) : null;
  if (!S.seenSetup) showSetup(next);       // choose the look before the first puzzle
  else next?.();
}
$("introNext").onclick = () => (introIndex < INTRO.length - 1 ? showIntro(introIndex + 1) : closeIntro(true));
$("introBack").onclick = () => showIntro(Math.max(0, introIndex - 1));
$("introSkip").onclick = () => closeIntro(false);
$("introAgain").onclick = () => { closeRules(); showIntro(0); };

function playIntroDemo(kind) {
  const box = $("introDemo");
  if (kind === "rules") {
    box.innerHTML = `<div class="intro-rules">
      ${[["", "on", "", "", "on", "", "", "", ""], ["on", "", "", "", "on", "on", "", "", ""], ["on", "on", "on", "", "on", "", "on", "", "on"], ["on", "", "on", "", "", "", "", "on", ""]].map((g, i) => {
        const res = ["die", "survive", "die", "born"][i];
        const label = ["0–1 neighbours: dies", "2–3 neighbours: survives", "4+ neighbours: dies", "exactly 3: born"][i];
        return `<div><div class="mini">${g.map((c, j) => `<i class="${j === 4 ? res : c}"></i>`).join("")}</div><small>${label}</small></div>`;
      }).join("")}</div>`;
    return;
  }
  if (kind === "why") {
    box.innerHTML = `<ul class="intro-modes">
      <li><span class="mode-dot">${icon("play")}</span><span><b>Play</b> from Very easy to Extreme</span></li>
      <li><span class="mode-dot" style="--tint: var(--born)">${icon("calendar")}</span><span><b>Daily</b> puzzle to share</span></li>
      <li><span class="mode-dot" style="--tint: var(--survive)">${icon("infinity")}</span><span><b>Endless</b>: follow one pattern</span></li>
      <li><span class="mode-dot" style="--tint: var(--accent2)">${icon("flask")}</span><span><b>Playground</b> to just watch</span></li></ul>`;
    return;
  }
  box.innerHTML = '<div class="board intro-board"></div>';
  const board = box.firstChild;
  if (kind === "life") {
    // A glider and a blinker on a 9×9 board that wraps around, so it never stops.
    const n = 9;
    let cells = new Set(["1,0", "2,1", "0,2", "1,2", "2,2", "6,5", "6,6", "6,7"]);
    const wrapStep = (c) => {
      const big = new Set();
      for (const k of c) { const [x, y] = parse(k); for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) big.add(key(x + dx * n, y + dy * n)); }
      const next = step(big), out = new Set();
      for (const k of next) { const [x, y] = parse(k); if (x >= 0 && y >= 0 && x < n && y < n) out.add(k); }
      return out;
    };
    const draw = () => renderBoard(board, n, cells);
    draw();
    introTimer = setInterval(() => { cells = wrapStep(cells); draw(); }, 650);
    return;
  }
  if (kind === "predict") {
    // A blinker: mark it cell by cell, press Check, see the step, repeat.
    const n = 5, start = new Set(["2,1", "2,2", "2,3"]), next = new Set(["1,2", "2,2", "3,2"]);
    const outcome = new Map([["2,1", "die"], ["2,3", "die"], ["2,2", "survive"], ["1,2", "born"], ["3,2", "born"]]);
    const order = [["2,1", "die"], ["2,3", "die"], ["2,2", "survive"], ["1,2", "born"], ["3,2", "born"]];
    const captions = ["This is the board now.", "Lonely: 1 neighbour, so it dies.", "Also 1 neighbour: dies.", "2 neighbours: survives (green is optional).", "Empty with exactly 3 neighbours: born.", "Same here: born.", "Press Check…", "…and the step happens. Every guess was right!"];
    // frames 0–5: marking one cell at a time · 6: press Check · 7: the step happens
    let t = 0;
    const draw = () => {
      if (t <= 6) renderBoard(board, n, start, { marks: new Map(order.slice(0, Math.min(t, 5))) });
      else renderBoard(board, n, next, { outcome, results: new Map([...outcome.keys()].map((k) => [k, "ok"])), flip: new Set(outcome.keys()) });
      board.classList.toggle("checking", t === 6);
      $("introCaption").textContent = captions[t];
      $("introCaption").hidden = false;
    };
    draw();
    introTimer = setInterval(() => { t = (t + 1) % 8; draw(); }, 1300);
  }
}

// ---------- Start ----------
// ---------- Friend's puzzles: shared as a short code ----------
// The code (e.g. HARD-K3QP-9MZ2X) rebuilds the exact board. No links: nothing
// points at a website, and the code works the same in the app and on the web.
async function sharePuzzle() {
  const d = difficulty(G.diff), stars = G.lastStars;
  const code = puzzleCode(G.diff, G.seed, G.dims);
  const brag = G.phase === "done" && stars ? ` I got ${stars}/3 hearts.` : "";
  const name = d.custom ? `${G.dims.w}×${G.dims.h}` : d.name;
  const text = `Can you solve this ${name} Color Life puzzle?${brag}\nPuzzle code: ${code}\nIn Color Life, go to Play → Enter a friend's puzzle code.`;
  const native = window.Capacitor?.Plugins?.Share;
  try {
    if (native) { await native.share({ title: "Color Life puzzle", text, dialogTitle: "Challenge a friend" }); return; }
    if (navigator.share) { await navigator.share({ title: "Color Life puzzle", text }); return; }
  } catch (e) {
    if (/cancel|abort/i.test(String(e?.message || e?.name))) return;
  }
  copyText(text, `Code ${code} copied: send it to a friend`);
}
$("endChallenge").onclick = sharePuzzle;

async function playShared({ diffId, seed, dims = null }) {
  leaveScreen();
  const p = await loadPuzzle(seed, diffId, dims);
  if (!p) return;
  S.inProgress = null;
  store.save(S);
  newGame("shared", { diff: diffId, seed, dims });
  go("game");
  startPuzzle(p);
}

$("openCodeBtn").onclick = () => {
  $("codeInput").value = "";
  $("codeError").textContent = "";
  $("codeModal").hidden = false;
  setTimeout(() => $("codeInput").focus(), 60);
};
function submitCode() {
  const r = readPuzzleCode($("codeInput").value);
  if (r.error) { $("codeError").textContent = r.error; buzz(30); return; }
  $("codeModal").hidden = true;
  playShared(r);
}
$("codeGo").onclick = submitCode;
$("codeInput").addEventListener("keydown", (e) => { if (e.key === "Enter") submitCode(); });
$("codeInput").addEventListener("input", () => { $("codeError").textContent = ""; });
$("codeClose").onclick = () => { $("codeModal").hidden = true; };

// ---------- Leaderboard ----------
// Stars per difficulty, plus an Overall score where harder stars are worth more,
// so farming Very easy doesn't win. Other players are placeholders for the playtest.
const WEIGHTS = { "very-easy": 1, easy: 2, medium: 3, hard: 5, "very-hard": 8, extreme: 12, custom: 20 };
let leaderTab = "overall";
const FAKE_NAMES = ["Mira", "glider_fan", "Toma", "pixelpond", "Nino", "Ava R.", "blinker", "Luka", "sunny_side", "Kai", "Elene", "R. Okafor",
  "midnightowl", "Leo", "June", "toad42", "Ida", "beehive", "Theo", "Zuri", "Pavel", "cellmate", "Noor", "Ilia", "oscillator",
  "Maya", "Giorgi", "loaf_life", "Sami", "Hana", "spaceship", "Dato", "Lena", "Rio", "still_life", "Ana", "Felix", "quietgrid", "Ben", "Tika"];

function fakePlayers() {
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  return FAKE_NAMES.map((name) => {
    const skill = rand();                       // casual players stay on easy boards, skilled ones climb
    const stars = {};
    DIFFICULTIES.forEach((d, i) => {
      const reach = Math.max(0, 1 - Math.abs(i / 5 - skill) * 1.6);
      stars[d.id] = Math.round(reach * (40 + rand() * 260));
    });
    return { name, stars };
  });
}
const overallScore = (stars) => DIFFICULTIES.reduce((t, d) => t + (stars[d.id] || 0) * WEIGHTS[d.id], 0);

function renderLeaders() {
  const tabs = [{ id: "overall", name: "Overall" }, ...DIFFICULTIES.map((d) => ({ id: d.id, name: d.name }))];
  $("leaderTabs").innerHTML = tabs.map((t) => `<button class="${t.id === leaderTab ? "on" : ""}" data-id="${t.id}">${t.name}</button>`).join("");
  $("leaderTabs").querySelectorAll("button").forEach((b) => (b.onclick = () => { leaderTab = b.dataset.id; renderLeaders(); }));
  const myStars = Object.fromEntries(DIFFICULTIES.map((d) => [d.id, S.diffStats[d.id]?.stars || 0]));
  const score = (p) => (leaderTab === "overall" ? overallScore(p.stars) : p.stars[leaderTab] || 0);
  const all = [...fakePlayers(), { name: "You", stars: myStars, me: true }]
    .map((p) => ({ ...p, score: score(p) }))
    .sort((a, b) => b.score - a.score || (a.me ? -1 : 1));
  const unit = leaderTab === "overall" ? "pts" : "★";
  $("leadersSub").textContent = leaderTab === "overall" ? "Weighted by difficulty" : `Stars earned on ${difficulty(leaderTab).name}`;
  $("leaderNote").innerHTML = leaderTab === "overall"
    ? `Harder stars count more: ${DIFFICULTIES.map((d) => `${d.name} ×${WEIGHTS[d.id]}`).join(" · ")}`
    : "Only stars earned on this difficulty count here.";
  const row = (p, i) => `<li class="${p.me ? "me" : ""}"><span class="rank">${i + 1}</span><span class="avatar">${p.me ? icon("star", "fill") : p.name[0].toUpperCase()}</span><span class="name">${p.name}</span><span class="score">${p.score.toLocaleString()} <small>${unit}</small></span></li>`;
  $("leaderList").innerHTML = all.slice(0, 25).map(row).join("");
  const myRank = all.findIndex((p) => p.me);
  $("leaderMe").hidden = myRank < 25;
  if (myRank >= 25) $("leaderMe").innerHTML = `<ol class="leader-list" start="${myRank + 1}">${row(all[myRank], myRank)}</ol>`;
}
$("leadersBtn").onclick = () => go("leaders");

// ---------- Start ----------
// The Android app is the store version: no playtest tag, and the leaderboard stays
// hidden until real online rankings exist (placeholder players would mislead).
if (NATIVE) {
  document.querySelector(".playtest-tag").hidden = true;
  $("leadersBtn").hidden = true;
  $("shop").querySelector(".bar-title span").textContent = "Coins for abilities, continues and themes";
}
show("home");
if (openSharedPattern()) { /* a friend's link: straight to their pattern, the intro waits for next time */ }
else if (!S.seenIntro) showIntro(0);
else if (!S.seenSetup) showSetup();          // players from before Settings existed: show the new choices once
scheduleReminders(S, store.today());
document.addEventListener("visibilitychange", () => { if (!document.hidden) { scheduleReminders(S, store.today()); if (current === "home") refreshHome(); } });

// Offline support for the installable web app (not needed inside the Android app).
if ("serviceWorker" in navigator && !window.Capacitor && location.protocol === "https:") {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}
