// The way in from outside: Cloudflare tunnels and the encrypted announcement.
//   node tests/nettest.mjs [agent.exe]        (needs internet, about a minute)
// Uses a random pairing code, because the test agent really is reachable meanwhile.
import { execFileSync, spawn } from "node:child_process";
import { randomInt } from "node:crypto";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { decryptJson, keyFromCode, roomId } from "../../agent/src/crypto.js";

const here = import.meta.dirname;
const exe = path.resolve(process.argv[2] || path.join(here, "../target/x86_64-pc-windows-msvc/debug/pcremote-agent.exe"));
const dir = mkdtempSync(path.join(os.tmpdir(), "pcr-net-"));
const CODE = Array.from({ length: 8 }, () => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[randomInt(32)]).join("");
writeFileSync(path.join(dir, "lock.json"), JSON.stringify({ code: CODE }));
const agent = spawn(exe, [], { env: { ...process.env, PCREMOTE_DEV: "net", PCREMOTE_PORT: "18793", PCREMOTE_LOCK: path.join(dir, "lock.json"), PCREMOTE_AGENT_DIR: path.resolve(here, "../../agent") }, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
let log = "";
for (const s of [agent.stdout, agent.stderr]) s.on("data", (d) => (log += d));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
async function until(what, f, ms) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(500)) {
    const v = await Promise.resolve().then(f).catch(() => null);
    if (v) return (console.log(`PASS  ${what} (after ${Math.round((Date.now() - t0) / 1000)} s)`), v);
  }
  throw new Error(`no ${what}`);
}
let bad = 0;
try {
  const url = `https://ntfy.sh/pcremote${roomId(CODE)}/json?poll=1&since=5m`;
  const note = await until("announcement with a tunnel, readable with the pairing code only", async () => {
    const lines = (await (await fetch(url)).text()).trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
    const last = lines.filter((m) => m.event === "message").map((m) => decryptJson(m.message, keyFromCode(CODE))).findLast((m) => m?.tunnels?.length);
    return last;
  }, 60000);
  if (note.name !== os.hostname() || note.port !== 18793) throw new Error("wrong announcement");
  // Asking for a new address too early makes Windows remember "no such name" for a while.
  await until("the agent sees that it is reachable", async () => (await (await fetch("http://127.0.0.1:18793/health")).json()).internet, 70000);
  let i = 0;
  let url1;
  const hello = await until("a phone gets in through the tunnel", () => new Promise((done, no) => {
    url1 = note.tunnels[i++ % note.tunnels.length];
    const ws = new WebSocket(url1);
    ws.onopen = () => ws.send(JSON.stringify({ t: "auth", token: CODE, device: { id: "net", name: "Uji internet" } }));
    ws.onmessage = (m) => (done(JSON.parse(m.data)), ws.close());
    ws.onerror = ws.onclose = () => no(new Error("closed"));
  }), 60000);
  if (hello.t !== "hello") throw new Error(JSON.stringify(hello));
  const page = await fetch(url1.replace("wss:", "https:") + "/");
  if (page.status !== 403) throw new Error(`dashboard over the internet: ${page.status}`);
  console.log("PASS  the dashboard stays closed from outside");
  if (!/terhubung via Internet/.test(log)) throw new Error("connection not marked as Internet");
  const ram = execFileSync("powershell.exe", ["-NoProfile", "-Command", `(Get-Process -Id ${agent.pid}).WorkingSet64 / 1MB`], { encoding: "utf8" });
  console.log(`        RAM of the agent with two tunnels: ${Number(ram.replace(",", ".")).toFixed(1)} MB`);
} catch (e) {
  bad = 1;
  console.log(`FAIL  ${e.message}\n---- agent log\n${log}`);
}
agent.kill();
await wait(500);
rmSync(dir, { recursive: true, force: true });
console.log(bad ? "FAILED" : "all passed");
process.exit(bad);
