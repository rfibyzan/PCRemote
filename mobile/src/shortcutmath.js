/**
 * Custom shortcuts (WIN > Pintasan). A shortcut = { id, name, mods[], key }.
 * mods are sent in the fixed order ctrl, shift, alt, win, then key, as one
 * msg.combo — names must match the agent's NAMED_KEYS (input.js).
 */
export const SC_MODS = ["ctrl", "shift", "alt", "win"];
export const SC_MOD_LABEL = { ctrl: "Ctrl", shift: "Shift", alt: "Alt", win: "Win" };
export const MAX_SHORTCUTS = 48;

const LETTERS = "abcdefghijklmnopqrstuvwxyz".split("");
const DIGITS = "0123456789".split("");
export const SC_SYMBOLS = ["/", "\\", ".", ",", ";", "'", "-", "=", "[", "]", "`"];
export const SC_FKEYS = Array.from({ length: 12 }, (_, i) => `f${i + 1}`);
const OTHER = ["printscreen", "esc", "tab", "enter", "space", "backspace", "insert", "delete", "apps", "pause", "caps", "numlock", "scrolllock"];
const NAV = ["home", "end", "pageup", "pagedown", "left", "up", "down", "right"];
const NUMPAD = ["num7", "num8", "num9", "numdiv", "num4", "num5", "num6", "nummul", "num1", "num2", "num3", "numsub", "num0", "numdec", "numadd"];
export const SC_NAMED = [...OTHER, ...NAV, ...NUMPAD];
const NAMED_LABEL = {
  enter: "Enter", esc: "Esc", tab: "Tab", space: "Space", backspace: "Backspace", delete: "Del", insert: "Ins",
  home: "Home", end: "End", pageup: "PgUp", pagedown: "PgDn", up: "↑", down: "↓", left: "←", right: "→",
  printscreen: "PrtSc", apps: "Menu", pause: "Pause", caps: "CapsLk", numlock: "NumLk", scrolllock: "ScrLk",
  numadd: "Num +", numsub: "Num -", nummul: "Num *", numdiv: "Num /", numdec: "Num .",
};
const FULL_NAME = { printscreen: "Print Screen", caps: "Caps Lock", numlock: "Num Lock", scrolllock: "Scroll Lock" };

/** Key picker pages: [title, keys]. A page of named keys is 4 wide and the
 * box shows 4 rows, so at most 16: nothing hides below the edge. */
export const SC_KEY_PAGES = [
  ["A–Z", LETTERS],
  ["0–9", DIGITS],
  ["F1–F12", SC_FKEYS],
  ["Lainnya", OTHER],
  ["Navigasi", NAV],
  ["Numpad", NUMPAD],
  ["Simbol", SC_SYMBOLS],
];

// Keys the agent sends right only since it says "keys" in hello.features.
const NEW_KEYS = new Set(["printscreen", "pause", "numlock", "scrolllock", ...NUMPAD]);
export function needsNewAgent(key, hello) {
  return !!hello && NEW_KEYS.has(key) && !(Array.isArray(hello.features) && hello.features.includes("keys"));
}

const VALID_KEYS = new Set([...LETTERS, ...DIGITS, ...SC_SYMBOLS, ...SC_FKEYS, ...SC_NAMED]);

export function keyLabel(k) {
  if (!k) return "";
  if (NAMED_LABEL[k]) return NAMED_LABEL[k];
  if (/^f\d+$/.test(k)) return k.toUpperCase();
  if (/^num\d$/.test(k)) return `Num ${k[3]}`;
  return k.length === 1 ? k.toUpperCase() : k;
}

/** The key's name in full, for the screen reader. */
export function keyName(k) {
  return FULL_NAME[k] || keyLabel(k);
}

export function comboKeys(sc) {
  const mods = SC_MODS.filter((m) => sc?.mods?.includes(m));
  return sc?.key ? [...mods, sc.key] : mods;
}

export function comboLabel(sc) {
  return comboKeys(sc).map((k) => SC_MOD_LABEL[k] || keyLabel(k)).join("+");
}

export function cleanShortcut(raw) {
  if (!raw || typeof raw !== "object") return null;
  const key = String(raw.key || "").toLowerCase();
  if (!VALID_KEYS.has(key)) return null;
  const mods = SC_MODS.filter((m) => Array.isArray(raw.mods) && raw.mods.includes(m));
  const name = String(raw.name || "").trim().slice(0, 24);
  const id = String(raw.id || "").slice(0, 32) || `s${Math.random().toString(36).slice(2, 10)}`;
  return { id, name: name || comboLabel({ mods, key }), mods, key };
}

export function cleanShortcuts(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    const sc = cleanShortcut(raw);
    if (!sc || seen.has(sc.id)) continue;
    seen.add(sc.id);
    out.push(sc);
    if (out.length >= MAX_SHORTCUTS) break;
  }
  return out;
}

export function upsertShortcut(list, sc) {
  const clean = cleanShortcut(sc);
  if (!clean) return list;
  const i = list.findIndex((s) => s.id === clean.id);
  if (i >= 0) return list.map((s, j) => (j === i ? clean : s));
  return list.length >= MAX_SHORTCUTS ? list : [...list, clean];
}

export function removeShortcut(list, id) {
  return list.filter((s) => s.id !== id);
}

/** Move one step left (-1) or right (+1). */
export function moveShortcut(list, id, dir) {
  const i = list.findIndex((s) => s.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= list.length) return list;
  const next = [...list];
  [next[i], next[j]] = [next[j], next[i]];
  return next;
}
