/**
 * What one phone connection holds down on the PC, tracked from the input
 * messages it sends, so a dropped socket can let go (a phone that loses Wi-Fi
 * mid-drag or mid Alt+Tab can never send the release itself).
 *
 *   combo hold     -> every key but the last stays down (keyCombo semantics)
 *   combo release  -> those keys are up
 *   combo (tap)    -> pressed and released, so those keys are up afterwards
 *   key down only  -> that key is down until its key up
 *   click down     -> button down; click up (or a full click) -> button up
 *   drag start/end -> button down / up
 *
 * releasePlan() says what to release on close; it does not send anything.
 */
const keyName = (k) => String(k || "").trim().toLowerCase();
const btnName = (b) => String(b || "left").trim().toLowerCase() || "left";

/**
 * A closing connection's releasePlan minus whatever another live connection
 * still holds: after a Wi-Fi blip the phone holds again on a new socket while
 * the old one is only closed at the next heartbeat, and its release must not
 * lift the new hold. Pure; returns a new plan.
 */
export function subtractHeld(plan, otherPlans = []) {
  const keys = new Set();
  const buttons = new Set();
  for (const o of otherPlans) {
    for (const k of o?.keys || []) keys.add(keyName(k));
    for (const b of o?.buttons || []) buttons.add(btnName(b));
  }
  return {
    keys: (plan?.keys || []).filter((k) => !keys.has(keyName(k))),
    buttons: (plan?.buttons || []).filter((b) => !buttons.has(btnName(b))),
  };
}

export function createHeldState() {
  const keys = new Set();
  const buttons = new Set();
  return {
    note(msg) {
      if (!msg || typeof msg !== "object") return;
      if (msg.t === "combo") {
        const list = (Array.isArray(msg.keys) ? msg.keys : []).map(keyName).filter(Boolean);
        if (!list.length) return;
        if (msg.hold && !msg.release) for (const k of list.slice(0, -1)) keys.add(k);
        else for (const k of list) keys.delete(k);
      } else if (msg.t === "key") {
        const k = keyName(msg.key);
        if (msg.down === true && msg.up !== true) k && keys.add(k);
        else keys.delete(k);
      } else if (msg.t === "click") {
        const b = btnName(msg.btn);
        const down = msg.down !== false;
        const up = msg.up !== false;
        if (up) buttons.delete(b);
        else if (down) buttons.add(b);
      } else if (msg.t === "drag") {
        const b = btnName(msg.btn);
        if (msg.phase === "start") buttons.add(b);
        else if (msg.phase === "end") buttons.delete(b);
      }
    },
    /** { keys: [...], buttons: [...] } still down now. */
    releasePlan() {
      return { keys: [...keys], buttons: [...buttons] };
    },
    clear() {
      keys.clear();
      buttons.clear();
    },
  };
}
