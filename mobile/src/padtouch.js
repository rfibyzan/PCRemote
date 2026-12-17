/** Pure touch routing for the PAD control area (no RN imports, so `node src/padtouch.test.js` runs).
 *
 * Android sends every pointer of a gesture to the view the FIRST finger hit, so the Klik buttons
 * and the pad cannot each own their touches. One set of raw touch handlers on their common parent
 * sees every touch, and this router gives each touch to whatever its START point hit: the pad
 * (gesture engine) or a Klik button (mouse button down until that touch ends). A touch keeps its
 * owner wherever it slides, like a finger on a physical touchpad button. Touches that start
 * anywhere else are ignored.
 *
 * Coordinates: touches and rects must share one space (the viewer uses page coordinates:
 * touch pageX/pageY and the pageX/pageY that View.measure() reports).
 *
 *   touch = { id, x, y }
 *   rects = { pad, left, middle, right }, each { x, y, w, h } or null when not shown
 *
 * One Klik button is held at a time: a touch on another button while one is held is ignored.
 */
export const PAD_BUTTONS = ["left", "middle", "right"];

export function hitRect(r, x, y) {
  return !!r && x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h;
}

export function createPadTouchRouter() {
  const owner = new Map(); // id -> "pad" | "left" | "middle" | "right"
  let held = null; // the Klik button held down now

  const result = () => ({ press: [], release: [], pad: [], padStart: false, padLifted: false });
  const padOf = (touches) => touches.filter((t) => owner.get(t.id) === "pad");

  function drop(ids, out) {
    for (const id of ids) {
      const o = owner.get(id);
      owner.delete(id);
      if (o === "pad") out.padLifted = true;
      else if (o && o === held) {
        held = null;
        out.release.push(o);
      }
    }
  }

  return {
    /** `touches` = every touch down now, `changed` = ids of the touches that just landed.
     * Result: buttons to release (an end that never arrived, or an id the OS reused) and to
     * press; padLifted -> call engine.end(pad) first; padStart -> engine.start(pad). */
    start(touches, changed, rects = {}) {
      const out = result();
      const down = new Set(touches.map((t) => t.id));
      const fresh = new Set(changed);
      drop([...owner.keys()].filter((id) => !down.has(id) || fresh.has(id)), out);
      for (const t of touches) {
        if (!fresh.has(t.id)) continue;
        if (hitRect(rects.pad, t.x, t.y)) {
          owner.set(t.id, "pad");
          out.padStart = true;
          continue;
        }
        const btn = PAD_BUTTONS.find((b) => hitRect(rects[b], t.x, t.y));
        if (btn && !held) {
          held = btn;
          owner.set(t.id, btn);
          out.press.push(btn);
        }
      }
      out.pad = padOf(touches);
      return out;
    },

    /** The pad's touches among `touches` (call engine.move with them when not empty). */
    move(touches) {
      return padOf(touches);
    },

    /** `touches` = the touches still down. padLifted -> engine.end(pad). */
    end(touches) {
      const out = result();
      const down = new Set(touches.map((t) => t.id));
      drop([...owner.keys()].filter((id) => !down.has(id)), out);
      out.pad = padOf(touches);
      return out;
    },

    /** Forget every touch; the held button (if any) is in release. */
    cancel() {
      const out = result();
      drop([...owner.keys()], out);
      return out;
    },

    held: () => held,
  };
}
