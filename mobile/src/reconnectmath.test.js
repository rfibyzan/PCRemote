import assert from "node:assert/strict";
import { AUTH_TIMEOUT_MS, announceTunnels, backoffDelay, lanCandidates, linkForUrl, openTimeoutFor, shouldRediscover, tailscaleCandidates } from "./reconnectmath.js";

let n = 0;
const t = (name, fn) => {
  fn();
  n += 1;
};
t("open timeout shorter for LAN than tunnel", () => {
  assert.equal(openTimeoutFor("wifi"), 4000);
  assert.equal(openTimeoutFor("usb"), 4000);
  assert.equal(openTimeoutFor("remote"), 10000);
  assert.ok(openTimeoutFor("wifi") < AUTH_TIMEOUT_MS);
});
t("backoff grows and caps", () => {
  assert.equal(backoffDelay(1), 1500);
  assert.equal(backoffDelay(2), 2250);
  assert.equal(backoffDelay(50), 15000);
  assert.equal(backoffDelay(0), 1500);
});
t("dead address rediscovers at once", () => {
  assert.equal(shouldRediscover({ tries: 1, reason: "unreachable", hasCode: true }), true);
  assert.equal(shouldRediscover({ tries: 1, reason: "open-failed", hasCode: true }), true);
});
t("other drops rediscover every 3rd try", () => {
  assert.equal(shouldRediscover({ tries: 1, reason: "code=1006", hasCode: true }), false);
  assert.equal(shouldRediscover({ tries: 2, reason: "auth-timeout", hasCode: true }), false);
  assert.equal(shouldRediscover({ tries: 3, reason: "auth-timeout", hasCode: true }), true);
});
t("no code never rediscovers", () => {
  assert.equal(shouldRediscover({ tries: 3, reason: "unreachable", hasCode: false }), false);
});
t("lan candidates from hello + saved private hosts", () => {
  const c = lanCandidates({
    hello: { lan: ["192.168.100.7", "8.8.8.8", "10.0.0.5"], port: 18766 },
    lastHosts: ["https://abc.trycloudflare.com", "http://192.168.100.7:18766", "http://172.20.1.2:18765"],
    defaultPort: 18765,
  });
  assert.deepEqual(c, ["http://192.168.100.7:18766", "http://10.0.0.5:18766", "http://172.20.1.2:18765"]);
});
t("old agent without lan in hello uses saved hosts only", () => {
  assert.deepEqual(lanCandidates({ hello: { name: "PC" }, lastHosts: ["http://192.168.1.2:18765"], defaultPort: 18765 }), ["http://192.168.1.2:18765"]);
  assert.deepEqual(lanCandidates({ hello: null, lastHosts: [], defaultPort: 18765 }), []);
});
t("tailscale gets the tunnel open timeout", () => {
  assert.equal(openTimeoutFor("tailscale"), 10000);
});
t("link from the address", () => {
  assert.equal(linkForUrl("wss://abc.trycloudflare.com"), "remote");
  assert.equal(linkForUrl("ws://100.86.24.66:18765"), "tailscale");
  assert.equal(linkForUrl("ws://100.128.0.1:18765"), "wifi", "outside 100.64.0.0/10");
  assert.equal(linkForUrl("ws://192.168.100.7:18765"), "wifi");
  assert.equal(linkForUrl("ws://127.0.0.1:18765"), "usb");
});
t("lan candidates never include tailscale", () => {
  const c = lanCandidates({ hello: { lan: ["100.86.24.66", "192.168.100.7"], port: 18765 }, lastHosts: [], defaultPort: 18765 });
  assert.deepEqual(c, ["http://192.168.100.7:18765"]);
});
t("tailscale candidates from hello and saved hosts", () => {
  const c = tailscaleCandidates({
    hello: { lan: ["100.86.24.66", "192.168.100.7"], port: 18766 },
    lastHosts: ["http://100.86.24.66:18766", "http://100.70.0.1:18765", "https://abc.trycloudflare.com"],
    defaultPort: 18765,
  });
  assert.deepEqual(c, ["http://100.86.24.66:18766", "http://100.70.0.1:18765"]);
});
t("announce lists every tunnel, old agents one", () => {
  assert.deepEqual(announceTunnels({ tunnel: "wss://a.x", tunnels: ["wss://b.x", "wss://a.x", "nope", ""] }), ["wss://b.x", "wss://a.x"]);
  assert.deepEqual(announceTunnels({ tunnel: "wss://a.x" }), ["wss://a.x"]);
  assert.deepEqual(announceTunnels({ tunnel: "" }), []);
  assert.deepEqual(announceTunnels(null), []);
});
console.log(`reconnectmath: ${n} tests ok`);

// ---- tabsStay: do the tabs stay on screen while the link is down? ----
{
  const { tabsStay } = await import("./reconnectmath.js");
  const live = { connected: false, hasCode: true, wasConnected: true };
  assert.equal(tabsStay({ ...live, connected: true, status: "connected" }), true);
  for (const status of ["connected", "connecting", "reconnecting", "unreachable"]) {
    assert.equal(tabsStay({ ...live, status }), true, `${status}: retrying by itself, tabs stay`);
  }
  for (const status of ["kicked", "blocked", "rejected", "stopped", "idle"]) {
    assert.equal(tabsStay({ ...live, status }), false, `${status}: the user has to act`);
  }
  assert.equal(tabsStay({ ...live, status: "reconnecting", hasCode: false }), false, "logged out");
  assert.equal(tabsStay({ ...live, status: "connecting", wasConnected: false }), false, "app start goes through Connect");
}
