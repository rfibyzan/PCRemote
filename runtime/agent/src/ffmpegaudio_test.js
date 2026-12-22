/**
 * Can this ffmpeg.exe encode the PC sound? Runs it exactly like audio.js does
 * and counts the Opus packets that come out.
 *   node src/ffmpegaudio_test.js [path to ffmpeg.exe]
 * CI and the release run it on the minimal ffmpeg.exe that goes into the zip.
 */
import { spawnSync } from "node:child_process";
import { createOggDepacketizer, ffmpegAudioArgs, pickOpusEncoder } from "./audioproto.js";
import { findFfmpeg } from "./webcam.js";

const bin = process.argv[2] || findFfmpeg();
function fail(msg) {
  console.log(`FAIL ffmpeg sound (${bin}): ${msg}`);
  process.exit(1);
}
if (!bin) fail("no ffmpeg");

const list = spawnSync(bin, ["-hide_banner", "-encoders"], { encoding: "utf8", timeout: 30000, windowsHide: true });
if (list.error) fail(list.error.message);
const encoder = pickOpusEncoder(list.stdout);
if (encoder !== "libopus") fail(`needs the libopus encoder, has "${encoder}"`);

// One second of a 440 Hz tone at the two sample rates Windows usually plays.
for (const rate of [44100, 48000]) {
  const pcm = Buffer.alloc(rate * 4);
  for (let i = 0; i < rate; i++) {
    const v = Math.round(8000 * Math.sin((2 * Math.PI * 440 * i) / rate));
    pcm.writeInt16LE(v, i * 4);
    pcm.writeInt16LE(v, i * 4 + 2);
  }
  const r = spawnSync(bin, ffmpegAudioArgs({ rate, kbps: 96, encoder }), { input: pcm, timeout: 30000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
  if (r.error) fail(r.error.message);
  if (r.status !== 0) fail(`${rate} Hz: exit ${r.status}: ${String(r.stderr).trim()}`);
  let packets = 0;
  createOggDepacketizer(() => (packets += 1))(r.stdout);
  if (packets < 48 || packets > 54) fail(`${rate} Hz: ${packets} packets for 1 s, expected about 50`); // 20 ms each
  console.log(`PASS ${rate} Hz -> ${packets} Opus packets`);
}
console.log("ffmpeg sound ok");
