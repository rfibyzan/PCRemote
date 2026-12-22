/** Building blocks for settings: cards, rows, switch rows, segments, steppers.
 * Used by the "Koneksi dan stream" sheet, GAME settings and the connect
 * screen, so a setting looks and behaves the same everywhere. */
import React from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import Text, { CAP } from "./AppText";
import { COLORS } from "./theme";
import { useT } from "./i18n";
import { MotionSwitch, PressScale, SlideTabs, SwapIcon, SwapText } from "./motion";

/** Rows on one surface, split by thin lines. */
export function Card({ children, style }) {
  const rows = React.Children.toArray(children).filter(Boolean);
  return (
    <View style={[styles.card, style]}>
      {rows.map((row, i) => (
        <View key={row.key ?? i} style={i > 0 && styles.divided}>
          {row}
        </View>
      ))}
    </View>
  );
}

export function SectionTitle({ children, note }) {
  return (
    <View style={styles.section}>
      <Text style={styles.sectionText} accessibilityRole="header">
        {children}
      </Text>
      {!!note && <Text style={styles.sectionNote}>{note}</Text>}
    </View>
  );
}

function RowTexts({ title, note, warn, live }) {
  return (
    <View style={styles.texts}>
      <Text cap={CAP.control} style={styles.title}>{title}</Text>
      {!!note && (
        <SwapText id={note}>
          <Text style={[styles.note, warn && styles.noteWarn]} accessibilityLiveRegion={live ? "polite" : "none"}>
            {note}
          </Text>
        </SwapText>
      )}
    </View>
  );
}

/** Title and note on the left, a control on the right. */
export function Row({ title, note, warn, children }) {
  return (
    <View style={styles.row}>
      <RowTexts title={title} note={note} warn={warn} />
      {children}
    </View>
  );
}

/** The whole row is the switch. `retry` = it failed: a tap tries again and the
 * switch makes room for a refresh icon. Without `can` there is no switch and
 * the note says what is missing. */
export function SwitchRow({ icon, title, note, warn = false, on, onChange, can = true, retry = false }) {
  const t = useT();
  return (
    <Pressable
      disabled={!can}
      onPress={() => onChange(retry ? true : !on)}
      style={({ pressed }) => [styles.row, pressed && styles.pressed]}
      accessibilityRole={retry || !can ? "button" : "switch"}
      accessibilityState={retry ? undefined : can ? { checked: on } : { disabled: true }}
      accessibilityLabel={`${title}. ${note || ""}`}
      accessibilityHint={retry ? t("Mencoba lagi") : undefined}
    >
      {!!icon && <SwapIcon name={icon} size={24} color={!can ? COLORS.dim : warn ? COLORS.dangerSoft : on ? COLORS.text : COLORS.muted} />}
      <RowTexts title={title} note={note} warn={warn} live />
      {can && (retry ? <MaterialCommunityIcons name="refresh" size={22} color={COLORS.text} style={styles.retry} /> : <MotionSwitch on={on} />)}
    </Pressable>
  );
}

/** Two or three choices, one always chosen. options = [[value, label], ...] */
export function Segment({ label, options, value, onChange, style, raised = false }) {
  const names = Object.fromEntries(options);
  return (
    <SlideTabs
      kind="radio"
      label={label}
      items={options.map(([v]) => v)}
      value={value}
      onChange={onChange}
      style={[styles.segment, raised && styles.segmentRaised, style]}
      tabStyle={styles.segItem}
      activeColor={COLORS.hi}
      radius={8}
      labelOf={(v) => names[v]}
      renderLabel={(v, on) => (
        <Text cap={CAP.control} style={[styles.segText, on && styles.segTextOn]} numberOfLines={1}>
          {names[v]}
        </Text>
      )}
    />
  );
}

/** Minus, value, plus. A null handler means the limit is reached. */
export function Stepper({ label, text, onDown, onUp }) {
  const t = useT();
  const button = (icon, act, name) => (
    <PressScale
      onPress={act || undefined}
      disabled={!act}
      hitSlop={{ top: 4, bottom: 4, left: 4, right: 4 }}
      style={[styles.stepBtn, !act && styles.stepOff]}
      accessibilityLabel={name}
      accessibilityState={{ disabled: !act }}
    >
      <MaterialCommunityIcons name={icon} size={20} color={COLORS.text} />
    </PressScale>
  );
  return (
    <View style={styles.stepper}>
      {button("minus", onDown, t("Kurangi {name}", { name: label }))}
      <Text cap={CAP.control} style={styles.stepText} numberOfLines={1} accessibilityLiveRegion="polite" accessibilityLabel={`${label} ${text}`}>
        {text}
      </Text>
      {button("plus", onUp, t("Tambah {name}", { name: label }))}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: COLORS.card, borderRadius: 16, overflow: "hidden" },
  divided: { borderTopWidth: 1, borderTopColor: COLORS.line },
  section: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 8 },
  sectionText: { color: COLORS.text, fontSize: 16, fontWeight: "600" },
  sectionNote: { color: COLORS.muted, fontSize: 12 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 60, paddingHorizontal: 16, paddingVertical: 8 },
  pressed: { backgroundColor: COLORS.chip },
  texts: { flex: 1, minWidth: 0, gap: 2 },
  title: { color: COLORS.text, fontSize: 16, fontWeight: "500" },
  note: { color: COLORS.muted, fontSize: 12, lineHeight: 16 },
  noteWarn: { color: COLORS.dangerSoft },
  retry: { width: 44, textAlign: "center" },
  segment: { flexDirection: "row", backgroundColor: COLORS.card, borderRadius: 12, padding: 4 },
  segmentRaised: { backgroundColor: COLORS.chip },
  segItem: { flex: 1, minHeight: 40, paddingHorizontal: 4, alignItems: "center", justifyContent: "center" },
  segText: { color: COLORS.muted, fontSize: 14, fontWeight: "500" },
  segTextOn: { color: COLORS.text, fontWeight: "600" },
  stepper: { flexDirection: "row", alignItems: "center", width: 148, height: 44, padding: 4, borderRadius: 12, backgroundColor: COLORS.chip },
  stepBtn: { width: 36, height: 36, borderRadius: 8, alignItems: "center", justifyContent: "center" },
  stepOff: { opacity: 0.3 },
  stepText: { flex: 1, color: COLORS.text, fontSize: 14, fontWeight: "600", textAlign: "center", fontVariant: ["tabular-nums"] },
});
