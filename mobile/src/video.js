/**
 * H.264 screen stream, ON by default; JPEG is the fallback.
 *
 * Preference "Video H.264" (default on; a saved choice wins) is persisted in SecureStore
 * (pcremote.video). The focused viewer owns the stream the same way it owns
 * JPEG frames: claimVideo(handler) on focus, releaseVideo(handler) on blur
 * (ownership-guarded, so tab B focusing before tab A blurs never turns B's
 * video off). The agent answers {t:"video"} with {t:"videoState"}; until it
 * says on:true (first access unit produced) the phone keeps showing JPEG, and
 * any on:false (ffmpeg missing, encoder crash, ...) falls back to JPEG.
 */
import { useEffect, useState } from "react";
import * as SecureStore from "expo-secure-store";
import { msg } from "./protocol";
import { addListener, getStatus, isAway, releaseVideoHandler, send, setVideoHandler } from "./connection";
import { addQualityListener, getQuality, setVideoCodecActive } from "./controls";
import { videoParams } from "./videoproto";
import { registerSetting, settingChanged } from "./settingsync";
import { videoSupported } from "../modules/pcremote-video";

export const STORE_VIDEO = "pcremote.video";

const vs = {
  pref: true, // H.264 by default; JPEG only as fallback or when switched off
  loaded: false,
  active: false, // agent confirmed: H.264 is flowing, JPEG paused
  encoder: "",
  w: 0,
  h: 0,
  reason: "", // last failure from the agent (shown under the toggle)
  sentOn: false,
  owner: null,
  blocked: false, // this phone's decoder failed: stay on JPEG until toggled / reconnected
};
const vsListeners = new Set();

function snapshot() {
  return { pref: vs.pref, active: vs.active, encoder: vs.encoder, w: vs.w, h: vs.h, reason: vs.reason, supported: videoSupported };
}

function emitVs() {
  setVideoCodecActive(vs.active); // quality steppers switch to bitrate / H.264 fps
  const s = snapshot();
  for (const fn of [...vsListeners]) {
    try {
      fn(s);
    } catch {
      // one bad subscriber must not break the rest
    }
  }
}

function currentParams() {
  let link = "";
  try {
    link = getStatus().link || "";
  } catch {
    link = "";
  }
  return videoParams(getQuality(), link);
}

/** Tell the agent what we want right now (idempotent). */
function syncAgent(force = false) {
  const want = Boolean(vs.pref && videoSupported && vs.owner && !vs.blocked && !isAway());
  if (want) {
    send(msg.video(true, currentParams()));
    vs.sentOn = true;
  } else if (vs.sentOn || force) {
    send(msg.video(false));
    vs.sentOn = false;
  }
}

function loadOnce() {
  if (vs.loaded) return;
  vs.loaded = true;
  SecureStore.getItemAsync(STORE_VIDEO)
    .then((raw) => {
      const saved = JSON.parse(raw || "null");
      if (saved && typeof saved.on === "boolean" && saved.on !== vs.pref) {
        vs.pref = saved.on;
        emitVs();
        syncAgent();
      }
    })
    .catch(() => {});
}
loadOnce();

export function isVideoActive() {
  return vs.active;
}

/** The phone could not decode the stream: back to JPEG for this session. */
export function videoFailed(reason) {
  vs.blocked = true;
  vs.active = false;
  vs.reason = String(reason || "Dekoder video di HP gagal");
  syncAgent(true);
  emitVs();
}

export function setVideoPref(on) {
  vs.pref = Boolean(on);
  vs.blocked = false;
  vs.reason = "";
  SecureStore.setItemAsync(STORE_VIDEO, JSON.stringify({ on: vs.pref })).catch(() => {});
  settingChanged("video", { on: vs.pref });
  emitVs();
  syncAgent();
}

registerSetting("video", {
  read: async () => {
    const raw = await SecureStore.getItemAsync(STORE_VIDEO);
    return raw ? JSON.parse(raw) : null;
  },
  apply: (v) => {
    if (!v || typeof v.on !== "boolean") return;
    vs.loaded = true;
    vs.pref = v.on;
    SecureStore.setItemAsync(STORE_VIDEO, JSON.stringify({ on: vs.pref })).catch(() => {});
    emitVs();
    syncAgent();
  },
});

/** Focused viewer takes the H.264 stream (and its AU handler). */
export function claimVideo(handler) {
  vs.owner = handler;
  setVideoHandler(handler);
  syncAgent();
}

export function releaseVideo(handler) {
  if (!handler || vs.owner !== handler) return;
  vs.owner = null;
  releaseVideoHandler(handler);
  syncAgent();
  if (vs.active) {
    vs.active = false;
    emitVs();
  }
}

addListener((event) => {
  if (event.t === "videoState") {
    const on = Boolean(event.on);
    vs.active = on && vs.pref;
    if (on) {
      vs.encoder = String(event.encoder || "");
      vs.w = Number(event.w) || 0;
      vs.h = Number(event.h) || 0;
      vs.reason = "";
    } else if (event.reason) {
      vs.reason = String(event.reason);
      vs.sentOn = false; // the agent gave up; next claim / quality change retries
    }
    emitVs();
    return;
  }
  if (event.t === "hello") {
    // Fresh socket: nothing is streaming yet; re-ask if a viewer is focused.
    vs.active = false;
    vs.blocked = false;
    vs.sentOn = false;
    emitVs();
    syncAgent();
    return;
  }
  if (event.t === "away") {
    // Asking again on return also brings a fresh keyframe, which the decoder
    // needs: Android took its surface away in the background.
    syncAgent();
    return;
  }
  if (event.t === "close") {
    vs.active = false;
    vs.sentOn = false;
    emitVs();
  }
});

// Quality preset / Q / fps / link changes re-tune the encoder (agent restarts
// ffmpeg only when the numbers actually change).
let lastParamsKey = "";
addQualityListener(() => {
  if (!vs.pref || !vs.owner) return;
  const key = JSON.stringify(currentParams());
  if (key === lastParamsKey && vs.sentOn) return;
  lastParamsKey = key;
  syncAgent();
});

export function useVideo() {
  const [s, setS] = useState(snapshot);
  useEffect(() => {
    loadOnce();
    const fn = (n) => setS(n);
    vsListeners.add(fn);
    setS(snapshot());
    return () => vsListeners.delete(fn);
  }, []);
  return s;
}
