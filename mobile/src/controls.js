/** Shared streaming state: quality store, stream meters, monitor source and
 * the selection shared by PAD / TYPE / GAME / WIN. The settings that change it
 * are drawn in StreamSettings.js. */
import React, { useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import Text, { CAP } from "./AppText";
import * as SecureStore from "expo-secure-store";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { COLORS } from "./theme";
import { useT } from "./i18n";
import { MotionView, PressScale, useLatched } from "./motion";
import { STORE_QUALITY, msg } from "./protocol";
import { addListener, getRtt, getStatus, send } from "./connection";
import { registerSetting, settingChanged } from "./settingsync";
import { useStreamStats } from "./cursor";
import { diagnoseStream, lagStep, lighterQuality } from "./streamdiag";
import { BASE_Q, clampFpsStep, clampQStep, fpsValue, isRemote, qValue, qualityView, wireLink } from "./videoproto";

export { diagnoseStream };

// Preset mapping: Low = lite, Mid = low, High = high. The numbers per codec
// (JPEG Q/fps, H.264 bitrate/fps/width) live in videoproto.js (pure, tested).
export const PRESET_Q = { Low: "lite", Mid: "low", High: "high" };
const Q_TO_PRESET = { lite: "Low", low: "Mid", med: "Mid", high: "High", super: "High" };
export { qValue, fpsValue };

// Which codec the steppers describe: true while H.264 is confirmed flowing
// (video.js calls setVideoCodecActive), false for JPEG and JPEG fallback.
// Own listener set: quality listeners re-send {t:"video"}, a codec flip must not.
const codecState = { video: false };
const codecListeners = new Set();
export function setVideoCodecActive(on) {
  const v = Boolean(on);
  if (codecState.video === v) return;
  codecState.video = v;
  for (const fn of [...codecListeners]) {
    try {
      fn(v);
    } catch {
      // ignore
    }
  }
}
export function useVideoCodec() {
  const [v, setV] = useState(codecState.video);
  useEffect(() => {
    const fn = (n) => setV(n);
    codecListeners.add(fn);
    setV(codecState.video);
    return () => codecListeners.delete(fn);
  }, []);
  return v;
}
export function useLink() {
  const [link, setLink] = useState(() => getStatus().link || "");
  useEffect(() => {
    return addListener((e) => {
      if (e.t === "status" || e.t === "progress" || e.t === "hello") setLink(getStatus().link || "");
    });
  }, []);
  return link;
}

/**
 * Effective FPS estimate mirroring runtime/agent encodeProfile() base
 * selection (before tune). Agent may lower fps for remote (tunnel) and for
 * cropped/uncropped combos to save data. Showing raw BASE_FPS as "target"
 * is what made users think "22fps setting but 9 real = bug".
 * Use effectiveFps() for display + rebase timing; keep fpsValue() as the
 * raw user-requested value for transparency.
 */
function encodeBaseFps(q, remote, cropped) {
  const key = q === "super" ? "high" : q === "high" ? "high" : q === "lite" ? "lite" : "low";
  let base;
  if (key === "lite") {
    if (cropped) base = remote ? 4 : 6;
    else base = remote ? 4 : 6;
  } else if (key === "high") {
    if (cropped) base = remote ? 14 : 22;
    else base = remote ? 14 : 22;
  } else {
    if (cropped) base = remote ? 8 : 13;
    else base = remote ? 8 : 13;
  }
  return base;
}

export function effectiveFpsValue(q, fpsStep, { remote = false, cropped = false } = {}) {
  const base = encodeBaseFps(q, remote, cropped);
  return Math.max(1, Math.min(30, Math.round(base + clampFpsStep(fpsStep) * 2)));
}

export function isRemoteLink(link) {
  return isRemote(link);
}

// Last quality-ack pushed by the agent ({effective, link, cropped}).
const ackState = { effective: null, link: "", cropped: false, at: 0 };
const ackListeners = new Set();

function emitAck() {
  for (const fn of [...ackListeners]) {
    try {
      fn({ ...ackState });
    } catch {
      // ignore
    }
  }
}

// Agent sends {t:"qualityAck", effective:{width,quality,fps}, link, cropped}.
addListener((event) => {
  if (event.t === "qualityAck" && event.effective) {
    ackState.effective = event.effective;
    ackState.link = String(event.link || "");
    ackState.cropped = Boolean(event.cropped);
    ackState.at = Date.now();
    emitAck();
    return;
  }
  // Link/path changed (wifi<->remote) or fresh auth: the stored ack describes
  // the OLD path — clear it so the stats line falls back to the local
  // estimate instead of showing a stale effective fps.
  if (event.t === "hello" || event.t === "close") {
    if (ackState.at) {
      ackState.effective = null;
      ackState.link = "";
      ackState.cropped = false;
      ackState.at = 0;
      emitAck();
    }
  }
});

export function useQualityAck() {
  const [s, setS] = useState({ ...ackState });
  useEffect(() => {
    const fn = (n) => setS({ ...n });
    ackListeners.add(fn);
    return () => ackListeners.delete(fn);
  }, []);
  return s;
}
export function presetLabel(q, qStep, fpsStep) {
  if (clampQStep(qStep) === 0 && clampFpsStep(fpsStep) === 0) return Q_TO_PRESET[q] || "Mid";
  return "Custom";
}

// ---- Centralized store: every settings panel shows the same values.
const qState = { q: "low", qStep: 0, fpsStep: 0, loaded: false };
const qListeners = new Set();

function emitQ() {
  for (const fn of [...qListeners]) {
    try {
      fn({ q: qState.q, qStep: qState.qStep, fpsStep: qState.fpsStep });
    } catch {
      // one bad subscriber must not break the rest
    }
  }
}

function loadQualityOnce() {
  if (qState.loaded) return;
  qState.loaded = true;
  SecureStore.getItemAsync(STORE_QUALITY).then((raw) => {
    try {
      const saved = JSON.parse(raw || "null");
      if (saved?.q && BASE_Q[saved.q] != null) {
        qState.q = saved.q;
        qState.qStep = clampQStep(saved.qStep);
        qState.fpsStep = clampFpsStep(saved.fpsStep);
        emitQ();
      }
    } catch {
      // defaults
    }
  }).catch(() => {});
}

export function getQuality() {
  return { q: qState.q, qStep: qState.qStep, fpsStep: qState.fpsStep };
}

export function applyQuality(q, qs, fs) {
  setQualityNow(q, qs, fs);
  settingChanged("quality", { q: qState.q, qStep: qState.qStep, fpsStep: qState.fpsStep });
}

function setQualityNow(q, qs, fs) {
  qState.q = BASE_Q[q] != null ? q : "low";
  qState.qStep = clampQStep(qs);
  qState.fpsStep = clampFpsStep(fs);
  // Agent budgets by link (remote vs wifi) — always tell it which path we use.
  // Without this the PC silently assumes wifi and the effective-fps display
  // can never match reality on a tunnel.
  let link = "";
  try {
    link = wireLink(getStatus().link || "");
  } catch {
    link = "";
  }
  send(msg.quality(link ? { q: qState.q, qStep: qState.qStep, fpsStep: qState.fpsStep, link } : { q: qState.q, qStep: qState.qStep, fpsStep: qState.fpsStep }));
  SecureStore.setItemAsync(
    STORE_QUALITY,
    JSON.stringify({ q: qState.q, qStep: qState.qStep, fpsStep: qState.fpsStep }),
  ).catch(() => {});
  emitQ();
}

registerSetting("quality", {
  read: async () => {
    const raw = await SecureStore.getItemAsync(STORE_QUALITY);
    return raw ? JSON.parse(raw) : null;
  },
  apply: (v) => {
    if (!v || BASE_Q[v.q] == null) return;
    qState.loaded = true;
    setQualityNow(v.q, v.qStep, v.fpsStep);
  },
});

// Re-assert current quality + link whenever the socket (re)authenticates or
// the path changes (wifi<->remote). Without this a reconnect silently drops
// back to the agent's wifi default and remote stays over-budget.
const _linkSync = { last: "" };
addListener((event) => {
  if (event.t !== "hello" && event.t !== "status" && event.t !== "progress") return;
  let link = "";
  try {
    link = getStatus().link || "";
  } catch {
    return;
  }
  if (event.t === "hello" || (link && link !== _linkSync.last)) {
    _linkSync.last = link;
    const wire = wireLink(link);
    try {
      send(msg.quality(wire ? { q: qState.q, qStep: qState.qStep, fpsStep: qState.fpsStep, link: wire } : { q: qState.q, qStep: qState.qStep, fpsStep: qState.fpsStep }));
    } catch {
      // best-effort
    }
  }
});

/** Subscribe to quality changes outside React (src/video.js). */
export function addQualityListener(fn) {
  qListeners.add(fn);
  return () => qListeners.delete(fn);
}

export function useQuality() {
  const [s, setS] = useState({ q: qState.q, qStep: qState.qStep, fpsStep: qState.fpsStep });
  useEffect(() => {
    loadQualityOnce();
    const fn = (n) => setS({ ...n });
    qListeners.add(fn);
    return () => qListeners.delete(fn);
  }, []);
  return s;
}

/** Bytes per second as "1.2 MB/s". */
export function fmtRate(bps) {
  return bps >= 1048576 ? `${(bps / 1048576).toFixed(1)} MB/s` : `${Math.round(bps / 1024)} KB/s`;
}

const CROP_KEYS = ["crop"];

/** eff = fps the PC aims for (its ack when available), fps = frames really
 * displayed, why = reason they differ (streamdiag.js). */
export function useStreamSummary() {
  const { rate, fps, recv, pc } = useStreamStats();
  const { q, qStep, fpsStep } = useQuality();
  const video = useVideoCodec();
  const ack = useQualityAck();
  const selCrop = useSel(CROP_KEYS).crop;
  const [link, setLink] = React.useState(getStatus().link || "");
  React.useEffect(() => {
    return addListener((e) => {
      if (e.t === "status" || e.t === "progress" || e.t === "hello") setLink(getStatus().link || "");
    });
  }, []);
  const remote = isRemoteLink(ack.link || link);
  const cropped = ack.at ? ack.cropped : Boolean(selCrop && (selCrop.w < 0.995 || selCrop.h < 0.995));
  const effFromAgent = ack.effective?.fps;
  // H.264: the target is the encoder fps (qualityView), never the JPEG
  // estimate or a qualityAck, which both describe the JPEG pipeline.
  const eff = video
    ? qualityView({ q, qStep, fpsStep }, { video: true, link: ack.link || link }).fps
    : Number.isFinite(Number(effFromAgent))
      ? Number(effFromAgent)
      : effectiveFpsValue(q, fpsStep, { remote, cropped });
  const why = diagnoseStream({ target: eff, shown: fps, recv, pc });
  return { eff, fps, rate, pc, why };
}

/** Live round-trip latency in ms (null until measured / while offline). */
export function useRtt() {
  const [ms, setMs] = useState(() => getRtt());
  useEffect(() => {
    return addListener((e) => {
      if (e.t === "rtt") setMs(e.ms);
      else if (e.t === "close") setMs(null);
    });
  }, []);
  return ms;
}
/**
 * Slow-link banner over the viewer (idea from Sill): shown when the PC keeps
 * holding frames back because the network can't take them, with a one-tap
 * lighter quality. ✕ hides it for a minute.
 */
export function LagBanner() {
  const t = useT();
  const { pc } = useStreamStats();
  const quality = useQuality();
  const lagRef = useRef(null);
  const atRef = useRef(0);
  const [on, setOn] = useState(false);
  const [muteUntil, setMuteUntil] = useState(0);
  useEffect(() => {
    // Step once per NEW PC sample (~2 s), not per 1 s meter tick.
    if (pc && pc.at === atRef.current) return;
    atRef.current = pc?.at || 0;
    lagRef.current = lagStep(lagRef.current, pc);
    setOn(lagRef.current.on);
  }, [pc]);
  const next = useLatched(on ? lighterQuality(quality) : null);
  return (
    <MotionView visible={on && Date.now() >= muteUntil} kind="pop" origin="top left" style={styles.lag} accessibilityLiveRegion="polite">
      <Text cap={CAP.control} style={styles.lagText}>{t("Koneksi lambat, gambar tertahan di PC.")}</Text>
      <View style={styles.lagRow}>
        {!!next && (
          <PressScale onPress={() => applyQuality(next.q, next.qStep, next.fpsStep)} style={styles.lagBtn}>
            <Text cap={CAP.control} style={styles.lagBtnText}>{t("Turunkan kualitas")}</Text>
          </PressScale>
        )}
        <PressScale onPress={() => setMuteUntil(Date.now() + 60_000)} style={styles.lagX} accessibilityLabel={t("Tutup")}>
          <MaterialCommunityIcons name="close" size={20} color={COLORS.muted} />
        </PressScale>
      </View>
    </MotionView>
  );
}

/** Monitor/source selector state: All | 1..n | Cam. Cam uses the same viewer.
 * Source/mode/bar/click-button/crop are SHARED across PAD/TYPE/WIN tabs via
 * the module store below, so switching tabs never desyncs the UI.
 */
const sel = {
  source: undefined, // undefined = not yet known, follow agent hello
  mode: "Look", // app start = Look: a stray first touch never clicks the PC
  bar: false,
  clickBtn: "left",
  crop: { x: 0, y: 0, w: 1, h: 1 },
  gameLock: false, // true while GAME owns the crop (Fit/restore transaction)
  fold: false, // Lipat: PAD/TYPE/WIN control area hidden, viewer takes the space
  win: null, // single-window stream: {id, title, exe, mon, x, y, w, h} or null
  typing: false, // TYPE live typing: keyboard up, viewer chrome hidden
  thumbs: false, // window bar (thumbnails) open over the viewer
  full: false, // shared viewer in fullscreen: tabs layout hides the tab bar
};
const selListeners = new Set();

function emitSel() {
  for (const fn of [...selListeners]) {
    try {
      fn({ ...sel, crop: { ...sel.crop } });
    } catch {
      // one bad subscriber must not break the rest
    }
  }
}

export function getSel() {
  return { ...sel, crop: { ...sel.crop } };
}

export function setSel(patch) {
  Object.assign(sel, patch);
  if (patch.crop) sel.crop = { ...patch.crop };
  emitSel();
}

const SEL_KEYS = ["source", "mode", "bar", "clickBtn", "fold", "win", "typing", "thumbs", "full", "crop"];

function pickSel(src, keys) {
  const out = {};
  for (const k of keys) {
    if (k === "crop") out.crop = { ...src.crop };
    else if (k === "win") out.win = src.win || null;
    else out[k] = src[k];
  }
  return out;
}

function sameSel(a, b, keys) {
  for (const k of keys) {
    if (k === "crop") {
      const p = a.crop;
      const q = b.crop;
      if (p.x !== q.x || p.y !== q.y || p.w !== q.w || p.h !== q.h) return false;
    } else if (a[k] !== b[k]) return false;
  }
  return true;
}

/**
 * Subscribe to the shared selection. `keys` = only the fields this component
 * reads: a setSel that leaves them unchanged (e.g. a crop update while
 * panning) does not re-render it. Every emit used to re-render the tabs
 * layout, the viewer and its whole tree.
 */
export function useSel(keys = SEL_KEYS) {
  const keysRef = useRef(keys);
  const [s, setS] = useState(() => pickSel(sel, keysRef.current));
  useEffect(() => {
    const ks = keysRef.current;
    const fn = (n) => setS((prev) => (sameSel(prev, n, ks) ? prev : pickSel(n, ks)));
    selListeners.add(fn);
    // Catch a setSel that landed between the first render and this effect.
    fn(sel);
    return () => selListeners.delete(fn);
  }, []);
  return s;
}

// A fresh socket starts on the primary monitor, while the phone still shows
// the source picked before the drop: ask for that one again.
addListener((event) => {
  if (event.t !== "hello" || sel.source === undefined) return;
  if (sel.source === "cam") {
    send(msg.cam(true));
    return;
  }
  const monitors = event.hello?.monitors || [];
  const known = sel.source === "all" || monitors.some((m) => String(m.id) === String(sel.source));
  if (known) send(msg.monitor(sel.source));
  else setSel({ source: monitors.find((m) => m.primary)?.id ?? 0 }); // another PC
});

const SOURCE_KEYS = ["source"];

export function useMonitorSource() {
  const s = useSel(SOURCE_KEYS);
  const [monitors, setMonitors] = useState(() => getStatus().hello?.monitors || []);
  const [camError, setCamError] = useState(false);
  const current = s.source !== undefined ? s.source : (() => {
    const primary = getStatus().hello?.monitors?.find((m) => m.primary);
    return primary ? primary.id : 0;
  })();

  useEffect(() => {
    return addListener((event) => {
      if (event.t === "hello") {
        setMonitors(event.hello.monitors || []);
        const primary = (event.hello.monitors || []).find((m) => m.primary);
        if (getSel().source === undefined) setSel({ source: primary ? primary.id : 0 });
      }
      if (event.t === "monitors") {
        setMonitors(event.monitors || []);
        // current was set optimistically in pick(); accept the agent echo.
        if (event.current !== undefined && event.current !== null) setSel({ source: event.current });
      }
      if (event.t === "cam") {
        if (event.on) {
          setSel({ source: "cam" });
          setCamError(false);
        } else {
          setCamError(Boolean(event.error));
          if (getSel().source === "cam") setSel({ source: 0 });
        }
      }
    });
  }, []);

  // The view is back on the screen by then, so the note goes away by itself.
  useEffect(() => {
    if (!camError) return undefined;
    const timer = setTimeout(() => setCamError(false), 6000);
    return () => clearTimeout(timer);
  }, [camError]);

  function pick(id) {
    const was = getSel().source;
    setCamError(false);
    setSel({ source: id }); // optimistic: never leave the UI stuck on "cam"
    if (id === "cam") {
      send(msg.cam(true));
      return;
    }
    if (was === "cam") send(msg.cam(false));
    send(msg.monitor(id));
    send(msg.screen(true)); // re-assert the screen subscription (idempotent)
  }

  return { monitors, current, camError, pick };
}

const styles = StyleSheet.create({
  lag: { alignSelf: "flex-start", maxWidth: 320, backgroundColor: COLORS.card, borderRadius: 16, paddingTop: 12, paddingBottom: 8, paddingLeft: 16, paddingRight: 8, gap: 8 },
  lagText: { color: COLORS.text, fontSize: 14, lineHeight: 20, paddingRight: 8 },
  lagRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  lagBtn: { minHeight: 44, borderRadius: 12, backgroundColor: COLORS.chip, paddingHorizontal: 16, alignItems: "center", justifyContent: "center" },
  lagBtnText: { color: COLORS.text, fontSize: 14, fontWeight: "600" },
  lagX: { width: 44, height: 44, borderRadius: 12, alignItems: "center", justifyContent: "center" },
});
