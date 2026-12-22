/** What the header and the sheet say about the link and the stream (pure,
 * tested in statusview.test.js). Texts are Indonesian keys for i18n; whole
 * sentences, so each language can order its own words. */
import { latencyLevel } from "./latency.js";

const LINK = { wifi: "Wi-Fi", lan: "Wi-Fi", usb: "USB", remote: "internet", tailscale: "Tailscale" };

export function linkName(link) {
  return LINK[String(link || "").toLowerCase()] || "";
}

/** ok = frames keep up (a static screen counts), slow = they fall behind or
 * the round trip is long, off = not connected. */
export function streamHealthLevel(connected, why, rtt = null) {
  if (!connected) return "off";
  if (why && why !== "layar statis") return "slow";
  return latencyLevel(rtt) === "slow" ? "slow" : "ok";
}

/** Header line: {level, retrying, text, vars}. Slow says so in words, not only
 * by the colour of the dot. */
export function statusView({ connected, status, link, rtt = null, why = "" }) {
  const level = streamHealthLevel(connected, why, rtt);
  if (level === "off") {
    const retrying = status === "reconnecting" || status === "connecting";
    return { level, retrying, text: retrying ? "Menyambung ulang" : "Terputus", vars: undefined };
  }
  const name = linkName(link);
  const slow = level === "slow";
  if (rtt == null) {
    if (!name) return { level, retrying: false, text: slow ? "Tersambung, lambat" : "Tersambung", vars: undefined };
    return { level, retrying: false, text: slow ? "Tersambung, lambat" : "Tersambung lewat {link}", vars: { link: name } };
  }
  // The header is narrow: when it is slow, that matters more than the link.
  if (!name || slow) return { level, retrying: false, text: slow ? "Lambat, {ms} ms" : "{ms} ms", vars: { ms: rtt } };
  return { level, retrying: false, text: "{ms} ms lewat {link}", vars: { ms: rtt, link: name } };
}

/** Connect screen: {level: "idle" | "busy" | "warn" | "error", text, vars}.
 * Every stop says what to do next; the steps themselves are in the log. */
export function connectView({ status, stage, pcName }, busy = false) {
  const vars = { name: pcName || "PC" };
  if (status === "reconnecting" && !busy) return { level: "busy", text: "Menyambung ulang ke {name}", vars };
  if (busy || status === "connecting" || status === "reconnecting") return { level: "busy", text: "Mencari {name}", vars };
  if (status === "kicked") return { level: "warn", text: "Diputus dari dashboard PC.", vars };
  if (status === "stopped") return { level: "warn", text: "Diputus dari HP ini.", vars };
  if (status === "blocked") return { level: "error", text: "HP ini diblokir di PC. Buka blokirnya di dashboard, lalu hubungkan lagi.", vars };
  if (status === "rejected") return { level: "error", text: "Kode PC sudah berubah. Pindai kode QR yang baru di layar PC.", vars };
  if (status === "failed" || status === "unreachable" || stage === "failed") {
    return { level: "error", text: "{name} tidak ditemukan. Pastikan PC menyala dan PC Remote berjalan di sana.", vars };
  }
  return { level: "idle", text: "", vars };
}

/** Why the picture falls behind, as a sentence: {text, vars} or null.
 * `why` = diagnoseStream() in streamdiag.js. */
export function whyView(why) {
  if (!why) return null;
  if (why === "layar statis") return { text: "Layar PC sedang diam, jadi gambar dikirim seperlunya", warn: false };
  if (why === "jaringan lambat") return { text: "Jaringan lambat, sebagian gambar tertahan di PC", warn: true };
  if (why === "HP lambat decode") return { text: "HP ini lambat menampilkan gambar", warn: true };
  const pc = /^PC lambat (\d+)ms$/.exec(why);
  if (pc) return { text: "PC lambat merekam layar, {ms} ms per gambar", vars: { ms: pc[1] }, warn: true };
  return { text: why, warn: true };
}
