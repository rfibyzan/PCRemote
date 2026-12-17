// node src/tunnelpool_test.js — two quick tunnels (tunnel cadangan), no cloudflared needed.
import assert from "node:assert/strict";
import { createTunnelPool } from "./tunnelpool.js";
import { TUNNEL_WARMUP_MS } from "./keepalive.js";

function setup() {
  let t = 1_000_000;
  const sups = [];
  const up = new Map(); // url -> answers /health
  const changes = [];
  const pool = createTunnelPool({
    count: 2,
    supervise: (onUrl) => {
      const sup = { onUrl, restarts: 0, running: () => true, hung: () => false, restart() { this.restarts += 1; }, stop() {} };
      sups.push(sup);
      return sup;
    },
    probe: async (url) => Boolean(up.get(url)),
    now: () => t,
    log: () => {},
    onChange: (snap) => changes.push(snap),
  });
  return { pool, sups, up, changes, advance: (ms) => (t += ms) };
}

{
  const { pool, sups } = setup();
  assert.equal(sups.length, 2, "two cloudflared supervisors");
  assert.deepEqual(pool.snapshot(), { tunnels: [], reachable: false });
}

{
  const { pool, sups, up, changes, advance } = setup();
  sups[0].onUrl("wss://a.trycloudflare.com");
  sups[1].onUrl("wss://b.trycloudflare.com");
  assert.deepEqual(pool.snapshot(), { tunnels: ["wss://a.trycloudflare.com", "wss://b.trycloudflare.com"], reachable: false }, "addresses before Cloudflare answers");
  assert.equal(changes.length, 2, "each new address is announced");

  up.set("wss://b.trycloudflare.com", true);
  await pool.check();
  assert.equal(pool.snapshot().reachable, false, "no probe in the first 20 s");

  advance(21_000);
  await pool.check();
  assert.deepEqual(pool.snapshot(), { tunnels: ["wss://b.trycloudflare.com", "wss://a.trycloudflare.com"], reachable: true }, "the one that answers goes first");
}

{
  const { pool, sups, up, advance } = setup();
  sups[0].onUrl("wss://a.trycloudflare.com");
  advance(21_000);
  for (let i = 0; i < 5; i += 1) await pool.check();
  assert.equal(sups[0].restarts, 0, "a new tunnel keeps its name while Cloudflare catches up");
  advance(TUNNEL_WARMUP_MS);
  for (let i = 0; i < 3; i += 1) await pool.check();
  assert.equal(sups[0].restarts, 1, "replaced after the warm-up");

  sups[1].onUrl("wss://b.trycloudflare.com");
  up.set("wss://b.trycloudflare.com", true);
  advance(21_000);
  await pool.check();
  up.set("wss://b.trycloudflare.com", false);
  for (let i = 0; i < 3; i += 1) await pool.check();
  assert.equal(sups[1].restarts, 1, "a tunnel that worked and died is replaced fast");
  assert.equal(pool.snapshot().reachable, false);
}

{
  const { pool, sups } = setup();
  sups[0].onUrl("wss://a.trycloudflare.com");
  sups[0].onUrl("");
  assert.deepEqual(pool.snapshot().tunnels, [], "cloudflared exit drops the address");
  pool.restartAll();
  assert.equal(sups[0].restarts + sups[1].restarts, 2, "wake from sleep restarts both");
}

console.log("tunnelpool: ok");
