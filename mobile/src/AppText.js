/**
 * Text with the app's UI font. Drop-in for react-native's Text: maps the
 * style's fontWeight to the matching local font family (src/fonts) and keeps
 * any explicit fontFamily (monospace logs, the serif "T" tab icon). Without
 * local font files it renders exactly like the system Text.
 *
 * The phone's large-text setting applies everywhere. `cap` limits it where the
 * room is fixed, so words are not cut: 1 is no growth at all.
 */
import React, { forwardRef } from "react";
import { StyleSheet, Text as RNText } from "react-native";
import { familyFor } from "./fonts";

export const CAP = {
  dense: 1.1, // a label under an icon, a key, the header
  control: 1.3, // buttons, tabs, segments, chips
  title: 1.4, // headlines, already large
};
const TITLE_FROM = 22;

const AppText = forwardRef(function AppText({ style, cap, ...props }, ref) {
  const flat = StyleSheet.flatten(style) || {};
  const max = cap ?? (flat.fontSize >= TITLE_FROM ? CAP.title : undefined);
  const fam = flat.fontFamily ? null : familyFor(flat.fontWeight);
  if (!fam) return <RNText ref={ref} style={style} maxFontSizeMultiplier={max} {...props} />;
  // Custom families carry their own weight; a fontWeight on top makes
  // Android synthesize a second bold.
  return <RNText ref={ref} style={[style, { fontFamily: fam, fontWeight: "normal" }]} maxFontSizeMultiplier={max} {...props} />;
});

export default AppText;
