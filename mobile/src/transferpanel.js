/** Small card over the viewer listing file transfers (filexfer.js):
 * progress while sending/receiving, then "Buka" / "Simpan" for a file from
 * the PC, or where it landed on the PC. Finished rows can be closed. */
import React, { useState } from "react";
import { StyleSheet, View } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import Text from "./AppText";
import Button from "./Button";
import { useT } from "./i18n";
import { showMessage } from "./dialog";
import { PressScale } from "./motion";
import { COLORS } from "./theme";
import { dismissTransfer, openReceived, saveReceived, useTransfers } from "./filexfer";

function fmtSize(b) {
  if (b >= 1048576) return `${(b / 1048576).toFixed(1)} MB`;
  if (b >= 1024) return `${Math.round(b / 1024)} KB`;
  return `${b} B`;
}

function Row({ tr }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const waiting = tr.status === "waiting";
  const active = waiting || tr.status === "sending" || tr.status === "receiving";
  const pct = tr.size ? Math.min(1, tr.got / tr.size) : tr.status === "done" ? 1 : 0;
  const run = async (fn) => {
    setBusy(true);
    try {
      await fn(tr);
    } catch (err) {
      showMessage({ title: tr.name, body: t(String(err?.message || err)) });
    } finally {
      setBusy(false);
    }
  };
  let line;
  if (tr.status === "error") line = t(tr.error || "Pengiriman gagal");
  else if (waiting) line = t("Menunggu PC tersambung");
  else if (active) {
    const vars = { pct: Math.round(pct * 100), size: fmtSize(tr.size) };
    line = tr.dir === "out" ? t("Mengirim ke PC, {pct}% dari {size}", vars) : t("Menerima dari PC, {pct}% dari {size}", vars);
  } else if (tr.dir === "out") line = t("Tersimpan di PC, folder {folder}", { folder: "Downloads\\PC Remote" });
  else line = tr.saved ? t("Tersimpan di HP") : t("Diterima, {size}", { size: fmtSize(tr.size) });
  return (
    <View style={styles.row}>
      <View style={styles.top}>
        <MaterialCommunityIcons
          name={tr.status === "error" ? "alert-circle-outline" : tr.status === "done" ? "check-circle-outline" : tr.dir === "out" ? "arrow-up-circle-outline" : "arrow-down-circle-outline"}
          size={22}
          color={tr.status === "error" ? COLORS.dangerSoft : tr.status === "done" ? COLORS.ok : COLORS.text}
        />
        <View style={styles.mid} accessibilityLiveRegion={active ? "none" : "polite"}>
          <Text style={styles.name} numberOfLines={1}>
            {tr.name}
          </Text>
          <Text style={[styles.line, tr.status === "error" && styles.lineErr]}>{line}</Text>
        </View>
        {!active && (
          <PressScale onPress={() => dismissTransfer(tr.id)} style={styles.close} accessibilityLabel={t("Tutup {name}", { name: tr.name })}>
            <MaterialCommunityIcons name="close" size={20} color={COLORS.muted} />
          </PressScale>
        )}
      </View>
      {active && !waiting && (
        <View style={styles.bar} accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: 100, now: Math.round(pct * 100) }}>
          <View style={[styles.barFill, { width: `${Math.round(pct * 100)}%` }]} />
        </View>
      )}
      {tr.dir === "in" && tr.status === "done" && (
        <View style={styles.acts}>
          <Button label={t("Buka")} disabled={busy} onPress={() => run(openReceived)} style={styles.flex} />
          {!tr.saved && <Button label={t("Simpan ke HP")} disabled={busy} onPress={() => run(saveReceived)} style={styles.flex} />}
        </View>
      )}
    </View>
  );
}

export default function TransferPanel({ style }) {
  const list = useTransfers();
  if (!list.length) return null;
  return (
    <View style={[styles.box, style]}>
      {list.slice(0, 3).map((tr) => (
        <Row key={tr.id} tr={tr} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { backgroundColor: COLORS.card, borderRadius: 16, borderWidth: 1, borderColor: COLORS.hi, paddingVertical: 4, paddingLeft: 16, paddingRight: 8 },
  row: { gap: 8, paddingVertical: 8 },
  top: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 44 },
  mid: { flex: 1, minWidth: 0, gap: 2 },
  name: { color: COLORS.text, fontSize: 14, fontWeight: "500" },
  line: { color: COLORS.muted, fontSize: 12, lineHeight: 16 },
  lineErr: { color: COLORS.dangerSoft },
  close: { width: 44, height: 44, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  bar: { height: 4, borderRadius: 2, backgroundColor: COLORS.hi, overflow: "hidden", marginRight: 8 },
  barFill: { height: 4, borderRadius: 2, backgroundColor: COLORS.fill },
  acts: { flexDirection: "row", gap: 8, paddingRight: 8 },
  flex: { flex: 1 },
});
