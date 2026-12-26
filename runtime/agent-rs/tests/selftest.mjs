// Starts the built agent beside a real one (own port, own pairing code, nothing that
// reaches the internet or Windows' settings) and talks to it the way the phone does.
//   node tests/selftest.mjs [agent.exe] [--keep]     (default: the debug build)
// It never types, clicks, locks, or touches the clipboard: see inputtest.mjs.
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { parseVideoPacket, videoParams } from "../../../mobile/src/videoproto.js";
import { parseAudioPacket } from "../../../mobile/src/audioproto.js";

const here = import.meta.dirname;
const exe = path.resolve(process.argv.slice(2).find((a) => !a.startsWith("--")) || path.join(here, "../target/x86_64-pc-windows-msvc/debug/pcremote-agent.exe"));
const dir = mkdtempSync(path.join(os.tmpdir(), "pcr-selftest-"));
const CODE = "ABCD2345";
const PORT = 18790;
writeFileSync(path.join(dir, "lock.json"), JSON.stringify({ code: CODE }));
const env = {
  ...process.env, PCREMOTE_DEV: "1", PCREMOTE_PORT: String(PORT), PCREMOTE_LOCK: path.join(dir, "lock.json"), PCREMOTE_CACHE: dir,
  PCREMOTE_INBOX: path.join(dir, "inbox"), PCREMOTE_AGENT_DIR: path.resolve(here, "../../agent"),
};
for (const k of ["PCREMOTE_DEVICES", "PCREMOTE_SETTINGS", "PCREMOTE_LAUNCHER", "PCREMOTE_SUPERVISED"]) delete env[k];

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, f, ms = 6000) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(15)) {
    const v = await f();
    if (v) return v;
  }
  throw new Error(`waited ${ms} ms for ${what}`);
}
function is(a, b, what) {
  const [x, y] = [JSON.stringify(a), JSON.stringify(b)];
  if (x !== y) throw new Error(`${what}: got ${x}, want ${y}`);
}
function ok(v, what) {
  if (!v) throw new Error(what);
}

const base = `http://127.0.0.1:${PORT}`;
const json = async (p, o) => (await fetch(base + p, o)).json();
const post = (p, body = {}, headers = { "x-pcremote": "1" }) => fetch(base + p, { method: "POST", headers, body: JSON.stringify(body) });

function frameOf(b) {
  const v = new DataView(b.buffer, b.byteOffset);
  return { t: "frame", kind: b[2], mon: b[2] === 0 ? b[3] : b[2] === 1 ? "all" : "cam", w: v.getUint16(4, true), h: v.getUint16(6, true), cx: v.getUint16(8, true) / 10000, cy: v.getUint16(10, true) / 10000, head: [...b.subarray(0, 16)], jpeg: b.subarray(16), bytes: b.length };
}
/** Real size of a JPEG, from its frame header. */
function jpegSize(b) {
  for (let i = 2; i < b.length; ) {
    ok(b[i] === 0xff, "broken JPEG");
    const m = b[i + 1];
    if (m >= 0xc0 && m <= 0xc2) return { h: (b[i + 5] << 8) | b[i + 6], w: (b[i + 7] << 8) | b[i + 8], progressive: m === 0xc2 };
    i += 2 + ((b[i + 2] << 8) | b[i + 3]);
  }
  throw new Error("JPEG without size");
}

let n = 0;
class Hp {
  constructor(token = CODE, id = `hp-${++n}`) {
    this.in = [];
    this.id = id;
    this.ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
    this.ws.binaryType = "arraybuffer";
    this.closed = new Promise((r) => this.ws.addEventListener("close", (e) => ((this.code = e.code), r(e.code))));
    this.ws.addEventListener("open", () => token !== null && this.send({ t: "auth", token, device: { id, name: `Uji ${id}`, model: "Pixel", os: "Android 16", app: "1.7.4" } }));
    this.ws.addEventListener("message", ({ data }) => {
      const at = performance.now();
      if (typeof data === "string") {
        const m = JSON.parse(data);
        // The PC sends to one phone after another: phones of other tests say no.
        if (m.t === "fileStart" && !this.wantsFiles) this.send({ t: "fileCancel", id: m.id });
        return this.in.push({ at, ...m });
      }
      const b = new Uint8Array(data);
      const tag = String.fromCharCode(b[0], b[1]);
      this.in.push({ at, ...(tag === "PV" ? { ...parseVideoPacket(b), t: "PV" } : tag === "PA" ? { ...parseAudioPacket(b), t: "PA" } : frameOf(b)) });
    });
  }
  send(m) {
    this.ws.send(JSON.stringify(m));
  }
  all(t) {
    return this.in.filter((m) => m.t === t);
  }
  /** The next message of this type, after everything seen so far. */
  async ask(m, t, test = () => true, ms) {
    const from = this.in.length;
    if (m) this.send(m);
    return until(t, () => this.in.slice(from).find((x) => x.t === t && test(x)), ms);
  }
  async in_() {
    this.hello = await until("hello", () => this.all("hello")[0]);
    return this;
  }
  close() {
    this.ws.close();
    return this.closed;
  }
}
const phone = (id) => new Hp(CODE, id).in_();

const tests = {
  async "health is open, everything else needs this PC and our header"() {
    const h = await json("/health");
    is([h.ok, h.port, h.internet, h.camera.running], [true, PORT, false, false], "health");
    ok(h.monitors.length > 0, "monitors");
    is(h.name, os.hostname().slice(0, 40), "the PC's name as its owner wrote it");
    is((await post("/api/quit", {}, {})).status, 403, "POST without header");
    is((await post("/nope")).status, 404, "unknown POST");
    is((await fetch(base + "/", { headers: { "cf-connecting-ip": "1.2.3.4" } })).status, 403, "dashboard through a tunnel");
    is((await fetch(base + "/health", { headers: { "cf-connecting-ip": "1.2.3.4" } })).status, 200, "health through a tunnel");
    is((await post("/api/restart")).status, 409, "restart without a supervisor");
    // A web page that points its own name at 127.0.0.1.
    const status = await new Promise((r) => http.get({ port: PORT, host: "127.0.0.1", path: "/", headers: { host: "evil.example" } }, (x) => (x.resume(), r(x.statusCode))));
    is(status, 403, "foreign Host");
  },
  async "wrong code, blocked and kicked phones get their reason and close code"() {
    const bad = new Hp("WRONG234");
    is([await bad.closed, bad.in.map((m) => m.m)], [1000, ["bad token"]], "bad token");
    const silent = new Hp(null);
    await until("open", () => silent.ws.readyState === 1);
    silent.send({ t: "screen", on: true });
    await silent.closed;
    is(silent.in.map((m) => m.t), ["error"], "no command before auth");
    const p = await phone("kick-me");
    is(await (await post("/api/device/kick", { id: "kick-me" })).json(), { ok: true, kicked: 1 }, "kick");
    is([await p.closed, p.in.at(-1).t, p.in.at(-1).m], [4001, "kicked", "Diputus dari PC"], "kicked");
    await post("/api/device/block", { id: "kick-me" });
    const again = new Hp(CODE, "kick-me");
    is([await again.closed, again.in[0].m], [4003, "blocked: HP ini diblokir di dashboard PC"], "blocked");
    await post("/api/device/unblock", { id: "kick-me" });
    await (await phone("kick-me")).close();
    await post("/api/device/forget", { id: "kick-me" });
    const st = await until("log", async () => {
      const s = await json("/api/state");
      return s.log.some((l) => /dihapus dari daftar/.test(JSON.stringify(l))) && s;
    });
    ok(!st.recent.some((d) => d.id === "kick-me"), "forgotten");
  },
  async "dashboard page and its JSON"() {
    const html = await (await fetch(base + "/")).text();
    ok(/ABCD/.test(html) && html.includes("</html>") && !/\{\{\w+\}\}/.test(html), "page complete");
    const d = await json("/api/dashboard");
    ok(JSON.stringify(d).includes("ABCD"), "code in JSON");
    is((await fetch(base + "/favicon.ico")).headers.get("content-type"), "image/x-icon", "icon");
    is(await json("/api/update/status"), { phase: "idle", text: "" }, "update idle");
  },
  async "hello, ping, monitors, settings"() {
    const p = await phone();
    is(p.hello.features, ["winThumbs", "winMax", "apps", "settings", "lan", "audio", "zoom", "held", "keys"], "features");
    is([p.hello.mode, p.hello.port], ["direct", PORT], "hello");
    is((await p.ask({ t: "ping", c: 7 }, "pong")).c, 7, "pong");
    const q = await p.ask({ t: "quality", q: "high", link: "remote", viewPx: 1080 }, "qualityAck");
    is([q.quality, q.link, q.cropped], ["high", "remote", false], "quality");
    const other = await phone();
    const set = await p.ask({ t: "settings", set: { "pcremote.uji": { v: "1", at: Date.now() } } }, "settingsAck");
    const all = await p.ask({ t: "settings" }, "settings");
    is(all.full, true, "full settings");
    if (set.keys.length) await until("other phone hears", () => other.all("settings").length);
    is(await Promise.all([p.close(), other.close()]), [1005, 1005], "the agent answers a goodbye");
  },
  async "JPEG screen: frames, crop, monitors, stats, and rest when nothing moves"() {
    const p = await phone();
    const mon = p.hello.monitors.find((m) => m.primary);
    const f = await p.ask({ t: "screen", on: true }, "frame");
    const s = jpegSize(f.jpeg);
    is([f.mon, f.w, f.h], [mon.id, mon.w, mon.h], "header");
    ok(Math.abs(s.w / s.h - mon.w / mon.h) < 0.02, `aspect ${s.w}x${s.h}`);
    const a = await p.ask({ t: "monitor", id: "all" }, "frame", (x) => x.mon === "all");
    ok(a.w >= mon.w && a.h >= mon.h, "all monitors");
    await p.ask({ t: "monitor", id: mon.id }, "frame", (x) => x.mon === mon.id);
    const c = await p.ask({ t: "crop", x: 0.25, y: 0.25, w: 0.5, h: 0.5 }, "frame", (x) => x.head[12] !== f.head[12]);
    is(c.head.slice(12), [64, 64, 128, 128], "crop in header");
    ok((await p.ask(null, "streamStats")).capMs > 0, "stats");
    ok(p.all("ptr").length > 0 && p.all("cur").length >= 0, "pointer");
    p.send({ t: "screen", on: false });
    await wait(400);
    const count = p.all("frame").length;
    await wait(500);
    is(p.all("frame").length, count, "no frames after off");
    await p.close();
  },
  async "H.264 and HEVC video replace JPEG and give it back"() {
    const p = await phone();
    p.send({ t: "screen", on: true });
    await until("first JPEG", () => p.all("frame").length);
    for (const hevc of [true, false]) {
      const on = await p.ask({ t: "video", on: true, ...videoParams({ q: "low" }, "wifi", hevc) }, "videoState", (m) => m.on, 20000);
      const v = await until("packet", () => p.all("PV").findLast((x) => x.codec === on.codec), 8000);
      ok(hevc || on.codec === "h264", "never HEVC unasked");
      console.log(`        ${on.encoder} ${on.w}x${on.h}, first ${v.key ? "key" : ""} packet ${v.data.length} B`);
    }
    await wait(500);
    const jpegs = p.all("frame").length;
    await wait(700);
    is(p.all("frame").length, jpegs, "no JPEG during video");
    const off = await p.ask({ t: "video", on: false }, "videoState");
    is(off.on, false, "off");
    await until("JPEG again", () => p.all("frame").length > jpegs);
    await p.close();
  },
  async "PC sound arrives as Opus packets"() {
    const p = await phone();
    const s = await p.ask({ t: "audio", on: true }, "audio", (m) => m.running || m.error, 20000);
    ok(!s.error, s.error);
    await until("20 packets", () => p.all("PA").length >= 20, 5000);
    const seq = p.all("PA").map((x) => x.seq);
    ok(seq.every((x, i) => !i || x === seq[i - 1] + 1), "in order");
    is((await p.ask({ t: "audio", on: false }, "audio")).on, false, "off");
    await p.close();
  },
  async "windows and thumbnails"() {
    const p = await phone();
    p.send({ t: "windows", thumbs: true });
    const list = (await until("list", () => p.all("windows")[0])).list;
    const th = await until("thumbs", () => p.all("winThumbs")[0], 10000);
    console.log(`        ${list.length} windows, thumbs message ${Math.round(JSON.stringify(th).length / 1024)} KB`);
    ok(list.every((w) => w.id !== undefined && w.title), "every window has an id and a title");
    await p.close();
  },
  async "app list, then from the cache"() {
    const p = await phone();
    const a = await p.ask({ t: "apps" }, "apps", () => true, 60000);
    ok(a.list.length > 5 && a.list[0].name && !("target" in a.list[0]), "apps without their paths");
    const t = performance.now();
    is((await p.ask({ t: "apps" }, "apps")).list.length, a.list.length, "same list");
    console.log(`        ${a.list.length} apps, from cache in ${Math.round(performance.now() - t)} ms`);
    is((await p.ask({ t: "appOpen", id: "no-such-app" }, "appOpen")).ok, false, "unknown app");
    await p.close();
  },
  async "files both ways"() {
    const p = await phone();
    p.wantsFiles = true;
    const data = Buffer.from(Array.from({ length: 300_000 }, (_, i) => (i * 7) & 255));
    await p.ask({ t: "fileStart", id: "f1", name: "..\\..\\uji:1.bin", size: data.length }, "fileReady");
    for (let i = 0, seq = 0; i < data.length; i += 100_000, seq++) await p.ask({ t: "fileChunk", id: "f1", seq, b64: data.subarray(i, i + 100_000).toString("base64") }, "fileAck");
    const done = await p.ask({ t: "fileEnd", id: "f1" }, "fileDone");
    ok(path.dirname(done.path) === path.join(dir, "inbox"), `stays in the inbox: ${done.path}`);
    ok(readFileSync(done.path).equals(data), "same bytes");

    const sent = await (await post("/api/send-files", { paths: [done.path] })).json();
    ok(sent.ok && sent.phones > 0 && sent.files === 1, "send-files");
    const { id, size } = await until("fileStart", () => p.all("fileStart")[0]);
    is(size, data.length, "size");
    p.send({ t: "fileReady", id });
    const got = [];
    for (let i = 0; ; i++) {
      const c = await until("chunk or end", () => p.all("fileEnd").length || p.all("fileChunk")[i]);
      if (typeof c === "number") break;
      got.push(Buffer.from(c.b64, "base64"));
      p.send({ t: "fileAck", id, got: 0 });
    }
    p.send({ t: "fileDone", id });
    ok(Buffer.concat(got).equals(data), "same bytes back");
    await p.close();
  },
  async "caret watch, clip sync, gamepad and nonsense do not hurt"() {
    const p = await phone();
    const pad = await p.ask({ t: "gamepad", state: { a: true, lx: 0.5 } }, "gamepad");
    ok(pad.on || pad.error, "gamepad answer");
    console.log(`        gamepad: ${pad.on ? "plugged in" : pad.error}`);
    is((await p.ask({ t: "gamepadEnd" }, "gamepad")).on, false, "gamepad unplugged");
    const c = await p.ask({ t: "caretWatch", on: true }, "caret");
    ok("none" in c || "x" in c, "caret answer");
    p.send({ t: "caretWatch", on: false });
    for (const m of [null, 5, [], {}, { t: 5 }, { t: "monitor", id: 1e99 }, { t: "monitor", id: -3 }, { t: "quality", q: {}, fps: "x" }, { t: "crop", x: "a", w: null }, { t: "video", on: true, fps: -1, width: 1e12 }, { t: "fileChunk", id: "none" }, { t: "winAct", id: "x", a: "boom" }, { t: "settings", set: [] }, { t: "nope" }]) p.send(m);
    p.ws.send("not json");
    p.ws.send(new Uint8Array([1, 2, 3]));
    is((await p.ask({ t: "ping", c: 1 }, "pong", (m) => m.c === 1)).c, 1, "still alive");
    await p.close();
  },
};

// Alone at the end: it throws everybody out.
const last = {
  async "a new code drops every phone and the old code"() {
    const p = await phone();
    is(await (await post("/revoke")).json(), { ok: true }, "revoke");
    await p.closed;
    ok(/New lock code/.test(p.in.at(-1).m), "told why");
    ok(JSON.parse(readFileSync(path.join(dir, "lock.json"), "utf8")).code !== CODE, "saved");
    await new Hp(CODE).closed;
  },
  async "quits when asked"() {
    is(await (await post("/api/quit")).json(), { ok: true, quit: true }, "answer");
    is(await exited, 0, "exit code");
  },
};

const agent = spawn(exe, [], { env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
let log = "";
for (const s of [agent.stdout, agent.stderr]) s.on("data", (d) => (log += d));
const exited = new Promise((r) => agent.on("exit", (c) => r(c)));
let failed = 0;
async function run(set, together) {
  const one = async ([name, f]) => {
    const t = performance.now();
    try {
      await f();
      console.log(`PASS  ${name} (${Math.round(performance.now() - t)} ms)`);
    } catch (e) {
      failed++;
      console.log(`FAIL  ${name}: ${e.message}`);
    }
  };
  if (together) await Promise.all(Object.entries(set).map(one));
  else for (const t of Object.entries(set)) await one(t);
}
try {
  const t = performance.now();
  await until("agent", () => fetch(base + "/health").then((r) => r.ok, () => false), 10000);
  console.log(`agent up after ${Math.round(performance.now() - t)} ms`);
  await run(tests, true);
  await run(last, false);
} finally {
  agent.kill();
}
if (failed || process.argv.includes("--log")) console.log("---- agent log\n" + log);
console.log(failed ? `${failed} FAILED` : "all passed");
if (!process.argv.includes("--keep")) rmSync(dir, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
