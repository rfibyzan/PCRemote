/** Shared pieces of the connect + devices screens: the connection log (with
 * share) and the list of PCs used before. */
import React, { useEffect, useState } from "react";
import { Alert, Pressable, ScrollView, Share, StyleSheet, View } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import Text from "../AppText";
import { useT } from "../i18n";
import { PressScale, SwapIcon } from "../motion";
import { Card, SectionTitle } from "../settingsui";
import { linkName } from "../statusview";
import { COLORS } from "../theme";
import { addListener, connLog, connLogText, getRecent } from "../connection";
import { clockOf } from "../connlog";
import { agoView } from "../recent";

const LEVEL_COLOR = { error: COLORS.dangerSoft, warn: COLORS.warn, ok: COLORS.ok, info: COLORS.muted };

function useConnLog() {
  const [items, setItems] = useState(connLog.list());
  useEffect(() => connLog.subscribe((list) => setItems(list.slice())), []);
  return items;
}

export function useRecent() {
  const [recent, setRecent] = useState(getRecent());
  useEffect(() => {
    setRecent(getRecent());
    return addListener((e) => {
      if (e.t === "recent" || e.t === "hello" || e.t === "code") setRecent(getRecent());
    });
  }, []);
  return recent;
}

function LogLines() {
  const t = useT();
  const items = useConnLog();
  if (!items.length) return <Text style={styles.empty}>{t("Belum ada catatan.")}</Text>;
  return items.map((it, i) => (
    <Text key={`${it.ts}-${i}`} style={[styles.line, { color: LEVEL_COLOR[it.level] || LEVEL_COLOR.info }]}>
      <Text style={styles.time}>{clockOf(it.ts).slice(0, 8)} </Text>
      {it.text}
    </Text>
  ));
}

/** Every connect step, newest on top. Folded: it is for finding out why
 * something failed, the screen itself already says what failed. */
export function LogPanel() {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <View style={styles.log}>
      <View style={styles.logHead}>
        <Pressable
          onPress={() => setOpen((v) => !v)}
          style={({ pressed }) => [styles.logTitle, pressed && styles.pressed]}
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
        >
          <Text style={styles.name}>{t("Rincian koneksi")}</Text>
          <SwapIcon name={open ? "chevron-up" : "chevron-down"} size={22} color={COLORS.muted} />
        </Pressable>
        {open && (
          <PressScale onPress={() => Share.share({ message: connLogText(), title: "PC Remote" }).catch(() => {})} style={styles.share}>
            <Text style={styles.shareText}>{t("Bagikan")}</Text>
          </PressScale>
        )}
      </View>
      {open && (
        <ScrollView style={styles.lines} contentContainerStyle={styles.linesIn} nestedScrollEnabled>
          <LogLines />
        </ScrollView>
      )}
    </View>
  );
}

/** A tap connects. "Atur" turns the chevrons into delete buttons. */
export function RecentList({ recent, onConnect, onForget, busy }) {
  const t = useT();
  const [editing, setEditing] = useState(false);
  if (!recent.length) return null;
  const about = (r) => {
    const ago = agoView(r.lastAt);
    const when = ago ? t(ago.text, ago.vars) : "";
    const link = linkName(r.link);
    if (when && link) return t("Terakhir {when}, lewat {link}", { when, link });
    return link ? t("Terakhir lewat {link}", { link }) : when;
  };
  const forget = (r) =>
    Alert.alert(t("Hapus {name} dari daftar?", { name: r.name || "PC" }), t("Untuk tersambung lagi, pindai kode QR di PC itu."), [
      { text: t("Batal"), style: "cancel" },
      { text: t("Hapus PC"), style: "destructive", onPress: () => onForget(r) },
    ]);
  return (
    <View style={styles.group}>
      <View style={styles.groupHead}>
        <SectionTitle>{t("PC sebelumnya")}</SectionTitle>
        <PressScale onPress={() => setEditing((v) => !v)} style={styles.edit}>
          <Text style={styles.editText}>{editing ? t("Selesai") : t("Atur")}</Text>
        </PressScale>
      </View>
      <Card>
        {recent.map((r) => (
          <Pressable
            key={r.code}
            disabled={busy && !editing}
            onPress={() => (editing ? forget(r) : onConnect(r))}
            style={({ pressed }) => [styles.row, pressed && styles.pressed, busy && !editing && styles.off]}
            accessibilityRole="button"
            accessibilityLabel={editing ? t("Hapus {name}", { name: r.name || "PC" }) : t("Hubungkan ke {name}", { name: r.name || "PC" })}
          >
            <MaterialCommunityIcons name="monitor" size={24} color={COLORS.muted} />
            <View style={styles.texts}>
              <Text style={styles.name} numberOfLines={1}>
                {r.name || "PC"}
              </Text>
              {!!about(r) && <Text style={styles.meta}>{about(r)}</Text>}
            </View>
            <SwapIcon name={editing ? "trash-can-outline" : "chevron-right"} size={22} color={editing ? COLORS.dangerSoft : COLORS.muted} />
          </Pressable>
        ))}
      </Card>
    </View>
  );
}

const styles = StyleSheet.create({
  pressed: { backgroundColor: COLORS.chip },
  off: { opacity: 0.4 },
  log: { backgroundColor: COLORS.card, borderRadius: 16, overflow: "hidden" },
  logHead: { flexDirection: "row", alignItems: "center" },
  logTitle: { flex: 1, minHeight: 52, paddingHorizontal: 16, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  share: { minHeight: 44, paddingHorizontal: 16, justifyContent: "center" },
  shareText: { color: COLORS.text, fontSize: 14, fontWeight: "600" },
  lines: { maxHeight: 320, borderTopWidth: 1, borderTopColor: COLORS.line },
  linesIn: { paddingHorizontal: 16, paddingVertical: 12, gap: 4 },
  line: { fontSize: 12, lineHeight: 17, fontFamily: "monospace" },
  time: { color: COLORS.muted },
  empty: { color: COLORS.muted, fontSize: 14 },
  group: { gap: 4 },
  groupHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  edit: { minHeight: 44, minWidth: 44, paddingLeft: 16, alignItems: "flex-end", justifyContent: "center" },
  editText: { color: COLORS.muted, fontSize: 14, fontWeight: "500" },
  row: { flexDirection: "row", alignItems: "center", gap: 14, minHeight: 64, paddingHorizontal: 16, paddingVertical: 8 },
  texts: { flex: 1, minWidth: 0, gap: 2 },
  name: { color: COLORS.text, fontSize: 16, fontWeight: "500" },
  meta: { color: COLORS.muted, fontSize: 12, lineHeight: 16 },
});
