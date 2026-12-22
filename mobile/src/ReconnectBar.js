/** Shown over the tabs while a lost link is being restored (tabsStay): the
 * tabs keep working underneath, only the PC is out of reach. */
import React from "react";
import { StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";
import Text, { CAP } from "./AppText";
import Button from "./Button";
import { retryConnect, useConnectionStatus } from "./connection";
import { useT } from "./i18n";
import { Pulse, useBarMotion } from "./motion";
import { COLORS } from "./theme";
import { Block } from "./viewer";

const HELP_AFTER = 3; // tries before the hint about the PC side

export default function ReconnectBar({ top }) {
  const t = useT();
  const bar = useBarMotion();
  const st = useConnectionStatus();
  if (st.connected) return null;
  return (
    <View pointerEvents="box-none" style={[styles.wrap, { top }]}>
      <Animated.View {...bar} style={styles.limit}>
        <Block style={styles.card}>
          <Pulse on min={0.35}>
            <View style={styles.dot} />
          </Pulse>
          <View style={styles.texts} accessibilityLiveRegion="polite">
            <Text cap={CAP.control} style={styles.title} numberOfLines={3}>
              {t("Menyambung ulang ke {name}", { name: st.pcName || "PC" })}
            </Text>
            {st.attempts > HELP_AFTER && <Text style={styles.sub}>{t("Pastikan PC menyala dan PC Remote berjalan.")}</Text>}
          </View>
          <Button label={t("Coba sekarang")} onPress={() => retryConnect()} style={styles.btn} />
        </Block>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { position: "absolute", left: 12, right: 12, alignItems: "center", zIndex: 40, elevation: 40 },
  limit: { width: "100%", maxWidth: 420 },
  card: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 60, backgroundColor: COLORS.card, borderWidth: 1, borderColor: COLORS.hi, borderRadius: 16, paddingVertical: 8, paddingLeft: 16, paddingRight: 8 },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: COLORS.warn },
  texts: { flex: 1, minWidth: 0, gap: 2 },
  title: { color: COLORS.text, fontSize: 14, fontWeight: "500" },
  sub: { color: COLORS.muted, fontSize: 12, lineHeight: 16 },
  btn: { paddingHorizontal: 12 },
});
