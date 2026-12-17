/**
 * Worker thread for the GDI screen grab (see gdi.js).
 * in:  { id, left, top, w, h, destW, destH }  -> grab
 *      { recycle: ArrayBuffer }                -> pixel buffer back for reuse
 * out: { id, ok: true, pixels: ArrayBuffer, width, height, blank }
 *      { id, ok: false, error }
 */
import { parentPort } from "node:worker_threads";
import { captureGdi } from "./gdi.js";

let spare = null;

parentPort.on("message", (msg) => {
  if (msg && msg.recycle) {
    spare = msg.recycle;
    return;
  }
  const { id, left, top, w, h, destW, destH } = msg || {};
  try {
    const buf = spare;
    spare = null;
    const r = captureGdi(left, top, w, h, destW, destH, buf);
    const px = r.pixels;
    // Hand over the whole backing store (transfer, no copy; it may be larger
    // than this frame when reused). Small allocUnsafe Buffers live in Node's
    // shared pool, which must never be transferred: copy those out.
    let ab = px.buffer;
    if (px.byteOffset !== 0 || px.length < 64 * 1024) {
      ab = px.buffer.slice(px.byteOffset, px.byteOffset + px.length);
    }
    parentPort.postMessage({ id, ok: true, pixels: ab, width: r.width, height: r.height, blank: r.blank }, [ab]);
  } catch (err) {
    parentPort.postMessage({ id, ok: false, error: String(err?.message || err) });
  }
});
