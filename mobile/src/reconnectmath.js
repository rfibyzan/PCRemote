/**
 * Pure reconnect decisions (no React Native imports, testable in node).
 *
 * Two separate waits: the socket must OPEN within openTimeoutFor(link),
 * then the PC must answer auth within AUTH_TIMEOUT_MS. A socket that never
 * opens means "this address is unreachable" (phone left the home Wi-Fi,
 * PC asleep, tunnel restarted) — never "wrong code".
 */
export const AUTH_TIMEOUT_MS = 8000;
export const MAX_DELAY_MS = 15000;

/** LAN answers in milliseconds when reachable; a tunnel needs a TLS
 * handshake through Cloudflare, so it gets longer. */
export function openTimeoutFor(link) {
  if (link === "remote" || link === "tailscale") return 10000;
  return 4000; // wifi / usb
}

/** Backoff: 1.5 s, 2.25 s, … capped at 15 s. */
export function backoffDelay(tries) {
  const n = Math.max(1, Number(tries) || 1);
  return Math.min(MAX_DELAY_MS, Math.round(1500 * Math.pow(1.5, Math.min(n - 1, 8))));
}

/** Search for the PC again (saved hosts → ntfy announce → LAN → tunnel)
 * instead of retrying the same URL? Yes when the address itself is dead
 * (socket never opened), and every 3rd try as a safety net. */
export function shouldRediscover({ tries, reason, hasCode }) {
  if (!hasCode) return false;
  if (reason === "unreachable" || reason === "open-failed") return true;
  return Number(tries) % 3 === 0;
}

/** How often a tunnel session looks for the PC on the home Wi-Fi. */
export const LAN_WATCH_MS = 30000;

/** Back in the app: how long the PC gets to answer one ping before the
 * socket counts as dead (Android gives no close event for a socket that
 * died while the app was away). A tunnel on mobile data wakes up slower. */
export function probeTimeoutFor(link) {
  return link === "remote" || link === "tailscale" ? 5000 : 2500;
}

/** States in which the app is getting the link back by itself. "connected"
 * is the moment between the socket closing and the retry being announced. */
const RETRYING = new Set(["connected", "connecting", "reconnecting", "unreachable"]);

/** Do the tabs stay on screen? A dropped link must not tear them down: the
 * chosen tab, the viewer and half-typed text would be lost on every short
 * drop. Only a stop that needs the user (kicked, wrong code, logged out)
 * goes back to the Connect screen. */
export function tabsStay({ connected, status, hasCode, wasConnected }) {
  if (connected) return true;
  return Boolean(wasConnected && hasCode && RETRYING.has(status));
}

const PRIVATE_V4 = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/;
/** Tailscale hands out addresses in 100.64.0.0/10. */
const TAILSCALE_V4 = /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./;

/** Which path a ws:// or wss:// address takes. */
export function linkForUrl(wsUrl) {
  const u = String(wsUrl || "");
  if (/trycloudflare|ngrok|cfargotunnel|\.pages\.dev/i.test(u)) return "remote";
  if (/^wss:\/\//i.test(u)) return "remote";
  if (/^ws:\/\/127\.|^ws:\/\/localhost/i.test(u)) return "usb";
  if (TAILSCALE_V4.test(u.replace(/^ws:\/\//i, ""))) return "tailscale";
  return "wifi";
}

/** Tunnel addresses from an announce: every one (agent ≥ 1.7.0), else the single one. */
export function announceTunnels(ann) {
  const list = Array.isArray(ann?.tunnels) && ann.tunnels.length ? ann.tunnels : [ann?.tunnel];
  return [...new Set(list.filter((u) => /^wss:\/\//i.test(String(u || ""))))];
}

/** LAN addresses worth probing while on the tunnel: the PC's own list
 * from hello (agent ≥ 1.3), plus remembered private-ip hosts. Returns
 * http bases, unique, at most 6. */
export function lanCandidates({ hello, lastHosts, defaultPort }) {
  return candidatesMatching(PRIVATE_V4, { hello, lastHosts, defaultPort });
}

/** The PC's Tailscale addresses (hello + remembered hosts), probed when
 * the home Wi-Fi does not answer. Same shape as lanCandidates. */
export function tailscaleCandidates({ hello, lastHosts, defaultPort }) {
  return candidatesMatching(TAILSCALE_V4, { hello, lastHosts, defaultPort });
}

function candidatesMatching(re, { hello, lastHosts, defaultPort }) {
  const out = [];
  const add = (h) => {
    if (h && !out.includes(h)) out.push(h);
  };
  const port = Number(hello?.port) || defaultPort;
  for (const ip of Array.isArray(hello?.lan) ? hello.lan : []) {
    const clean = String(ip).trim();
    if (re.test(clean)) add(`http://${clean.includes(":") ? clean : `${clean}:${port}`}`);
  }
  for (const h of Array.isArray(lastHosts) ? lastHosts : []) {
    const m = /^http:\/\/([^/]+)$/.exec(String(h).replace(/\/$/, ""));
    if (m && re.test(m[1])) add(`http://${m[1]}`);
  }
  return out.slice(0, 6);
}
