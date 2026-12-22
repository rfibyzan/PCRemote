/**
 * GAME: fullscreen landscape virtual Xbox controller over the PC screen.
 *
 * - Overlay: data-driven Xbox layout (src/game/layout.js), every control
 *   movable / resizable / fadable / hideable, saved on the phone.
 * - Multi-touch: one router tracks every finger by pointer id from first
 *   contact (src/game/router.js) — both sticks, ABXY, triggers, bumpers at once.
 * - Protocol (unchanged): {t:"gamepad",state} at ~30 Hz when dirty, buttons and
 *   triggers flushed immediately, 500 ms heartbeat (agent WATCHDOG_MS = 2 s),
 *   zero-state + gamepadEnd on exit. Stream crop is forced to Fit while in GAME
 *   and the previous tab crop is restored on exit.
 * - Stream: H.264 when available (VideoLayer over the JPEG ScreenView, same as
 *   the other tabs, letterboxed to the video shape), JPEG as the fallback. Both
 *   layers stay mounted when the PC screen is hidden (1x1, invisible) so frames
 *   / access units keep the stall watchdog fed.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import Text from "../AppText";
import { useFocusEffect, useNavigation } from "expo-router";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";
import { setStatusBarHidden } from "expo-status-bar";
import { COLORS, ScreenView } from "../components";
import VideoLayer from "../videoview";
import { useVideo } from "../video";
import { useT } from "../i18n";
import { MotionView } from "../motion";
import { fitCanvas } from "../camera";
import { setSel } from "../controls";
import { trackFrameBytes, useCursor } from "../cursor";
import { getCommittedCrop, setCommittedCrop } from "../viewer";
import { msg } from "../protocol";
import { addListener, getStatus, send } from "../connection";
import { GamepadState } from "../game/GamepadState";
import GamepadOverlay from "../game/GamepadOverlay";
import { EditToolbar, GameChrome, SettingsSheet } from "../game/GameMenus";
import { LIMITS, controlOpacity, defaultLayout, moveChrome, patchControl, stepValue } from "../game/layout";
import { loadLayout, onLayoutRestored, saveLayout } from "../game/storage";
import { applyOrientation } from "../orientation";

const HEARTBEAT_MS = 500;
const TICK_MS = 33;

/** Problem while playing, under the menu; touches pass through. */
function Banner({ text }) {
  return (
    <View style={styles.banner} pointerEvents="none" accessibilityLiveRegion="polite">
      <MaterialCommunityIcons name="alert-outline" size={18} color={COLORS.warn} />
      <Text style={styles.bannerText}>{text}</Text>
    </View>
  );
}

export default function GameScreen({ onExit }) {
  const t = useT();
  const pad = useMemo(() => new GamepadState(), []);
  const exitRef = useRef(false);
  const cursor = useCursor();
  // Status bar: the root Stack (react-native-screens) owns it and re-applies
  // its own options on later updates, which undid setStatusBarHidden on the
  // second visit. Hide it through that Stack's own option as well.
  const navigation = useNavigation();
  const navRef = useRef(navigation);
  navRef.current = navigation;
  // The navigation bar (gesture line) goes too; react-native-screens hides it
  // with "swipe from the edge to show it for a moment".
  function setFullscreen(on) {
    try {
      navRef.current?.getParent?.()?.setOptions({ statusBarHidden: on, navigationBarHidden: on });
    } catch {
      // not under a native stack: the imperative call below still applies
    }
    setStatusBarHidden(on, "fade");
  }

  // ---- layout state ----
  const [layout, setLayout] = useState(() => loadLayout());
  const savedRef = useRef(layout); // last persisted layout (edit "Batal" target)
  const [editMode, setEditMode] = useState(false);
  const [selected, setSelected] = useState(null);
  const [showSettings, setShowSettings] = useState(false);

  const commitLayout = useCallback((next) => {
    setLayout(next);
    savedRef.current = next;
    saveLayout(next);
  }, []);

  // Layout restored from the PC (settingsync); never while editing.
  const editRef = useRef(false);
  editRef.current = editMode;
  useEffect(() => onLayoutRestored((next) => {
    savedRef.current = next;
    if (!editRef.current) setLayout(next);
  }), []);

  // ---- PC side status ----
  const [padStatus, setPadStatus] = useState(null);
  const [stalled, setStalled] = useState(false);
  const lastFrameAt = useRef(Date.now());
  const lastResendAt = useRef(0);
  const prevCropRef = useRef(null);

  // ---- send path ----
  const lastSent = useRef({ at: 0, buttons: -1, lt: -1, rt: -1 });
  const sendPad = useCallback(() => {
    const s = pad.snapshot();
    lastSent.current = { at: Date.now(), buttons: s.buttons, lt: s.lt, rt: s.rt };
    send(msg.gamepad(s));
  }, [pad]);
  // Called by the overlay after every routed touch: digital changes go out
  // immediately; analog motion rides the 33 ms timer.
  const onPadChange = useCallback(() => {
    const s = pad.snapshot();
    const l = lastSent.current;
    if (s.buttons !== l.buttons || s.lt !== l.lt || s.rt !== l.rt) {
      pad.takeDirty();
      sendPad();
    }
  }, [pad, sendPad]);

  function onGameFrame(f) {
    lastFrameAt.current = Date.now();
    if (stalled) setStalled(false);
    cursor.feed(f);
  }

  // ---- H.264 (same VideoLayer as the other tabs; JPEG is the fallback) ----
  // While H.264 flows the agent sends no JPEG, so access units feed the stall
  // watchdog, cursor and byte meter exactly like JPEG frames do.
  const video = useVideo();
  const [viewSize, setViewSize] = useState({ w: 0, h: 0 });
  function onGameVideoPacket(p) {
    lastFrameAt.current = Date.now();
    if (stalled) setStalled(false);
    cursor.feed({ w: p.w, h: p.h, cx: p.cx, cy: p.cy });
    trackFrameBytes(p.bytes);
  }
  // Codec switch (H.264 shown / back to JPEG): give the new stream a fresh
  // grace period so the "Stream terhenti" banner does not fire mid-handoff.
  function onGameVideoActive() {
    lastFrameAt.current = Date.now();
  }
  // The decoder surface stretches to its box: letterbox it like the JPEG
  // ScreenView (resizeMode contain) so picture and cursor dot line up.
  const videoAspect = video.w > 0 && video.h > 0 ? video.w / video.h : 16 / 9;
  const videoFit = fitCanvas(viewSize.w, viewSize.h, videoAspect);
  const videoBox = viewSize.w && viewSize.h
    ? { position: "absolute", left: videoFit.ox, top: videoFit.oy, width: videoFit.bw, height: videoFit.bh }
    : StyleSheet.absoluteFill;

  // The GAME tab stays mounted after its first visit, so the whole session
  // (landscape lock, keep-awake, crop, send timers) runs on FOCUS and is torn
  // down on blur — re-entering GAME always starts a fresh, landscape session.
  const [session, setSession] = useState(0);
  useFocusEffect(
    useCallback(() => {
      exitRef.current = false;
      setSession((n) => n + 1);
      applyOrientation("landscape");
      // Full screen: hide the status bar (clock, battery, signal) while GAME is focused.
      setFullscreen(true);
      activateKeepAwakeAsync().catch(() => {});
      // GAME always shows the full screen; stash the tab crop for restore.
      prevCropRef.current = getCommittedCrop();
      send(msg.crop(0, 0, 1, 1));
      setCommittedCrop({ x: 0, y: 0, w: 1, h: 1 });
      setSel({ crop: { x: 0, y: 0, w: 1, h: 1 }, gameLock: true });
      const offPad = addListener((event) => {
        if (event.t === "gamepad") setPadStatus({ on: Boolean(event.on), error: event.error || "" });
        // Paused in the background or a fresh socket: a new grace period.
        if (event.t === "hello" || (event.t === "away" && !event.on)) lastFrameAt.current = Date.now();
      });
      const timer = setInterval(() => {
        if (pad.takeDirty() || Date.now() - lastSent.current.at >= HEARTBEAT_MS) sendPad();
      }, TICK_MS);
      lastFrameAt.current = Date.now();
      lastResendAt.current = 0;
      const stallTimer = setInterval(() => {
        if (exitRef.current) return;
        const idle = Date.now() - lastFrameAt.current;
        if (idle > 4000 && getStatus().connected) {
          setStalled(true);
          if (Date.now() - lastResendAt.current > 4000) {
            lastResendAt.current = Date.now();
            try {
              send(msg.screen(true));
            } catch {
              // best-effort
            }
          }
        } else if (idle <= 4000) {
          setStalled(false);
        }
      }, 1000);
      return () => {
        clearInterval(timer);
        clearInterval(stallTimer);
        offPad();
        cleanup();
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []),
  );

  function cleanup() {
    if (exitRef.current) return;
    exitRef.current = true;
    try {
      pad.reset();
      send(msg.gamepad(pad.snapshot())); // everything released, sticks centred
      send(msg.gamepadEnd());
      const prev = prevCropRef.current;
      if (prev && (prev.w < 0.995 || prev.h < 0.995)) {
        send(msg.crop(prev.x, prev.y, prev.w, prev.h));
        setCommittedCrop({ ...prev });
        setSel({ crop: { ...prev } });
      } else {
        setCommittedCrop({ x: 0, y: 0, w: 1, h: 1 });
        setSel({ crop: { x: 0, y: 0, w: 1, h: 1 } });
      }
      setSel({ gameLock: false });
    } catch {
      // teardown is best-effort
    }
    deactivateKeepAwake().catch(() => {});
    setFullscreen(false);
    // No unlock here: the tab we land on applies its own orientation.
  }

  function exit() {
    cleanup();
    onExit();
  }

  // ---- edit actions ----
  function startEdit() {
    setShowSettings(false);
    setSelected(null);
    setEditMode(true);
  }
  function resize(d) {
    if (!selected) return;
    setLayout((L) => patchControl(L, selected, { size: stepValue(L.controls[selected].size, d, LIMITS.size) }));
  }
  function fade(d) {
    if (!selected) return;
    setLayout((L) => patchControl(L, selected, { opacity: stepValue(controlOpacity(L, selected), d, LIMITS.opacity) }));
  }
  function fadeGlobal() {
    if (!selected) return;
    setLayout((L) => patchControl(L, selected, { opacity: L.controls[selected].opacity === null ? controlOpacity(L, selected) : null }));
  }
  function hide() {
    if (!selected) return;
    setLayout((L) => patchControl(L, selected, { visible: false }));
    setSelected(null);
  }

  return (
    <View
      style={styles.root}
      onLayout={(e) => {
        const { width, height } = e.nativeEvent.layout;
        cursor.viewRef.current = { w: width, h: height };
        setViewSize((prev) => (prev.w === width && prev.h === height ? prev : { w: width, h: height }));
      }}
    >
      {/* One stable tree for shown and hidden stream: toggling "show PC screen"
          must not remount the VideoLayer (that would release + re-claim H.264
          and restart the PC encoder). Hidden = 1x1 invisible, still streaming. */}
      <View style={layout.showStream ? StyleSheet.absoluteFill : styles.hiddenStream} pointerEvents="none">
        <ScreenView style={styles.screenInner} onFrame={onGameFrame} />
        <View style={layout.showStream ? videoBox : StyleSheet.absoluteFill} pointerEvents="none">
          <VideoLayer onPacket={onGameVideoPacket} onActive={onGameVideoActive} />
        </View>
        {layout.showStream && cursor.dot()}
      </View>

      <GamepadOverlay
        key={session}
        layout={layout}
        pad={pad}
        editMode={editMode}
        selected={selected}
        onSelect={setSelected}
        onLayoutChange={(next) => setLayout(next)}
        onPadChange={onPadChange}
      />

      {padStatus && !padStatus.on && padStatus.error ? (
        <Banner text={t("Gamepad di PC belum siap: {error}", { error: padStatus.error })} />
      ) : (
        stalled && !editMode && <Banner text={t("Gambar dari PC terhenti. Mencoba lagi.")} />
      )}

      {/* Menu group: draggable stand-in while editing, live buttons otherwise.
          Rendered after the overlay so it sits on top and gets its touches. */}
      <GameChrome
        chrome={layout.chrome}
        W={viewSize.w}
        H={viewSize.h}
        editMode={editMode}
        onMove={(px, py) => {
          setSelected(null);
          setLayout((L) => moveChrome(L, px, py, viewSize.w, viewSize.h));
        }}
        onExit={exit}
        onSettings={() => setShowSettings((s) => !s)}
      />

      {editMode && (
        <EditToolbar
          layout={layout}
          selected={selected}
          position={!selected || layout.controls[selected].y < 0.5 ? "bottom" : "top"}
          onResize={resize}
          onOpacity={fade}
          onOpacityGlobal={fadeGlobal}
          onHide={hide}
          onReset={() => {
            setLayout((L) => ({ ...defaultLayout(), chrome: { ...defaultLayout().chrome, collapsed: Boolean(L.chrome?.collapsed) }, opacity: L.opacity, scale: L.scale, haptics: L.haptics, stickMode: L.stickMode, deadzone: L.deadzone, showStream: L.showStream }));
            setSelected(null);
          }}
          onCancel={() => {
            setLayout(savedRef.current);
            setSelected(null);
            setEditMode(false);
          }}
          onSave={() => {
            commitLayout(layout);
            setSelected(null);
            setEditMode(false);
          }}
        />
      )}

      <MotionView visible={showSettings && !editMode} kind="fade" style={StyleSheet.absoluteFill}>
        <SettingsSheet layout={layout} onChange={commitLayout} onClose={() => setShowSettings(false)} onReset={() => commitLayout(defaultLayout())} onEdit={startEdit} />
      </MotionView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: COLORS.bg },
  screenInner: { flex: 1 },
  // Keeps frames (and the stall watchdog) flowing when the PC screen is hidden.
  hiddenStream: { position: "absolute", width: 1, height: 1, opacity: 0 },
  banner: { position: "absolute", top: 84, alignSelf: "center", maxWidth: "50%", flexDirection: "row", alignItems: "center", gap: 8, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 8, backgroundColor: COLORS.card },
  bannerText: { color: COLORS.text, fontSize: 14, flexShrink: 1 },
});
