/** Scroll direction/speed preference + the scroll rail on the viewer's edge.
 *
 * One preference (pcremote.scroll, SecureStore) drives BOTH the rail and
 * two-finger scroll on the touchpad. Default = natural (content follows the
 * finger, like a phone); "Terbalik" = old mouse-wheel feel.
 *
 * The rail keeps its own state (thumb, notch pill) so a drag never
 * re-renders the whole ViewerPanel.
 */
import React, { useEffect, useRef, useState } from "react";
import { StyleSheet, Vibration, View } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import Text, { CAP } from "./AppText";
import Reanimated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import * as SecureStore from "expo-secure-store";
import { COLORS } from "./theme";
import { useT } from "./i18n";
import { MOTION, PressScale, move } from "./motion";
import { STORE_SCROLL, msg } from "./protocol";
import { send } from "./connection";
import { registerSetting, settingChanged } from "./settingsync";
import { FLING_MIN, clampThumb, flingStep, makeNotchCounter, normScroll, wheelFromSwipe } from "./scrollmath";

// ---- preference store -------------------------------------------------------
let pref = normScroll(null);
const listeners = new Set();
let loaded = false;

function emit() {
  for (const l of listeners) l(pref);
}

async function loadPref() {
  if (loaded) return;
  loaded = true;
  try {
    const raw = await SecureStore.getItemAsync(STORE_SCROLL);
    if (raw) {
      pref = normScroll(JSON.parse(raw));
      emit();
    }
  } catch {
    // keep defaults
  }
}

export function getScrollPref() {
  return pref;
}

export function setScrollPref(patch) {
  pref = normScroll({ ...pref, ...patch });
  emit();
  SecureStore.setItemAsync(STORE_SCROLL, JSON.stringify(pref)).catch(() => {});
  settingChanged("scroll", pref);
}

registerSetting("scroll", {
  read: async () => {
    const raw = await SecureStore.getItemAsync(STORE_SCROLL);
    return raw ? JSON.parse(raw) : null;
  },
  apply: (v) => {
    loaded = true;
    pref = normScroll(v);
    emit();
    SecureStore.setItemAsync(STORE_SCROLL, JSON.stringify(pref)).catch(() => {});
  },
});

export function useScrollPref() {
  const [p, setP] = useState(pref);
  useEffect(() => {
    listeners.add(setP);
    loadPref();
    setP(pref);
    return () => listeners.delete(setP);
  }, []);
  return p;
}

/** Touchpad two-finger scroll (finger delta already scaled by the caller). */
export function sendSwipeScroll(dx, dy, gain = 1) {
  const w = wheelFromSwipe(dx, dy, pref, gain);
  if (w.dx || w.dy) send(msg.scroll(w.dx, w.dy));
}

// ---- Bar strip ----------------------------------------------------------------
const BAR_GAIN = 5; // wheel units per px at speed 1 (same feel as before)
const THUMB_H = 56;
const BTN_STEP = 240; // the end buttons = two notches, always page up / page down

/** Drag-to-wheel on a track: notches while dragging, fling after release. */
function useWheelDrag() {
  const thumbY = useSharedValue(0);
  const trackH = useRef(0);
  const drag = useRef(null);
  const fling = useRef(null);
  const notches = useRef(makeNotchCounter());
  const pillTimer = useRef(null);
  const [pill, setPill] = useState(0); // signed notch count shown while scrolling

  useEffect(
    () => () => {
      stopFling();
      if (pillTimer.current) clearTimeout(pillTimer.current);
    },
    [],
  );

  function stopFling() {
    if (fling.current) {
      clearInterval(fling.current);
      fling.current = null;
    }
  }

  function bumpPill(n) {
    if (!n) return;
    setPill((v) => (Math.sign(v) === Math.sign(n) ? v + n : n));
    if (pillTimer.current) clearTimeout(pillTimer.current);
    pillTimer.current = setTimeout(() => setPill(0), 900);
  }

  function wheel(dyFinger, haptic) {
    const w = wheelFromSwipe(0, dyFinger, getScrollPref(), BAR_GAIN);
    if (!w.dy) return;
    send(msg.scroll(0, w.dy));
    const n = notches.current.add(w.dy);
    if (n) {
      bumpPill(n);
      if (haptic) Vibration.vibrate(6);
    }
  }

  function onStart(e) {
    stopFling();
    notches.current.reset();
    const t = e.nativeEvent.touches?.[0];
    const y = t ? t.pageY : 0;
    drag.current = { y0: y, y, t: Date.now(), v: 0 };
  }

  function onMove(e) {
    const st = drag.current;
    const t = e.nativeEvent.touches?.[0];
    if (!st || !t) return;
    const dy = t.pageY - st.y;
    const now = Date.now();
    const dt = Math.max(1, now - st.t);
    st.v = st.v * 0.6 + (dy / dt) * 0.4; // smoothed px/ms
    st.y = t.pageY;
    st.t = now;
    thumbY.value = clampThumb(t.pageY - st.y0, trackH.current, THUMB_H);
    if (dy) wheel(dy, true);
  }

  function onEnd() {
    const st = drag.current;
    drag.current = null;
    thumbY.value = withTiming(0, move(MOTION.settleMs));
    if (!st || Date.now() - st.t > 80 || Math.abs(st.v) < FLING_MIN) return;
    let v = st.v;
    stopFling();
    const started = Date.now();
    fling.current = setInterval(() => {
      v = flingStep(v, 16);
      if (!v || Date.now() - started > 1500) {
        stopFling();
        return;
      }
      wheel(v * 16, false);
    }, 16);
  }

  const thumbStyle = useAnimatedStyle(() => ({ transform: [{ translateY: thumbY.value }] }));
  return { onStart, onMove, onEnd, thumbStyle, trackH, pill };
}

/** Touch zone of the idle rail (wider than what is drawn) and its open width. */
export const RAIL_ZONE = 26;
export const RAIL_W = 44;
const RAIL_HIDE_MS = 1500;
const SCROLL_ACTIONS = [{ name: "increment" }, { name: "decrement" }];

/**
 * Scroll rail on the viewer's right edge, always there (no menu trip).
 * Idle it is a thin handle; touching it opens the full rail (up, drag track,
 * down) until it has been left alone for a moment. Dragging scrolls the PC
 * like the old left bar: notches while moving, a fling after release.
 */
export function EdgeRail({ style }) {
  const t = useT();
  useScrollPref(); // load early; reads use getScrollPref()
  const w = useWheelDrag();
  const [open, setOpen] = useState(false);
  const hideT = useRef(null);
  useEffect(() => () => hideT.current && clearTimeout(hideT.current), []);

  function hold() {
    if (hideT.current) clearTimeout(hideT.current);
    hideT.current = null;
    setOpen(true);
  }
  function letGo() {
    if (hideT.current) clearTimeout(hideT.current);
    hideT.current = setTimeout(() => setOpen(false), RAIL_HIDE_MS);
  }
  function step(dy) {
    hold();
    send(msg.scroll(0, dy));
    letGo();
  }
  const down = w.pill < 0; // negative wheel = view moves down the page

  return (
    <View style={[styles.railZone, { width: open ? RAIL_W : RAIL_ZONE }, style]} pointerEvents="box-none">
      <View style={[styles.rail, open && styles.railOpen]}>
        {open && (
          <PressScale onPress={() => step(BTN_STEP)} style={styles.railBtn} accessibilityLabel={t("Gulir ke atas")}>
            <MaterialCommunityIcons name="chevron-up" size={24} color={COLORS.text} />
          </PressScale>
        )}
        <View
          style={styles.railTrack}
          onLayout={(e) => (w.trackH.current = e.nativeEvent.layout.height)}
          onTouchStart={(e) => {
            hold();
            w.onStart(e);
          }}
          onTouchMove={w.onMove}
          onTouchEnd={() => {
            w.onEnd();
            letGo();
          }}
          onTouchCancel={() => {
            w.onEnd();
            letGo();
          }}
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel={t("Gulir layar PC")}
          accessibilityActions={SCROLL_ACTIONS}
          onAccessibilityAction={(e) => step(e.nativeEvent.actionName === "increment" ? BTN_STEP : -BTN_STEP)}
        >
          <Reanimated.View style={[open ? styles.railThumb : styles.railIdle, w.thumbStyle]} pointerEvents="none" />
        </View>
        {open && (
          <PressScale onPress={() => step(-BTN_STEP)} style={styles.railBtn} accessibilityLabel={t("Gulir ke bawah")}>
            <MaterialCommunityIcons name="chevron-down" size={24} color={COLORS.text} />
          </PressScale>
        )}
      </View>
      {w.pill !== 0 && (
        <View style={styles.railPill} pointerEvents="none">
          <MaterialCommunityIcons name={down ? "arrow-down" : "arrow-up"} size={16} color={COLORS.text} />
          <Text cap={CAP.dense} style={styles.pillText}>{Math.abs(w.pill)}</Text>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  railZone: { position: "absolute", right: 0, top: 8, bottom: 8, alignItems: "flex-end" },
  rail: { flex: 1, width: RAIL_ZONE, alignItems: "center", borderRadius: 12 },
  railOpen: { width: RAIL_W, backgroundColor: COLORS.card },
  railBtn: { width: RAIL_W, height: 44, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  railTrack: { flex: 1, alignSelf: "stretch", marginVertical: 4, alignItems: "center", justifyContent: "center" },
  railIdle: { width: 5, height: 72, borderRadius: 3, backgroundColor: "rgba(255,255,255,0.32)" },
  railThumb: { width: 26, height: THUMB_H, borderRadius: 13, backgroundColor: COLORS.text },
  railPill: { position: "absolute", right: RAIL_W + 6, top: "45%", flexDirection: "row", alignItems: "center", gap: 4, backgroundColor: COLORS.card, borderRadius: 12, paddingVertical: 6, paddingHorizontal: 12 },
  pillText: { color: COLORS.text, fontSize: 14, fontWeight: "600", fontVariant: ["tabular-nums"] },
});
