// Real mouse and keyboard input into a window of its own, and the colours of the picture.
//   node tests/inputtest.mjs [agent.exe]
// Moves the mouse for a few seconds, so it waits until nobody uses the PC and gives up
// when somebody does.
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";

const here = import.meta.dirname;
const exe = path.resolve(process.argv[2] || path.join(here, "../target/x86_64-pc-windows-msvc/debug/pcremote-agent.exe"));
const dir = mkdtempSync(path.join(os.tmpdir(), "pcr-input-"));
const PORT = 18792;
writeFileSync(path.join(dir, "lock.json"), '{"code":"ABCD2345"}');
const agent = spawn(exe, [], { env: { ...process.env, PCREMOTE_DEV: "1", PCREMOTE_PORT: String(PORT), PCREMOTE_LOCK: path.join(dir, "lock.json"), PCREMOTE_AGENT_DIR: path.resolve(here, "../../agent") }, windowsHide: true, stdio: "ignore" });
const win = spawn("powershell.exe", ["-NoProfile", "-STA", "-ExecutionPolicy", "Bypass", "-File", path.join(here, "inputwin.ps1")], { stdio: ["ignore", "pipe", "inherit"] });
const seen = [];
let over = "";
createInterface({ input: win.stdout }).on("line", (l) => {
  const m = JSON.parse(l);
  seen.push(m);
  if (m.e === "busy" || m.e === "lost") over = m.to ? `${m.e} to ${m.to}` : m.e;
});
win.on("exit", () => (over ||= "closed"));

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, f, ms = 3000) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(10)) {
    if (over) throw new Error(`test window: ${over}`);
    const v = f();
    if (v) return v;
  }
  throw new Error(`no ${what}; last events ${JSON.stringify(seen.slice(-4))}`);
}
const event = (from, what, test, ms) => until(what, () => seen.slice(from).find(test), ms);
let bad = 0;
async function check(name, f) {
  if (over) return;
  try {
    await f();
    console.log(`PASS  ${name}`);
  } catch (e) {
    bad++;
    console.log(`FAIL  ${name}: ${e.message}`);
  }
}

try {
  const at = await until("window (PC in use?)", () => seen.find((m) => m.e === "ready"), 70000);
  if (!at.front) await wait(300);
  const inbox = [];
  const connect = () => new Promise((done, no) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
    ws.binaryType = "arraybuffer";
    ws.onopen = () => ws.send(JSON.stringify({ t: "auth", token: "ABCD2345", device: { id: "input", name: "Uji input" } }));
    ws.onmessage = ({ data }) => {
      const m = typeof data === "string" ? JSON.parse(data) : { t: "frame", data: Buffer.from(data) };
      inbox.push(m);
      if (m.t === "hello") done([ws, m]);
    };
    ws.onerror = no;
  });
  let [ws, hello] = await connect();
  const send = (m) => ws.send(JSON.stringify(m));
  const mon = hello.monitors.find((m) => m.primary);
  // Middle of a control, as the phone sends it: 0..1 of the monitor.
  const mid = ([x, y, w, h], fx = 0.5, fy = 0.5) => ({ x: (x + w * fx) / (mon.w - 1), y: (y + h * fy) / (mon.h - 1) });

  await check("window list has the window, and focus brings it up", async () => {
    send({ t: "windows" });
    const l = await until("window list", () => inbox.find((m) => m.t === "windows"));
    const w = l.list.find((x) => x.title === "PCRemote uji input");
    if (!w) throw new Error("not in the list");
    send({ t: "winAct", id: w.id, a: "focus" });
    const r = await until("winAct", () => inbox.find((m) => m.t === "winAct"));
    if (!r.ok) throw new Error("not ok");
  });
  await check("a tap lands on the pixel that was tapped", async () => {
    const n = seen.length;
    send({ t: "abs", ...mid(at.panel, 0.25, 0.75), click: "left" });
    const d = await event(n, "mouse down", (m) => m.e === "down");
    await event(n, "mouse up", (m) => m.e === "up");
    if (d.on !== "panel" || d.b !== "Left" || Math.abs(d.x - at.panel[2] / 4) > 2 || Math.abs(d.y - at.panel[3] * 0.75) > 2) throw new Error(JSON.stringify(d));
  });
  await check("right click and drag", async () => {
    let n = seen.length;
    send({ t: "abs", ...mid(at.panel), click: "right" });
    await event(n, "right button", (m) => m.e === "down" && m.b === "Right");
    n = seen.length;
    send({ t: "drag", phase: "start", ...mid(at.panel, 0.2), btn: "left" });
    send({ t: "drag", phase: "move", ...mid(at.panel, 0.5), btn: "left" });
    send({ t: "drag", phase: "end", ...mid(at.panel, 0.8), btn: "left" });
    const up = await event(n, "drag end", (m) => m.e === "up" && m.b === "Left");
    if (Math.abs(up.x - at.panel[2] * 0.8) > 3) throw new Error(JSON.stringify(up));
  });
  await check("typing, with symbols, accents and emoji, in both ways", async () => {
    send({ t: "abs", ...mid(at.text), click: "left" });
    const n = seen.length;
    const s = "Halo, Dunia! é ñ 😀 {x} @#";
    send({ t: "text", s });
    await event(n, "typed text", (m) => m.e === "text" && m.s === s);
    send({ t: "combo", keys: ["ctrl", "a"] });
    send({ t: "text", s: "Kunci 1+1=2", k: 1 });
    await event(n, "text as keys", (m) => m.e === "text" && m.s === "Kunci 1+1=2");
  });
  await check("keys, combos and a long run in order", async () => {
    let n = seen.length;
    send({ t: "key", key: "f5" });
    send({ t: "key", key: "right" });
    send({ t: "combo", keys: ["ctrl", "shift", "right"] });
    for (const k of ["F5", "Right", "Right, Shift, Control"]) await event(n, k, (m) => m.e === "key" && m.k === k);
    send({ t: "combo", keys: ["ctrl", "a"] });
    n = seen.length;
    const abc = "abcdefghijklmnopqrstuvwxyz".repeat(3);
    for (const c of abc) send({ t: "text", s: c });
    await event(n, "the alphabet in order", (m) => m.e === "text" && m.s === abc);
  });
  await check("wheel and zoom", async () => {
    let n = seen.length;
    send({ t: "scroll", dx: 0, dy: 120 });
    const w = await event(n, "wheel", (m) => m.e === "wheel");
    if (!w.d || w.ctrl) throw new Error(JSON.stringify(w));
    n = seen.length;
    send({ t: "zoom", dy: 120 });
    const z = await event(n, "zoom", (m) => m.e === "wheel");
    if (!z.ctrl) throw new Error("no Ctrl during zoom");
  });
  await check("the caret is reported inside the text box", async () => {
    send({ t: "caretWatch", on: true });
    const c = await until("caret", () => inbox.findLast((m) => m.t === "caret" && m.x !== undefined));
    const [x, y] = [c.x * mon.w, c.y * mon.h];
    if (x < at.text[0] || x > at.text[0] + at.text[2] || y < at.text[1] - 5 || y > at.text[1] + at.text[3]) throw new Error(`${x},${y}`);
  });
  await check("a key held by a phone that disappears is let go", async () => {
    const n = seen.length;
    send({ t: "key", key: "f8", down: true, up: false });
    await event(n, "F8 down", (m) => m.e === "key" && m.k === "F8");
    await wait(100);
    if (seen.slice(n).some((m) => m.e === "keyup" && m.k === "F8")) throw new Error("released too early");
    ws.close();
    await event(n, "F8 up", (m) => m.e === "keyup" && m.k === "F8");
    [ws] = await connect();
  });
  // Only text can be put back afterwards, so anything else on the clipboard stays untouched.
  if (at.clip === "other") console.log("SKIP  clipboard: it holds something that is not text");
  else await check("clipboard both ways, and copies on the PC reach the phone", async () => {
    const answer = async (m) => {
      inbox.length = 0;
      send({ t: "clipboard", ...m });
      return (await until("clipboard", () => inbox.find((x) => x.t === "clipboard" && !x.auto))).s;
    };
    const before = await answer({});
    try {
      if ((await answer({ s: "dari HP é 😀\nbaris 2" })).replaceAll("\r\n", "\n") !== "dari HP é 😀\nbaris 2") throw new Error("not read back");
      send({ t: "abs", ...mid(at.text), click: "left" });
      send({ t: "combo", keys: ["ctrl", "a"] });
      let n = seen.length;
      send({ t: "combo", keys: ["ctrl", "v"] });
      await event(n, "pasted text", (m) => m.e === "text" && m.s === "dari HP é 😀\r\nbaris 2");
      send({ t: "clipSync", on: true });
      send({ t: "combo", keys: ["ctrl", "a"] });
      send({ t: "text", s: "dari PC" });
      send({ t: "combo", keys: ["ctrl", "a"] });
      await wait(200);
      send({ t: "combo", keys: ["ctrl", "c"] });
      await until("copy on the PC", () => inbox.find((m) => m.auto && m.s === "dari PC"));
      send({ t: "clipSync", on: false });
    } finally {
      await answer({ s: before });
    }
  });
  await check("colours in the picture are right", async () => {
    const [x, y, w, h] = at.panel;
    send({ t: "crop", x: (x + w * 0.1) / mon.w, y: (y + h * 0.1) / mon.h, w: (w * 0.8) / mon.w, h: (h * 0.8) / mon.h });
    send({ t: "abs", x: 0.02, y: 0.9 }); // pointer out of the way
    inbox.length = 0;
    send({ t: "screen", on: true });
    await wait(700);
    const f = inbox.findLast((m) => m.t === "frame");
    const jpg = path.join(dir, "panel.jpg");
    writeFileSync(jpg, f.data.subarray(16));
    const ff = spawn(path.resolve(here, "../../ffmpeg.exe"), ["-v", "error", "-i", jpg, "-vf", "crop=iw/2:ih/2,scale=1:1:flags=area", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
    const px = [];
    for await (const d of ff.stdout) px.push(...d);
    if ([20, 60, 220].some((v, i) => Math.abs(px[i] - v) > 14)) throw new Error(`rgb ${px}`);
  });
  ws.close();
} catch (e) {
  console.log(`STOPPED: ${e.message}`);
  bad++;
}
if (over) console.log(`stopped early: ${over}`);
bad ||= over ? 1 : 0;
win.kill();
await wait(300);
agent.kill();
rmSync(dir, { recursive: true, force: true });
console.log(bad ? "NOT ALL PASSED" : "all passed");
process.exit(bad ? 1 : 0);
