import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { qrMatrix, dashboardJson } from "./dashjson.js";

// qrMatrix
assert.equal(qrMatrix(null, "x"), null);
let seen = null;
const fakeQR = {
  create: (text, opts) => {
    seen = { text, opts };
    return { modules: { size: 3, data: Uint8Array.of(1, 0, 1, 0, 1, 0, 1, 1, 0) } };
  },
};
assert.equal(qrMatrix(fakeQR, ""), null);
assert.deepEqual(qrMatrix(fakeQR, "hi"), { size: 3, modules: "101010110" });
assert.equal(seen.text, "hi");
assert.deepEqual(seen.opts, { errorCorrectionLevel: "M" });

let QR = null;
try {
  QR = (await import("qrcode")).default;
} catch {
  console.log("qrcode not installed, skipping real QR check");
}
if (QR) {
  const m = qrMatrix(QR, "pcremote://pair?c=ABCD");
  assert.equal(m.modules.length, m.size * m.size);
  assert.match(m.modules, /^[01]+$/);
}

// dashboardJson
const now = 1_000_000_000;
const api = { name: "PC", phones: [{ id: 1 }], recent: [], log: ["a"], lan: ["192.168.1.5", "10.0.0.2"], internet: true, autostart: false, now };
const base = {
  api,
  code: { display: "K7Q2 9XMD", raw: "K7Q29XMD" },
  lan: api.lan,
  monitors: [{}, {}],
  version: "v1.6.10",
  checkText: "ok",
  update: null,
  updateResult: null,
  now,
  restartSupported: true,
  qr: { size: 1, modules: "1" },
};
const out = dashboardJson(base);
for (const k of Object.keys(api)) assert.deepEqual(out[k], api[k], k);
assert.equal(out.code, "K7Q2 9XMD");
assert.equal(out.codeRaw, "K7Q29XMD");
assert.deepEqual(out.qr, { size: 1, modules: "1" });
assert.equal(out.ip, "192.168.1.5");
assert.equal(out.monitors, 2);
assert.equal(out.version, "v1.6.10");
assert.equal(out.checkText, "ok");
assert.equal(out.restartSupported, true);
assert.equal(out.update, null);
assert.equal(out.updateResult, null);
assert.equal(out.credit.url, "https://github.com/rfibyzan/PCRemote");
assert.equal(out.credit.text, "PCRemote di GitHub");

assert.deepEqual(
  dashboardJson({ ...base, update: { tag: "v1.7.0", url: "u", asset: { size: 25165824 } } }).update,
  { tag: "v1.7.0", url: "u", size: 25165824 },
);
assert.deepEqual(dashboardJson({ ...base, update: { tag: "v1.7.0", url: "u" } }).update, { tag: "v1.7.0", url: "u", size: 0 });

const at = now - 1000;
assert.deepEqual(dashboardJson({ ...base, updateResult: { ok: true, tag: "v1.7.0", at } }).updateResult, { ok: true, tag: "v1.7.0", at });
assert.equal(dashboardJson({ ...base, updateResult: { ok: true, tag: "v1.7.0", at: now - 700000 } }).updateResult, null);

const empty = dashboardJson({ ...base, lan: [], version: "", qr: null });
assert.equal(empty.ip, "");
assert.equal(empty.version, "");
assert.equal(empty.qr, null);

// route must sit behind the local-only guard
const src = readFileSync(new URL("./index.js", import.meta.url), "utf8");
const route = src.indexOf('url === "/api/dashboard"');
assert.ok(route > 0, "route missing");
assert.ok(route > src.indexOf("if (!isLocalRequest(req))"), "route must be after isLocalRequest guard");

console.log("dashjson_test ok");
