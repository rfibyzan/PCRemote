/** Pairing / connection screen.
 * First pair: scan the QR in the PC Remote window (or type the code once).
 * Paired: connects by itself and says how it goes; the folded log below has
 * every step. PCs used before connect with one tap; "Keluar" forgets this one.
 */
import React, { useEffect, useRef, useState } from "react";
import { ScrollView, StyleSheet, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import Text from "../AppText";
import Button from "../Button";
import { useT } from "../i18n";
import { Pulse, SwapText } from "../motion";
import { LanguageCard } from "../StreamSettings";
import { connectView } from "../statusview";
import { COLORS } from "../theme";
import {
  addListener,
  boot,
  cancelFind,
  clearPairing,
  connectToCode,
  forgetRecent,
  getStatus,
  retryConnect,
} from "../connection";
import { normalizeCode } from "../protocol";
import { formatCodeInput, fromParams } from "../pairqr";
import QrScanner from "./QrScanner";
import { LogPanel, RecentList, useRecent } from "./ConnPanels";

const BUSY_STATES = new Set(["connecting", "reconnecting"]);
const STOP_STATES = new Set(["kicked", "blocked", "rejected", "stopped"]);

const VIEW_ICON = { warn: "information-outline", error: "alert-circle-outline" };

/** How the connection is doing, in words. Always mounted, so a screen reader
 * hears every change. */
function StatusLine({ view }) {
  const t = useT();
  const text = view.text ? t(view.text, view.vars) : "";
  return (
    <View style={text ? styles.status : null} accessibilityLiveRegion="polite">
      {view.level === "busy" && (
        <Pulse on min={0.35} style={styles.dotBox}>
          <View style={styles.dot} />
        </Pulse>
      )}
      {!!VIEW_ICON[view.level] && <MaterialCommunityIcons name={VIEW_ICON[view.level]} size={20} color={view.level === "error" ? COLORS.dangerSoft : COLORS.muted} />}
      {!!text && (
        <SwapText id={text} style={styles.statusTexts}>
          <Text style={[styles.statusText, view.level === "error" && styles.error]}>{text}</Text>
        </SwapText>
      )}
    </View>
  );
}

export default function ConnectScreen({ onConnected, qrParams = null }) {
  const t = useT();
  const insets = useSafeAreaInsets();
  const [code, setCode] = useState("");
  const [codeBad, setCodeBad] = useState(false);
  const [st, setSt] = useState(getStatus());
  const [busy, setBusy] = useState(false);
  const [scanOpen, setScanOpen] = useState(false);
  const qrDone = useRef("");
  const recent = useRecent();
  const paired = Boolean(st.code);

  useEffect(() => {
    boot().then(() => {
      const s = getStatus();
      setSt(s);
      const fromLink = qrParams ? fromParams(qrParams) : null;
      if (fromLink) {
        qrDone.current = `${qrParams.c}|${qrParams.h}`;
        void run(fromLink.code, fromLink.hosts);
      } else if (s.code && !BUSY_STATES.has(s.status) && !STOP_STATES.has(s.status)) {
        // Paired: connect right away. Skipped while the connection is
        // already retrying (no second connect racing it) and after the PC
        // kicked / blocked us (the user decides).
        void run(s.code);
      }
    });
    return addListener((event) => {
      if (event.t === "hello") onConnected();
      if (event.t === "status" || event.t === "progress" || event.t === "failed" || event.t === "code" || event.t === "close") {
        setSt(getStatus());
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function run(rawCode, hosts = []) {
    const clean = normalizeCode(rawCode);
    if (clean.length < 8) return;
    setBusy(true);
    try {
      await connectToCode(clean, { hosts });
    } catch {
      // the reason is already in the log / status
    } finally {
      setBusy(false);
      setSt(getStatus());
    }
  }

  function onConnectPress() {
    const clean = normalizeCode(code);
    setCodeBad(clean.length < 8);
    if (clean.length >= 8) void run(clean);
  }

  // A second deep link while this screen is open (app already running).
  useEffect(() => {
    if (!qrParams) return;
    const key = `${qrParams.c}|${qrParams.h}`;
    if (qrDone.current === key) return;
    const r = fromParams(qrParams);
    if (!r) return;
    qrDone.current = key;
    void run(r.code, r.hosts);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qrParams?.c, qrParams?.h]);

  function onQr(r) {
    setScanOpen(false);
    setCode(formatCodeInput(r.code));
    void run(r.code, r.hosts);
  }

  const working = busy || BUSY_STATES.has(st.status);
  const view = connectView(st, busy);

  return (
    <ScrollView
      style={styles.scroll}
      contentContainerStyle={[styles.root, { paddingTop: insets.top + 40, paddingBottom: insets.bottom + 24 }]}
      keyboardShouldPersistTaps="handled"
    >
      <View style={styles.head}>
        <Text style={styles.title} accessibilityRole="header">
          {paired ? st.pcName || "PC" : t("Hubungkan ke PC")}
        </Text>
        {(!paired || view.level === "idle") && (
          <Text style={styles.help}>
            {paired ? t("HP ini menyambung sendiri selama PC Remote berjalan di PC.") : t("Buka PC Remote di PC, lalu pindai kode QR yang muncul di jendelanya.")}
          </Text>
        )}
        <StatusLine view={view} />
      </View>

      {paired ? (
        <View style={styles.actions}>
          {working ? (
            <View style={styles.row}>
              {st.status === "reconnecting" && !busy && <Button kind="primary" big label={t("Coba sekarang")} onPress={() => retryConnect()} style={styles.flex} />}
              <Button
                big
                label={t("Batal")}
                onPress={() => {
                  cancelFind();
                  setBusy(false);
                }}
                style={styles.flex}
              />
            </View>
          ) : (
            <Button kind="primary" big label={t("Hubungkan")} onPress={() => run(st.code)} />
          )}
          <View style={styles.row}>
            <Button icon="qrcode-scan" label={t("Pindai PC lain")} onPress={() => setScanOpen(true)} style={styles.flex} />
            <Button
              kind="danger"
              label={t("Keluar dari PC ini")}
              onPress={() => {
                clearPairing();
                setCode("");
              }}
              style={styles.flex}
            />
          </View>
        </View>
      ) : (
        <>
          <Button kind="primary" big icon="qrcode-scan" label={t("Pindai kode QR")} onPress={() => setScanOpen(true)} />
          <View style={styles.codeBox}>
            <Text style={styles.label}>{t("Kode dari layar PC")}</Text>
            <View style={styles.row}>
              <TextInput
                style={[styles.input, codeBad && styles.inputBad]}
                value={code}
                maxFontSizeMultiplier={1.1}
                onChangeText={(v) => {
                  setCode(formatCodeInput(v));
                  setCodeBad(false);
                }}
                onSubmitEditing={onConnectPress}
                placeholder="ABCD 2345"
                placeholderTextColor={COLORS.muted}
                accessibilityLabel={t("Kode dari layar PC")}
                autoCapitalize="none"
                autoCorrect={false}
                spellCheck={false}
                autoComplete="off"
                keyboardType="visible-password"
                returnKeyType="go"
                maxLength={9}
              />
              <Button label={working ? t("Mencari") : t("Hubungkan")} disabled={working} onPress={onConnectPress} style={styles.go} />
            </View>
            <View accessibilityLiveRegion="polite">{codeBad && <Text style={styles.codeError}>{t("Masukkan 8 huruf dan angka yang tampil di PC.")}</Text>}</View>
          </View>
        </>
      )}

      <RecentList recent={recent.filter((r) => r.code !== st.code)} busy={working} onConnect={(r) => run(r.code)} onForget={(r) => forgetRecent(r.code)} />
      <LanguageCard />
      <LogPanel />
      <QrScanner visible={scanOpen} onClose={() => setScanOpen(false)} onResult={onQr} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { flex: 1, backgroundColor: COLORS.bg },
  root: { flexGrow: 1, width: "100%", maxWidth: 520, alignSelf: "center", paddingHorizontal: 16, gap: 32 },
  head: { gap: 8 },
  title: { color: COLORS.text, fontSize: 32, lineHeight: 40, fontWeight: "700" },
  help: { color: COLORS.muted, fontSize: 16, lineHeight: 24 },
  status: { flexDirection: "row", gap: 8, minHeight: 24 },
  statusTexts: { flex: 1 },
  statusText: { color: COLORS.text, fontSize: 16, lineHeight: 24 },
  error: { color: COLORS.dangerSoft },
  dotBox: { height: 24, justifyContent: "center" },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: COLORS.warn },
  actions: { gap: 8 },
  row: { flexDirection: "row", gap: 8 },
  flex: { flex: 1 },
  codeBox: { gap: 8 },
  label: { color: COLORS.text, fontSize: 16, fontWeight: "500" },
  input: { flex: 1, minWidth: 0, height: 56, backgroundColor: COLORS.card, borderWidth: 1, borderColor: COLORS.dim, color: COLORS.text, borderRadius: 12, paddingHorizontal: 16, paddingVertical: 0, fontSize: 18, fontFamily: "monospace" },
  inputBad: { borderColor: COLORS.dangerSoft },
  codeError: { color: COLORS.dangerSoft, fontSize: 14 },
  go: { minHeight: 56, minWidth: 120 },
});
