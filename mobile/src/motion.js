/** Shared motion: one ease-out curve, no bounce, exits shorter than enters.
 * With Android "Remove animations" nothing travels or scales: panels and
 * swaps fade, highlights and switches jump.
 * Nothing here blocks input: touches pass while a panel animates. */
import React, { createContext, useContext, useEffect, useRef, useState } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, View, useWindowDimensions } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import Animated, {
  Easing,
  FadeIn,
  FadeOut,
  LayoutAnimationConfig,
  ReduceMotion,
  cancelAnimation,
  interpolate,
  interpolateColor,
  runOnJS,
  withRepeat,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { COLORS } from "./theme";
import { MOTION, panelFrame, panelMs, towards } from "./motionmath";

export { MOTION };

export const EASE = Easing.bezierFn(...MOTION.ease);

/** Timing that finishes at once under reduced motion (travel, scale, size). */
export const move = (ms) => ({ duration: ms, easing: EASE });
/** Timing for opacity: it also runs under reduced motion. */
export const fade = (ms) => ({ duration: ms, easing: EASE, reduceMotion: ReduceMotion.Never });

/** Keeps children mounted until the close animation ends; progress 0..1. */
export function useMountMotion(visible, kind = "pop") {
  const reduce = useReducedMotion();
  const [mounted, setMounted] = useState(visible);
  const p = useSharedValue(0);
  const k = reduce ? "fade" : kind;
  useEffect(() => {
    if (visible) {
      setMounted(true);
      p.value = withTiming(1, fade(panelMs(k, true)));
    } else {
      p.value = withTiming(0, fade(panelMs(k, false)), (fin) => {
        if (fin) runOnJS(setMounted)(false);
      });
    }
  }, [visible, k, p]);
  return { mounted, p, reduce, kind };
}

/** Holds the last non-null value so a panel can fade out with its content. */
export function useLatched(value) {
  const ref = useRef(value);
  if (value != null) ref.current = value;
  return value ?? ref.current;
}

const Ctx = createContext({ p: null, reduce: true, kind: "pop" });

/** Modal with an animated dim layer. Put a MotionPanel inside; it takes the
 * modal's `kind` ("pop" or "sheet"). The dim is drawn here, not by children. */
export function MotionModal({ visible, onRequestClose, kind = "pop", dim = 0.65, children }) {
  const m = useMountMotion(visible, kind);
  const dimStyle = useAnimatedStyle(() => ({ opacity: m.p.value }));
  return (
    <Modal
      visible={m.mounted}
      transparent
      animationType="none"
      statusBarTranslucent
      navigationBarTranslucent
      supportedOrientations={["portrait", "landscape"]}
      onRequestClose={onRequestClose}
    >
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: `rgba(0,0,0,${dim})` }, dimStyle]} />
      <Ctx.Provider value={m}>{children}</Ctx.Provider>
    </Modal>
  );
}

/** kind: "sheet" (rises from the bottom), "pop" (grows from 97% at origin),
 * "fade". origin: a transformOrigin string such as "top right".
 * from: {x, y} screen point (pageX/pageY of the press) to grow out of. */
export function MotionPanel({ kind, origin = "center", from = null, style, children, ...rest }) {
  const ctx = useContext(Ctx);
  const { p, reduce } = ctx;
  const { width, height } = useWindowDimensions();
  // from: the screen point a menu was opened at (a held tile). The panel is
  // centred, so it starts a little toward that point.
  const k = reduce ? "fade" : from ? "touch" : kind || ctx.kind;
  const d = from ? towards(from.x - width / 2, from.y - height / 2) : { x: 0, y: 0 };
  const dx = d.x;
  const dy = d.y;
  const anim = useAnimatedStyle(() => {
    const v = p ? p.value : 1;
    const f = panelFrame(k, v, height, dx, dy);
    return { opacity: f.opacity, transform: [{ translateX: f.x }, { translateY: f.y }, { scale: f.scale }] };
  });
  return (
    <Animated.View {...rest} style={[style, { transformOrigin: origin }, anim]}>
      {children}
    </Animated.View>
  );
}

/** Inline (non-modal) panel that appears/disappears with the same motion. */
export function MotionView({ visible, kind = "pop", origin = "center", style, children, ...rest }) {
  const m = useMountMotion(visible, kind);
  if (!m.mounted) return null;
  return (
    <Ctx.Provider value={m}>
      <MotionPanel origin={origin} style={style} {...rest}>
        {children}
      </MotionPanel>
    </Ctx.Provider>
  );
}

// Keys that place a button in its parent; they stay on the outer Pressable.
// Everything else (background, padding, border, inner layout) is drawn by the
// inner Animated.View, which is what scales.
const OUTER_KEYS = new Set([
  "flex", "flexGrow", "flexShrink", "flexBasis", "alignSelf",
  "margin", "marginTop", "marginBottom", "marginLeft", "marginRight", "marginHorizontal", "marginVertical", "marginStart", "marginEnd",
  "position", "top", "bottom", "left", "right", "start", "end", "zIndex",
  "width", "height", "minWidth", "maxWidth", "minHeight", "maxHeight", "aspectRatio",
]);

const EMPTY = [{}, {}];
function splitStyle(style) {
  if (!style) return EMPTY;
  const flat = StyleSheet.flatten(style) || {};
  const outer = {};
  const inner = {};
  for (const k in flat) (OUTER_KEYS.has(k) ? outer : inner)[k] = flat[k];
  return [outer, inner];
}

/** A button that shrinks a touch while held. An animated Pressable drops its
 * style on this RN/Reanimated build (buttons lost their background), so the
 * Pressable stays plain and an inner Animated.View draws the button and
 * scales. `style` may be a function of { pressed }. */
export function PressScale({ style, onPressIn, onPressOut, scaleTo = MOTION.pressScale, children, ...rest }) {
  const reduce = useReducedMotion();
  const s = useSharedValue(0);
  const anim = useAnimatedStyle(() => ({ transform: [{ scale: 1 - (1 - scaleTo) * s.value }] }));
  const fnStyle = typeof style === "function";
  // Pressable already tracks `pressed`; split the resting style once per
  // render (layout keys never depend on pressed) and only re-split while held.
  const [outer, innerRest] = splitStyle(fnStyle ? style({ pressed: false }) : style);
  return (
    <Pressable
      accessibilityRole="button"
      {...rest}
      onPressIn={(e) => {
        if (!reduce) s.value = withTiming(1, move(MOTION.pressMs));
        onPressIn?.(e);
      }}
      onPressOut={(e) => {
        if (!reduce) s.value = withTiming(0, move(MOTION.pressMs));
        onPressOut?.(e);
      }}
      style={outer}
    >
      {({ pressed }) => (
        <Animated.View style={[styles.fill, pressed && fnStyle ? splitStyle(style({ pressed }))[1] : innerRest, pressed && !fnStyle && styles.held, anim]}>
          {typeof children === "function" ? children({ pressed }) : children}
        </Animated.View>
      )}
    </Pressable>
  );
}

/** Layout-animation entering preset: pass as entering={popIn}. Reanimated
 * skips it when the system asks for reduced motion. */
export function popIn() {
  "worklet";
  return {
    initialValues: { opacity: 0, transform: [{ scale: MOTION.popFrom }] },
    animations: {
      opacity: withTiming(1, { duration: MOTION.openMs, easing: EASE }),
      transform: [{ scale: withTiming(1, { duration: MOTION.openMs, easing: EASE }) }],
    },
  };
}

// Strips are 36 to 44 high with 4 around them: this makes 44 to touch.
const TAB_SLOP = { top: 4, bottom: 4 };
const ROLES = { tab: ["tablist", "tab"], radio: ["radiogroup", "radio"] };

/** Segments whose highlight slides to the chosen one while the content
 * changes at once. The first position and any re-measure (rotation, longer
 * text) are placed without animation. renderLabel(item, active) draws each
 * segment; tabStyle may be a function of (item, active). `kind` is "tab"
 * (switches what is shown) or "radio" (picks a value). `scroll` lets the row
 * scroll sideways and keeps the chosen segment in view. */
export function SlideTabs({
  items,
  value,
  onChange,
  onReselect,
  style,
  tabStyle,
  activeColor = COLORS.hi,
  radius = 8,
  renderLabel,
  kind = "radio",
  label,
  labelOf,
  isDisabled,
  scroll = false,
}) {
  const reduce = useReducedMotion();
  const [boxes, setBoxes] = useState({});
  const box = boxes[value];
  const x = useSharedValue(0);
  const y = useSharedValue(0);
  const w = useSharedValue(0);
  const h = useSharedValue(0);
  const placedFor = useRef(null);
  const scroller = useRef(null);
  const viewW = useRef(0);
  const bx = box?.x;
  const by = box?.y;
  const bw = box?.w;
  const bh = box?.h;
  useEffect(() => {
    if (bw === undefined) return;
    const slide = placedFor.current !== null && placedFor.current !== value;
    placedFor.current = value;
    const go = (v) => (slide ? withTiming(v, move(MOTION.moveMs)) : v);
    x.value = go(bx);
    y.value = go(by);
    w.value = go(bw);
    h.value = go(bh);
    if (viewW.current) scroller.current?.scrollTo({ x: Math.max(0, bx + bw / 2 - viewW.current / 2), animated: slide && !reduce });
  }, [value, bx, by, bw, bh, reduce, x, y, w, h]);
  const anim = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }, { translateY: y.value }], width: w.value, height: h.value }));
  const [groupRole, itemRole] = ROLES[kind];
  const row = (
    <View style={style} accessibilityRole={groupRole} accessibilityLabel={label}>
      {!!box && <Animated.View pointerEvents="none" style={[styles.slide, { borderRadius: radius, backgroundColor: activeColor }, anim]} />}
      {items.map((it) => {
        const on = it === value;
        const disabled = !!isDisabled?.(it);
        return (
          <Pressable
            key={it}
            disabled={disabled}
            hitSlop={TAB_SLOP}
            onPress={() => (on && onReselect ? onReselect(it) : onChange(it))}
            onLayout={(e) => {
              const l = e.nativeEvent.layout;
              setBoxes((b) => {
                const o = b[it];
                return o && o.x === l.x && o.y === l.y && o.w === l.width && o.h === l.height ? b : { ...b, [it]: { x: l.x, y: l.y, w: l.width, h: l.height } };
              });
            }}
            style={({ pressed }) => [typeof tabStyle === "function" ? tabStyle(it, on) : tabStyle, pressed && !on && styles.held, disabled && styles.off]}
            accessibilityRole={itemRole}
            accessibilityState={kind === "tab" ? { selected: on, disabled } : { checked: on, disabled }}
            accessibilityLabel={labelOf?.(it)}
          >
            {renderLabel(it, on)}
          </Pressable>
        );
      })}
    </View>
  );
  if (!scroll) return row;
  return (
    <ScrollView
      ref={scroller}
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      onLayout={(e) => {
        viewW.current = e.nativeEvent.layout.width;
      }}
      style={styles.scroller}
    >
      {row}
    </ScrollView>
  );
}

/** The switch itself, drawn only: the row around it is the pressable with
 * accessibilityRole="switch". The first render never animates. */
export function MotionSwitch({ on, disabled = false }) {
  const p = useSharedValue(on ? 1 : 0);
  useEffect(() => {
    p.value = withTiming(on ? 1 : 0, move(MOTION.moveMs));
  }, [on, p]);
  const track = useAnimatedStyle(() => ({ backgroundColor: interpolateColor(p.value, [0, 1], [COLORS.hi, COLORS.fill]) }));
  const thumb = useAnimatedStyle(() => ({
    transform: [{ translateX: p.value * 18 }],
    backgroundColor: interpolateColor(p.value, [0, 1], [COLORS.fill, COLORS.onFill]),
  }));
  return (
    <Animated.View style={[styles.track, disabled && styles.off, track]} importantForAccessibility="no-hide-descendants">
      <Animated.View style={[styles.thumb, thumb]} />
    </Animated.View>
  );
}

function iconIn() {
  "worklet";
  return {
    initialValues: { opacity: 0, transform: [{ scale: MOTION.iconFrom }] },
    animations: {
      opacity: withTiming(1, { duration: MOTION.moveMs, easing: EASE }),
      transform: [{ scale: withTiming(1, { duration: MOTION.moveMs, easing: EASE }) }],
    },
  };
}
function iconOut() {
  "worklet";
  return {
    initialValues: { opacity: 1, transform: [{ scale: 1 }] },
    animations: {
      opacity: withTiming(0, { duration: MOTION.closeMs, easing: EASE }),
      transform: [{ scale: withTiming(MOTION.iconFrom, { duration: MOTION.closeMs, easing: EASE }) }],
    },
  };
}
const softIn = FadeIn.duration(MOTION.moveMs).reduceMotion(ReduceMotion.Never);
const softOut = FadeOut.duration(MOTION.closeMs).reduceMotion(ReduceMotion.Never);

function barIn() {
  "worklet";
  const cfg = { duration: MOTION.openMs, easing: EASE };
  return {
    initialValues: { opacity: 0, transform: [{ translateY: -MOTION.barPx }] },
    animations: { opacity: withTiming(1, cfg), transform: [{ translateY: withTiming(0, cfg) }] },
  };
}
function barOut() {
  "worklet";
  const cfg = { duration: MOTION.closeMs, easing: EASE };
  return {
    initialValues: { opacity: 1, transform: [{ translateY: 0 }] },
    animations: { opacity: withTiming(0, cfg), transform: [{ translateY: withTiming(-MOTION.barPx, cfg) }] },
  };
}
/** {entering, exiting} for a bar over the screen: 8 px down while it appears. */
export function useBarMotion() {
  const reduce = useReducedMotion();
  return reduce ? { entering: softIn, exiting: softOut } : { entering: barIn, exiting: barOut };
}

/** Icon that cross-fades (25% to full size) when `name` changes. */
export function SwapIcon({ name, size = 24, color = COLORS.text }) {
  const reduce = useReducedMotion();
  return (
    <LayoutAnimationConfig skipEntering>
      <View style={{ width: size, height: size }} importantForAccessibility="no-hide-descendants">
        <Animated.View key={name} entering={reduce ? softIn : iconIn} exiting={reduce ? softOut : iconOut} style={StyleSheet.absoluteFill}>
          <MaterialCommunityIcons name={name} size={size} color={color} />
        </Animated.View>
      </View>
    </LayoutAnimationConfig>
  );
}

function textIn() {
  "worklet";
  return {
    initialValues: { opacity: 0, transform: [{ translateY: MOTION.swapPx }] },
    animations: {
      opacity: withTiming(1, { duration: MOTION.moveMs, easing: EASE }),
      transform: [{ translateY: withTiming(0, { duration: MOTION.moveMs, easing: EASE }) }],
    },
  };
}

/** Text block that rises 4 px into place when `id` changes. */
export function SwapText({ id, style, children }) {
  const reduce = useReducedMotion();
  return (
    <LayoutAnimationConfig skipEntering>
      <View style={style}>
        <Animated.View key={id} entering={reduce ? softIn : textIn}>
          {children}
        </Animated.View>
      </View>
    </LayoutAnimationConfig>
  );
}

/** Gentle breathing while `on` (connecting, waiting for a scan): opacity
 * down to `min` and scale up to `grow`, back and forth. Still when off or
 * when the system asks for reduced motion. */
export function Pulse({ on, min = 0.55, grow = 1, ms = MOTION.pulseMs, style, children }) {
  const reduce = useReducedMotion();
  const t = useSharedValue(0);
  useEffect(() => {
    if (on && !reduce) {
      t.value = withRepeat(withTiming(1, { duration: ms, easing: Easing.inOut(Easing.quad) }), -1, true);
    } else {
      cancelAnimation(t);
      t.value = withTiming(0, move(MOTION.closeMs));
    }
    return () => cancelAnimation(t);
  }, [on, reduce, ms, t]);
  const anim = useAnimatedStyle(() => ({
    opacity: interpolate(t.value, [0, 1], [1, min]),
    transform: [{ scale: interpolate(t.value, [0, 1], [1, grow]) }],
  }));
  return <Animated.View style={[style, anim]}>{children}</Animated.View>;
}

const styles = StyleSheet.create({
  // The inner face fills whatever box the outer Pressable got from its parent.
  fill: { flexGrow: 1, alignSelf: "stretch" },
  held: { opacity: 0.72 },
  off: { opacity: 0.4 },
  slide: { position: "absolute", top: 0, left: 0 },
  scroller: { flexGrow: 0 },
  track: { width: 44, height: 26, borderRadius: 13, padding: 3 },
  thumb: { width: 20, height: 20, borderRadius: 10 },
});
