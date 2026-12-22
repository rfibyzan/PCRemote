/** Editor sheet for one custom shortcut (WIN > Pintasan): name, modifier
 * keys, one main key from a paged picker, preview, try it, save. */
import React, { useEffect, useState } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Text, { CAP } from "./AppText";
import Button from "./Button";
import Sheet, { SheetHead } from "./Sheet";
import { useT } from "./i18n";
import { PressScale, SlideTabs, SwapText, useLatched } from "./motion";
import { COLORS } from "./theme";
import { msg } from "./protocol";
import { send, useConnectionStatus } from "./connection";
import { SC_KEY_PAGES, SC_MODS, SC_MOD_LABEL, comboKeys, comboLabel, keyLabel, keyName, needsNewAgent } from "./shortcutmath";

// Main-key picker: a real grid - every key on a page has the same width, so
// columns line up and the right edge is straight. Long names (Backspace,
// PgDn) get fewer, wider columns. The box keeps one height for every page
// (A-Z fits without scrolling), so the sheet never jumps when switching.
const KEY_GAP = 6;
const KEY_H = 44;
const KEY_ROWS = 4;
const KEYS_H = KEY_ROWS * KEY_H + (KEY_ROWS - 1) * KEY_GAP;
function colsFor(keys) {
  const longest = Math.max(...keys.map((k) => keyLabel(k).length));
  return longest > 3 ? 4 : 7;
}

export default function ShortcutEditor({ visible, initial, onSave, onDelete, onClose }) {
  const t = useT();
  const shown = useLatched(initial); // title stays put while the sheet fades out
  const del = useLatched(onDelete);
  const [name, setName] = useState("");
  const [mods, setMods] = useState([]);
  const [key, setKey] = useState("");
  const [page, setPage] = useState(0);
  const [gridW, setGridW] = useState(0);
  const insets = useSafeAreaInsets();

  useEffect(() => {
    if (!visible) return;
    setName(initial?.name || "");
    setMods(initial?.mods || []);
    setKey(initial?.key || "");
    const p = SC_KEY_PAGES.findIndex(([, keys]) => keys.includes(initial?.key));
    setPage(p >= 0 ? p : 0);
  }, [visible, initial]);

  const draft = { id: initial?.id, name: name.trim(), mods, key };
  const ready = Boolean(key);
  const oldAgent = needsNewAgent(key, useConnectionStatus().hello);
  const toggleMod = (m) => setMods((cur) => (cur.includes(m) ? cur.filter((x) => x !== m) : [...cur, m]));
  const pageKeys = SC_KEY_PAGES[page][1];
  const cols = colsFor(pageKeys);
  const keyW = gridW ? Math.floor((gridW - KEY_GAP * (cols - 1)) / cols) : 0;
  const canDelete = Boolean(visible ? onDelete : del);

  const combo = ready ? comboLabel(draft) : t("Pilih tombol pintasan");
  const pageTitle = (i) => t(SC_KEY_PAGES[i][0]);

  return (
    <Sheet visible={visible} onClose={onClose}>
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={styles.shrink}>
        <SheetHead title={shown?.id ? t("Ubah pintasan") : t("Pintasan baru")} onClose={onClose} />
        <ScrollView contentContainerStyle={[styles.content, { paddingBottom: 16 + insets.bottom }]} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
          <View style={styles.group}>
            <Text style={styles.label}>{t("Nama")}</Text>
            <TextInput
              style={styles.input}
              value={name}
              onChangeText={setName}
              placeholder={ready ? comboLabel(draft) : "Listary"}
              placeholderTextColor={COLORS.muted}
              accessibilityLabel={t("Nama pintasan")}
              maxLength={24}
            />
          </View>

          <View style={styles.group}>
            <Text style={styles.label}>{t("Ditahan bersama")}</Text>
            <View style={styles.row}>
              {SC_MODS.map((m) => {
                const on = mods.includes(m);
                return (
                  <PressScale key={m} onPress={() => toggleMod(m)} style={[styles.mod, on && styles.on]} accessibilityRole="checkbox" accessibilityState={{ checked: on }}>
                    <Text cap={CAP.dense} style={[styles.keyText, on && styles.onText]}>{SC_MOD_LABEL[m]}</Text>
                  </PressScale>
                );
              })}
            </View>
          </View>

          <View style={styles.group}>
            <Text style={styles.label}>{t("Tombol pintasan")}</Text>
            <SlideTabs
              kind="tab"
              scroll
              items={SC_KEY_PAGES.map((_, i) => i)}
              value={page}
              onChange={setPage}
              style={styles.pages}
              tabStyle={styles.pageTab}
              activeColor={COLORS.chip}
              radius={12}
              labelOf={pageTitle}
              renderLabel={(i, on) => <Text cap={CAP.control} style={[styles.pageText, on && styles.pageTextOn]}>{pageTitle(i)}</Text>}
            />
            <ScrollView style={styles.keysBox} contentContainerStyle={styles.keys} nestedScrollEnabled onLayout={(e) => setGridW(Math.floor(e.nativeEvent.layout.width))}>
              {!!keyW &&
                pageKeys.map((k) => {
                  const on = key === k;
                  return (
                    <PressScale key={k} onPress={() => setKey(k)} style={[styles.key, { width: keyW }, on && styles.on]} accessibilityRole="radio" accessibilityLabel={keyName(k)} accessibilityState={{ checked: on }}>
                      <Text cap={CAP.dense} style={[styles.keyText, on && styles.onText]} numberOfLines={1}>
                        {keyLabel(k)}
                      </Text>
                    </PressScale>
                  );
                })}
            </ScrollView>
          </View>

          <View style={styles.preview} accessibilityLiveRegion="polite">
            <SwapText id={combo} style={styles.previewTexts}>
              <Text style={ready ? styles.combo : styles.comboEmpty} numberOfLines={1}>
                {combo}
              </Text>
            </SwapText>
            <Button label={t("Coba di PC")} disabled={!ready || oldAgent} onPress={() => send(msg.combo(comboKeys(draft)))} />
          </View>

          {oldAgent && <Text style={styles.warn}>{t("PC Remote di PC perlu diperbarui untuk memakai tombol ini.")}</Text>}

          <View style={styles.row}>
            {canDelete && <Button kind="danger" big label={t("Hapus")} onPress={visible ? onDelete : del} style={styles.flex} />}
            <Button kind="primary" big label={t("Simpan")} disabled={!ready} onPress={() => onSave(draft)} style={styles.save} />
          </View>
          <Text style={styles.note}>{t("Tersimpan di HP dan di PC, jadi kembali setelah aplikasi dipasang ulang.")}</Text>
        </ScrollView>
      </KeyboardAvoidingView>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  shrink: { flexShrink: 1 },
  content: { paddingHorizontal: 16, paddingTop: 8, gap: 20 },
  group: { gap: 8 },
  label: { color: COLORS.text, fontSize: 14, fontWeight: "500" },
  input: { height: 48, backgroundColor: COLORS.card, borderWidth: 1, borderColor: COLORS.dim, color: COLORS.text, fontSize: 16, borderRadius: 12, paddingHorizontal: 16, paddingVertical: 0 },
  row: { flexDirection: "row", gap: 8 },
  flex: { flex: 1 },
  save: { flex: 2 },
  mod: { flex: 1, height: 44, borderRadius: 12, backgroundColor: COLORS.card, alignItems: "center", justifyContent: "center" },
  on: { backgroundColor: COLORS.fill },
  onText: { color: COLORS.onFill, fontWeight: "700" },
  pages: { flexDirection: "row", gap: 4 },
  pageTab: { height: 44, paddingHorizontal: 14, alignItems: "center", justifyContent: "center" },
  pageText: { color: COLORS.muted, fontSize: 14, fontWeight: "500" },
  pageTextOn: { color: COLORS.text, fontWeight: "600" },
  keysBox: { height: KEYS_H, flexGrow: 0 },
  keys: { flexDirection: "row", flexWrap: "wrap", gap: KEY_GAP },
  key: { height: KEY_H, borderRadius: 12, backgroundColor: COLORS.card, alignItems: "center", justifyContent: "center", paddingHorizontal: 2 },
  keyText: { color: COLORS.text, fontWeight: "500", fontSize: 14 },
  preview: { flexDirection: "row", alignItems: "center", gap: 12, padding: 8, paddingLeft: 16, borderRadius: 16, backgroundColor: COLORS.card },
  previewTexts: { flex: 1, minWidth: 0 },
  combo: { color: COLORS.text, fontWeight: "600", fontSize: 16 },
  comboEmpty: { color: COLORS.muted, fontSize: 14 },
  warn: { color: COLORS.warn, fontSize: 14, lineHeight: 20 },
  note: { color: COLORS.muted, fontSize: 12, lineHeight: 16, textAlign: "center" },
});
