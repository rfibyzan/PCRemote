import { creditByline, PROJECT_URL } from "./credits.js";

const RESULT_TTL_MS = 10 * 60 * 1000;

/** QR modules as a flat "0"/"1" string, row by row, no margin. Null when the
 * qrcode package is missing, the text is empty, or encoding fails. */
export function qrMatrix(QRCode, text) {
  if (!QRCode || !text) return null;
  try {
    const { size, data } = QRCode.create(text, { errorCorrectionLevel: "M" }).modules;
    let modules = "";
    for (let i = 0; i < size * size; i++) modules += data[i] ? "1" : "0";
    return { size, modules };
  } catch {
    return null;
  }
}

/** JSON for the native dashboard. `code` is `{ display, raw }`, `monitors` is the monitor list. */
export function dashboardJson({ api, code, lan, monitors, version, checkText, update, updateResult, now, restartSupported, qr }) {
  return {
    ...api,
    code: code.display,
    codeRaw: code.raw,
    qr: qr || null,
    ip: lan[0] || "",
    monitors: monitors.length,
    version: version || "",
    checkText,
    update: update ? { tag: update.tag, url: update.url, size: update.asset?.size || 0 } : null,
    updateResult:
      updateResult && now - updateResult.at < RESULT_TTL_MS
        ? { ok: updateResult.ok, tag: updateResult.tag, at: updateResult.at }
        : null,
    restartSupported: !!restartSupported,
    credit: { text: creditByline(), url: PROJECT_URL },
  };
}
