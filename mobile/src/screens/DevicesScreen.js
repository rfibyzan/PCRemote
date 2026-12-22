/** Perangkat: the PC this phone is on (disconnect / forget), the PCs used
 * before (one tap to switch), this phone as the PC sees it, and the
 * connection log. Opened with "Ganti PC" in the stream sheet. */
import React, { useEffect, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import Text from "../AppText";
import Button from "../Button";
import { useT } from "../i18n";
import { PressScale, Pulse } from "../motion";
import { SectionTitle } from "../settingsui";
import { statusView } from "../statusview";
import { COLORS } from "../theme";
import { addListener, clearPairing, connectToCode, disconnectByUser, forgetRecent, getStatus } from "../connection";
import { LogPanel, RecentList, useRecent } from "./ConnPanels";
import QrScanner from "./QrScanner";

const DOT = { ok: COLORS.ok, slow: COLORS.warn, off: COLORS.muted };

export default function DevicesScreen({ onBack, onConnected, onLoggedOut }) {
  const t = useT();
  const insets = useSafeAreaInsets();
  const [st, setSt] = useState(getStatus());
  const [busy, setBusy] = useState(false);
  const [scanOpen, setScanOpen] = useState(false);
  const recent = useRecent();

  useEffect(
    () =>
      addListener((e) => {
        if (e.t === "status" || e.t === "progress" || e.t === "hello" || e.t === "close" || e.t === "code") setSt(getStatus());
        if (e.t === "hello" && busy) onConnected();
      }),
    [busy, onConnected],
  );

  async function switchTo(code, hosts = []) {
    setBusy(true);
    try {
      await connectToCode(code, { hosts });
    } catch {
      // shown in the log
    } finally {
      setBusy(false);
    }
  }

  const dev = st.device;
  const view = statusView(st);
  const retrying = view.retrying || busy;
  return (
    <ScrollView style={styles.scroll} contentContainerStyle={[styles.root, { paddingTop: insets.top + 8, paddingBottom: insets.bottom + 24 }]}>
      <View style={styles.head}>
        <PressScale onPress={onBack} style={styles.back} accessibilityLabel={t("Kembali")}>
          <MaterialCommunityIcons name="arrow-left" size={24} color={COLORS.text} />
        </PressScale>
        <Text style={styles.title} accessibilityRole="header">
          {t("Perangkat")}
        </Text>
      </View>

      <View style={styles.card}>
        <View style={styles.texts}>
          <Text style={styles.pcName}>{st.pcName || (st.code ? "PC" : t("Belum ada PC"))}</Text>
          {!!st.code && (
            <View style={styles.line} accessibilityLiveRegion="polite">
              <Pulse on={retrying} min={0.35}>
                <View style={[styles.dot, { backgroundColor: retrying ? COLORS.warn : DOT[view.level] }]} />
              </Pulse>
              <Text style={styles.meta}>{busy ? t("Mencari PC") : t(view.text, view.vars)}</Text>
            </View>
          )}
        </View>
        {!!st.code && (
          <View style={styles.row}>
            {st.connected && <Button label={t("Putuskan")} onPress={() => disconnectByUser()} style={styles.flex} />}
            <Button
              kind="danger"
              label={t("Keluar dari PC ini")}
              onPress={() => {
                clearPairing();
                onLoggedOut();
              }}
              style={styles.flex}
            />
          </View>
        )}
        {!!st.code && <Text style={styles.meta}>{t("Keluar menghapus kode PC ini dari HP. PC-nya tetap ada di daftar PC sebelumnya.")}</Text>}
      </View>

      <Button icon="qrcode-scan" label={t("Pindai PC lain")} disabled={busy} onPress={() => setScanOpen(true)} />

      <RecentList recent={recent.filter((r) => r.code !== st.code)} busy={busy} onConnect={(r) => switchTo(r.code)} onForget={(r) => forgetRecent(r.code)} />

      {!!dev && (
        <View style={styles.group}>
          <SectionTitle>{t("HP ini di dashboard PC")}</SectionTitle>
          <View style={styles.card}>
            <View style={styles.texts}>
              <Text style={styles.name}>{dev.name}</Text>
              <Text style={styles.meta}>{t("{os}, aplikasi {app}, ID {id}", { os: dev.os, app: dev.app || "?", id: String(dev.id).slice(0, 8) })}</Text>
            </View>
          </View>
        </View>
      )}

      <LogPanel />
      <QrScanner
        visible={scanOpen}
        onClose={() => setScanOpen(false)}
        onResult={(r) => {
          setScanOpen(false);
          void switchTo(r.code, r.hosts);
        }}
      />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { flex: 1, backgroundColor: COLORS.bg },
  root: { width: "100%", maxWidth: 520, alignSelf: "center", paddingHorizontal: 16, gap: 24 },
  head: { flexDirection: "row", alignItems: "center", gap: 4, marginLeft: -10 },
  back: { width: 44, height: 44, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  title: { color: COLORS.text, fontSize: 24, lineHeight: 30, fontWeight: "700" },
  card: { backgroundColor: COLORS.card, borderRadius: 16, padding: 16, gap: 16 },
  group: { gap: 8 },
  texts: { gap: 4 },
  line: { flexDirection: "row", alignItems: "center", gap: 8 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  pcName: { color: COLORS.text, fontSize: 24, lineHeight: 30, fontWeight: "700" },
  name: { color: COLORS.text, fontSize: 16, fontWeight: "500" },
  meta: { color: COLORS.muted, fontSize: 14, lineHeight: 20 },
  row: { flexDirection: "row", gap: 8 },
  flex: { flex: 1 },
});
