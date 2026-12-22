// node src/tablayout.test.js
import {
  CONTROL_MAX, CONTROL_MIN, GAP, HANDLE_H, HEADER_H, TAB_BAR_H, TOOLBAR_H,
  controlHeight, foldHeight, padRows, rowHeight, typeRows, viewerHeight, winRows,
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
  const used = y.main + y.gap + y.key * 2 + y.keyGap + (y.history ? y.gap + y.history : 0);
  t(`TYPE fits ${c}`, used <= c && y.key >= 44 && y.main >= 44, [y, used]);
  const w = winRows(c);
  t(`WIN fits ${c}`, w.tabs + w.gap * 2 + w.tile * 2 <= c && w.tile >= 56, w);
}
t("mockup PAD", padRows(256).surface === 198 && padRows(256).button === 56, padRows(256));
t("history shows on a normal phone", typeRows(256).history === 44, typeRows(256));
t("history gives way on a short one", typeRows(CONTROL_MIN).history === 0, typeRows(CONTROL_MIN));
t("row split", rowHeight(2, [40], 256) === Math.floor((256 - 40 - GAP * 2) / 2), rowHeight(2, [40], 256));
t("bad input is safe", controlHeight(undefined) === CONTROL_MIN && viewerHeight(undefined) === 0, controlHeight(undefined));
console.log(`${ok}/${n} tablayout tests passed`);
if (ok !== n) process.exit(1);
