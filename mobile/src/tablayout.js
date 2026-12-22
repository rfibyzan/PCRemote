/**
 * Heights of the PAD / TYPE / WIN layout (mockup ui-baru-layar-utama).
 *
 *   header 56 | viewer (rest) | handle 20 | toolbar 56 | gap 16 | control | gap 4 | tab bar 76
 *
 * Header, handle, toolbar, control area and tab bar are identical on the
 * three portrait tabs, so the viewer never moves on a tab switch. The control
 * area is 256 dp on a normal phone and gives way on a short one, down to 176.
 * Pulling the handle folds the control area away and the viewer takes it.
 * Pure: no React Native imports, tested in tablayout.test.js.
 */
export const HEADER_H = 56;
export const HANDLE_H = 20;
export const TOOLBAR_H = 56;
export const TAB_BAR_H = 76;
export const CONTROL_TOP = 16; // between the toolbar and the control area
export const CONTROL_BOTTOM = 4;
export const CONTROL_MAX = 256;
export const CONTROL_MIN = 176;
export const SIDE = 16; // side margin of everything but the viewer
export const GAP = 8;
export const NARROW = 360; // below this width: a 360 dp phone with a larger display size
const CONTROL_SHARE = 0.45; // of what the viewer and the control area divide

const CHROME = HEADER_H + HANDLE_H + TOOLBAR_H + CONTROL_TOP + CONTROL_BOTTOM + TAB_BAR_H;

/** Height of the control area on a window (insets = status + navigation bar). */
export function controlHeight(winH, insets = 0) {
  const free = (Number(winH) || 0) - (Number(insets) || 0) - CHROME;
  return Math.max(CONTROL_MIN, Math.min(CONTROL_MAX, Math.round(free * CONTROL_SHARE)));
}

/** What the handle can fold away: the control area and the gaps around it. */
export function foldHeight(control) {
  return control + CONTROL_TOP + CONTROL_BOTTOM;
}

/** Viewer height the layout leaves on a window (for previews and tests). */
export function viewerHeight(winH, insets = 0, fold = false) {
  const free = (Number(winH) || 0) - (Number(insets) || 0) - CHROME;
  const control = controlHeight(winH, insets);
  return Math.max(0, Math.round(free - control + (fold ? foldHeight(control) : 0)));
}

/**
 * Split the control area into rows. `fixed` = rows that keep their height,
 * `flexRows` = how many rows share the rest. Returns one flexible row.
 */
export function rowHeight(flexRows, fixed, total, gap = GAP) {
  const n = Math.max(1, Math.floor(Number(flexRows) || 1));
  const rows = n + fixed.length;
  const used = fixed.reduce((a, b) => a + (Number(b) || 0), 0) + gap * (rows - 1);
  return Math.max(0, Math.floor((total - used) / n));
}

const PAD_JOIN = 2; // gap between the pad and its buttons

/** PAD: touch surface over one row of mouse buttons. */
export function padRows(control) {
  const button = control >= 220 ? 56 : 48;
  return { surface: control - PAD_JOIN - button, button, gap: PAD_JOIN };
}

const KEY_GAP = 6;
const HISTORY_H = 44;
const TARGET = 44; // smallest touch target

/** TYPE: main button, two key rows, and the history when it still fits. */
export function typeRows(control) {
  const withHistory = control - HISTORY_H - GAP * 2 - KEY_GAP; // main + 2 key rows
  const history = withHistory >= TARGET * 3;
  const rest = history ? withHistory : control - GAP - KEY_GAP;
  const row = Math.min(56, Math.floor(rest / 3));
  // Left-over pixels go to the space above the keys, never to a stretched row.
  return { main: row, key: row, keyGap: KEY_GAP, history: history ? HISTORY_H : 0, gap: GAP };
}

/** WIN: section tabs over two rows of tiles. */
export function winRows(control) {
  const tabs = 44;
  return { tabs, tile: Math.min(100, rowHeight(2, [tabs], control)), gap: GAP };
}
