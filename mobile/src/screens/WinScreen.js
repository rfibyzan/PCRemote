/** WIN: shared viewer + control area: section tabs (Sering | Sistem | Edit |
 * Media | Fn | Pintasan | Lainnya) over two rows of icon + label tiles.
 * "Sering" fills itself with the buttons used most on this phone (defaults
 * until there is history). Lock needs a long press.
 * The area itself never grows, so the viewer stays the same size. */
import React, { useEffect, useMemo, useRef, useState } from "react";
import * as SecureStore from "expo-secure-store";
import { ScrollView, StyleSheet, TextInput, View, useWindowDimensions } from "react-native";
import Text, { CAP } from "../AppText";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import ActionMenu, { pressPoint } from "../ActionMenu";
import { COLORS } from "../theme";
import { useT } from "../i18n";
import { askConfirm } from "../dialog";
import { useViewerSlot } from "../viewerslot";
import { GAP, NARROW, SIDE, winRows } from "../tablayout";
import { useControlHeight } from "../uselayout";
import { msg } from "../protocol";
import { addListener, send } from "../connection";
import Animated, { FadeOut, LayoutAnimationConfig, LinearTransition } from "react-native-reanimated";
import ShortcutEditor from "../shortcuteditor";
import { setClipSync, useClipSync } from "../clipsync";
import { EASE, MOTION, PressScale, SlideTabs, popIn } from "../motion";
import { useShortcuts, saveShortcuts } from "../shortcuts";
import { comboKeys, comboLabel, moveShortcut, removeShortcut, upsertShortcut, MAX_SHORTCUTS } from "../shortcutmath";

// Shortcut tiles slide into place when one is added, moved or removed.
const SC_LAYOUT = LinearTransition.duration(MOTION.moveMs).easing(EASE);

// Labels are i18n keys. Explorer and Browser are in "Sistem".
const APPS = [
  { id: "taskmgr", label: "Tugas", icon: "chart-box-outline" },
  { id: "notepad", label: "Notepad", icon: "note-text-outline" },
  { id: "terminal", label: "Terminal", icon: "console" },
  { id: "settings", label: "Setelan", icon: "cog-outline" },
  { id: "calc", label: "Hitung", icon: "calculator" },
];
const MEDIA = [
  { a: "pause", icon: "play-pause", label: "Putar, jeda" },
  { a: "stop", icon: "stop", label: "Berhenti" },
  { a: "prev", icon: "skip-previous", label: "Sebelum" },
  { a: "next", icon: "skip-next", label: "Berikut" },
  { a: "mute", icon: "volume-off", label: "Bisukan" },
  { a: "voldown", icon: "volume-minus", label: "Pelankan" },
  { a: "volup", icon: "volume-plus", label: "Keraskan" },
];
const FKEYS = ["f1", "f2", "f3", "f4", "f5", "f6", "f7", "f8", "f9", "f10", "f11", "f12"];
const SECTIONS = ["Sering", "Sistem", "Edit", "Media", "Fn", "Pintasan", "Lainnya"];
const SISTEM = ["start", "apps", "taskview", "desktop", "close", "esc", "files", "browser", "lock"];
const EDIT = ["copy", "paste", "cut", "selectall", "undo", "redo", "save", "find"];
const SERING_N = 8;
const SERING_DEFAULT = ["start", "taskview", "desktop", "files", "browser", "copy", "paste", "lock"];
// Last section survives tab switches (WIN stays mounted, but keep it explicit).
let lastSection = "Sering";

// Usage counts for "Sering" (per phone, survives restarts).
const STORE_USE = "pcremote.winuse";
const use = { counts: {}, timer: null };
SecureStore.getItemAsync(STORE_USE)
  .then((raw) => {
    const v = raw ? JSON.parse(raw) : null;
    if (v && typeof v === "object") use.counts = { ...v, ...use.counts };
  })
  .catch(() => {});
function countUse(id) {
  use.counts[id] = (use.counts[id] || 0) + 1;
  if (use.timer) clearTimeout(use.timer);
  use.timer = setTimeout(() => {
    use.timer = null;
    SecureStore.setItemAsync(STORE_USE, JSON.stringify(use.counts)).catch(() => {});
  }, 1500);
}
/** Most used first; the defaults fill the rest (never more than n). */
export function seringIds(counts, known, n = SERING_N, defaults = SERING_DEFAULT) {
  const used = Object.keys(counts || {})
    .filter((id) => known.includes(id) && counts[id] > 0)
    .sort((a, b) => counts[b] - counts[a] || known.indexOf(a) - known.indexOf(b));
  const out = used.slice(0, n);
  for (const id of defaults) if (out.length < n && !out.includes(id)) out.push(id);
  return out;
}
const tileGap = (winW) => (winW < NARROW ? 4 : GAP);

/** Tile width that puts exactly `cols` in a row of the control area. */
function tileWidth(winW, cols) {
  return Math.floor((winW - SIDE * 2 - tileGap(winW) * (cols - 1)) / cols);
}

export default function WinScreen() {
  const t = useT();
  const { width: winW } = useWindowDimensions();
  const rows = winRows(useControlHeight());
  const grid = [styles.grid, { gap: tileGap(winW) }];
  const [clip, setClip] = useState("");
  const [url, setUrl] = useState("");
  const [field, setField] = useState("url");
  const [section, setSectionState] = useState(lastSection);
  function setSection(v) {
    lastSection = v;
    setSectionState(v);
  }
  // Apps = Alt+Tab switcher hold: first tap opens and HOLDS Alt, second tap
  // (Apps again or any viewer tap) releases to confirm the selection.
  const [appsHeld, setAppsHeld] = useState(false);
  const appsHeldRef = useRef(false);
  const fetchClipAt = useRef(0);
  // Custom shortcuts: tap = send combo, hold = Edit / Geser / Hapus.
  const shortcuts = useShortcuts();
  const clipAuto = useClipSync().on;
  const [editing, setEditing] = useState(null); // null | {} (new) | shortcut
  // Lock is a long press; a plain tap just says so for a moment.
  const [lockHint, setLockHint] = useState(false);
  const lockTimer = useRef(null);
  useEffect(() => () => lockTimer.current && clearTimeout(lockTimer.current), []);
  function tapLock() {
    setLockHint(true);
    if (lockTimer.current) clearTimeout(lockTimer.current);
    lockTimer.current = setTimeout(() => setLockHint(false), 1600);
  }

  function saveEdit(draft) {
    saveShortcuts(upsertShortcut(shortcuts, draft));
    setEditing(null);
  }
  function deleteShortcut(sc) {
    askConfirm({
      title: t("Hapus pintasan {name}?", { name: sc.name }),
      body: comboLabel(sc),
      action: t("Hapus pintasan"),
      onConfirm: () => {
        saveShortcuts(removeShortcut(shortcuts, sc.id));
        setEditing(null);
      },
    });
  }
  const [scMenu, setScMenu] = useState(null); // {id, from}: the held shortcut tile
  const held = scMenu && shortcuts.find((x) => x.id === scMenu.id);
  const heldAt = held ? shortcuts.indexOf(held) : -1;
  const scItem = held && {
    icon: "keyboard-outline",
    title: held.name,
    sub: comboLabel(held),
    actions: [
      { id: "edit", icon: "pencil-outline", label: t("Ubah"), onPress: () => setEditing(held) },
      { id: "left", icon: "arrow-left", label: t("Geser ke kiri"), disabled: heldAt <= 0, onPress: () => saveShortcuts(moveShortcut(shortcuts, held.id, -1)) },
      { id: "right", icon: "arrow-right", label: t("Geser ke kanan"), disabled: heldAt >= shortcuts.length - 1, onPress: () => saveShortcuts(moveShortcut(shortcuts, held.id, 1)) },
      { id: "delete", icon: "trash-can-outline", label: t("Hapus"), danger: true, onPress: () => deleteShortcut(held) },
    ],
  };

  function releaseApps() {
    if (!appsHeldRef.current) return;
    appsHeldRef.current = false;
    setAppsHeld(false);
    send(msg.combo(["alt", "tab"], false, true));
  }

  function tapApps() {
    if (appsHeldRef.current) {
      releaseApps();
      return;
    }
    appsHeldRef.current = true;
    setAppsHeld(true);
    send(msg.combo(["alt", "tab"], true, false));
  }

  useEffect(() => {
    // Clipboard fetch throttled: remounts on every tab visit must not spam
    // the PC with back-to-back clipboard reads.
    const now = Date.now();
    if (now - (fetchClipAt.current || 0) > 5000) {
      fetchClipAt.current = now;
      send(msg.clipboard());
    }
    const off = addListener((event) => {
      if (event.t === "clipboard" && typeof event.s === "string") setClip(event.s);
      if (event.t === "close" && appsHeldRef.current) {
        appsHeldRef.current = false;
        setAppsHeld(false);
      }
    });
    return () => {
      off();
      if (appsHeldRef.current) send(msg.combo(["alt", "tab"], false, true)); // never leave Alt stuck
    };
  }, []);

  /** Icon over label; `cols` = tiles per row (4 has room for 14 px labels). */
  function tile({ id, icon, label, onPress, onLongPress, active, danger, cols, a11y, hint }) {
    return (
      <PressScale
        key={id}
        onPress={onPress}
        onLongPress={onLongPress}
        delayLongPress={450}
        accessibilityLabel={a11y || label}
        accessibilityHint={hint}
        accessibilityState={active === undefined ? undefined : { selected: active }}
        style={[styles.cell, { width: tileWidth(winW, cols), height: rows.tile }, rows.tile < 72 && styles.cellTight, winW < NARROW && styles.cellNarrow, active && styles.cellActive]}
      >
        {!!icon && <MaterialCommunityIcons name={icon} size={rows.tile < 72 ? 22 : 26} color={danger ? COLORS.dangerSoft : COLORS.text} />}
        <Text cap={rows.tile < 72 || cols > 4 ? 1 : CAP.control} style={[styles.cellText, icon && (cols > 4 || winW < 380) && styles.cellTextSmall, danger && styles.dangerText]} numberOfLines={rows.tile < 72 && winW >= NARROW ? 1 : 2}>
          {label}
        </Text>
      </PressScale>
    );
  }

  function openUrl() {
    if (url.trim()) send(msg.open(url.trim()));
  }

  // Every button that can show up in "Sering", by id.
  const ACT = {
    start: { icon: "microsoft-windows", label: "Start", run: () => send(msg.key("win")) },
    apps: { icon: "swap-horizontal", label: "Alt+Tab", run: tapApps, active: appsHeld },
    taskview: { icon: "card-multiple-outline", label: "Task View", run: () => send(msg.combo(["win", "tab"])) },
    desktop: { icon: "monitor", label: "Desktop", run: () => send(msg.combo(["win", "d"])) },
    close: { icon: "close-box-outline", label: t("Tutup"), run: () => send(msg.combo(["alt", "f4"])) },
    esc: { icon: "keyboard-esc", label: "Esc", run: () => send(msg.key("esc")) },
    files: { icon: "folder-outline", label: "Explorer", run: () => send(msg.open("explorer")) },
    browser: { icon: "web", label: "Browser", run: () => send(msg.open("browser")) },
    lock: { icon: "lock-outline", label: lockHint ? t("Tahan") : t("Kunci PC"), danger: true, a11y: t("Kunci PC"), hint: t("Tahan untuk mengunci"), run: tapLock, long: () => send(msg.lock()) },
    copy: { icon: "content-copy", label: t("Salin"), run: () => send(msg.combo(["ctrl", "c"])) },
    paste: { icon: "content-paste", label: t("Tempel"), run: () => send(msg.combo(["ctrl", "v"])) },
    cut: { icon: "content-cut", label: t("Potong"), run: () => send(msg.combo(["ctrl", "x"])) },
    selectall: { icon: "select-all", label: t("Pilih semua"), run: () => send(msg.combo(["ctrl", "a"])) },
    undo: { icon: "undo", label: t("Urungkan"), run: () => send(msg.combo(["ctrl", "z"])) },
    redo: { icon: "redo", label: t("Ulangi"), run: () => send(msg.combo(["ctrl", "y"])) },
    save: { icon: "content-save-outline", label: t("Simpan"), run: () => send(msg.combo(["ctrl", "s"])) },
    find: { icon: "magnify", label: t("Cari"), run: () => send(msg.combo(["ctrl", "f"])) },
  };
  for (const m of MEDIA) ACT["media_" + m.a] = { icon: m.icon, label: t(m.label), run: () => send(msg.media(m.a)) };
  const KNOWN = Object.keys(ACT);
  // Ranked when the section opens, so buttons never jump under the finger.
  const sering = useMemo(() => seringIds(use.counts, KNOWN), [section]); // eslint-disable-line react-hooks/exhaustive-deps

  function renderAct(id, cols) {
    const a = ACT[id];
    if (!a) return null;
    return tile({
      ...a,
      id,
      cols,
      onPress: () => {
        if (!a.long) countUse(id);
        a.run();
      },
      onLongPress: a.long
        ? () => {
            countUse(id);
            setLockHint(false);
            a.long();
          }
        : undefined,
    });
  }

  const third = { width: tileWidth(winW, 3), height: rows.tile };
  const controls = (
    <LayoutAnimationConfig skipEntering>
      <SlideTabs
        kind="tab"
        scroll
        items={SECTIONS}
        value={section}
        onChange={setSection}
        style={styles.tabs}
        tabStyle={styles.tab}
        activeColor={COLORS.chip}
        radius={12}
        renderLabel={(sec, on) => (
          <Text cap={CAP.control} style={[styles.tabText, on && styles.tabTextActive]} numberOfLines={1}>
            {t(sec)}
          </Text>
        )}
      />
      <View style={styles.ctl}>
        {section === "Sering" && <View style={grid}>{sering.map((id) => renderAct(id, 4))}</View>}
        {section === "Sistem" && <View style={grid}>{SISTEM.map((id) => renderAct(id, 5))}</View>}
        {section === "Edit" && <View style={grid}>{EDIT.map((id) => renderAct(id, 4))}</View>}
        {section === "Media" && <View style={grid}>{MEDIA.map((m) => renderAct("media_" + m.a, 4))}</View>}
        {section === "Fn" && <View style={grid}>{FKEYS.map((k) => tile({ id: k, label: k.toUpperCase(), cols: 6, onPress: () => send(msg.key(k)) }))}</View>}
        {section === "Pintasan" && (
          <ScrollView contentContainerStyle={grid} nestedScrollEnabled showsVerticalScrollIndicator={false}>
            {shortcuts.map((sc) => (
              <Animated.View key={sc.id} entering={popIn} exiting={FadeOut.duration(MOTION.closeMs)} layout={SC_LAYOUT}>
                <PressScale
                  onPress={() => send(msg.combo(comboKeys(sc)))}
                  onLongPress={(e) => setScMenu({ id: sc.id, from: pressPoint(e) })}
                  delayLongPress={380}
                  accessibilityLabel={`${sc.name}, ${comboLabel(sc)}`}
                  accessibilityHint={t("Tahan untuk pilihan lain")}
                  style={[styles.cell, styles.scCell, third]}
                >
                  <Text cap={CAP.control} style={styles.scName} numberOfLines={rows.tile < 72 ? 1 : 2}>
                    {sc.name}
                  </Text>
                  <Text cap={CAP.dense} style={styles.scCombo} numberOfLines={1}>
                    {comboLabel(sc)}
                  </Text>
                </PressScale>
              </Animated.View>
            ))}
            {shortcuts.length < MAX_SHORTCUTS ? (
              <Animated.View key="__add" layout={SC_LAYOUT}>
                <PressScale onPress={() => setEditing({})} style={[styles.cell, styles.scAdd, third]} accessibilityLabel={t("Tambah pintasan")}>
                  <MaterialCommunityIcons name="plus" size={22} color={COLORS.muted} />
                  <Text cap={CAP.control} style={styles.scAddText}>{t("Tambah")}</Text>
                </PressScale>
              </Animated.View>
            ) : null}
          </ScrollView>
        )}
        {section === "Lainnya" && (
          <View style={styles.more}>
            <View style={grid}>{APPS.map((a) => tile({ id: a.id, icon: a.icon, label: t(a.label), cols: 5, onPress: () => send(msg.open(a.id)) }))}</View>
            {/* One input row for both: an address to open, or the PC clipboard. */}
            <View style={styles.row}>
              <PressScale
                onPress={() => setField(field === "url" ? "clip" : "url")}
                style={styles.swap}
                accessibilityLabel={field === "url" ? t("Ganti ke clipboard PC") : t("Ganti ke alamat web")}
              >
                <MaterialCommunityIcons name={field === "url" ? "link-variant" : "clipboard-outline"} size={20} color={COLORS.text} />
                <MaterialCommunityIcons name="chevron-down" size={16} color={COLORS.muted} />
              </PressScale>
              <View style={styles.inputBox}>
                {field === "url" ? (
                  <TextInput style={styles.input} value={url} onChangeText={setUrl} onSubmitEditing={openUrl} placeholder="https://contoh.com" placeholderTextColor={COLORS.muted} accessibilityLabel={t("Alamat web")} autoCapitalize="none" autoCorrect={false} keyboardType="url" returnKeyType="go" />
                ) : (
                  <TextInput style={styles.input} value={clip} onChangeText={setClip} placeholder={t("Clipboard PC kosong")} placeholderTextColor={COLORS.muted} accessibilityLabel={t("Isi clipboard PC")} />
                )}
                {field === "clip" && (
                  <>
                    {!clipAuto && (
                      <PressScale onPress={() => send(msg.clipboard())} style={styles.inBtn} accessibilityLabel={t("Ambil clipboard PC")}>
                        <MaterialCommunityIcons name="refresh" size={20} color={COLORS.text} />
                      </PressScale>
                    )}
                    {/* Auto = clipboard follows both ways (clipsync.js). */}
                    <PressScale
                      onPress={() => setClipSync(!clipAuto)}
                      style={[styles.inBtn, clipAuto && styles.inBtnOn]}
                      accessibilityRole="switch"
                      accessibilityState={{ checked: clipAuto }}
                      accessibilityLabel={t("Samakan clipboard otomatis")}
                    >
                      <MaterialCommunityIcons name={clipAuto ? "sync" : "sync-off"} size={20} color={clipAuto ? COLORS.text : COLORS.muted} />
                    </PressScale>
                  </>
                )}
              </View>
              <PressScale onPress={field === "url" ? openUrl : () => send(msg.clipboard(clip))} style={styles.go}>
                <Text cap={CAP.control} style={styles.goText}>{field === "url" ? t("Buka") : t("Kirim")}</Text>
              </PressScale>
            </View>
          </View>
        )}
      </View>
    </LayoutAnimationConfig>
  );
  useViewerSlot("Win", { onTap: releaseApps, controls });
  // Both are Modals, so they show from this (empty) tab scene.
  return (
    <>
      <ShortcutEditor
        visible={editing != null}
        initial={editing}
        onSave={saveEdit}
        onDelete={editing?.id ? () => deleteShortcut(editing) : null}
        onClose={() => setEditing(null)}
      />
      <ActionMenu item={scItem} from={scMenu?.from} onClose={() => setScMenu(null)} />
    </>
  );
}

const styles = StyleSheet.create({
  ctl: { flex: 1, overflow: "hidden" },
  tabs: { flexDirection: "row", gap: 4 },
  tab: { height: 44, paddingHorizontal: 14, alignItems: "center", justifyContent: "center" },
  tabText: { color: COLORS.muted, fontWeight: "500", fontSize: 14 },
  tabTextActive: { color: COLORS.text, fontWeight: "600" },
  more: { gap: GAP },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: GAP },
  cell: { backgroundColor: COLORS.card, borderRadius: 16, alignItems: "center", justifyContent: "center", gap: 8, paddingHorizontal: 4 },
  cellTight: { gap: 2 },
  cellNarrow: { paddingHorizontal: 1, gap: 2 },
  cellActive: { backgroundColor: COLORS.hi },
  cellText: { color: COLORS.text, fontSize: 14, textAlign: "center" },
  cellTextSmall: { fontSize: 12 },
  dangerText: { color: COLORS.dangerSoft },
  scCell: { alignItems: "flex-start", gap: 4, paddingHorizontal: 12 },
  scName: { color: COLORS.text, fontWeight: "500", fontSize: 14 },
  scCombo: { color: COLORS.muted, fontSize: 12 },
  scAdd: { backgroundColor: "transparent", borderWidth: 1, borderColor: COLORS.hi, borderStyle: "dashed", gap: 4 },
  scAddText: { color: COLORS.muted, fontSize: 14 },
  row: { flexDirection: "row", gap: GAP, height: 48 },
  swap: { width: 60, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 2, borderRadius: 12, backgroundColor: COLORS.card },
  inputBox: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", backgroundColor: COLORS.card, borderWidth: 1, borderColor: COLORS.dim, borderRadius: 12, paddingRight: 2 },
  input: { flex: 1, minWidth: 0, height: 46, color: COLORS.text, fontSize: 16, paddingHorizontal: 12, paddingVertical: 0 },
  inBtn: { width: 40, height: 40, borderRadius: 8, alignItems: "center", justifyContent: "center" },
  inBtnOn: { backgroundColor: COLORS.hi },
  go: { minWidth: 64, paddingHorizontal: 12, borderRadius: 12, backgroundColor: COLORS.chip, alignItems: "center", justifyContent: "center" },
  goText: { color: COLORS.text, fontWeight: "600", fontSize: 14 },
});
