// Which codec a phone gets and what happens when an encoder dies
// (createVideoManager in src/video.js). ffmpeg is a stand-in that plays back
// small FLV streams, so this runs anywhere: node src/videomgr_test.js
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createVideoManager } from "./video.js";
import { parseVideoHeader } from "./videoenc.js";

const tick = () => new Promise((r) => setTimeout(r, 5));

function flv(...tags) {
  const parts = [Buffer.from([0x46, 0x4c, 0x56, 1, 1, 0, 0, 0, 9, 0, 0, 0, 0])];
  for (const data of tags) {
    const head = Buffer.alloc(11);
    head[0] = 9;
    head.writeUIntBE(data.length, 1, 3);
    parts.push(head, data, Buffer.alloc(4));
  }
  return Buffer.concat(parts);
}
const KEYFRAME = {
  hevc: flv(Buffer.concat([Buffer.from([0x93]), Buffer.from("hvc1"), Buffer.from([0, 0, 0, 3, 0x26, 1, 0xaf])])),
  h264: flv(Buffer.from([0x17, 1, 0, 0, 0, 0, 0, 0, 3, 0x65, 0x88, 0x84])),
};

let bins = 0;
/** A phone + manager on a PC where only `encoders` pass the probe. */
function setup(encoders) {
  const runs = [];
  const sent = [];
  const started = [];
  const bin = `fake-ffmpeg-${(bins += 1)}`;
  const deps = {
    findFfmpeg: () => bin,
    execFile: (_bin, args, _opts, done) => done(encoders.includes(args[args.indexOf("-c:v") + 1]) ? null : new Error("no"), ""),
    spawn: (_bin, args) => {
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = () => {};
      child.encoder = args[args.indexOf("-c:v") + 1];
      child.scale = /scale=(\d+):/.exec(args.join(" "))[1];
      child.play = () => child.stdout.emit("data", KEYFRAME[child.encoder.startsWith("hevc") ? "hevc" : "h264"]);
      runs.push(child);
      return child;
    },
  };
  const ws = {
    readyState: 1,
    bufferedAmount: 0,
    wantsScreen: true,
    send: (m) => sent.push(typeof m === "string" ? JSON.parse(m) : parseVideoHeader(m)),
  };
  const video = createVideoManager({
    monitorFor: () => ({ id: 0, left: 0, top: 0, w: 1920, h: 1080 }),
    cursorFor: () => ({ cx: 0, cy: 0 }),
    onStart: (_ws, info) => started.push(info.codec),
    deps,
  });
  return { ws, video, runs, sent, started, states: () => sent.filter((m) => m.t === "videoState"), last: () => runs[runs.length - 1] };
}
const ASK = { on: true, fps: 30, kbps: 2000, width: 1280 };

{
  const s = setup(["hevc_nvenc", "h264_nvenc"]);
  s.video.request(s.ws, { ...ASK, hevcWidth: 1920 });
  await tick();
  assert.equal(s.last().encoder, "hevc_nvenc", "phone with HEVC gets HEVC");
  assert.equal(s.last().scale, "1920", "at the HEVC width");
  s.last().play();
  const st = s.states().at(-1);
  assert.deepEqual([st.on, st.codec, st.w], [true, "hevc", 1920]);
  assert.equal(s.sent.at(-1).codec, "hevc", "each packet says so too");
  assert.deepEqual(s.started, ["hevc"]);

  // The phone's HEVC decoder failed: it asks again without hevcWidth.
  s.video.request(s.ws, ASK);
  await tick();
  assert.equal(s.last().encoder, "h264_nvenc");
  assert.equal(s.last().scale, "1280");
  s.last().play();
  assert.deepEqual([s.states().at(-1).on, s.states().at(-1).codec, s.states().at(-1).w], [true, "h264", 1280], "phone is told about the switch");
  assert.equal(s.sent.at(-1).codec, "h264");
  assert.deepEqual(s.started, ["hevc", "h264"]);
  console.log("PASS  HEVC when the phone can, H.264 when it asks again without");
}
{
  const s = setup(["hevc_nvenc", "h264_nvenc"]);
  s.video.request(s.ws, ASK);
  await tick();
  s.last().play();
  assert.equal(s.last().encoder, "h264_nvenc");
  assert.equal(s.sent.at(-1).codec, "h264");
  console.log("PASS  a phone that never mentions HEVC never gets it");
}
{
  const s = setup(["h264_amf"]);
  s.video.request(s.ws, { ...ASK, hevcWidth: 1920 });
  await tick();
  assert.equal(s.last().encoder, "h264_amf");
  assert.equal(s.last().scale, "1280", "H.264 keeps its own width");
  console.log("PASS  PC without an HEVC encoder falls through to H.264");
}
{
  const s = setup(["hevc_nvenc", "h264_nvenc"]);
  s.video.request(s.ws, { ...ASK, hevcWidth: 1920 });
  await tick();
  s.last().play();
  s.last().emit("exit", 1); // dies right after its first frame
  await tick();
  assert.equal(s.last().encoder, "h264_nvenc", "HEVC encoder that dies is replaced by H.264, not JPEG");
  s.last().play();
  assert.deepEqual([s.states().at(-1).on, s.states().at(-1).codec], [true, "h264"]);
  s.last().emit("exit", 1); // H.264 dying is still the end of the line
  await tick();
  assert.equal(s.states().at(-1).on, false);
  assert.ok(s.states().at(-1).reason);
  console.log("PASS  dying HEVC encoder -> H.264 -> JPEG");
}
{
  process.env.PCREMOTE_H264_ENCODER = "hevc_nvenc";
  const s = setup(["hevc_nvenc", "h264_nvenc"]);
  s.video.request(s.ws, ASK);
  await tick();
  delete process.env.PCREMOTE_H264_ENCODER;
  assert.equal(s.last().encoder, "h264_nvenc");
  console.log("PASS  a forced HEVC encoder is not used for a phone without HEVC");
}
console.log("video manager tests ok");
