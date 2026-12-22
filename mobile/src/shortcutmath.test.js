import assert from "node:assert/strict";
import { cleanShortcuts, comboKeys, comboLabel, keyName, moveShortcut, needsNewAgent, SC_KEY_PAGES, removeShortcut, upsertShortcut } from "./shortcutmath.js";

const listary = { id: "a", name: "Listary", mods: ["alt", "ctrl", "shift"], key: "/" };
assert.deepEqual(comboKeys(listary), ["ctrl", "shift", "alt", "/"]);
assert.equal(comboLabel(listary), "Ctrl+Shift+Alt+/");
assert.equal(comboLabel({ mods: ["win", "shift"], key: "s" }), "Shift+Win+S");
assert.equal(comboLabel({ mods: ["ctrl"], key: "f4" }), "Ctrl+F4");
// invalid key dropped, duplicate id dropped, empty name gets combo label
const l = cleanShortcuts([listary, { id: "b", mods: [], key: "!!" }, { id: "a", key: "x" }, { id: "c", mods: ["win"], key: "." }]);
assert.deepEqual(l.map((s) => s.id), ["a", "c"]);
assert.equal(l[1].name, "Win+.");
let m = upsertShortcut(l, { id: "c", name: "Emoji", mods: ["win"], key: "." });
assert.equal(m[1].name, "Emoji");
m = upsertShortcut(m, { id: "d", name: "Snip", mods: ["win", "shift"], key: "s" });
assert.equal(m.length, 3);
assert.deepEqual(moveShortcut(m, "d", -1).map((s) => s.id), ["a", "d", "c"]);
assert.deepEqual(moveShortcut(m, "a", -1).map((s) => s.id), ["a", "c", "d"]);
assert.deepEqual(removeShortcut(m, "a").map((s) => s.id), ["c", "d"]);
// Every key of a full keyboard is in the picker once, and no page scrolls.
const picker = SC_KEY_PAGES.flatMap(([, keys]) => keys);
assert.equal(new Set(picker).size, picker.length);
for (const k of ["printscreen", "pause", "caps", "numlock", "scrolllock", "apps", "num0", "num9", "numadd", "numsub", "nummul", "numdiv", "numdec", "f12", "up"]) assert.ok(picker.includes(k), k);
for (const [title, keys] of SC_KEY_PAGES) assert.ok(keys.length <= 16 || keys.every((k) => k.length === 1), title);
assert.equal(comboLabel({ mods: ["win"], key: "printscreen" }), "Win+PrtSc");
assert.equal(comboLabel({ mods: ["ctrl"], key: "num7" }), "Ctrl+Num 7");
assert.equal(keyName("caps"), "Caps Lock");
assert.equal(cleanShortcuts([{ id: "p", key: "PrintScreen" }])[0].name, "PrtSc");
// An older agent would press only the held keys, or a wrong one.
assert.ok(needsNewAgent("printscreen", { features: ["held"] }) && needsNewAgent("num1", {}));
assert.ok(!needsNewAgent("printscreen", { features: ["keys"] }) && !needsNewAgent("enter", {}) && !needsNewAgent("printscreen", null));
console.log("shortcutmath ok");
