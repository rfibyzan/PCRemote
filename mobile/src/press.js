/** What the mouse buttons on the PC do because of this phone, read from the
 * messages it sends. The cursor ring shrinks on a press, stays small while a
 * button is held and grows back on release. Pure, tested. */
const DOUBLE_MS = 40; // two clicks sent this close together are one double click

export function createPressTracker() {
  const held = new Set();
  let tapAt = -Infinity;

  function tap(now) {
    if (held.size) return null; // the ring is small already and stays so
    const double = now - tapAt < DOUBLE_MS;
    tapAt = now;
    return double ? "double" : "tap";
  }
  function down(btn) {
    const first = held.size === 0;
    held.add(btn);
    return first ? "down" : null;
  }
  function up(btn) {
    return held.delete(btn) && held.size === 0 ? "up" : null;
  }

  return {
    /** "tap" | "double" | "down" | "up", or null when the ring stays as it is. */
    sent(m, now) {
      if (m.t === "abs") return m.click ? tap(now) : null;
      if (m.t === "drag") return m.phase === "start" ? down(m.btn) : m.phase === "end" ? up(m.btn) : null;
      if (m.t !== "click") return null;
      if (m.down && m.up) return tap(now);
      return m.down ? down(m.btn) : up(m.btn);
    },
    /** The connection is gone: nothing is held any more. */
    reset() {
      const was = held.size > 0;
      held.clear();
      return was ? "up" : null;
    },
  };
}

/** After a tap on the stream the ring jumps to the finger at once. Reports of
 * the old spot that were already on their way are skipped this long. */
export const AIM_MS = 600;
const SAME = 0.004;

/** aim = { x, y, until }: the last spot the PC reported before the tap. */
export function isOldSpot(aim, x, y, now) {
  return !!aim && now < aim.until && Math.abs(aim.x - x) < SAME && Math.abs(aim.y - y) < SAME;
}
