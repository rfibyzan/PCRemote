import { createHeldState, subtractHeld } from "./heldstate.js";
let fail = 0;
const eq = (a, b, m) => { if (JSON.stringify(a) !== JSON.stringify(b)) { fail++; console.log("FAIL", m, JSON.stringify(a)); } else console.log("PASS", m); };
const plan = (h) => h.releasePlan();

{
  const h = createHeldState();
  eq(plan(h), { keys: [], buttons: [] }, "starts empty");
  h.note({ t: "combo", keys: ["alt", "tab"], hold: true });
  eq(plan(h).keys, ["alt"], "alt+tab hold keeps alt");
  h.note({ t: "combo", keys: ["alt", "shift", "tab"], hold: true });
  eq(plan(h).keys, ["alt", "shift"], "alt+shift+tab hold adds shift");
  h.note({ t: "combo", keys: ["shift"], release: true });
  eq(plan(h).keys, ["alt"], "shift release");
  h.note({ t: "combo", keys: ["alt", "shift", "tab"], release: true });
  eq(plan(h).keys, [], "full release");
}
{
  const h = createHeldState();
  h.note({ t: "combo", keys: ["ALT", "Tab"], hold: true });
  h.note({ t: "combo", keys: ["alt", "f4"] });
  eq(plan(h).keys, [], "a one-shot combo with alt lets alt up (case-insensitive)");
  h.note({ t: "combo", keys: ["win", "tab"] });
  eq(plan(h).keys, [], "one-shot combo holds nothing");
  h.note({ t: "combo", keys: [], hold: true });
  h.note({ t: "combo", hold: true });
  eq(plan(h).keys, [], "empty / missing keys ignored");
}
{
  const h = createHeldState();
  h.note({ t: "click", btn: "left", down: true, up: false });
  eq(plan(h).buttons, ["left"], "click down holds");
  h.note({ t: "click", btn: "right", down: true, up: true });
  eq(plan(h).buttons, ["left"], "full click holds nothing");
  h.note({ t: "click", btn: "left", down: false, up: true });
  eq(plan(h).buttons, [], "click up releases");
  h.note({ t: "click", down: true, up: false });
  eq(plan(h).buttons, ["left"], "btn defaults to left");
  h.note({ t: "click", btn: "left" });
  eq(plan(h).buttons, [], "a full click ends with up");
  h.note({ t: "drag", phase: "start", btn: "middle", x: 0, y: 0 });
  eq(plan(h).buttons, ["middle"], "drag start holds");
  h.note({ t: "drag", phase: "move", btn: "middle", x: 0, y: 0 });
  eq(plan(h).buttons, ["middle"], "drag move keeps");
  h.note({ t: "drag", phase: "end", btn: "middle", x: 0, y: 0 });
  eq(plan(h).buttons, [], "drag end releases");
}
{
  const h = createHeldState();
  h.note({ t: "click", btn: "left", down: true, up: false });
  h.note({ t: "combo", keys: ["alt", "tab"], hold: true });
  for (const m of [null, undefined, 5, { t: "move", dx: 1, dy: 1 }, { t: "key", key: "a" }, { t: "zoom", dy: 120 }]) h.note(m);
  eq(plan(h), { keys: ["alt"], buttons: ["left"] }, "other messages change nothing");
  h.clear();
  eq(plan(h), { keys: [], buttons: [] }, "clear");
}

// subtractHeld: a stale socket's release skips what another live socket holds
{
  const own = { keys: ["alt", "shift"], buttons: ["left", "right"] };
  eq(subtractHeld(own, []), own, "no other socket: release everything");
  eq(subtractHeld(own), own, "otherPlans defaults to none");
  eq(subtractHeld(own, [{ keys: ["ALT"], buttons: ["left"] }]), { keys: ["shift"], buttons: ["right"] }, "keys/buttons held elsewhere stay down (case-insensitive)");
  eq(subtractHeld(own, [{ keys: [], buttons: ["right"] }, { keys: ["shift"], buttons: [] }]), { keys: ["alt"], buttons: ["left"] }, "union of several other sockets");
  eq(subtractHeld(own, [{ keys: ["alt", "shift"], buttons: ["left", "right"] }]), { keys: [], buttons: [] }, "all held elsewhere: release nothing");
  eq(subtractHeld({ keys: [], buttons: [] }, [{ keys: ["alt"], buttons: ["left"] }]), { keys: [], buttons: [] }, "empty own plan");
  eq(subtractHeld(null, [null, {}]), { keys: [], buttons: [] }, "tolerates missing plans");
  eq(own, { keys: ["alt", "shift"], buttons: ["left", "right"] }, "does not mutate its input");
  // a stale socket and its successor, as tracked by createHeldState
  const stale = createHeldState(), fresh = createHeldState();
  stale.note({ t: "click", btn: "left", down: true, up: false });
  stale.note({ t: "combo", keys: ["alt", "tab"], hold: true });
  fresh.note({ t: "click", btn: "left", down: true, up: false });
  eq(subtractHeld(stale.releasePlan(), [fresh.releasePlan()]), { keys: ["alt"], buttons: [] }, "new socket's held button survives the old one's release");
}

{
  // Type tab: a tapped modifier is a key that only goes down.
  const h = createHeldState();
  h.note({ t: "key", key: "Ctrl", down: true });
  h.note({ t: "key", key: "win", down: true });
  h.note({ t: "key", key: "a" });
  eq(h.releasePlan().keys, ["ctrl", "win"], "a key sent down only is held");
  h.note({ t: "key", key: "win", up: true });
  h.note({ t: "combo", keys: ["ctrl"], release: true });
  eq(h.releasePlan().keys, [], "and let go by key up or a combo release");
}

// Wiring: index.js notes each input message and releases on close.
const src = (await import("node:fs")).readFileSync(new URL("./index.js", import.meta.url), "utf8");
eq(src.includes('import { createHeldState, subtractHeld } from "./heldstate.js";'), true, "index.js imports createHeldState and subtractHeld");
eq(/ws\.held\.note\(msg\)/.test(src), true, "index.js notes messages");
eq(/releaseHeld\(ws\)/.test(src), true, "index.js releases on close");
eq(/subtractHeld\(own, others\)/.test(src), true, "releaseHeld skips what other live sockets hold");
eq(/features: \[[^\]]*"zoom"[^\]]*"held"/.test(src), true, "hello advertises zoom and held");
eq(/features: \[[^\]]*"keys"/.test(src), true, "hello advertises the extra keys");

if (fail) { console.log(fail, "heldstate tests failed"); process.exit(1); }
console.log("heldstate tests passed");
