/** Pure motion numbers (shared by motion.js worklets and tests).
 * Timings follow the transitions.dev scale: small things 150 ms, menus and
 * sliding highlights 250 ms, the sheet 400 ms, exits shorter than enters.
 * One curve, and it never overshoots. */
export const MOTION = {
  ease: [0.22, 1, 0.36, 1], // cubic-bezier
  pressMs: 150,
  pressScale: 0.96,
  clickScale: 0.6, // cursor ring while a mouse button is down
  moveMs: 250, // sliding highlight, switch thumb, icon and text swaps
  openMs: 250, // menus and dialogs
  closeMs: 150,
  sheetOpenMs: 400,
  sheetCloseMs: 350,
  settleMs: 300, // viewer handle once the finger lifts
  popFrom: 0.97, // menus grow from 97% at their origin
  touchPx: 24, // a menu opened from a held item starts at most this far toward it
  sheetRise: 0.35, // sheets rise from 35% of the screen height below
  iconFrom: 0.25, // swapped icons grow from 25%
  swapPx: 4, // swapped text rises this far
  barPx: 8, // the reconnect bar drops in from this far above
  pulseMs: 700, // one half-cycle of a breathing pulse
  listStagger: 40, // ms between rows of a short list (previous PCs)
  stagger: 15, // ms per row for grids that appear
  staggerMax: 240,
};

/** Frame of a panel at progress v (0 closed, 1 open). */
export function panelFrame(kind, v, height, dx = 0, dy = 0) {
  "worklet";
  if (kind === "sheet") return { opacity: v, x: 0, y: (1 - v) * height * MOTION.sheetRise, scale: 1 };
  if (kind === "pop") return { opacity: v, x: 0, y: 0, scale: MOTION.popFrom + (1 - MOTION.popFrom) * v };
  if (kind === "touch") return { opacity: v, x: dx * (1 - v), y: dy * (1 - v), scale: MOTION.popFrom + (1 - MOTION.popFrom) * v };
  return { opacity: v, x: 0, y: 0, scale: 1 };
}

/** Open and close time of a panel kind. */
export function panelMs(kind, opening) {
  if (kind === "sheet") return opening ? MOTION.sheetOpenMs : MOTION.sheetCloseMs;
  return opening ? MOTION.openMs : MOTION.closeMs;
}

/** Same direction as (dx, dy), at most `max` long: enough to show where a
 * menu came from without flying across the screen. */
export function towards(dx, dy, max = MOTION.touchPx) {
  const d = Math.hypot(dx, dy);
  if (!(d > max)) return { x: dx || 0, y: dy || 0 };
  return { x: (dx / d) * max, y: (dy / d) * max };
}

/** Viewer handle: share of the control area still open (1 = all of it) after
 * the finger moved dy px down from `start`. */
export function foldProgress(start, dy, height) {
  "worklet";
  const p = start - dy / Math.max(1, height);
  return p < 0 ? 0 : p > 1 ? 1 : p;
}

const FLICK = 600; // px/s: a quick swipe decides on its own

/** Where the handle settles: 0 (viewer enlarged) or 1 (controls shown). */
export function foldTarget(p, vy) {
  "worklet";
  if (vy > FLICK) return 0;
  if (vy < -FLICK) return 1;
  return p < 0.5 ? 0 : 1;
}

/** Delay before row `index` of a grid fades in. */
export function staggerDelay(index, cols) {
  const row = Math.floor(index / Math.max(1, cols));
  return Math.min(MOTION.staggerMax, row * MOTION.stagger * Math.max(1, cols) / 2);
}
