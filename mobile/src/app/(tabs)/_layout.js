import React from "react";
import { StyleSheet, View } from "react-native";
import { Redirect, Tabs, useSegments } from "expo-router";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { useTabsStay } from "../../connection";
import { useSel } from "../../controls";
import ReconnectBar from "../../ReconnectBar";
import TabBar from "../../TabBar";
import { HEADER_H, TAB_BAR_H } from "../../tablayout";
import ViewerPanel from "../../viewer";
import { COLORS } from "../../components";

/**
 * Final navigation: PAD | TYPE | GAME | WIN.
 * PAD / TYPE / WIN share ONE viewer, rendered here above the tab navigator,
 * so switching tabs never restarts the stream, the decoder or the camera.
 * The tab scenes only publish their per-tab bits (viewerslot.js); the tab
 * navigator below the viewer is just the tab bar. GAME (landscape, its own
 * stream view) takes the whole screen and the shared viewer steps aside.
 * Unauthenticated visits fall back to the pairing screen. A dropped link does
 * not: the tabs stay mounted and usable under ReconnectBar until the PC
 * answers again (replacing the whole navigator on every drop lost the chosen
 * tab and swallowed taps, most visibly on returning to the app).
 */
const VIEWER_TABS = new Set(["Pad", "Type", "Win"]);
const FULL_KEYS = ["full"];

const drawTabBar = (props) => <TabBar {...props} />;
const SCREEN = { headerShown: false, animation: "none", sceneStyle: { backgroundColor: COLORS.bg } };

export default function TabsLayout() {
  const stay = useTabsStay();
  const segments = useSegments();
  const insets = useSafeAreaInsets();
  const sel = useSel(FULL_KEYS);
  if (!stay) return <Redirect href="/connect" />;
  const last = segments[segments.length - 1];
  const active = VIEWER_TABS.has(last) ? last : last === "Game" ? "Game" : "Pad";
  const viewerTab = active !== "Game";
  const barH = TAB_BAR_H + insets.bottom;
  // Viewer tabs: the navigator is only as tall as its tab bar (scenes are
  // empty). Fullscreen hides the bar too. GAME: the navigator is everything.
  const navStyle = !viewerTab ? styles.fill : sel.full ? styles.gone : { height: barH };
  return (
    <View style={styles.root}>
      {viewerTab && (
        <SafeAreaView style={styles.fill} edges={sel.full ? [] : ["top", "left", "right"]}>
          <ViewerPanel active={active} />
        </SafeAreaView>
      )}
      <View style={navStyle}>
        <Tabs tabBar={drawTabBar} screenOptions={SCREEN}>
          <Tabs.Screen name="Pad" />
          <Tabs.Screen name="Type" />
          <Tabs.Screen name="Game" />
          <Tabs.Screen name="Win" />
        </Tabs>
      </View>
      <ReconnectBar top={viewerTab && !sel.full ? insets.top + HEADER_H + 8 : insets.top + 8} />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: COLORS.bg },
  fill: { flex: 1 },
  gone: { height: 0, overflow: "hidden" },
});
