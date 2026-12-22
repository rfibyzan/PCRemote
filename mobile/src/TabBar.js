/** Bottom tabs PAD | TYPE | GAME | WIN: the pill slides to the chosen tab, the
 * content behind it changes at once. GAME is fullscreen and draws no bar. */
import React from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import Text, { CAP } from "./AppText";
import { useT } from "./i18n";
import { SlideTabs } from "./motion";
import { SIDE, TAB_BAR_H } from "./tablayout";
import { COLORS } from "./theme";

const TABS = {
  Pad: { icon: "cursor-default-outline", label: "Pad" },
  Type: { icon: "keyboard-outline", label: "Ketik" },
  Game: { icon: "gamepad-square-outline", label: "Game" },
  Win: { icon: "microsoft-windows", label: "Windows" },
};

export default function TabBar({ state, navigation }) {
  const t = useT();
  const insets = useSafeAreaInsets();
  const routes = state.routes.filter((r) => TABS[r.name]);
  const active = state.routes[state.index]?.name;
  if (active === "Game") return null;
  const open = (name) => {
    const route = routes.find((r) => r.name === name);
    const event = navigation.emit({ type: "tabPress", target: route.key, canPreventDefault: true });
    if (!event.defaultPrevented) navigation.navigate(route.name, route.params);
  };
  return (
    <View style={[styles.bar, { height: TAB_BAR_H + insets.bottom, paddingBottom: insets.bottom }]}>
      <SlideTabs
        kind="tab"
        items={routes.map((r) => r.name)}
        value={active}
        onChange={open}
        style={styles.row}
        tabStyle={styles.tab}
        activeColor={COLORS.chip}
        radius={16}
        renderLabel={(name, on) => (
          <>
            <MaterialCommunityIcons name={TABS[name].icon} size={22} color={on ? COLORS.text : COLORS.muted} />
            <Text cap={CAP.control} style={[styles.label, on && styles.labelOn]} numberOfLines={1}>
              {t(TABS[name].label)}
            </Text>
          </>
        )}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { backgroundColor: COLORS.bg, justifyContent: "center" },
  row: { flexDirection: "row", justifyContent: "space-between", paddingHorizontal: SIDE },
  tab: { width: "23.4%", maxWidth: 96, height: 52, alignItems: "center", justifyContent: "center", gap: 4 },
  label: { color: COLORS.muted, fontSize: 12, fontWeight: "500" },
  labelOn: { color: COLORS.text, fontWeight: "600" },
});
