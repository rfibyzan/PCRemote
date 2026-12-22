// node src/statusview.test.js
import assert from "node:assert/strict";
import { diagnoseStream } from "./streamdiag.js";
import { connectView, linkName, statusView, streamHealthLevel, whyView } from "./statusview.js";

const on = { connected: true, status: "connected", link: "wifi", rtt: 42 };
assert.deepEqual(statusView(on), { level: "ok", retrying: false, text: "{ms} ms lewat {link}", vars: { ms: 42, link: "Wi-Fi" } });
assert.equal(statusView({ ...on, rtt: 0 }).vars.ms, 0, "0 ms is a measurement");
assert.equal(statusView({ ...on, rtt: null }).text, "Tersambung lewat {link}");
assert.equal(statusView({ ...on, rtt: null, link: "" }).text, "Tersambung");
assert.match(statusView({ ...on, rtt: 350 }).text, /^Lambat/, "slow is said in words");
assert.match(statusView({ ...on, why: "jaringan lambat" }).text, /^Lambat/);
assert.equal(statusView({ ...on, why: "layar statis" }).level, "ok");
assert.deepEqual([statusView({ connected: false, status: "reconnecting" }).text, statusView({ connected: false, status: "reconnecting" }).retrying], ["Menyambung ulang", true]);
assert.equal(statusView({ connected: false, status: "idle" }).text, "Terputus");
assert.equal(streamHealthLevel(false, "", 10), "off");
assert.equal(linkName("REMOTE"), "internet");
assert.equal(linkName(undefined), "");

// Every reason diagnoseStream can give has its own sentence.
const reasons = [
  diagnoseStream({ target: 20, shown: 5, recv: 5, pc: { same: 15, sent: 5, busy: 0, capMs: 0 } }),
  diagnoseStream({ target: 20, shown: 5, recv: 5, pc: { same: 0, sent: 5, busy: 2, capMs: 0 } }),
  diagnoseStream({ target: 20, shown: 5, recv: 5, pc: { same: 0, sent: 5, busy: 0, capMs: 90 } }),
  diagnoseStream({ target: 20, shown: 5, recv: 15, pc: null }),
];
for (const r of reasons) assert.ok(r && whyView(r).text !== r, `no sentence for "${r}"`);
assert.equal(whyView(reasons[2]).vars.ms, "90");
assert.equal(whyView(""), null);
const at = (status, busy, stage) => connectView({ status, stage, pcName: "KANTOR" }, busy);
assert.equal(at("idle").level, "idle");
assert.equal(at("idle", true).level, "busy");
assert.equal(at("idle", false, "failed").level, "error", "a search that found nothing is an error, not idle");
assert.equal(at("reconnecting").text, "Menyambung ulang ke {name}");
for (const s of ["kicked", "stopped", "blocked", "rejected", "failed", "unreachable"]) assert.ok(at(s).text, "no sentence for " + s);
assert.equal(connectView({ status: "connecting" }).vars.name, "PC");
console.log("statusview ok");
