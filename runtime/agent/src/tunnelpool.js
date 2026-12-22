import { orderTunnels, tunnelUnhealthy } from "./keepalive.js";

/** Grace after a new address before /health is checked at all. */
const FIRST_PROBE_MS = 20_000;

/**
 * Two quick tunnels at once (tunnel cadangan). When one dies the phone moves
 * to the other, which already waited out Cloudflare, while the dead one is
 * replaced in the background.
 *
 * supervise(onUrl) starts one cloudflared and returns { restart, running,
 * hung, stop }; probe(url) resolves true when /health answers from the
 * internet. onChange({ tunnels, reachable }) runs when either changes.
 */
export function createTunnelPool({ count = 2, supervise, probe, onChange = () => {}, now = Date.now, log = console.log }) {
  let last = { tunnels: [], reachable: false };

  const snapshot = () => ({ tunnels: orderTunnels(slots), reachable: slots.some((s) => s.lastOk) });

  function sync() {
    const next = snapshot();
    if (next.tunnels.join(",") === last.tunnels.join(",") && next.reachable === last.reachable) return;
    if (next.reachable !== last.reachable) log(next.reachable ? "Internet: reachable from outside" : "Internet: not reachable");
    last = next;
    onChange(next);
  }

  const slots = Array.from({ length: count }, (_, i) => ({ n: i + 1, url: "", readyAt: 0, everOk: false, lastOk: false, fails: 0, sup: null }));
  for (const slot of slots) {
    slot.sup = supervise((url) => {
      const next = url || "";
      if (next === slot.url) return;
      Object.assign(slot, { url: next, readyAt: next ? now() : 0, everOk: false, lastOk: false, fails: 0 });
      log(next ? `Tunnel ${slot.n}: address ready, waiting for Cloudflare` : `Tunnel ${slot.n}: down`);
      sync();
    });
  }

  async function checkSlot(slot) {
    if (slot.url && now() - slot.readyAt > FIRST_PROBE_MS) {
      const probed = slot.url;
      const ok = await probe(probed);
      if (probed !== slot.url) return; // replaced while the probe ran
      slot.lastOk = ok;
      if (ok) {
        slot.everOk = true;
        slot.fails = 0;
        return;
      }
      slot.fails += 1;
      if (tunnelUnhealthy({ fails: slot.fails, everOk: slot.everOk, ageMs: now() - slot.readyAt })) {
        log(`Tunnel ${slot.n}: health check failed; restarting cloudflared`);
        slot.fails = 0;
        slot.sup.restart();
      }
    } else if (!slot.url && (!slot.sup.running() || slot.sup.hung())) {
      if (slot.sup.hung()) log(`Tunnel ${slot.n}: cloudflared produced no URL; restarting`);
      slot.sup.restart();
    }
  }

  return {
    snapshot,
    async check() {
      await Promise.all(slots.map(checkSlot));
      sync();
    },
    restartAll() {
      for (const slot of slots) {
        slot.fails = 0;
        slot.sup.restart();
      }
    },
    stopAll() {
      for (const slot of slots) slot.sup.stop();
    },
  };
}
