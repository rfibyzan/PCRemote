/** Header over the viewer: PC name with the link status (tap = "Koneksi dan
 * stream") and the screen picker. Same height on PAD / TYPE / WIN. */
import React from "react";
import { Pressable, StyleSheet, View, useWindowDimensions } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import Text, { CAP } from "./AppText";
import { useConnectionStatus } from "./connection";
import { useT } from "./i18n";
import { useLinkInfo } from "./linkinfo";
import { Pulse, SlideTabs } from "./motion";
import { HEADER_H, NARROW, SIDE } from "./tablayout";
import { COLORS } from "./theme";

const DOT = { ok: COLORS.ok, slow: COLORS.warn, off: COLORS.warn };

function StatusLine() {
  const t = useT();
  const { width } = useWindowDimensions();
  const { view } = useLinkInfo();
  return (
    <View style={styles.status}>
      <Pulse on={view.retrying} min={0.35}>
        <View style={[styles.dot, { backgroundColor: DOT[view.level] }]} />
      </Pulse>
      <Text cap={1} style={[styles.statusText, width < NARROW && styles.statusTight]} numberOfLines={1}>
        {view.level === "ok" && !view.vars?.ms ? t("Tersambung") : t(view.text, view.vars)}
      </Text>
    </View>
  );
}

function ScreenPicker({ monitors, current, onPick }) {
  const t = useT();
  const { width } = useWindowDimensions();
  const list = monitors || [];
  const byKey = new Map(list.map((m, i) => [String(m.id), { ...m, n: Number.isFinite(Number(m.id)) ? Number(m.id) + 1 : i + 1 }]));
  // "Semua" shows the same picture as the only screen: offer it from two up.
  const items = [...byKey.keys(), ...(list.length > 1 || String(current) === "all" ? ["all"] : []), "cam"];
  const name = (k) => {
    if (k === "all") return t("Semua layar");
    if (k === "cam") return t("Kamera PC");
    const m = byKey.get(k);
    return m.primary ? t("Layar {n}, utama", { n: m.n }) : t("Layar {n}", { n: m.n });
  };
  return (
    <View style={[styles.pickerBox, { maxWidth: Math.round(width * 0.56) }]}>
      <SlideTabs
        scroll={items.length > 4}
        kind="radio"
        label={t("Pilih layar")}
        items={items}
        value={String(current)}
        onChange={(k) => onPick(byKey.has(k) ? byKey.get(k).id : k)}
        style={styles.picker}
        tabStyle={[styles.pick, width < NARROW && styles.pickTight]}
        activeColor={COLORS.hi}
        radius={8}
        labelOf={name}
        renderLabel={(k, on) =>
          k === "cam" ? (
            <MaterialCommunityIcons name="camera-outline" size={20} color={on ? COLORS.text : COLORS.muted} />
          ) : (
            <Text cap={1} style={[styles.pickText, on && styles.pickOn]} numberOfLines={1}>
              {k === "all" ? t("Semua") : byKey.get(k).n}
            </Text>
          )
        }
      />
    </View>
  );
}

export default function ViewerHeader({ onOpen, monitors, current, onPick }) {
  const t = useT();
  const { pcName } = useConnectionStatus();
  return (
    <View style={styles.header}>
      <Pressable
        onPress={onOpen}
        style={({ pressed }) => [styles.pc, pressed && styles.pressed]}
        accessibilityRole="button"
        accessibilityHint={t("Membuka koneksi dan pengaturan stream")}
      >
        <View style={styles.nameRow}>
          <Text cap={CAP.dense} style={styles.name} numberOfLines={1}>
            {pcName || "PC"}
          </Text>
          <MaterialCommunityIcons name="chevron-down" size={18} color={COLORS.muted} />
        </View>
        <StatusLine />
      </Pressable>
      <ScreenPicker monitors={monitors} current={current} onPick={onPick} />
    </View>
  );
}

const styles = StyleSheet.create({
  header: { height: HEADER_H, flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: SIDE },
  pc: { flex: 1, minWidth: 0, minHeight: 48, justifyContent: "center", gap: 2 },
  pressed: { opacity: 0.72 },
  nameRow: { flexDirection: "row", alignItems: "center", gap: 4 },
  name: { color: COLORS.text, fontSize: 16, fontWeight: "700", flexShrink: 1 },
  status: { flexDirection: "row", alignItems: "center", gap: 6 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  statusText: { color: COLORS.muted, fontSize: 14, flexShrink: 1, fontVariant: ["tabular-nums"] },
  statusTight: { fontSize: 12 },
  pickerBox: { flexShrink: 0, backgroundColor: COLORS.card, borderRadius: 12, overflow: "hidden" },
  picker: { flexDirection: "row", padding: 4, height: 44 },
  pick: { minWidth: 38, height: 36, paddingHorizontal: 9, alignItems: "center", justifyContent: "center" },
  pickTight: { minWidth: 32, paddingHorizontal: 5 },
  pickText: { color: COLORS.muted, fontSize: 14, fontWeight: "500" },
  pickOn: { color: COLORS.text, fontWeight: "600" },
});
