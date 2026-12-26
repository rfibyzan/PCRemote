/** Every stream setting: PC sound, picture quality, scrolling, language.
 * Shown in the "Koneksi dan stream" sheet and in GAME's settings. */
import React from "react";
import { StyleSheet, View, useWindowDimensions } from "react-native";
import { setAudioOn, useAudio } from "./audio";
import { audioView } from "./audioproto";
import { PRESET_Q, applyQuality, presetLabel, useLink, useQuality, useVideoCodec } from "./controls";
import { setLang, useLang, useT } from "./i18n";
import { LANGS, LANG_NAMES } from "./i18nmath";
import { setScrollPref, useScrollPref } from "./scrollbar";
import { SPEEDS } from "./scrollmath";
import { Card, Row, SectionTitle, Segment, Stepper, SwitchRow } from "./settingsui";
import { NARROW } from "./tablayout";
import { setVideoPref, useVideo } from "./video";
import { qualityView } from "./videoproto";

function SoundCard() {
  const t = useT();
  const s = useAudio();
  const v = audioView(s);
  return (
    <Card>
      <SwitchRow icon={v.icon} title={t("Suara PC")} note={t(v.text)} warn={v.retry} on={s.on} onChange={setAudioOn} can={v.can} retry={v.retry} />
    </Card>
  );
}

function videoNote(v, t) {
  if (!v.supported) return t("Aplikasi di HP ini perlu diperbarui");
  if (v.pref && !v.active && v.reason) return t("Kembali ke JPEG: {reason}", { reason: t(v.reason) });
  return t("Sekarang memakai {codec}", { codec: !v.active ? "JPEG" : v.codec === "hevc" ? "HEVC" : "H.264" });
}

function QualityCards() {
  const t = useT();
  const { q, qStep, fpsStep } = useQuality();
  const link = useLink();
  const codec = useVideoCodec();
  const video = useVideo();
  // Values and limits of the codec in use: a step applies only when the shown
  // value changes, and is null at a limit.
  const view = qualityView({ q, qStep, fpsStep }, { video: codec, link });
  const step = (n, apply) => (n == null ? null : () => apply(n));
  const setQ = (n) => applyQuality(q, n, fpsStep);
  const setFps = (n) => applyQuality(q, qStep, n);
  const preset = presetLabel(q, qStep, fpsStep);
  const qName = view.video ? "Bitrate" : t("Ketajaman");
  return (
    <>
      <View style={styles.group}>
        <SectionTitle note={preset === "Custom" ? t("Disesuaikan") : ""}>{t("Kualitas gambar")}</SectionTitle>
        <Segment
          label={t("Kualitas gambar")}
          options={[
            ["Low", t("Hemat")],
            ["Mid", t("Seimbang")],
            ["High", t("Tajam")],
          ]}
          value={preset}
          onChange={(p) => applyQuality(PRESET_Q[p], 0, 0)}
        />
      </View>
      <Card>
        <Row title={qName} note={view.capped ? t("Dibatasi saat lewat internet") : t("Lebih tinggi, lebih tajam")}>
          <Stepper label={qName} text={view.qText} onDown={step(view.qDown, setQ)} onUp={step(view.qUp, setQ)} />
        </Row>
        <Row title={t("Frame per detik")} note={view.video ? t("Maksimal 60 di Wi-Fi") : t("Maksimal 30 dengan JPEG")}>
          <Stepper label={t("Frame per detik")} text={view.fpsText} onDown={step(view.fpsDown, setFps)} onUp={step(view.fpsUp, setFps)} />
        </Row>
        <SwitchRow
          title={t("Video hemat data")}
          note={videoNote(video, t)}
          warn={!!video.reason && video.pref && !video.active}
          on={video.pref && video.supported}
          onChange={setVideoPref}
          can={video.supported}
        />
      </Card>
    </>
  );
}

/** Width of a two-way choice: the row title beside it needs the rest. */
function useChoice() {
  return useWindowDimensions().width < NARROW ? styles.choiceTight : styles.choice;
}

function ScrollCard() {
  const t = useT();
  const choice = useChoice();
  const p = useScrollPref();
  const at = (i) => (i >= 0 && i < SPEEDS.length ? () => setScrollPref({ speed: i }) : null);
  return (
    <Card>
      <Row title={t("Arah gulir")} note={p.natural ? t("Isi mengikuti jari") : t("Seperti roda mouse")}>
        <Segment
          raised
          label={t("Arah gulir")}
          options={[
            ["natural", t("Natural")],
            ["reverse", t("Terbalik")],
          ]}
          value={p.natural ? "natural" : "reverse"}
          onChange={(v) => setScrollPref({ natural: v === "natural" })}
          style={choice}
        />
      </Row>
      <Row title={t("Kecepatan gulir")}>
        <Stepper label={t("Kecepatan gulir")} text={`${SPEEDS[p.speed]}x`} onDown={at(p.speed - 1)} onUp={at(p.speed + 1)} />
      </Row>
    </Card>
  );
}

/** The note repeats the title in the other language, so the row can be found
 * by someone who cannot read the current one. */
export function LanguageCard() {
  const t = useT();
  const choice = useChoice();
  const lang = useLang();
  return (
    <Card>
      <Row title={t("Bahasa")} note={lang === "en" ? "Bahasa" : "Language"}>
        <Segment raised label={t("Bahasa")} options={LANGS.map((l) => [l, LANG_NAMES[l]])} value={lang} onChange={setLang} style={choice} />
      </Row>
    </Card>
  );
}

export default function StreamSettings() {
  return (
    <View style={styles.all}>
      <SoundCard />
      <QualityCards />
      <ScrollCard />
      <LanguageCard />
    </View>
  );
}

const styles = StyleSheet.create({
  all: { gap: 16 },
  group: { gap: 8 },
  choice: { width: 180 },
  choiceTight: { width: 156 },
});
