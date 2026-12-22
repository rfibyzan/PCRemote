/** Menu of a held item (shortcut tile, window, sent text): what it is on top,
 * one row per action. Opens a little out of the held point.
 * actions = [{id, icon, label, onPress, danger, disabled}] */
import React from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import Text from "./AppText";
import { useT } from "./i18n";
import { MotionModal, MotionPanel, useLatched } from "./motion";
import { COLORS } from "./theme";

/** Screen point of a long press, for `from`. */
export function pressPoint(e) {
  return e?.nativeEvent ? { x: e.nativeEvent.pageX, y: e.nativeEvent.pageY } : null;
}

export default function ActionMenu({ item, from, onClose }) {
  const t = useT();
  const shown = useLatched(item);
  return (
    <MotionModal visible={!!item} onRequestClose={onClose}>
      <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityRole="button" accessibilityLabel={t("Tutup menu")} />
      <View style={styles.place} pointerEvents="box-none">
        {!!shown && (
          <MotionPanel from={from} style={styles.menu} accessibilityViewIsModal>
            <View style={styles.head}>
              {shown.art || (
                <View style={styles.icon}>
                  <MaterialCommunityIcons name={shown.icon} size={24} color={COLORS.text} />
                </View>
              )}
              <View style={styles.headTexts}>
                <Text style={styles.title} numberOfLines={2} accessibilityRole="header">
                  {shown.title}
                </Text>
                {!!shown.sub && (
                  <Text style={styles.sub} numberOfLines={2}>
                    {shown.sub}
                  </Text>
                )}
              </View>
            </View>
            {shown.actions.map((a) => (
              <Pressable
                key={a.id}
                disabled={a.disabled}
                onPress={() => {
                  onClose();
                  a.onPress();
                }}
                style={({ pressed }) => [styles.item, pressed && styles.itemOn, a.disabled && styles.off]}
                accessibilityRole="menuitem"
                accessibilityState={{ disabled: !!a.disabled }}
              >
                <MaterialCommunityIcons name={a.icon} size={22} color={a.danger ? COLORS.dangerSoft : COLORS.text} />
                <Text style={[styles.itemText, a.danger && styles.danger]}>{a.label}</Text>
              </Pressable>
            ))}
          </MotionPanel>
        )}
      </View>
    </MotionModal>
  );
}

const styles = StyleSheet.create({
  place: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },
  menu: { width: "100%", maxWidth: 360, backgroundColor: COLORS.card, borderRadius: 24, padding: 8 },
  head: { flexDirection: "row", alignItems: "center", gap: 12, padding: 8, paddingBottom: 12 },
  icon: { width: 48, height: 48, borderRadius: 16, backgroundColor: COLORS.chip, alignItems: "center", justifyContent: "center" },
  headTexts: { flex: 1, minWidth: 0, gap: 2 },
  title: { color: COLORS.text, fontSize: 16, fontWeight: "600" },
  sub: { color: COLORS.muted, fontSize: 14 },
  item: { flexDirection: "row", alignItems: "center", gap: 16, minHeight: 48, paddingHorizontal: 12, borderRadius: 16 },
  itemOn: { backgroundColor: COLORS.chip },
  off: { opacity: 0.35 },
  itemText: { color: COLORS.text, fontSize: 16, flexShrink: 1 },
  danger: { color: COLORS.dangerSoft },
});
