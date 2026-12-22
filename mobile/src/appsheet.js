/**
 * App launcher sheet, opened from the "+ Aplikasi" tile of the window bar.
 * Lists every Start-menu app on the PC with its real icon:
 *   search (filters as you type), "Terakhir dibuka" (pinned first, then the
 *   apps opened from this phone), then all apps A-Z.
 *   tap        -> open the app on the PC
 *   long press -> Buka / Jalankan sebagai admin / Sematkan (Lepas sematan)
 * Recent + pinned ids are saved on the phone. The list is cached on the agent
 * (on disk, refreshed in the background) and in a file here, so it shows at
 * once; the refresh button rescans.
 */
import React, { useEffect, useMemo, useState } from "react";
import { FlatList, Image, Pressable, StyleSheet, TextInput, View, useWindowDimensions } from "react-native";
import * as SecureStore from "expo-secure-store";
import { File, Paths } from "expo-file-system";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import Animated, { FadeIn } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import ActionMenu, { pressPoint } from "./ActionMenu";
import { showMessage } from "./dialog";
import Text from "./AppText";
import Sheet, { SheetHead, SheetTool } from "./Sheet";
import { tr as say, useT } from "./i18n";
import { EASE, MOTION, PressScale } from "./motion";
import { staggerDelay } from "./motionmath";
import { COLORS } from "./theme";
import { msg } from "./protocol";
import { addListener, getStatus, send } from "./connection";
import { filterApps, pushRecent, quickRow, togglePin } from "./appsmath";
import { registerSetting, settingChanged } from "./settingsync";

const STORE = "pcr_apps";
const ICON = 44;
const CELL = 80; // least width of a grid cell
const PAD = 12; // side padding of the lists
const OLD_AGENT_MS = 25000;

let cachedList = null; // survives closing the sheet
let prefs = { recent: [], pinned: [] };

// The last list (with icons, ~800 KB) is also kept in a file, per PC, so the
// sheet shows it at once even right after the app starts; the agent's answer
// replaces it a moment later.
const DISK_NAME = "apps-cache.json";
let diskWritten = "";
function readDiskList(pc) {
  try {
    const f = new File(Paths.document, DISK_NAME);
    if (!f.exists) return null;
    const v = JSON.parse(f.textSync());
    return v && v.pc === pc && Array.isArray(v.list) ? v.list : null;
  } catch {
    return null;
  }
}
function writeDiskList(pc, list) {
  try {
    const text = JSON.stringify({ pc, list });
    if (text === diskWritten) return;
    const f = new File(Paths.document, DISK_NAME);
    if (!f.exists) f.create();
    f.write(text);
    diskWritten = text;
  } catch {
    // cache only
  }
}
let prefsLoaded = false;

const prefListeners = new Set();
function savePrefs() {
  SecureStore.setItemAsync(STORE, JSON.stringify(prefs)).catch(() => {});
  settingChanged("apps", prefs);
}
registerSetting("apps", {
  read: async () => {
    const v = await SecureStore.getItemAsync(STORE);
    return v ? JSON.parse(v) : null;
  },
  apply: (p) => {
    if (!p || !Array.isArray(p.recent) || !Array.isArray(p.pinned)) return;
    prefs = { recent: p.recent, pinned: p.pinned };
    prefsLoaded = true;
    SecureStore.setItemAsync(STORE, JSON.stringify(prefs)).catch(() => {});
    for (const l of [...prefListeners]) l(prefs);
  },
});

function AppIcon({ app, size = ICON }) {
  if (app.icon) {
    return <Image source={{ uri: `data:image/png;base64,${app.icon}` }} style={{ width: size, height: size }} fadeDuration={0} />;
  }
  return (
    <View style={[styles.letter, { width: size, height: size, borderRadius: size / 4 }]}>
      <Text style={styles.letterText}>{(app.name || "?")[0].toUpperCase()}</Text>
    </View>
  );
}

export default function AppSheet({ visible, onClose, onOpened }) {
  const t = useT();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const [list, setList] = useState(() => {
    if (cachedList == null) cachedList = readDiskList(getStatus().pcName || "");
    return cachedList;
  });
  const [state, setState] = useState({
    recent: prefs.recent,
    pinned: prefs.pinned,
  });
  const [q, setQ] = useState("");
  const [menu, setMenu] = useState(null); // {app, from}
  const [fresh, setFresh] = useState(false); // grid cells fade in only right after opening
  const [loading, setLoading] = useState(false);
  const [stale, setStale] = useState(false); // no answer yet after OLD_AGENT_MS
  const [error, setError] = useState("");
  const features = getStatus().hello?.features;
  const oldAgent = !Array.isArray(features) || !features.includes("apps");

  const gridW = Math.min(width, 520) - PAD * 2;
  const cols = Math.max(4, Math.floor(gridW / CELL));
  const cellW = Math.floor(gridW / cols);

  useEffect(() => {
    const onPrefs = (p) => setState({ recent: p.recent, pinned: p.pinned });
    prefListeners.add(onPrefs);
    return () => prefListeners.delete(onPrefs);
  }, []);

  useEffect(() => {
    if (prefsLoaded) return;
    SecureStore.getItemAsync(STORE)
      .then((v) => {
        const p = v ? JSON.parse(v) : null;
        if (p && Array.isArray(p.recent) && Array.isArray(p.pinned)) prefs = { recent: p.recent, pinned: p.pinned };
      })
      .catch(() => {})
      .finally(() => {
        prefsLoaded = true;
        setState({ recent: prefs.recent, pinned: prefs.pinned });
      });
  }, []);

  useEffect(() => {
    if (!visible) return undefined;
    const off = addListener((e) => {
      if (e.t === "apps" && Array.isArray(e.list)) {
        cachedList = e.list;
        setList(e.list);
        if (e.list.length) writeDiskList(getStatus().pcName || "", e.list);
        setLoading(false);
        setStale(false);
        setError(typeof e.error === "string" ? e.error : e.error ? "?" : "");
      }
      if (e.t === "appOpen" && e.ok === false) {
        showMessage({ title: say("Aplikasi tidak bisa dibuka"), body: say("Aplikasi ini sudah tidak ada di PC. Muat ulang daftarnya.") });
      }
    });
    if (!oldAgent) load(false);
    return () => {
      off();
      setQ("");
      setMenu(null);
    };
  }, [visible]);

  // Let grid cells fade in for a moment after the sheet opens or the list
  // arrives; later mounts (scrolling, searching) appear at once.
  const hasList = list != null;
  useEffect(() => {
    if (!visible) return undefined;
    setFresh(true);
    const t = setTimeout(() => setFresh(false), 900);
    return () => clearTimeout(t);
  }, [visible, hasList]);

  useEffect(() => {
    if (!loading) return undefined;
    const t = setTimeout(() => setStale(true), OLD_AGENT_MS);
    return () => clearTimeout(t);
  }, [loading]);

  function load(refresh) {
    setLoading(true);
    setStale(false);
    send(msg.apps(refresh));
  }

  function update(next) {
    prefs = next;
    setState(next);
    savePrefs();
  }

  function open(app, admin = false) {
    send(msg.appOpen(app.id, admin));
    update({ ...prefs, recent: pushRecent(prefs.recent, app.id) });
    onOpened?.(app);
    onClose?.();
  }

  const quick = useMemo(() => quickRow(list, state.recent, state.pinned), [list, state]);
  const found = useMemo(() => filterApps(list, q), [list, q]);
  const searching = q.trim().length > 0;

  const pinned = (app) => state.pinned.includes(app.id);
  const holdMenu = (app) => (e) => setMenu({ app, from: pressPoint(e) });
  const menuItem = menu && {
    art: <AppIcon app={menu.app} size={48} />,
    title: menu.app.name,
    actions: [
      { id: "open", icon: "open-in-app", label: t("Buka"), onPress: () => open(menu.app) },
      menu.app.admin && { id: "admin", icon: "shield-account-outline", label: t("Jalankan sebagai admin"), onPress: () => open(menu.app, true) },
      {
        id: "pin",
        icon: pinned(menu.app) ? "pin-off-outline" : "pin-outline",
        label: pinned(menu.app) ? t("Lepas sematan") : t("Sematkan di atas"),
        onPress: () => update({ ...prefs, pinned: togglePin(prefs.pinned, menu.app.id) }),
      },
    ].filter(Boolean),
  };

  const cell = (app, index = 0) => (
    <Animated.View key={app.id} entering={fresh && index < 40 ? FadeIn.delay(staggerDelay(index, cols)).duration(MOTION.openMs).easing(EASE) : undefined}>
      <PressScale onPress={() => open(app)} onLongPress={holdMenu(app)} delayLongPress={350} style={[styles.cell, { width: cellW }]} accessibilityLabel={app.name} accessibilityHint={t("Tahan untuk pilihan lain")}>
        <View>
          <AppIcon app={app} />
          {pinned(app) && (
            <View style={styles.pin}>
              <MaterialCommunityIcons name="pin" size={12} color={COLORS.onFill} />
            </View>
          )}
        </View>
        <Text style={styles.cellName} numberOfLines={2}>
          {app.name}
        </Text>
      </PressScale>
    </Animated.View>
  );

  const header = (
    <View>
      {quick.length > 0 && (
        <>
          <Text style={styles.section}>{t("Terakhir dibuka")}</Text>
          <View style={styles.quick}>{quick.slice(0, cols).map(cell)}</View>
        </>
      )}
      {list?.length > 0 && <Text style={styles.section}>{t("Semua aplikasi")}</Text>}
    </View>
  );
  const listPad = { paddingHorizontal: PAD, paddingBottom: 24 + insets.bottom };

  let body;
  if (list == null) {
    body = (
      <Text style={styles.empty}>
        {oldAgent
          ? t("PC Remote di PC perlu diperbarui untuk menampilkan daftar aplikasi.")
          : stale
            ? t("PC belum menjawab. Coba muat ulang.")
            : t("Memuat daftar aplikasi. Pertama kali bisa beberapa detik.")}
      </Text>
    );
  } else if (searching) {
    body = (
      <FlatList
        data={found}
        keyExtractor={(a) => a.id}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={listPad}
        ListEmptyComponent={<Text style={styles.empty}>{t("Tidak ada aplikasi bernama {name}.", { name: q.trim() })}</Text>}
        renderItem={({ item }) => (
          <Pressable onPress={() => open(item)} onLongPress={holdMenu(item)} delayLongPress={350} style={({ pressed }) => [styles.row, pressed && styles.rowOn]} accessibilityRole="button">
            <AppIcon app={item} size={36} />
            <Text style={styles.rowName} numberOfLines={1}>
              {item.name}
            </Text>
            {pinned(item) && <MaterialCommunityIcons name="pin" size={16} color={COLORS.muted} />}
          </Pressable>
        )}
      />
    );
  } else {
    body = (
      <FlatList
        key={`g${cols}`}
        data={list}
        numColumns={cols}
        keyExtractor={(a) => a.id}
        contentContainerStyle={listPad}
        ListHeaderComponent={header}
        ListEmptyComponent={<Text style={styles.empty}>{error ? t("Daftar aplikasi gagal dibaca. Coba muat ulang.") : t("Tidak ada aplikasi di PC ini.")}</Text>}
        renderItem={({ item, index }) => cell(item, index)}
        initialNumToRender={40}
      />
    );
  }

  return (
    <Sheet visible={visible} onClose={onClose} share={0.82} fixed>
      <SheetHead title={t("Aplikasi di PC")} onClose={onClose}>
        <SheetTool icon="refresh" label={t("Muat ulang daftar aplikasi")} onPress={() => load(true)} disabled={loading} />
      </SheetHead>
      <View style={styles.search}>
        <MaterialCommunityIcons name="magnify" size={20} color={COLORS.muted} />
        <TextInput
          value={q}
          onChangeText={setQ}
          placeholder={t("Cari aplikasi")}
          placeholderTextColor={COLORS.muted}
          accessibilityLabel={t("Cari aplikasi")}
          style={styles.input}
          autoCorrect={false}
          autoCapitalize="none"
          returnKeyType="go"
          onSubmitEditing={() => found[0] && open(found[0])}
        />
        {!!q && (
          <PressScale onPress={() => setQ("")} style={styles.clear} accessibilityLabel={t("Kosongkan pencarian")}>
            <MaterialCommunityIcons name="close" size={20} color={COLORS.muted} />
          </PressScale>
        )}
      </View>
      <View style={styles.body}>{body}</View>
      <ActionMenu item={menuItem} from={menu?.from} onClose={() => setMenu(null)} />
    </Sheet>
  );
}

const styles = StyleSheet.create({
  search: { flexDirection: "row", alignItems: "center", gap: 8, marginHorizontal: 16, height: 48, paddingLeft: 16, paddingRight: 2, backgroundColor: COLORS.card, borderWidth: 1, borderColor: COLORS.dim, borderRadius: 12 },
  input: { flex: 1, minWidth: 0, color: COLORS.text, fontSize: 16, paddingVertical: 0 },
  clear: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  body: { flex: 1, paddingTop: 8 },
  section: { color: COLORS.text, fontSize: 14, fontWeight: "600", marginTop: 8, marginBottom: 4, paddingHorizontal: 8 },
  quick: { flexDirection: "row", marginBottom: 8 },
  cell: { alignItems: "center", gap: 6, paddingVertical: 8, paddingHorizontal: 4 },
  cellName: { color: COLORS.text, fontSize: 12, lineHeight: 16, minHeight: 32, textAlign: "center" },
  pin: { position: "absolute", top: -4, right: -6, width: 18, height: 18, borderRadius: 9, backgroundColor: COLORS.fill, alignItems: "center", justifyContent: "center" },
  letter: { backgroundColor: COLORS.chip, alignItems: "center", justifyContent: "center" },
  letterText: { color: COLORS.text, fontSize: 16, fontWeight: "600" },
  row: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 56, paddingHorizontal: 8, borderRadius: 12 },
  rowOn: { backgroundColor: COLORS.chip },
  rowName: { flex: 1, minWidth: 0, color: COLORS.text, fontSize: 16 },
  empty: { color: COLORS.muted, fontSize: 14, lineHeight: 20, textAlign: "center", marginTop: 32, paddingHorizontal: 24 },
});
