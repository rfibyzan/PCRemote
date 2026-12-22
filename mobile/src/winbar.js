/**
 * Window bar (Sill-style switcher), replaces the old Alt+Tab "Apps" hold.
 * A strip of open windows with live thumbnails over the bottom of the stream.
 *   tap        -> bring that window to the front on the PC
 *   long press -> menu: Stream jendela ini / Minimize / Maksimalkan / Tutup
 *   first tile "+ Aplikasi" -> AppSheet (launch any Start-menu app)
 * While open it asks the agent for {t:"windows", thumbs:1} every 2 s; the
 * agent answers with the list and then {t:"winThumbs", thumbs:{id: base64}}.
 * Minimized windows (and old agents) have no thumbnail: an icon shows instead.
 * panel: header and a 3-per-row grid that scrolls vertically, shown in the
 * control area under the viewer.
 */
import React, { useEffect, useState } from "react";
import { Alert, Image, ScrollView, StyleSheet, View } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import Animated, { FadeIn } from "react-native-reanimated";
import ActionMenu, { pressPoint } from "./ActionMenu";
import Text, { CAP } from "./AppText";
import { useT } from "./i18n";
import { MOTION, PressScale } from "./motion";
import { COLORS } from "./theme";
import { msg } from "./protocol";
import { addListener, getStatus, send } from "./connection";
import { pruneThumbs, tileName } from "./winbarmath";
import AppSheet from "./appsheet";

const POLL_MS = 2000;

/** Picture of a window, or an icon while there is none (minimized, old agent). */
function Thumb({ img, min, style }) {
  return (
    <View style={[styles.thumb, style]}>
      {img ? (
        // Fades in once when the first thumbnail lands; later ones swap in place.
        <Animated.View key="img" entering={FadeIn.duration(MOTION.openMs)} style={styles.thumbImg}>
          <Image source={{ uri: `data:image/jpeg;base64,${img}` }} style={styles.thumbImg} resizeMode="cover" fadeDuration={0} />
        </Animated.View>
      ) : (
        <MaterialCommunityIcons name={min ? "window-minimize" : "application-outline"} size={24} color={COLORS.muted} />
      )}
    </View>
  );
}

export default function WindowThumbBar({ activeId = null, onFocus, onStream, onClose }) {
  const t = useT();
  const [list, setList] = useState(null);
  const [thumbs, setThumbs] = useState({});
  const [menu, setMenu] = useState(null); // {w, from}
  const [apps, setApps] = useState(false);
  const [err, setErr] = useState("");
  const features = getStatus().hello?.features;
  const oldAgent = !Array.isArray(features) || !features.includes("winThumbs");

  useEffect(() => {
    const off = addListener((e) => {
      if (e.t === "windows" && Array.isArray(e.list)) {
        setList(e.list);
        setThumbs((old) => pruneThumbs(old, e.list));
      }
      if (e.t === "winThumbs" && e.thumbs && typeof e.thumbs === "object") {
        setThumbs((old) => ({ ...old, ...e.thumbs }));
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
    if (a === "stream") {
      onStream?.(w);
      return;
    }
    if (a === "close") {
      Alert.alert(t("Tutup jendela {name}?", { name: tileName(w) }), w.title, [
        { text: t("Batal"), style: "cancel" },
        {
          text: t("Tutup jendela"),
          style: "destructive",
          onPress: () => send(msg.winAct(w.id, "close")),
        },
      ]);
      return;
    }
    send(msg.winAct(w.id, a));
    setTimeout(() => send(msg.windows(true)), 400);
  }

  const held = menu?.w;
  const menuItem = held && {
    art: <Thumb img={thumbs[held.id]} min={held.min} style={styles.headThumb} />,
    title: tileName(held),
    sub: held.title,
    actions: [
      { id: "stream", icon: "fit-to-screen-outline", label: t("Tampilkan jendela ini saja"), onPress: () => act(held, "stream") },
      { id: "min", icon: "window-minimize", label: t("Kecilkan ke taskbar"), onPress: () => act(held, "min") },
      { id: "max", icon: held.max ? "window-restore" : "window-maximize", label: held.max ? t("Kembalikan ukuran") : t("Penuhi layar"), onPress: () => act(held, "max") },
      { id: "close", icon: "window-close", label: t("Tutup jendela"), danger: true, onPress: () => act(held, "close") },
    ],
  };

  return (
    <View style={styles.panel}>
      <View style={styles.panelHead}>
        <View style={styles.panelTexts}>
          <Text cap={CAP.control} style={styles.panelTitle} accessibilityRole="header">
            {t("Jendela di PC")}
          </Text>
          <Text cap={CAP.control} style={styles.panelHint} numberOfLines={1}>
            {t("Tahan jendela untuk pilihan lain")}
          </Text>
        </View>
        <PressScale onPress={onClose} style={styles.panelClose} accessibilityLabel={t("Tutup daftar jendela")}>
          <MaterialCommunityIcons name="close" size={22} color={COLORS.text} />
        </PressScale>
      </View>
      {(oldAgent || !!err) && (
        <Text style={styles.notice}>{oldAgent ? t("PC Remote di PC perlu diperbarui untuk menampilkan gambar jendela.") : t("Gambar jendela gagal diambil dari PC.")}</Text>
      )}
      <ScrollView nestedScrollEnabled style={styles.panelScroll} contentContainerStyle={styles.grid}>
        <PressScale onPress={() => setApps(true)} style={[styles.tile, styles.addTile]} accessibilityLabel={t("Buka aplikasi lain di PC")}>
          <View style={styles.addIcon}>
            <MaterialCommunityIcons name="plus" size={26} color={COLORS.muted} />
          </View>
          <Text cap={CAP.dense} style={styles.name} numberOfLines={1}>
            {t("Aplikasi")}
          </Text>
        </PressScale>
        {list == null && <Text style={styles.empty}>{t("Memuat jendela")}</Text>}
        {list != null && !list.length && <Text style={styles.empty}>{t("Tidak ada jendela terbuka.")}</Text>}
        {(list || []).map((w) => {
          const on = activeId != null && String(activeId) === String(w.id);
          return (
            <PressScale
              key={w.id}
              onPress={() => {
                onFocus?.(w);
                setTimeout(() => send(msg.windows(true)), 400);
              }}
              onLongPress={(e) => setMenu({ w, from: pressPoint(e) })}
              delayLongPress={350}
              style={[styles.tile, on && styles.tileOn]}
              accessibilityLabel={`${tileName(w)}: ${w.title}`}
              accessibilityState={{ selected: on }}
            >
              <Thumb img={thumbs[w.id]} min={w.min} />
              <Text cap={CAP.dense} style={styles.name} numberOfLines={1}>
                {tileName(w)}
              </Text>
            </PressScale>
          );
        })}
      </ScrollView>
      <AppSheet visible={apps} onClose={() => setApps(false)} onOpened={() => setTimeout(() => send(msg.windows(true)), 1500)} />
      <ActionMenu item={menuItem} from={menu?.from} onClose={() => setMenu(null)} />
    </View>
  );
}

const styles = StyleSheet.create({
  panel: { flex: 1, gap: 8 },
  panelHead: { flexDirection: "row", alignItems: "center", gap: 8 },
  panelTexts: { flex: 1, minWidth: 0 },
  panelTitle: { color: COLORS.text, fontSize: 16, fontWeight: "600" },
  panelHint: { color: COLORS.muted, fontSize: 12, lineHeight: 16 },
  panelClose: { width: 44, height: 44, borderRadius: 12, backgroundColor: COLORS.card, alignItems: "center", justifyContent: "center" },
  panelScroll: { flex: 1 },
  notice: { color: COLORS.muted, fontSize: 12, lineHeight: 16 },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 8, paddingBottom: 8 },
  // Three in a row; the border is always there so choosing one moves nothing.
  tile: { width: "31.5%", borderRadius: 12, borderWidth: 2, borderColor: COLORS.card, backgroundColor: COLORS.card, padding: 4, gap: 4 },
  tileOn: { borderColor: COLORS.fill },
  addTile: { backgroundColor: "transparent", borderColor: COLORS.hi, borderWidth: 1, borderStyle: "dashed" },
  addIcon: { height: 56, alignItems: "center", justifyContent: "center" },
  thumb: { height: 56, borderRadius: 8, backgroundColor: COLORS.chip, overflow: "hidden", alignItems: "center", justifyContent: "center" },
  thumbImg: { width: "100%", height: "100%" },
  headThumb: { width: 88 },
  name: { color: COLORS.text, fontSize: 12, lineHeight: 16, textAlign: "center" },
  empty: { color: COLORS.muted, fontSize: 14, alignSelf: "center", paddingHorizontal: 8 },
});
