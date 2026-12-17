export function wokeFromSleep(lastBeat, now, maxGapMs = 90_000) {
  return Number(now) - Number(lastBeat) > maxGapMs;
}

export function tunnelBackoffMs(prev = 2000) {
  return Math.min(60_000, Math.max(2000, prev * 2));
}

/** How long a new tunnel may stay unreachable before it is replaced. Its
 * trycloudflare.com name can take minutes to appear in DNS (seen 2026-12-18);
 * a restart makes a new name, which starts that wait from zero. */
export const TUNNEL_WARMUP_MS = 15 * 60_000;

/** Replace the tunnel? Three misses in a row, but one that never answered
 * yet gets the whole warm-up first. */
export function tunnelUnhealthy({ fails, everOk, ageMs }) {
  if (fails < 3) return false;
  return everOk || ageMs >= TUNNEL_WARMUP_MS;
}

/** Every tunnel address for the phone, the ones that answered last first. */
export function orderTunnels(slots) {
  const withUrl = (slots || []).filter((s) => s && s.url);
  return [...withUrl.filter((s) => s.lastOk), ...withUrl.filter((s) => !s.lastOk)].map((s) => s.url);
}

export async function probeTunnel(wssUrl, timeoutMs = 8000) {
  const httpsUrl = String(wssUrl || "").replace(/^wss:/i, "https:").replace(/\/$/, "");
  if (!httpsUrl.startsWith("https://")) return false;
  try {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    const res = await fetch(`${httpsUrl}/health`, { signal: ac.signal });
    clearTimeout(timer);
    if (!res.ok) return false;
    const json = await res.json();
    return Boolean(json?.ok);
  } catch {
    return false;
  }
}
