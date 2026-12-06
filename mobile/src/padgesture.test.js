// node src/padgesture.test.js
import { LOCK_PX, MOVE_GAIN, SCROLL_GAIN, SWIPE3_PX, SWIPE3_STEP_PX, TAP_DRAG_WINDOW, TAP_MS, TAP_TRAVEL, ZOOM_PX_PER_NOTCH, accelGain, createPadGesture } from "./padgesture.js";
let n = 0, ok = 0;
function t(name, cond, info) { n++; if (cond) ok++; else console.log("FAIL", name, JSON.stringify(info)); }
const P = (id, x, y) => ({ id, x, y });
const of = (acts, type) => acts.filter((a) => a.type === type);
const sum = (acts, k) => acts.reduce((s, a) => s + a[k], 0);

t("constants", TAP_MS === 250 && TAP_TRAVEL === 12 && LOCK_PX === 10 && ZOOM_PX_PER_NOTCH === 40 && MOVE_GAIN === 1.5 && SCROLL_GAIN === 1.5);

// acceleration curve
t("accel floor", accelGain(0.1) === 0.6 && accelGain(0.15) === 0.6, accelGain(0.1));
t("accel ceiling", accelGain(2) === 2.5 && accelGain(1.5) === 2.5, accelGain(2));
t("accel midpoint", Math.abs(accelGain(0.825) - 1.55) < 1e-9, accelGain(0.825));
t("accel monotonic", (() => { let p = -1; for (let s = 0; s <= 2; s += 0.01) { const g = accelGain(s); if (g < p) return false; p = g; } return true; })());

// 1 finger
{
  const slow = createPadGesture();
  slow.start([P(1, 100, 100)], 0);
  const a = slow.move([P(1, 110, 100)], 100);
  const fast = createPadGesture();
  fast.start([P(1, 100, 100)], 0);
  const b = fast.move([P(1, 110, 100)], 5);
  // 10 px * 1.5 * 0.6 = 9 (slow); 10 * 1.5 * 2.5 = 37.5 -> 38 whole px (fast)
  t("slow move is finer than fast move", a.length === 1 && a[0].type === "move" && a[0].dx === 9 && a[0].dy === 0 && b.length === 1 && b[0].dx === 38 && b[0].dy === 0, { a, b });
}
{
  const g = createPadGesture();
  g.start([P(1, 100, 100)], 0);
  const a = g.move([P(1, 103, 100)], 20);
  const b = g.move([P(1, 106, 100)], 21); // dt 1 ms -> clamped to 4 ms
  const all = a.concat(b);
  // intended: 3 * 0.9 (0.15 px/ms) + 3 * 1.5 * gain(0.75 px/ms); with dt 1 ms it would be 2.7 + 11.25
  const want = 3 * MOVE_GAIN * accelGain(3 / 20) + 3 * MOVE_GAIN * accelGain(3 / 4);
  t("speed uses dt >= 4 ms", Math.abs(sum(all, "dx") - want) <= 0.5, all);
}
{
  // slow precise move at 120 Hz: every sample alone is under one pixel; the engine carries the rest
  const g = createPadGesture();
  g.start([P(1, 100, 100)], 0);
  let acts = [], want = 0, x = 100;
  for (let i = 1; i <= 125; i++) {
    x += 0.05 * 8;
    want += 0.05 * 8 * MOVE_GAIN * accelGain(0.05);
    acts = acts.concat(g.move([P(1, x, 100)], 8 * i));
  }
  const mv = of(acts, "move");
  t("slow move keeps sub-pixel rest", Math.abs(sum(mv, "dx") - want) <= 1 && want > 40 && mv.every((m) => Number.isInteger(m.dx) && Number.isInteger(m.dy) && (m.dx || m.dy)), { want, mv });
}
{
  // the rest belongs to one gesture: a new touch starts from zero
  const g = createPadGesture();
  g.start([P(1, 100, 100)], 0);
  const a = g.move([P(1, 100.4, 100)], 8); // 0.4 * 0.9 = 0.36: nothing yet
  g.end([], 600);
  g.start([P(1, 100, 100)], 700);
  const b = g.move([P(1, 100.4, 100)], 708);
  t("sub-pixel rest resets per gesture", a.length === 0 && of(b, "move").length === 0, { a, b });
}
{
  const g = createPadGesture({ clickBtn: () => "right" });
  g.start([P(1, 100, 100)], 0);
  g.move([P(1, 104, 100)], 50);
  const a = g.end([], 120);
  const p = g.poll(120 + TAP_DRAG_WINDOW);
  t("1-finger tap clicks clickBtn() on poll", a.length === 0 && p.length === 1 && p[0].type === "click" && p[0].btn === "right", { a, p });
}
{
  const g = createPadGesture();
  g.start([P(1, 100, 100)], 0);
  const a = g.end([], 400);
  const h = createPadGesture();
  h.start([P(1, 100, 100)], 0);
  h.move([P(1, 120, 100)], 50);
  const b = h.end([], 100);
  t("long press or travel is not a tap", of(a, "click").length === 0 && of(b, "click").length === 0, { a, b });
}

// 2 fingers: pinch vs pan
function two(g, ax, ay, bx, by, now) { return g.move([P(1, ax, ay), P(2, bx, by)], now); }
function startTwo(g, ax, ay, bx, by, now = 0) { g.start([P(1, ax, ay)], now); return g.start([P(1, ax, ay), P(2, bx, by)], now); }
{
  const g = createPadGesture();
  startTwo(g, 100, 200, 200, 200);
  let acts = [];
  // spread 60 px total (10 px per step), midpoint drifts 8 px to the right
  for (let i = 1; i <= 6; i++) {
    const drift = (8 * i) / 6;
    acts = acts.concat(two(g, 100 - 5 * i + drift, 200, 200 + 5 * i + drift, 200, i * 16));
  }
  acts = acts.concat(g.end([P(2, 238, 200)], 120), g.end([], 130));
  const z = of(acts, "zoom");
  t("pinch lock ignores drift", z.length === 1 && z[0].dy === 120 && of(acts, "scroll").length === 0 && of(acts, "move").length === 0, acts);
  const labels = of(acts, "label");
  t("zoom in label, cleared at end", labels[0]?.text === "Zoom in di PC" && labels[0].zoom === true && labels[labels.length - 1].text === null && !labels[labels.length - 1].zoom, labels);
  t("pinch is not a tap", of(acts, "click").length === 0, acts);
}
{
  const g = createPadGesture();
  startTwo(g, 100, 300, 200, 300);
  let acts = [];
  // both fingers 50 px up (5 px per step), distance grows 6 px
  for (let i = 1; i <= 10; i++) acts = acts.concat(two(g, 100 - 0.3 * i, 300 - 5 * i, 200 + 0.3 * i, 300 - 5 * i, i * 50));
  acts = acts.concat(g.end([], 600));
  const s = of(acts, "scroll");
  t("pan lock ignores spread", s.length > 0 && of(acts, "zoom").length === 0 && Math.abs(sum(s, "dy") + 75) < 1e-9 && Math.abs(sum(s, "dx")) < 1e-9, acts);
  const labels = of(acts, "label");
  t("pan label once, cleared at end", labels.length === 2 && labels[0].text === "Scroll / geser" && labels[1].text === null, labels);
}
{
  const g = createPadGesture();
  startTwo(g, 100, 200, 300, 200);
  let acts = [];
  for (let i = 1; i <= 8; i++) acts = acts.concat(two(g, 100 + 5 * i, 200, 300 - 5 * i, 200, i * 16));
  const z = of(acts, "zoom");
  t("pinch in = zoom out", z.length === 2 && z.every((a) => a.dy === -120) && of(acts, "label")[0]?.text === "Zoom out di PC", acts);
  // reverse: spread back 40 px -> zoom in label follows the latest direction
  let back = [];
  for (let i = 1; i <= 4; i++) back = back.concat(two(g, 140 - 5 * i, 200, 260 + 5 * i, 200, 200 + i * 16));
  t("zoom label follows direction", of(back, "zoom").length === 1 && of(back, "zoom")[0].dy === 120 && of(back, "label")[0]?.text === "Zoom in di PC", back);
}

// glide
function pan(speed) {
  const g = createPadGesture();
  startTwo(g, 100, 500, 200, 500);
  let acts = [];
  for (let i = 1; i <= 20; i++) acts = acts.concat(two(g, 100, 500 - speed * 10 * i, 200, 500 - speed * 10 * i, i * 10));
  acts = acts.concat(g.end([P(2, 200, 500 - speed * 200)], 200), g.end([], 200));
  return acts;
}
{
  const fast = pan(1), slow = pan(0.1);
  const f = of(fast, "fling");
  t("fast pan release flings", f.length === 1 && Math.abs(Math.abs(f[0].vy) - 1.5) < 1e-9 && f[0].vy < 0 && Math.abs(f[0].vx) < 1e-9, f);
  t("slow pan release does not fling", of(slow, "fling").length === 0 && of(slow, "scroll").length > 0, slow);
}
{
  // fingers stop, hold, then lift: nothing in the last 80 ms -> no fling
  const g = createPadGesture();
  startTwo(g, 100, 500, 200, 500);
  for (let i = 1; i <= 20; i++) two(g, 100, 500 - 10 * i, 200, 500 - 10 * i, i * 10);
  const a = g.end([], 500);
  t("held pan does not fling", of(a, "fling").length === 0, a);
}

{
  // 1 px/ms pan, 16 ms samples, fingers lift 100 ms apart -> still glides
  const g = createPadGesture();
  startTwo(g, 100, 500, 200, 500);
  for (let i = 1; i <= 15; i++) two(g, 100, 500 - 16 * i, 200, 500 - 16 * i, i * 16);
  const a = g.end([P(2, 200, 260)], 240).concat(g.end([], 340));
  const f = of(a, "fling");
  t("staggered lift (100 ms apart) still flings", f.length === 1 && Math.abs(f[0].vy + 1.5) < 1e-9, a);
  const h = createPadGesture();
  startTwo(h, 100, 500, 200, 500);
  for (let i = 1; i <= 15; i++) two(h, 100, 500 - 16 * i, 200, 500 - 16 * i, i * 16);
  const b = h.end([P(2, 200, 260)], 240).concat(h.end([], 400));
  t("final lift > 150 ms after the first does not fling", of(b, "fling").length === 0, b);
}

// finger count changes
{
  // locked pan + 3rd finger: emits nothing more until all lift, no catch-up jump
  const g = createPadGesture();
  startTwo(g, 100, 500, 200, 500);
  let acts = [];
  for (let i = 1; i <= 4; i++) acts = acts.concat(two(g, 100, 500 - 5 * i, 200, 500 - 5 * i, i * 16));
  const before = sum(of(acts, "scroll"), "dy");
  let after = g.start([P(1, 100, 480), P(2, 200, 480), P(3, 300, 480)], 80);
  for (let i = 1; i <= 4; i++) after = after.concat(g.move([P(1, 100, 480 - 10 * i), P(2, 200, 480 - 10 * i), P(3, 300, 480 - 10 * i)], 80 + i * 16));
  after = after.concat(g.end([P(1, 100, 440), P(2, 200, 440)], 160));
  for (let i = 1; i <= 3; i++) after = after.concat(two(g, 100, 440 - 5 * i, 200, 440 - 5 * i, 160 + i * 16));
  after = after.concat(g.end([], 240));
  t("3rd finger on a locked pan stops it (no jump)", Math.abs(before + 30) < 1e-9 && of(after, "scroll").length === 0 && of(after, "fling").length === 0 && of(after, "move").length === 0, { before, after });
}
{
  const g = createPadGesture();
  startTwo(g, 100, 500, 200, 500);
  for (let i = 1; i <= 5; i++) two(g, 100, 500 - 5 * i, 200, 500 - 5 * i, i * 16);
  let acts = g.end([P(2, 200, 475)], 100);
  for (let i = 1; i <= 3; i++) acts = acts.concat(g.move([P(2, 200 + 10 * i, 475)], 100 + i * 16));
  acts = acts.concat(g.end([], 200));
  t("lifting one of two fingers does not move the cursor", of(acts, "move").length === 0 && of(acts, "scroll").length === 0, acts);
}
{
  const g = createPadGesture();
  g.start([P(1, 100, 100)], 0);
  const m = g.move([P(1, 120, 100)], 16);
  const s = g.start([P(1, 120, 100), P(2, 220, 100)], 30);
  let acts = s;
  for (let i = 1; i <= 4; i++) acts = acts.concat(two(g, 120, 100 - 5 * i, 220, 100 - 5 * i, 30 + i * 16));
  t("1->2 fingers resets baselines, starts pan", of(m, "move").length === 1 && of(acts, "move").length === 0 && Math.abs(sum(of(acts, "scroll"), "dy") + 30) < 1e-9, { m, acts });
}

// taps
{
  const g = createPadGesture();
  g.start([P(1, 100, 100)], 0);
  g.start([P(1, 100, 100), P(2, 200, 100)], 10);
  g.move([P(1, 102, 101), P(2, 201, 100)], 40);
  const a = g.end([P(2, 201, 100)], 80).concat(g.end([], 90));
  const c = of(a, "click");
  t("2-finger tap = right click", c.length === 1 && c[0].btn === "right" && of(a, "move").length === 0, a);
}
{
  const g = createPadGesture();
  g.start([P(1, 100, 100)], 0);
  g.start([P(1, 100, 100), P(2, 200, 100)], 5);
  g.start([P(1, 100, 100), P(2, 200, 100), P(3, 300, 100)], 12);
  const a = g.end([P(2, 200, 100), P(3, 300, 100)], 90).concat(g.end([P(3, 300, 100)], 95), g.end([], 100));
  const c = of(a, "click");
  t("3-finger tap = middle click", c.length === 1 && c[0].btn === "middle", a);
}
{
  const g = createPadGesture();
  startTwo(g, 100, 100, 200, 100);
  const a = g.end([P(2, 200, 100)], 200).concat(g.end([], 300));
  t("slow 2-finger touch is not a tap", of(a, "click").length === 0, a);
}

{
  // finger 1 slides 14 px sideways (no lock: spread ~1 px, midpoint 7 px) and lifts first
  const g = createPadGesture();
  startTwo(g, 100, 100, 200, 100);
  g.move([P(1, 100, 114), P(2, 200, 100)], 40);
  const a = g.end([P(2, 200, 100)], 80).concat(g.end([], 100));
  t("lifted finger travel still counts against a tap", of(a, "click").length === 0, a);
}

// timers (Task 3 adds pending taps)
{
  const g = createPadGesture();
  t("poll/due idle", Array.isArray(g.poll(0)) && g.poll(0).length === 0 && g.due() === null);
  g.start([P(1, 0, 0)], 0);
  t("cancel mid-gesture emits no click", g.cancel().every((a) => a.type !== "click") && of(g.end([], 50), "click").length === 0);
}

// Task 3: delayed tap, double tap, tap-and-drag
t("task 3 constants", TAP_DRAG_WINDOW === 250 && SWIPE3_PX === 40 && SWIPE3_STEP_PX === 80);
function tapOnce(g, t0 = 0, t1 = 100) { g.start([P(1, 100, 100)], t0); return g.end([], t1); }
{
  const g = createPadGesture();
  const a = tapOnce(g);
  const d = g.due(), p349 = g.poll(349), p350 = g.poll(350);
  t("single tap clicks on poll", of(a, "click").length === 0 && d === 350 && p349.length === 0 && JSON.stringify(p350) === JSON.stringify([{ type: "click", btn: "left" }]) && g.due() === null && g.poll(1000).length === 0, { a, d, p349, p350 });
}
{
  const g = createPadGesture();
  const a = tapOnce(g);
  const s = g.start([P(1, 102, 101)], 250);
  const dueDuring = g.due();
  const b = g.end([], 300);
  const c = of(b, "click");
  t("double tap = two clicks", of(a, "click").length === 0 && s.length === 0 && dueDuring === null && c.length === 2 && c.every((x) => x.btn === "left") && g.poll(1000).length === 0 && g.due() === null, { a, s, b });
}
function tapDrag(clickBtn) {
  const g = createPadGesture(clickBtn ? { clickBtn } : undefined);
  tapOnce(g);
  let acts = g.start([P(1, 100, 100)], 250);
  for (let i = 1; i <= 3; i++) acts = acts.concat(g.move([P(1, 100 + 10 * i, 100)], 250 + 16 * i));
  return { g, acts };
}
{
  const { g, acts } = tapDrag();
  const iDown = acts.findIndex((a) => a.type === "down");
  const iMove = acts.findIndex((a) => a.type === "move");
  const lift = g.end([], 400);
  t("tap-and-drag", iDown >= 0 && acts[iDown].btn === "left" && acts[iDown + 1]?.type === "label" && acts[iDown + 1].text === "Menyeret" && iMove > iDown && of(acts, "click").length === 0 && of(lift, "up").length === 1 && of(lift, "up")[0].btn === "left" && of(lift, "label").pop()?.text === null && of(lift, "click").length === 0 && g.poll(2000).length === 0, { acts, lift });
  // first sample (10 px) is under TAP_TRAVEL: no move before the down
  t("tap-drag waits for TAP_TRAVEL", acts.slice(0, iDown).every((a) => a.type !== "move"), acts);
  // the travel so far (20 px at the crossing sample) is included in the first move: dx = 20 * gain, whole px
  const mv = of(acts, "move");
  t("tap-drag first move includes travel so far", mv[0].dx === Math.round(20 * MOVE_GAIN * accelGain(10 / 16)), mv);
  // the drag keeps the sub-pixel rest too: total = (20 + 10) px * gain, within 1 px
  t("tap-drag moves are whole px, rest carried", mv.every((m) => Number.isInteger(m.dx)) && Math.abs(sum(mv, "dx") - 30 * MOVE_GAIN * accelGain(10 / 16)) <= 1, mv);
}
{
  const { g, acts } = tapDrag(() => "right");
  const lift = g.end([], 400);
  t("tap-and-drag uses clickBtn()", of(acts, "down")[0]?.btn === "right" && of(lift, "up")[0]?.btn === "right", { acts, lift });
}
{
  const { g } = tapDrag();
  const c = g.cancel();
  t("cancel releases tap-drag button", of(c, "up").length === 1 && of(c, "up")[0].btn === "left" && g.cancel().length === 0 && g.poll(5000).length === 0, c);
}
{
  // second touch held still past TAP_MS: not a tap, not a drag -> the first tap's single click on lift
  const g = createPadGesture();
  tapOnce(g);
  g.start([P(1, 100, 100)], 250);
  const p = g.poll(600);
  const b = g.end([], 700);
  t("held second touch = single click on lift", p.length === 0 && of(b, "click").length === 1 && of(b, "down").length === 0 && g.due() === null, { p, b });
}
{
  // second touch becomes 2 fingers: the pending click fires right away, then the 2-finger gesture runs
  const g = createPadGesture();
  tapOnce(g);
  g.start([P(1, 100, 100)], 250);
  const s = g.start([P(1, 100, 100), P(2, 200, 100)], 260);
  const b = g.end([], 300);
  t("second touch turning into 2 fingers flushes the pending click", of(s, "click").length === 1 && s[0].btn === "left" && of(b, "click").length === 1 && of(b, "click")[0].btn === "right" && g.due() === null, { s, b });
}
{
  // no poll before the next touch, which starts after the click was due: the click is flushed at start
  const g = createPadGesture();
  tapOnce(g);
  const s = g.start([P(1, 100, 100)], 400);
  const b = g.end([], 450);
  t("late touch flushes an overdue click", of(s, "click").length === 1 && of(b, "click").length === 0 && g.due() === 700, { s, b });
}

// Task 3: 3-finger swipes
function three(g, dx, dy, now) { return g.move([P(1, 100 + dx, 300 + dy), P(2, 200 + dx, 300 + dy), P(3, 300 + dx, 300 + dy)], now); }
function swipe3(sx, sy, steps) {
  const g = createPadGesture();
  let acts = g.start([P(1, 100, 300), P(2, 200, 300), P(3, 300, 300)], 0);
  for (let i = 1; i <= steps; i++) acts = acts.concat(three(g, sx * i, sy * i, i * 16));
  return { g, acts };
}
{
  const { g, acts } = swipe3(0, -10, 20);
  const end = g.end([], 400);
  const c = of(acts.concat(end), "combo");
  t("3 up = Task View once", c.length === 1 && JSON.stringify(c[0].keys) === '["win","tab"]' && !c[0].hold && of(acts, "label")[0]?.text === "Task View" && of(end, "label").pop()?.text === null && of(end, "click").length === 0, { acts, end });
}
{
  const { g, acts } = swipe3(0, 10, 20);
  const c = of(acts.concat(g.end([], 400)), "combo");
  t("3 down = Desktop once", c.length === 1 && JSON.stringify(c[0].keys) === '["win","d"]' && of(acts, "label")[0]?.text === "Desktop", acts);
}
{
  const { g, acts } = swipe3(10, 0, 19);
  const hold = of(acts, "combo");
  const end = g.end([], 400);
  const rel = of(end, "combo");
  t("3 right steps", hold.length === 2 && hold.every((c) => c.hold && JSON.stringify(c.keys) === '["alt","tab"]') && of(acts, "label")[0]?.text === "Pindah aplikasi" && rel.length === 1 && rel[0].release && JSON.stringify(rel[0].keys) === '["alt","shift","tab"]' && of(end, "click").length === 0, { acts, end });
}
{
  const { g, acts } = swipe3(-10, 0, 13);
  const hold = of(acts, "combo");
  t("3 left steps", hold.length === 2 && hold.every((c) => c.hold && JSON.stringify(c.keys) === '["alt","shift","tab"]') && of(g.end([], 400), "combo").length === 1, acts);
}
{
  // right 3 steps (40, 120, 200), then back 80 px -> one left step
  const { g, acts } = swipe3(10, 0, 20);
  let back = [];
  for (let i = 1; i <= 8; i++) back = back.concat(three(g, 200 - 10 * i, 0, 400 + i * 16));
  t("3-finger swipe back steps left", of(acts, "combo").length === 3 && of(back, "combo").length === 1 && JSON.stringify(of(back, "combo")[0].keys) === '["alt","shift","tab"]', { acts, back });
}
{
  // left step holds Shift; reversing right must lift Shift first (Alt stays down), else Tab keeps going left
  const kind = (a) => `${a.keys.join("+")}:${a.hold ? "hold" : a.release ? "release" : "tap"}`;
  const { g, acts } = swipe3(-10, 0, 6); // x -60: one left step
  let back = [];
  for (let i = 1; i <= 12; i++) back = back.concat(three(g, -60 + 10 * i, 0, 200 + i * 16)); // to x +60
  const seq = of(acts.concat(back), "combo").map(kind);
  t("left then right lifts Shift before alt+tab", JSON.stringify(seq) === JSON.stringify(["alt+shift+tab:hold", "shift:release", "alt+tab:hold"]), seq);
  const end = of(g.end([], 600), "combo").map(kind);
  t("left then right still releases all on lift", JSON.stringify(end) === '["alt+shift+tab:release"]', end);
}
{
  // right (40), left (-40), right (+40), each a step
  const kind = (a) => `${a.keys.join("+")}:${a.hold ? "hold" : a.release ? "release" : "tap"}`;
  const { g, acts } = swipe3(10, 0, 4); // x 40: right step, ref 40
  let more = [];
  for (let i = 1; i <= 8; i++) more = more.concat(three(g, 40 - 10 * i, 0, 100 + i * 16)); // to x -40: left step
  for (let i = 1; i <= 8; i++) more = more.concat(three(g, -40 + 10 * i, 0, 300 + i * 16)); // to x 40: right step
  const seq = of(acts.concat(more), "combo").map(kind);
  t("right, left, right: Shift lifted only before the second right", JSON.stringify(seq) === JSON.stringify(["alt+tab:hold", "alt+shift+tab:hold", "shift:release", "alt+tab:hold"]), seq);
}
{
  const g = createPadGesture();
  tapOnce(g);
  const c = g.cancel();
  t("cancel drops the pending click", c.length === 0 && g.poll(5000).length === 0 && g.due() === null, c);
}
{
  const { g } = swipe3(10, 0, 10);
  const c = g.cancel();
  const rel = of(c, "combo");
  t("cancel releases Alt", rel.length === 1 && rel[0].release && JSON.stringify(rel[0].keys) === '["alt","shift","tab"]' && g.cancel().length === 0, c);
}
{
  const { g, acts } = swipe3(0, 5, 6); // 30 px: under SWIPE3_PX
  t("3 fingers under SWIPE3_PX do nothing", acts.length === 0 && of(g.end([], 400), "combo").length === 0, acts);
}
console.log(`${ok}/${n} ok`);
if (ok !== n) process.exit(1);
