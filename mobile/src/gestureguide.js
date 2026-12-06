// "Panduan gestur": a sheet listing the PAD touchpad gestures. The viewer
// owns the open state; this file only draws the sheet and remembers (on the
// phone) that it has been shown automatically once.
import React from "react";
import { Pressable, ScrollView, StyleSheet, View, useWindowDimensions } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import * as SecureStore from "expo-secure-store";
import Text from "./AppText";
import { COLORS } from "./components";
import { MotionModal, MotionPanel } from "./motion";

const STORE_GUIDE = "pcremote.gestureguide";

const ROWS = [
  ["1 jari geser", "Gerak kursor · cepat = jauh, pelan = presisi"],
  ["Tap 1 jari / 2 jari", "Klik (tombol pilihan) / klik kanan"],
  ["2 jari geser", "Scroll & geser ke samping · meluncur saat dilepas"],
  ["Cubit 2 jari", "Zoom in / out di aplikasi PC (Excel, Chrome, Figma)"],
  ["Tap 2× lalu tahan & geser", "Seret: pilih teks, pindah file, ubah ukuran"],
  ["Tahan Klik kiri & geser", "Seret seperti tombol fisik touchpad"],
  ["Tap 3 jari", "Klik tengah (buka link di tab baru)"],
  ["3 jari ke atas / bawah", "Task View / tampilkan desktop"],
  ["3 jari ke kiri / kanan", "Pindah aplikasi (seperti Alt + Tab)"],
];

/** True until the guide has been auto-shown once on this phone. */
export async function shouldAutoShowGuide() {
  try {
    return (await SecureStore.getItemAsync(STORE_GUIDE)) !== "1";
  } catch {
    return false;
  }
}

export function markGuideShown() {
  SecureStore.setItemAsync(STORE_GUIDE, "1").catch(() => {});
}

export default function GestureGuide({ visible, onClose }) {
  const { width } = useWindowDimensions();
  const sheetW = Math.min(width, 560);
  return (
    <MotionModal visible={visible} dim={0.5} onRequestClose={onClose}>
      <Pressable style={styles.shade} onPress={onClose}>
        <MotionPanel kind="sheet" style={[styles.sheet, { width: sheetW }]}>
          <Pressable style={styles.fill} onPress={() => {}}>
            <View style={styles.grip} />
            <View style={styles.titleRow}>
              <View style={styles.titleCol}>
                <Text style={styles.title}>Gestur touchpad</Text>
                <Text style={styles.sub}>Sama seperti touchpad laptop</Text>
              </View>
              <Pressable onPress={onClose} hitSlop={10} accessibilityLabel="Tutup">
                <MaterialCommunityIcons name="close" size={21} color={COLORS.muted} />
              </Pressable>
            </View>
            <ScrollView contentContainerStyle={styles.list}>
              {ROWS.map(([name, desc]) => (
                <View key={name} style={styles.row}>
                  <Text style={styles.rowTitle}>{name}</Text>
                  <Text style={styles.rowDesc}>{desc}</Text>
                </View>
              ))}
            </ScrollView>
          </Pressable>
        </MotionPanel>
      </Pressable>
    </MotionModal>
  );
}

const styles = StyleSheet.create({
  shade: { flex: 1, justifyContent: "flex-end", alignItems: "center" },
  fill: { flexShrink: 1 },
  sheet: {
    maxHeight: "82%",
    backgroundColor: COLORS.card,
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    borderTopWidth: 1,
    borderTopColor: COLORS.line,
    borderLeftWidth: 1,
    borderLeftColor: COLORS.line,
    borderRightWidth: 1,
    borderRightColor: COLORS.line,
    paddingHorizontal: 11,
    paddingBottom: 12,
    overflow: "hidden",
  },
  grip: { alignSelf: "center", width: 40, height: 4, borderRadius: 2, backgroundColor: COLORS.line, marginTop: 7 },
  titleRow: { flexDirection: "row", alignItems: "center", gap: 16, paddingHorizontal: 6, paddingTop: 10, paddingBottom: 10 },
  titleCol: { flex: 1 },
  title: { color: COLORS.text, fontSize: 17, fontWeight: "700" },
  sub: { color: COLORS.muted, fontSize: 13, marginTop: 2 },
  list: { paddingBottom: 8 },
  row: { paddingHorizontal: 6, paddingVertical: 9, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: COLORS.line },
  rowTitle: { color: COLORS.text, fontSize: 14, fontWeight: "600" },
  rowDesc: { color: COLORS.muted, fontSize: 13, marginTop: 2 },
});
