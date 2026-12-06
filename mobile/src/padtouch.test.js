// node src/padtouch.test.js
import { createPadTouchRouter, hitRect } from "./padtouch.js";
let n = 0, ok = 0;
function t(name, cond, info) { n++; if (cond) ok++; else console.log("FAIL", name, JSON.stringify(info)); }
const P = (id, x, y) => ({ id, x, y });
const ids = (ts) => ts.map((p) => p.id);
// Klik row above the pad, like the PAD tab.
const R = {
  left: { x: 0, y: 0, w: 150, h: 48 },
  middle: { x: 156, y: 0, w: 52, h: 48 },
  right: { x: 214, y: 0, w: 150, h: 48 },
  pad: { x: 0, y: 60, w: 364, h: 150 },
};
const THUMB = (x = 60, y = 20) => P(0, x, y);
const FINGER = (x = 200, y = 120) => P(1, x, y);

t("hitRect edges", hitRect(R.pad, 0, 60) && !hitRect(R.pad, 364, 60) && !hitRect(null, 1, 1));

// thumb on Klik kiri first, then a pad finger
{
  const r = createPadTouchRouter();
  const a = r.start([THUMB()], [0], R);
  t("thumb-first: press left", a.press.join() === "left" && !a.padStart && a.pad.length === 0, a);
  const b = r.start([THUMB(), FINGER()], [1], R);
  t("thumb-first: finger goes to pad only", b.padStart && ids(b.pad).join() === "1" && b.press.length === 0, b);
  const m = r.move([THUMB(), FINGER(230, 120)]);
  t("thumb-first: move sees only the pad finger", ids(m).join() === "1" && m[0].x === 230, m);
  const s = r.move([THUMB(60, 130), FINGER(240, 120)]);
  t("thumb sliding onto the pad stays the button", ids(s).join() === "1" && r.held() === "left", s);
  // thumb lifts first
  const e1 = r.end([FINGER()]);
  t("thumb-first, thumb ends first: release left, pad goes on", e1.release.join() === "left" && !e1.padLifted && ids(e1.pad).join() === "1", e1);
  const e2 = r.end([]);
  t("then finger ends: pad lifted, nothing left", e2.padLifted && e2.pad.length === 0 && e2.release.length === 0, e2);
}

// pad finger first, then the thumb
{
  const r = createPadTouchRouter();
  const a = r.start([FINGER()], [1], R);
  t("pad-first: pad start", a.padStart && ids(a.pad).join() === "1" && a.press.length === 0, a);
  const b = r.start([FINGER(), THUMB()], [0], R);
  t("pad-first: thumb presses left, pad still one finger", b.press.join() === "left" && !b.padStart && ids(b.pad).join() === "1", b);
  // pad finger lifts first
  const e1 = r.end([THUMB()]);
  t("pad-first, finger ends first: pad lifted, button held", e1.padLifted && e1.pad.length === 0 && e1.release.length === 0 && r.held() === "left", e1);
  const e2 = r.end([]);
  t("then thumb ends: release left", e2.release.join() === "left" && !e2.padLifted, e2);
}

// both land in one event and end together
{
  const r = createPadTouchRouter();
  const a = r.start([THUMB(), FINGER()], [0, 1], R);
  t("together: press + pad", a.press.join() === "left" && a.padStart && ids(a.pad).join() === "1", a);
  const e = r.end([]);
  t("together end: release + pad lifted", e.release.join() === "left" && e.padLifted, e);
}

// a touch starting outside both
{
  const r = createPadTouchRouter();
  const a = r.start([P(5, 400, 400)], [5], R);
  t("outside: nothing", !a.padStart && a.press.length === 0 && a.pad.length === 0, a);
  t("outside: move ignored", r.move([P(5, 100, 100)]).length === 0);
  const e = r.end([]);
  t("outside: end does nothing", !e.padLifted && e.release.length === 0, e);
  const g = r.start([P(5, 400, 400), FINGER()], [1], R);
  t("outside touch never joins the pad", ids(g.pad).join() === "1", g);
}

// id reuse after end
{
  const r = createPadTouchRouter();
  r.start([THUMB()], [0], R);
  r.end([]);
  const a = r.start([P(0, 200, 120)], [0], R);
  t("reused id after end: pad, no press/release", a.padStart && ids(a.pad).join() === "0" && a.press.length === 0 && a.release.length === 0, a);
}
{
  // end event never arrived, the OS reuses id 0 for a pad touch
  const r = createPadTouchRouter();
  r.start([THUMB()], [0], R);
  const a = r.start([P(0, 200, 120)], [0], R);
  t("reused id without end: old button released, new pad touch", a.release.join() === "left" && a.padStart && r.held() === null, a);
}
{
  // a touch that vanished from the list without an end
  const r = createPadTouchRouter();
  r.start([FINGER()], [1], R);
  const a = r.start([THUMB()], [0], R);
  t("missed pad end: padLifted before the press", a.padLifted && a.press.join() === "left" && a.pad.length === 0, a);
}

// one held button at a time; cancel; hidden rects
{
  const r = createPadTouchRouter();
  r.start([THUMB()], [0], R);
  const b = r.start([THUMB(), P(2, 300, 20)], [2], R);
  t("second button while one is held is ignored", b.press.length === 0 && r.held() === "left", b);
  t("its end releases nothing", r.end([THUMB()]).release.length === 0);
  r.start([THUMB(), FINGER()], [1], R);
  const c = r.cancel();
  t("cancel releases the held button and lifts the pad", c.release.join() === "left" && c.padLifted && r.held() === null, c);
  t("after cancel moves are ignored", r.move([THUMB(), FINGER()]).length === 0);
  const h = r.start([THUMB(), FINGER()], [0, 1], { pad: null, left: null });
  t("hidden rects: nothing routed", !h.padStart && h.press.length === 0, h);
}
{
  const r = createPadTouchRouter();
  t("middle and right", r.start([P(3, 180, 10)], [3], R).press.join() === "middle" && r.end([]).release.join() === "middle"
    && r.start([P(4, 300, 10)], [4], R).press.join() === "right");
}

console.log(`${ok}/${n} padtouch tests passed`);
if (ok !== n) process.exit(1);
