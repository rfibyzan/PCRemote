const MAX_WHEEL = 1200;

// Pinch zoom on the PC = Ctrl held around one wheel notch burst.
export function zoomPlan(dy) {
  const n = Number(dy);
  if (!Number.isFinite(n)) return [];
  const wheel = Math.max(-MAX_WHEEL, Math.min(MAX_WHEEL, Math.round(n)));
  if (!wheel) return [];
  return ["ctrl-down", { wheel }, "ctrl-up"];
}
