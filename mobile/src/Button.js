/** Labelled button. kind: "primary" (white, the one main action of a view),
 * "raised", "danger" (red words on the raised face). big = 60 high. */
import React from "react";
import { StyleSheet } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import Text, { CAP } from "./AppText";
import { PressScale } from "./motion";
import { COLORS } from "./theme";

const INK = { primary: COLORS.onFill, raised: COLORS.text, danger: COLORS.dangerSoft };

export default function Button({ kind = "raised", icon, label, big = false, disabled = false, style, ...rest }) {
  return (
    <PressScale
      disabled={disabled}
      accessibilityState={{ disabled }}
      style={[styles.btn, big && styles.big, kind === "primary" && styles.primary, disabled && styles.off, style]}
      {...rest}
    >
      {!!icon && <MaterialCommunityIcons name={icon} size={big ? 22 : 20} color={INK[kind]} />}
      <Text cap={CAP.control} style={[styles.text, big && styles.textBig, { color: INK[kind] }]}>{label}</Text>
    </PressScale>
  );
}

const styles = StyleSheet.create({
  btn: { minHeight: 44, borderRadius: 12, paddingHorizontal: 16, paddingVertical: 8, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, backgroundColor: COLORS.chip },
  big: { minHeight: 60, borderRadius: 16 },
  primary: { backgroundColor: COLORS.fill },
  off: { opacity: 0.4 },
  text: { fontSize: 14, fontWeight: "600", textAlign: "center", flexShrink: 1 },
  textBig: { fontSize: 16, fontWeight: "700" },
});
