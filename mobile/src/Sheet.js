/** Bottom sheet: rises from the bottom, closes with the handle, a tap beside
 * it or Back. The content draws its own scrolling. `share` = how much of the
 * screen height it may take, `fixed` = always that high. */
import React, { useMemo, useRef } from "react";
import { PanResponder, Pressable, StyleSheet, View, useWindowDimensions } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import Text from "./AppText";
import { useT } from "./i18n";
import { MOTION, MotionModal, MotionPanel, PressScale, move } from "./motion";
import { COLORS } from "./theme";

const CLOSE_AT = 80; // px pulled down before letting go closes the sheet

export default function Sheet({ visible, onClose, share = 0.9, fixed = false, children }) {
  const t = useT();
  const { width, height } = useWindowDimensions();
  const pull = useSharedValue(0);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  // The handle strip follows the finger; the content keeps its own scroll.
  const pan = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onPanResponderGrant: () => {
          pull.value = 0;
        },
        onPanResponderMove: (_, g) => {
          pull.value = Math.max(0, g.dy);
        },
        onPanResponderRelease: (_, g) => {
          const close = g.dy > CLOSE_AT || g.vy > 0.8;
          if (close) closeRef.current();
          pull.value = withTiming(0, move(close ? MOTION.sheetCloseMs : MOTION.settleMs));
        },
        onPanResponderTerminate: () => {
          pull.value = withTiming(0, move(MOTION.settleMs));
        },
      }),
    [pull],
  );
  const pulled = useAnimatedStyle(() => ({ transform: [{ translateY: pull.value }] }));
  const high = Math.round(height * share);
  return (
    <MotionModal visible={visible} kind="sheet" onRequestClose={onClose}>
      <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityRole="button" accessibilityLabel={t("Tutup")} />
      <View style={styles.place} pointerEvents="box-none">
        <MotionPanel style={[{ width: Math.min(width, 520) }, fixed ? { height: high } : { maxHeight: high }]} accessibilityViewIsModal>
          <Animated.View style={[styles.sheet, fixed && styles.fill, pulled]}>
            <View style={styles.grip} {...pan.panHandlers}>
              <View style={styles.handle} />
            </View>
            {children}
          </Animated.View>
        </MotionPanel>
      </View>
    </MotionModal>
  );
}

/** Title row of a sheet: what it is, optional tools, close. */
export function SheetHead({ title, sub, onClose, children }) {
  const t = useT();
  return (
    <View style={styles.head}>
      <View style={styles.headTexts}>
        <Text style={styles.title} accessibilityRole="header">
          {title}
        </Text>
        {!!sub && <Text style={styles.sub}>{sub}</Text>}
      </View>
      {children}
      <SheetTool icon="close" label={t("Tutup")} onPress={onClose} />
    </View>
  );
}

export function SheetTool({ icon, label, onPress, disabled = false }) {
  return (
    <PressScale onPress={onPress} disabled={disabled} style={styles.tool} accessibilityLabel={label} accessibilityState={{ disabled }}>
      <MaterialCommunityIcons name={icon} size={22} color={disabled ? COLORS.dim : COLORS.text} />
    </PressScale>
  );
}

const styles = StyleSheet.create({
  place: { flex: 1, alignItems: "center", justifyContent: "flex-end" },
  sheet: { flexShrink: 1, backgroundColor: COLORS.bg, borderTopLeftRadius: 24, borderTopRightRadius: 24, overflow: "hidden" },
  fill: { flex: 1 },
  grip: { height: 24, alignItems: "center", justifyContent: "center" },
  handle: { width: 44, height: 4, borderRadius: 2, backgroundColor: COLORS.dim },
  head: { flexDirection: "row", alignItems: "center", paddingLeft: 20, paddingRight: 8, paddingBottom: 8 },
  headTexts: { flex: 1, minWidth: 0, gap: 2 },
  title: { color: COLORS.text, fontSize: 24, lineHeight: 30, fontWeight: "700" },
  sub: { color: COLORS.muted, fontSize: 14 },
  tool: { width: 44, height: 44, borderRadius: 12, alignItems: "center", justifyContent: "center" },
});
