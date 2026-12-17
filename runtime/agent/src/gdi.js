/**
 * GDI screen grab (BitBlt/StretchBlt + GetDIBits) for the JPEG stream.
 *
 * Used inside gdi_worker.js so the 1080p blit (~30-40 ms of synchronous FFI)
 * does not block the agent's event loop, which also carries input and
 * WebSocket sends. monitors.js falls back to calling it directly when the
 * worker is unavailable.
 */
import koffi from "koffi";

const user32 = koffi.load("user32.dll");
const gdi32 = koffi.load("gdi32.dll");

const BITMAPINFOHEADER = koffi.struct("GDI_BITMAPINFOHEADER", {
  biSize: "uint32",
  biWidth: "int32",
  biHeight: "int32",
  biPlanes: "uint16",
  biBitCount: "uint16",
  biCompression: "uint32",
  biSizeImage: "uint32",
  biXPelsPerMeter: "int32",
  biYPelsPerMeter: "int32",
  biClrUsed: "uint32",
  biClrImportant: "uint32",
});

const GetDC = user32.func("void * __stdcall GetDC(void *hWnd)");
const ReleaseDC = user32.func("int32 __stdcall ReleaseDC(void *hWnd, void *hdc)");
const CreateCompatibleDC = gdi32.func("void * __stdcall CreateCompatibleDC(void *hdc)");
const CreateCompatibleBitmap = gdi32.func("void * __stdcall CreateCompatibleBitmap(void *hdc, int32 cx, int32 cy)");
const SelectObject = gdi32.func("void * __stdcall SelectObject(void *hdc, void *hgdiobj)");
const BitBlt = gdi32.func(
  "bool __stdcall BitBlt(void *hdc, int32 x, int32 y, int32 cx, int32 cy, void *hdcSrc, int32 x1, int32 y1, uint32 rop)",
);
const StretchBlt = gdi32.func(
  "bool __stdcall StretchBlt(void *hdcDest, int32 xDest, int32 yDest, int32 wDest, int32 hDest, void *hdcSrc, int32 xSrc, int32 ySrc, int32 wSrc, int32 hSrc, uint32 rop)",
);
const SetStretchBltMode = gdi32.func("int32 __stdcall SetStretchBltMode(void *hdc, int32 mode)");
const DeleteObject = gdi32.func("bool __stdcall DeleteObject(void *ho)");
const DeleteDC = gdi32.func("bool __stdcall DeleteDC(void *hdc)");
const GetDIBits = gdi32.func(
  "int32 __stdcall GetDIBits(void *hdc, void *hbm, uint32 start, uint32 lines, void *bits, _Inout_ GDI_BITMAPINFOHEADER *info, uint32 usage)",
);

const SRCCOPY = 0x00cc0020;
const COLORONCOLOR = 3;

export function captureLooksBlank(pixels) {
  let max = 0;
  const step = Math.max(4, Math.floor(pixels.length / 4096) * 4 || 4);
  for (let i = 0; i < pixels.length; i += step) {
    const v = pixels[i];
    if (v > max) max = v;
    if (max > 12) return false;
  }
  return true;
}

/**
 * spare: an ArrayBuffer from an earlier frame to write into (no 8 MB
 * alloc + zero-fill per frame); a new one is made when it is too small.
 */
function blitScreen(left, top, width, height, outW, outH, spare = null) {
  const screenDc = GetDC(null);
  if (!screenDc) throw new Error("no screen dc");
  const memDc = CreateCompatibleDC(screenDc);
  const bmp = CreateCompatibleBitmap(screenDc, outW, outH);
  const old = SelectObject(memDc, bmp);
  let copied;
  if (outW === width && outH === height) {
    copied = BitBlt(memDc, 0, 0, outW, outH, screenDc, left, top, SRCCOPY);
  } else {
    SetStretchBltMode(memDc, COLORONCOLOR);
    copied = StretchBlt(memDc, 0, 0, outW, outH, screenDc, left, top, width, height, SRCCOPY);
  }
  SelectObject(memDc, old);
  if (!copied) {
    DeleteObject(bmp);
    DeleteDC(memDc);
    ReleaseDC(null, screenDc);
    throw new Error("bitblt failed");
  }
  const header = {
    biSize: koffi.sizeof(BITMAPINFOHEADER),
    biWidth: outW,
    biHeight: -outH,
    biPlanes: 1,
    biBitCount: 32,
    biCompression: 0,
    biSizeImage: 0,
    biXPelsPerMeter: 0,
    biYPelsPerMeter: 0,
    biClrUsed: 0,
    biClrImportant: 0,
  };
  const size = outW * outH * 4;
  const pixels = spare && spare.byteLength >= size ? Buffer.from(spare, 0, size) : Buffer.allocUnsafe(size);
  const got = GetDIBits(memDc, bmp, 0, outH, pixels, header, 0);
  DeleteObject(bmp);
  DeleteDC(memDc);
  ReleaseDC(null, screenDc);
  // Only the API return values mean failure. An all-black result is reported as
  // a hint, never an error: a monitor showing nothing really is black, and
  // treating that as a failure used to fall through to a whole-desktop
  // screenshot and display the wrong monitor entirely.
  if (!got) throw new Error("getdibits failed");
  if (got < outH) pixels.fill(0, got * outW * 4); // buffer is reused, not zeroed
  return { pixels, width: outW, height: outH, blank: captureLooksBlank(pixels) };
}

// Monitors whose native-size retry also came back blank: they really are
// dark, so skip the second full-size blit for a while.
const darkUntil = new Map();
const DARK_SKIP_MS = 3000;

export function captureGdi(left, top, width, height, destW, destH, spare = null) {
  const srcW = Math.max(1, Math.round(width));
  const srcH = Math.max(1, Math.round(height));
  const outW = Math.max(1, Math.round(destW || srcW));
  const outH = Math.max(1, Math.round(destH || srcH));
  const scaled = blitScreen(left, top, srcW, srcH, outW, outH, spare);
  if (!scaled.blank || (outW === srcW && outH === srcH)) return scaled;
  const key = `${left},${top},${srcW},${srcH}`;
  if ((darkUntil.get(key) || 0) > Date.now()) return scaled;
  // Scaled StretchBlt occasionally comes back empty on some drivers. Retry at
  // native size to tell that apart from a screen that is genuinely black.
  const native = blitScreen(left, top, srcW, srcH, srcW, srcH);
  if (native.blank) {
    darkUntil.set(key, Date.now() + DARK_SKIP_MS);
    return scaled;
  }
  darkUntil.delete(key);
  return native;
}
