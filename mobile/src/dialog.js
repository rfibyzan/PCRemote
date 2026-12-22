/** The app's own dialogs, used instead of the system Alert (which draws its
 * own grey box). One look for every question and message:
 *   askConfirm({ title, body, action, onConfirm })  Batal + a red action
 *   showMessage({ title, body })                    Tutup
 * Texts arrive translated. DialogHost is mounted once, in the root layout. */
import React, { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import Text from "./AppText";
import Button from "./Button";
import { useT } from "./i18n";
import { MOTION, MotionModal, MotionPanel, useLatched } from "./motion";
import { COLORS } from "./theme";

let push = null;

export function askConfirm({ title, body, action, onConfirm }) {
  push?.({ title, body, action, onConfirm });
}

export function showMessage({ title, body }) {
  push?.({ title, body });
}

export function DialogHost() {
  const t = useT();
  const [item, setItem] = useState(null);
  const [turn, setTurn] = useState(0); // a new modal per dialog: always the top one, also over a sheet
  const current = useRef(null);
  const waiting = useRef([]);
  const timer = useRef(null);
  const shown = useLatched(item);

  function show(d) {
    current.current = d;
    setTurn((n) => n + 1);
    setItem(d);
  }

  useEffect(() => {
    push = (d) => {
      if (current.current || timer.current) waiting.current.push(d);
      else show(d);
    };
    return () => {
      push = null;
      clearTimeout(timer.current);
      timer.current = null;
    };
  }, []);

  // `ok`: the action was chosen. Taps while the card fades out do nothing.
  function close(ok) {
    const d = current.current;
    if (!d) return;
    current.current = null;
    setItem(null);
    // The next one opens after this one is gone, never under the finger.
    timer.current = setTimeout(() => {
      timer.current = null;
      const next = waiting.current.shift();
      if (next) show(next);
    }, MOTION.closeMs + 100);
    if (ok) d.onConfirm?.();
  }

  const cancel = () => close(false);
  const cancelLabel = shown?.action ? t("Batal") : t("Tutup");
  return (
    <MotionModal key={turn} visible={!!item} onRequestClose={cancel}>
      {/* Same as the cancel button, so a screen reader hears it only once. */}
      <Pressable style={StyleSheet.absoluteFill} onPress={cancel} accessible={false} focusable={false} importantForAccessibility="no" />
      <View style={styles.place} pointerEvents="box-none">
        {!!shown && (
          <MotionPanel style={styles.card} accessibilityViewIsModal>
            <View style={styles.texts}>
              <Text style={styles.title} accessibilityRole="header">
                {shown.title}
              </Text>
              {!!shown.body && (
                <Text style={styles.body} numberOfLines={6}>
                  {shown.body}
                </Text>
              )}
            </View>
            <View style={styles.row}>
              <Button big label={cancelLabel} onPress={cancel} style={styles.btn} />
              {!!shown.action && <Button big kind="danger" label={shown.action} onPress={() => close(true)} style={styles.btn} />}
            </View>
          </MotionPanel>
        )}
      </View>
    </MotionModal>
  );
}

const styles = StyleSheet.create({
  place: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },
  card: { width: "100%", maxWidth: 360, backgroundColor: COLORS.card, borderRadius: 24, padding: 8, gap: 20 },
  texts: { paddingHorizontal: 12, paddingTop: 12, gap: 4 },
  title: { color: COLORS.text, fontSize: 18, lineHeight: 24, fontWeight: "700" },
  body: { color: COLORS.muted, fontSize: 14, lineHeight: 20 },
  // Long labels or large text: the action drops to its own line.
  row: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  btn: { flexGrow: 1, flexBasis: 128, minHeight: 52 },
});
