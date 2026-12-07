// Gives memory back once no phone is connected. Streaming leaves the GDI
// capture worker (its own V8 isolate plus pixel buffers) and a grown heap
// behind; nothing shrinks them until the next phone, so after the last phone
// leaves we wait a little (a quick reconnect should not pay a cold start),
// release the capture side, and run a full GC. While idle the GC repeats now
// and then, so garbage from the dashboard and timers does not pile up for
// hours just because V8's heap limit is far away.
import v8 from "node:v8";
import vm from "node:vm";

export const IDLE_TRIM_DELAY_MS = 30_000;
export const IDLE_GC_EVERY_MS = 10 * 60_000;

let gcFn;
/** A callable full GC, or null. Node only exposes gc() behind --expose-gc;
 * setting the flag at runtime makes it available in a fresh context. */
export function fullGc() {
  if (gcFn === undefined) {
    try {
      v8.setFlagsFromString("--expose-gc");
      gcFn = vm.runInNewContext("gc");
    } catch {
      gcFn = null;
    }
  }
  return gcFn;
}

/**
 * idle(): call when the last phone leaves; busy(): when a phone connects.
 * release() frees capture resources; gc() collects. Timers are injectable
 * for tests.
 */
export function createIdleTrimmer({
  release,
  gc = () => {
    const f = fullGc();
    if (f) f();
  },
  delayMs = IDLE_TRIM_DELAY_MS,
  everyMs = IDLE_GC_EVERY_MS,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  setRepeat = setInterval,
  clearRepeat = clearInterval,
} = {}) {
  let timer = null;
  let repeat = null;
  const safe = (fn) => {
    try {
      fn();
    } catch {
      // trimming is best effort
    }
  };
  function stop() {
    if (timer) clearTimer(timer);
    if (repeat) clearRepeat(repeat);
    timer = null;
    repeat = null;
  }
  return {
    idle() {
      stop();
      timer = setTimer(() => {
        timer = null;
        safe(release);
        safe(gc);
        repeat = setRepeat(() => safe(gc), everyMs);
        repeat?.unref?.();
      }, delayMs);
      timer?.unref?.();
    },
    busy: stop,
    stop,
  };
}
