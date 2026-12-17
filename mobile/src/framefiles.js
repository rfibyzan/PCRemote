/**
 * JPEG frames as cache files instead of base64 data: URIs.
 *
 * A data: URI costs a base64 encode on the JS thread for every frame, a
 * ~130 KB string across to native, and a base64 decode there. Writing the
 * bytes with expo-file-system (direct buffer, no string) and handing Image a
 * file:// URI skips all three.
 *
 * Each frame gets its own file name, so a URI never points at different
 * pixels later (Fresco caches by URI; held frames such as the zoom backdrop
 * or the last frame per monitor are reused across tab switches). Old files
 * are deleted once they fall out of the recent ring, unless isHeld(uri)
 * says a viewer still refers to them.
 */
import { Directory, File, Paths } from "expo-file-system";
import { bytesToBase64 } from "./protocol";

const RING = 12;

let dir = null;
let broken = false;
let seq = 0;
const recent = [];
const parked = new Set(); // held when they left the ring; retried later

function ensureDir() {
  if (dir) return dir;
  const d = new Directory(Paths.cache, "pcr-frames");
  // Fresh start: frames from an earlier run are never referenced again.
  if (d.exists) d.delete();
  d.create({ intermediates: true });
  dir = d;
  return dir;
}

function tryDelete(uri) {
  try {
    const f = new File(uri);
    if (f.exists) f.delete();
  } catch {
    // best-effort cleanup
  }
}

function prune(isHeld) {
  while (recent.length > RING) {
    const uri = recent.shift();
    if (isHeld(uri)) parked.add(uri);
    else tryDelete(uri);
  }
  for (const uri of parked) {
    if (!isHeld(uri)) {
      parked.delete(uri);
      tryDelete(uri);
    }
  }
}

/**
 * Bytes -> URI for <Image>. Falls back to a data: URI when the file system
 * is unavailable (and stays on it for the rest of the run).
 */
export function frameUri(bytes, isHeld = () => false) {
  if (!broken) {
    try {
      const f = new File(ensureDir(), `f${++seq}.jpg`);
      f.write(bytes);
      recent.push(f.uri);
      prune(isHeld);
      return f.uri;
    } catch {
      broken = true;
    }
  }
  return `data:image/jpeg;base64,${bytesToBase64(bytes)}`;
}
