/** "Versi baru tersedia" banner, drawn once at the top of every screen
 * (root layout). Checks GitHub's latest release at start and when the app
 * comes back after 6 h, and reads the PC agent's hello.version. "Unduh"
 * opens the APK link (the browser downloads it, Android installs it);
 * "Nanti" hides that version until a newer one appears. Release builds only.
 */
import React, { useEffect, useMemo, useRef, useState } from "react";
import { AppState, Linking, StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Constants from "expo-constants";
import * as SecureStore from "expo-secure-store";
import Text from "./AppText";
import Button from "./Button";
import { useT } from "./i18n";
import { useBarMotion } from "./motion";
import { COLORS } from "./theme";
import { addListener, getStatus } from "./connection";
import { CHECK_EVERY_MS, RELEASES_API, decideUpdate } from "./updatemath";

const DISMISS_KEY = "pcremote.updateDismissed";
const APP_VERSION = String(Constants?.expoConfig?.version || "");

async function fetchLatest() {
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 8000);
    const res = await fetch(RELEASES_API, { headers: { Accept: "application/vnd.github+json" }, signal: ctl.signal });
    clearTimeout(timer);
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

export default function UpdateBanner() {
  const t = useT();
  const bar = useBarMotion();
  const insets = useSafeAreaInsets();
  const [release, setRelease] = useState(null);
  const [pcVersion, setPcVersion] = useState(() => String(getStatus().hello?.version || ""));
  const [dismissed, setDismissed] = useState(null); // null = not loaded yet
  const lastCheck = useRef(0);
  // Touch shield: taps here never reach a viewer gesture underneath.
  const shield = useMemo(() => Gesture.Manual(), []);

  useEffect(() => {
    if (__DEV__ || !APP_VERSION) return undefined;
    SecureStore.getItemAsync(DISMISS_KEY)
      .then((v) => setDismissed(v || ""))
      .catch(() => setDismissed(""));
    const check = () => {
      if (Date.now() - lastCheck.current < CHECK_EVERY_MS) return;
      lastCheck.current = Date.now();
      void fetchLatest().then((r) => {
        if (r) setRelease(r);
        else lastCheck.current = 0; // offline: try again next time the app opens
      });
    };
    check();
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active") check();
    });
    const off = addListener((e) => {
      if (e.t === "hello") setPcVersion(String(e.hello?.version || ""));
    });
    return () => {
      sub.remove();
      off();
    };
  }, []);

  if (dismissed === null) return null;
  const upd = decideUpdate({ appVersion: APP_VERSION, release, pcVersion, dismissed });
  if (!upd) return null;

  const later = () => {
    setDismissed(upd.tag);
    SecureStore.setItemAsync(DISMISS_KEY, upd.tag).catch(() => {});
  };
  const sub =
    upd.source === "pc"
      ? t("PC sudah {tag}, aplikasi ini masih v{now}.", { tag: upd.tag, now: APP_VERSION })
      : t("Kamu memakai v{now}. Unduh APK, lalu pasang.", { now: APP_VERSION });

  return (
    <View pointerEvents="box-none" style={[styles.wrap, { top: insets.top + 8 }]}>
      <GestureDetector gesture={shield}>
        <Animated.View collapsable={false} {...bar} style={styles.card}>
          <View style={styles.texts}>
            <Text style={styles.title}>{t("Versi baru {tag} tersedia", { tag: upd.tag })}</Text>
            <Text style={styles.sub}>{sub}</Text>
          </View>
          <View style={styles.btns}>
            <Button label={t("Nanti")} onPress={later} style={styles.flex} />
            <Button kind="primary" label={t("Unduh")} onPress={() => Linking.openURL(upd.url).catch(() => {})} style={styles.flex} />
          </View>
        </Animated.View>
      </GestureDetector>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { position: "absolute", left: 12, right: 12, zIndex: 50, elevation: 50, alignItems: "center" },
  card: { width: "100%", maxWidth: 420, gap: 12, backgroundColor: COLORS.card, borderWidth: 1, borderColor: COLORS.hi, borderRadius: 16, padding: 12 },
  texts: { gap: 2, paddingHorizontal: 4 },
  title: { color: COLORS.text, fontWeight: "600", fontSize: 16 },
  sub: { color: COLORS.muted, fontSize: 14, lineHeight: 20 },
  btns: { flexDirection: "row", gap: 8 },
  flex: { flex: 1 },
});
