// Run: node src/camera.test.js
import {
  camFor,
  camForRect,
  camToNorm,
  cursorHint,
  clampCam,
  expandRegion,
  fitCanvas,
  miniCursor,
  monitorToView,
  normToCam,
  pinchCam,
  regionCovers,
  regionFor,
  resolveCrop,
  rubber,
  viewToMonitor,
  visibleRect,
  zoomAt,
} from "./camera.js";

let pass = 0;
let fail = 0;
function ok(cond, name) {
  if (cond) pass += 1;
  else {
    fail += 1;
    console.log("FAIL", name);
  }
}
const near = (a, b, e = 1e-6) => Math.abs(a - b) <= e;

const VW = 400;
const VH = 300;
const fit = fitCanvas(VW, VH, 16 / 9);
const ID = { s: 1, tx: 0, ty: 0 };

ok(near(fit.bw, 400) && near(fit.bh, 225) && near(fit.oy, 37.5), "16:9 monitor fits by width");
const tall = fitCanvas(100, 300, 16 / 9);
ok(near(tall.bw, 100) && near(tall.bh, 56.25), "portrait view fits by width");

// identity: whole monitor visible
const v0 = visibleRect(ID, fit, VW, VH);
ok(near(v0.x, 0) && near(v0.y, 0) && near(v0.w, 1) && near(v0.h, 1), "identity shows whole monitor");

// round trip view <-> monitor
const cam = { s: 3, tx: 50, ty: -20 };
const m = viewToMonitor(123, 77, cam, fit, VW, VH);
const back = monitorToView(m.x, m.y, cam, fit, VW, VH);
ok(near(back.x, 123) && near(back.y, 77), "view<->monitor round trip");

// pinch keeps the focal content under the fingers
const f0 = { x: 100, y: 120 };
const before = viewToMonitor(f0.x, f0.y, ID, fit, VW, VH);
const p = pinchCam(ID, f0, f0, 2.5, VW, VH);
const after = viewToMonitor(f0.x, f0.y, p, fit, VW, VH);
ok(near(before.x, after.x) && near(before.y, after.y), "pinch anchors focal point");
ok(near(p.s, 2.5), "pinch scale");

// moving the focal point pans with the fingers
const p2 = pinchCam(ID, f0, { x: 140, y: 120 }, 2, VW, VH);
const under = viewToMonitor(140, 120, p2, fit, VW, VH);
ok(near(under.x, before.x) && near(under.y, before.y), "focal move pans content with fingers");

// zoom clamps
ok(near(pinchCam(ID, f0, f0, 100, VW, VH).s, 8), "max zoom 8");
ok(near(pinchCam(ID, f0, f0, 0.1, VW, VH).s, 1), "min zoom 1 (Fit)");

// zoomed: the canvas edge may reach the view centre (corners can be centred)
const c = clampCam({ s: 2, tx: 9999, ty: -9999 }, fit.bw, fit.bh, VW, VH);
ok(near(c.tx, fit.bw) && near(c.ty, -fit.bh), "clampCam lets a zoomed edge reach the view centre");
const cs = clampCam({ s: 1.1, tx: 9999, ty: 0 }, fit.bw, fit.bh, VW, VH);
ok(near(cs.tx, Math.max((1.1 * fit.bw - VW) / 2, 0.2 * 1.1 * fit.bw / 2)), "slight zoom: extra reach grows in");
const c1 = clampCam({ s: 1, tx: 30, ty: 30 }, fit.bw, fit.bh, VW, VH);
ok(near(c1.tx, 0) && near(c1.ty, 0), "at Fit the canvas is centred");

// rubber band: inside unchanged, outside damped
ok(rubber(10, 50, 400) === 10, "rubber passthrough");
ok(rubber(150, 50, 400) < 100 && rubber(150, 50, 400) > 50, "rubber damps overscroll");
ok(rubber(-150, 50, 400) > -100 && rubber(-150, 50, 400) < -50, "rubber damps negative overscroll");

// camFor / norm round trip
const cf = camFor(4, 0.3, 0.6, fit, VW, VH);
const n = camToNorm(cf, fit, VW, VH);
ok(near(n.z, 4) && near(n.cx, 0.3) && near(n.cy, 0.6), "camFor centres the requested point");
const cf2 = normToCam(n, fit, VW, VH);
ok(near(cf2.tx, cf.tx) && near(cf2.ty, cf.ty), "norm -> cam round trip");
const edge = camToNorm(camFor(2, 0, 0, fit, VW, VH), fit, VW, VH);
ok(near(edge.cx, 0) && near(edge.cy, 0), "camFor can centre a monitor corner when zoomed");

// visible rect at 2x around centre
const v2 = visibleRect(camFor(2, 0.5, 0.5, fit, VW, VH), fit, VW, VH);
ok(near(v2.w, 0.5) && near(v2.x, 0.25), "2x shows half width");

// zoomAt keeps the point
const z = zoomAt(ID, 2, { x: 300, y: 150 }, VW, VH);
const zp = viewToMonitor(300, 150, z, fit, VW, VH);
const zp0 = viewToMonitor(300, 150, ID, fit, VW, VH);
ok(near(zp.x, zp0.x), "zoomAt anchors tap point");

// regions
const vis = { x: 0.4, y: 0.4, w: 0.2, h: 0.2 };
const reg = expandRegion(vis, 0.6);
ok(near(reg.w, 0.32) && near(reg.x, 0.34), "expandRegion grows around view");
ok(regionCovers(reg, vis), "region covers its own view");
ok(regionCovers(reg, { x: 0.43, y: 0.42, w: 0.2, h: 0.2 }), "small pan reuses region");
ok(!regionCovers(reg, { x: 0.6, y: 0.4, w: 0.2, h: 0.2 }), "pan past edge needs new region");
ok(!regionCovers(reg, { x: 0.47, y: 0.47, w: 0.05, h: 0.05 }), "zooming in needs sharper region");
ok(!regionCovers(null, vis), "no region -> request");
const full = regionFor({ x: 0, y: 0, w: 0.95, h: 0.96 }, 0.3);
ok(full.w === 1 && full.h === 1, "near Fit asks for whole monitor");
const edgeReg = expandRegion({ x: 0.9, y: 0.0, w: 0.1, h: 0.1 }, 1);
ok(edgeReg.x + edgeReg.w <= 1 + 1e-9 && edgeReg.y >= 0, "region stays inside monitor");

// header crop quantization snaps to exact sent crop
const sent = [{ x: 0.123456, y: 0.2, w: 0.31, h: 0.3 }];
const hdr = { x: Math.round(0.123456 * 255) / 255, y: Math.round(0.2 * 255) / 255, w: Math.round(0.31 * 255) / 255, h: Math.round(0.3 * 255) / 255 };
const r = resolveCrop(hdr, sent);
ok(r.x === 0.123456 && r.w === 0.31, "resolveCrop snaps to exact crop");
const r2 = resolveCrop({ x: 0.5, y: 0.5, w: 0.2, h: 0.2 }, sent);
ok(r2.x === 0.5, "unknown header used as-is");
ok(resolveCrop(null, sent).w === 1, "missing header = whole monitor");

{
  // Single-window: a window covering the right half of a 16:9 monitor, view 400x225.
  const f = fitCanvas(400, 225, 16 / 9);
  const c = camForRect({ x: 0.5, y: 0, w: 0.5, h: 1 }, f, 400, 225);
  ok(Math.abs(c.s - 1) < 1e-6, "half-width window in same-aspect view stays at s=1 (height-limited)");
  const v = visibleRect(c, f, 400, 225);
  ok(v.x <= 0.5 + 1e-6 && v.x + v.w >= 1 - 1e-6, "window fully visible");
  const c2 = camForRect({ x: 0.25, y: 0.25, w: 0.25, h: 0.25 }, f, 400, 225);
  ok(Math.abs(c2.s - 4) < 1e-6, "quarter window zooms 4x");
  const p = monitorToView(0.375, 0.375, c2, f, 400, 225);
  ok(Math.abs(p.x - 200) < 1e-6 && Math.abs(p.y - 112.5) < 1e-6, "window centre at view centre");
  const tall = fitCanvas(300, 600, 16 / 9);
  const c3 = camForRect({ x: 0, y: 0, w: 0.5, h: 0.5 }, tall, 300, 600);
  const v3 = visibleRect(c3, tall, 300, 600);
  ok(v3.x <= 1e-6 && v3.w >= 0.5 - 1e-6, "portrait view: window width fits");
}

{
  // Minimap dot: monitor-normalized cursor -> px inside the minimap.
  const m = miniCursor(0.5, 0.25, 100, 60);
  ok(m && near(m.x, 50) && near(m.y, 15), "minimap dot at cursor position");
  ok(miniCursor(-1, -1, 100, 60) === null, "unknown cursor (-1) has no dot");
  ok(miniCursor(1.2, 0.5, 100, 60) === null, "cursor on another monitor has no dot");
  ok(miniCursor(0.5, 0.5, 0, 0) === null, "unmeasured minimap has no dot");
  const e = miniCursor(1, 1, 100, 60);
  ok(e && near(e.x, 100) && near(e.y, 60), "cursor at the far corner still shown");
}

{
  // Edge arrow: cursor projected to view px; null while it is (nearly) in view.
  ok(cursorHint(200, 100, 400, 200, 24, 11) === null, "cursor in view: no arrow");
  ok(cursorHint(-8, 100, 400, 200, 24, 11) === null, "cursor within the ring margin: no arrow");
  const r = cursorHint(900, 100, 400, 200, 24, 11);
  ok(r && near(r.x, 376) && near(r.y, 100) && near(r.angle, 0), "cursor far right: arrow on right edge, pointing right");
  const l = cursorHint(-500, 100, 400, 200, 24, 11);
  ok(l && near(l.x, 24) && near(Math.abs(l.angle), 180), "cursor far left: arrow on left edge, pointing left");
  const d = cursorHint(200, 1000, 400, 200, 24, 11);
  ok(d && near(d.y, 176) && near(d.x, 200) && near(d.angle, 90), "cursor below: arrow on bottom edge, pointing down");
  const c = cursorHint(1400, -400, 400, 200, 24, 11);
  ok(c && c.x >= 24 - 1e-6 && c.x <= 376 + 1e-6 && c.y >= 24 - 1e-6 && c.y <= 176 + 1e-6, "diagonal: arrow stays inside the inset box");
  ok(c && (near(c.x, 376) || near(c.y, 24)), "diagonal: arrow sits on the inset edge");
  ok(c && c.angle < 0 && c.angle > -90, "diagonal up-right: angle between -90 and 0");
}

console.log(`${pass}/${pass + fail} passed`);
if (fail) process.exit(1);
