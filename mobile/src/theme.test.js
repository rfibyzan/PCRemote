import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL(".", import.meta.url));

// Files still on the old palette; each restyle task removes its files here.
const PENDING = new Set();

const EXPECTED = {
  bg: "#09090b",
  card: "#18181b",
  chip: "#27272a",
  hi: "#3f3f46",
  line: "#27272a",
  fill: "#fafafa",
  onFill: "#18181b",
  text: "#fafafa",
  muted: "#a1a1aa",
  dim: "#71717a",
  ok: "#22c55e",
  warn: "#facc15",
  danger: "#ef4444",
  dangerSoft: "#f87171",
  dangerBg: "#7f1d1d",
  onDanger: "#fafafa",
};

const HEXES = (
  "#5e5ce6 #a5a1ff #7c7aff #4f4dd6 #26254a #0b0b0d #141416 #161618 #1c1c1f #242428 #2c2c30 #3a3a3e #48484d #6e6e73 " +
  "#8e8e93 #c7c7cc #d1d1d6 #e5e5ea #f2f2f5 #34c759 #ff6961 #ff6b6b #ff9b9b #ff453a #3a1517 #fbbf24 #05070c " +
  "#0b1220 #1c1400 #fed7aa #e2e8f0"
).split(" ");
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const FORBIDDEN = [
  ...HEXES.map((h) => [h, new RegExp(esc(h), "i")]),
  ["#fff / #ffffff", /#fff(fff)?\b/i],
  ...[[94, 92, 230], [18, 18, 20], [20, 20, 22], [22, 22, 24], [28, 28, 31], [10, 10, 12], [14, 18, 28], [15, 23, 42]].map(([r, g, b]) => [
    `rgba(${r},${g},${b}`,
    new RegExp(`rgba\\(\\s*${r}\\s*,\\s*${g}\\s*,\\s*${b}\\s*,`, "i"),
  ]),
  ["COLORS.accent", /COLORS\.accent\b/],
];

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === "fonts") continue;
      walk(p, out);
    } else if (e.name.endsWith(".js") && !e.name.endsWith(".test.js")) out.push(p);
  }
  return out;
}
const rel = (p) => path.relative(SRC, p).split(path.sep).join("/");
const files = walk(SRC)
  .map((p) => [rel(p), p])
  .filter(([r]) => r !== "game/GamepadOverlay.js");
const hits = (p) => {
  const txt = fs.readFileSync(p, "utf8");
  return FORBIDDEN.filter(([, re]) => re.test(txt)).map(([name]) => name);
};

let n = 0;
const t = (name, fn) => {
  fn();
  n += 1;
};

t("tokens", () => {
  const txt = fs.readFileSync(path.join(SRC, "theme.js"), "utf8");
  const m = txt.match(/export const COLORS = \{([\s\S]*?)\};/);
  assert.ok(m, "COLORS block not found");
  const got = {};
  for (const [, k, v] of m[1].matchAll(/(\w+):\s*"(#[0-9a-fA-F]+)"/g)) got[k] = v.toLowerCase();
  assert.deepEqual(got, EXPECTED);
});

t("no legacy colors", () => {
  for (const [r, p] of files) {
    if (PENDING.has(r)) continue;
    const h = hits(p);
    assert.equal(h.length, 0, `${r}: legacy pattern(s) ${h.join(", ")}`);
  }
});

t("pending only lists dirty files", () => {
  for (const r of PENDING) {
    const f = files.find(([x]) => x === r);
    assert.ok(f, `${r}: PENDING entry does not exist`);
    assert.ok(hits(f[1]).length > 0, `${r}: PENDING entry is already clean, remove it`);
  }
});

const scanned = () =>
  files.map(([r, p]) => {
    let txt = fs.readFileSync(p, "utf8");
    if (r === "theme.js") txt = txt.replace(/export const COLORS = \{[\s\S]*?\};/, "");
    return [r, txt];
  });

// Colours that may appear as literals outside COLORS: black/white scrims and the cursor ring,
// plus rgba() built from palette tokens (bg, chip, text, warn, danger, dangerBg, amber-900 tint).
const RGB_OK = new Set(["0,0,0", "255,255,255", "9,9,11", "24,24,27", "39,39,42", "250,250,250", "250,204,21", "239,68,68", "127,29,29", "120,53,15"]);
const HEX_OK = new Set(["#000", "#fafafa"]);

t("only palette colours", () => {
  for (const [r, txt] of scanned()) {
    for (const [h] of txt.matchAll(/#[0-9a-fA-F]{3,8}\b/g)) {
      assert.ok(HEX_OK.has(h.toLowerCase()), `${r}: non-palette hex ${h}`);
    }
    for (const [, a, b, c] of txt.matchAll(/rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,/gi)) {
      assert.ok(RGB_OK.has(`${a},${b},${c}`), `${r}: non-palette rgba(${a},${b},${c})`);
    }
  }
});

t("COLORS keys exist", () => {
  for (const [r, txt] of scanned()) {
    for (const [, k] of txt.matchAll(/COLORS\.(\w+)/g)) {
      assert.ok(k in EXPECTED, `${r}: COLORS.${k} is not a token`);
    }
  }
});

console.log(`theme.test.js: ${n} passed`);
