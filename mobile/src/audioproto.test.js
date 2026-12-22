// node src/audioproto.test.js
import assert from "node:assert/strict";
import { agentHasAudio, audioView, isAudioPacket, parseAudioPacket } from "./audioproto.js";

const pkt = new Uint8Array([0x50, 0x41, 1, 2, 0x34, 0x12, 20, 0, 9, 8, 7]);
assert.ok(isAudioPacket(pkt));
assert.ok(isAudioPacket(pkt.buffer));
const p = parseAudioPacket(pkt.buffer);
assert.equal(p.seq, 0x1234);
assert.equal(p.frameMs, 20);
assert.equal(p.channels, 2);
assert.deepEqual([...p.data], [9, 8, 7]);
assert.ok(!isAudioPacket(new Uint8Array([0x50, 0x56, 0, 0, 0, 0, 0, 0, 1])), "video PV is not audio");
assert.ok(!isAudioPacket(new Uint8Array([0x50, 0x41, 1, 2, 0, 0, 20, 0])), "header only = nothing to play");
assert.equal(parseAudioPacket(null), null);
assert.ok(agentHasAudio({ features: ["lan", "audio"] }));
assert.ok(!agentHasAudio({ features: ["lan"] }));
assert.ok(!agentHasAudio(null));

// "Suara PC" in the settings.
const ready = { supported: true, agent: true, on: true, playing: true, error: "" };
const states = [
  [ready, "volume-high", /^Menyala/, true, false],
  [{ ...ready, playing: false }, "volume-medium", /^Menunggu/, true, false],
  [{ ...ready, on: false, playing: false }, "volume-off", /^Mati/, true, false],
  [{ ...ready, playing: false, error: "device hilang" }, "alert-circle-outline", /mencoba lagi$/, true, true],
  [{ ...ready, on: false, error: "device hilang" }, "volume-off", /^Mati/, true, false], // switched off = no old error
  [{ ...ready, agent: false }, "volume-off", /di PC/, false, false],
  [{ ...ready, supported: false, agent: false }, "volume-off", /di HP ini/, false, false], // the app is the first thing to fix
];
for (const [s, icon, text, can, retry] of states) {
  const v = audioView(s);
  assert.equal(v.icon, icon);
  assert.match(v.text, text);
  assert.deepEqual([v.can, v.retry], [can, retry]);
}
console.log("audioproto: ok");
