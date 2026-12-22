import { DarkTheme, ThemeProvider } from "@react-navigation/native";
import { Stack } from "expo-router";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { useAppFonts } from "../fonts";
import "../settingsync";
import UpdateBanner from "../UpdateBanner";
import { DialogHost } from "../dialog";
import { useEffect } from "react";
import { startClipSync } from "../clipsync";
import { startFileTransfer } from "../filexfer";
import { COLORS } from "../components";

// Dark navigation theme: during the tab cross-fade the navigator background
// shows through, and the default (light) theme flashed white.
const THEME = { ...DarkTheme, colors: { ...DarkTheme.colors, background: COLORS.bg, card: COLORS.bg, border: COLORS.line, primary: COLORS.text } };

export default function RootLayout() {
  // Optional local UI font (src/fonts): wait for it so the first frame never
  // flips fonts. Without font files this is ready immediately.
  const fontsReady = useAppFonts();
  // Automatic clipboard sync with the PC (clipsync.js), app-wide.
  useEffect(() => {
    startClipSync();
    // Files from the PC (Explorer "Send to") can arrive on any screen.
    startFileTransfer();
  }, []);
  if (!fontsReady) return null;
  // Gesture handler root: the Look viewer's pan/pinch/double-tap run on the
  // UI thread through react-native-gesture-handler + Reanimated.
  return (
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: COLORS.bg }}>
      <ThemeProvider value={THEME}>
      <Stack screenOptions={{ headerShown: false, statusBarStyle: "light", statusBarBackgroundColor: COLORS.bg, contentStyle: { backgroundColor: COLORS.bg } }}>
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="connect" />
        <Stack.Screen name="pair" />
        <Stack.Screen name="devices" />
      </Stack>
      <UpdateBanner />
      <DialogHost />
      </ThemeProvider>
    </GestureHandlerRootView>
  );
}
