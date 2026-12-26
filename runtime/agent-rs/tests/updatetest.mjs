// Rehearses one-click updates in a temporary folder with a stand-in PCRemote.exe:
//   v1.7.3 (Node) -> this version, with the script v1.7.3 has installed
//   this version -> the next one, started from the running agent's own dashboard API
//   a broken package -> everything back
//   node tests/updatetest.mjs            (after build.bat; Windows, needs git tags)
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { findStagedRoot } from "../../agent/src/updater.js";

const repo = path.resolve(import.meta.dirname, "../../..");
const dir = mkdtempSync(path.join(os.tmpdir(), "pcr-update-"));
const root = path.join(dir, "PCRemote");
const at = (...p) => path.join(root, ...p);
const env = { ...process.env, APPDATA: path.join(dir, "appdata"), TEMP: dir, TMP: dir };
for (const k of Object.keys(env)) if (k.startsWith("PCREMOTE_")) delete env[k];
const ps = (args) => {
  const r = spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", ...args], { env, encoding: "utf8" });
  if (r.status) throw new Error(r.stderr || r.stdout);
  return r.stdout.trim();
};
function ok(v, what) {
  if (!v) throw new Error(what);
  console.log(`PASS  ${what}`);
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, f, ms = 40000) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(200)) {
    const v = await Promise.resolve().then(f).catch(() => null);
    if (v) return v;
  }
  throw new Error(`waited for ${what}`);
}
const started = () => existsSync(at("started.txt"));
const result = () => JSON.parse(readFileSync(path.join(dir, "appdata/PCRemote/update-result.json"), "utf8").replace(/^\uFEFF/, ""));
const forget = () => rmSync(at("started.txt"), { force: true });

let agent;
let server;
try {
  // A PCRemote.exe that only leaves a note: the real one would replace the running PC Remote.
  const cs = path.join(dir, "fake.cs");
  writeFileSync(cs, 'class F { static void Main() { System.IO.File.WriteAllText(System.IO.Path.Combine(System.AppDomain.CurrentDomain.BaseDirectory, "started.txt"), "1"); } }');
  const fake = path.join(dir, "fake.exe");
  execFileSync(path.join(process.env.WINDIR, "Microsoft.NET/Framework64/v4.0.30319/csc.exe"), ["/nologo", "/target:winexe", `/out:${fake}`, cs]);
  const stage = (tag) => {
    const out = path.join(dir, `stage-${tag}`);
    const said = ps(["-File", path.join(repo, "tools/package.ps1"), "-Tag", tag, "-Ffmpeg", path.join(repo, "runtime/ffmpeg.exe"), "-Out", out]);
    cpSync(fake, path.join(out, "PCRemote/PCRemote.exe"));
    return [path.join(out, "PCRemote"), said];
  };
  const [first, size] = stage("v8.0.0");
  console.log(`        ${size}`);
  ok(!existsSync(path.join(first, "runtime/node.exe")) && !existsSync(path.join(first, "runtime/agent/node_modules")), "the package has no Node");

  // ---- the installed v1.7.3
  mkdirSync(at("runtime/agent/src"), { recursive: true });
  mkdirSync(at("runtime/agent/node_modules/ws"), { recursive: true });
  for (const f of ["runtime/node.exe", "runtime/agent/src/index.js", "runtime/agent/node_modules/ws/index.js"]) writeFileSync(at(f), "old");
  writeFileSync(at("runtime/agent/version.txt"), "v1.7.3");
  cpSync(fake, at("PCRemote.exe"));
  ok(findStagedRoot(path.dirname(first)) === first, "v1.7.3 accepts the package");
  const oldScript = path.join(dir, "old-apply.ps1");
  writeFileSync(oldScript, execFileSync("git", ["-C", repo, "show", "v1.7.3:runtime/agent/update/apply-update.ps1"]));
  ps(["-File", oldScript, "-Root", root, "-Stage", first, "-Tag", "v8.0.0", "-Relaunch", "exe"]);
  await until("relaunch", started);
  ok(result().ok && existsSync(at("runtime/agent/pcremote-agent.exe")) && !existsSync(at("runtime/agent/node_modules")), "v1.7.3 updates itself to the Rust agent");
  ok(existsSync(at("runtime/agent.old/src/index.js")) && existsSync(at("runtime/node.exe")), "and keeps what a way back needs");

  // ---- the next update, from the running agent
  forget();
  const [next] = stage("v8.0.1");
  const zip = path.join(dir, "next.zip");
  ps(["-Command", `Compress-Archive -Path '${next}' -DestinationPath '${zip}' -CompressionLevel Fastest`]);
  const data = readFileSync(zip);
  server = http.createServer((q, r) => {
    const asset = { name: "PCRemote-v8.0.1-windows.zip", size: data.length, browser_download_url: "https://test.invalid/zip" };
    r.end(q.url === "/zip" ? data : JSON.stringify({ tag_name: "v8.0.1", html_url: "https://github.com/rfibyzan/PCRemote/releases/tag/v8.0.1", assets: [asset] }));
  }).listen(18799, "127.0.0.1");
  agent = spawn(at("runtime/agent/pcremote-agent.exe"), [], { cwd: at("runtime/agent"), windowsHide: true, stdio: "ignore", env: { ...env, PCREMOTE_DEV: "1", PCREMOTE_PORT: "18798", PCREMOTE_HOME: root, PCREMOTE_LAUNCHER: "1", PCREMOTE_RELEASES: "http://127.0.0.1:18799" } });
  const gone = new Promise((r) => agent.on("exit", r));
  const post = (p) => fetch(`http://127.0.0.1:18798${p}`, { method: "POST", headers: { "x-pcremote": "1" } }).then((r) => r.json());
  await until("agent", () => fetch("http://127.0.0.1:18798/health").then((r) => r.ok));
  const c = await post("/api/update/check");
  ok(c.ok && c.update.tag === "v8.0.1" && /v8\.0\.1 tersedia/.test(c.text), `finds the release: ${c.text}`);
  ok((await post("/api/update")).ok, "starts the update");
  const texts = new Set();
  const poll = setInterval(() => fetch("http://127.0.0.1:18798/api/update/status").then((r) => r.json()).then((j) => texts.add(j.text), () => {}), 40);
  ok((await gone) === 0, "the agent leaves with code 0");
  clearInterval(poll);
  await until("relaunch", started);
  console.log(`        shown: ${[...texts].filter(Boolean).slice(0, 2).join(" | ")} ... ${[...texts].at(-1)}`);
  ok(result().ok && readFileSync(at("runtime/agent/version.txt"), "utf8") === "v8.0.1", "the Rust agent updates itself");
  ok(!existsSync(at("runtime/node.exe")), "node.exe is cleaned up once nothing needs it");

  // ---- a package without the agent
  forget();
  const [bad] = stage("v8.0.2");
  rmSync(path.join(bad, "runtime/agent/pcremote-agent.exe"));
  ps(["-File", at("runtime/agent/update/apply-update.ps1"), "-Root", root, "-Stage", bad, "-Tag", "v8.0.2", "-Relaunch", "exe"]);
  await until("relaunch", started);
  ok(!result().ok && readFileSync(at("runtime/agent/version.txt"), "utf8") === "v8.0.1" && existsSync(at("runtime/agent/pcremote-agent.exe")), "a broken package changes nothing");
  console.log("all passed");
} catch (e) {
  console.log(`FAIL  ${e.message}`);
  if (existsSync(at("update.log"))) console.log(readFileSync(at("update.log"), "utf8"));
  process.exitCode = 1;
} finally {
  agent?.kill();
  server?.close();
  await wait(500);
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}
