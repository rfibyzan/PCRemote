/** TYPE: shared viewer on top, control area below:
 *   main row: "Ketik ke PC" (default) or a text field + Kirim, and the button
 *          that switches between the two
 *     - Ketik langsung: opens the phone keyboard (normal layout; "123" in the
 *       typing bar switches to the number-row keyboard) on a hidden input;
 *       every key goes to the PC at once as REAL key presses.
 *       While typing, the viewer chrome hides: a typing bar on top shows what
 *       already went to the PC (+ caret) and the quick keys dock at the bottom
 *       of the viewer, right above the phone keyboard.
 *     - Kolom teks: type into a field, "Kirim" sends it as Unicode (long text).
 *   two key rows (fixed, never scroll): Esc Tab Ctrl Alt Shift Win more /
 *          Backspace Enter and arrows; "more" flips the first to Del Home End
 *          PgUp PgDn Ins Paste. Docked above the keyboard: one row.
 *          Ctrl/Alt/Shift/Win: tap = held for the NEXT key only (released
 *          after it), long press = locked until tapped again.
 *   history & favourites of texts sent with the text field; tap = send, long
 *          press = favourite / delete. Left out on short screens. (Live typing
 *          is never recorded: it is where passwords get typed.)
 * Protocol/functions preserved: key tap, down-only hold, combo chords, text.
 */
import React, { useEffect, useRef, useState } from "react";
import { Keyboard, ScrollView, StyleSheet, TextInput, View, useWindowDimensions } from "react-native";
import * as SecureStore from "expo-secure-store";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import Text, { CAP } from "../AppText";
import ActionMenu, { pressPoint } from "../ActionMenu";
import { COLORS } from "../theme";
import { useT } from "../i18n";
import { PressScale } from "../motion";
import { Block } from "../viewer";
import { useViewerSlot } from "../viewerslot";
import { setSel } from "../controls";
import { SENTINELS, chordKey, liveDiff, nextSentinel, pushRecent } from "../typediff";
import { NARROW, typeRows } from "../tablayout";
import { useControlHeight } from "../uselayout";
import { registerSetting, settingChanged } from "../settingsync";
import { msg } from "../protocol";
import { addListener, send } from "../connection";
import { setCaretFollow, useCaretPref } from "../caretpref";

const MODS = ["ctrl", "alt", "shift", "win"];
const DOCK_H = 44;
// Last key page (A = Esc/Tab/modifiers, B = Del/Home/End/...) survives tab switches.
let lastPage = "A";
const STORE_TYPE = "pcremote.type"; // { mode: "live" | "field", hold: bool, kb: "text" | "num" }
// kb "text": normal phone keyboard (numbers behind ?123, no suggestions).
// kb "num": the old visible-password keyboard (fixed number row, never
// predicts) - fallback for keyboards that still compose words.
// hold: kept for settings sync with older versions (modifiers are one-shot
// with long-press lock since v2).
const pref = { mode: "live", hold: true, kb: "text", loaded: false };
const RECENT_MAX = 40;
const prefListeners = new Set();
function storePref() {
  SecureStore.setItemAsync(STORE_TYPE, JSON.stringify({ mode: pref.mode, hold: pref.hold, kb: pref.kb })).catch(() => {});
}
function savePref() {
  storePref();
  settingChanged("type", { mode: pref.mode, hold: pref.hold, kb: pref.kb });
}
registerSetting("type", {
  read: async () => {
    const raw = await SecureStore.getItemAsync(STORE_TYPE);
    return raw ? JSON.parse(raw) : null;
  },
  apply: (v) => {
    if (!v) return;
    if (v.mode === "live" || v.mode === "field") pref.mode = v.mode;
    if (typeof v.hold === "boolean") pref.hold = v.hold;
    if (v.kb === "text" || v.kb === "num") pref.kb = v.kb;
    pref.loaded = true;
    storePref();
    for (const l of [...prefListeners]) l();
  },
});

// ---- History & favourites (texts sent with Kolom teks) ----
const STORE_SNIPS = "pcremote.snips"; // [{ t: string, fav: bool }]
const SNIP_MAX = 12; // non-favourite entries kept
const SNIP_LEN = 500;
function normSnips(list) {
  const arr = Array.isArray(list) ? list.filter((s) => s && typeof s.t === "string" && s.t) : [];
  const favs = arr.filter((s) => s.fav);
  const rest = arr.filter((s) => !s.fav).slice(0, SNIP_MAX);
  return [...favs, ...rest].map((s) => ({ t: s.t.slice(0, SNIP_LEN), fav: !!s.fav }));
}
function addSnip(list, text) {
  const t = String(text || "").slice(0, SNIP_LEN);
  if (!t.trim()) return list;
  const old = list.find((s) => s.t === t);
  const others = list.filter((s) => s.t !== t);
  return normSnips([{ t, fav: !!old?.fav }, ...others]);
}
function snipLabel(t) {
  const one = t.replace(/\s+/g, " ").trim();
  return one.length > 24 ? one.slice(0, 23) + "…" : one;
}

export default function TypeScreen() {
  const t = useT();
  const rows = typeRows(useControlHeight());
  const [held, setHeld] = useState([]);
  const [locked, setLocked] = useState([]);
  const [mode, setModeState] = useState(pref.mode);
  const [kb, setKbState] = useState(pref.kb);
  const [free, setFree] = useState("");
  const [typing, setTyping] = useState(false);
  const [recent, setRecent] = useState("");
  const [page, setPageState] = useState(lastPage);
  function setPage(v) {
    lastPage = v;
    setPageState(v);
  }
  const [snips, setSnipsState] = useState([]);
  const liveRef = useRef(null);
  const liveVal = useRef(SENTINELS[0]);
  const liveSentinel = useRef(SENTINELS[1]); // the reset we last asked for
  const [liveText, setLiveText] = useState(SENTINELS[0]);
  function setKb(v) {
    pref.kb = v;
    savePref();
    setKbState(v);
  }
  function setMode(v) {
    pref.mode = v;
    savePref();
    setModeState(v);
  }
  function setSnips(next) {
    setSnipsState(next);
    SecureStore.setItemAsync(STORE_SNIPS, JSON.stringify(next)).catch(() => {});
  }
  // Saved choices (mode, keyboard) survive restarts.
  useEffect(() => {
    SecureStore.getItemAsync(STORE_SNIPS)
      .then((raw) => setSnipsState(normSnips(raw ? JSON.parse(raw) : [])))
      .catch(() => {});
    if (pref.loaded) return;
    SecureStore.getItemAsync(STORE_TYPE)
      .then((raw) => {
        pref.loaded = true;
        const v = raw ? JSON.parse(raw) : null;
        if (v && (v.mode === "live" || v.mode === "field")) {
          pref.mode = v.mode;
          setModeState(v.mode);
        }
        if (v && typeof v.hold === "boolean") pref.hold = v.hold;
        if (v && (v.kb === "text" || v.kb === "num")) {
          pref.kb = v.kb;
          setKbState(v.kb);
        }
      })
      .catch(() => {
        pref.loaded = true;
      });
  }, []);
  // Settings restored from the PC (settingsync) refresh the toggles.
  useEffect(() => {
    const onPref = () => {
      setModeState(pref.mode);
      setKbState(pref.kb);
    };
    prefListeners.add(onPref);
    return () => prefListeners.delete(onPref);
  }, []);
  // Live typing owns the viewer chrome while the keyboard is up.
  useEffect(() => {
    setSel({ typing });
  }, [typing]);
  // "Zoom ikut teks": the PC reports the caret only while we type with it on
  // (again after a reconnect, the new socket starts with it off).
  const caretPref = useCaretPref();
  const wantCaret = typing && caretPref.follow;
  useEffect(() => {
    send(msg.caretWatch(wantCaret));
    if (!wantCaret) return undefined;
    const off = addListener((e) => {
      if (e.t === "hello") send(msg.caretWatch(true));
    });
    return () => {
      off();
      send(msg.caretWatch(false));
    };
  }, [wantCaret]);
  useEffect(() => {
    const sub = Keyboard.addListener("keyboardDidHide", () => {
      liveRef.current?.blur();
      setTyping(false);
    });
    return () => {
      sub.remove();
      setSel({ typing: false });
    };
  }, []);
  // Modifier cleanup: held Ctrl/Alt/Shift/Win must never stay down on the PC
  // after unmount, socket close, or across a reconnect.
  const heldRef = useRef([]);
  heldRef.current = held;
  const lockedRef = useRef([]);
  lockedRef.current = locked;
  useEffect(() => {
    const off = addListener((event) => {
      if (event.t === "close" && heldRef.current.length) {
        send(msg.combo([...heldRef.current], false, true)); // best-effort
      }
      if (event.t === "hello" && heldRef.current.length) {
        send(msg.combo([...heldRef.current], false, true));
        setHeld([]);
        setLocked([]);
      }
    });
    return () => {
      off();
      if (heldRef.current.length) send(msg.combo([...heldRef.current], false, true));
    };
  }, []);

  // Set the modifiers that are down on the PC to exactly `next`.
  function setDown(next) {
    const cur = heldRef.current;
    if (cur.length) send(msg.combo([...cur], false, true)); // release all
    if (next.length) send(msg.combo(next, true, false)); // re-hold the rest
    heldRef.current = next;
    setHeld(next);
  }

  // After a key/char went out with modifiers: one-shot ones let go, locked stay.
  function afterKey() {
    const cur = heldRef.current;
    if (!cur.length) return;
    const keep = cur.filter((k) => lockedRef.current.includes(k));
    if (keep.length !== cur.length) setDown(keep);
  }

  function tapKey(key) {
    const cur = heldRef.current;
    if (cur.length) {
      // chord: held modifiers + this key
      send(msg.combo([...cur, key]));
      afterKey();
      return;
    }
    send(msg.key(key));
  }

  function tapModifier(key) {
    const cur = heldRef.current;
    if (cur.includes(key)) {
      setLocked((l) => l.filter((k) => k !== key));
      lockedRef.current = lockedRef.current.filter((k) => k !== key);
      setDown(cur.filter((k) => k !== key));
      return;
    }
    send(msg.key(key, true, undefined)); // down only
    const next = [...cur, key];
    heldRef.current = next;
    setHeld(next);
  }

  function lockModifier(key) {
    if (!heldRef.current.includes(key)) tapModifier(key);
    if (!lockedRef.current.includes(key)) {
      lockedRef.current = [...lockedRef.current, key];
      setLocked(lockedRef.current);
    }
  }

  // Paste = Ctrl+V on the PC.
  function paste() {
    send(msg.combo(["ctrl", "v"]));
  }

  // ---- Ketik langsung ----
  function sendLive(added, removed) {
    for (let i = 0; i < Math.min(removed, 50); i += 1) send(msg.key("backspace"));
    if (!added) return;
    const cur = heldRef.current;
    if (cur.length) {
      // Held Ctrl/Alt/Shift/Win + a char = a real chord (Listary Ctrl+Shift+Alt+/).
      let rest = "";
      for (const ch of added) {
        const k = chordKey(ch);
        if (k) send(msg.combo([...cur, k]));
        else rest += ch;
      }
      if (rest) send(msg.text(rest, true));
      afterKey();
      return;
    }
    send(msg.text(added, true));
  }
  function handleLiveChange(t) {
    // liveVal = what the native field really holds (last onChangeText), which
    // may still be the old text if our sentinel reset has not landed yet.
    const { removed, added } = liveDiff(liveVal.current, t, liveSentinel.current);
    liveVal.current = t;
    if (!removed && !added) return;
    sendLive(added, removed);
    setRecent((r) => pushRecent(r, added, removed, RECENT_MAX));
    // Reset to a fresh sentinel so the next Backspace still has something to eat.
    const reset = nextSentinel(t);
    liveSentinel.current = reset;
    setLiveText(reset);
  }
  function startLive() {
    setRecent("");
    setTyping(true);
    setTimeout(() => liveRef.current?.focus(), 30);
  }
  function stopLive() {
    liveRef.current?.blur();
    Keyboard.dismiss();
    setTyping(false);
  }

  function sendField() {
    if (!free) return;
    send(msg.text(free));
    setSnips(addSnip(snips, free));
    setFree("");
  }

  const [menu, setMenu] = useState(null); // {snip, from}
  const snipActions = menu && {
    icon: menu.snip.fav ? "star" : "history",
    title: snipLabel(menu.snip.t),
    actions: [
      {
        id: "fav",
        icon: menu.snip.fav ? "star-off-outline" : "star-outline",
        label: menu.snip.fav ? t("Hapus dari favorit") : t("Jadikan favorit"),
        onPress: () => setSnips(normSnips(snips.map((x) => (x.t === menu.snip.t ? { ...x, fav: !x.fav } : x)))),
      },
      { id: "delete", icon: "trash-can-outline", label: t("Hapus"), danger: true, onPress: () => setSnips(snips.filter((x) => x.t !== menu.snip.t)) },
    ],
  };

  const modLabel = (k) => k[0].toUpperCase() + k.slice(1);
  // Every key by id; rows below only list ids, so no row ever scrolls.
  const K = {
    esc: { label: "Esc", onPress: () => tapKey("esc") },
    tab: { label: "Tab", onPress: () => tapKey("tab") },
    enter: { label: "Enter", flex: 88, onPress: () => tapKey("enter") },
    bksp: { icon: "backspace-outline", a11y: "Backspace", flex: 72, onPress: () => tapKey("backspace") },
    del: { label: "Del", onPress: () => tapKey("delete") },
    home: { label: "Home", onPress: () => tapKey("home") },
    end: { label: "End", onPress: () => tapKey("end") },
    pgup: { label: "PgUp", onPress: () => tapKey("pageup") },
    pgdn: { label: "PgDn", onPress: () => tapKey("pagedown") },
    ins: { label: "Ins", onPress: () => tapKey("insert") },
    paste: { icon: "content-paste", a11y: t("Tempel"), onPress: paste },
    left: { icon: "arrow-left", a11y: t("Panah kiri"), flex: 42, onPress: () => tapKey("left") },
    up: { icon: "arrow-up", a11y: t("Panah atas"), flex: 42, onPress: () => tapKey("up") },
    down: { icon: "arrow-down", a11y: t("Panah bawah"), flex: 42, onPress: () => tapKey("down") },
    right: { icon: "arrow-right", a11y: t("Panah kanan"), flex: 42, onPress: () => tapKey("right") },
    more: { icon: page === "B" ? "arrow-u-left-top" : "dots-horizontal", a11y: page === "B" ? t("Tombol utama") : t("Tombol lainnya"), onPress: () => setPage(page === "B" ? "A" : "B") },
  };
  for (const m of MODS) {
    K[m] = {
      label: modLabel(m),
      on: held.includes(m),
      lock: locked.includes(m),
      onPress: () => tapModifier(m),
      onLongPress: () => lockModifier(m),
    };
  }
  const ARROWS = ["left", "up", "down", "right"];
  // Keyboard closed: two rows. Keyboard open: one row docked above it.
  const ROW_TOP = page === "B" ? ["del", "home", "end", "pgup", "pgdn", "ins", "paste", "more"] : ["esc", "tab", "ctrl", "alt", "shift", "win", "more"];
  const ROW_BOTTOM = ["bksp", "enter", ...ARROWS];
  const ROW_DOCK = [...(page === "B" ? ["win", "del", "home", "end", "paste"] : ["esc", "tab", "ctrl", "alt", "shift"]), "more", ...ARROWS];

  const tight = useWindowDimensions().width < NARROW;
  function renderRow(ids, h, small) {
    return (
      <View style={[styles.keyRow, small && styles.keyRowSmall, tight && styles.keyRowTight, { height: h }]}>
        {ids.map((id) => {
          const k = K[id];
          return (
            <PressScale
              key={id}
              onPress={k.onPress}
              onLongPress={k.onLongPress}
              delayLongPress={380}
              hitSlop={2}
              accessibilityLabel={k.lock ? t("{key}, terkunci", { key: k.label }) : k.a11y || k.label}
              accessibilityState={k.onLongPress ? { selected: !!k.on } : undefined}
              accessibilityHint={k.onLongPress ? t("Tahan untuk mengunci") : undefined}
              style={[styles.key, small && styles.keySmall, !small && k.flex && { flex: k.flex / 42 }, tight && ids.length > 7 && k.icon && styles.keyIconTight, k.on && styles.keyActive]}
            >
              {k.icon ? (
                <MaterialCommunityIcons name={k.icon} size={20} color={k.on ? COLORS.onFill : COLORS.text} />
              ) : (
                <Text cap={small || ids.length > 7 ? 1 : CAP.dense} style={[styles.keyText, (small || ids.length > 7) && styles.keyTextSmall, k.on && styles.keyTextActive]} numberOfLines={1}>
                  {k.label}
                </Text>
              )}
              {k.lock && <MaterialCommunityIcons name="lock" size={12} color={COLORS.onFill} style={styles.keyLock} />}
            </PressScale>
          );
        })}
      </View>
    );
  }

  const heldHint = held.length ? held.map(modLabel).join("+") + " + …" : null;

  const overlay = (
          <>
            {/* Hidden input that carries the phone keyboard. Always mounted so
                hiding the control area never drops the keyboard. */}
            <TextInput
              ref={liveRef}
              style={styles.hiddenInput}
              value={liveText}
              onChangeText={handleLiveChange}
              onSubmitEditing={() => {
                sendLive("\n", 0);
                setRecent((r) => pushRecent(r, "\n", 0, RECENT_MAX));
              }}
              onBlur={() => setTyping(false)}
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="off"
              spellCheck={false}
              keyboardType={kb === "num" ? "visible-password" : "default"}
              importantForAutofill="no"
              accessibilityLabel={t("Ketik ke PC")}
              blurOnSubmit={false}
              submitBehavior="submit"
              returnKeyType="default"
              caretHidden
              contextMenuHidden
            />
            {typing && (
              <Block style={styles.pill}>
                <View style={styles.pillDot} />
                {/* What already went to the PC, newest at the right; the head
                    is cut first so the caret end always stays visible. */}
                <Text cap={CAP.control} style={styles.pillRecent} numberOfLines={1} ellipsizeMode="head">
                  {heldHint ? (
                    <Text style={styles.pillHeld}>{heldHint}</Text>
                  ) : recent ? (
                    recent
                  ) : (
                    <Text style={styles.pillIdle}>{t("Mengetik ke PC")}</Text>
                  )}
                  <Text style={styles.pillCaret}>▏</Text>
                </Text>
                <PressScale
                  onPress={() => setKb(kb === "num" ? "text" : "num")}
                  style={[styles.pillKey, kb === "num" && styles.pillKeyOn]}
                  accessibilityRole="switch"
                  accessibilityState={{ checked: kb === "num" }}
                  accessibilityLabel={t("Keyboard dengan baris angka")}
                >
                  <Text cap={CAP.dense} style={[styles.pillKeyText, kb !== "num" && styles.pillKeyTextOff]}>123</Text>
                </PressScale>
                <PressScale
                  onPress={() => setCaretFollow(!caretPref.follow)}
                  style={[styles.pillKey, caretPref.follow && styles.pillKeyOn]}
                  accessibilityRole="switch"
                  accessibilityState={{ checked: caretPref.follow }}
                  accessibilityLabel={t("Zoom mengikuti teks")}
                >
                  <MaterialCommunityIcons name={caretPref.follow ? "magnify-scan" : "magnify-remove-outline"} size={20} color={caretPref.follow ? COLORS.text : COLORS.muted} />
                </PressScale>
                <PressScale onPress={stopLive} style={styles.pillKey} accessibilityLabel={t("Tutup keyboard")}>
                  <MaterialCommunityIcons name="keyboard-close-outline" size={20} color={COLORS.text} />
                </PressScale>
              </Block>
            )}
            {typing && (
              <Block style={styles.dock}>
                {renderRow(ROW_DOCK, DOCK_H, true)}
              </Block>
            )}
          </>
  );
  const controls = (
    <View style={styles.area}>
      <View style={[styles.freeRow, { height: rows.main }]}>
        {mode === "live" ? (
          <PressScale onPress={startLive} style={styles.liveBtn}>
            <MaterialCommunityIcons name="keyboard-outline" size={22} color={COLORS.onFill} />
            <Text cap={CAP.control} style={styles.liveBtnText} numberOfLines={1}>
              {t("Ketik ke PC")}
            </Text>
          </PressScale>
        ) : (
          <>
            <TextInput
              style={styles.free}
              value={free}
              onChangeText={setFree}
              onSubmitEditing={sendField}
              placeholder={t("Tulis teks di sini")}
              placeholderTextColor={COLORS.muted}
              accessibilityLabel={t("Teks untuk dikirim ke PC")}
              autoCapitalize="none"
              autoCorrect={false}
              blurOnSubmit={false}
              returnKeyType="send"
              submitBehavior="submit"
            />
            <PressScale onPress={sendField} disabled={!free} style={[styles.sendBtn, !free && styles.sendBtnOff]} accessibilityState={{ disabled: !free }}>
              <Text cap={CAP.control} style={[styles.sendText, !free && styles.sendTextOff]}>{t("Kirim")}</Text>
            </PressScale>
          </>
        )}
        <PressScale
          onPress={() => setMode(mode === "live" ? "field" : "live")}
          style={[styles.modeBtn, { width: rows.main }]}
          accessibilityLabel={mode === "live" ? t("Ganti ke kolom teks") : t("Ganti ke ketik langsung")}
        >
          <MaterialCommunityIcons name={mode === "live" ? "form-textbox" : "keyboard-outline"} size={22} color={COLORS.text} />
        </PressScale>
      </View>
      <View style={{ gap: rows.keyGap }}>
        {renderRow(ROW_TOP, rows.key)}
        {renderRow(ROW_BOTTOM, rows.key)}
      </View>
      {rows.history > 0 && (
        <View style={[styles.snipArea, { height: rows.history }]}>
          {snips.length ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.snipRow}>
              {snips.map((s) => (
                <PressScale
                  key={s.t}
                  onPress={() => send(msg.text(s.t))}
                  onLongPress={(e) => setMenu({ snip: s, from: pressPoint(e) })}
                  delayLongPress={380}
                  style={styles.snip}
                  accessibilityLabel={t("Kirim lagi: {text}", { text: snipLabel(s.t) })}
                  accessibilityHint={t("Tahan untuk pilihan lain")}
                >
                  <MaterialCommunityIcons name={s.fav ? "star" : "history"} size={16} color={s.fav ? COLORS.text : COLORS.muted} />
                  <Text cap={CAP.control} style={styles.snipText} numberOfLines={1}>
                    {snipLabel(s.t)}
                  </Text>
                </PressScale>
              ))}
            </ScrollView>
          ) : (
            <Text style={styles.snipEmpty}>{t("Teks yang dikirim lewat kolom teks tersimpan di sini.")}</Text>
          )}
        </View>
      )}
    </View>
  );
  useViewerSlot("Type", { overlay, controls });
  // The menu is a Modal, so it shows from this (empty) tab scene.
  return <ActionMenu item={snipActions} from={menu?.from} onClose={() => setMenu(null)} />;
}

const styles = StyleSheet.create({
  // What is left over on a tall screen goes between the three groups.
  area: { flex: 1, justifyContent: "space-between" },
  keyRow: { flexDirection: "row", gap: 6 },
  keyRowSmall: { gap: 4 },
  keyRowTight: { gap: 3 },
  keyIconTight: { flex: 0.8 },
  key: { flex: 1, minWidth: 0, borderRadius: 12, backgroundColor: COLORS.card, alignItems: "center", justifyContent: "center" },
  keySmall: { backgroundColor: COLORS.chip },
  keyActive: { backgroundColor: COLORS.fill },
  keyText: { color: COLORS.text, fontSize: 14, fontWeight: "500" },
  keyTextSmall: { fontSize: 12 },
  keyTextActive: { color: COLORS.onFill },
  keyLock: { position: "absolute", top: 4, right: 4 },
  freeRow: { flexDirection: "row", gap: 8 },
  free: { flex: 1, minWidth: 0, backgroundColor: COLORS.card, borderWidth: 1, borderColor: COLORS.dim, color: COLORS.text, fontSize: 16, borderRadius: 16, paddingHorizontal: 16, paddingVertical: 0 },
  liveBtn: { flex: 1, borderRadius: 16, backgroundColor: COLORS.fill, flexDirection: "row", gap: 8, alignItems: "center", justifyContent: "center" },
  liveBtnText: { color: COLORS.onFill, fontSize: 16, fontWeight: "700" },
  sendBtn: { paddingHorizontal: 16, borderRadius: 16, backgroundColor: COLORS.fill, alignItems: "center", justifyContent: "center" },
  sendBtnOff: { backgroundColor: COLORS.card },
  sendText: { color: COLORS.onFill, fontSize: 14, fontWeight: "600" },
  sendTextOff: { color: COLORS.dim },
  modeBtn: { borderRadius: 16, backgroundColor: COLORS.card, alignItems: "center", justifyContent: "center" },
  snipArea: { justifyContent: "center" },
  snipRow: { flexDirection: "row", gap: 8 },
  snip: { flexDirection: "row", alignItems: "center", gap: 8, height: 44, paddingHorizontal: 12, borderRadius: 12, backgroundColor: COLORS.card, maxWidth: 240 },
  snipText: { color: COLORS.text, fontSize: 14, fontFamily: "monospace", flexShrink: 1 },
  snipEmpty: { color: COLORS.muted, fontSize: 14, lineHeight: 20 },
  hiddenInput: { position: "absolute", left: 0, bottom: 0, width: 2, height: 2, opacity: 0, color: "transparent" },
  // Top: the field being typed into usually sits at the bottom of the view.
  pill: { position: "absolute", left: 12, right: 12, top: 12, flexDirection: "row", alignItems: "center", gap: 4, paddingLeft: 16, padding: 4, borderRadius: 16, backgroundColor: COLORS.card },
  pillDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: COLORS.ok },
  pillRecent: { flex: 1, color: COLORS.text, fontSize: 14, marginHorizontal: 4 },
  pillIdle: { color: COLORS.muted },
  pillHeld: { color: COLORS.text, fontWeight: "700" },
  pillCaret: { color: COLORS.ok, fontWeight: "700" },
  pillKey: { width: 44, height: 44, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  pillKeyOn: { backgroundColor: COLORS.hi },
  pillKeyTextOff: { color: COLORS.muted },
  pillKeyText: { color: COLORS.text, fontSize: 14, fontWeight: "600" },
  // Quick keys docked at the bottom of the viewer = right above the keyboard.
  dock: { position: "absolute", left: 0, right: 0, bottom: 0, padding: 8, backgroundColor: COLORS.bg },
});
