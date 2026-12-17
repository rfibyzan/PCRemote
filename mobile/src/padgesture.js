/** Pure touchpad gesture engine (no RN imports, so `node src/padgesture.test.js` runs).
 *
 * Feed it touch samples (`{ id, x, y }` in page px, plus `now` in ms) and it
 * returns the actions to send. `end()` takes the touches STILL DOWN; the
 * gesture finishes when that list is empty.
 *
 *   1 finger   -> accelerated cursor move; quick tap -> click clickBtn() TAP_DRAG_WINDOW ms after
 *                 the lift (poll()/due()), unless a second touch starts first:
 *                 a second tap -> click, click; second touch travels > TAP_TRAVEL -> down,
 *                 drag (moves), up on lift
 *   2 fingers  -> lock once into pan (scroll + fling on release) or pinch (zoom)
 *   3 fingers  -> swipe up: Win+Tab, down: Win+D (once); sideways: Alt+Tab held, one step
 *                 per SWIPE3_STEP_PX, Alt released on lift
 *   2/3 taps   -> right / middle click
 *
 * Move dx/dy are whole pixels: the agent rounds every message, so the engine keeps the sub-pixel
 * rest of each gesture and adds it to the next sample (slow precise moves would otherwise round to 0).
 *
 * Action = { type: "move", dx, dy } | { type: "scroll", dx, dy }
 *        | { type: "fling", vx, vy } | { type: "zoom", dy }
 *        | { type: "click", btn } | { type: "down", btn } | { type: "up", btn }
 *        | { type: "combo", keys, hold?, release? } | { type: "label", text, zoom? }
 *
 * zoom: true marks the pinch label, so the caller can swap the text when the PC cannot zoom.
 */
import { FLING_MIN } from "./scrollmath.js";

export const TAP_MS = 250, TAP_TRAVEL = 12, LOCK_PX = 10, ZOOM_PX_PER_NOTCH = 40, MOVE_GAIN = 1.5, SCROLL_GAIN = 1.5;
export const TAP_DRAG_WINDOW = 250, SWIPE3_PX = 40, SWIPE3_STEP_PX = 80;

const ACCEL_LO = 0.15, ACCEL_HI = 1.5, GAIN_LO = 0.6, GAIN_HI = 2.5;
const MIN_DT = 4; // ms, floor for the speed of one sample
const FLING_WINDOW = 80; // ms of pan history (ending when the pair breaks) used for the release velocity
const FLING_LIFT_GAP = 150; // ms allowed between the first and the final lift for a fling
const NOTCH = 120;

/** Cursor gain for a finger speed in px/ms: 0.6 when slow, 2.5 when fast, linear between. */
export function accelGain(speed) {
  if (!(speed > ACCEL_LO)) return GAIN_LO;
  if (speed >= ACCEL_HI) return GAIN_HI;
  return GAIN_LO + ((speed - ACCEL_LO) / (ACCEL_HI - ACCEL_LO)) * (GAIN_HI - GAIN_LO);
}

const ZOOM_LABEL = { 1: "Zoom in di PC", "-1": "Zoom out di PC" };
const PAN_LABEL = "Scroll / geser";
const DRAG_LABEL = "Menyeret";
const SWIPE3_LABEL = { up: "Task View", down: "Desktop", side: "Pindah aplikasi" };
// releases every key of either step combo (shift too, harmless if only right steps were held)
const altRelease = () => ({ type: "combo", keys: ["alt", "shift", "tab"], release: true });

function newGesture(now) {
  return {
    t0: now,
    pts: new Map(), // id -> { sx, sy, x, y, t }
    max: 0, // most fingers down at once
    travel: 0, // farthest any lifted finger moved from where it landed
    mode: "one", // "one" | "two" | "three"
    stale: false, // finger count dropped below the mode's count: ignore moves until all lift
    locked: false, // a 2-finger lock happened: not a tap
    label: false, // a label is showing and must be cleared at the end
    second: false, // 1-finger touch that started while a tap's click was pending
    drag: null, // button held down by a tap-and-drag
    restX: 0, // cursor travel under one pixel, not sent yet
    restY: 0,
    two: null,
    three: null, // { ids, bx, by, lock: null | "v" | "h", ref, alt, shift }
  };
}

function midDist(g) {
  const [a, b] = g.two.ids.map((id) => g.pts.get(id));
  return { mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, d: Math.hypot(b.x - a.x, b.y - a.y) };
}

function mid3(g) {
  const ps = g.three.ids.map((id) => g.pts.get(id));
  return { mx: ps.reduce((s, p) => s + p.x, 0) / 3, my: ps.reduce((s, p) => s + p.y, 0) / 3 };
}

export function createPadGesture({ clickBtn = () => "left" } = {}) {
  let g = null;
  let pending = null; // { due }: a 1-finger tap's click, held back for TAP_DRAG_WINDOW ms

  /** Emit the held-back click now (its second touch turned into something else, or it is overdue). */
  function flushPending(out) {
    if (!pending) return;
    pending = null;
    if (g) g.second = false;
    out.push({ type: "click", btn: clickBtn() });
  }

  /** Add a fractional cursor move to the gesture's rest; emit its whole-pixel part, if any. */
  function pushMove(fx, fy, out) {
    g.restX += fx;
    g.restY += fy;
    const dx = Math.round(g.restX) + 0, dy = Math.round(g.restY) + 0; // + 0 turns -0 into 0
    if (!dx && !dy) return;
    g.restX -= dx;
    g.restY -= dy;
    out.push({ type: "move", dx, dy });
  }

  function track(touches, now) {
    for (const p of touches) {
      const s = g.pts.get(p.id);
      if (!s) g.pts.set(p.id, { sx: p.x, sy: p.y, x: p.x, y: p.y, t: now });
      else Object.assign(s, { x: p.x, y: p.y, t: now }); // baselines use where the fingers are now
    }
    g.max = Math.max(g.max, touches.length);
  }

  function beginTwo(touches, now) {
    g.mode = "two";
    g.stale = false;
    g.two = { ids: [touches[0].id, touches[1].id], lock: null, zoomAcc: 0, zoomDir: 0, hist: [], pairEnd: null };
    const m = midDist(g);
    Object.assign(g.two, { bx: m.mx, by: m.my, bd: m.d, mx: m.mx, my: m.my, d: m.d });
    g.two.hist.push({ t: now, x: m.mx, y: m.my });
  }

  function beginThree(touches) {
    g.mode = "three";
    g.two = null;
    g.three = { ids: touches.slice(0, 3).map((p) => p.id), lock: null, ref: 0, alt: false, shift: false };
    const m = mid3(g);
    Object.assign(g.three, { bx: m.mx, by: m.my });
  }

  /** Apply a finger-count change (from start() or a move() that brings new ids). */
  function regroup(touches, now, out) {
    const n = touches.length;
    if (g.drag) return; // extra fingers during a tap-and-drag are ignored; the drag goes on
    if (g.stale) return; // an abandoned gesture emits nothing until all lift
    if (n > 1 && g.second) flushPending(out); // the second touch is not a tap/drag: click the first tap now
    if (g.locked) {
      // a finger added to a locked pan/pinch: do not mix modes, stop until all lift (no glide either)
      if (n > 2) { breakPair(now); g.two.hist = []; }
      return;
    }
    if (n === 2 && g.mode === "one") beginTwo(touches, now);
    else if (n >= 3 && g.mode !== "three") beginThree(touches);
  }

  /** The locked pair stops being exactly two fingers: moves emit nothing until all lift. */
  function breakPair(now) {
    g.stale = true;
    if (g.two && g.two.pairEnd == null) g.two.pairEnd = now;
  }

  function zoomNotches(delta, out) {
    const z = g.two;
    z.zoomAcc += delta;
    const k = z.zoomAcc > 0 ? Math.floor(z.zoomAcc / ZOOM_PX_PER_NOTCH) : Math.ceil(z.zoomAcc / ZOOM_PX_PER_NOTCH);
    if (!k) return;
    z.zoomAcc -= k * ZOOM_PX_PER_NOTCH;
    const dir = Math.sign(k);
    setZoomLabel(dir, out);
    for (let i = 0; i < Math.abs(k); i++) out.push({ type: "zoom", dy: dir * NOTCH });
  }

  function setZoomLabel(dir, out) {
    if (!dir || dir === g.two.zoomDir) return;
    g.two.zoomDir = dir;
    g.label = true;
    out.push({ type: "label", text: ZOOM_LABEL[dir], zoom: true });
  }

  function moveTwo(now, out) {
    const z = g.two;
    const m = midDist(g);
    z.hist.push({ t: now, x: m.mx, y: m.my });
    while (z.hist.length > 2 && z.hist[0].t < now - FLING_WINDOW) z.hist.shift();
    if (!z.lock) {
      const shift = Math.hypot(m.mx - z.bx, m.my - z.by);
      const spread = Math.abs(m.d - z.bd);
      if (shift >= LOCK_PX || spread >= LOCK_PX) {
        g.locked = true;
        if (spread > shift) {
          z.lock = "zoom";
          setZoomLabel(Math.sign(m.d - z.bd), out);
          zoomNotches(m.d - z.bd, out);
        } else {
          z.lock = "pan";
          g.label = true;
          out.push({ type: "label", text: PAN_LABEL });
          out.push({ type: "scroll", dx: (m.mx - z.bx) * SCROLL_GAIN, dy: (m.my - z.by) * SCROLL_GAIN });
        }
      }
    } else if (z.lock === "pan") {
      const dx = m.mx - z.mx, dy = m.my - z.my;
      if (dx || dy) out.push({ type: "scroll", dx: dx * SCROLL_GAIN, dy: dy * SCROLL_GAIN });
    } else {
      zoomNotches(m.d - z.d, out);
    }
    Object.assign(z, { mx: m.mx, my: m.my, d: m.d });
  }

  /** One Alt+Tab step. A left step leaves Shift held on the PC (hold keeps every modifier down), so a
   * right step lifts Shift first (Alt stays down), or Tab would keep moving left. */
  function altStep(dir, out) {
    const z = g.three;
    z.alt = true;
    if (dir > 0 && z.shift) {
      z.shift = false;
      out.push({ type: "combo", keys: ["shift"], release: true });
    }
    if (dir < 0) z.shift = true;
    out.push({ type: "combo", keys: dir > 0 ? ["alt", "tab"] : ["alt", "shift", "tab"], hold: true });
  }

  /** 3-finger midpoint: lock a direction at SWIPE3_PX. Vertical fires once; sideways holds Alt and
   * steps Tab at lock and every further SWIPE3_STEP_PX (x travel 40, 120, 200, ...), either way. */
  function moveThree(out) {
    const z = g.three;
    const m = mid3(g);
    if (!z.lock) {
      const dx = m.mx - z.bx, dy = m.my - z.by;
      if (Math.hypot(dx, dy) < SWIPE3_PX) return;
      g.label = true;
      if (Math.abs(dy) > Math.abs(dx)) {
        z.lock = "v";
        out.push({ type: "combo", keys: dy < 0 ? ["win", "tab"] : ["win", "d"] });
        out.push({ type: "label", text: dy < 0 ? SWIPE3_LABEL.up : SWIPE3_LABEL.down });
        return;
      }
      z.lock = "h";
      const dir = Math.sign(dx);
      altStep(dir, out);
      out.push({ type: "label", text: SWIPE3_LABEL.side });
      z.ref = z.bx + dir * SWIPE3_PX;
    }
    if (z.lock !== "h") return;
    while (m.mx - z.ref >= SWIPE3_STEP_PX) { altStep(1, out); z.ref += SWIPE3_STEP_PX; }
    while (z.ref - m.mx >= SWIPE3_STEP_PX) { altStep(-1, out); z.ref -= SWIPE3_STEP_PX; }
  }

  /** Release velocity of the pan midpoint: first -> last sample in the FLING_WINDOW ms before the
   * pair broke (first lift, or `now` if both lifted together). No glide if the final lift comes more
   * than FLING_LIFT_GAP ms after the first. */
  function fling(now) {
    const end = g.two.pairEnd ?? now;
    if (now - end > FLING_LIFT_GAP) return null;
    const h = g.two.hist.filter((s) => s.t >= end - FLING_WINDOW && s.t <= end);
    if (h.length < 2) return null;
    const a = h[0], b = h[h.length - 1], dt = b.t - a.t;
    if (dt <= 0) return null;
    const vx = (b.x - a.x) / dt, vy = (b.y - a.y) / dt;
    // threshold on the vector magnitude (finger speed), before SCROLL_GAIN
    if (Math.hypot(vx, vy) < FLING_MIN) return null;
    return { type: "fling", vx: vx * SCROLL_GAIN, vy: vy * SCROLL_GAIN };
  }

  function isTap(now) {
    if (g.locked || g.three?.lock || g.drag || now - g.t0 > TAP_MS || g.travel > TAP_TRAVEL) return false;
    for (const p of g.pts.values()) if (Math.hypot(p.x - p.sx, p.y - p.sy) > TAP_TRAVEL) return false;
    return true;
  }

  function finish(now) {
    const out = [];
    if (g.two?.lock === "pan") {
      const f = fling(now);
      if (f) out.push(f);
    }
    if (g.drag) out.push({ type: "up", btn: g.drag });
    if (g.three?.alt) out.push(altRelease());
    if (isTap(now)) {
      if (g.max >= 3) out.push({ type: "click", btn: "middle" });
      else if (g.max === 2) out.push({ type: "click", btn: "right" });
      else if (g.second) {
        // double tap: both clicks now (the first tap's held-back one, then this one)
        pending = null;
        const btn = clickBtn();
        out.push({ type: "click", btn }, { type: "click", btn });
      } else pending = { due: now + TAP_DRAG_WINDOW };
    } else if (g.second) flushPending(out); // second touch held too long to be a tap, no drag
    if (g.label) out.push({ type: "label", text: null });
    g = null;
    return out;
  }

  return {
    start(touches, now) {
      if (!touches.length) return [];
      const out = [];
      if (!g) {
        // a lone touch before the pending click is due may be a double tap or a tap-and-drag
        const second = pending != null && touches.length === 1 && now < pending.due;
        if (!second) flushPending(out);
        g = newGesture(now);
        g.second = second;
      }
      track(touches, now);
      regroup(touches, now, out);
      return out;
    },

    move(touches, now) {
      if (!g || !touches.length) return [];
      const out = [];
      if (touches.some((p) => !g.pts.has(p.id))) {
        track(touches, now);
        regroup(touches, now, out);
      }
      const n = touches.length;
      for (const p of touches) {
        const s = g.pts.get(p.id);
        let dx = p.x - s.x, dy = p.y - s.y;
        const dt = now - s.t;
        s.x = p.x;
        s.y = p.y;
        s.t = now;
        if (g.mode !== "one" || n !== 1 || g.stale || !(dx || dy)) continue;
        const k = MOVE_GAIN * accelGain(Math.hypot(dx, dy) / Math.max(dt, MIN_DT));
        if (g.second && !g.drag) {
          // tap-and-drag: nothing until the second touch leaves TAP_TRAVEL, then press the button
          // and move by the whole travel so far (at this sample's speed gain) so the drag loses nothing
          if (Math.hypot(p.x - s.sx, p.y - s.sy) <= TAP_TRAVEL) continue;
          pending = null;
          g.drag = clickBtn();
          g.label = true;
          out.push({ type: "down", btn: g.drag }, { type: "label", text: DRAG_LABEL });
          dx = p.x - s.sx;
          dy = p.y - s.sy;
        }
        pushMove(dx * k, dy * k, out);
      }
      if (g.mode === "two" && !g.stale && n === 2 && g.two.ids.every((id) => touches.some((p) => p.id === id))) moveTwo(now, out);
      if (g.mode === "three" && !g.stale && g.three.ids.every((id) => touches.some((p) => p.id === id))) moveThree(out);
      return out;
    },

    end(touches, now) {
      if (!g) return [];
      if (!touches.length) return finish(now);
      const down = new Set(touches.map((p) => p.id));
      for (const [id, p] of [...g.pts]) {
        if (down.has(id)) continue;
        g.travel = Math.max(g.travel, Math.hypot(p.x - p.sx, p.y - p.sy));
        g.pts.delete(id);
      }
      if (g.mode !== "one" && touches.length < (g.mode === "two" ? 2 : 3)) breakPair(now);
      return [];
    },

    /** Abort: release whatever is held (drag button, Alt), drop the pending click. Idempotent. */
    cancel() {
      pending = null;
      if (!g) return [];
      const out = [];
      if (g.drag) out.push({ type: "up", btn: g.drag });
      if (g.three?.alt) out.push(altRelease());
      if (g.label) out.push({ type: "label", text: null });
      g = null;
      return out;
    },

    /** Timer tick: emits the pending tap's click once it is due (not while its second touch is down). */
    poll(now) {
      if (!pending || g?.second || now < pending.due) return [];
      const out = [];
      flushPending(out);
      return out;
    },

    /** When poll() next has something to emit, or null. */
    due() {
      return pending && !g?.second ? pending.due : null;
    },
  };
}
