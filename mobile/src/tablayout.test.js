// node src/tablayout.test.js
import {
  CONTROL_MAX, CONTROL_MIN, GAP, HANDLE_H, HEADER_H, TAB_BAR_H, TOOLBAR_H,
  controlHeight, foldHeight, padRows, rowHeight, typeKeys, typeRows, viewerHeight, winRows,
} from "./tablayout.js";
let n = 0, ok = 0;
function t(name, cond, info) { n++; if (cond) ok++; else console.log("FAIL", name, JSON.stringify(info)); }

// The mockup: 390 x 844 with a 44 dp status bar.
t("mockup control area", controlHeight(844, 44) === 256, controlHeight(844, 44));
t("mockup viewer", viewerHeight(844, 44) === 316, viewerHeight(844, 44));
t("mockup enlarged viewer", viewerHeight(844, 44, true) === 592, viewerHeight(844, 44, true));

// Every window: nothing overflows, limits hold, folding gives everything back.
for (const [h, inset] of [[568, 24], [640, 72], [640, 24], [732, 48], [780, 48], [844, 44], [915, 72], [1200, 48]]) {
  const c = controlHeight(h, inset);
  const v = viewerHeight(h, inset);
  t(`limits ${h}`, c >= CONTROL_MIN && c <= CONTROL_MAX, c);
  t(`adds up ${h}`, inset + HEADER_H + v + HANDLE_H + TOOLBAR_H + foldHeight(c) + TAB_BAR_H === h, [c, v]);
  t(`fold ${h}`, viewerHeight(h, inset, true) - v === foldHeight(c), [c, v]);
}
t("a 640 dp phone keeps a usable viewer", viewerHeight(640, 24) >= 200, viewerHeight(640, 24));

for (let c = CONTROL_MIN; c <= CONTROL_MAX; c++) {
  const p = padRows(c);
  t(`PAD fits ${c}`, p.surface + p.gap + p.button === c && p.button >= 44 && p.surface >= 120, p);
  const y = typeRows(c);
  const used = y.main + y.gap + y.key * y.rows + y.keyGap * (y.rows - 1);
  // From four rows on the main button is one of the keys, or the text field one of the rows.
  const inside = y.rows > 2 ? used - y.main - y.gap : used;
  t(`TYPE fits ${c}`, inside <= c && y.key >= 44 && y.main >= 44, [y, inside]);
  const w = winRows(c);
  t(`WIN fits ${c}`, w.tabs + w.gap * 2 + w.tile * 2 <= c && w.tile >= 56, w);
}
t("mockup PAD", padRows(256).surface === 198 && padRows(256).button === 56, padRows(256));
t("five key rows on a normal phone", typeRows(256).rows === 5 && typeRows(256).key === 46, typeRows(256));
t("four on a shorter one", typeRows(236).rows === 4 && typeRows(236).key === 54, typeRows(236));
t("two on a short one", typeRows(CONTROL_MIN).rows === 2, typeRows(CONTROL_MIN));
/** Where each key sits: id -> [column, row, columns, rows]. */
function place(rows) {
  const at = {};
  let y = 0;
  for (const row of rows) {
    const tall = row.some(([id]) => Array.isArray(id)) ? 2 : 1;
    let x = 0;
    for (const [id, span] of row) {
      if (Array.isArray(id)) id.forEach((k, i) => (at[k] = [x, y + i, span, 1]));
      else at[id] = [x, y, span, tall];
      x += span;
    }
    t("TYPE row is 7 columns wide", x === 7, row);
    y += tall;
  }
  return { at, rows: y };
}
const BASE = "alt bksp ctrl del down end enter esc home ins left paste pgdn pgup right shift tab up win";
const has = (p, more = "") => {
  const want = (BASE + " " + more).trim().split(" ").sort().join();
  return Object.keys(p.at).sort().join() === want;
};
const right = ([x, , w]) => x + w;
const below = (p, a, b) => p.at[a][1] === p.at[b][1] + 1;
const five = place(typeKeys(5));
const four = place(typeKeys(4));
const fiveField = place(typeKeys(5, "A", true));
const fourField = place(typeKeys(4, "A", true));
t("TYPE 5 rows has every key", has(five, "caps space main field") && five.rows === 5, five);
t("TYPE 4 rows has every key", has(four, "main field") && four.rows === 4, four);
t("TYPE text field takes one of the 5 rows", has(fiveField, "caps space") && fiveField.rows === 4, fiveField);
t("TYPE text field takes one of the 4 rows", has(fourField) && fourField.rows === 3, fourField);
for (const [name, p] of [["5", five], ["4", four], ["5 field", fiveField], ["4 field", fourField]]) {
  t("TYPE Esc top left, Del top right " + name, p.at.esc[0] === 0 && p.at.esc[1] === 0 && right(p.at.del) === 7 && p.at.del[1] === 0, p.at);
  t("TYPE Enter on the right edge " + name, right(p.at.enter) === 7, p.at.enter);
  t("TYPE Ctrl Win Alt bottom left " + name, ["ctrl", "win", "alt"].every((k, i) => p.at[k][0] === i && p.at[k][1] === p.rows - 1), p.at);
  t("TYPE Right arrow bottom right " + name, right(p.at.right) === 7 && p.at.right[1] === p.rows - 1, p.at.right);
}
for (const p of [five, fiveField]) {
  t("TYPE up arrow is over the down arrow", below(p, "down", "up") && p.at.up[0] === p.at.down[0], p.at);
  t("TYPE left, down, right are side by side", p.at.left[0] === p.at.down[0] - 1 && p.at.right[0] === p.at.down[0] + 1, p.at);
}
t("TYPE Tab, Caps, Shift, Ctrl run down the left", below(five, "caps", "tab") && below(five, "shift", "caps") && below(five, "ctrl", "shift") && ["tab", "caps", "shift", "ctrl"].every((k) => five.at[k][0] === 0), five.at);
t("TYPE Enter is under Backspace", below(five, "enter", "bksp") && below(four, "enter", "bksp") && right(five.at.bksp) === 7 && right(four.at.bksp) === 7, five.at);
t("TYPE main button is where the letters are", five.at.main.join() === "1,1,4,2" && four.at.main.join() === "1,1,4,1", [five.at.main, four.at.main]);
const flipA = place(typeKeys(2, "A"));
const flipB = place(typeKeys(2, "B"));
t("TYPE two rows reach every key", BASE.split(" ").every((k) => flipA.at[k] || flipB.at[k]), flipB);
t("TYPE Del and Enter stay on the right edge", right(flipA.at.enter) === 7 && right(flipB.at.del) === 7, flipB);
t("TYPE more does not move when it flips", flipA.at.more.join() === flipB.at.more.join(), flipA.at.more);
t("row split", rowHeight(2, [40], 256) === Math.floor((256 - 40 - GAP * 2) / 2), rowHeight(2, [40], 256));
t("bad input is safe", controlHeight(undefined) === CONTROL_MIN && viewerHeight(undefined) === 0, controlHeight(undefined));
console.log(`${ok}/${n} tablayout tests passed`);
if (ok !== n) process.exit(1);
