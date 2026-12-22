// node src/press.test.js
import assert from "node:assert/strict";
import { AIM_MS, createPressTracker, isOldSpot } from "./press.js";

// Same shapes as msg in protocol.js (which pulls in Expo, so it cannot load here).
const msg = {
  click: (btn, down = true, up = true) => ({ t: "click", btn, down, up }),
  drag: (phase, x, y, btn = "left") => ({ t: "drag", phase, x, y, btn }),
  abs: (x, y, click) => (click ? { t: "abs", x, y, click } : { t: "abs", x, y }),
  move: (dx, dy) => ({ t: "move", dx, dy }),
  scroll: (dx, dy) => ({ t: "scroll", dx, dy }),
  key: (key) => ({ t: "key", key }),
  combo: (keys) => ({ t: "combo", keys }),
};

let n = 0;
const test = (name, fn) => {
  fn();
  n += 1;
};
const run = (...list) => {
  const p = createPressTracker();
  return list.map((m, i) => p.sent(m, i * 100));
};

test("left, right and middle click each make one tap", () => {
  for (const b of ["left", "right", "middle"]) assert.deepEqual(run(msg.click(b)), ["tap"]);
});
test("a held button stays down until it is released", () => {
  for (const b of ["left", "right", "middle"]) {
    assert.deepEqual(run(msg.click(b, true, false), msg.move(5, 5), msg.move(5, 5), msg.click(b, false, true)), ["down", null, null, "up"]);
  }
});
test("a drag on the stream is a hold", () => {
  assert.deepEqual(run(msg.drag("start", 0.1, 0.1, "left"), msg.drag("move", 0.2, 0.2, "left"), msg.drag("end", 0.3, 0.3, "left")), ["down", null, "up"]);
});
test("a tap on the stream clicks, a plain move does not", () => {
  assert.deepEqual(run(msg.abs(0.5, 0.5, "right"), msg.abs(0.5, 0.5)), ["tap", null]);
});
test("two held buttons: back to full size only after the last one", () => {
  assert.deepEqual(
    run(msg.click("left", true, false), msg.click("right", true, false), msg.click("left", false, true), msg.click("right", false, true)),
    ["down", null, null, "up"],
  );
});
test("a click during a hold does not end the hold", () => {
  assert.deepEqual(run(msg.click("left", true, false), msg.click("right"), msg.abs(0.1, 0.1, "right"), msg.click("left", false, true)), ["down", null, null, "up"]);
});
test("a release without a press changes nothing", () => {
  assert.deepEqual(run(msg.click("left", false, true), msg.drag("end", 0, 0)), [null, null]);
});
test("two clicks sent together are a double click, two slow ones are not", () => {
  const p = createPressTracker();
  assert.deepEqual([p.sent(msg.click("left"), 1000), p.sent(msg.click("left"), 1002)], ["tap", "double"]);
  assert.deepEqual([p.sent(msg.click("left"), 2000), p.sent(msg.click("left"), 2200)], ["tap", "tap"]);
});
test("a lost connection lets go, once", () => {
  const p = createPressTracker();
  p.sent(msg.click("left", true, false), 0);
  assert.equal(p.reset(), "up");
  assert.equal(p.reset(), null);
  assert.equal(p.sent(msg.click("left", false, true), 10), null);
});
test("other messages are ignored", () => {
  assert.deepEqual(run(msg.scroll(0, 10), msg.combo(["ctrl", "c"]), msg.key("enter")), [null, null, null]);
});
test("reports of the spot before a tap are skipped for a moment only", () => {
  const aim = { x: 0.2, y: 0.2, until: 1000 + AIM_MS };
  assert.equal(isOldSpot(aim, 0.2, 0.2, 1100), true);
  assert.equal(isOldSpot(aim, 0.6, 0.2, 1100), false);
  assert.equal(isOldSpot(aim, 0.2, 0.2, 1000 + AIM_MS), false);
  assert.equal(isOldSpot(null, 0.2, 0.2, 1100), false);
});

console.log(`press: ${n} tests ok`);
