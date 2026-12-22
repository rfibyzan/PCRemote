/** Plays the press on the cursor ring: smaller while a button is down, back to
 * full size on release. With reduced motion the ring fills instead of scaling. */
import { useRef, useState } from "react";
import { useReducedMotion, useSharedValue, withSequence, withTiming } from "react-native-reanimated";
import { MOTION, fade } from "./motion";
import { createPressTracker } from "./press";

const small = (ms = MOTION.pressMs) => withTiming(1, fade(ms));
const full = (ms = MOTION.moveMs) => withTiming(0, fade(ms));

/** { p, reduce, sent, reset }: p runs 0 (full size) to 1 (pressed). */
export function usePressRing() {
  const reduce = useReducedMotion();
  const p = useSharedValue(0);
  const [tracker] = useState(createPressTracker);
  const downAt = useRef(0);

  function play(kind) {
    if (kind === "tap") p.value = withSequence(small(), full());
    else if (kind === "double") p.value = withSequence(small(), full(MOTION.pressMs), small(), full());
    else if (kind === "down") {
      downAt.current = Date.now();
      p.value = small();
    } else if (kind === "up") {
      // A quick press still shrinks all the way before it grows back.
      const rest = MOTION.pressMs - (Date.now() - downAt.current);
      p.value = rest > 0 ? withSequence(small(rest), full()) : full();
    }
  }

  return { p, reduce, sent: (m) => play(tracker.sent(m, Date.now())), reset: () => play(tracker.reset()) };
}

/** Transform and fill of the ring at press p. */
export function pressLook(p, reduce) {
  "worklet";
  return reduce ? { scale: 1, fill: `rgba(250,250,250,${0.6 * p})` } : { scale: 1 - (1 - MOTION.clickScale) * p, fill: "transparent" };
}
