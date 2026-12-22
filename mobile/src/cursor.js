/** Blue cursor-ring overlay (original-app marker).
 * Pure presentational + mapping math. Never touches ScreenView internals:
 * parents render <CursorDot> as a pointerEvents="none" sibling and feed it
 * from ScreenView onFrame (frame.cx/cy) + {t:"cur"} socket messages.
 * Position state is throttled (moves > ~0.4% only) so the ring never causes
 * per-frame re-render churn or any image flicker.
 */
import React, { useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue } from "react-native-reanimated";
import { addListener } from "./connection";

const RING = 22;
const MOVE_EPS = 0.004;

/** Monitor-normalized cursor -> pixel offset inside a contain-fit viewer. */
export function cursorPixels(cx, cy, vw, vh, fw, fh, crop) {
  const fw2 = fw || vw;
  const fh2 = fh || vh;
  const scale = Math.min(vw / Math.max(1, fw2), vh / Math.max(1, fh2));
  const dispW = Math.max(1, fw2 * scale);
  const dispH = Math.max(1, fh2 * scale);
  const offX = (vw - dispW) / 2;
  const offY = (vh - dispH) / 2;
  const c = crop || { x: 0, y: 0, w: 1, h: 1 };
  const nx = (cx - c.x) / Math.max(0.001, c.w);
  const ny = (cy - c.y) / Math.max(0.001, c.h);
  return {
    x: offX + nx * dispW,
    y: offY + ny * dispH,
    visible: nx >= -0.02 && nx <= 1.02 && ny >= -0.02 && ny <= 1.02,
  };
}

/** Thin dark line around the white ring, so it shows on white pages too. */
export function RingEdge() {
  return <View pointerEvents="none" style={styles.edge} />;
}

export function CursorDot({ x, y }) {
  if (x == null || y == null) return null;
  return (
    <View pointerEvents="none" style={[styles.ring, { left: x - RING / 2, top: y - RING / 2 }]}>
      <RingEdge />
    </View>
  );
}

/** Client-side stream metering (no agent change): counts JPEG bytes seen by
 * the active viewer. feeds from useCursor.feed (only the registered screen
 * handler receives frames, so exactly the displayed stream is measured). */
const statWin = []; // {t, bytes} of the last ~2 s
let statTotal = 0;
let statDropped = 0;

export function trackFrameBytes(n) {
  if (!n) return;
  const now = Date.now();
  statTotal += n;
  statWin.push({ t: now, bytes: n });
  while (statWin.length && now - statWin[0].t > 2000) statWin.shift();
  if (statWin.length > 400) statWin.splice(0, statWin.length - 400);
}

export function trackDropped() {
  statDropped += 1;
}

/** Every frame that reached the active viewer, shown or not. Compared with
 * displayed fps it tells "phone could not decode fast enough" apart from
 * "frames never arrived". */
const recvWin = [];
export function trackReceived() {
  const now = Date.now();
  recvWin.push(now);
  while (recvWin.length && now - recvWin[0] > 2000) recvWin.shift();
  if (recvWin.length > 400) recvWin.splice(0, recvWin.length - 400);
}

/** Latest {t:"streamStats"} from the PC agent (frames/s it sent, skipped as
 * unchanged, held back by a full socket, and average capture+encode ms). */
let pcStats = null;
addListener((event) => {
  if (event.t === "streamStats") pcStats = { ...event, at: Date.now() };
  else if (event.t === "hello" || event.t === "close") pcStats = null;
});

export function useStreamStats() {
  const [s, setS] = useState({ total: statTotal, rate: 0, fps: 0, recv: 0, pc: null, dropped: statDropped });
  useEffect(() => {
    const timer = setInterval(() => {
      const now = Date.now();
      while (statWin.length && now - statWin[0].t > 2000) statWin.shift();
      const sum = statWin.reduce((a, e) => a + e.bytes, 0);
      const dt = statWin.length ? (now - statWin[0].t) / 1000 : 0;
      const span = statWin.length > 1 ? (statWin[statWin.length - 1].t - statWin[0].t) / 1000 : 0;
      while (recvWin.length && now - recvWin[0] > 2000) recvWin.shift();
      const rspan = recvWin.length > 1 ? (recvWin[recvWin.length - 1] - recvWin[0]) / 1000 : 0;
      setS({
        recv: rspan > 0.3 ? Math.round(recvWin.length / rspan) : 0,
        pc: pcStats && now - pcStats.at < 5000 ? pcStats : null,
        total: statTotal,
        rate: dt > 0.2 ? sum / dt : 0,
        fps: span > 0.3 ? Math.round(statWin.length / span) : 0,
        dropped: statDropped,
      });
    }, 1000);
    return () => clearInterval(timer);
  }, []);
  return s;
}
/** Ring driven by shared values: moves on the UI thread, no React render. */
function AnimatedDot({ x, y, shown }) {
  const style = useAnimatedStyle(() => ({
    opacity: shown.value ? 1 : 0,
    transform: [{ translateX: x.value - RING / 2 }, { translateY: y.value - RING / 2 }],
  }));
  return (
    <Animated.View pointerEvents="none" style={[styles.ring, styles.ringOrigin, style]}>
      <RingEdge />
    </Animated.View>
  );
}

/**
 * Cursor ring for a stream view. Position lives in Reanimated shared values,
 * so a moving cursor (fed per frame / per packet) never re-renders the
 * screen that owns the hook (the whole GAME screen, gamepad overlay included).
 */
export function useCursor() {
  const posRef = useRef(null);
  const viewRef = useRef({ w: 0, h: 0 });
  const frameRef = useRef({ w: 0, h: 0 });
  const cropRef = useRef(null);
  const sx = useSharedValue(0);
  const sy = useSharedValue(0);
  const shown = useSharedValue(0);
  const lastPx = useRef({ x: NaN, y: NaN, visible: false });

  // Recomputed on every sample (cheap math) so a layout or frame-size change
  // lands with the next frame; shared values are written only on a change.
  function place() {
    const pos = posRef.current;
    const v = viewRef.current;
    let p = { x: 0, y: 0, visible: false };
    if (pos && v.w && v.h) {
      const f = frameRef.current;
      p = cursorPixels(pos.x, pos.y, v.w, v.h, f.w, f.h, cropRef.current);
    }
    const last = lastPx.current;
    if (p.visible !== last.visible) shown.value = p.visible ? 1 : 0;
    // Not ">= 0.5": the first position is compared with NaN and must count as moved.
    const same = Math.abs(p.x - last.x) < 0.5 && Math.abs(p.y - last.y) < 0.5;
    if (p.visible && !same) {
      sx.value = p.x;
      sy.value = p.y;
      lastPx.current = p;
    } else if (p.visible !== last.visible) {
      lastPx.current = { ...last, visible: p.visible };
    }
  }

  function push(x, y) {
    if (typeof x !== "number" || typeof y !== "number") return;
    const p = posRef.current;
    if (!p || Math.abs(p.x - x) >= MOVE_EPS || Math.abs(p.y - y) >= MOVE_EPS) posRef.current = { x, y };
    place();
  }

  useEffect(() => {
    return addListener((event) => {
      if (event.t === "cur") push(event.cx, event.cy);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function feed(frame) {
    if (frame?.w && frame?.h) frameRef.current = { w: frame.w, h: frame.h };
    if (typeof frame?.cx === "number" && typeof frame?.cy === "number") push(frame.cx, frame.cy);
    if (!frame?._dropped) trackFrameBytes(frame?.jpeg?.length);
  }

  function dot() {
    return <AnimatedDot x={sx} y={sy} shown={shown} />;
  }

  return {
    feed,
    dot,
    viewRef,
    setCrop: (c) => {
      cropRef.current = c;
      place();
    },
  };
}

const styles = StyleSheet.create({
  ring: {
    position: "absolute",
    width: RING,
    height: RING,
    borderRadius: RING / 2,
    borderWidth: 2,
    // Sama dengan COLORS.text; literal karena components.js mengimpor ./cursor (impor COLORS di sini = siklus).
    borderColor: "#fafafa",
    backgroundColor: "transparent",
  },
  ringOrigin: { left: 0, top: 0 },
  // Children start inside the 2 px border: -3 puts this just outside it.
  edge: { position: "absolute", left: -3, top: -3, right: -3, bottom: -3, borderRadius: RING / 2 + 1, borderWidth: 1, borderColor: "rgba(9,9,11,0.7)" },
});
