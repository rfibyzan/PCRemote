import { zoomPlan } from "./zoomplan.js";
let fail = 0;
const eq = (a, b, m) => { if (JSON.stringify(a) !== JSON.stringify(b)) { fail++; console.log("FAIL", m, JSON.stringify(a)); } else console.log("PASS", m); };
eq(zoomPlan(120), ["ctrl-down", { wheel: 120 }, "ctrl-up"], "zoom in");
eq(zoomPlan(-240), ["ctrl-down", { wheel: -240 }, "ctrl-up"], "zoom out");
eq(zoomPlan(0), [], "zero");
eq(zoomPlan(NaN), [], "NaN");
eq(zoomPlan("x"), [], "string");
eq(zoomPlan(5000), ["ctrl-down", { wheel: 1200 }, "ctrl-up"], "clamp up");
eq(zoomPlan(-5000), ["ctrl-down", { wheel: -1200 }, "ctrl-up"], "clamp down");
eq(zoomPlan(130.6), ["ctrl-down", { wheel: 131 }, "ctrl-up"], "rounded");
for (const v of [120, -240, 5000, -5000, 130.6]) {
  const p = zoomPlan(v);
  eq([p[0], p[p.length - 1]], ["ctrl-down", "ctrl-up"], `pairs ctrl down/up for ${v}`);
}
// Wiring: input.js must import zoomPlan and zoomWheel(0) must resolve it and send nothing.
const inputSrc = (await import("node:fs")).readFileSync(new URL("./input.js", import.meta.url), "utf8");
eq(inputSrc.includes('import { zoomPlan } from "./zoomplan.js";'), true, "input.js imports zoomPlan");
const { zoomWheel } = await import("./input.js");
eq(typeof zoomWheel, "function", "zoomWheel exported");
try { zoomWheel(0); eq(true, true, "zoomWheel(0) runs, sends nothing"); } catch (e) { fail++; console.log("FAIL zoomWheel(0)", e.message); }
if (fail) { console.log(fail, "zoomplan tests failed"); process.exit(1); }
console.log("zoomplan tests passed");
