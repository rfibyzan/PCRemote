/**
 * Single shared connection to the PC agent. All modes (Game/Pad/Q/Type/
 * Webcam/Win) share ONE WebSocket — switching modes only changes
 * subscriptions (screen on/off, quality, cam), never the socket.
 *
 * Stages (for detailed UI, not just "reconnecting"):
 * idle → checking-saved → polling-announce → probing-candidate →
 * ws-connecting → auth → connected | failed(reason)
 * Reconnects show attempt count + next delay + last error.
 */
import * as SecureStore from "expo-secure-store";
import React from "react";
import { AppState } from "react-native";
import { createConnLog, formatLog } from "./connlog";
import { tr } from "./i18n";
import { linkName } from "./statusview";
import { getDeviceInfo } from "./deviceinfo";
import { newestAnnounce, parseRecent, removeRecent, upsertRecent } from "./recent";
import {
  AUTH_TIMEOUT_MS,
  LAN_WATCH_MS,
  announceTunnels,
  backoffDelay,
  lanCandidates,
  linkForUrl,
  openTimeoutFor,
  probeTimeoutFor,
  shouldRediscover,
  tabsStay,
  tailscaleCandidates,
} from "./reconnectmath";
import { parseVideoPacket } from "./videoproto";
import { isAudioPacket, parseAudioPacket } from "./audioproto";
import { RTT_PROBE_MS, rttFromPong, smoothRtt } from "./latency";
import {
  DEFAULT_PORT,
  NTFY_HOSTS,
  NTFY_PREFIX,
  STORE_HOSTS,
  STORE_LOCK,
  decryptAnnounce,
  keyForCode,
  msg,
  normalizeCode,
  parseBinaryFrame,
  roomIdForCode,
} from "./protocol";

const listeners = new Set();
const STORE_RECENT = "pcremote.recent";

/** Every connect step, timestamped (see connlog.js). */
export const connLog = createConnLog(200);
function log(text, level = "info") {
  connLog.add(text, level);
}
const STATUS_LEVEL = { failed: "error", unreachable: "error", rejected: "error", blocked: "error", kicked: "warn", reconnecting: "warn", connected: "ok" };

function emit(event) {
  for (const fn of [...listeners]) {
    try {
      fn(event);
    } catch {
      // one bad listener must not break the socket loop
    }
  }
}

export function addListener(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

const MAX_RETRIES = 10;

const state = {
  ws: null,
  url: "",
  code: "",
  hello: null,
  connected: false,
  status: "idle",
  detail: "",
  stage: "idle",
  link: "",
  lastError: "",
  attempts: 0,
  wantScreen: false,
  screenHandler: null,
  videoHandler: null, // H.264 / HEVC "PV" access units (src/video.js)
  lastHosts: [],
  recent: [],
  device: null,
  kicked: false,
  _pingTimer: null,
  _pongTimer: null,
  _manualClose: false,
  _findGen: 0,
  _connectGen: 0,
  _lastPongAt: 0,
  _pongMiss: 0,
  _away: false, // app in the background: no pictures wanted
  _probeAt: 0,
  _probeTimer: null,
  // Latency (latency.js): send times of unanswered pings + smoothed ms.
  _pingQueue: [],
  _rttTimer: null,
  rtt: null,
};

async function loadStore() {
  try {
    state.code = normalizeCode((await SecureStore.getItemAsync(STORE_LOCK)) || "");
  } catch {
    state.code = "";
  }
  try {
    state.lastHosts = JSON.parse((await SecureStore.getItemAsync(STORE_HOSTS)) || "[]");
    if (!Array.isArray(state.lastHosts)) state.lastHosts = [];
  } catch {
    state.lastHosts = [];
  }
  try {
    state.recent = parseRecent(await SecureStore.getItemAsync(STORE_RECENT));
  } catch {
    state.recent = [];
  }
  if (!state.device) {
    try {
      state.device = await getDeviceInfo();
    } catch {
      state.device = null;
    }
  }
}

async function saveRecent() {
  try {
    await SecureStore.setItemAsync(STORE_RECENT, JSON.stringify(state.recent));
  } catch {
    // best-effort
  }
  emit({ t: "recent", recent: [...state.recent] });
}

async function saveHosts() {
  try {
    await SecureStore.setItemAsync(STORE_HOSTS, JSON.stringify(state.lastHosts));
  } catch {
    // best-effort
  }
}

export function getRecent() {
  return [...state.recent];
}

/** Forget one PC from the recent list (and log out if it is the current one). */
export async function forgetRecent(code) {
  state.recent = removeRecent(state.recent, code);
  await saveRecent();
  if (code === state.code) await clearPairing();
}

/** Text for "Copy log": device + current status + every step. */
export function connLogText() {
  const d = state.device;
  const head = [
    `PCRemote log ${new Date().toISOString()}`,
    d ? `HP: ${d.name} (${d.os}, app ${d.app || "?"})` : "",
    `Status: ${state.status} · ${state.stage}${state.link ? ` · ${state.link}` : ""}${state.url ? ` · ${shortHost(state.url)}` : ""}`,
    state.lastError ? `Error terakhir: ${state.lastError}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  return formatLog(connLog.list(), head);
}

async function rememberHost(wsUrl) {
  const http = String(wsUrl).replace(/^ws/, "http");
  state.lastHosts = [http, ...state.lastHosts.filter((h) => h !== http)].slice(0, 6);
  try {
    await SecureStore.setItemAsync(STORE_HOSTS, JSON.stringify(state.lastHosts));
  } catch {
    // pairing memory is best-effort
  }
}

export async function setLockCode(code) {
  const next = normalizeCode(code);
  if (next && next !== state.code) {
    // Another PC: its own remembered hosts, never the previous PC's (those
    // answer /health fine and then reject the code).
    const known = state.recent.find((r) => r.code === next);
    state.lastHosts = known?.hosts ? [...known.hosts] : [];
    await saveHosts();
  }
  state.code = next;
  try {
    if (state.code) await SecureStore.setItemAsync(STORE_LOCK, state.code);
    else await SecureStore.deleteItemAsync(STORE_LOCK);
  } catch {
    // pairing memory is best-effort
  }
  emit({ t: "code", code: state.code });
}

export async function clearPairing() {
  try {
    await SecureStore.deleteItemAsync(STORE_LOCK);
  } catch {
    // ignore
  }
  try {
    await SecureStore.deleteItemAsync(STORE_HOSTS);
  } catch {
    // ignore
  }
  state.code = "";
  state.lastHosts = [];
  state.hello = null;
  disconnect();
  log(tr("Keluar dari PC, kodenya dihapus dari HP ini."), "warn");
  emit({ t: "code", code: "" });
}

export function getStatus() {
  return {
    connected: state.connected,
    status: state.status,
    detail: state.detail,
    stage: state.stage,
    link: state.link,
    lastError: state.lastError,
    attempts: state.attempts,
    url: state.url,
    code: state.code,
    hello: state.hello,
    hosts: [...state.lastHosts],
    kicked: state.kicked,
    pcName: state.hello?.name || state.recent.find((r) => r.code === state.code)?.name || "",
    device: state.device,
  };
}

function setStatus(status, detail = "", stage = "") {
  state.status = status;
  if (detail !== undefined) state.detail = detail;
  if (stage) state.stage = stage;
  if (detail) log(detail, STATUS_LEVEL[status] || "info");
  emit({ t: "status", ...getStatus() });
}

function setProgress(stage, message) {
  state.stage = stage;
  state.detail = message;
  log(message, stage === "failed" ? "error" : "info");
  emit({ t: "progress", ...getStatus() });
}

export function send(obj) {
  if (state.ws && state.connected) {
    try {
      state.ws.send(JSON.stringify(obj));
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

/** Subscribe to screen JPEG frames. Only one screen consumer at a time. */
export function setScreenHandler(fn) {
  state.screenHandler = fn || null;
  if (state.ws && state.connected) send(msg.screen(Boolean(state.screenHandler) && !state._away));
}

/** App in the background: nobody sees the pictures, so nobody asks for them. */
export function isAway() {
  return state._away;
}

/**
 * Release the screen handler only if it is still the current owner.
 * Plain setScreenHandler(null) on blur is racy: if tab B focused (registered
 * itself) BEFORE tab A's blur cleanup runs, A's cleanup would clear B's
 * ownership and send screen(false) — freezing B's viewer with no watchdog
 * on GAME. Always use this in blur/unmount cleanups.
 */
export function releaseScreenHandler(fn) {
  if (fn && state.screenHandler === fn) setScreenHandler(null);
}

function handleTextMessage(raw) {
  let m;
  try {
    m = JSON.parse(raw);
  } catch {
    return;
  }
  if (m.t === "hello") {
    state.hello = m;
    if (state.screenHandler && !state._away) send(msg.screen(true));
    emit({ t: "hello", hello: m });
    return;
  }
  if (m.t === "pong") {
    const now = Date.now();
    state._lastPongAt = now;
    state._pongMiss = 0;
    // Old agents do not echo the send time: any pong counts for them.
    if (!Number.isFinite(m.c) || m.c >= state._probeAt) stopProbe();
    if (state.connected && state.status === "reconnecting") setStatus("connected", tr("PC menjawab lagi."), "connected");
    const sample = rttFromPong(state._pingQueue, m, now);
    const rtt = smoothRtt(state.rtt, sample);
    if (rtt !== state.rtt) {
      state.rtt = rtt;
      emit({ t: "rtt", ms: rtt });
    }
    emit({ t: "pong", ts: m.ts });
    return;
  }
  emit(m);
}

/** PC sound ("PA" Opus packets) goes to audio.js, or nowhere when off. */
export function setAudioHandler(fn) {
  state.audioHandler = fn || null;
}

/** H.264 / HEVC access units ("PV" frames) go to one consumer, like JPEG frames. */
export function setVideoHandler(fn) {
  state.videoHandler = fn || null;
}

export function releaseVideoHandler(fn) {
  if (fn && state.videoHandler === fn) state.videoHandler = null;
}

function handleBinaryMessage(data) {
  if (isAudioPacket(data)) {
    if (state.audioHandler) {
      try {
        state.audioHandler(parseAudioPacket(data));
      } catch {
        // a player hiccup must not break the socket loop
      }
    }
    return;
  }
  const video = parseVideoPacket(data);
  if (video) {
    if (state.videoHandler) {
      try {
        state.videoHandler(video);
      } catch {
        // a decoder hiccup must not break the socket loop
      }
    }
    return;
  }
  const frame = parseBinaryFrame(data);
  if (!frame || frame.t !== "frame") return; // invalid: keep last valid frame
  if (state.screenHandler) {
    try {
      state.screenHandler(frame);
    } catch {
      // a slow renderer must not break the socket loop
    }
  }
}

const detectLink = linkForUrl;

// Short host for status lines so the user can compare with the PC
// (tunnel hostname or LAN ip), never the full URL with ports.
function shortHost(wsUrl) {
  try {
    const u = String(wsUrl || "").replace(/^wss?:\/\//i, "").replace(/\/.*$/, "");
    if (u.length > 42) return `${u.slice(0, 18)}…${u.slice(-20)}`;
    return u || "?";
  } catch {
    return "?";
  }
}

export function connect(url, opts = {}) {
  disconnect(true);
  state._manualClose = false;
  state.kicked = false;
  state.url = url;
  state.link = detectLink(url);
  state.attempts = opts.attempt || 0;
  const gen = ++state._connectGen;
  setStatus("connecting", tr("Menghubungkan lewat {link} ({host})", { link: linkName(state.link) || state.link, host: shortHost(url) }), "ws-connecting");
  emit({ t: "progress", ...getStatus() });
  let ws;
  try {
    ws = new WebSocket(url);
  } catch (e) {
    state.lastError = tr("Sambungan gagal dibuka: {error}", { error: String(e?.message || e) });
    setStatus("unreachable", state.lastError, "ws-connecting");
    scheduleReconnect("open-failed");
    return;
  }
  try {
    ws.binaryType = "arraybuffer";
  } catch {
    // older runtimes ignore this and deliver text/base64 instead
  }
  state.ws = ws;
  attachSocket(ws, url, gen, false);
}

/** Forget the current socket (it closed, or was found dead). */
function clearLink() {
  state.ws = null;
  state.connected = false;
  state.hello = null;
  if (state._authTimer) {
    clearTimeout(state._authTimer);
    state._authTimer = null;
  }
}

/** The PC stopped answering on an open socket. Android's close() waits for
 * the PC's goodbye (up to a minute on a dead link), so the socket is dropped
 * here and its late close event ignored; the search starts at once. */
function dropDeadLink(why) {
  const ws = state.ws;
  if (!ws) return;
  state._connectGen += 1;
  clearLink();
  try {
    ws.close();
  } catch {
    // already gone
  }
  state.lastError = why;
  emit({ t: "stalled" });
  emit({ t: "close", reason: why });
  setStatus("reconnecting", tr("Sambungan terputus ({reason}). Menyambung ulang.", { reason: why }), "ws-connecting");
  resumeConnect();
}

function stopProbe() {
  if (state._probeTimer) clearTimeout(state._probeTimer);
  state._probeTimer = null;
}

/** Back in the app: ask the PC for one answer now instead of trusting a
 * socket that may have died while timers were paused. */
function probeLink() {
  stopProbe();
  // A check from before the pause would fire now and raise a false alarm.
  if (state._pongTimer) clearTimeout(state._pongTimer);
  state._pongTimer = null;
  state._pongMiss = 0;
  state._probeAt = Date.now();
  state._lastPongAt = state._probeAt;
  sendPing();
  state._probeTimer = setTimeout(() => {
    state._probeTimer = null;
    if (state.connected && !state._manualClose) dropDeadLink(tr("PC tidak menjawab"));
  }, probeTimeoutFor(state.link));
}

/** Pictures stop while the app is in the background (data, battery, and a
 * backlog to work through on return). Sound goes on, like any player. */
function setAway(away) {
  if (state._away === away) return;
  if (away && state.screenHandler) send(msg.screen(false));
  state._away = away;
  if (!away && state.screenHandler) send(msg.screen(true));
  emit({ t: "away", on: away });
}

/** Wire a socket into the shared connection: auth on open, frames to
 * listeners, reconnect on close. `alreadyOpen` is a socket the LAN
 * handover opened and authed itself (no open/auth timers needed). */
function attachSocket(ws, url, gen, alreadyOpen) {
  let opened = alreadyOpen;
  ws.onopen = () => {
    if (gen !== state._connectGen) return;
    opened = true;
    if (state._authTimer) clearTimeout(state._authTimer);
    state._authTimer = setTimeout(() => {
      if (gen !== state._connectGen) return;
      if (state.ws === ws && !state.connected) {
        // Ignore this socket's late onclose: we schedule the retry here.
        state._connectGen += 1;
        state.ws = null;
        try {
          ws.close();
        } catch {
          // already closing
        }
        state.lastError = tr("PC tidak menjawab kode dalam 8 detik. Kodenya salah atau PC sedang sibuk.");
        setStatus("unreachable", state.lastError, "auth");
        scheduleReconnect("auth-timeout");
      }
    }, AUTH_TIMEOUT_MS);
    setProgress("auth", tr("Tersambung, mengirim kode."));
    // Auth must bypass send()'s connected-guard: hello (which sets
    // connected) only arrives AFTER auth. Using send() here deadlocks
    // pairing — the socket always closes via the auth timeout.
    try {
      ws.send(JSON.stringify(msg.auth(state.code, state.device || undefined)));
    } catch (e) {
      state.lastError = tr("Kode gagal dikirim: {error}", { error: String(e?.message || e) });
    }
  };
  ws.onmessage = (event) => {
    if (gen !== state._connectGen) return;
    const data = event.data;
    if (typeof data === "string") {
      // Some runtimes deliver binary as base64 text — not used by the agent.
      handleTextMessage(data);
      return;
    }
    if (data instanceof ArrayBuffer) {
      handleBinaryMessage(data);
      return;
    }
    // Blob fallback (binary frames on runtimes without arraybuffer support).
    if (data && typeof data.arrayBuffer === "function") {
      data.arrayBuffer().then(handleBinaryMessage).catch(() => {});
    }
  };
  ws.onerror = () => {
    // error details surface via onclose
  };
  ws.onclose = (ev) => {
    if (gen !== state._connectGen) return;
    const wasUs = state.ws === ws;
    if (wasUs) {
      clearLink();
      if (!opened && !state.kicked && !state._manualClose) {
        // Never opened: this address is dead from here (other network,
        // PC asleep, tunnel gone). Search again right away.
        state.lastError = tr("{host} tidak bisa dibuka (kode {code})", { host: shortHost(url), code: ev?.code ?? "?" });
        setStatus("unreachable", tr("PC tidak terjangkau di {host}. Mencari alamat baru.", { host: shortHost(url) }), "ws-connecting");
        log(state.lastError, "warn");
        scheduleReconnect("unreachable");
        return;
      }
      const reason = ev?.reason || ev?.code ? `code=${ev?.code}` : "closed";
      state.lastError = tr("Sambungan ditutup ({reason})", { reason });
      emit({ t: "close", reason });
      if (state.kicked) {
        // The PC disconnected us on purpose: wait for the user.
      } else if (state._manualClose) {
        setStatus("idle", tr("Diputus dari HP ini."), "idle");
      } else {
        setStatus(
          "reconnecting",
          tr("Sambungan terputus ({reason}). Menyambung ulang.", { reason }),
          "ws-connecting",
        );
        scheduleReconnect(reason);
      }
    }
  };
  // Open timeout: a socket that cannot even open means this address is
  // unreachable (LAN ip from mobile data, PC asleep, dead tunnel). That is
  // never "wrong code" — the auth timer only starts once the socket opens.
  if (alreadyOpen) return;
  if (state._authTimer) clearTimeout(state._authTimer);
  const openMs = openTimeoutFor(state.link);
  state._authTimer = setTimeout(() => {
    if (gen !== state._connectGen) return;
    if (state.ws === ws && !opened) {
      state._connectGen += 1;
      state.ws = null;
      try {
        ws.close();
      } catch {
        // already closing
      }
      state.lastError = tr("{host} tidak terbuka dalam {s} detik", { host: shortHost(url), s: Math.round(openMs / 1000) });
      log(state.lastError, "warn");
      setStatus("unreachable", tr("PC tidak terjangkau di {host}. Mencari alamat baru.", { host: shortHost(url) }), "ws-connecting");
      scheduleReconnect("unreachable");
    }
  }, openMs);
}

/* ---------- Tunnel → home Wi-Fi handover ----------
 * While connected through the tunnel, look for the PC on the local network
 * every 30 s (and when the app comes back). When it answers, open and auth
 * a second socket on the LAN address first, and only then swap it in and
 * close the tunnel socket: no "Terputus", the tabs stay where they are, and
 * the viewer re-subscribes on the fresh hello. A different PC on the same
 * address fails auth and is ignored. */
function startLanWatch() {
  stopLanWatch();
  if (state.link !== "remote" && state.link !== "tailscale") return;
  state._lanTimer = setInterval(() => {
    tryLanHandover("timer");
  }, LAN_WATCH_MS);
  // First look soon after connecting (the phone may already be home).
  state._lanKick = setTimeout(() => tryLanHandover("connect"), 3000);
}

function stopLanWatch() {
  if (state._lanTimer) {
    clearInterval(state._lanTimer);
    state._lanTimer = null;
  }
  if (state._lanKick) {
    clearTimeout(state._lanKick);
    state._lanKick = null;
  }
}

async function tryLanHandover(why) {
  const from = state.link;
  if (!state.connected || (from !== "remote" && from !== "tailscale") || state._handover || !state.code) return;
  const opts = { hello: state.hello, lastHosts: state.lastHosts, defaultPort: DEFAULT_PORT };
  // Home Wi-Fi first. From the tunnel, Tailscale comes next: a fixed address
  // that does not depend on Cloudflare.
  const stages = [["Wi-Fi", lanCandidates(opts)]];
  if (from === "remote") stages.push(["Tailscale", tailscaleCandidates(opts)]);
  if (!stages.some(([, c]) => c.length)) return;
  const fromName = from === "remote" ? "tunnel" : "Tailscale";
  let label = "";
  state._handover = true;
  const fromUrl = state.url;
  const gen = state._connectGen;
  try {
    let http = "";
    for (const [name, candidates] of stages) {
      if (!candidates.length) continue;
      try {
        http = await firstOk(candidates.map((h) => checkHealth(h, 1500).then(() => h)));
        label = name;
        break;
      } catch {
        // not reachable from here: try the next path
      }
    }
    if (!http) return; // stay quietly where we are
    if (!state.connected || state._connectGen !== gen || state.url !== fromUrl) return;
    const lanUrl = httpToWs(http);
    log(tr("{to} terdeteksi ({host}), pindah dari {from}.", { to: label, host: shortHost(lanUrl), from: fromName }));
    const { ws, hello } = await openAuthed(lanUrl, 6000);
    if (!state.connected || state._connectGen !== gen || state.url !== fromUrl) {
      try {
        ws.close(1000, "handover-stale");
      } catch {
        // ignore
      }
      return;
    }
    adoptSocket(ws, lanUrl, hello);
  } catch (e) {
    log(tr("Pindah jalur batal, tetap lewat {from}: {error}", { from: fromName, error: String(e?.message || e) }), "warn");
  } finally {
    state._handover = false;
  }
}

/** Open + auth a socket without touching the live one. Resolves with the
 * socket and its hello; rejects on timeout, close, or a refused code. */
function openAuthed(url, ms) {
  return new Promise((resolve, reject) => {
    let ws;
    let done = false;
    const fail = (why) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
        ws.close();
      } catch {
        // ignore
      }
      reject(new Error(why));
    };
    const timer = setTimeout(() => fail(`timeout ${Math.round(ms / 1000)} dtk`), ms);
    try {
      ws = new WebSocket(url);
      ws.binaryType = "arraybuffer";
    } catch (e) {
      fail(String(e?.message || e));
      return;
    }
    ws.onopen = () => {
      try {
        ws.send(JSON.stringify(msg.auth(state.code, state.device || undefined)));
      } catch (e) {
        fail(String(e?.message || e));
      }
    };
    ws.onmessage = (ev) => {
      if (done || typeof ev.data !== "string") return;
      let m;
      try {
        m = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (m.t === "hello") {
        done = true;
        clearTimeout(timer);
        ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
        resolve({ ws, hello: m });
      } else if (m.t === "error") {
        fail(tr("Ditolak PC: {error}", { error: m.m || "error" }));
      }
    };
    ws.onclose = () => fail(tr("Sambungan ke PC terputus."));
    ws.onerror = () => {};
  });
}

/** Swap the authed LAN socket in for the tunnel one. */
function adoptSocket(ws, url, hello) {
  const old = state.ws;
  const gen = ++state._connectGen; // old socket's handlers go quiet
  stopPing();
  stopLanWatch();
  if (state._authTimer) {
    clearTimeout(state._authTimer);
    state._authTimer = null;
  }
  state.ws = ws;
  state.url = url;
  state.link = detectLink(url);
  state.connected = false; // the hello below marks it connected again
  attachSocket(ws, url, gen, true);
  try {
    old?.close(1000, "handover");
  } catch {
    // already gone
  }
  log(tr("Sudah pindah ke {to} ({host}).", { to: state.link === "tailscale" ? "Tailscale" : "Wi-Fi", host: shortHost(url) }), "ok");
  handleTextMessage(JSON.stringify(hello));
}

/** Ping carrying its send time; remembered so the pong gives a round trip. */
function sendPing() {
  const now = Date.now();
  if (!send(msg.ping(now))) return;
  state._pingQueue.push(now);
  if (state._pingQueue.length > 20) state._pingQueue.shift(); // never grows
}

/** Latest smoothed latency in ms (null = not measured yet / offline). */
export function getRtt() {
  return state.rtt;
}

function startPing() {
  stopPing();
  state._lastPongAt = Date.now();
  state._pongMiss = 0;
  state._pingQueue = [];
  // Small, frequent latency probe (a few bytes every 2 s) for the pill.
  state._rttTimer = setInterval(() => {
    if (state.ws && state.connected) sendPing();
  }, RTT_PROBE_MS);
  state._pingTimer = setInterval(() => {
    if (state.ws && state.connected) {
      sendPing();
      // Stale check 5s after ping: no pong = half-dead socket (tunnel putus).
      // Threshold 20s (was 30s): with 10s ping cadence the viewer stall
      // watchdog (4s resubscribe) covers visuals while this covers the socket.
      if (state._pongTimer) clearTimeout(state._pongTimer);
      state._pongTimer = setTimeout(() => {
        if (!state.connected || state._manualClose) return;
        if (Date.now() - state._lastPongAt > 20000) {
          state._pongMiss += 1;
          if (state._pongMiss >= 2) {
            dropDeadLink(tr("PC tidak menjawab"));
          } else {
            setStatus("reconnecting", tr("PC belum menjawab, menunggu sekali lagi."), "ws-connecting");
          }
        }
      }, 5000);
    }
  }, 10000);
}

function stopPing() {
  stopProbe();
  if (state._pingTimer) {
    clearInterval(state._pingTimer);
    state._pingTimer = null;
  }
  if (state._pongTimer) {
    clearTimeout(state._pongTimer);
    state._pongTimer = null;
  }
  if (state._rttTimer) {
    clearInterval(state._rttTimer);
    state._rttTimer = null;
  }
  state._pingQueue = [];
  if (state.rtt != null) {
    state.rtt = null;
    emit({ t: "rtt", ms: null });
  }
}

/** Auto-reconnect after an unexpected drop (not manual / kicked / wrong
 * code). Never gives up while the user wants the PC: backoff caps at 15 s,
 * and every 3rd try re-discovers the PC first (fresh ntfy announce + LAN),
 * because the tunnel URL changes when cloudflared restarts and the LAN IP
 * can change with DHCP. Returning to the app retries at once (AppState). */
function scheduleReconnect(reason) {
  if (state._manualClose || state.kicked || !state.url || state._reTimer || state._finding) return;
  const tries = (state._reTries = (state._reTries || 0) + 1);
  state.attempts = tries;
  const delay = backoffDelay(tries);
  if (tries === MAX_RETRIES + 1) {
    log(tr("Sudah {n} kali gagal ({reason}). Tetap dicoba tiap 15 detik. Periksa PC Remote di PC.", { n: MAX_RETRIES, reason: reason || state.lastError }), "error");
  }
  if (shouldRediscover({ tries, reason, hasCode: !!state.code })) {
    setStatus("reconnecting", tr("Percobaan {n}: mencari alamat PC.", { n: tries }), "polling-announce");
    // A dead address searches again at once; the periodic safety-net
    // rediscovery keeps the backoff.
    const dead = reason === "unreachable" || reason === "open-failed";
    const wait = dead && tries <= 2 ? 300 : delay;
    state._reTimer = setTimeout(() => {
      state._reTimer = null;
      rediscoverAndConnect(tries);
    }, wait);
    return;
  }
  setStatus("reconnecting", tr("Percobaan {n} dalam {s} detik ({reason}).", { n: tries, s: Math.round(delay / 1000), reason: reason || state.lastError }), "ws-connecting");
  state._reTimer = setTimeout(() => {
    state._reTimer = null;
    if (!state._manualClose && !state.kicked && !state.connected && state.url) {
      connect(state.url, { attempt: tries });
    }
  }, delay);
}

/** Full search (saved hosts → announce → LAN → tunnel), then connect to
 * whatever answered; falls back to the old URL when the search fails. */
async function rediscoverAndConnect(tries) {
  if (state._manualClose || state.kicked || state.connected || state._finding) return;
  state._finding = true;
  let next = state.url;
  try {
    const fresh = await findPC(() => {}, { quiet: true });
    if (fresh) next = fresh;
    if (fresh && fresh !== state.url) log(tr("Alamat baru ditemukan: {host}", { host: shortHost(fresh) }), "ok");
  } catch (e) {
    log(tr("Pencarian ulang gagal: {error}", { error: String(e?.message || e) }), "warn");
  } finally {
    state._finding = false;
  }
  if (!state._manualClose && !state.kicked && !state.connected) connect(next, { attempt: tries });
}

/** Manual "Coba lagi": start over, with a fresh search for the PC. */
export function retryConnect() {
  state.kicked = false;
  if (state._reTimer) {
    clearTimeout(state._reTimer);
    state._reTimer = null;
  }
  state._reTries = 0;
  state._rediscoveries = 0;
  state.attempts = 0;
  if (!state.url) return;
  if (state.code) rediscoverAndConnect(0);
  else connect(state.url);
}

/** Back in the app with a dropped link: the phone may have changed
 * network meanwhile (home Wi-Fi ↔ mobile data), so search again instead
 * of reusing the old address. Keeps the try count (no 1/10 ↔ 2/10 loop)
 * and does nothing while an attempt is already underway. */
function resumeConnect() {
  if (state._finding) return;
  if (state.ws && !state.connected && state.stage === "auth") return; // socket open, auth pending
  if (state._reTimer) {
    clearTimeout(state._reTimer);
    state._reTimer = null;
  }
  if (state.code) rediscoverAndConnect(state._reTries || 0);
  else connect(state.url, { attempt: state._reTries || 0 });
}

export function cancelFind() {
  state._findGen += 1;
}

// Mark connected when hello arrives (auth accepted).
addListener((event) => {
  if (event.t === "hello" && !state.connected) {
    if (state._authTimer) {
      clearTimeout(state._authTimer);
      state._authTimer = null;
    }
    state._reTries = 0;
    state._rediscoveries = 0;
    state.attempts = 0;
    state.connected = true;
    state.lastError = "";
    setStatus("connected", tr("Tersambung ke {name} lewat {link} ({host}).", { name: event.hello?.name || "PC", link: linkName(state.link) || "Wi-Fi", host: shortHost(state.url) }), "connected");
    rememberHost(state.url).then(() => {
      state.recent = upsertRecent(state.recent, {
        code: state.code,
        name: event.hello?.name || "PC",
        hosts: state.lastHosts,
        link: state.link,
      });
      return saveRecent();
    });
    startPing();
    startLanWatch();
  }
  if (event.t === "kicked") {
    state.kicked = true;
    state.lastError = String(event.m || "") || tr("Diputus dari dashboard PC.");
    disconnect(true);
    setStatus("kicked", tr("Diputus dari dashboard PC."), "idle");
  }
  if (event.t === "error") {
    const m = String(event.m || "");
    // While connected, most errors are one failed command (webcam busy, a
    // key the PC refused): log it, keep the session. Only auth-type errors
    // end it. (Before, ANY error dropped the connection.)
    if (state.connected && !/bad token|blocked|lock code|credit/i.test(m)) {
      log(`PC: ${m || "error"}`, "warn");
      return;
    }
    state.lastError = m || "ditolak-agent";
    disconnect(true);
    if (/^blocked/i.test(m)) {
      state.kicked = true;
      setStatus("blocked", tr("HP ini diblokir di PC. Buka blokirnya di dashboard, lalu hubungkan lagi."), "auth");
    } else if (/bad token|lock code/i.test(m)) {
      setStatus("rejected", tr("Kode PC sudah berubah. Pindai kode QR yang baru di layar PC."), "auth");
    } else {
      setStatus("rejected", tr("Ditolak PC: {error}", { error: m || "token" }), "auth");
    }
  }
  if (event.t === "close") {
    stopPing();
    stopLanWatch();
  }
});

/** "Putuskan" on the phone: stop and stay stopped until Connect. */
export function disconnectByUser() {
  disconnect(true);
  setStatus("stopped", tr("Diputus dari HP ini."), "idle");
}

export function disconnect(silent) {
  state._manualClose = true;
  state._connectGen += 1;
  const ws = state.ws;
  const was = state.connected;
  state.ws = null;
  state.connected = false;
  stopPing();
  stopLanWatch();
  if (state._authTimer) {
    clearTimeout(state._authTimer);
    state._authTimer = null;
  }
  if (state._reTimer) {
    clearTimeout(state._reTimer);
    state._reTimer = null;
  }
  if (ws) {
    try {
      ws.close();
    } catch {
      // already closed
    }
  }
  // Tabs leave for the connect screen on "close"; a manual / kicked
  // disconnect skips onclose (generation bump), so say it here.
  if (was) emit({ t: "close", reason: "manual" });
  if (!silent) setStatus("idle", "", "idle");
}

async function fetchTimeout(url, ms, options) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), ms);
  try {
    return await fetch(url, { ...options, signal: ac.signal });
  } finally {
    clearTimeout(timer);
  }
}

function httpToWs(http) {
  return String(http).replace(/^http/, "ws");
}

function wsToHttp(wsUrl) {
  return String(wsUrl).replace(/^ws/, "http");
}

async function checkHealth(httpBase, ms) {
  const res = await fetchTimeout(`${httpBase}/health`, ms);
  const health = await res.json();
  if (!health?.ok) throw new Error("not-agent");
  return health;
}

// First promise to resolve wins; rejects only when every one failed.
function firstOk(promises) {
  return new Promise((resolve, reject) => {
    let left = promises.length;
    if (!left) reject(new Error("empty"));
    for (const p of promises) {
      p.then(resolve, () => {
        left -= 1;
        if (!left) reject(new Error("none answered"));
      });
    }
  });
}

/**
 * Find the PC, validated, never blind:
 * 1. remembered hosts of THIS PC, all probed at once (/health, 2 s);
 * 2. encrypted ntfy announce from all boards at once, newest wins:
 *    its LAN addresses (parallel /health), then its tunnel (/health over
 *    https, so a dead old tunnel URL is never picked).
 * Returns a ws(s):// URL or throws with the reason. Every step is logged.
 */
export async function findPC(onProgress, opts = {}) {
  await loadStore();
  const gen = ++state._findGen;
  const rawProgress = onProgress || (() => {});
  const progress = (stage, message) => {
    if (gen !== state._findGen) throw new Error("cancelled");
    if (opts.quiet) log(message);
    else setProgress(stage, message);
    try {
      rawProgress(message);
    } catch {
      // UI progress must not break discovery
    }
    if (!opts.quiet) emit({ t: "progress", ...getStatus() });
  };
  const throwIfCancelled = () => {
    if (gen !== state._findGen) throw new Error("cancelled");
  };
  const t0 = Date.now();
  const took = () => ((Date.now() - t0) / 1000).toFixed(1);

  // 1. Remembered hosts, in parallel.
  if (state.lastHosts.length) {
    progress("checking-saved", tr("Memeriksa alamat tersimpan: {hosts}", { hosts: state.lastHosts.map((h) => shortHost(h)).join(", ") }));
    try {
      const http = await firstOk(state.lastHosts.map((h) => checkHealth(h, 2000).then(() => h)));
      throwIfCancelled();
      progress("checking-saved", tr("PC ditemukan di {host} ({s} detik)", { host: shortHost(http), s: took() }));
      return httpToWs(http);
    } catch (e) {
      if (String(e?.message).includes("cancelled")) throw e;
      progress("checking-saved", tr("Alamat tersimpan tidak menjawab. PC pindah jaringan atau alamatnya berubah."));
    }
  }

  if (!state.code) {
    progress("failed", tr("Belum ada kode PC. Pindai kode QR di layar PC."));
    throw new Error("no-code");
  }

  // 2. Internet announce (works on mobile data too).
  progress("polling-announce", tr("Mencari PC lewat internet ({n} server).", { n: NTFY_HOSTS.length }));
  const ann = await pollAnnounce();
  throwIfCancelled();
  if (!ann) {
    progress(
      "failed",
      tr("PC tidak terlihat dalam 10 menit terakhir. Pastikan PC Remote berjalan di PC dan internetnya siap."),
    );
    throw new Error("not-found: no announce in 10 min");
  }
  const age = Math.max(0, Math.round((Date.now() - (Number(ann.ts) || Date.now())) / 1000));
  progress(
    "probing-candidate",
    tr("Kabar dari {name} {s} detik lalu. Alamat Wi-Fi: {n}, tunnel: {tunnel}", { name: ann.name || "PC", s: age, n: Array.isArray(ann.lan) ? ann.lan.length : 0, tunnel: ann.tunnel ? tr("ada") : tr("belum ada") }),
  );

  const lans = (Array.isArray(ann.lan) ? ann.lan : []).map((l) => `http://${l}`);
  if (lans.length) {
    progress("probing-candidate", tr("Mencoba lewat Wi-Fi: {hosts}", { hosts: lans.map(shortHost).join(", ") }));
    try {
      const http = await firstOk(lans.map((h) => checkHealth(h, 2500).then(() => h)));
      throwIfCancelled();
      progress("probing-candidate", tr("PC ditemukan di {host} ({s} detik)", { host: shortHost(http), s: took() }));
      return httpToWs(http);
    } catch (e) {
      if (String(e?.message).includes("cancelled")) throw e;
      progress("probing-candidate", tr("PC tidak terjangkau lewat Wi-Fi, mencoba internet."));
    }
  }

  // Agent ≥ 1.7.0 keeps two tunnels (one spare): try them all at once.
  const tunnels = announceTunnels(ann);
  if (tunnels.length) {
    const hosts = tunnels.map(shortHost).join(", ");
    for (let i = 1; i <= 2; i += 1) {
      throwIfCancelled();
      progress("probing-candidate", tr("Mencoba lewat internet: {hosts}", { hosts }));
      try {
        const ok = await firstOk(tunnels.map((t) => checkHealth(wsToHttp(t).replace(/\/$/, ""), 7000).then(() => t)));
        progress("probing-candidate", tr("PC ditemukan di {host} ({s} detik)", { host: shortHost(ok), s: took() }));
        return ok;
      } catch (e) {
        progress("probing-candidate", tr("Tunnel belum menjawab: {error}", { error: String(e?.name === "AbortError" ? "timeout" : e?.message || e) }));
      }
    }
    // The ws upgrade can still work when /health is slow at the edge.
    progress("probing-candidate", tr("Mencoba langsung ke tunnel."));
    return tunnels[0];
  }

  progress("failed", tr("Internet PC belum siap dan Wi-Fi-nya tidak terjangkau. Pakai Wi-Fi yang sama, atau tunggu sampai internet di PC siap."));
  throw new Error("not-found: no reachable candidate");
}

/** Poll every ntfy board at once; the newest decryptable announce wins. */
async function pollAnnounce() {
  const room = roomIdForCode(state.code);
  const key = keyForCode(state.code);
  const topic = `${NTFY_PREFIX}${room}`;
  const results = await Promise.all(
    NTFY_HOSTS.map(async (host) => {
      try {
        const res = await fetchTimeout(`${host}/${topic}/json?since=10m&poll=1`, 8000);
        const text = await res.text();
        const bodies = [];
        for (const line of text.split(/\r?\n/)) {
          if (!line.trim()) continue;
          let event;
          try {
            event = JSON.parse(line);
          } catch {
            continue;
          }
          if (event.topic !== topic || !event.message) continue;
          const body = decryptAnnounce(event.message, key);
          if (body) bodies.push(body);
        }
        log(`ntfy ${host.replace(/^https:\/\//, "")}: ${bodies.length} announce`);
        return newestAnnounce(bodies);
      } catch (e) {
        log(`ntfy ${host.replace(/^https:\/\//, "")}: error (${e?.name === "AbortError" ? "timeout" : String(e?.message || e)})`, "warn");
        return null;
      }
    }),
  );
  return newestAnnounce(results);
}

/** Direct-probe one host:port for the agent /health endpoint. */
export async function probeHost(host, port = DEFAULT_PORT) {
  const clean = String(host).trim().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  const base = `http://${clean}:${Number(port) || DEFAULT_PORT}`;
  const res = await fetchTimeout(`${base}/health`, 3000);
  const health = await res.json();
  if (!health?.ok) throw new Error("not-agent");
  return httpToWs(base);
}

let appStateSub = null;
export async function boot() {
  await loadStore();
  if (!appStateSub) {
    // Back in the app with a dropped link: retry now instead of waiting
    // out the backoff (Android pauses timers in the background).
    appStateSub = AppState.addEventListener("change", (s) => {
      if (s === "background") setAway(true);
      if (s === "active") setAway(false);
      if (s === "active" && state.connected) {
        probeLink();
        tryLanHandover("resume");
        return;
      }
      if (s !== "active" || state.connected || state.kicked || state._manualClose || !state.url) return;
      log(tr("Aplikasi dibuka lagi, mencari alamat PC."));
      resumeConnect();
    });
  }
  emit({ t: "code", code: state.code });
}

/** Pair with a code (typed, QR, or a recent PC) and connect. QR hosts are
 * tried first in parallel; otherwise normal discovery. */
export async function connectToCode(code, { hosts = [], onProgress } = {}) {
  const clean = normalizeCode(code);
  if (clean.length < 8) throw new Error("bad-code");
  await loadStore();
  await setLockCode(clean);
  state.kicked = false;
  log(tr("Mulai menyambung ke {name} (HP: {phone})", { name: state.recent.find((r) => r.code === clean)?.name || "PC", phone: state.device?.name || "?" }));
  if (hosts.length) {
    const list = hosts.map((h) => `http://${h.host}:${h.port || DEFAULT_PORT}`);
    setProgress("probing-candidate", tr("Mencoba alamat dari kode QR: {hosts}", { hosts: list.map(shortHost).join(", ") }));
    try {
      const http = await firstOk(list.map((h) => checkHealth(h, 2500).then(() => h)));
      setProgress("probing-candidate", tr("PC ditemukan di {host}", { host: shortHost(http) }));
      connect(httpToWs(http));
      return;
    } catch {
      setProgress("probing-candidate", tr("PC tidak terjangkau lewat Wi-Fi, mencoba internet."));
    }
  }
  const url = await findPC(onProgress);
  connect(url);
}

/** React hook: may the tabs stay mounted? True while connected and while the
 * app gets a lost link back by itself (see tabsStay). */
export function useTabsStay() {
  const was = React.useRef(state.connected);
  const read = () => {
    if (state.connected) was.current = true;
    return tabsStay({ connected: state.connected, status: state.status, hasCode: !!state.code, wasConnected: was.current });
  };
  const [stay, setStay] = React.useState(read);
  React.useEffect(() => {
    const update = () => setStay(read());
    update(); // an event between the first render and this effect
    return addListener((event) => {
      if (event.t === "hello" || event.t === "close" || event.t === "status" || event.t === "code") update();
    });
  }, []);
  return stay;
}

/** React hook: full status (stage/detail/link/attempts) for detailed UI. */
export function useConnectionStatus() {
  const [st, setSt] = React.useState(getStatus());
  React.useEffect(() => {
    return addListener((event) => {
      if (event.t === "status" || event.t === "progress" || event.t === "hello" || event.t === "close" || event.t === "failed") {
        setSt(getStatus());
      }
    });
  }, []);
  return st;
}
