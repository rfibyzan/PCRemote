import assert from "node:assert/strict";
import { MOTION, foldProgress, foldTarget, panelFrame, panelMs, staggerDelay, towards } from "./motionmath.js";

assert.deepEqual(panelFrame("pop", 0, 800), { opacity: 0, x: 0, y: 0, scale: MOTION.popFrom });
assert.deepEqual(panelFrame("pop", 1, 800), { opacity: 1, x: 0, y: 0, scale: 1 });
assert.deepEqual(panelFrame("touch", 0, 800, 20, -10), { opacity: 0, x: 20, y: -10, scale: MOTION.popFrom });
const t1 = panelFrame("touch", 1, 800, 20, -10);
assert.ok(t1.opacity === 1 && t1.scale === 1 && t1.x === 0 && t1.y + 0 === 0);
assert.ok(Math.abs(panelFrame("sheet", 0, 1000).y - 350) < 1e-9);
assert.equal(panelFrame("sheet", 1, 1000).y, 0);
assert.deepEqual(panelFrame("fade", 0.5, 800), { opacity: 0.5, x: 0, y: 0, scale: 1 });

// The curve cannot overshoot: both control points stay inside 0..1.
assert.ok(MOTION.ease.every((v) => v >= 0 && v <= 1));
// An exit is always shorter than its enter.
for (const kind of ["pop", "touch", "fade", "sheet"]) assert.ok(panelMs(kind, false) < panelMs(kind, true), kind);
assert.equal(panelMs("sheet", true), 400);
assert.equal(panelMs("pop", true), 250);

const far = towards(300, -400);
assert.ok(Math.abs(Math.hypot(far.x, far.y) - MOTION.touchPx) < 1e-9 && far.x > 0 && far.y < 0);
assert.deepEqual(towards(3, 4), { x: 3, y: 4 });
assert.deepEqual(towards(0, 0), { x: 0, y: 0 });

assert.equal(foldProgress(1, 0, 272), 1);
assert.equal(foldProgress(1, 136, 272), 0.5);
assert.equal(foldProgress(1, 999, 272), 0);
assert.equal(foldProgress(0, -999, 272), 1);
assert.equal(foldProgress(1, 10, 0), 0); // no height yet: never NaN
assert.equal(foldTarget(0.6, 0), 1);
assert.equal(foldTarget(0.4, 0), 0);
assert.equal(foldTarget(0.9, 900), 0);
assert.equal(foldTarget(0.1, -900), 1);

assert.equal(staggerDelay(0, 4), 0);
assert.equal(staggerDelay(3, 4), 0);
assert.ok(staggerDelay(4, 4) > 0);
assert.equal(staggerDelay(999, 4), MOTION.staggerMax);
console.log("motionmath ok");
