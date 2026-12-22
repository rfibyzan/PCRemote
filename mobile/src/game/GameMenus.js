/**
 * GAME chrome: the menu group (back / settings), the layout-edit bar and the
 * settings panel. Pure presentation; state lives in GameScreen.
 */
import React from "react";
import { Alert, PanResponder, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import Animated from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Text, { CAP } from "../AppText";
import Button from "../Button";
import StreamSettings from "../StreamSettings";
import { useT } from "../i18n";
import { MotionPanel, PressScale, popIn } from "../motion";
import { Card, Row, Segment, Stepper, SwitchRow } from "../settingsui";
import { COLORS } from "../theme";
import { CONTROL_DEFS, CONTROL_IDS, LIMITS, chromeBox, controlOpacity } from "./layout";

const pct = (v) => `${Math.round(v * 100)}%`;
/** Stepper handlers for a value inside LIMITS[key]; null at the end. */
const steps = (value, [lo, hi], by, apply) => ({
  onDown: value > lo + 1e-6 ? () => apply(-by) : null,
  onUp: value < hi - 1e-6 ? () => apply(by) : null,
});

const AUTO_COLLAPSE_MS = 4000;

function ChromeBtn({ icon, label, onPress, ...rest }) {
  return (
    <PressScale onPress={onPress} style={styles.chromeBtn} accessibilityLabel={label} {...rest}>
      <MaterialCommunityIcons name={icon} size={24} color={COLORS.text} />
    </PressScale>
  );
}

/**
 * Floating menu group while playing. Its centre comes from layout.chrome
 * (movable in layout edit). Collapsed: one "more" button that opens the group
 * and folds back after a few seconds without a tap.
 */
export function GameChrome({ chrome, W, H, onExit, onSettings, editMode = false, onMove }) {
  const t = useT();
  const [size, setSize] = React.useState({ w: 0, h: 0 });
  const [open, setOpen] = React.useState(false);
  const timer = React.useRef(null);
  const collapsed = Boolean(chrome?.collapsed);
  const showGroup = !collapsed || open;

  const clearTimer = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  const arm = () => {
    clearTimer();
    timer.current = setTimeout(() => setOpen(false), AUTO_COLLAPSE_MS);
  };
  React.useEffect(() => clearTimer, []);
  React.useEffect(() => {
    if (!collapsed || editMode) setOpen(false);
  }, [collapsed, editMode]);

  const act = (fn) => () => {
    clearTimer();
    setOpen(false);
    fn();
  };

  // Layout edit: the whole group is a drag handle.
  const drag = React.useRef({ dx: 0, dy: 0 });
  const live = React.useRef({ size, onMove });
  live.current = { size, onMove };
  const responder = React.useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: (e) => {
          const { locationX, locationY } = e.nativeEvent;
          const { w, h } = live.current.size;
          drag.current = { dx: locationX - w / 2, dy: locationY - h / 2 };
        },
        onPanResponderMove: (e) => {
          const { pageX, pageY } = e.nativeEvent;
          live.current.onMove?.(pageX - drag.current.dx, pageY - drag.current.dy);
        },
      }),
    []
  );

  const box = size.w ? chromeBox(chrome, W, H, size.w, size.h) : null;
  const pos = box ? { left: box.left, top: box.top } : { left: -9999, top: -9999 };
  const onLayout = (e) => {
    const { width, height } = e.nativeEvent.layout;
    if (width !== size.w || height !== size.h) setSize({ w: width, h: height });
  };

  if (editMode) {
    return (
      <View style={[styles.chromeAbs, pos]} onLayout={onLayout} accessible accessibilityLabel={t("Menu Game, geser untuk memindahkan")} {...responder.panHandlers}>
        <View style={[styles.chrome, styles.chromeEdit]} pointerEvents="none">
          {(collapsed ? ["dots-horizontal"] : ["arrow-left", "cog-outline"]).map((icon) => (
            <View key={icon} style={styles.chromeBtn}>
              <MaterialCommunityIcons name={icon} size={24} color={COLORS.text} />
            </View>
          ))}
        </View>
      </View>
    );
  }

  return (
    <View style={[styles.chromeAbs, pos]} onLayout={onLayout} pointerEvents="box-none">
      {showGroup ? (
        <Animated.View key="group" entering={popIn} style={styles.chrome}>
          <ChromeBtn icon="arrow-left" label={t("Keluar dari Game")} onPress={act(onExit)} />
          <ChromeBtn icon="cog-outline" label={t("Pengaturan gamepad")} onPress={act(onSettings)} />
        </Animated.View>
      ) : (
        <Animated.View key="dot" entering={popIn}>
          <ChromeBtn
            icon="dots-horizontal"
            label={t("Buka menu")}
            accessibilityState={{ expanded: false }}
            onPress={() => {
              setOpen(true);
              arm();
            }}
          />
        </Animated.View>
      )}
    </View>
  );
}

/**
 * Layout-edit bar: one fixed strip on the screen edge away from the selected
 * control (bottom unless that control sits low). Left: the selected control
 * with size / opacity / hide; right: reset, cancel, save. On a narrow screen
 * the right part wraps onto a second line.
 */
export function EditToolbar({ layout, selected, position = "bottom", onResize, onOpacity, onOpacityGlobal, onHide, onReset, onCancel, onSave }) {
  const t = useT();
  const def = selected ? CONTROL_DEFS[selected] : null;
  const c = selected ? layout.controls[selected] : null;
  const insets = useSafeAreaInsets();
  const edge = position === "top" ? { top: 8 + insets.top } : { bottom: 8 + insets.bottom };
  const opacity = def ? controlOpacity(layout, selected) : 0;
  return (
    <View style={[styles.editWrap, edge, { left: 12 + insets.left, right: 12 + insets.right }]} pointerEvents="box-none">
      <View style={styles.editBar}>
        {def ? (
          <View style={styles.editTools}>
            <Text cap={CAP.control} style={styles.editName} numberOfLines={1}>
              {t(def.label)}
            </Text>
            <Text cap={CAP.control} style={styles.editLabel}>{t("Ukuran")}</Text>
            <Stepper label={t("Ukuran")} text={pct(c.size)} {...steps(c.size, LIMITS.size, 0.1, onResize)} />
            <Text cap={CAP.control} style={styles.editLabel}>{t("Opasitas")}</Text>
            <Stepper label={t("Opasitas")} text={pct(opacity)} {...steps(opacity, LIMITS.opacity, 0.1, onOpacity)} />
            {/* Own opacity set: one tap goes back to the shared one. */}
            {c.opacity !== null && <Button label={t("Samakan")} onPress={onOpacityGlobal} style={styles.editBtn} accessibilityHint={t("Opasitas mengikuti tombol lain")} />}
            <PressScale onPress={onHide} style={styles.editIcon} accessibilityLabel={t("Sembunyikan {name}", { name: t(def.label) })}>
              <MaterialCommunityIcons name="eye-off-outline" size={20} color={COLORS.text} />
            </PressScale>
          </View>
        ) : (
          <Text cap={CAP.control} style={styles.editHint}>{t("Geser tombol untuk memindahkan, ketuk untuk mengaturnya.")}</Text>
        )}
        <View style={[styles.editTools, styles.editEnd]}>
          <PressScale onPress={onReset} style={styles.editIcon} accessibilityLabel={t("Kembalikan posisi semula")}>
            <MaterialCommunityIcons name="restore" size={20} color={COLORS.dangerSoft} />
          </PressScale>
          <Button label={t("Batal")} onPress={onCancel} style={styles.editBtn} />
          <Button kind="primary" label={t("Simpan")} onPress={onSave} style={styles.editBtn} />
        </View>
      </View>
    </View>
  );
}

const SECTIONS = [
  { id: "look", label: "Tampilan", icon: "palette-outline" },
  { id: "stick", label: "Analog", icon: "gamepad-round-outline" },
  { id: "buttons", label: "Tombol", icon: "gamepad-square-outline" },
  { id: "stream", label: "Stream", icon: "monitor" },
];

/** Settings panel, landscape two-column: sections on the left, that section's
 * rows on the right. Drawn inside a MotionView (GameScreen). */
export function SettingsSheet({ layout, onChange, onClose, onReset, onEdit }) {
  const t = useT();
  const [section, setSection] = React.useState("look");
  const set = (patch) => onChange({ ...layout, ...patch });
  const stepper = (key, by) =>
    steps(layout[key], LIMITS[key], by, (d) => {
      const [lo, hi] = LIMITS[key];
      set({ [key]: Math.round(Math.max(lo, Math.min(hi, layout[key] + d)) * 100) / 100 });
    });
  const setVisible = (id, visible) => onChange({ ...layout, controls: { ...layout.controls, [id]: { ...layout.controls[id], visible } } });
  const askReset = () =>
    Alert.alert(t("Kembalikan pengaturan gamepad?"), t("Posisi, ukuran, dan pilihan tombol kembali seperti semula."), [
      { text: t("Batal"), style: "cancel" },
      { text: t("Kembalikan"), style: "destructive", onPress: onReset },
    ]);
  // Landscape edge-to-edge: keep clear of the nav bar and the camera cutout.
  const insets = useSafeAreaInsets();
  const pad = { paddingTop: insets.top + 8, paddingBottom: insets.bottom + 8, paddingLeft: insets.left + 8, paddingRight: insets.right + 8 };
  const fixed = layout.stickMode === "fixed";

  let body;
  if (section === "look") {
    body = (
      <Card>
        <Row title={t("Opasitas semua tombol")}>
          <Stepper label={t("Opasitas semua tombol")} text={pct(layout.opacity)} {...stepper("opacity", 0.05)} />
        </Row>
        <Row title={t("Ukuran semua tombol")}>
          <Stepper label={t("Ukuran semua tombol")} text={pct(layout.scale)} {...stepper("scale", 0.05)} />
        </Row>
        <SwitchRow title={t("Tampilkan layar PC")} on={layout.showStream} onChange={(v) => set({ showStream: v })} />
        <SwitchRow
          title={t("Satu tombol menu")}
          note={t("Kembali dan pengaturan jadi satu tombol saat bermain")}
          on={Boolean(layout.chrome?.collapsed)}
          onChange={(v) => set({ chrome: { ...layout.chrome, collapsed: v } })}
        />
        <SwitchRow title={t("Getar")} on={layout.haptics} onChange={(v) => set({ haptics: v })} />
      </Card>
    );
  } else if (section === "stick") {
    body = (
      <>
        <Card>
          <Row title={t("Posisi stik")} note={fixed ? t("Stik selalu di tempatnya") : t("Stik muncul di tempat jari menyentuh")}>
            <Segment
              raised
              label={t("Posisi stik")}
              options={[
                ["fixed", t("Tetap")],
                ["floating", t("Ikut jari")],
              ]}
              value={layout.stickMode}
              onChange={(v) => set({ stickMode: v })}
              style={styles.choice}
            />
          </Row>
          <Row title="Deadzone" note={t("Gerakan kecil di tengah stik diabaikan")}>
            <Stepper label="Deadzone" text={pct(layout.deadzone)} {...stepper("deadzone", 0.02)} />
          </Row>
        </Card>
        <Text style={styles.tip}>{t("Ketuk stik dua kali lalu tahan untuk menekan L3 atau R3.")}</Text>
      </>
    );
  } else if (section === "buttons") {
    body = (
      <Card>
        {CONTROL_IDS.map((id) => (
          <SwitchRow key={id} title={t(CONTROL_DEFS[id].label)} on={layout.controls[id].visible} onChange={(v) => setVisible(id, v)} />
        ))}
      </Card>
    );
  } else {
    body = <StreamSettings />;
  }

  return (
    <View style={[StyleSheet.absoluteFill, styles.sheetWrap, pad]}>
      <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityRole="button" accessibilityLabel={t("Tutup pengaturan")} />
      <MotionPanel kind="pop" style={styles.sheet} accessibilityViewIsModal>
        <View style={styles.sheetHead}>
          <Text style={styles.sheetTitle} accessibilityRole="header">
            {t("Pengaturan gamepad")}
          </Text>
          <PressScale onPress={onClose} style={styles.editIcon} accessibilityLabel={t("Tutup pengaturan")}>
            <MaterialCommunityIcons name="close" size={22} color={COLORS.text} />
          </PressScale>
        </View>
        <View style={styles.sheetCols}>
          <ScrollView style={styles.nav} contentContainerStyle={styles.navIn} showsVerticalScrollIndicator={false}>
            <View accessibilityRole="tablist">
              {SECTIONS.map((s) => {
                const on = section === s.id;
                return (
                  <Pressable key={s.id} onPress={() => setSection(s.id)} style={({ pressed }) => [styles.navItem, (on || pressed) && styles.navItemOn]} accessibilityRole="tab" accessibilityState={{ selected: on }}>
                    <MaterialCommunityIcons name={s.icon} size={20} color={on ? COLORS.text : COLORS.muted} />
                    <Text cap={CAP.control} style={[styles.navText, on && styles.navTextOn]}>{t(s.label)}</Text>
                  </Pressable>
                );
              })}
            </View>
            <View>
              <Pressable onPress={onEdit} style={({ pressed }) => [styles.navItem, pressed && styles.navItemOn]} accessibilityRole="button">
                <MaterialCommunityIcons name="cursor-move" size={20} color={COLORS.text} />
                <Text cap={CAP.control} style={styles.navAct}>{t("Atur posisi")}</Text>
              </Pressable>
              <Pressable onPress={askReset} style={({ pressed }) => [styles.navItem, pressed && styles.navItemOn]} accessibilityRole="button">
                <MaterialCommunityIcons name="restore" size={20} color={COLORS.dangerSoft} />
                <Text cap={CAP.control} style={[styles.navAct, styles.navDanger]}>{t("Kembalikan")}</Text>
              </Pressable>
            </View>
          </ScrollView>
          <ScrollView key={section} style={styles.sheetScroll} contentContainerStyle={styles.sheetBody}>
            {body}
          </ScrollView>
        </View>
      </MotionPanel>
    </View>
  );
}

const styles = StyleSheet.create({
  chromeAbs: { position: "absolute" },
  chrome: { flexDirection: "row", gap: 8 },
  chromeBtn: { width: 44, height: 44, borderRadius: 12, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(24,24,27,0.9)" },
  chromeEdit: { padding: 4, borderWidth: 2, borderColor: COLORS.fill, borderStyle: "dashed", borderRadius: 16 },
  editWrap: { position: "absolute", alignItems: "center" },
  editBar: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", columnGap: 24, rowGap: 8, minHeight: 60, padding: 8, paddingLeft: 16, borderRadius: 16, backgroundColor: COLORS.card, borderWidth: 1, borderColor: COLORS.hi, minWidth: "60%" },
  editTools: { flexDirection: "row", alignItems: "center", gap: 8 },
  editEnd: { marginLeft: "auto" },
  editName: { color: COLORS.text, fontSize: 16, fontWeight: "600", marginRight: 4 },
  editLabel: { color: COLORS.muted, fontSize: 14, marginLeft: 4 },
  editHint: { color: COLORS.text, fontSize: 14, flexShrink: 1 },
  editIcon: { width: 44, height: 44, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  editBtn: { paddingHorizontal: 14 },
  sheetWrap: { alignItems: "center", justifyContent: "center", backgroundColor: "rgba(0,0,0,0.65)" },
  // Full height of the inset-padded wrap (capped): never under the system bars.
  sheet: { width: 720, maxWidth: "100%", height: "100%", maxHeight: 440, backgroundColor: COLORS.bg, borderRadius: 24, borderWidth: 1, borderColor: COLORS.line, overflow: "hidden" },
  sheetHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingLeft: 20, paddingRight: 8, paddingVertical: 4 },
  sheetTitle: { color: COLORS.text, fontSize: 16, fontWeight: "600" },
  sheetCols: { flex: 1, flexDirection: "row" },
  nav: { flexGrow: 0, width: 176 },
  navIn: { flexGrow: 1, justifyContent: "space-between", gap: 8, paddingHorizontal: 8, paddingBottom: 8 },
  navItem: { minHeight: 44, flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 12, borderRadius: 12 },
  navItemOn: { backgroundColor: COLORS.chip },
  navText: { color: COLORS.muted, fontSize: 14, fontWeight: "500", flexShrink: 1 },
  navTextOn: { color: COLORS.text, fontWeight: "600" },
  navAct: { color: COLORS.text, fontSize: 14, fontWeight: "500", flexShrink: 1 },
  navDanger: { color: COLORS.dangerSoft },
  sheetScroll: { flex: 1 },
  sheetBody: { paddingHorizontal: 8, paddingBottom: 12, gap: 12 },
  choice: { width: 200 },
  tip: { color: COLORS.muted, fontSize: 14, lineHeight: 20, paddingHorizontal: 16 },
});
