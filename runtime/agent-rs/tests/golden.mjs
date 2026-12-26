// Runs the Node agent's own functions on many inputs and writes the answers to
// tests/golden.json. src/parity.rs replays them against the Rust code, so both
// agents agree byte for byte. Rerun after changing the Node agent:
//   node tests/golden.mjs
import { writeFileSync } from "node:fs";
import path from "node:path";
const S = "../../agent/src/";
const m = async (f) => import(new URL(S + f, import.meta.url));
const [crypto, lock, dev, set, held, clip, wm, upd, mon, inp, kp, zp, ka, ps, cm, ve, ap, wc, fx, am, up, as, st, dj, gp, gdi] = await Promise.all(
  ["crypto.js", "lock.js", "devices.js", "settings.js", "heldstate.js", "clipsync.js", "windowmath.js", "updates.js", "monitors.js", "input.js", "keyplan.js", "zoomplan.js", "keepalive.js", "pointerstate.js", "caretmath.js", "videoenc.js", "audioproto.js", "webcam.js", "filexfer.js", "appsmath.js", "updater.js", "autostart.js", "sendto.js", "dashjson.js", "gamepad.js", "gdi.js"].map(m),
);

const cases = [];
const enc = (v) => {
  if (Buffer.isBuffer(v)) return { $b64: v.toString("base64") };
  if (v instanceof Uint8Array) return { $b64: Buffer.from(v).toString("base64") };
  if (Array.isArray(v)) return v.map(enc);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => [k, enc(x)]));
  return v === undefined || (typeof v === "number" && !Number.isFinite(v)) ? null : v;
};
/** Record fn(args) -> out. `call` maps the JSON args to the real JS call. */
function add(fn, call, argLists) {
  for (const args of argLists) cases.push({ fn, args: enc(args), out: enc(call(...args)) });
}
// Seeded, so the file only changes when the behaviour does.
let seed = 12345;
const rnd = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0), (seed >>> 8) / 0x1000000);
const int = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const pick = (a) => a[int(0, a.length - 1)];
const many = (n, f) => Array.from({ length: n }, (_, i) => f(i));
const bytes = (n) => Buffer.from(many(n, () => int(0, 255)));

// ---- pairing code, encryption
const codes = ["ABCD2345", " abcd 2345 ", "ab-cd-23-45", "", "straße99", "ÄBCD2345", "pqrs6789\n"];
add("normalizeCode", crypto.normalizeCode, codes.map((c) => [c]));
add("roomId", crypto.roomId, codes.map((c) => [c]));
add("keyFromCode", crypto.keyFromCode, codes.map((c) => [c]));
add("displayCode", lock.displayCode, [...codes, "ABC"].map((c) => [c]));
for (const o of [{ name: "PC-ü", lan: ["192.168.1.2:18765"], ts: 1.5 }, {}, { a: "x".repeat(500) }]) {
  cases.push({ fn: "decryptJson", args: [crypto.encryptJson(o, crypto.keyFromCode("ABCD2345")), "ABCD2345"], out: o });
}
cases.push({ fn: "decryptJson", args: ["AAAA.BBBB", "ABCD2345"], out: null });

// ---- phones
const rawDev = [null, {}, { id: "a b/c<>", name: " Redmi\u0007 Note ", model: "M".repeat(99), os: "Android 14 ".repeat(5), app: "1.7.3" }, { id: 12, name: 5 }, { id: "", name: "" }, { id: "x".repeat(80), name: "HP 📱".repeat(20) }, "text", []];
add("sanitizeDevice", dev.sanitizeDevice, rawDev.flatMap((d) => ["192.168.1.9", "", "1".repeat(60)].map((ip) => [d, ip])));
const reqs = [];
for (const remote of ["127.0.0.1", "::1", "::ffff:127.0.0.1", "192.168.1.5", "::ffff:10.0.0.2", "100.64.0.1", "100.99.1.2", "100.127.9.9", "100.128.0.1", "100.63.0.1", "100.70.1.1", "100.110.1.1", "100.120.0.4", ""])
  for (const headers of [{}, { host: "127.0.0.1:18765" }, { host: "localhost" }, { host: "[::1]:18765" }, { host: "LOCALHOST:1" }, { host: "evil.com" }, { host: "x.trycloudflare.com", "cf-connecting-ip": "1.2.3.4, 5.6.7.8" }, { host: "127.0.0.1", "cf-ray": "abc" }, { host: "127.0.0.1", "x-forwarded-for": "1.1.1.1" }, { host: "127.0.0.1", "cdn-loop": "cloudflare" }]) reqs.push([remote, headers]);
const mkReq = (remote, headers) => ({ headers, socket: { remoteAddress: remote } });
add("linkOf", (r, h) => dev.linkOf(mkReq(r, h)), reqs);
add("isLocalRequest", (r, h) => dev.isLocalRequest(mkReq(r, h)), reqs);

// ---- settings
const big = "x".repeat(70 * 1024);
const full = Object.fromEntries(many(64, (i) => [`k${i}`, { v: i, ts: 5 }]));
const huge = Object.fromEntries(many(9, (i) => [`h${i}`, { v: "y".repeat(60 * 1024), ts: 5 }]));
add("mergeSettings", set.mergeSettings, [
  [{}, { theme: { v: "dark", ts: 10 }, "1bad": { v: 1, ts: 1 }, "ok.key-1_a": { v: null, ts: "7" } }],
  [{ a: { v: 1, ts: 10 } }, { a: { v: 2, ts: 10 }, b: { v: { x: [1, 2] }, ts: 11 } }],
  [{ a: { v: 1, ts: 10 } }, { a: { v: 2, ts: 11 } }],
  [{ a: { v: 1, ts: "9" } }, { a: { v: 2, ts: 10 }, c: { ts: 3 }, d: 5, e: { v: 1, ts: -1 }, f: { v: 1, ts: "x" }, g: null }],
  [{}, { big: { v: big, ts: 1 }, small: { v: "é📱", ts: 1 } }], [null, null], [{}, "x"], [full, { extra: { v: 1, ts: 9 }, k3: { v: "new", ts: 9 } }], [{}, huge],
]);

// ---- held keys and buttons
const msgs = [
  { t: "combo", keys: ["Alt", "Tab"], hold: true }, { t: "combo", keys: ["alt"], release: true }, { t: "combo", keys: ["ctrl", " Shift ", "x"], hold: true }, { t: "combo", keys: ["ctrl", "c"] }, { t: "combo", keys: [] }, { t: "combo" },
  { t: "click", btn: "left", up: false }, { t: "click", btn: "LEFT", down: false }, { t: "click" }, { t: "click", down: true, up: false }, { t: "click", btn: "right", down: false, up: false },
  { t: "key", key: "Win", down: true }, { t: "key", key: "win", up: true }, { t: "key", key: "alt" }, { t: "key", key: "alt", down: true, up: true }, { t: "key", down: true },
  { t: "drag", phase: "start" }, { t: "drag", phase: "move" }, { t: "drag", phase: "end" }, { t: "drag", phase: "start", btn: "middle" }, { t: "move" }, null, 5,
];
const runHeld = (list) => { const h = held.createHeldState(); for (const x of list) h.note(x); return h.releasePlan(); };
const heldLists = [...msgs.map((x) => [x]), ...many(150, () => many(int(1, 9), () => pick(msgs)))];
add("held", runHeld, heldLists.map((l) => [l]));
add("subtractHeld", held.subtractHeld, many(60, () => [runHeld(pick(heldLists)), many(int(0, 3), () => runHeld(pick(heldLists)))]));

// ---- clipboard text
add("normClip", clip.normClip, ["", "a\r\n", "a\n\n", "a\r", "x".repeat(20010), "a\nb\r\n", null, "📱".repeat(10001).slice(0, 20000)].map((s) => [s]));

// ---- windows
const mons = [{ id: 0, left: -1920, top: 0, right: 0, bottom: 1080 }, { id: 1, left: 0, top: 0, right: 2560, bottom: 1440 }];
add("placeWindow", wm.placeWindow, many(200, () => { const l = int(-2500, 3000), t = int(-300, 1600); return [{ left: l, top: t, right: l + int(0, 2600), bottom: t + int(0, 1500) }, pick([mons, [mons[1]], []])]; }));
add("listable", wm.listable, many(40, () => [{ visible: rnd() < 0.8, title: pick(["", "  ", "Chrome"]), toolWindow: rnd() < 0.3, cloaked: rnd() < 0.3, w: int(30, 60), h: int(30, 60) }]));
add("exeName", wm.exeName, ["C:\\Program Files\\Google\\chrome.exe", "a/b/Foo.EXE", "", "noext", "C:\\x\\y.exe.exe"].map((s) => [s]));

// ---- updates
const vers = ["v1.2.0", "1.2", "v1.10.0", "v1.9.9", "", "vX", "1.2.0-beta", "V2.0.0+5", "1.2.0.1", "v1.7.3", "12abc.3"];
add("compareVersions", upd.compareVersions, vers.flatMap((a) => vers.map((b) => [a, b])));
const asset = (name, url = `https://x/${name}`, size = 5) => ({ name, browser_download_url: url, size });
const rels = [{ tag_name: "v1.8.0", html_url: "https://h", assets: [asset("PCRemote-v1.8.0-windows.zip"), asset("PCRemote-v1.8.0-update.zip")] }, { tag_name: "v1.8.0", assets: [asset("PCRemote-v1.8.0-WINDOWS.ZIP", undefined, "77")] }, { tag_name: "v1.8.0", assets: [asset("x-update.zip", "http://insecure")] }, { tag_name: "v1.8.0", draft: true }, { tag_name: "v1.8.0", prerelease: true }, { tag_name: "v1.0.0", assets: [] }, {}, null, { tag_name: "v9", assets: "no" }];
add("newerRelease", upd.newerRelease, rels.flatMap((r) => ["v1.7.3", "", "v1.8.0"].map((c) => [c, r])));
add("progressText", up.progressText, [null, { phase: "download", done: 1048576 * 3.27, total: 1048576 * 54.5 }, { phase: "download", done: 99999, total: 0 }, { phase: "extract" }, { phase: "apply" }, { phase: "error", error: "x" }, { phase: "?" }].map((p) => [p]));

// ---- JPEG profile
const tune = () => ({ qStep: pick([0, 0, 3, -9, 8, 2.5]), fpsStep: pick([0, 0, 4, 99, -5]), width: pick([0, 0, 200, 720, 1080, 4000]), jpeg: pick([0, 0, 10, 55, 99]), fps: pick([0, 0, 1, 24, 60]), viewPx: pick([0, 720, 1080, 1440]) });
add("encodeProfile", mon.encodeProfile, many(300, () => [pick(["lite", "low", "med", "high", "super", "zzz"]), rnd() < 0.5, rnd() < 0.5, tune()]));
add("resolveDestWidth", mon.resolveDestWidth, many(80, () => [pick([0, 480, 1000, 1920, 5000]), pick([0, 200, 720, 1080, 1440]), pick([50, 640, 1366, 1920, 2560]) + rnd()]));
add("applyCrop", mon.applyCrop, many(120, () => [{ left: int(-1920, 500), top: int(-100, 100), w: int(800, 2560), h: int(600, 1440) }, pick([null, { x: 0, y: 0, w: 1, h: 1 }, { x: rnd(), y: rnd(), w: rnd(), h: rnd() }, { x: rnd() * 1.4 - 0.2, y: 0, w: 1.2, h: 0.5 }])]));
add("captureLooksBlank", gdi.captureLooksBlank, [[Buffer.alloc(4000)], [Buffer.alloc(4000, 12)], [Buffer.alloc(4000, 13)], [bytes(4000)]]);

// ---- keys and mouse
const keyNames = ["backspace", "tab", "enter", "shift", "ctrl", "alt", "pause", "caps", "esc", "space", "pageup", "pagedown", "end", "home", "left", "up", "right", "down", "printscreen", "insert", "delete", "win", "rwin", "apps", "nummul", "numadd", "numsub", "numdec", "numdiv", ...many(12, (i) => `f${i + 1}`), "numlock", "scrolllock", "lshift", "rshift", "lctrl", "rctrl", "lalt", "ralt", "volmute", "voldown", "volup", "next", "prev", "stop", "play", "return", "escape", "windows", "start", "cmd", "meta", "control", "menu", "del", "ins", "pgup", "pgdn", "lwin", ..."abcdefghijklmnopqrstuvwxyz0123456789-=,./;'[]\\`", ...many(10, (i) => `num${i}`), "ENTER", "F13", "", "nope", "A"];
add("describeKey", inp.describeKey, keyNames.map((k) => [k]));
add("monitorPoint", inp.monitorPoint, many(60, () => [{ left: int(-1920, 0), top: int(-200, 200), w: int(1, 2560), h: int(1, 1440) }, rnd() * 1.2 - 0.1, rnd() * 1.2 - 0.1]));
add("planChar", kp.planChar, [..."aAzZ1!/é€ \n"].flatMap((c) => [-1, 0xffff, 0, 0x41, 0x141, 0x241, 0x641, 0x5a, 0x15a, 0x31, 0x131, 0xbf, 0xff, 0x20].flatMap((r) => [[c, r, false], [c, r, true]])));
add("forceUnicode", kp.forceUnicode, [..."a\n\t\u0001📱é"].map((c) => [c]));
add("zoomPlan", zp.zoomPlan, [0, 1, 120, -120.4, 5000, -5000, "x", "60", 0.4].map((d) => [d]));
const curs = many(40, () => ({ x: int(0, 3), y: int(0, 3), now: int(0, 9000), inj: int(0, 9000) })).sort((a, b) => a.now - b.now);
add("presence", (l) => { const s = ps.createPresence(); return l.map((c) => ps.presenceStep(s, c, c.now, c.inj).local); }, many(20, () => [curs.filter(() => rnd() < 0.5)]));

// ---- tunnels, caret
add("tunnelBackoffMs", ka.tunnelBackoffMs, [0, 1000, 2000, 5000, 40000, 90000].map((x) => [x]));
add("tunnelUnhealthy", ka.tunnelUnhealthy, [0, 2, 3, 9].flatMap((fails) => [true, false].flatMap((everOk) => [0, 899999, 900000].map((ageMs) => [{ fails, everOk, ageMs }]))));
add("orderTunnels", ka.orderTunnels, many(20, () => [many(3, (i) => ({ url: rnd() < 0.7 ? `wss://t${i}` : "", lastOk: rnd() < 0.5 }))]));
const rect = () => pick([null, { x: int(-100, 2000), y: int(-50, 1100), w: pick([0, 1, 8]), h: int(1, 40) }]);
add("normCaret", cm.normCaret, many(60, () => [rect(), pick([null, { left: 0, top: 0, w: 1920, h: 1080 }, { left: -1920, top: 10, w: 1920, h: 0 }])]));
add("caretKey", (r, mo) => cm.caretKey(cm.normCaret(r, mo)), many(40, () => [rect(), { left: 0, top: 0, w: 1920, h: 1080 }]));

// ---- video
add("videoRequest", ve.videoRequest, many(80, () => [{ fps: pick([undefined, 60, 0, 99, "24", 30.5]), kbps: pick([undefined, 2500, 1, 99999]), width: pick([undefined, 1280, 1, 9999]), hevcWidth: pick([undefined, 0, 1920, 1280, 100, "x"]) }]));
add("encoderCandidates", ve.encoderCandidates, [[{}], [{ hevcWidth: 1280 }]]);
add("outputSize", ve.outputSize, many(80, () => [int(1, 4000), int(1, 3000), pick([480, 720, 1280, 1601, 1920])]));
add("ffmpegHasDdagrab", ve.ffmpegHasDdagrab, [" ... ddagrab           |->V       Grab", "xddagrab ", "", "gdigrab"].map((s) => [s]));
const outs = [{ idx: 0, left: 0, top: 0, right: 1920, bottom: 1080, rotation: 1, attached: true }, { idx: 1, left: 1920, top: 0, right: 3000, bottom: 1920, rotation: 2, attached: true }, { idx: 2, left: -1366, top: 0, right: 0, bottom: 768, rotation: 0, attached: true }, { idx: 3, left: 5000, top: 0, right: 6920, bottom: 1080, attached: false }];
const vrects = [{ left: 0, top: 0, w: 1920, h: 1080 }, { left: 1920, top: 0, w: 1080, h: 1920 }, { left: -1366, top: 0, w: 1366, h: 768 }, { left: 5000, top: 0, w: 1920, h: 1080 }, { left: -1366, top: 0, w: 3286, h: 1080 }, { left: 0, top: 0, w: 1367, h: 769 }];
const choose = (o) => ve.chooseCapture({ ...o, bad: new Set(o.bad) });
add("chooseCapture", choose, vrects.flatMap((r) => [[], ["ddagrab"]].flatMap((bad) => [true, false].flatMap((supported) => ["", "gdigrab", "ddagrab"].map((forced) => [{ supported, bad, rect: r, outputs: outs, forced }])))));
const encs = [...ve.HEVC_CANDIDATES, ...ve.ENCODER_CANDIDATES];
add("buildCaptureArgs", (o) => { const { args, out, capture } = ve.buildCaptureArgs({ ...o, ...(() => { const p = choose({ supported: o.dda, rect: o.rect, outputs: outs, bad: [] }); return { capture: p.capture, dda: p.dda }; })() }); return { args, out, capture }; }, encs.flatMap((encoder) => vrects.flatMap((r) => [true, false].map((dda) => [{ encoder, rect: r, dda, fps: pick([30, 60, 24]), kbps: pick([300, 2500, 8000]), maxWidth: pick([960, 1280, 1600]), hevcWidth: pick([0, 1920]) }]))));
add("buildProbeArgs", ve.buildProbeArgs, encs.map((e) => [e]));
add("encoderLabel", ve.encoderLabel, encs.map((e) => [e]));
add("codecOf", ve.codecOf, encs.map((e) => [e]));
add("videoBudget", ve.videoBudget, [300, 2500, 4000, 20000].map((k) => [k]));
add("ffmpegReason", ve.ffmpegReason, ["", "a\r\n b \n\n", "z".repeat(400)].map((s) => [s]));
add("videoHeader", ve.buildVideoHeader, many(60, () => [{ mon: pick(["all", 0, 1, 300]), w: pick([1920, 70000, -5]), h: 1080, cx: rnd() * 1.4 - 0.2, cy: rnd(), key: rnd() < 0.5, config: rnd() < 0.5, codec: pick(["h264", "hevc"]), seq: int(0, 70000) }]));
add("shouldSendAu", (l) => { const s = { waitKey: true }; return l.map((a) => ve.shouldSendAu(s, { ...a, budget: 100, hardCap: 1000 })); }, many(30, () => [many(14, () => ({ key: rnd() < 0.25, buffered: pick([0, 50, 101, 900, 1001]) }))]));

// FLV made by hand: H.264 with 4 and 2 byte lengths, HEVC in enhanced tags.
const u16 = (n) => Buffer.from([n >> 8, n & 255]);
const u24 = (n) => Buffer.from([(n >> 16) & 255, (n >> 8) & 255, n & 255]);
const tag = (type, ms, body) => Buffer.concat([Buffer.from([type]), u24(body.length), u24(ms & 0xffffff), Buffer.from([(ms >>> 24) & 255]), u24(0), body, Buffer.alloc(4)]);
const nal = (first, n) => Buffer.concat([Buffer.from([first]), bytes(n)]);
const lp = (list, size) => Buffer.concat(list.flatMap((x) => { const l = Buffer.alloc(size); l.writeUIntBE(x.length, 0, size); return [l, x]; }));
const avcc = (size, sps, pps) => Buffer.concat([Buffer.from([1, 77, 0, 31, 0xfc | (size - 1), 0xe0 | sps.length]), ...sps.flatMap((x) => [u16(x.length), x]), Buffer.from([pps.length]), ...pps.flatMap((x) => [u16(x.length), x])]);
const hvcc = (size, arrays) => { const h = Buffer.alloc(23); h[0] = 1; h[21] = size - 1; h[22] = arrays.length; return Buffer.concat([h, ...arrays.flatMap(([t, l]) => [Buffer.from([0x80 | t]), u16(l.length), ...l.flatMap((x) => [u16(x.length), x])])]); };
const FLV = Buffer.concat([Buffer.from("FLV"), Buffer.from([1, 1, 0, 0, 0, 9, 0, 0, 0, 0])]);
const h264 = (size) => Buffer.concat([FLV, tag(18, 0, bytes(20)), tag(9, 0, Buffer.concat([Buffer.from([0x17, 0, 0, 0, 0]), avcc(size, [nal(0x67, 9)], [nal(0x68, 4), nal(0x68, 3)])])), tag(9, 5, Buffer.concat([Buffer.from([0x17, 1, 0, 0, 0]), lp([nal(0x06, 5), nal(0x65, 90)], size)])), tag(9, 0x01020304, Buffer.concat([Buffer.from([0x27, 1, 0, 0, 0]), lp([nal(0x41, 40)], size)])), tag(9, 40, Buffer.concat([Buffer.from([0x27, 1, 0, 0, 0]), lp([nal(0x67, 9), nal(0x68, 4), nal(0x65, 30)], size)])), tag(9, 41, Buffer.concat([Buffer.from([0x17, 2, 0, 0, 0])])), tag(9, 42, Buffer.from([0x22, 1, 0, 0, 0, 1]))]);
const ex = (key, type) => Buffer.concat([Buffer.from([0x80 | ((key ? 1 : 2) << 4) | type]), Buffer.from("hvc1")]);
const hevc = (size) => Buffer.concat([FLV, tag(9, 0, Buffer.concat([ex(1, 0), hvcc(size, [[32, [nal(0x40, 6)]], [33, [nal(0x42, 8)]], [34, [nal(0x44, 4), nal(0x44, 5)]], [39, [nal(0x4e, 3)]]])])), tag(9, 3, Buffer.concat([ex(1, 1), Buffer.alloc(3), lp([nal(0x26, 80)], size)])), tag(9, 20, Buffer.concat([ex(0, 3), lp([nal(0x02, 50)], size)])), tag(9, 36, Buffer.concat([ex(0, 1), Buffer.alloc(3), lp([nal(0x40, 6), nal(0x42, 8), nal(0x44, 4), nal(0x28, 30)], size)])), tag(9, 50, Buffer.concat([ex(0, 2), bytes(3)])), tag(9, 51, Buffer.concat([Buffer.from([0x91]), Buffer.from("av01"), bytes(8)]))]);
const chunked = (b, max) => { const o = []; for (let i = 0; i < b.length; ) { const n = int(1, max); o.push(b.subarray(i, i + n)); i += n; } return o; };
const demux = (chunks) => { const o = []; let error = false; const d = ve.createFlvDemuxer((a) => o.push(a)); try { for (const c of chunks) d.push(c); } catch { error = true; } return { aus: o, error }; };
add("flvDemux", demux, [h264(4), h264(2), h264(3), hevc(4), hevc(2), h264(4).subarray(0, 200), Buffer.from("not an flv stream at all")].flatMap((b) => [[[b]], [chunked(b, 7)], [chunked(b, 60)]]));
add("parseAvcConfig", ve.parseAvcConfig, [avcc(4, [nal(0x67, 9)], [nal(0x68, 3)]), avcc(1, [], []), avcc(4, [nal(0x67, 9)], [nal(0x68, 3)]).subarray(0, 12), Buffer.alloc(3), Buffer.alloc(20)].map((b) => [b]));

// ---- sound
add("audioHeader", ap.audioHeader, [0, 1, 65535, 65536, 70001].map((s) => [s]));
add("audioKbps", ap.audioKbps, [[], ["wifi"], ["usb", "wifi"], ["wifi", "internet"], ["tailscale"]].map((l) => [l]));
add("ffmpegAudioArgs", ap.ffmpegAudioArgs, ["libopus", "opus"].flatMap((encoder) => [[{ rate: 48000, kbps: 96, encoder }], [{ rate: 44100, kbps: 48, encoder }]]));
add("pickOpusEncoder", ap.pickOpusEncoder, [" A....D libopus   libopus Opus\n A..X.. opus  Opus", " A..X.. opus   Opus", " V....D libopus x", "", " A..... aac"].map((s) => [s]));
add("parseFmtLine", ap.parseFmtLine, ["fmt 48000", " fmt  44100 \r", "fmt 999", "fmt 1234567", "x fmt 48000", ""].map((s) => [s]));
const page = (flags, segs, body) => Buffer.concat([Buffer.from("OggS"), Buffer.from([0, flags]), bytes(20), Buffer.from([segs.length]), Buffer.from(segs), body]);
const pages = Buffer.concat([bytes(5), page(2, [19], bytes(19)), page(0, [40], bytes(40)), page(0, [100, 255, 10], bytes(365)), page(0, [255, 255], bytes(510)), page(1, [30, 0], bytes(30)), page(0, [255], bytes(255)), page(0, [7], bytes(7)), page(2, [19], bytes(19)), page(0, [9, 5], bytes(14))]);
const depack = (chunks) => { const o = []; const d = ap.createOggDepacketizer((p) => o.push(p)); for (const c of chunks) d(c); return o; };
add("oggDepack", depack, [[[pages]], [chunked(pages, 9)], [chunked(pages, 90)], [chunked(pages, 400)]]);

// ---- webcam
const dshow = ['[dshow @ 0] "HD WebCam" (video)\n[dshow @ 0]   Alternative name "@device_pnp_1"\n[dshow @ 0] "Mic" (audio)\n[dshow @ 0]   Alternative name "@device_cm"', 'DirectShow video devices\n "Integrated Camera"\n Alternative name "@alt"\nDirectShow audio devices\n "Mic"', "", '"OBS Virtual Camera" (none)', '[dshow @ 0] "USB Cam" (video)'];
add("parseDshowList", wc.parseDshowList, dshow.map((s) => [s]));
const cams = ["HD WebCam", "Integrated Camera", "OBS Virtual Camera", "USB-Cam", "IR Camera", "Birdcam", "LifeCam", "built-in", "DroidCam", "Logitech C920", "Air Camera", "HDCam", "nVidia Broadcast"].map((name) => ({ name, alt: "@a" }));
add("cameraScore", wc.cameraScore, cams.map((c) => [c]));
add("rankCameras", wc.rankCameras, many(10, () => [cams.filter(() => rnd() < 0.5)]));
add("captureIds", wc.captureIds, [[{ name: "a", alt: "b" }], [{ name: "a", alt: "" }], [{ name: "a", alt: "a" }]]);
add("jpegSize", wc.jpegSize, [Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2, 0xff, 0xc0, 0, 17, 8, 2, 0x58, 3, 0x20, 3, 0, 0]), Buffer.alloc(5), Buffer.alloc(40), Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 1, 0, 0, 0, 0, 0, 0])].map((b) => [b]));
add("applyCamTune", wc.applyCamTune, many(40, () => [pick(Object.values(wc.CAM_QUALITY)), tune()]));

// ---- files, apps
add("safeName", fx.safeName, ["a.txt", "..\\..\\evil.exe", "a/b/c.png", "a:b*c?.txt", "  .hidden. ", "", "CON", "con.txt", "COM1.log", "com10", "x".repeat(300), "\u0001é📱.jpg", null, "nul.tar.gz", "lpt9"].map((s) => [s]));
add("uniquePath", (dir, name, have) => fx.uniquePath(dir, name, (p) => have.includes(p)), [["C:\\d", "a.txt", []], ["C:\\d", "a.txt", ["C:\\d\\a.txt"]], ["C:\\d", "a.tar.gz", ["C:\\d\\a.tar.gz", "C:\\d\\a.tar (1).gz"]], ["C:\\d", "noext", ["C:\\d\\noext"]], ["C:\\d", ".x", ["C:\\d\\.x"]]]);
const app = (name, target = "", id = `id-${name}`) => ({ id, name, target, icon: null });
add("cleanApps", am.cleanApps, [[[app("Zoom", "C:\\z.exe"), app("7-Zip", "C:\\7.EXE"), app("adobe", ""), app("Adobe", "x"), app("Uninstall Foo"), app("Foo Help"), app("Helper", "C:\\h.exe"), app("Site", "https://x"), app("Doc", "C:\\r.TXT"), app("", "x"), app("Release Notes"), app("Bar", "C:\\b.lnk", ""), app("Read me first"), app("Chrome"), app("Hapus Instal X"), app("Übersicht"), app("Notepad++", "C:\\n.exe"), app("Calculator")]], [null], [app("Solo")]]);

// ---- autostart, Send to
add("buildTaskXml", as.buildTaskXml, [[{ exePath: "C:\\Apps & <b>\\PCRemote.exe", userId: "PC\\O'Neil" }], [{ exePath: "D:\\app\\PCRemote\\PCRemote.exe", userId: "u", workDir: "D:\\x" }]]);
add("encodeTaskXml", as.encodeTaskXml, [["a\nb\r\né"]]);
add("buildRunCommand", as.buildRunCommand, [["C:\\W\\schtasks.exe"]]);
add("classifyRunValue", as.classifyRunValue, ["", '"C:\\a b\\PCRemoteStart.exe"', "C:\\x\\pcremotestart.EXE", '"C:\\W\\schtasks.exe" /run /tn "PCRemote"', "schtasks /run /tn pcremote", 'schtasks /run /tn "Other"', "notepad.exe", '"schtasks.exe" /run'].map((v) => [v]));
add("cscArgs", as.cscArgs, [[{ src: "s.cs", ico: "i.ico", out: "o.exe" }], [{ src: "s.cs", ico: "", out: "o.exe" }]]);
add("helperNeedsBuild", as.helperNeedsBuild, [[{ exeMtime: 0, srcMtime: 1, icoMtime: 1 }], [{ exeMtime: 5, srcMtime: 5, icoMtime: 0 }], [{ exeMtime: 5, srcMtime: 6, icoMtime: 0 }], [{ exeMtime: 5, srcMtime: 1, icoMtime: 6 }]]);
add("parseStartupApproved", as.parseStartupApproved, ["", "020000000000000000000000", "030000", "07", "0", "06 00"].map((h) => [h]));
const regOut = "\r\nHKEY_CURRENT_USER\\Software\\Run\r\n    PC Remote    REG_SZ    \"C:\\a b\\PCRemoteStart.exe\"\r\n    Empty    REG_SZ    \r\n    Bare    REG_BINARY\r\n\r\n";
add("parseRegQuery", as.parseRegQuery, ["PC Remote", "pc remote", "Empty", "Bare", "None"].map((n) => [regOut, n]));
add("parseTaskCommand", as.parseTaskCommand, ["<Exec><Command>\"C:\\A &amp; B\\x.exe\"</Command></Exec>", "<command>\n C:\\y.exe </command>", "none"].map((x) => [x]));
add("computeAutostart", as.computeAutostart, many(80, () => [{ exePath: pick(["", "C:\\P\\PCRemote.exe", "C:\\P\\PCRemote.exe"]), taskExists: rnd() < 0.7, taskCommand: pick(["", "c:\\p\\.\\PCREMOTE.EXE", "D:\\old\\PCRemote.exe"]), runValue: pick(["", '"C:\\P\\PCRemoteStart.exe"', 'schtasks /run /tn "PCRemote"', "x.exe"]), approvedHex: pick(["", "02", "03"]), helperNote: pick(["", "note"]) }]));
add("sendtoScript", st.sendtoScript, [[18765]]);

// ---- dashboard JSON, gamepad
const api = { name: "PC", phones: [], recent: [], log: [] };
add("dashboardJson", dj.dashboardJson, [
  [{ api, code: { display: "ABCD 2345", raw: "ABCD2345" }, lan: ["192.168.1.2"], monitors: [1, 2], version: "v1.7.3", checkText: "t", update: { tag: "v1.8.0", url: "u", asset: { size: 9 } }, updateResult: { ok: true, tag: "v1", at: 1000 }, now: 1000 + 599999, restartSupported: true, qr: { size: 1, modules: "1" } }],
  [{ api, code: { display: "", raw: "" }, lan: [], monitors: [], version: "", checkText: "", update: { tag: "v1", url: "u", asset: null }, updateResult: { ok: false, tag: "v1", at: 1000 }, now: 1000 + 600000, restartSupported: false, qr: null }],
]);
const axis = () => pick([0, 1, -1, 0.003, 0.5, -0.5, 32767, -40000, 2, undefined, "x", rnd() * 2 - 1]);
add("normalizeGamepadState", gp.normalizeGamepadState, [[null], [5], ...many(120, () => [{ buttons: pick([undefined, 0, 0x1000, 70000, -3]), btn: pick([undefined, { a: true, b: false }, { up: 1, guide: true, a: false }]), lt: pick([0, 0.5, 1, 128, 300, -1, undefined]), rt: rnd(), lx: axis(), ly: axis(), rx: axis(), ry: axis() }])]);

const file = new URL("./golden.json", import.meta.url);
writeFileSync(file, "[\n" + cases.map((c) => JSON.stringify(c)).join(",\n") + "\n]\n");
console.log(`${cases.length} cases, ${new Set(cases.map((c) => c.fn)).size} functions -> ${path.basename(file.pathname)}`);
process.exit(0);
