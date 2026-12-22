// node src/i18n.test.js
// Every Indonesian text on screen has an English one, with the same
// placeholders. Texts are found in the source: t("...") and tr("...") calls,
// plus the data files whose texts reach t() through a variable.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { LANGS, cleanLang, fill, translate } from "./i18nmath.js";
import { EN } from "./strings.en.js";

const SRC = path.dirname(fileURLToPath(import.meta.url));
const STR = '"((?:[^"\\\\]|\\\\.)*)"';
// file -> what a text looks like there, or the lines that hold only texts
const DATA = {
  "statusview.js": `text(?:: retrying \\?|: slow \\?|:) ${STR}(?: : ${STR})?`,
  "audioproto.js": `text: ${STR}`,
  "recent.js": `text: ${STR}`,
  "viewertools.js": `(?:label|short): ${STR}`,
  "TabBar.js": `(?:label|name|text): ${STR}`,
  "padgesture.js": /^const \w+_LABEL = .*$/,
  "gestureguide.js": `^  \\[${STR}, ${STR}\\]`,
  "transferpanel.js": `error \\|\\| ${STR}`,
  "video.js": `reason \\|\\| ${STR}`,
  "viewer.js": /^.*setCaretLabel\(|^.*caretLastRef\.current \? .*$/,
  "optionalmodule.js": `NEEDS_NEW_BUILD = ${STR}`,
  "filexfer.js": `(?:Error\\(|timeoutMessage: |failIn\\(id, |error: |m\\.error \\|\\| |st\\.error = )${STR}`,
  "shortcutmath.js": `^  \\[${STR}, [A-Z_]+\\]`,
  "game/layout.js": `label: ${STR}`,
  "game/GameMenus.js": `label: ${STR}`,
  "screens/WinScreen.js": /^const SECTIONS = .*$|^  \{ (?:id|a): .*$/,
};
// Sent by the PC as it is (runtime/agent/src/filexfer.js and video.js); the
// phone may show them, sometimes with a detail after ": " or " (".
const FROM_PC = [
  "file lebih dari 2 GB",
  "HP terputus",
  "ffmpeg tidak ditemukan di PC",
  "ffmpeg gagal jalan",
  "ffmpeg berhenti",
  "tidak ada encoder H.264 yang jalan di ffmpeg PC ini",
  "monitor tidak ditemukan",
  "video gagal",
];
// The same word in both languages, or not a text at all.
const SAME = new Set(
  ("Alt+Tab|Start|Task View|Desktop|Esc|Explorer|Browser|Notepad|Terminal|Edit|Media|Fn|Stream|Analog|D-pad|A B X Y|LB|RB|LT|RT|View|Guide|Menu|L3|R3|A–Z|0–9|F1–F12|Numpad|Pad|Game|Windows|Backspace|no dir|{ms} ms").split("|"),
);

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p) : /\.js$/.test(e.name) && !/\.test\.js$/.test(e.name) ? [p] : [];
  });
}

export function usedTexts() {
  const used = new Map(); // text -> file
  for (const p of walk(SRC)) {
    const rel = path.relative(SRC, p).replace(/\\/g, "/");
    if (/^(strings\.en|i18n|i18nmath)\.js$/.test(rel)) continue;
    const src = fs.readFileSync(p, "utf8").replace(/\r\n/g, "\n");
    const take = (re) => {
      for (const m of src.matchAll(re)) for (const s of m.slice(1)) if (s) used.set(JSON.parse(`"${s}"`), rel);
    };
    take(new RegExp(`\\b(?:t|tr|say)\\(\\s*${STR}`, "g"));
    const data = DATA[rel];
    if (data instanceof RegExp) {
      for (const line of src.split("\n").filter((l) => data.test(l))) {
        for (const [, s] of line.matchAll(new RegExp(STR, "g"))) if (/^[A-Z]/.test(s)) used.set(s, rel);
      }
    } else if (data) take(new RegExp(data, "gm"));
  }
  for (const s of FROM_PC) used.set(s, "the PC");
  return used;
}

const names = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
const used = usedTexts();
if (process.argv.includes("--list")) {
  for (const [s, f] of used) if (!(s in EN) && !SAME.has(s)) console.log(`${f}\t${JSON.stringify(s)}`);
  process.exit(0);
}

assert.ok(used.size > 200, `only ${used.size} texts found, the scan is broken`);
for (const file of Object.keys(DATA)) assert.ok(fs.existsSync(path.join(SRC, file)), `${file} is gone`);
for (const [s, file] of used) {
  if (SAME.has(s)) continue;
  assert.ok(typeof EN[s] === "string" && EN[s], `${file}: no English for ${JSON.stringify(s)}`);
}
for (const [id, en] of Object.entries(EN)) {
  assert.ok(used.has(id), `not used any more: ${JSON.stringify(id)}`);
  assert.deepEqual(names(en), names(id), `placeholders differ: ${JSON.stringify(id)}`);
  for (const s of [id, en]) assert.ok(!/[\u2014\u2026]|\.\.\./.test(s), `dash or dots in ${JSON.stringify(s)}`);
}

assert.deepEqual(LANGS, ["id", "en"]);
assert.equal(cleanLang("fr"), "id");
assert.equal(fill("{a} dan {b}", { a: 1 }), "1 dan {b}");
assert.equal(translate("id", "Batal"), "Batal");
assert.equal(translate("en", "Batal"), "Cancel");
assert.equal(translate("en", "{n} jam lalu", { n: 3 }), "3 h ago");
assert.equal(translate("en", "ffmpeg berhenti: exit 1"), "ffmpeg stopped: exit 1", "detail from the PC is kept");
assert.equal(translate("en", "PC says something new"), "PC says something new", "unknown text passes through");
console.log(`i18n ok, ${used.size} texts`);
