/** TYPE: shared viewer on top, control area below: keys placed like a laptop
 *   keyboard (typeKeys), fixed, never scrolling.
 *     - Ketik langsung (default): the white "Ketik ke PC" button lies where the
 *       letters are. It opens the phone keyboard (normal layout; "123" in the
 *       typing bar switches to the number-row keyboard) on a hidden input;
 *       every key goes to the PC at once as REAL key presses.
 *       While typing, the viewer chrome hides: a typing bar on top shows what
 *       already went to the PC (+ caret) and the quick keys dock at the bottom
 *       of the viewer, right above the phone keyboard.
 *     - Kolom teks: a text field on the first row, which the phone keyboard
 *       leaves free; "Kirim" sends it as Unicode (long text).
 *   On a very short screen the main button sits over two key rows and "more"
 *   flips the first. Docked above the keyboard: one row, also with "more".
 *   Ctrl/Alt/Shift/Win: tap = held for the NEXT key only (released after it),
 *   long press = locked until tapped again.
 * Nothing typed or sent here is kept on the phone.
 * Protocol/functions preserved: key tap, down-only hold, combo chords, text.
 */
import React, { useEffect, useRef, useState } from "react";
import { Keyboard, StyleSheet, TextInput, View, useWindowDimensions } from "react-native";
import * as SecureStore from "expo-secure-store";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import Text, { CAP } from "../AppText";
import { COLORS } from "../theme";
import { useT } from "../i18n";
import { PressScale } from "../motion";
import { Block } from "../viewer";
import { useViewerSlot } from "../viewerslot";
import { setSel } from "../controls";
import { SENTINELS, chordKey, liveDiff, nextSentinel, pushRecent } from "../typediff";
import { NARROW, typeKeys, typeRows } from "../tablayout";
import { useControlHeight } from "../uselayout";
import { registerSetting, settingChanged } from "../settingsync";
import { msg } from "../protocol";
import { addListener, send, useConnectionStatus } from "../connection";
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

// Up to v1.7.1 texts sent with the text field were kept here.
const OLD_SNIPS = "pcremote.snips";

export default function TypeScreen() {
  const t = useT();
  const rows = typeRows(useControlHeight());
  const { connected } = useConnectionStatus();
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
  // Saved choices (mode, keyboard) survive restarts.
  useEffect(() => {
    SecureStore.deleteItemAsync(OLD_SNIPS).catch(() => {});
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
    if (free && send(msg.text(free))) setFree(""); // not connected: the text stays
  }

  const modLabel = (k) => k[0].toUpperCase() + k.slice(1);
  // Every key by id; rows below only list ids, so no row ever scrolls.
  const K = {
    esc: { label: "Esc", onPress: () => tapKey("esc") },
    tab: { label: "Tab", onPress: () => tapKey("tab") },
    enter: { label: "Enter", onPress: () => tapKey("enter") },
    bksp: { icon: "backspace-outline", a11y: "Backspace", onPress: () => tapKey("backspace") },
    del: { label: "Del", onPress: () => tapKey("delete") },
    home: { label: "Home", onPress: () => tapKey("home") },
    end: { label: "End", onPress: () => tapKey("end") },
    pgup: { label: "PgUp", onPress: () => tapKey("pageup") },
    pgdn: { label: "PgDn", onPress: () => tapKey("pagedown") },
    ins: { label: "Ins", onPress: () => tapKey("insert") },
    caps: { label: "Caps", a11y: "Caps Lock", onPress: () => tapKey("caps") },
    space: { icon: "keyboard-space", a11y: t("Spasi"), onPress: () => tapKey("space") },
    field: { icon: "form-textbox", a11y: t("Ganti ke kolom teks"), onPress: () => setMode("field") },
    paste: { icon: "content-paste", a11y: t("Tempel"), onPress: paste },
    left: { icon: "arrow-left", a11y: t("Panah kiri"), onPress: () => tapKey("left") },
    up: { icon: "arrow-up", a11y: t("Panah atas"), onPress: () => tapKey("up") },
    down: { icon: "arrow-down", a11y: t("Panah bawah"), onPress: () => tapKey("down") },
    right: { icon: "arrow-right", a11y: t("Panah kanan"), onPress: () => tapKey("right") },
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
  const ROW_DOCK = [...(page === "B" ? ["win", "home", "end", "paste", "del"] : ["esc", "tab", "shift", "ctrl", "alt"]), "more", ...ARROWS].map((id) => [id, 1]);

  const tight = useWindowDimensions().width < NARROW;
  const gap = tight ? 3 : rows.keyGap;
  const wide = (span) => ({ flexGrow: span, flexBasis: gap * (span - 1) });
  function renderKey(id, size, small) {
    if (id === "main") return renderMain(size);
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
        style={[styles.key, size, small && styles.keySmall, small && tight && k.icon && styles.keyIconTight, k.on && styles.keyActive]}
      >
        {k.icon ? (
          <MaterialCommunityIcons name={k.icon} size={20} color={k.on ? COLORS.onFill : COLORS.text} />
        ) : (
          <Text cap={small || tight ? 1 : CAP.dense} style={[styles.keyText, (small || tight) && styles.keyTextSmall, k.on && styles.keyTextActive]} numberOfLines={1}>
            {k.label}
          </Text>
        )}
        {k.lock && <MaterialCommunityIcons name="lock" size={12} color={COLORS.onFill} style={styles.keyLock} />}
      </PressScale>
    );
  }
  function renderMain(size) {
    return (
      <PressScale key="main" onPress={startLive} style={[styles.liveBtn, size]}>
        <MaterialCommunityIcons name="keyboard-outline" size={22} color={COLORS.onFill} />
        <Text cap={CAP.control} style={styles.liveBtnText} numberOfLines={1}>
          {t("Ketik ke PC")}
        </Text>
      </PressScale>
    );
  }
  function renderRow(keys, h, small) {
    const tall = keys.some(([id]) => Array.isArray(id));
    return (
      <View style={[styles.keyRow, small && styles.keyRowSmall, !small && { gap }, small && tight && styles.keyRowTight, { height: tall ? h * 2 + rows.keyGap : h }]}>
        {keys.map(([id, span]) =>
          Array.isArray(id) ? (
            <View key={id[0]} style={[styles.stack, wide(span), { gap: rows.keyGap }]}>
              {id.map((k) => renderKey(k, wide(1), small))}
            </View>
          ) : (
            renderKey(id, wide(span), small)
          ),
        )}
      </View>
    );
  }

  const canSend = !!free && connected;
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
  const field = mode === "field";
  // From four rows on the main button is one of the keys.
  const topRow = field || rows.rows === 2;
  const snug = rows.rows > 2 && styles.snug;
  const controls = (
    <View style={styles.area}>
      {topRow && (
        <View style={[styles.freeRow, { height: rows.main, gap: rows.gap }]}>
          {field ? (
            <>
              <TextInput
                style={[styles.free, snug]}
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
              <PressScale onPress={sendField} disabled={!canSend} style={[styles.sendBtn, snug, !canSend && styles.sendBtnOff]} accessibilityState={{ disabled: !canSend }}>
                <Text cap={CAP.control} style={[styles.sendText, !canSend && styles.sendTextOff]}>{t("Kirim")}</Text>
              </PressScale>
            </>
          ) : (
            renderMain({ flex: 1 })
          )}
          <PressScale
            onPress={() => setMode(field ? "live" : "field")}
            style={[styles.modeBtn, snug, { width: rows.main }]}
            accessibilityLabel={field ? t("Ganti ke ketik langsung") : t("Ganti ke kolom teks")}
          >
            <MaterialCommunityIcons name={field ? "keyboard-outline" : "form-textbox"} size={22} color={COLORS.text} />
          </PressScale>
        </View>
      )}
      <View style={{ gap: rows.keyGap }}>
        {typeKeys(rows.rows, page, field).map((keys, i) => (
          <React.Fragment key={i}>{renderRow(keys, rows.key)}</React.Fragment>
        ))}
      </View>
    </View>
  );
  useViewerSlot("Type", { overlay, controls });
  return null;
}

const styles = StyleSheet.create({
  // What is left over goes between the first row and the keys.
  area: { flex: 1, justifyContent: "space-between" },
  keyRow: { flexDirection: "row" },
  keyRowSmall: { gap: 4 },
  stack: { flexShrink: 1, minWidth: 0 },
  keyRowTight: { gap: 3 },
  keyIconTight: { flexGrow: 0.8 },
  // A key two columns wide also covers the gap between them (flexBasis).
  key: { flexShrink: 1, minWidth: 0, borderRadius: 12, backgroundColor: COLORS.card, alignItems: "center", justifyContent: "center" },
  keySmall: { backgroundColor: COLORS.chip },
  keyActive: { backgroundColor: COLORS.fill },
  keyText: { color: COLORS.text, fontSize: 14, fontWeight: "500" },
  keyTextSmall: { fontSize: 12 },
  keyTextActive: { color: COLORS.onFill },
  keyLock: { position: "absolute", top: 4, right: 4 },
  freeRow: { flexDirection: "row" },
  snug: { borderRadius: 12 }, // the first row looks like the keys under it
  free: { flex: 1, minWidth: 0, backgroundColor: COLORS.card, borderWidth: 1, borderColor: COLORS.dim, color: COLORS.text, fontSize: 16, borderRadius: 16, paddingHorizontal: 16, paddingVertical: 0 },
  liveBtn: { flexShrink: 1, minWidth: 0, borderRadius: 16, backgroundColor: COLORS.fill, flexDirection: "row", gap: 8, alignItems: "center", justifyContent: "center" },
  liveBtnText: { color: COLORS.onFill, fontSize: 16, fontWeight: "700" },
  sendBtn: { paddingHorizontal: 16, borderRadius: 16, backgroundColor: COLORS.fill, alignItems: "center", justifyContent: "center" },
  sendBtnOff: { backgroundColor: COLORS.card },
  sendText: { color: COLORS.onFill, fontSize: 14, fontWeight: "600" },
  sendTextOff: { color: COLORS.dim },
  modeBtn: { borderRadius: 16, backgroundColor: COLORS.card, alignItems: "center", justifyContent: "center" },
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
