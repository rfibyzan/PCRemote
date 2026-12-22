/**
 * Single-window stream (idea from Sill). The agent lists app windows with
 * their rect normalized to their monitor ({t:"windows"}); picking one focuses
 * it on the PC, switches to its monitor and zooms the viewer camera onto it
 * (camera.js camForRect), so taps, crops and the cursor ring keep working
 * unchanged. While a window is picked the list is re-read every 2 s and the
 * camera follows the window when it moves or resizes.
 */
import React, { useEffect, useRef, useState } from "react";
import { Alert, StyleSheet, View } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import Text, { CAP } from "./AppText";
import { useT } from "./i18n";
import { PressScale } from "./motion";
import { COLORS } from "./theme";
import { getSel, setSel } from "./controls";
import { msg } from "./protocol";
import { addListener, send } from "./connection";
import { tileName } from "./winbarmath";

const POLL_MS = 2000;

/** Same window, same place? (rect within ~0.2% of the monitor) */
export function sameRect(a, b) {
  if (!a || !b) return false;
  const e = 0.002;
  return a.mon === b.mon && Math.abs(a.x - b.x) < e && Math.abs(a.y - b.y) < e && Math.abs(a.w - b.w) < e && Math.abs(a.h - b.h) < e;
}

/** Next picked-window state after a fresh list: same object (no change), updated, or null (gone). */
export function followWindow(win, list) {
  if (!win) return win;
  const hit = (list || []).find((w) => w.id === win.id);
  if (!hit) return null;
  if (hit.min || hit.mon == null) return { ...win, min: true };
  if (!win.min && sameRect(win, hit) && win.title === hit.title) return win;
  return { ...hit, min: false };
}

/**
 * Hook for the viewer. onMonitor(id) switches the stream source; fitTo(rect)
 * frames the camera on a monitor rect; reset() goes back to Fit.
 */
export function useWindowStream({ win, current, onMonitor, fitTo, reset }) {
  const [list, setList] = useState(null);
  const ref = useRef({ win, current, onMonitor, fitTo });
  ref.current = { win, current, onMonitor, fitTo };

  useEffect(() => {
    return addListener((e) => {
      if (e.t !== "windows" || !Array.isArray(e.list)) return;
      setList(e.list);
      const cur = getSel().win;
      if (!cur) return;
      const next = followWindow(cur, e.list);
      if (next !== cur) setSel({ win: next });
    });
  }, []);

  // Poll while a window is picked (it can move, resize, close).
  useEffect(() => {
    if (!win) return undefined;
    const timer = setInterval(() => send(msg.windows()), POLL_MS);
    return () => clearInterval(timer);
  }, [win?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Frame the camera on the window once its monitor is showing.
  const key = win && !win.min ? `${win.id}:${win.mon}:${win.x}:${win.y}:${win.w}:${win.h}` : "";
  useEffect(() => {
    const r = ref.current;
    if (!key || !r.win) return undefined;
    if (r.win.mon !== r.current) {
      r.onMonitor(r.win.mon);
      return undefined;
    }
    // Small delay so the monitor's aspect/layout is known after a switch.
    const t = setTimeout(() => ref.current.fitTo(ref.current.win), 80);
    return () => clearTimeout(t);
  }, [key, current]);

  function refresh() {
    send(msg.windows());
  }
  function pickWindow(w) {
    send(msg.winAct(w.id, "focus"));
    setSel({ win: { ...w } });
    // A minimized window gets its rect once restored.
    if (w.min) setTimeout(refresh, 450);
  }
  function exit() {
    setSel({ win: null });
    reset();
  }
  return { list, refresh, pickWindow, exit, fitTo: (r) => ref.current.fitTo(r) };
}

/** Thin bar over the stream while a window is picked. Wrap in Block. */
export function WindowBar({ win, onRefit, onExit }) {
  const t = useT();
  function minimize() {
    send(msg.winAct(win.id, "min"));
    onExit();
  }
  function close() {
    Alert.alert(t("Tutup jendela {name}?", { name: tileName(win) }), win.title, [
      { text: t("Batal"), style: "cancel" },
      {
        text: t("Tutup jendela"),
        style: "destructive",
        onPress: () => {
          send(msg.winAct(win.id, "close"));
          onExit();
        },
      },
    ]);
  }
  const tool = (icon, label, onPress, color = COLORS.text) => (
    <PressScale onPress={onPress} style={styles.tool} accessibilityLabel={label}>
      <MaterialCommunityIcons name={icon} size={20} color={color} />
    </PressScale>
  );
  return (
    <View style={styles.bar}>
      <View style={styles.texts}>
        <Text cap={CAP.control} style={styles.title} numberOfLines={1}>
          {win.title}
        </Text>
        {win.min && <Text style={styles.sub}>{t("Sedang dikecilkan")}</Text>}
      </View>
      {tool("fit-to-screen-outline", t("Paskan ke jendela"), onRefit)}
      {tool("window-minimize", t("Kecilkan ke taskbar"), minimize)}
      {tool("window-close", t("Tutup jendela"), close, COLORS.dangerSoft)}
      <PressScale onPress={onExit} style={styles.exit} accessibilityLabel={t("Kembali ke seluruh layar PC")}>
        <Text cap={CAP.control} style={styles.exitText}>{t("Selesai")}</Text>
      </PressScale>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { flexDirection: "row", alignItems: "center", backgroundColor: COLORS.card, borderRadius: 16, padding: 4, paddingLeft: 16 },
  texts: { flex: 1, minWidth: 0 },
  title: { color: COLORS.text, fontSize: 14, fontWeight: "500" },
  sub: { color: COLORS.muted, fontSize: 12 },
  tool: { width: 40, height: 44, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  exit: { minHeight: 44, paddingHorizontal: 12, borderRadius: 12, backgroundColor: COLORS.chip, alignItems: "center", justifyContent: "center" },
  exitText: { color: COLORS.text, fontSize: 14, fontWeight: "600" },
});
