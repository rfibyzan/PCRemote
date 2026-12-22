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
const TARGET = 44; // smallest touch target

/**
 * TYPE: five rows of keys, four on a shorter phone. The main button is one of
 * the keys; the text field takes the place of the first row. On a very short
 * phone the main button sits over two key rows, and the first of those flips.
 */
export function typeRows(control) {
  const fit = (n) => Math.floor((control - KEY_GAP * (n - 1)) / n);
  const rows = [5, 4].find((n) => fit(n) >= TARGET) || 2;
  const row = Math.min(56, rows > 2 ? fit(rows) : Math.floor((control - GAP - KEY_GAP) / 3));
  return { main: row, key: row, rows, keyGap: KEY_GAP, gap: rows > 2 ? KEY_GAP : GAP };
}

const one = (...ids) => ids.map((id) => [id, 1]);
const TOP = one("esc", "home", "end", "pgup", "pgdn", "ins", "del");
const BOTTOM = one("ctrl", "win", "alt", "left", "up", "down", "right");

/**
 * TYPE key rows as [id, columns], placed like a laptop keyboard in 7 columns.
 * A list of ids is a stack: those keys lie under each other and make the row
 * two rows high. "main" (the button that opens the phone keyboard) lies where
 * the letters are. `field`: the text field is open, on a row of its own above
 * the keys, so "main" and the button that opens the field are left out.
 */
export function typeKeys(rows, page = "A", field = false) {
  if (rows === 5)
    return [
      [["esc", 2], ...one("home", "end", "ins"), ["del", 2]],
      field ? [["tab", 2], ["caps", 1], ["bksp", 2], ["enter", 2]] : [[["tab", "caps"], 1], ["main", 4], [["bksp", "enter"], 2]],
      field ? [["shift", 3], ...one("paste", "pgup", "up", "pgdn")] : [["shift", 2], ...one("paste", "field", "pgup", "up", "pgdn")],
      one("ctrl", "win", "alt", "space", "left", "down", "right"),
    ];
  if (rows === 4)
    return field
      ? [TOP, [...one("tab", "shift", "paste"), ["bksp", 2], ["enter", 2]], BOTTOM]
      : [TOP, [["tab", 1], ["main", 4], ["bksp", 2]], [["shift", 2], ...one("paste", "field"), ["enter", 3]], BOTTOM];
  return [page === "B" ? one("home", "end", "pgup", "pgdn", "ins", "more", "del") : one("esc", "tab", "shift", "paste", "bksp", "more", "enter"), BOTTOM];
}

/** WIN: section tabs over two rows of tiles. */
export function winRows(control) {
  const tabs = 44;
  return { tabs, tile: Math.min(100, rowHeight(2, [tabs], control)), gap: GAP };
}
