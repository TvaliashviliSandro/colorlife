// Builds Custom boards off the main thread, so the screen doesn't freeze
// (a 1000×1000 board takes a few seconds on a phone).
import { makePuzzle, puzzleConfig } from "./puzzles.js";

self.onmessage = (e) => {
  const { id, seed, diffId, dims } = e.data;
  try {
    const puzzle = makePuzzle(seed, puzzleConfig(diffId, dims), (f) => self.postMessage({ id, progress: f }));
    self.postMessage({ id, puzzle });
  } catch (err) {
    self.postMessage({ id, error: String(err?.message || err) });
  }
};
