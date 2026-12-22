/** The pill under the viewer: pull it down (or tap it) and the control area
 * folds away, so the picture gets the space; the same again brings it back.
 * It follows the finger, then settles without a bounce. */
import React, { useEffect, useMemo, useRef } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, { runOnJS, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { useT } from "./i18n";
import { EASE, MOTION, move } from "./motion";
import { foldProgress, foldTarget } from "./motionmath";
import { HANDLE_H } from "./tablayout";
import { COLORS } from "./theme";

/** Share of the control area that is open (0..1), and its animated height. */
export function useFold({ open, height, onSettled }) {
  const p = useSharedValue(open ? 1 : 0);
  const settledRef = useRef(null);
  settledRef.current = onSettled;
  const settled = useRef(() => settledRef.current?.()).current;
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    p.value = withTiming(open ? 1 : 0, move(MOTION.settleMs), (fin) => {
      if (fin) runOnJS(settled)();
    });
  }, [open, p, settled]);
  const style = useAnimatedStyle(() => ({ height: p.value * height }));
  return { p, style, settled };
}

export default function ViewerHandle({ fold, open, height, onChange }) {
  const t = useT();
  const { p, settled } = fold;
  const start = useSharedValue(1);
  const cbRef = useRef(null);
  cbRef.current = onChange;
  const change = useRef((v) => cbRef.current?.(v)).current;
  const pan = useMemo(
    () =>
      Gesture.Pan()
        .activeOffsetY([-6, 6])
        .hitSlop({ top: 12, bottom: 12 })
        .onStart(() => {
          start.value = p.value;
        })
        .onUpdate((e) => {
          p.value = foldProgress(start.value, e.translationY, height);
        })
        .onEnd((e) => {
          const to = foldTarget(p.value, e.velocityY);
          p.value = withTiming(to, { duration: MOTION.settleMs, easing: EASE }, (fin) => {
            if (fin) runOnJS(settled)();
          });
          runOnJS(change)(to === 1);
        }),
    [change, height, p, settled, start],
  );
  return (
    <GestureDetector gesture={pan}>
      <View collapsable={false}>
        <Pressable
          onPress={() => onChange(!open)}
          hitSlop={{ top: 12, bottom: 12 }}
          style={styles.zone}
          accessibilityRole="button"
          accessibilityLabel={open ? t("Perbesar gambar") : t("Tampilkan kontrol")}
          accessibilityState={{ expanded: open }}
        >
          {({ pressed }) => <View style={[styles.pill, pressed && styles.pillOn]} />}
        </Pressable>
      </View>
    </GestureDetector>
  );
}

/** The control area itself. Its content keeps a fixed height, so nothing
 * inside is squeezed while the area folds. */
export function FoldArea({ fold, open, height, children }) {
  return (
    <Animated.View style={[styles.area, fold.style]} pointerEvents={open ? "auto" : "none"} importantForAccessibility={open ? "auto" : "no-hide-descendants"}>
      <View style={{ height }}>{children}</View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  zone: { height: HANDLE_H, alignItems: "center", justifyContent: "center" },
  pill: { width: 44, height: 4, borderRadius: 2, backgroundColor: COLORS.dim },
  pillOn: { backgroundColor: COLORS.text },
  area: { overflow: "hidden" },
});
