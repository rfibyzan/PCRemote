/**
 * H.264 / HEVC layer for the viewer canvas. Lives inside the same camera
 * transform as the JPEG ScreenView, on top of it, filling the whole-monitor
 * canvas (the video stream is always the full monitor; Look zoom just scales).
 *
 * The native view is mounted whenever the preference is on (so its Surface
 * is ready before the first keyframe), but stays invisible until the agent
 * confirmed video AND the decoder rendered a frame. Until then, and after
 * any fallback, the JPEG ScreenView underneath is what the user sees.
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import { StyleSheet } from "react-native";
import { useFocusEffect } from "expo-router";
import { VideoSurface, pushAU, resetDecoder, videoSupported } from "../modules/pcremote-video";
import { claimVideo, hevcWanted, releaseVideo, useVideo, videoFailed } from "./video";
import { createFirstFrameWatch } from "./videoproto";

let nextStreamId = 1;

/**
 * Props:
 *  enabled   false for the Cam source (video is screen only)
 *  onPacket  ({w, h, cx, cy, key, bytes}) per access unit: cursor, stall
 *            watchdog and byte meters in the viewer
 *  onActive  (bool) video visible / JPEG back
 */
function VideoLayer({ enabled = true, onPacket, onActive }) {
  const v = useVideo();
  const idRef = useRef(0);
  if (!idRef.current) idRef.current = nextStreamId++;
  const onPacketRef = useRef(onPacket);
  onPacketRef.current = onPacket;
  const onActiveRef = useRef(onActive);
  onActiveRef.current = onActive;
  const [rendered, setRendered] = useState(false);
  // Decoder errors since the last rendered frame; 3 in a row = give up.
  const errorsRef = useRef(0);
  const codecRef = useRef("h264"); // of the last packet given to the decoder
  const watchRef = useRef(null);
  if (!watchRef.current) watchRef.current = createFirstFrameWatch();
  const handlerRef = useRef(null);
  if (!handlerRef.current) {
    const t0 = Date.now();
    handlerRef.current = (pkt) => {
      if (!pkt?.data?.length) return;
      // Still on the way from before this phone went back to H.264.
      if (pkt.codec === "hevc" && !hevcWanted()) return;
      const now = Date.now();
      if (pkt.codec !== codecRef.current) {
        codecRef.current = pkt.codec;
        errorsRef.current = 0;
      }
      const queued = pushAU(idRef.current, pkt.data, (now - t0) * 1000, pkt.key, pkt.codec);
      if (queued && watchRef.current.packet(pkt, now)) videoFailed("", "hevc");
      try {
        onPacketRef.current?.({ w: pkt.w, h: pkt.h, cx: pkt.cx, cy: pkt.cy, key: pkt.key, bytes: pkt.data.length });
      } catch {
        // metadata consumers must not break decoding
      }
    };
  }

  // Only the focused viewer owns the stream (tabs stay mounted).
  const canUse = videoSupported && enabled;
  useFocusEffect(
    useCallback(() => {
      if (!canUse) return undefined;
      const h = handlerRef.current;
      claimVideo(h);
      return () => releaseVideo(h);
    }, [canUse]),
  );

  // Stream ended (fallback / toggle off / socket closed): fresh decoder next time.
  useEffect(() => {
    if (!v.active) {
      setRendered(false);
      watchRef.current.restart();
      resetDecoder(idRef.current);
    }
  }, [v.active]);

  const visible = canUse && v.pref && v.active && rendered;
  useEffect(() => {
    onActiveRef.current?.(visible);
  }, [visible]);

  const onVideoEvent = useCallback((e) => {
    const type = e?.nativeEvent?.type;
    if (type === "first") {
      errorsRef.current = 0;
      watchRef.current.shown();
      setRendered(true);
    } else if (type === "error") {
      setRendered(false);
      watchRef.current.restart();
      errorsRef.current += 1;
      if (errorsRef.current >= 3) {
        errorsRef.current = 0;
        videoFailed(`Dekoder video di HP gagal: ${String(e?.nativeEvent?.message || "").slice(0, 80)}`, codecRef.current);
      }
    }
  }, []);

  if (!canUse || !v.pref) return null;
  return (
    <VideoSurface
      pointerEvents="none"
      style={[StyleSheet.absoluteFill, { opacity: visible ? 1 : 0 }]}
      streamId={idRef.current}
      codecWidth={v.w || 1280}
      codecHeight={v.h || 720}
      onVideoEvent={onVideoEvent}
    />
  );
}

// Memo: the viewer re-renders ~10x/s while panning; with stable callbacks
// (it passes ref-backed ones) the surface is not re-diffed each time.
// Callbacks are read through refs, so a memo hit never keeps a stale one.
export default React.memo(VideoLayer);
