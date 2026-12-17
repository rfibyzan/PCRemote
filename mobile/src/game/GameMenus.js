/**
 * GAME chrome: bottom pill (exit / settings / layout), the layout-edit bar,
 * and the settings sheet. Pure presentation; state lives in GameScreen.
 *
 * Layout rules (docs/mockups/game-pengaturan-v3.png): every settings row has
 * the same height, on/off options are switch rows, and nothing wraps onto a
 * second line (wrapped chips used to stretch into large blobs).
 */
import React from "react";
import { PanResponder, Pressable, ScrollView, StyleSheet, View } from "react-native";
import Text from "../AppText";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import Animated, { FadeIn, FadeOut } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { PressScale, popIn } from "../motion";
import { CONTROL_DEFS, CONTROL_IDS, LIMITS, chromeBox, controlOpacity } from "./layout";
import { setAudioOn, useAudio } from "../audio";
import { COLORS } from "../components";

const PANEL = "rgba(9,9,11,0.96)";

const pct = (v) => `${Math.round(v * 100)}%`;

/** − value + with fixed 36 px targets. Tapping the value runs onValue (if any). */
function Stepper({ value, onMinus, onPlus, onValue, format = pct, label }) {
  return (
    <View style={styles.stepper}>
      <PressScale onPress={onMinus} style={styles.stepBtn} accessibilityLabel={`${label || "Nilai"} kurangi`}>
        <Text style={styles.stepBtnText}>−</Text>
      </PressScale>
      <Pressable onPress={onValue} disabled={!onValue} style={styles.stepValueBox} accessibilityLabel={label}>
        <Text style={styles.stepValue} numberOfLines={1}>{format(value)}</Text>
      </Pressable>
      <PressScale onPress={onPlus} style={styles.stepBtn} accessibilityLabel={`${label || "Nilai"} tambah`}>
        <Text style={styles.stepBtnText}>+</Text>
      </PressScale>
    </View>
  );
}

/** On/off track. The whole settings row is the tap target, not the track. */
function Switch({ on }) {
  return (
    <View style={[styles.switch, on && styles.switchOn]} pointerEvents="none">
      <View style={[styles.knob, on && styles.knobOn]} />
    </View>
  );
}

function Radio({ on }) {
  return (
    <View style={[styles.radio, on && styles.radioOn]} pointerEvents="none">
      {on && <View style={styles.radioDot} />}
    </View>
  );
}

/** One settings line: label (+ note) left, control right, fixed height. */
function Row({ label, note, children, onPress, last, on, role = "switch" }) {
  const body = (
    <>
      <View style={styles.rowText}>
        <Text style={styles.rowLabel} numberOfLines={1}>{label}</Text>
        {!!note && <Text style={styles.rowNote} numberOfLines={2}>{note}</Text>}
      </View>
      {children}
    </>
  );
  const style = [styles.setRow, !last && styles.setRowSep];
  if (!onPress) return <View style={style}>{body}</View>;
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [style, pressed && styles.rowPressed]}
      accessibilityRole={role}
      accessibilityState={role === "radio" ? { selected: Boolean(on) } : { checked: Boolean(on) }}
      accessibilityLabel={label}
    >
      {body}
    </Pressable>
  );
}

function ToggleRow({ label, note, on, onPress, last }) {
  return (
    <Row label={label} note={note} on={on} onPress={onPress} last={last}>
      <Switch on={on} />
    </Row>
  );
}

const AUTO_COLLAPSE_MS = 4000;

/**
 * Floating menu group (exit / settings / layout) while playing. Its centre
 * comes from layout.chrome (movable in layout edit, default bottom centre).
 * Collapsed: a single "⋯" button that opens the group and folds back after
 * a few seconds without a tap.
 */
export function GameChrome({ chrome, W, H, onExit, onSettings, onEdit, editMode = false, onMove }) {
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

  // Any button press keeps a collapsed group open a little longer, then the
  // action runs (exit / settings / edit fold it right away).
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
      <View style={[styles.chromeAbs, pos]} onLayout={onLayout} {...responder.panHandlers}>
        <View style={[styles.chrome, styles.chromeEdit]} pointerEvents="none">
          <MaterialCommunityIcons name="drag" size={16} color={COLORS.text} style={styles.chromeGrip} />
          {collapsed ? (
            <View style={styles.chromeBtn}>
              <MaterialCommunityIcons name="dots-horizontal" size={20} color={COLORS.text} />
            </View>
          ) : (
            <>
              <View style={styles.chromeBtn}><MaterialCommunityIcons name="close" size={18} color={COLORS.text} /></View>
              <View style={styles.chromeBtn}><MaterialCommunityIcons name="cog-outline" size={18} color={COLORS.text} /></View>
              <View style={styles.chromeBtn}><MaterialCommunityIcons name="gamepad-square-outline" size={18} color={COLORS.text} /></View>
            </>
          )}
        </View>
      </View>
    );
  }

  return (
    <View style={[styles.chromeAbs, pos]} onLayout={onLayout} pointerEvents="box-none">
      {showGroup ? (
        <Animated.View key="group" entering={popIn} style={styles.chrome}>
          <PressScale onPress={act(onExit)} style={styles.chromeBtn} hitSlop={6}>
            <MaterialCommunityIcons name="close" size={18} color={COLORS.text} />
          </PressScale>
          <PressScale onPress={act(onSettings)} style={styles.chromeBtn} hitSlop={6}>
            <MaterialCommunityIcons name="cog-outline" size={18} color={COLORS.text} />
          </PressScale>
          <PressScale onPress={act(onEdit)} style={styles.chromeBtn} hitSlop={6}>
            <MaterialCommunityIcons name="gamepad-square-outline" size={18} color={COLORS.text} />
          </PressScale>
          {collapsed && (
            <Pressable onPress={() => { clearTimer(); setOpen(false); }} style={styles.chromeBtn} hitSlop={6}>
              <MaterialCommunityIcons name="chevron-left" size={18} color={COLORS.muted} />
            </Pressable>
          )}
        </Animated.View>
      ) : (
        <Animated.View key="dot" entering={popIn}>
          <PressScale
            onPress={() => {
              setOpen(true);
              arm();
            }}
            style={[styles.chrome, styles.chromeDot]}
            hitSlop={8}
          >
            <MaterialCommunityIcons name="dots-horizontal" size={20} color={COLORS.text} />
          </PressScale>
        </Animated.View>
      )}
    </View>
  );
}

/**
 * Layout-edit bar: one fixed strip on the screen edge away from the selected
 * control (bottom unless that control sits low). Left: the selected control
 * with size / opacity / hide; right: Reset, Batal, Simpan.
 */
export function EditToolbar({ layout, selected, position = "bottom", onResize, onOpacity, onOpacityGlobal, onHide, onReset, onCancel, onSave }) {
  const def = selected ? CONTROL_DEFS[selected] : null;
  const c = selected ? layout.controls[selected] : null;
  const insets = useSafeAreaInsets();
  const edge = position === "top" ? { top: 8 + insets.top } : { bottom: 8 + insets.bottom };
  return (
    <View style={[styles.editWrap, edge, { left: 12 + insets.left, right: 12 + insets.right }]} pointerEvents="box-none">
      <View style={styles.editBar}>
        {def ? (
          <>
            <View style={styles.selTag}>
              <Text style={styles.selTagText} numberOfLines={1}>{def.label}</Text>
            </View>
            <View style={styles.editSep} />
            <Text style={styles.editLabel}>Ukuran</Text>
            <Stepper label="Ukuran" value={c.size} onMinus={() => onResize(-0.1)} onPlus={() => onResize(0.1)} />
            <Text style={styles.editLabel}>Transparan</Text>
            <Stepper
              label="Transparan, ketuk angka untuk ikut pengaturan semua"
              value={controlOpacity(layout, selected)}
              format={(v) => (c.opacity === null ? `Auto ${pct(v)}` : pct(v))}
              onMinus={() => onOpacity(-0.1)}
              onPlus={() => onOpacity(0.1)}
              onValue={onOpacityGlobal}
            />
            <PressScale onPress={onHide} style={styles.editBtn} accessibilityLabel="Sembunyikan tombol ini">
              <MaterialCommunityIcons name="eye-off-outline" size={16} color={COLORS.text} />
              <Text style={styles.editBtnText}>Sembunyikan</Text>
            </PressScale>
          </>
        ) : (
          <Text style={styles.editHint} numberOfLines={1}>Geser untuk memindahkan · ketuk tombol untuk mengatur</Text>
        )}
        <View style={styles.editSpacer} />
        <PressScale onPress={onReset} style={[styles.editBtn, styles.editBtnDanger]} accessibilityLabel="Reset tata letak">
          <MaterialCommunityIcons name="restore" size={17} color={COLORS.danger} />
        </PressScale>
        <PressScale onPress={onCancel} style={styles.editBtn} accessibilityLabel="Batal">
          <Text style={styles.editBtnText}>Batal</Text>
        </PressScale>
        <PressScale onPress={onSave} style={[styles.editBtn, styles.editBtnPrimary]} accessibilityLabel="Simpan">
          <MaterialCommunityIcons name="check" size={16} color={COLORS.onFill} />
          <Text style={[styles.editBtnText, styles.editBtnTextPrimary]}>Simpan</Text>
        </PressScale>
      </View>
    </View>
  );
}

const SECTIONS = [
  { id: "look", label: "Tampilan", icon: "palette-outline" },
  { id: "stick", label: "Analog", icon: "gamepad-round-outline" },
  { id: "buttons", label: "Tombol", icon: "gamepad-square-outline" },
  { id: "stream", label: "Stream", icon: "monitor-screenshot" },
];

/**
 * Settings sheet, landscape two-column: sections on the left, that
 * section's rows on the right.
 */
export function SettingsSheet({ layout, onChange, onClose, onReset, streamControls }) {
  const [section, setSection] = React.useState("look");
  const set = (patch) => onChange({ ...layout, ...patch });
  const step = (key, d) => {
    const [lo, hi] = LIMITS[key];
    set({ [key]: Math.round(Math.max(lo, Math.min(hi, layout[key] + d)) * 100) / 100 });
  };
  const toggleVisible = (id) =>
    onChange({ ...layout, controls: { ...layout.controls, [id]: { ...layout.controls[id], visible: !layout.controls[id].visible } } });
  // Landscape edge-to-edge: keep the sheet clear of the nav bar and the
  // camera cutout.
  const insets = useSafeAreaInsets();
  // Same PC-sound state as the speaker button on the Layar tab.
  const snd = useAudio();
  const sndNote = !snd.supported
    ? "Butuh APK dengan pemutar audio"
    : !snd.agent
      ? "Agent PC belum mendukung suara"
      : snd.on && snd.error
        ? snd.error
        : "";
  const pad = {
    paddingTop: insets.top + 8,
    paddingBottom: insets.bottom + 8,
    paddingLeft: insets.left + 8,
    paddingRight: insets.right + 8,
  };
  const sections = SECTIONS.filter((s) => s.id !== "stream" || streamControls);

  let body;
  if (section === "look") {
    body = (
      <>
        <Row label="Transparansi semua">
          <Stepper label="Transparansi semua" value={layout.opacity} onMinus={() => step("opacity", -0.05)} onPlus={() => step("opacity", 0.05)} />
        </Row>
        <Row label="Ukuran semua">
          <Stepper label="Ukuran semua" value={layout.scale} onMinus={() => step("scale", -0.05)} onPlus={() => step("scale", 0.05)} />
        </Row>
        <ToggleRow label="Tampilkan layar PC" on={layout.showStream} onPress={() => set({ showStream: !layout.showStream })} />
        <ToggleRow
          label="Ciutkan tombol menu"
          note="Menu jadi satu tombol ••• saat bermain"
          on={Boolean(layout.chrome?.collapsed)}
          onPress={() => set({ chrome: { ...layout.chrome, collapsed: !layout.chrome?.collapsed } })}
        />
        <ToggleRow label="Suara PC" note={sndNote} on={snd.on} onPress={() => setAudioOn(!snd.on)} />
        <ToggleRow label="Getar" on={layout.haptics} onPress={() => set({ haptics: !layout.haptics })} last />
      </>
    );
  } else if (section === "stick") {
    body = (
      <>
        <Row label="Stik tetap" note="Stik selalu di tempatnya" role="radio" on={layout.stickMode === "fixed"} onPress={() => set({ stickMode: "fixed" })}>
          <Radio on={layout.stickMode === "fixed"} />
        </Row>
        <Row label="Stik melayang" note="Stik muncul di tempat jari menyentuh" role="radio" on={layout.stickMode === "floating"} onPress={() => set({ stickMode: "floating" })}>
          <Radio on={layout.stickMode === "floating"} />
        </Row>
        <Row label="Deadzone" note="Ketuk dua kali lalu tahan stik untuk L3 / R3" last>
          <Stepper label="Deadzone" value={layout.deadzone} onMinus={() => step("deadzone", -0.02)} onPlus={() => step("deadzone", 0.02)} />
        </Row>
      </>
    );
  } else if (section === "buttons") {
    body = CONTROL_IDS.map((id, i) => (
      <ToggleRow key={id} label={CONTROL_DEFS[id].label} on={layout.controls[id].visible} onPress={() => toggleVisible(id)} last={i === CONTROL_IDS.length - 1} />
    ));
  } else {
    body = <View style={styles.streamBox}>{streamControls}</View>;
  }

  return (
    <Animated.View entering={FadeIn.duration(160)} exiting={FadeOut.duration(150)} style={[styles.sheetWrap, pad]} pointerEvents="box-none">
      <Animated.View entering={popIn} style={styles.sheet}>
        <View style={styles.sheetHead}>
          <Text style={styles.sheetTitle}>Pengaturan gamepad</Text>
          <PressScale onPress={onClose} style={styles.closeBtn} accessibilityLabel="Tutup pengaturan">
            <MaterialCommunityIcons name="close" size={18} color={COLORS.text} />
          </PressScale>
        </View>
        <View style={styles.sheetCols}>
          <View style={styles.nav}>
            {sections.map((s) => (
              <Pressable
                key={s.id}
                onPress={() => setSection(s.id)}
                style={[styles.navItem, section === s.id && styles.navItemOn]}
                accessibilityRole="tab"
                accessibilityState={{ selected: section === s.id }}
              >
                <MaterialCommunityIcons name={s.icon} size={16} color={section === s.id ? COLORS.text : COLORS.muted} />
                <Text style={[styles.navText, section === s.id && styles.navTextOn]} numberOfLines={1}>{s.label}</Text>
              </Pressable>
            ))}
            <View style={styles.navSpacer} />
            <Pressable onPress={onReset} style={styles.navReset} accessibilityLabel="Reset semua ke default">
              <MaterialCommunityIcons name="restore" size={15} color={COLORS.danger} />
              <Text style={styles.navResetText}>Reset semua</Text>
            </Pressable>
          </View>
          <View style={styles.colSep} />
          <ScrollView style={styles.sheetScroll} contentContainerStyle={styles.sheetBody} showsVerticalScrollIndicator>
            {body}
          </ScrollView>
        </View>
      </Animated.View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  stepper: { flexDirection: "row", alignItems: "center", gap: 4 },
  stepBtn: { width: 36, height: 34, borderRadius: 10, backgroundColor: COLORS.bg, borderWidth: 1, borderColor: COLORS.line, alignItems: "center", justifyContent: "center" },
  stepBtnText: { color: COLORS.text, fontSize: 17, fontWeight: "500", marginTop: -2 },
  stepValueBox: { minWidth: 48, height: 34, alignItems: "center", justifyContent: "center", paddingHorizontal: 2 },
  stepValue: { color: COLORS.text, fontSize: 13, fontWeight: "700", textAlign: "center" },
  switch: { width: 44, height: 26, borderRadius: 13, backgroundColor: COLORS.chip, padding: 3, justifyContent: "center" },
  switchOn: { backgroundColor: COLORS.fill },
  knob: { width: 20, height: 20, borderRadius: 10, backgroundColor: COLORS.muted },
  knobOn: { alignSelf: "flex-end", backgroundColor: COLORS.onFill },
  radio: { width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: COLORS.dim, alignItems: "center", justifyContent: "center" },
  radioOn: { borderColor: COLORS.fill },
  radioDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: COLORS.fill },
  setRow: { minHeight: 48, flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 6 },
  setRowSep: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: COLORS.line },
  rowPressed: { opacity: 0.6 },
  rowText: { flex: 1, minWidth: 0 },
  rowLabel: { color: COLORS.text, fontSize: 14, fontWeight: "400" },
  rowNote: { color: COLORS.muted, fontSize: 11, marginTop: 1 },
  chromeAbs: { position: "absolute" },
  chromeEdit: { borderWidth: 2, borderColor: COLORS.text, borderStyle: "dashed" },
  chromeGrip: { marginLeft: 6, marginRight: 2 },
  chromeDot: { width: 48, height: 40, justifyContent: "center", paddingHorizontal: 0 },
  chrome: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 4,
    paddingVertical: 4,
    borderRadius: 999,
    backgroundColor: "rgba(9,9,11,0.6)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.12)",
  },
  chromeBtn: { width: 44, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(255,255,255,0.08)" },
  editWrap: { position: "absolute" },
  editBar: { height: 56, flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 10, borderRadius: 16, backgroundColor: PANEL, borderWidth: 1, borderColor: COLORS.line },
  selTag: { height: 36, minWidth: 48, paddingHorizontal: 10, borderRadius: 10, alignItems: "center", justifyContent: "center", backgroundColor: COLORS.chip, borderWidth: 1, borderColor: COLORS.line },
  selTagText: { color: COLORS.text, fontSize: 13, fontWeight: "700" },
  editSep: { width: 1, height: 28, backgroundColor: COLORS.line, marginHorizontal: 2 },
  editLabel: { color: COLORS.muted, fontSize: 12 },
  editHint: { color: COLORS.text, fontSize: 13, flexShrink: 1, marginLeft: 4 },
  editSpacer: { flex: 1 },
  editBtn: { height: 36, minWidth: 40, paddingHorizontal: 12, borderRadius: 10, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 5, backgroundColor: COLORS.chip },
  editBtnDanger: { backgroundColor: "rgba(239,68,68,0.14)", paddingHorizontal: 10 },
  editBtnPrimary: { backgroundColor: COLORS.fill },
  editBtnText: { color: COLORS.text, fontSize: 13, fontWeight: "500" },
  editBtnTextPrimary: { color: COLORS.onFill, fontWeight: "700" },
  sheetWrap: { ...StyleSheet.absoluteFillObject, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(0,0,0,0.5)" },
  // Full height of the inset-padded wrap (capped): never under the system bars.
  sheet: { width: 640, maxWidth: "94%", height: "100%", maxHeight: 400, backgroundColor: PANEL, borderRadius: 18, borderWidth: 1, borderColor: COLORS.line, overflow: "hidden" },
  sheetHead: { height: 52, flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingLeft: 18, paddingRight: 10 },
  sheetTitle: { color: COLORS.text, fontSize: 16, fontWeight: "700" },
  closeBtn: { width: 36, height: 36, borderRadius: 18, backgroundColor: COLORS.chip, alignItems: "center", justifyContent: "center" },
  sheetCols: { flex: 1, flexDirection: "row", paddingBottom: 10 },
  nav: { width: 150, paddingHorizontal: 10, gap: 4 },
  navItem: { height: 40, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 10, borderRadius: 10 },
  navItemOn: { backgroundColor: COLORS.chip },
  navText: { color: COLORS.muted, fontSize: 14 },
  navTextOn: { color: COLORS.text, fontWeight: "700" },
  navSpacer: { flex: 1 },
  navReset: { height: 40, flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 10 },
  navResetText: { color: COLORS.danger, fontSize: 13 },
  colSep: { width: StyleSheet.hairlineWidth, backgroundColor: COLORS.line, marginBottom: 4 },
  sheetScroll: { flex: 1 },
  sheetBody: { paddingHorizontal: 16, paddingBottom: 8 },
  streamBox: { paddingTop: 6, gap: 8 },
});
