/** Full-screen QR scanner for pairing (expo-camera). expo-camera is a native
 * module: on an older build without it the require fails and we show a hint
 * instead of crashing (the phone camera app + deep link still works).
 */
import React, { useRef } from "react";
import { Modal, StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { PressScale, Pulse, SwapText, popIn } from "../motion";
import Text from "../AppText";
import Button from "../Button";
import { useT } from "../i18n";
import { COLORS } from "../theme";
import { parsePairQr } from "../pairqr";

let Camera = null;
try {
  Camera = require("expo-camera");
} catch {
  Camera = null;
}

export default function QrScanner({ visible, onClose, onResult }) {
  const t = useT();
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <View style={styles.root}>
        {visible && (Camera ? <ScanBody onResult={onResult} /> : <NoCamera />)}
        <PressScale onPress={onClose} style={[styles.close, { top: insets.top + 12 }]} accessibilityLabel={t("Tutup pemindai")}>
          <MaterialCommunityIcons name="close" size={24} color={COLORS.text} />
        </PressScale>
      </View>
    </Modal>
  );
}

function NoCamera() {
  const t = useT();
  return (
    <View style={styles.center}>
      <Text style={styles.title}>{t("Kamera belum bisa dipakai di sini")}</Text>
      <Text style={styles.hint}>{t("Pindai kode QR dengan aplikasi kamera HP, atau ketik kode yang tampil di PC.")}</Text>
    </View>
  );
}

function ScanBody({ onResult }) {
  const t = useT();
  const [perm, requestPerm] = Camera.useCameraPermissions();
  const done = useRef(false);
  const [bad, setBad] = React.useState(false);
  const [ok, setOk] = React.useState(false); // brief green tick before the scanner closes
  const okTimer = useRef(null);
  React.useEffect(() => () => clearTimeout(okTimer.current), []); // closed during the tick = no result

  if (!perm) return <View style={styles.center} />;
  if (!perm.granted) {
    return (
      <View style={styles.center}>
        <Text style={styles.title}>{t("Izinkan kamera")}</Text>
        <Text style={styles.hint}>{t("Kamera hanya dipakai untuk membaca kode QR di layar PC.")}</Text>
        <Button kind="primary" big label={t("Izinkan kamera")} onPress={requestPerm} style={styles.allow} />
      </View>
    );
  }
  return (
    <View style={StyleSheet.absoluteFill}>
      <Camera.CameraView
        style={StyleSheet.absoluteFill}
        facing="back"
        barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
        onBarcodeScanned={({ data }) => {
          if (done.current) return;
          const r = parsePairQr(data);
          if (!r) {
            setBad(true);
            return;
          }
          done.current = true;
          setOk(true);
          okTimer.current = setTimeout(() => onResult(r), 450);
        }}
      />
      <View style={styles.frameWrap} pointerEvents="none">
        <Pulse on={!ok} min={0.7} grow={1.03} ms={900}>
          <View style={[styles.frame, ok && styles.frameOk]}>
            {ok && (
              <Animated.View entering={popIn} style={styles.tick}>
                <MaterialCommunityIcons name="check-bold" size={44} color={COLORS.onFill} />
              </Animated.View>
            )}
          </View>
        </Pulse>
        <SwapText id={ok ? "ok" : bad ? "bad" : "aim"}>
          <Text style={styles.frameText} accessibilityLiveRegion="polite">
            {ok ? t("Kode terbaca, menghubungkan") : bad ? t("Itu bukan kode QR PC Remote") : t("Arahkan ke kode QR di layar PC")}
          </Text>
        </SwapText>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#000" },
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 12, backgroundColor: COLORS.bg },
  title: { color: COLORS.text, fontSize: 24, lineHeight: 30, fontWeight: "700", textAlign: "center" },
  hint: { color: COLORS.muted, fontSize: 16, lineHeight: 24, textAlign: "center", maxWidth: 360 },
  allow: { marginTop: 12, paddingHorizontal: 32 },
  frameWrap: { ...StyleSheet.absoluteFillObject, alignItems: "center", justifyContent: "center", gap: 24 },
  frame: { width: 240, height: 240, borderRadius: 24, borderWidth: 3, borderColor: COLORS.text, alignItems: "center", justifyContent: "center" },
  frameOk: { borderColor: COLORS.ok },
  tick: { width: 84, height: 84, borderRadius: 42, backgroundColor: COLORS.ok, alignItems: "center", justifyContent: "center" },
  frameText: { color: COLORS.text, fontSize: 16, fontWeight: "600", backgroundColor: COLORS.card, paddingVertical: 12, paddingHorizontal: 16, borderRadius: 12, overflow: "hidden", textAlign: "center" },
  close: { position: "absolute", right: 16, width: 44, height: 44, backgroundColor: COLORS.card, borderRadius: 12, alignItems: "center", justifyContent: "center" },
});
