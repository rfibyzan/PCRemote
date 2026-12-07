import assert from "node:assert/strict";
import { createIdleTrimmer, fullGc } from "./memtrim.js";

function fakeTimers() {
  const t = { timers: [], repeats: [] };
  t.setTimer = (fn, ms) => {
    const h = { fn, ms, live: true };
    t.timers.push(h);
    return h;
  };
  t.clearTimer = (h) => {
    h.live = false;
  };
  t.setRepeat = (fn, ms) => {
    const h = { fn, ms, live: true };
    t.repeats.push(h);
    return h;
  };
  t.clearRepeat = (h) => {
    h.live = false;
  };
  t.fire = () => {
    for (const h of t.timers.filter((x) => x.live)) {
      h.live = false;
      h.fn();
    }
  };
  t.tick = () => {
    for (const h of t.repeats.filter((x) => x.live)) h.fn();
  };
  return t;
}

// The last phone leaves: after the delay, release then GC, then GC repeats.
{
  const t = fakeTimers();
  const calls = [];
  const trim = createIdleTrimmer({ release: () => calls.push("release"), gc: () => calls.push("gc"), delayMs: 30, everyMs: 600, ...t });
  trim.idle();
  assert.equal(t.timers[0].ms, 30);
  assert.deepEqual(calls, []);
  t.fire();
  assert.deepEqual(calls, ["release", "gc"]);
  assert.equal(t.repeats[0].ms, 600);
  t.tick();
  assert.deepEqual(calls, ["release", "gc", "gc"]);
  // A phone connects: the periodic GC stops.
  trim.busy();
  t.tick();
  assert.deepEqual(calls, ["release", "gc", "gc"]);
}

// A quick reconnect inside the delay cancels the release.
{
  const t = fakeTimers();
  const calls = [];
  const trim = createIdleTrimmer({ release: () => calls.push("release"), gc: () => calls.push("gc"), ...t });
  trim.idle();
  trim.busy();
  t.fire();
  assert.deepEqual(calls, []);
}

// idle() twice keeps one pending trim, and a throwing release still GCs.
{
  const t = fakeTimers();
  const calls = [];
  const trim = createIdleTrimmer({
    release: () => {
      throw new Error("boom");
    },
    gc: () => calls.push("gc"),
    ...t,
  });
  trim.idle();
  trim.idle();
  assert.equal(t.timers.filter((h) => h.live).length, 1);
  t.fire();
  assert.deepEqual(calls, ["gc"]);
}

// The runtime GC hook works in this Node.
{
  const gc = fullGc();
  assert.equal(typeof gc, "function");
  gc();
}

console.log("memtrim_test ok");
