// Dashboard colours = shadcn zinc dark, the same tokens as the phone app
// (mobile/src/components.js). Guards index.js CSS and the launcher title bar.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");
const index = read("./index.js");
const dashForm = read("../../../launcher/DashForm.cs");

const root = index.match(/:root \{([^}]*)\}/);
assert(root, ":root block missing");
const vars = Object.fromEntries([...root[1].matchAll(/--([a-z]+):(#[0-9a-f]+)/g)].map((m) => [m[1], m[2]]));
assert.deepEqual(vars, {
  bg: "#09090b", card: "#09090b", row: "#27272a", line: "#27272a", txt: "#fafafa", mut: "#a1a1aa", dim: "#71717a",
  pri: "#fafafa", onpri: "#18181b", grn: "#22c55e", warn: "#facc15", red: "#ef4444", redbg: "#7f1d1d",
});

// Old palette (indigo accent, iOS greys) must not come back anywhere.
const legacy = ["#0e0e10", "#1c1c1e", "#262629", "#36363a", "#f2f2f5", "#8e8e93", "#6e68f5", "#242246", "#c4c0ff",
  "#34c759", "#ff453a", "#3a1e1e", "#aaa5ff", "#c9c7ff", "#ff9f0a", "#48484c", "#323236", "#4a2424", "#1f3a26",
  "#202022", "#d1d1d6", "#0b1220", "var(--acc"];
for (const c of legacy) assert(!index.toLowerCase().includes(c), `legacy colour in index.js: ${c}`);

// Hex outside :root: only white text/QR and the two hover shades.
const style = index.slice(index.indexOf("<style>"), index.indexOf("</style>")).replace(root[0], "");
const hexes = new Set(style.match(/#[0-9a-fA-F]{3,8}\b/g) || []);
assert.deepEqual([...hexes].sort(), ["#991b1b", "#e4e4e7", "#fafafa"]);

assert(dashForm.includes("Bg = Color.FromArgb(9, 9, 11)"), "DashForm Bg");
assert(dashForm.includes("Line = Color.FromArgb(39, 39, 42)"), "DashForm Line");
assert(dashForm.includes("Fg = Color.FromArgb(250, 250, 250)"), "DashForm Fg");

console.log("dashtheme_test ok");
