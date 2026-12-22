// "Panduan gestur": a sheet listing the PAD touchpad gestures. The viewer
// owns the open state; this file only draws the sheet and remembers (on the
// phone) that it has been shown automatically once.
import React from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import * as SecureStore from "expo-secure-store";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Text from "./AppText";
import Sheet, { SheetHead } from "./Sheet";
import { useT } from "./i18n";
import { Card } from "./settingsui";
import { COLORS } from "./theme";

const STORE_GUIDE = "pcremote.gestureguide";

// i18n keys: [gesture, what it does]
const ROWS = [
  ["Geser 1 jari", "Menggerakkan kursor. Cepat untuk jauh, pelan untuk teliti"],
  ["Ketuk 1 jari", "Klik dengan tombol pilihan"],
  ["Ketuk 2 jari", "Klik kanan"],
  ["Ketuk 3 jari", "Klik tengah, misalnya membuka tautan di tab baru"],
  ["Geser 2 jari", "Menggulir ke semua arah"],
  ["Cubit 2 jari", "Zoom di aplikasi PC, misalnya Excel atau Chrome"],
  ["Ketuk 2 kali, tahan, lalu geser", "Menyeret: memilih teks, memindahkan file"],
  ["Tahan Klik kiri sambil menggeser", "Menyeret seperti di touchpad laptop"],
  ["Geser 3 jari ke atas atau bawah", "Task View atau desktop"],
  ["Geser 3 jari ke kiri atau kanan", "Pindah aplikasi, seperti Alt+Tab"],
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
  const t = useT();
  const insets = useSafeAreaInsets();
  return (
    <Sheet visible={visible} onClose={onClose} share={0.82}>
      <SheetHead title={t("Gestur touchpad")} sub={t("Sama seperti touchpad laptop")} onClose={onClose} />
      <ScrollView contentContainerStyle={[styles.list, { paddingBottom: 24 + insets.bottom }]}>
        <Card>
          {ROWS.map(([name, desc]) => (
            <View key={name} style={styles.row} accessible>
              <Text style={styles.name}>{t(name)}</Text>
              <Text style={styles.desc}>{t(desc)}</Text>
            </View>
          ))}
        </Card>
      </ScrollView>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  list: { paddingHorizontal: 16, paddingTop: 8 },
  row: { paddingHorizontal: 16, paddingVertical: 12, gap: 2 },
  name: { color: COLORS.text, fontSize: 16, fontWeight: "500" },
  desc: { color: COLORS.muted, fontSize: 14, lineHeight: 20 },
});
