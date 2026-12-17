/**
 * Window bar (Sill-style switcher), replaces the old Alt+Tab "Apps" hold.
 * A strip of open windows with live thumbnails over the bottom of the stream.
 *   tap        -> bring that window to the front on the PC
 *   long press -> menu: Stream jendela ini / Minimize / Maksimalkan / Tutup
 *   first tile "+ Aplikasi" -> AppSheet (launch any Start-menu app)
 * While open it asks the agent for {t:"windows", thumbs:1} every 2 s; the
 * agent answers with the list and then {t:"winThumbs", thumbs:{id: base64}}.
 * Minimized windows (and old agents) have no thumbnail: an icon shows instead.
 * Wrap the bar in Block where it sits over the viewer.
 * panel: the v2 layout - "Jendela di PC" header with ✕ and a 3-per-row grid
 * that scrolls vertically, shown in the control area under the viewer.
 */
import React, { useEffect, useState } from "react";
import { Alert, Image, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import Text from "./AppText";
import { COLORS } from "./components";
import Animated, { FadeIn, FadeInDown, FadeOut } from "react-native-reanimated";
import { MotionModal, MotionPanel, PressScale, useLatched } from "./motion";
import { msg } from "./protocol";
import { addListener, getStatus, send } from "./connection";
import { pruneThumbs, tileName } from "./winbarmath";
import AppSheet from "./appsheet";

const POLL_MS = 2000;
const TW = 104;
const TH = 62;

export default function WindowThumbBar({ activeId = null, onFocus, onStream, panel = false, onClose }) {
  const [list, setList] = useState(null);
  const [thumbs, setThumbs] = useState({});
  const [menu, setMenu] = useState(null);
  const [menuFrom, setMenuFrom] = useState(null); // where the tile was held: the menu grows out of it
  const shown = useLatched(menu);
  const [apps, setApps] = useState(false);
  const [err, setErr] = useState("");
  const features = getStatus().hello?.features;
  const oldAgent = !Array.isArray(features) || !features.includes("winThumbs");

  useEffect(() => {
    const off = addListener((e) => {
      if (e.t === "windows" && Array.isArray(e.list)) {
        setList(e.list);
        setThumbs((t) => pruneThumbs(t, e.list));
      }
      if (e.t === "winThumbs" && e.thumbs && typeof e.thumbs === "object") {
        setThumbs((t) => ({ ...t, ...e.thumbs }));
        setErr(typeof e.err === "string" ? e.err : "");
      }
    });
    send(msg.windows(true));
    const timer = setInterval(() => send(msg.windows(true)), POLL_MS);
    return () => {
      clearInterval(timer);
      off();
    };
  }, []);

  function act(w, a) {
    setMenu(null);
    if (a === "stream") {
      onStream?.(w);
      return;
    }
    if (a === "close") {
      Alert.alert("Tutup jendela?", `${tileName(w)}: ${w.title}`, [
        { text: "Batal", style: "cancel" },
        {
          text: "Tutup",
          style: "destructive",
          onPress: () => send(msg.winAct(w.id, "close")),
        },
      ]);
      return;
    }
    send(msg.winAct(w.id, a));
    setTimeout(() => send(msg.windows(true)), 400);
  }

  return (
    <View style={panel ? styles.panel : styles.strip}>
      {panel && (
        <View style={styles.panelHead}>
          <Text style={styles.panelTitle}>Jendela di PC</Text>
          <Text style={styles.panelHint}>tahan = menu</Text>
          <Pressable onPress={onClose} hitSlop={10} accessibilityLabel="Tutup daftar jendela">
            <MaterialCommunityIcons name="close" size={18} color={COLORS.muted} />
          </Pressable>
        </View>
      )}
      <ScrollView
        horizontal={!panel}
        showsHorizontalScrollIndicator={false}
        showsVerticalScrollIndicator={panel}
        nestedScrollEnabled
        style={panel ? styles.panelScroll : undefined}
        contentContainerStyle={panel ? styles.grid : styles.row}
      >
        <PressScale
          onPress={() => setApps(true)}
          style={({ pressed }) => [styles.tile, panel && styles.tileGrid, styles.addTile, pressed && styles.pressed]}
          accessibilityLabel="Buka aplikasi di PC"
        >
          <View style={[styles.thumb, panel && styles.thumbGrid]}>
            <MaterialCommunityIcons name="plus" size={28} color={COLORS.muted} />
          </View>
          <Text style={styles.name} numberOfLines={1}>
            Aplikasi
          </Text>
        </PressScale>
        {list == null && <Text style={styles.empty}>Memuat jendela…</Text>}
        {list != null && !list.length && <Text style={styles.empty}>Tidak ada jendela terbuka.</Text>}
        {(list || []).map((w) => {
          const img = thumbs[w.id];
          const on = activeId != null && String(activeId) === String(w.id);
          return (
            <PressScale
              key={w.id}
              onPress={() => {
                onFocus?.(w);
                setTimeout(() => send(msg.windows(true)), 400);
              }}
              onLongPress={(e) => {
                setMenuFrom({ x: e.nativeEvent.pageX, y: e.nativeEvent.pageY });
                setMenu(w);
              }}
              delayLongPress={350}
              style={({ pressed }) => [styles.tile, panel && styles.tileGrid, on && styles.tileOn, pressed && styles.pressed]}
              accessibilityLabel={`${tileName(w)}: ${w.title}`}
            >
              <View style={[styles.thumb, panel && styles.thumbGrid]}>
                {img ? (
                  // Fades in once when the first thumbnail lands; later refreshes swap in place.
                  <Animated.View key="img" entering={FadeIn.duration(220)} style={styles.thumbImg}>
                    <Image source={{ uri: `data:image/jpeg;base64,${img}` }} style={styles.thumbImg} resizeMode="cover" fadeDuration={0} />
                  </Animated.View>
                ) : (
                  <MaterialCommunityIcons name={w.min ? "window-minimize" : "application-outline"} size={24} color={COLORS.muted} />
                )}
              </View>
              <Text style={styles.name} numberOfLines={1}>
                {tileName(w)}
              </Text>
            </PressScale>
          );
        })}
      </ScrollView>
      {(oldAgent || !!err) && (
        <Animated.View entering={FadeInDown.duration(200)} exiting={FadeOut.duration(150)}>
        <Text style={styles.notice} numberOfLines={2}>
          {oldAgent
            ? "Agent di PC masih versi lama: thumbnail, Maksimalkan, dan daftar aplikasi butuh agent terbaru (tutup lalu jalankan lagi)."
            : `Thumbnail gagal: ${err}`}
        </Text>
        </Animated.View>
      )}
      <AppSheet visible={apps} onClose={() => setApps(false)} onOpened={() => setTimeout(() => send(msg.windows(true)), 1500)} />
      <MotionModal visible={!!menu} onRequestClose={() => setMenu(null)}>
        <Pressable style={styles.shade} onPress={() => setMenu(null)}>
          {!!shown && (
            <MotionPanel from={menuFrom}>
            <Pressable style={styles.sheet} onPress={() => {}}>
              <View style={styles.head}>
                <View style={[styles.thumb, styles.headThumb]}>
                  {thumbs[shown.id] ? (
                    <Image
                      source={{
                        uri: `data:image/jpeg;base64,${thumbs[shown.id]}`,
                      }}
                      style={styles.thumbImg}
                      resizeMode="cover"
                    />
                  ) : (
                    <MaterialCommunityIcons name="application-outline" size={26} color={COLORS.muted} />
                  )}
                </View>
                <View style={styles.headText}>
                  <Text style={styles.headTitle} numberOfLines={1}>
                    {tileName(shown)}
                  </Text>
                  <Text style={styles.headSub} numberOfLines={2}>
                    {shown.title}
                  </Text>
                </View>
              </View>
              {[
                ["stream", "Stream jendela ini", "fit-to-screen-outline"],
                ["min", "Minimize", "window-minimize"],
                ["max", shown.max ? "Pulihkan ukuran" : "Maksimalkan", shown.max ? "window-restore" : "window-maximize"],
                ["close", "Tutup", "window-close"],
              ].map(([a, label, icon]) => (
                <Pressable key={a} onPress={() => act(shown, a)} style={({ pressed }) => [styles.item, pressed && styles.itemPressed]}>
                  <MaterialCommunityIcons name={icon} size={19} color={a === "close" ? COLORS.danger : COLORS.text} />
                  <Text style={[styles.itemText, a === "close" && styles.itemDanger]}>{label}</Text>
                </Pressable>
              ))}
            </Pressable>
            </MotionPanel>
          )}
        </Pressable>
      </MotionModal>
    </View>
  );
}

const styles = StyleSheet.create({
  strip: {
    backgroundColor: "rgba(9,9,11,0.92)",
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.line,
    paddingVertical: 6,
    minHeight: 48,
    justifyContent: "center",
  },
  row: { paddingHorizontal: 6, gap: 6 },
  // Panel (control area): header + 3-per-row grid that scrolls vertically.
  panel: { flex: 1, backgroundColor: COLORS.card, borderRadius: 14, borderWidth: StyleSheet.hairlineWidth, borderColor: COLORS.line, paddingHorizontal: 8, paddingTop: 6, paddingBottom: 4 },
  panelHead: { flexDirection: "row", alignItems: "center", gap: 8, paddingBottom: 6, paddingHorizontal: 2 },
  panelTitle: { color: COLORS.text, fontSize: 13, fontWeight: "700", flex: 1 },
  panelHint: { color: COLORS.muted, fontSize: 10 },
  panelScroll: { flex: 1 },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 6, paddingBottom: 4 },
  tileGrid: { width: "31.8%" },
  thumbGrid: { height: 44 },
  empty: {
    color: COLORS.muted,
    fontSize: 12,
    alignSelf: "center",
    paddingHorizontal: 8,
  },
  notice: { color: COLORS.warn, fontSize: 11, paddingHorizontal: 10, paddingTop: 4 },
  addTile: { borderColor: COLORS.line, borderStyle: "dashed", width: 76 },
  tile: {
    width: TW,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: COLORS.line,
    backgroundColor: COLORS.bg,
    padding: 3,
  },
  tileOn: { borderColor: COLORS.text, borderWidth: 2 },
  pressed: { opacity: 0.6 },
  thumb: {
    height: TH,
    borderRadius: 5,
    backgroundColor: COLORS.chip,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
  },
  thumbImg: { width: "100%", height: "100%" },
  name: {
    color: COLORS.text,
    fontSize: 11,
    fontWeight: "600",
    marginTop: 3,
    paddingHorizontal: 2,
  },
  shade: {
    flex: 1,
    justifyContent: "center",
    padding: 28,
  },
  sheet: {
    backgroundColor: COLORS.card,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: COLORS.line,
    overflow: "hidden",
    paddingBottom: 6,
  },
  head: {
    flexDirection: "row",
    gap: 12,
    padding: 14,
    alignItems: "center",
    borderBottomWidth: 1,
    borderBottomColor: COLORS.line,
  },
  headThumb: { width: TW, height: TH },
  headText: { flex: 1 },
  headTitle: { color: COLORS.text, fontSize: 16, fontWeight: "700" },
  headSub: { color: COLORS.muted, fontSize: 11, marginTop: 2 },
  item: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  itemPressed: { backgroundColor: "rgba(255,255,255,0.06)" },
  itemText: { color: COLORS.text, fontSize: 14, fontWeight: "500" },
  itemDanger: { color: COLORS.danger },
});
