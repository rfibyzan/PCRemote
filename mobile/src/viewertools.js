/** The row under the viewer (Lihat/Klik plus four tools) and its two menus.
 * One target = one action: no long-press extras. Rarely used tools live in
 * "Lainnya" so every label can be a plain word. */
import React from "react";
import { Pressable, StyleSheet, View, useWindowDimensions } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import Text, { CAP } from "./AppText";
import { useT } from "./i18n";
import { PressScale, SlideTabs } from "./motion";
import { NARROW, SIDE, TOOLBAR_H } from "./tablayout";
import { COLORS } from "./theme";

// The mouse button a tap on the stream clicks. `short` fits under the icon.
export const MOUSE_BTNS = [
  { id: "left", label: "Klik kiri", short: "Klik", icon: "mouse-left-click-outline" },
  { id: "right", label: "Klik kanan", short: "Kanan", icon: "mouse-right-click-outline" },
  { id: "middle", label: "Klik tengah", short: "Tengah", icon: "mouse-outline" },
];

/** tools = [{id, icon, label, on, onPress, menu}], falsy entries are skipped. */
export function Toolbar({ looking, clickBtn, onLook, onClick, onClickMenu, tools }) {
  const t = useT();
  const { width } = useWindowDimensions();
  const tight = width < NARROW;
  const cap = tight ? 1 : CAP.dense;
  const btn = MOUSE_BTNS.find((b) => b.id === clickBtn) || MOUSE_BTNS[0];
  return (
    <View style={styles.bar} accessibilityRole="toolbar">
      <SlideTabs
        kind="radio"
        label={t("Sentuhan di layar")}
        items={["look", "click"]}
        value={looking ? "look" : "click"}
        onChange={(m) => (m === "look" ? onLook() : onClick())}
        onReselect={(m) => m === "click" && onClickMenu()}
        style={[styles.mode, width < 380 && styles.modeNarrow, tight && styles.modeTight]}
        tabStyle={styles.half}
        activeColor={COLORS.hi}
        radius={12}
        labelOf={(m) => (m === "look" ? t("Lihat") : looking ? t("Klik") : t("{button}, ketuk lagi untuk ganti tombol", { button: t(btn.label) }))}
        renderLabel={(m, on) => (
          <>
            <MaterialCommunityIcons name={m === "look" ? "eye-outline" : "cursor-default-click-outline"} size={20} color={on ? COLORS.text : COLORS.muted} />
            <Text cap={cap} style={[styles.label, on && styles.labelOn]} numberOfLines={1}>
              {m === "look" ? t("Lihat") : on ? t(btn.short) : t("Klik")}
            </Text>
          </>
        )}
      />
      <View style={[styles.tools, tight && styles.toolsTight]}>
        {tools.filter(Boolean).map((it) => (
          <PressScale
            key={it.id}
            onPress={it.onPress}
            style={[styles.tool, tight && styles.toolTight, it.on && styles.toolOn]}
            accessibilityLabel={it.label}
            accessibilityState={it.menu ? { expanded: !!it.on } : { selected: !!it.on }}
          >
            <MaterialCommunityIcons name={it.icon} size={20} color={COLORS.text} />
            <Text cap={cap} style={[styles.label, it.on && styles.labelOn]} numberOfLines={1}>
              {it.label}
            </Text>
          </PressScale>
        ))}
      </View>
    </View>
  );
}

/** Menu over the viewer: icon, label, optional note, check when chosen. */
export function Menu({ title, items, onClose }) {
  return (
    <View style={styles.menu} accessibilityRole="menu">
      {!!title && <Text style={styles.menuTitle}>{title}</Text>}
      {items.filter(Boolean).map((it) => (
        <Pressable
          key={it.id}
          onPress={() => {
            it.onPress();
            onClose();
          }}
          style={({ pressed }) => [styles.item, it.on && styles.itemOn, pressed && styles.itemOn]}
          accessibilityRole="menuitem"
          accessibilityState={{ selected: !!it.on }}
        >
          <MaterialCommunityIcons name={it.icon} size={20} color={COLORS.text} />
          <View style={styles.itemTexts}>
            <Text style={styles.itemText}>{it.label}</Text>
            {!!it.note && <Text style={styles.itemNote}>{it.note}</Text>}
          </View>
          {it.on && <MaterialCommunityIcons name="check" size={20} color={COLORS.text} />}
        </Pressable>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { height: TOOLBAR_H, flexDirection: "row", gap: 8, paddingHorizontal: SIDE },
  mode: { width: 124, flexDirection: "row", padding: 4, borderRadius: 16, backgroundColor: COLORS.card },
  modeNarrow: { width: 116 },
  modeTight: { width: 96 },
  half: { flex: 1, minWidth: 0, height: 48, alignItems: "center", justifyContent: "center", gap: 4 },
  tools: { flex: 1, minWidth: 0, flexDirection: "row", gap: 4, padding: 4, borderRadius: 16, backgroundColor: COLORS.card },
  // Width follows the word, then shares what is left: all four labels fit at 360 dp.
  tool: { flexGrow: 1, flexShrink: 1, minWidth: 40, height: 48, borderRadius: 12, alignItems: "center", justifyContent: "center", gap: 4 },
  toolsTight: { gap: 2 },
  toolTight: { minWidth: 36 },
  toolOn: { backgroundColor: COLORS.hi },
  label: { color: COLORS.muted, fontSize: 12, fontWeight: "500" },
  labelOn: { color: COLORS.text, fontWeight: "600" },
  menu: { width: 232, backgroundColor: COLORS.card, borderRadius: 16, padding: 4 },
  menuTitle: { color: COLORS.muted, fontSize: 12, paddingHorizontal: 12, paddingTop: 8, paddingBottom: 4 },
  item: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 48, paddingHorizontal: 12, borderRadius: 12 },
  itemOn: { backgroundColor: COLORS.chip },
  itemTexts: { flex: 1, minWidth: 0 },
  itemText: { color: COLORS.text, fontSize: 14, fontWeight: "500" },
  itemNote: { color: COLORS.muted, fontSize: 12 },
});
