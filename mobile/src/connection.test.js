/**
 * Leaving the app and coming back, against the real connection.js with a
 * virtual clock and a fake socket. In the background Android stops JS timers
 * and the network may drop the socket without a close event ("half-dead").
 */
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const store = new Map([["pcremote.lock", "ABCD2345"]]);
const app = new Set();
globalThis.__store = store;
globalThis.__app = app;

const STUBS = {
  "expo-secure-store":
    "const m=globalThis.__store;export const getItemAsync=async k=>m.get(k)??null;export const setItemAsync=async(k,v)=>{m.set(k,v)};export const deleteItemAsync=async k=>{m.delete(k)};",
  react: "export default {useState:v=>[v,()=>{}],useEffect(){},useRef:v=>({current:v})};export const useCallback=f=>f;export const useSyncExternalStore=(s,g)=>g();",
  "react-native":
    "export const AppState={addEventListener(_,f){globalThis.__app.add(f);return{remove(){globalThis.__app.delete(f)}}}};export const Platform={OS:'android'};",
  "expo-crypto": "export const getRandomBytes=n=>new Uint8Array(n);",
  "./deviceinfo": "export const getDeviceInfo=async()=>({id:'x',name:'HP',os:'Android',app:'1'});",
};
registerHooks({
  resolve(spec, ctx, next) {
    if (STUBS[spec]) return { url: `data:text/javascript,${encodeURIComponent(STUBS[spec])}`, shortCircuit: true };
    if (/^\.\.?\//.test(spec) && !/\.(m?js|json)$/.test(spec)) return next(`${spec}.js`, ctx);
    return next(spec, ctx);
  },
});

// ---- virtual clock ----
let now = 1e12;
let seq = 0;
let paused = false; // app in the background: timers do not fire
const timers = new Map();
Date.now = () => now;
globalThis.setTimeout = (f, ms = 0, ...a) => {
  seq += 1;
  timers.set(seq, { at: now + ms, f: () => f(...a) });
  return seq;
};
globalThis.setInterval = (f, ms) => {
  seq += 1;
  const id = seq;
  const arm = () => timers.set(id, { at: now + ms, f: () => (arm(), f()) });
  arm();
  return id;
};
globalThis.clearTimeout = globalThis.clearInterval = (id) => timers.delete(id);
async function flush() {
  for (let i = 0; i < 20; i += 1) await new Promise((r) => setImmediate(r));
}
async function run(ms) {
  const end = now + ms;
  await flush();
  while (!paused) {
    let first = null;
    for (const [id, t] of timers) if (t.at <= end && (!first || t.at < first[1].at)) first = [id, t];
    if (!first) break;
    timers.delete(first[0]);
    now = Math.max(now, first[1].at);
    first[1].f();
    await flush();
  }
  now = end;
  await flush();
}

// ---- fake socket ----
const sent = [];
class FakeSocket {
  constructor() {
    this.dead = false;
    FakeSocket.last = this;
    setImmediate(() => this.onopen?.({}));
  }
  reply(m) {
    setImmediate(() => this.onmessage?.({ data: JSON.stringify(m) }));
  }
  send(raw) {
    if (this.dead) return; // swallowed by the network, no error
    const m = JSON.parse(raw);
    sent.push(m);
    if (m.t === "auth") this.reply({ t: "hello", name: "PC", monitors: [] });
    if (m.t === "ping") this.reply({ t: "pong", ts: now, c: m.c });
  }
  close() {
    // OkHttp waits for the peer's close frame, and cancels only after 60 s.
    if (this.dead) setTimeout(() => this.onclose?.({ code: 1006 }), 60000);
    else setImmediate(() => this.onclose?.({ code: 1000 }));
  }
}
globalThis.WebSocket = FakeSocket;
globalThis.fetch = async () => ({ json: async () => ({ ok: true }), text: async () => "" });

const C = await import("./connection.js");
const events = [];
C.addListener((e) => events.push(e.t));
const appState = async (s) => {
  for (const f of [...app]) f(s);
  await flush();
};
async function away(ms) {
  await appState("background");
  paused = true;
  await run(ms);
  paused = false;
}

await C.boot();
C.connect("ws://192.168.1.5:8765");
await run(1000);
C.setScreenHandler(() => {});
assert.equal(C.getStatus().connected, true);

// 1. In the background nobody watches: the PC is told to stop the pictures.
sent.length = 0;
await appState("background");
assert.deepEqual(sent.filter((m) => m.t === "screen"), [{ t: "screen", on: false }], "stream stops in the background");
sent.length = 0;
await appState("active");
await run(3000);
assert.ok(sent.some((m) => m.t === "screen" && m.on), "stream starts again in front");

// 2. Healthy socket after a long absence: kept, and no false alarm.
let socket = FakeSocket.last;
events.length = 0;
await away(300000);
await appState("active");
await run(12000);
assert.equal(FakeSocket.last, socket, "a healthy socket is kept");
assert.equal(C.getStatus().status, "connected");
assert.ok(!events.includes("stalled") && !events.includes("close"), "no false alarm");

// 3. Half-dead socket: noticed and replaced within seconds, not a minute.
socket.dead = true;
await away(300000);
const back = now;
await appState("active");
let waited = null;
for (let i = 0; i < 900 && waited === null; i += 1) {
  await run(100);
  if (FakeSocket.last !== socket && C.getStatus().connected) waited = now - back;
}
assert.ok(waited !== null && waited <= 5000, `reconnected after ${waited === null ? "> 90" : waited / 1000} s`);

// 4. The dead socket's late close event must not touch the new connection.
socket = FakeSocket.last;
await run(90000);
assert.equal(FakeSocket.last, socket, "late close of the old socket is ignored");
assert.equal(C.getStatus().connected, true);

// 5. Same drop while the app stays in front: the watchdog must not wait for
// the close event either.
socket.dead = true;
const t0 = now;
waited = null;
for (let i = 0; i < 1200 && waited === null; i += 1) {
  await run(100);
  if (FakeSocket.last !== socket && C.getStatus().connected) waited = now - t0;
}
assert.ok(waited !== null && waited <= 45000, `watchdog reconnected after ${waited === null ? "> 120" : waited / 1000} s`);

console.log("connection.test.js ok");
process.exit(0);
