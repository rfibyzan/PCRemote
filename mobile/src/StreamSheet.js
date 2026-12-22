/** "Koneksi dan stream": the PC in use, how the link is doing and every stream
 * setting. Opened from the viewer header, or from the gear in fullscreen. */
import React from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import Text, { CAP } from "./AppText";
import Button from "./Button";
import Sheet from "./Sheet";
import StreamSettings from "./StreamSettings";
import { fmtRate } from "./controls";
import { useT } from "./i18n";
import { useLinkInfo } from "./linkinfo";
import { linkName, whyView } from "./statusview";
import { COLORS } from "./theme";

function Stat({ value, label }) {
  return (
    <View style={styles.stat} accessible accessibilityLabel={`${label}: ${value}`}>
      <Text cap={CAP.control} style={styles.statValue}>{value}</Text>
      <Text style={styles.statLabel}>{label}</Text>
    </View>
  );
}

// Mounted only while the sheet is open: the meters tick every second.
function Body({ onClose }) {
  const t = useT();
  const { st, stream, rtt, view } = useLinkInfo();
  const name = linkName(st.link);
  const line = !st.connected ? t(view.text) : name ? t("Tersambung lewat {link}", { link: name }) : t("Tersambung");
  const why = st.connected ? whyView(stream.why) : null;
  return (
    <>
      <View style={styles.head}>
        <View style={styles.headTexts}>
          <Text style={styles.name} numberOfLines={2} accessibilityRole="header">
            {st.pcName || "PC"}
          </Text>
          <Text style={styles.line}>{line}</Text>
        </View>
        <Button
          label={t("Ganti PC")}
          onPress={() => {
            onClose();
            router.push("/devices");
          }}
        />
      </View>
      {st.connected && (
        <View style={styles.stats}>
          <Stat value={rtt == null ? t("Mengukur") : `${rtt} ms`} label={t("Jeda")} />
          <Stat value={`${stream.fps} / ${stream.eff} fps`} label={t("Gambar")} />
          <Stat value={fmtRate(stream.rate)} label={t("Data")} />
        </View>
      )}
      {!!why && (
        <View style={styles.why}>
          <MaterialCommunityIcons name={why.warn ? "alert-outline" : "information-outline"} size={18} color={why.warn ? COLORS.warn : COLORS.muted} />
          <Text style={styles.whyText}>{t(why.text, why.vars)}</Text>
        </View>
      )}
      <StreamSettings />
    </>
  );
}

export default function StreamSheet({ visible, onClose }) {
  const insets = useSafeAreaInsets();
  return (
    <Sheet visible={visible} onClose={onClose}>
      <ScrollView contentContainerStyle={[styles.content, { paddingBottom: 24 + insets.bottom }]} showsVerticalScrollIndicator={false}>
        <Body onClose={onClose} />
      </ScrollView>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: 16, paddingTop: 4, gap: 16 },
  head: { flexDirection: "row", alignItems: "center", gap: 12, paddingLeft: 4 },
  headTexts: { flex: 1, minWidth: 0, gap: 4 },
  name: { color: COLORS.text, fontSize: 24, lineHeight: 30, fontWeight: "700" },
  line: { color: COLORS.muted, fontSize: 14 },
  stats: { flexDirection: "row", gap: 8, paddingHorizontal: 4 },
  stat: { flex: 1, gap: 2 },
  statValue: { color: COLORS.text, fontSize: 16, fontWeight: "700", fontVariant: ["tabular-nums"] },
  statLabel: { color: COLORS.muted, fontSize: 12 },
  why: { flexDirection: "row", gap: 8, paddingHorizontal: 4 },
  whyText: { flex: 1, color: COLORS.text, fontSize: 14, lineHeight: 20 },
});
