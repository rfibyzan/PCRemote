/**
 * PC sound wire format (pure, tested by audioproto.test.js). Agent side:
 * runtime/agent/src/audioproto.js. Binary "PA" = 8-byte header + one Opus
 * packet (20 ms, 48 kHz stereo).
 */
export function isAudioPacket(buf) {
  if (!buf || buf.byteLength < 9) return false;
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf, 0, 2);
  return b[0] === 0x50 && b[1] === 0x41;
}

export function parseAudioPacket(buf) {
  if (!isAudioPacket(buf)) return null;
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  return {
    version: bytes[2],
    channels: bytes[3],
    seq: bytes[4] | (bytes[5] << 8),
    frameMs: bytes[6] | (bytes[7] << 8),
    data: bytes.subarray(8),
  };
}

/** Does this PC's agent stream sound? (hello.features from agent >= 1.3) */
export function agentHasAudio(hello) {
  return Array.isArray(hello?.features) && hello.features.includes("audio");
}

/** How "Suara PC" looks in the settings. `s` = useAudio(). `can` false = there
 * is nothing to switch until something is updated. */
export function audioView(s) {
  if (!s.supported) return { icon: "volume-off", text: "Aplikasi di HP ini perlu diperbarui", can: false, retry: false };
  if (!s.agent) return { icon: "volume-off", text: "PC Remote di PC perlu diperbarui", can: false, retry: false };
  if (!s.on) return { icon: "volume-off", text: "Mati. PC tidak mengirim suara", can: true, retry: false };
  if (s.error) return { icon: "alert-circle-outline", text: "Gagal. Ketuk untuk mencoba lagi", can: true, retry: true };
  if (s.playing) return { icon: "volume-high", text: "Menyala. Suara keluar dari HP ini", can: true, retry: false };
  return { icon: "volume-medium", text: "Menunggu suara dari PC", can: true, retry: false };
}
