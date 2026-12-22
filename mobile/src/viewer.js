/** Universal viewer panel: Click / Look / Bar + screen + zoom + source chips.
 * Used by PAD, TYPE and WIN so the mode behavior is identical everywhere.
 * Two modes, Look (default at app start, so a stray first touch never clicks
 * the PC) and Click. LOOK: one finger pans the camera, double tap zooms, no
 * PC input at all. CLICK: ONE finger = the PC mouse (L/R/M selector sets the
 * button; tap = abs click, drag = drag, auto-pan at the edge while zoomed).
 * In both, TWO fingers = the camera (src/camera.js): pan + pinch
 * on the UI thread (react-native-gesture-handler + Reanimated), so the view
 * follows the fingers even while the JS thread is busy decoding frames.
 * Reticle (⊕): one finger pans the camera, a tap / Klik clicks under the +.
 * Fullscreen (⛶): header, controls and tab bar hidden, landscape.
 * Frames are drawn on a whole-monitor canvas at the rect their header says
 * they cover; the PC is only asked for a (padded) region around the view, so
 * a new sharper region never moves the picture: no rebase, no jump.
 * BAR: scroll strip (scrollbar.js; natural direction by default, ⚙ toggle). The camera is shared across PAD/TYPE/WIN.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState, Image, Keyboard, Pressable, StyleSheet, Vibration, View } from "react-native";
import Text, { CAP } from "./AppText";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import Reanimated, {
  cancelAnimation,
  runOnJS,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withDecay,
  withTiming,
  FadeIn,
  FadeOut,
  LayoutAnimationConfig,
} from "react-native-reanimated";
import { useFocusEffect } from "expo-router";
import * as SecureStore from "expo-secure-store";
import { StatusBar } from "expo-status-bar";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";
import { COLORS, ScreenView, getLastFullFrame } from "./components";
import { applyOrientation } from "./orientation";
import { useT } from "./i18n";
import { showMessage } from "./dialog";
import { MOTION, MotionView, PressScale, useLatched } from "./motion";
import VideoLayer from "./videoview";
import { isVideoActive } from "./video";
import { LagBanner, getSel, setSel, useMonitorSource, useSel } from "./controls";
import { RingEdge, trackFrameBytes } from "./cursor";
import { EdgeRail, sendSwipeScroll } from "./scrollbar";
import { msg } from "./protocol";
import { pointerIcon } from "./pointer";
import { AIM_MS, isOldSpot } from "./press";
import { pressLook, usePressRing } from "./pressring";
import { addListener, getStatus, send, useConnectionStatus } from "./connection";
import StreamSheet from "./StreamSheet";
import ViewerHeader from "./viewerheader";
import ViewerHandle, { FoldArea, useFold } from "./viewerhandle";
import { MOUSE_BTNS, Menu, Toolbar } from "./viewertools";
import { useControlHeight } from "./uselayout";
import { WindowBar, useWindowStream } from "./windowstream";
import WindowThumbBar from "./winbar";
import { CONTROL_TOP, GAP, SIDE, foldHeight, padRows } from "./tablayout";
import { useSlot } from "./viewerslot";
import { useClipSync } from "./clipsync";
import { pickAndSend } from "./filexfer";
import TransferPanel from "./transferpanel";
import {
  MAX_ZOOM,
  camFor,
  camForRect,
  camToNorm,
  clampCam,
  cursorHint,
  fitCanvas,
  maxPan,
  miniCursor,
  monitorToView,
  normToCam,
  pinchCam,
  regionCovers,
  regionFor,
  resolveCrop,
  rubber,
  viewToMonitor,
  visibleRect,
  zoomAt,
} from "./camera";
import { caretTarget, followCam, shouldRezoom, textPxFromZoom, zoomForText } from "./caretmath";
import { setCaretTextPx, useCaretPref } from "./caretpref";
import GestureGuide, { markGuideShown, shouldAutoShowGuide } from "./gestureguide";
import { createPadGesture } from "./padgesture";
import { createPadTouchRouter } from "./padtouch";
import { flingStep } from "./scrollmath";

const RING = 22;
// Edge arrow toward an off-view cursor while zoomed (tap = centre on it).
const EDGE = 12; // controls over the stream keep this distance from its edges
const HINT = 32;
const HINT_INSET = HINT / 2 + 6;
const RAIL_ROOM = 32; // right margin that keeps messages clear of the scroll rail
const MINI_DOT = 8;
const ZOOM_MS = 220;
// While moving we ask for a roomy region so small pans need no new crop;
// once the camera rests we ask for a tight one so the view is sharp.
const PAD_MOVING = 0.8;
const PAD_REST = 0.3;
const STRETCH_MOVING = 2.6;
const STRETCH_REST = 1.7;

// Largest focal-point move (px) accepted in a single pinch event. Real
// two-finger motion stays well under this per event; a finger lifting makes
// the focal point snap by half the finger spacing.
const FOCAL_JUMP = 36;

// Zoom slider: log scale so 1x->2x, 2x->4x and 4x->8x get equal travel.
const LOG_MAX = Math.log2(MAX_ZOOM);
const ZOOM_TICKS = [1, 2, 4, 8].filter((z) => z <= MAX_ZOOM);
// Zoom ruler (camera style, under the viewer centre): one 2x step = RULER_UNIT
// px split into RULER_PER_UNIT ticks.
const RULER_W = 280;
const RULER_UNIT = 72;
const RULER_PER_UNIT = 9;
const RULER_STEP = RULER_UNIT / RULER_PER_UNIT;
const RULER_SPACE = 84; // value bubble + ruler + margins, reserved at the viewer bottom
const RULER_TICKS =Array.from({ length: Math.round(LOG_MAX * RULER_PER_UNIT) + 1 }, (_, i) => i);
// One-finger drag waits this long before starting a PC drag, so a second
// finger landing (a pinch) cancels it instead of dragging on the PC.
const DRAG_ARM_MS = 70;
// Edge auto-pan while dragging zoomed in: band width (px) and top speed
// (view px per 16 ms tick).
const EDGE_BAND = 32;
const EDGE_SPEED = 9;

function clamp01(v) {
  return Math.max(0, Math.min(1, Number(v) || 0));
}

// Socket-global last-sent crop (shared by all panels + GAME Fit/restore).
// The agent keeps ONE crop per socket, so duplicates across panels would
// re-encode identically and look like flicker.
let lastSentCrop = null;
// Recent crops we asked for, newest last: frame headers quantize the crop to
// 1/255, so frames are snapped back to the exact region before placement.
const sentCrops = [];
function rememberCrop(c) {
  sentCrops.push({ ...c });
  if (sentCrops.length > 16) sentCrops.splice(0, sentCrops.length - 16);
}
function snapCrop(header) {
  const list = lastSentCrop ? [...sentCrops, lastSentCrop] : sentCrops;
  return resolveCrop(header, list);
}

export function getCommittedCrop() {
  return lastSentCrop ? { ...lastSentCrop } : null;
}

// GAME bypasses ViewerPanel (it sends msg.crop directly), so it must keep
// this in sync or post-exit commits will be skipped/duplicated as stale.
export function setCommittedCrop(c) {
  lastSentCrop = c ? { ...c } : null;
  if (c) rememberCrop(c);
}

// Touch shield for controls drawn over the viewer. A view that has a gesture
// handler becomes the touch target for gesture-handler, so a touch on the
// slider / buttons / minimap never reaches the viewer's Look pan or pinch
// underneath (without it, Look's one-finger pan stole every slider drag).
// The Manual gesture never activates, so the RN touch events and Pressables
// inside keep working exactly as before.
export function Block({ children, ...props }) {
  const g = useMemo(() => Gesture.Manual(), []);
  return (
    <GestureDetector gesture={g}>
      <View collapsable={false} {...props}>
        {children}
      </View>
    </GestureDetector>
  );
}

// Gesture hints are for learning: each one shows a few times, then never
// again (count kept on the phone).
const STORE_HINTS = "pcremote.hints";
const HINT_SHOWS = 3;
const hintCount = { n: 0, loaded: false };
SecureStore.getItemAsync(STORE_HINTS)
  .then((v) => {
    hintCount.n = Number(v) || 0;
    hintCount.loaded = true;
  })
  .catch(() => {
    hintCount.loaded = true;
  });
function takeHint() {
  if (!hintCount.loaded || hintCount.n >= HINT_SHOWS) return false;
  hintCount.n += 1;
  SecureStore.setItemAsync(STORE_HINTS, String(hintCount.n)).catch(() => {});
  return true;
}

// The pad's gesture hint: shown until PAD_HINT_SHOWS pad gestures
// have finished (count kept on the phone).
const STORE_PAD_HINT = "pcremote.padhint";
const PAD_HINT_SHOWS = 10;
const padHintCount = { n: 0, loaded: false };
const padHintLoad = SecureStore.getItemAsync(STORE_PAD_HINT)
  .then((v) => {
    padHintCount.n = Number(v) || 0;
    padHintCount.loaded = true;
  })
  .catch(() => {
    padHintCount.loaded = true;
  });
const DETAIL_LATE_MS = 500; // a sharper picture that takes longer than this is announced
const HOLD_SHOW_MS = 250; // a Klik button held this long shows "Ditahan"
const PAD_LABEL_HIDE_MS = 600;
// An agent from before pinch zoom ignores "zoom" messages (they are still
// sent, harmless): the pinch label says the PC needs updating instead.
const PAD_ZOOM_OLD_AGENT = "PC Remote di PC perlu diperbarui";
function agentZooms() {
  const features = getStatus().hello?.features;
  return Array.isArray(features) && features.includes("zoom");
}
const A11Y_ACTIVATE = [{ name: "activate" }];
// The gesture guide opens by itself the first time the pad is shown: checked
// once per app run.
let guideChecked = false;

// Everything the viewer renders from the shared selection. Not crop (read on
// demand through cropRef) nor source (useMonitorSource): a crop update while
// panning must not re-render this whole tree.
const VIEWER_SEL_KEYS = ["mode", "bar", "clickBtn", "fold", "win", "typing", "thumbs"];

export default function ViewerPanel({ active = "" }) {
  // One viewer for PAD / TYPE / WIN (lives in the tabs layout): the active
  // tab's slot supplies what differs per tab.
  const slot = useSlot(active) || {};
  const { touchpad = false, actions = false, onTap = null, controls: children = null, overlay = null } = slot;
  const t = useT();
  // Header, viewer (flex: 1), handle, toolbar and control area: identical on
  // PAD / TYPE / WIN (tablayout.js), so the viewer never moves on a tab switch.
  const controlH = useControlHeight();
  // Shared across PAD/TYPE/WIN tabs: mode, source, click button and crop.
  const shared = useSel(VIEWER_SEL_KEYS);
  const { connected } = useConnectionStatus();
  // Folded (viewer handle): the control area gives its height to the stream.
  const fold = !!shared.fold;
  // TYPE live typing: the phone keyboard is up, so toolbar + control area
  // step aside and the stream keeps all the height above the keyboard.
  const typing = !!shared.typing;
  const typingRef = useRef(typing);
  typingRef.current = typing;
  // Where text goes on the PC: the last click (tap, reticle, drag end), as a
  // monitor point. Live typing zooms the short view onto it.
  const typePtRef = useRef(null);
  const typeSavedCam = useRef(null);
  // "Zoom ikut teks": while typing the camera follows the PC caret
  // ({t:"caret"}, caretmath.js). A pan hands control to the user (manual)
  // until the next click from this phone or the next typing session.
  const caretPref = useCaretPref();
  const caretPrefRef = useRef(caretPref);
  caretPrefRef.current = caretPref;
  const caretFollowRef = useRef(true);
  const caretLastRef = useRef(null); // last usable caret (caretTarget) or null
  const caretHRef = useRef(null); // caret height the zoom was computed for
  const caretZoomRef = useRef(null);
  const caretActiveRef = useRef(false); // keyboard settled, camera saved
  const [caretLabel, setCaretLabel] = useState("Digeser manual");
  // Edge-to-edge Android does not resize the window for the soft keyboard: it
  // draws over the lower part of the stream, and the camera cannot pan past
  // the monitor edge, so a field just above the PC taskbar stayed hidden.
  // While typing, the viewer box gives up exactly the covered height.
  const [kbPad, setKbPad] = useState(0);
  const kbPadRef = useRef(0);
  const mode = shared.mode === "Click" ? "Click" : "Look";
  const looking = mode === "Look";
  const clickBtn = shared.clickBtn;
  // Single-window stream: the picked app window (camera framed on it) or null.
  const win = shared.win || null;
  // Window bar (thumbnails of open windows) toggled from the toolbar / WIN tab.
  const thumbs = !!shared.thumbs;
  const { monitors, current, camError, pick } = useMonitorSource();
  // Live view of the shared crop (the viewer does not subscribe to it).
  const cropRef = useMemo(() => ({ get current() { return getSel().crop; } }), []);
  const clickBtnRef = useRef(clickBtn);
  clickBtnRef.current = clickBtn;
  // Touchpad gesture engine (padgesture.js), one per viewer.
  const padEngine = useRef(createPadGesture({ clickBtn: () => clickBtnRef.current || "left" }));
  const padPollTimer = useRef(null); // fires the engine's held-back tap click
  const padFling = useRef(null); // 2-finger pan glide interval
  const padEngineDown = useRef(null); // button pressed by the engine's tap-and-drag
  const padAltHeld = useRef(false); // the engine's 3-finger swipe holds Alt on the PC
  const padRouter = useRef(createPadTouchRouter()); // which touch is the pad's, which a Klik button's
  const padRects = useRef({ pad: null, left: null, middle: null, right: null }); // page coords
  // Stable ref callbacks (a new one per render would detach/attach every render).
  const padEls = useRef({ pad: null, left: null, middle: null, right: null });
  const [padElRef] = useState(() => {
    const at = (k) => (el) => {
      padEls.current[k] = el;
      if (!el) padRects.current[k] = null; // hidden: no touch can start on it
    };
    return { pad: at("pad"), left: at("left"), middle: at("middle"), right: at("right") };
  });
  // What was held when the socket closed; released again on the next hello.
  const heldAtDrop = useRef(null);
  const [padLabel, setPadLabel] = useState(null);
  const padLabelTimer = useRef(null);
  const padLabelText = useLatched(padLabel);
  const [padHint, setPadHint] = useState(() => padHintCount.loaded && padHintCount.n < PAD_HINT_SHOWS);
  useEffect(() => {
    let live = true;
    padHintLoad.then(() => {
      if (live) setPadHint(padHintCount.n < PAD_HINT_SHOWS);
    });
    return () => {
      live = false;
    };
  }, []);
  // Optional WIN-only hook: release held Alt-Tab when the viewer is tapped.
  const onTapRef = useRef(onTap);
  onTapRef.current = onTap;
  const viewSize = useRef({ w: 0, h: 0 });
  const frameSize = useRef({ w: 0, h: 0 });
  const wrapRef = useRef(null);
  // Viewer origin in page coords (for pinch midpoints). locationX/Y are
  // unreliable on some Android builds, so page-minus-origin is primary.
  const originRef = useRef(null);
  function measureOrigin() {
    try {
      wrapRef.current?.measure((x, y, w, h, px, py) => {
        if (Number.isFinite(px) && Number.isFinite(py)) originRef.current = { x: px, y: py };
      });
    } catch {
      // measurement is best-effort; center fallback remains
    }
  }
  const cropTimer = useRef(null);
  const lastRef = useRef(null);
  // Klik button held down (its mouse button is down on the PC), or false.
  const dragRef = useRef(false);
  const [pressedBtn, setPressedBtn] = useState(null); // Klik button under a finger: pressed look at once
  const [heldBtn, setHeldBtn] = useState(null); // shown as "Ditahan" after HOLD_SHOW_MS
  const holdTimer = useRef(null);
  const vTouch = useRef(null);
  // Last completed tap (for double/triple-tap word/line select).
  const tapRef = useRef({ t: 0, x: 0, y: 0 });
  // Zoom slider (Look, right edge): absolute 1x..MAX_ZOOM, centre-anchored.
  const sliderDrag = useRef(null);
  const [sliderHot, setSliderHot] = useState(false);
  const sliderHotTimer = useRef(null);
  // Reticle: precise aim mode. Fullscreen: viewer only, landscape.
  const [reticle, setReticle] = useState(false);
  const [full, setFull] = useState(false);
  // Lainnya and mouse button menus, zoom slider shown on demand
  // (Zoom button or while zoomed).
  const [moreOpen, setMoreOpen] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  useEffect(() => {
    if (!touchpad || guideChecked) return;
    guideChecked = true;
    shouldAutoShowGuide().then((show) => {
      if (!show) return;
      markGuideShown();
      setGuideOpen(true);
    });
  }, [touchpad]);
  const [clickMenuOpen, setClickMenuOpen] = useState(false);
  // Mode can also change from outside the toolbar; never keep the popover armed in Lihat.
  useEffect(() => {
    if (looking) setClickMenuOpen(false);
  }, [looking]);
  // Hidden by the keyboard bar: drop menus so no invisible backdrop stays.
  useEffect(() => {
    if (typing) {
      setClickMenuOpen(false);
      setMoreOpen(false);
    }
  }, [typing]);
  const [zoomOpen, setZoomOpen] = useState(false);
  // The ruler (from the Zoom button or the zoom pill) hides again after 3 s
  // untouched; while zoomed in, the level stays readable on the small pill.
  useEffect(() => {
    if (!zoomOpen || sliderHot) return undefined;
    const t = setTimeout(() => setZoomOpen(false), 3000);
    return () => clearTimeout(t);
  }, [zoomOpen, sliderHot]);
  // Newest frame matches the region asked for (sharp) or not yet (loading).
  const [sharp, setSharp] = useState(true);
  const [detailLate, setDetailLate] = useState(false);
  useEffect(() => {
    if (sharp) {
      setDetailLate(false);
      return undefined;
    }
    const id = setTimeout(() => setDetailLate(true), DETAIL_LATE_MS);
    return () => clearTimeout(id);
  }, [sharp]);
  const sharpRef = useRef(true);
  const edgeTimer = useRef(null);
  const miniRef = useRef({ w: 0, h: 0 });
  // Minimap inner size (inside its 1 px border) for the cursor dot worklet.
  const miniWS = useSharedValue(0);
  const miniHS = useSharedValue(0);
  // CAMERA (UI thread). s = zoom (1 = Fit), tx/ty = view px. JS keeps a
  // mirror (camRef) for tap mapping, region requests, minimap and badge.
  const camS = useSharedValue(1);
  const camX = useSharedValue(0);
  const camY = useSharedValue(0);
  const vwS = useSharedValue(0);
  const vhS = useSharedValue(0);
  const aspectS = useSharedValue(16 / 9);
  const curX = useSharedValue(-1);
  const curY = useSharedValue(-1);
  const lastSyncS = useSharedValue(0);
  const camRef = useRef({ s: 1, tx: 0, ty: 0 });
  const aspectRef = useRef(0); // 0 = monitor shape unknown yet
  // Re-render trigger for minimap / badge / slider (~10 Hz while moving).
  const [, setCamTick] = useState(0);
  const tickTimer = useRef(null);
  const regionAt = useRef(0);
  const lastFrameAt = useRef(0);
  const lastResendAt = useRef(0);
  const [cur, setCur] = useState(null);
  // Cursor outside the zoomed view: the edge arrow is mounted (tappable).
  const [cursorAway, setCursorAway] = useState(false);
  // {shape, local} from the PC agent ({t:"ptr"}); null on old agents.
  const [ptr, setPtr] = useState(null);
  const curRef = useRef(null);
  const reportedRef = useRef(null); // last cursor spot the PC sent
  const aimRef = useRef(null); // see aimCursor
  const press = usePressRing();
  const { p: pressP, reduce: pressFlat } = press;
  const [stalled, setStalled] = useState(false);
  const stallTimer = useRef(null);
  const focusGen = useRef(0);
  // Transient "tap ignored" notice when true monitor dims aren't ready yet.
  // Taps must never mis-fire, but silence feels like a dead screen.
  const [tapBlocked, setTapBlocked] = useState(false);
  const tapBlockedTimer = useRef(null);
  function noteBlocked() {
    setTapBlocked(true);
    if (tapBlockedTimer.current) clearTimeout(tapBlockedTimer.current);
    tapBlockedTimer.current = setTimeout(() => {
      tapBlockedTimer.current = null;
      setTapBlocked(false);
    }, 1500);
  }
  useEffect(() => {
    return addListener((event) => {
      if (event.t === "cur" && typeof event.cx === "number") feedCursor(event.cx, event.cy);
      else if (event.t === "caret") onCaretRef.current?.(event);
      else if (event.t === "ptr") setPtr({ shape: String(event.shape || "arrow"), local: Boolean(event.local) });
      else if (event.t === "hello" || event.t === "close") setPtr(null);
    });
  }, []);

  // Unmount cleanup: never leak crop/anim/rebase timers across tabs.
  // Also release any held mouse button so the PC never stays stuck DOWN.
  useEffect(() => {
    return () => {
      cancelPad();
      if (padLabelTimer.current) clearTimeout(padLabelTimer.current);
      padLabelTimer.current = null;
      try {
        deactivateKeepAwake().catch(() => {});
      } catch {
        // best-effort
      }
      if (cropTimer.current) clearTimeout(cropTimer.current);
      if (tickTimer.current) clearTimeout(tickTimer.current);
      if (stallTimer.current) clearInterval(stallTimer.current);
      if (tapBlockedTimer.current) clearTimeout(tapBlockedTimer.current);
      if (sliderHotTimer.current) clearTimeout(sliderHotTimer.current);
      if (edgeTimer.current) clearInterval(edgeTimer.current);
      cropTimer.current = tickTimer.current = null;
      vTouch.current = null;
    };
    // cancelPad only touches refs and state setters
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Held-button safety: socket close / new hello / click-button switch must
  // never leave a DOWN without UP on the PC.
  // Switching mode mid-drag finishes the drag so no button stays down.
  useEffect(() => {
    if (looking && vTouch.current) {
      cancelOneFinger(vTouch.current);
      vTouch.current = null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [looking]);
  // Live typing: once the keyboard has settled, follow the caret;
  // when it closes, go back to the camera from before.
  useEffect(() => {
    if (typing) saveTypingCam();
    else endCaretTyping();
    const id = setTimeout(() => (typing ? startCaretTyping() : unfocusTyping()), typing ? 350 : 300);
    return () => clearTimeout(id);
    // startCaretTyping/unfocusTyping only touch refs and shared values.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typing]);
  // Sakelar "Zoom ikut teks" flipped while typing: on = follow from now.
  useEffect(() => {
    if (typingRef.current && caretPref.follow) {
      caretFollowRef.current = true;
      caretHRef.current = null;
      applyCaret(true);
    }
    // applyCaret only reads refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [caretPref.follow]);
  useEffect(() => {
    const setPad = (v) => {
      kbPadRef.current = v;
      setKbPad(v);
    };
    const show = Keyboard.addListener("keyboardDidShow", (e) => {
      const top = e?.endCoordinates?.screenY;
      if (!Number.isFinite(top)) return;
      try {
        wrapRef.current?.measure((x, y, w, h, px, py) => {
          if (!Number.isFinite(py) || !Number.isFinite(h)) return;
          // Bottom of the box as it would be without our own pad.
          const bottom = py + h + kbPadRef.current;
          setPad(Math.max(0, Math.round(bottom - top + 4)));
        });
      } catch {
        // best-effort: without a measurement the old behaviour stays
      }
    });
    const hide = Keyboard.addListener("keyboardDidHide", () => setPad(0));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  // Tab switch inside the shared viewer: the stream keeps running, only the
  // per-tab bits change. Drop stray touches, edge pan and fullscreen, and
  // release a held button so nothing stays down on the PC.
  const prevActive = useRef(active);
  useEffect(() => {
    if (prevActive.current === active) return;
    prevActive.current = active;
    if (vTouch.current) cancelOneFinger(vTouch.current);
    vTouch.current = null;
    stopEdgePan();
    setFull(false);
    setSheetOpen(false);
    cancelPad();
    // the helpers only touch refs and module state
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);
  const prevClickBtn = useRef(clickBtn);
  useEffect(() => {
    if (prevClickBtn.current !== clickBtn) cancelPad();
    prevClickBtn.current = clickBtn;
    // cancelPad only touches refs and state setters
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clickBtn]);
  useEffect(() => {
    return addListener((event) => {
      if (event.t === "close") {
        // Messages are dropped while disconnected, so the releases cancelPad
        // sends never arrive: remember what was down and release it on hello.
        const btns = [padEngineDown.current, dragRef.current].filter(Boolean);
        const prev = heldAtDrop.current;
        if (btns.length || padAltHeld.current || prev) {
          heldAtDrop.current = {
            btns: [...new Set([...(prev?.btns || []), ...btns])],
            alt: Boolean(prev?.alt || padAltHeld.current),
          };
        }
        cancelPad();
        press.reset();
        vTouch.current = null;
      } else if (event.t === "hello") {
        cancelPad();
        vTouch.current = null;
        // A fresh socket streams the whole monitor; ask for our region again.
        if (!getSel().gameLock && lastSentCrop) send(msg.crop(lastSentCrop.x, lastSentCrop.y, lastSentCrop.w, lastSentCrop.h));
        lastFrameAt.current = Date.now();
        const held = heldAtDrop.current;
        heldAtDrop.current = null;
        if (held) {
          let sent = true;
          for (const b of held.btns) sent = sendMouse(msg.click(b, false, true)) && sent;
          if (held.alt) sent = send(msg.combo(["alt", "shift"], false, true)) && sent;
          if (!sent) heldAtDrop.current = held; // still offline: try again on the next hello
        }
      } else if (event.t === "away" && !event.on) {
        lastFrameAt.current = Date.now(); // paused on purpose, not stalled
      }
    });
    // cancelPad only touches refs and state setters
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // App sent to the background (home, recents, a call): let go of the pad so
  // no Alt or mouse button stays down on the PC.
  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => {
      if (s !== "active") cancelPad();
    });
    return () => sub.remove();
    // cancelPad only touches refs and state setters
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Cross-tab resync: the camera is shared (resolution-independent) across
  // PAD/TYPE/WIN. On focus, adopt it for this view, cancel stray gestures and
  // re-assert the shared crop so agent and client agree.
  useFocusEffect(
    useCallback(() => {
      const gen = ++focusGen.current;
      vTouch.current = null;
      adoptSharedCam();
      // Re-assert shared crop idempotently (agent dedups identical crop).
      // Skipped while GAME owns the crop — its Fit/restore transaction is
      // authoritative and a background panel must not fight it.
      try {
        if (!getSel().gameLock) {
          const c = cropRef.current;
          if (c && (c.w < 0.995 || c.h < 0.995 || c.x > 0.004 || c.y > 0.004)) {
            rememberCrop(c);
            send(msg.crop(c.x, c.y, c.w, c.h));
          }
        }
        send(msg.screen(true));
      } catch {
        // best-effort
      }
      lastFrameAt.current = Date.now();
      lastResendAt.current = 0;
      setStalled(false);
      // Long viewer sessions must not sleep mid-stream (was Game-only).
      // Best-effort: blur/unmount always releases so one stuck tab can't
      // hold the device awake forever.
      try {
        activateKeepAwakeAsync().catch(() => {});
      } catch {
        // expo-keep-awake optional on web
      }
      if (stallTimer.current) clearInterval(stallTimer.current);
      stallTimer.current = setInterval(() => {
        if (gen !== focusGen.current) return;
        const idle = Date.now() - (lastFrameAt.current || Date.now());
        if (idle > 4000 && getStatus().connected) {
          setStalled(true);
          // Soft recovery without restarting the app: re-subscribe + re-crop,
          // at most every 4s. lastFrameAt is deliberately NOT reset here so a
          // dead socket stays visibly stalled instead of looking recovered.
          if (Date.now() - lastResendAt.current > 4000) {
            lastResendAt.current = Date.now();
            try {
              send(msg.screen(true));
              const c = cropRef.current;
              if (c) send(msg.crop(c.x, c.y, c.w, c.h));
            } catch {
              // best-effort
            }
          }
        } else if (idle <= 4000) {
          setStalled(false);
        }
      }, 1000);
      return () => {
        if (stallTimer.current) {
          clearInterval(stallTimer.current);
          stallTimer.current = null;
        }
        try {
          deactivateKeepAwake().catch(() => {});
        } catch {
          // best-effort
        }
        vTouch.current = null;
        cancelPad();
        stopEdgePan();
        setFull(false);
        if (cropTimer.current) {
          clearTimeout(cropTimer.current);
          cropTimer.current = null;
        }
        // Leave the camera where it is but stop any fling, and publish it so
        // the next tab opens on the same view.
        cancelAnimation(camS);
        cancelAnimation(camX);
        cancelAnimation(camY);
        publishCam();
      };
      // adoptSharedCam/publishCam/send/msg only touch refs and module state.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []),
  );

  /** Every mouse button message goes through here: the ring shows the press. */
  function sendMouse(m) {
    const ok = send(m);
    if (!ok) return ok;
    if (m.t === "abs" || (m.t === "drag" && m.phase === "start")) aimCursor(m.x, m.y);
    press.sent(m);
    return ok;
  }

  // A tap on the stream moves the PC cursor to the finger. The ring goes there
  // at once, so the press shows where it happens and not at the old spot.
  function aimCursor(x, y) {
    if (reportedRef.current) aimRef.current = { ...reportedRef.current, until: Date.now() + AIM_MS };
    placeCursor(x, y);
  }

  function feedCursor(x, y) {
    if (typeof x !== "number" || typeof y !== "number") return;
    reportedRef.current = { x, y };
    if (isOldSpot(aimRef.current, x, y, Date.now())) return;
    aimRef.current = null;
    placeCursor(x, y);
  }

  function placeCursor(x, y) {
    const p = curRef.current;
    if (p && Math.abs(p.x - x) < 0.004 && Math.abs(p.y - y) < 0.004) return;
    const n = { x, y };
    curRef.current = n;
    curX.value = x;
    curY.value = y;
    // The ring moves on the UI thread; React only needs to know it exists.
    if (!p) setCur(n);
  }

  // Crop messages only leave the phone when the region actually changed:
  // re-sending an identical crop re-encodes at a new size and looks like flicker.
  function sendCropIfChanged(c) {
    const l = lastSentCrop;
    if (l && Math.abs(l.x - c.x) < 0.001 && Math.abs(l.y - c.y) < 0.001 &&
        Math.abs(l.w - c.w) < 0.001 && Math.abs(l.h - c.h) < 0.001) {
      return;
    }
    lastSentCrop = { ...c };
    rememberCrop(c);
    send(msg.crop(c.x, c.y, c.w, c.h));
  }

  function setCrop(c) {
    setSel({ crop: { ...c } });
  }

  // ---- camera ------------------------------------------------------------

  // Monitor shape (w/h). A real monitor's size wins; All/Cam derive it from
  // the frames (frame px divided by the crop they cover).
  function monitorAspect() {
    const m = (monitors || []).find(
      (mm) => current !== "all" && current !== "cam" && String(mm.id) === String(current),
    );
    if (m && m.w && m.h) return m.w / m.h;
    return aspectRef.current || 0;
  }

  function setAspect(a) {
    if (!(a > 0) || Math.abs(a - aspectRef.current) < 0.002) return;
    aspectRef.current = a;
    aspectS.value = a;
  }

  useEffect(() => {
    const a = monitorAspect();
    if (a) setAspect(a);
    // monitorAspect reads monitors/current, which are the deps.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [monitors, current]);

  function geom() {
    const vw = viewSize.current.w || 0;
    const vh = viewSize.current.h || 0;
    const a = monitorAspect();
    if (!vw || !vh || !a) return null;
    return { vw, vh, fit: fitCanvas(vw, vh, a) };
  }

  function bumpTick(force) {
    if (force) {
      if (tickTimer.current) clearTimeout(tickTimer.current);
      tickTimer.current = null;
      setCamTick((t) => t + 1);
      return;
    }
    if (tickTimer.current) return;
    tickTimer.current = setTimeout(() => {
      tickTimer.current = null;
      setCamTick((t) => t + 1);
    }, 100);
  }

  // Ask the PC for the region around the view. Moving: roomy, rarely.
  // At rest: tight, so the picture is sharp. The picture never moves when
  // the new region arrives, because frames are placed by their own crop.
  function requestRegion(moving) {
    if (getSel().gameLock) return;
    // H.264 always streams the whole monitor: zoom only scales, no crops.
    if (isVideoActive()) return;
    const g = geom();
    if (!g) return;
    const vis = visibleRect(camRef.current, g.fit, g.vw, g.vh);
    const held = lastSentCrop || cropRef.current;
    if (moving) {
      if (regionCovers(held, vis, STRETCH_MOVING)) return;
      const now = Date.now();
      if (now - regionAt.current < 140) return;
      regionAt.current = now;
      const r = regionFor(vis, PAD_MOVING);
      setCrop(r);
      sendCropIfChanged(r);
      return;
    }
    if (regionCovers(held, vis, STRETCH_REST)) return;
    regionAt.current = Date.now();
    const r = regionFor(vis, PAD_REST);
    setCrop(r);
    sendCropIfChanged(r);
  }

  // Stable bridges for runOnJS: the gestures are built once per mode, while
  // the handlers they call are re-created on every render.
  const moveRef = useRef(null);
  const restRef = useRef(null);
  const jsMove = useRef((s, tx, ty) => moveRef.current?.(s, tx, ty)).current;
  const jsRest = useRef((s, tx, ty) => restRef.current?.(s, tx, ty)).current;
  const manualRef = useRef(null);
  const pinchEndRef = useRef(null);
  const jsManual = useRef(() => manualRef.current?.()).current;
  const jsPinchEnd = useRef((s0, s1) => pinchEndRef.current?.(s0, s1)).current;
  manualRef.current = goManual;
  pinchEndRef.current = onPinchEnd;
  moveRef.current = onCamMove;
  restRef.current = onCamRest;

  // UI thread -> JS: camera moved (throttled in the worklet).
  function onCamMove(s, tx, ty) {
    camRef.current = { s, tx, ty };
    bumpTick(false);
    requestRegion(true);
  }

  // UI thread -> JS: camera came to rest.
  function onCamRest(s, tx, ty) {
    camRef.current = { s, tx, ty };
    bumpTick(true);
    requestRegion(false);
    publishCam();
  }

  function publishCam() {
    const g = geom();
    if (!g) return;
    setSel({ cam: camToNorm(camRef.current, g.fit, g.vw, g.vh) });
  }

  // live = called per touch-move (zoom slider, minimap): the picture moves on
  // the UI thread right away, React re-renders at most every 100 ms.
  function applyCamInstant(c, live) {
    cancelAnimation(camS);
    cancelAnimation(camX);
    cancelAnimation(camY);
    camS.value = c.s;
    camX.value = c.tx;
    camY.value = c.ty;
    camRef.current = { ...c };
    bumpTick(!live);
  }

  function adoptSharedCam() {
    const g = geom();
    const n = getSel().cam;
    if (!g || !n) return;
    applyCamInstant(normToCam(n, g.fit, g.vw, g.vh));
  }

  // Animated camera move from JS (buttons, slider release).
  function animateCamTo(c) {
    const g = geom();
    if (!g) return;
    const t = clampCam(c, g.fit.bw, g.fit.bh, g.vw, g.vh);
    camRef.current = t;
    const cfg = { duration: ZOOM_MS };
    camX.value = withTiming(t.tx, cfg);
    camY.value = withTiming(t.ty, cfg);
    camS.value = withTiming(t.s, cfg, (fin) => {
      "worklet";
      if (fin) runOnJS(onCamRest)(t.s, t.tx, t.ty);
    });
    bumpTick(true);
  }


  function resetCrop() {
    animateCamTo({ s: 1, tx: 0, ty: 0 });
  }

  function onPick(id) {
    if (id !== "cam") resetCropSilent();
    pick(id);
  }

  function resetCropSilent() {
    applyCamInstant({ s: 1, tx: 0, ty: 0 });
    // Old crop, read BEFORE the store is reset below.
    const c = cropRef.current;
    setSel({ cam: { z: 1, cx: 0.5, cy: 0.5 } });
    setCrop({ x: 0, y: 0, w: 1, h: 1 });
    if (c.w < 0.995 || c.h < 0.995) sendCropIfChanged({ x: 0, y: 0, w: 1, h: 1 });
  }

  // Viewer-local point -> monitor point through the camera. Null when the
  // monitor shape or the layout is unknown: taps are ignored, never mis-fired.
  function mapToMonitor(x, y) {
    const g = geom();
    if (!g) return null;
    const m = viewToMonitor(x, y, camRef.current, g.fit, g.vw, g.vh);
    if (m.x < -0.01 || m.x > 1.01 || m.y < -0.01 || m.y > 1.01) return null;
    return { x: clamp01(m.x), y: clamp01(m.y) };
  }

  // ---- gestures (UI thread) ------------------------------------------------

  // Two-finger camera works everywhere except the webcam source. One-finger
  // pan only in reticle mode (otherwise one finger is the PC mouse).
  const lookOn = current !== "cam";
  const panOn = lookOn && (reticle || looking);
  const startS = useSharedValue({ s: 1, tx: 0, ty: 0, fx: 0, fy: 0, k0: 1, n: 2 });
  const decayLeft = useSharedValue(0);
  const pinching = useSharedValue(false);
  const lastF = useSharedValue({ x: 0, y: 0 });
  const pinch0S = useSharedValue(1);
  const pinchEndAt = useSharedValue(0);
  const panS = useSharedValue({ tx: 0, ty: 0, ox: 0, oy: 0, lx: 0, ly: 0, held: false, mixed: false });
  // Reticle offset from the view centre (px). In reticle mode the finger
  // moves the AIM like a trackpad: the camera follows it, and once the
  // camera hits the monitor edge the + itself walks on toward the edge, so
  // corners are reachable at any zoom.
  const retOn = useSharedValue(false);
  const retX = useSharedValue(0);
  const retY = useSharedValue(0);
  const retRef = useRef({ x: 0, y: 0 });
  const jsRet = useRef((x, y) => {
    retRef.current = { x, y };
  }).current;
  useEffect(() => {
    retOn.value = reticle && lookOn;
    retX.value = 0;
    retY.value = 0;
    retRef.current = { x: 0, y: 0 };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reticle, lookOn]);
  const retStyle = useAnimatedStyle(() => ({ transform: [{ translateX: retX.value }, { translateY: retY.value }] }));

  const lookGesture = useMemo(() => {
    // Release: clamp scale, fling with the finger's velocity inside the edges
    // (rubber band at the rim), then report the resting camera to JS.
    function settle(vx, vy) {
      "worklet";
      const vw = vwS.value;
      const vh = vhS.value;
      const fit = fitCanvas(vw, vh, aspectS.value);
      const c = clampCam({ s: camS.value, tx: camX.value, ty: camY.value }, fit.bw, fit.bh, vw, vh);
      const { mx, my } = maxPan(c.s, fit.bw, fit.bh, vw, vh);
      const cfg = { duration: ZOOM_MS };
      if (Math.abs(c.s - camS.value) > 0.001) camS.value = withTiming(c.s, cfg);
      const inside = Math.abs(camX.value - c.tx) < 0.5 && Math.abs(camY.value - c.ty) < 0.5;
      const fast = Math.hypot(vx, vy) > 250;
      if (inside && fast && (mx > 0 || my > 0)) {
        // Two decays end at different times: report rest after the last one.
        decayLeft.value = 2;
        const done = () => {
          "worklet";
          decayLeft.value -= 1;
          if (decayLeft.value === 0) runOnJS(jsRest)(camS.value, camX.value, camY.value);
        };
        camX.value = withDecay({ velocity: mx > 0 ? vx : 0, clamp: [-mx, mx], rubberBandEffect: true, deceleration: 0.994 }, done);
        camY.value = withDecay({ velocity: my > 0 ? vy : 0, clamp: [-my, my], rubberBandEffect: true, deceleration: 0.994 }, done);
        return;
      }
      camX.value = withTiming(c.tx, cfg);
      camY.value = withTiming(c.ty, cfg, (fin) => {
        "worklet";
        if (fin) runOnJS(jsRest)(c.s, c.tx, c.ty);
      });
    }

    // Pinch. Only two-finger events move the camera: when a finger lifts,
    // Android reports the last event(s) with the focal point snapped to the
    // finger that is still down, which used to shove the view sideways right
    // as the pinch ended. Whenever the finger count changes the gesture is
    // re-anchored at the current camera, so the focal point never jumps.
    const pinchG = Gesture.Pinch()
      .enabled(lookOn)
      .onStart((e) => {
        cancelAnimation(camS);
        cancelAnimation(camX);
        cancelAnimation(camY);
        pinching.value = true;
        pinch0S.value = camS.value;
        lastF.value = { x: e.focalX, y: e.focalY };
        startS.value = { s: camS.value, tx: camX.value, ty: camY.value, fx: e.focalX, fy: e.focalY, k0: e.scale, n: e.numberOfPointers };
      })
      .onUpdate((e) => {
        if (e.numberOfPointers < 2) return;
        // On Android the event for a lifting finger still says 2 pointers,
        // but its focal point has already snapped to the finger left behind.
        // Two fingers cannot move the midpoint that far in one event, so a
        // big jump is a pointer change: re-anchor and do not move.
        const jump = Math.hypot(e.focalX - lastF.value.x, e.focalY - lastF.value.y) > FOCAL_JUMP;
        lastF.value = { x: e.focalX, y: e.focalY };
        if (jump || e.numberOfPointers !== startS.value.n) {
          startS.value = { s: camS.value, tx: camX.value, ty: camY.value, fx: e.focalX, fy: e.focalY, k0: e.scale, n: e.numberOfPointers };
          return;
        }
        const st = startS.value;
        const vw = vwS.value;
        const vh = vhS.value;
        const fit = fitCanvas(vw, vh, aspectS.value);
        const k = e.scale / Math.max(0.0001, st.k0);
        const c = pinchCam(st, { x: st.fx, y: st.fy }, { x: e.focalX, y: e.focalY }, k, vw, vh);
        const { mx, my } = maxPan(c.s, fit.bw, fit.bh, vw, vh);
        camS.value = c.s;
        camX.value = rubber(c.tx, mx, vw);
        camY.value = rubber(c.ty, my, vh);
        const now = Date.now();
        if (now - lastSyncS.value > 80) {
          lastSyncS.value = now;
          runOnJS(jsMove)(camS.value, camX.value, camY.value);
        }
      })
      .onEnd(() => {
        runOnJS(jsPinchEnd)(pinch0S.value, camS.value);
        settle(0, 0);
      })
      .onFinalize(() => {
        pinching.value = false;
        pinchEndAt.value = Date.now();
      });

    // One-finger pan. It stands still while a pinch runs, re-anchors when the
    // pinch hands back to one finger, and never flings out of a pinch (the
    // leftover finger's velocity is not a throw).
    const panG = Gesture.Pan()
      .enabled(panOn)
      .maxPointers(1)
      .minDistance(2)
      .onStart((e) => {
        cancelAnimation(camX);
        cancelAnimation(camY);
        panS.value = { tx: camX.value, ty: camY.value, ox: e.translationX, oy: e.translationY, lx: e.translationX, ly: e.translationY, held: pinching.value, mixed: pinching.value };
        if (!retOn.value && !pinching.value) runOnJS(jsManual)();
      })
      .onUpdate((e) => {
        if (pinching.value || e.numberOfPointers !== 1) {
          panS.value = { ...panS.value, held: true, mixed: true };
          return;
        }
        if (panS.value.held) {
          panS.value = { tx: camX.value, ty: camY.value, ox: e.translationX, oy: e.translationY, lx: e.translationX, ly: e.translationY, held: false, mixed: true };
          return;
        }
        const st = panS.value;
        const vw = vwS.value;
        const vh = vhS.value;
        const fit = fitCanvas(vw, vh, aspectS.value);
        const { mx, my } = maxPan(camS.value, fit.bw, fit.bh, vw, vh);
        if (retOn.value) {
          // Aim mode: finger delta moves the aim. Virtual camera v = t - r;
          // the camera takes what it can, the + takes the rest.
          const dx = e.translationX - st.lx;
          const dy = e.translationY - st.ly;
          panS.value = { ...st, lx: e.translationX, ly: e.translationY };
          const vX = camX.value - retX.value - dx;
          const vY = camY.value - retY.value - dy;
          const tX = Math.max(-mx, Math.min(mx, vX));
          const tY = Math.max(-my, Math.min(my, vY));
          const limX = Math.max(0, vw / 2 - 2);
          const limY = Math.max(0, vh / 2 - 2);
          camX.value = tX;
          camY.value = tY;
          retX.value = Math.max(-limX, Math.min(limX, tX - vX));
          retY.value = Math.max(-limY, Math.min(limY, tY - vY));
          const now = Date.now();
          if (now - lastSyncS.value > 80) {
            lastSyncS.value = now;
            runOnJS(jsRet)(retX.value, retY.value);
            runOnJS(jsMove)(camS.value, camX.value, camY.value);
          }
          return;
        }
        camX.value = rubber(st.tx + e.translationX - st.ox, mx, vw);
        camY.value = rubber(st.ty + e.translationY - st.oy, my, vh);
        const now = Date.now();
        if (now - lastSyncS.value > 80) {
          lastSyncS.value = now;
          runOnJS(jsMove)(camS.value, camX.value, camY.value);
        }
      })
      .onEnd((e) => {
        if (pinching.value) return; // the pinch settles the camera itself
        if (retOn.value) {
          runOnJS(jsRet)(retX.value, retY.value);
          settle(0, 0);
          return;
        }
        const recent = Date.now() - pinchEndAt.value < 250;
        if (panS.value.mixed || recent) settle(0, 0);
        else settle(e.velocityX, e.velocityY);
      });

    // Double-tap zoom in Look / reticle: in Click mode a double tap is a PC
    // double-click (word select).
    const doubleTapG = Gesture.Tap()
      .enabled(panOn)
      .numberOfTaps(2)
      .maxDuration(250)
      .maxDistance(24)
      .onEnd((e, ok) => {
        if (!ok) return;
        const vw = vwS.value;
        const vh = vhS.value;
        const fit = fitCanvas(vw, vh, aspectS.value);
        const cur = { s: camS.value, tx: camX.value, ty: camY.value };
        const target = cur.s < 1.6 ? zoomAt(cur, 2.5 / cur.s, { x: e.x, y: e.y }, vw, vh) : { s: 1, tx: 0, ty: 0 };
        const t = clampCam(target, fit.bw, fit.bh, vw, vh);
        const cfg = { duration: ZOOM_MS };
        camX.value = withTiming(t.tx, cfg);
        camY.value = withTiming(t.ty, cfg);
        camS.value = withTiming(t.s, cfg, (fin) => {
          if (fin) runOnJS(jsRest)(t.s, t.tx, t.ty);
        });
      });

    return Gesture.Simultaneous(pinchG, panG, doubleTapG);
    // Shared values and the JS bridges are stable; only the mode matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lookOn, panOn]);

  // Canvas = whole monitor fitted into the view, moved by the camera.
  const canvasStyle = useAnimatedStyle(() => {
    const fit = fitCanvas(vwS.value, vhS.value, aspectS.value);
    return {
      position: "absolute",
      left: fit.ox,
      top: fit.oy,
      width: fit.bw,
      height: fit.bh,
      transform: [{ translateX: camX.value }, { translateY: camY.value }, { scale: camS.value }],
    };
  });

  // Cursor ring follows the camera on the UI thread (no re-render per frame).
  const ringStyle = useAnimatedStyle(() => {
    if (curX.value < 0 || vwS.value <= 0) return { opacity: 0 };
    const vw = vwS.value;
    const vh = vhS.value;
    const fit = fitCanvas(vw, vh, aspectS.value);
    const p = monitorToView(curX.value, curY.value, { s: camS.value, tx: camX.value, ty: camY.value }, fit, vw, vh);
    const vis = p.x >= -RING && p.x <= vw + RING && p.y >= -RING && p.y <= vh + RING;
    const look = pressLook(pressP.value, pressFlat);
    return { opacity: vis ? 1 : 0, backgroundColor: look.fill, transform: [{ translateX: p.x - RING / 2 }, { translateY: p.y - RING / 2 }, { scale: look.scale }] };
  });

  // Edge arrow: where the off-view cursor is, null while it shows in view,
  // the view is not zoomed, or the cursor is not on this monitor.
  function hintNow() {
    "worklet";
    const vw = vwS.value;
    const vh = vhS.value;
    if (vw <= 0 || camS.value <= 1.02) return null;
    if (!(curX.value >= 0 && curX.value <= 1 && curY.value >= 0 && curY.value <= 1)) return null;
    const fit = fitCanvas(vw, vh, aspectS.value);
    const p = monitorToView(curX.value, curY.value, { s: camS.value, tx: camX.value, ty: camY.value }, fit, vw, vh);
    return cursorHint(p.x, p.y, vw, vh, HINT_INSET, RING / 2);
  }

  useAnimatedReaction(
    () => hintNow() !== null,
    (away, prev) => {
      if (away !== prev) runOnJS(setCursorAway)(away);
    },
  );

  const hintStyle = useAnimatedStyle(() => {
    const h = hintNow();
    if (!h) return { opacity: 0 };
    return { opacity: 1, transform: [{ translateX: h.x - HINT / 2 }, { translateY: h.y - HINT / 2 }] };
  });

  const hintArrowStyle = useAnimatedStyle(() => {
    const h = hintNow();
    return { transform: [{ rotate: `${h ? h.angle : 0}deg` }] };
  });

  const miniDotStyle = useAnimatedStyle(() => {
    const m = miniCursor(curX.value, curY.value, miniWS.value, miniHS.value);
    if (!m) return { opacity: 0 };
    return { opacity: 1, transform: [{ translateX: m.x - MINI_DOT / 2 }, { translateY: m.y - MINI_DOT / 2 }] };
  });

  // Tap on the edge arrow: same zoom, the PC cursor in the middle.
  function goToCursor() {
    const g = geom();
    const c = curRef.current;
    if (!g || !c) return;
    animateCamTo(camFor(camRef.current.s, clamp01(c.x), clamp01(c.y), g.fit, g.vw, g.vh));
  }

  function viewerLocal(e) {
    const t = e.nativeEvent.touches?.[0] || e.nativeEvent;
    if (typeof t.locationX === "number") return { x: t.locationX, y: t.locationY };
    return { x: t.pageX || 0, y: t.pageY || 0 };
  }

  // ---- One finger = PC mouse (raw touches; two fingers = gesture handler) --

  function stopEdgePan() {
    if (edgeTimer.current) {
      clearInterval(edgeTimer.current);
      edgeTimer.current = null;
      const c = camRef.current;
      onCamRest(c.s, c.tx, c.ty);
    }
  }

  // Dragging near the viewer edge while zoomed slides the camera that way,
  // and keeps the PC drag under the (still) finger moving with it.
  function updateEdgePan(st) {
    const g = geom();
    if (!g || camRef.current.s <= 1.01) return stopEdgePan();
    const ex = st.px < EDGE_BAND ? -1 : st.px > g.vw - EDGE_BAND ? 1 : 0;
    const ey = st.py < EDGE_BAND ? -1 : st.py > g.vh - EDGE_BAND ? 1 : 0;
    st.edge = { x: ex, y: ey };
    if (!ex && !ey) return stopEdgePan();
    if (edgeTimer.current) return;
    edgeTimer.current = setInterval(() => {
      const t = vTouch.current;
      const gg = geom();
      if (!t || !t.dragging || !t.edge || !gg) return stopEdgePan();
      const c = camRef.current;
      // Moving the view right = canvas moves left.
      const next = clampCam(
        { s: c.s, tx: c.tx - t.edge.x * EDGE_SPEED, ty: c.ty - t.edge.y * EDGE_SPEED },
        gg.fit.bw,
        gg.fit.bh,
        gg.vw,
        gg.vh,
      );
      if (Math.abs(next.tx - c.tx) < 0.1 && Math.abs(next.ty - c.ty) < 0.1) return;
      applyCamInstant(next);
      requestRegion(true);
      const m = mapToMonitor(t.px, t.py);
      if (m) sendMouse(msg.drag("move", m.x, m.y, clickBtnRef.current));
    }, 16);
  }

  // Centre of the view (reticle) mapped to the monitor.
  function clickAtReticle(btn) {
    const g = geom();
    if (!g) return noteBlocked();
    const r = retRef.current;
    const v = viewToMonitor(g.vw / 2 + r.x, g.vh / 2 + r.y, camRef.current, g.fit, g.vw, g.vh);
    sendMouse(msg.abs(clamp01(v.x), clamp01(v.y), btn || clickBtnRef.current));
    noteTypePoint(clamp01(v.x), clamp01(v.y));
  }

  function noteTypePoint(x, y) {
    typePtRef.current = { x, y };
    // A click from this phone while typing: follow the caret again.
    if (!typingRef.current) return;
    if (!caretFollowRef.current) {
      caretFollowRef.current = true;
      caretHRef.current = null;
      applyCaret(true);
    } else applyCaret(false); // catch up after a drag held the camera still
  }

  // Pixel height of what is being viewed (caret heights are relative to it).
  // "all": the tallest monitor, right for the usual side-by-side layout.
  function viewPxH() {
    const ms = monitors || [];
    if (current === "all") return Math.max(0, ...ms.map((m) => m.h || 0));
    return ms.find((m) => String(m.id) === String(current))?.h || 0;
  }

  function syncCaretLabel() {
    const next = caretFollowRef.current && caretLastRef.current ? "Mengikuti kursor teks" : "Digeser manual";
    setCaretLabel((l) => (l === next ? l : next));
  }

  const onCaretRef = useRef(null);
  onCaretRef.current = (m) => {
    caretLastRef.current = caretTarget(m, viewPxH());
    if (typingRef.current) applyCaret(false);
  };

  // Aim at the caret. No caret -> the camera stays where it is.
  function applyCaret(force) {
    syncCaretLabel();
    if (!caretActiveRef.current || !typingRef.current || !caretPrefRef.current.follow || !caretFollowRef.current || current === "cam") return;
    if (vTouch.current?.dragging || pinching.value) return;
    const t = caretLastRef.current;
    const g = geom();
    if (!t || !g) return;
    if (t.validH && (force || shouldRezoom(caretHRef.current, t.h))) {
      caretHRef.current = t.h;
      caretZoomRef.current = zoomForText(caretPrefRef.current.textPx, t.h, g.fit);
    }
    const c = followCam(camRef.current, t, caretZoomRef.current ?? camRef.current.s, g.fit, g.vw, g.vh);
    if (c) animateCamTo(c);
  }

  // Typing starts: remember the camera at once, before any caret move.
  function saveTypingCam() {
    const g = geom();
    if (g && current !== "cam" && !typeSavedCam.current) typeSavedCam.current = camToNorm(camRef.current, g.fit, g.vw, g.vh);
  }

  function endCaretTyping() {
    caretActiveRef.current = false;
    caretLastRef.current = null;
    caretHRef.current = null;
    caretZoomRef.current = null;
  }

  // Keyboard settled: follow the caret from now on.
  function startCaretTyping() {
    saveTypingCam();
    caretActiveRef.current = true;
    caretFollowRef.current = true;
    caretHRef.current = null;
    caretZoomRef.current = null;
    applyCaret(true);
  }

  function goManual() {
    if (!typingRef.current || !caretFollowRef.current) return;
    caretFollowRef.current = false;
    syncCaretLabel();
  }

  // Pinch while typing sets how big text looks on the phone (kept, and the
  // camera keeps following). A two-finger move without zoom is a pan.
  function onPinchEnd(s0, s1) {
    if (!typingRef.current) return;
    if (Math.abs(s1 - s0) / Math.max(0.01, s0) < 0.05) {
      goManual();
      return;
    }
    if (!caretPrefRef.current.follow) return;
    caretFollowRef.current = true;
    caretZoomRef.current = s1;
    const t = caretLastRef.current;
    const g = geom();
    if (t?.validH && g) {
      setCaretTextPx(textPxFromZoom(s1, t.h, g.fit));
      caretHRef.current = t.h;
    }
    syncCaretLabel();
  }

  function unfocusTyping() {
    const saved = typeSavedCam.current;
    typeSavedCam.current = null;
    const g = geom();
    if (!saved || !g) return;
    animateCamTo(normToCam(saved, g.fit, g.vw, g.vh));
  }

  function onViewerTouchStart(e) {
    if (current === "cam") return;
    // Look: one finger belongs to the camera, never to the PC mouse.
    if (looking && !reticle) {
      vTouch.current = null;
      return;
    }
    const touches = e.nativeEvent.touches || [];
    if (touches.length > 1) {
      // A second finger: this is a pinch, cancel the one-finger action.
      if (vTouch.current) cancelOneFinger(vTouch.current);
      return;
    }
    const p = viewerLocal(e);
    // Double-tap detection for word select: a second quick tap near the last
    // one arms word-drag. Windows selects words on click, down+drag — which is
    // exactly first-tap click + this touch's down+move, so no extra message
    // type is needed. Triple-tap (third quick tap) = line select via 3 clicks.
    const now = Date.now();
    const lt = tapRef.current;
    const doubleTap = lt.t && now - lt.t < 300 && Math.hypot(p.x - lt.x, p.y - lt.y) < 20;
    vTouch.current = { x: p.x, y: p.y, t: now, moved: false, dragging: false, multi: false, doubleTap: Boolean(doubleTap) };
  }

  function cancelOneFinger(st) {
    st.multi = true;
    if (st.dragging) {
      // Rare: the drag had already started. Finish it where it is so the PC
      // button is never left down.
      const m = mapToMonitor(st.px ?? st.x, st.py ?? st.y);
      if (m) sendMouse(msg.drag("end", m.x, m.y, clickBtnRef.current));
      st.dragging = false;
    }
    stopEdgePan();
  }

  function onViewerTouchMove(e) {
    if (current === "cam") return;
    const st = vTouch.current;
    if (!st) return;
    const touches = e.nativeEvent.touches || [];
    if (touches.length > 1) {
      if (!st.multi) cancelOneFinger(st);
      return;
    }
    if (st.multi || reticle) return;
    const p = viewerLocal(e);
    // Text-selection precision: 5px threshold (was 8px — small text drags
    // were misclassified as taps and the selection never started).
    // Hold-button drags own the button: direct viewer drags are ignored while
    // Hold is active so two drag sources never fight over one button.
    if (dragRef.current) return;
    const dist = Math.hypot(p.x - st.x, p.y - st.y);
    if (dist > 5) st.moved = true;
    st.px = p.x;
    st.py = p.y;
    if (st.moved && !st.dragging) {
      if (Date.now() - st.t < DRAG_ARM_MS) return;
      st.dragging = true;
      const m = mapToMonitor(st.x, st.y);
      if (!m) {
        st.dragging = false;
        st.moved = false;
        noteBlocked();
        return;
      }
      sendMouse(msg.drag("start", m.x, m.y, clickBtnRef.current));
    }
    if (st.dragging) {
      const m = mapToMonitor(p.x, p.y);
      if (!m) return;
      sendMouse(msg.drag("move", m.x, m.y, clickBtnRef.current));
      updateEdgePan(st);
    }
  }

  function onViewerTouchEnd(e) {
    if (current === "cam") {
      vTouch.current = null;
      return;
    }
    const st = vTouch.current;
    const touchesLeft = e.nativeEvent.touches?.length || 0;
    if (touchesLeft > 0) return;
    vTouch.current = null;
    lastRef.current = null;
    stopEdgePan();
    if (!st || st.multi) return;
    // While Hold owns the button, viewer taps/drags are suppressed entirely
    // (otherwise a tap would fire an extra click mid-selection).
    if (dragRef.current) return;
    if (reticle) {
      const p = viewerLocal(e);
      const still = Math.hypot((p.x ?? st.x) - st.x, (p.y ?? st.y) - st.y) < 8;
      if (still && Date.now() - st.t < 400) clickAtReticle();
      return;
    }
    if (st.dragging) {
      // End at the RELEASE point (last move), not the start point — ending at
      // start collapsed text selections back to a caret.
      const ex = st.px ?? st.x;
      const ey = st.py ?? st.y;
      const m = mapToMonitor(ex, ey);
      if (m) {
        sendMouse(msg.drag("end", m.x, m.y, clickBtnRef.current));
        noteTypePoint(m.x, m.y);
      }
      try {
        onTapRef.current?.();
      } catch {
        // optional hook must not break gestures
      }
      return;
    }
    if (!st.moved && Date.now() - (st.t || 0) < 600) {
      const m = mapToMonitor(st.x, st.y);
      if (!m) {
        noteBlocked();
        return;
      }
      sendMouse(msg.abs(m.x, m.y, clickBtnRef.current));
      noteTypePoint(m.x, m.y);
      // Record for double/triple-tap: 2nd quick tap = word select
      // (double-click), 3rd = line select. A 2nd tap that moves becomes a
      // word-drag via the doubleTap flag set at touch start.
      tapRef.current = { t: Date.now(), x: st.x, y: st.y };
      try {
        onTapRef.current?.();
      } catch {
        // optional hook must not break gestures
      }
    }
  }

  // ---- PAD control area: Klik buttons + touchpad ----
  // Android sends every pointer of a gesture to the view the first finger hit,
  // so the Klik row and the pad share one set of raw touch handlers on their
  // common parent (styles.controls). padtouch.js gives each touch to whatever
  // its start point hit: the pad (gesture engine) or a Klik button. Rects are
  // in page coordinates (View.measure pageX/pageY), like touch pageX/pageY.
  const evTouches = (list) => Array.from(list || [], (t) => ({ id: t.identifier, x: t.pageX, y: t.pageY }));

  function measurePadRects() {
    for (const k of Object.keys(padEls.current)) {
      const el = padEls.current[k];
      if (!el) {
        padRects.current[k] = null;
        continue;
      }
      try {
        el.measure((x, y, w, h, px, py) => {
          if ([w, h, px, py].every(Number.isFinite)) padRects.current[k] = { x: px, y: py, w, h };
        });
      } catch {
        // keep the last rect
      }
    }
  }

  function stopPadFling() {
    if (padFling.current) {
      clearInterval(padFling.current);
      padFling.current = null;
    }
  }

  function startPadFling(vx, vy) {
    stopPadFling();
    let v = { x: vx, y: vy };
    padFling.current = setInterval(() => {
      sendSwipeScroll(v.x * 16, v.y * 16);
      v = { x: flingStep(v.x), y: flingStep(v.y) };
      if (!v.x && !v.y) stopPadFling();
    }, 16);
  }

  function showPadLabel(text) {
    if (padLabelTimer.current) clearTimeout(padLabelTimer.current);
    padLabelTimer.current = null;
    if (text != null) {
      setPadLabel(text);
      return;
    }
    padLabelTimer.current = setTimeout(() => {
      padLabelTimer.current = null;
      setPadLabel(null);
    }, PAD_LABEL_HIDE_MS);
  }

  function padDispatch(actions) {
    for (const a of actions) {
      if (a.type === "move") send(msg.move(a.dx, a.dy));
      // Direction/speed follow the ⚙ scroll setting (natural by default).
      else if (a.type === "scroll") sendSwipeScroll(a.dx, a.dy);
      else if (a.type === "zoom") send(msg.zoom(a.dy));
      else if (a.type === "fling") startPadFling(a.vx, a.vy);
      else if (a.type === "combo") {
        if (a.hold) padAltHeld.current = true;
        else if (a.release && a.keys.includes("alt")) padAltHeld.current = false;
        send(msg.combo(a.keys, a.hold, a.release));
      }
      else if (a.type === "label") showPadLabel(a.zoom && !agentZooms() ? PAD_ZOOM_OLD_AGENT : a.text);
      // A held Klik button owns the mouse: pad taps must not click through
      // (a click would release it), and a tap-and-drag stays out of its way.
      else if (a.type === "click") {
        if (!dragRef.current) sendMouse(msg.click(a.btn, true, true));
      } else if (a.type === "down") {
        if (!dragRef.current) {
          padEngineDown.current = a.btn;
          sendMouse(msg.click(a.btn, true, false));
        }
      } else if (a.type === "up") {
        if (padEngineDown.current === a.btn) {
          padEngineDown.current = null;
          sendMouse(msg.click(a.btn, false, true));
        }
      }
    }
    // The engine holds a 1-finger tap's click back for a possible double tap /
    // tap-and-drag: one timer fires it when due.
    if (padPollTimer.current) clearTimeout(padPollTimer.current);
    padPollTimer.current = null;
    const due = padEngine.current.due();
    if (due != null) {
      padPollTimer.current = setTimeout(() => {
        padPollTimer.current = null;
        padDispatch(padEngine.current.poll(Date.now()));
      }, Math.max(0, due - Date.now()));
    }
  }

  function onCtlTouchStart(e) {
    const ne = e?.nativeEvent || {};
    const all = evTouches(ne.touches);
    const changed = evTouches(ne.changedTouches || ne.touches).map((t) => t.id);
    const r = padRouter.current.start(all, changed, padRects.current);
    const now = Date.now();
    for (const b of r.release) liftBtn(b);
    if (r.padLifted) padEnd(r.pad, now);
    for (const b of r.press) pressBtn(b);
    if (r.padStart) {
      stopPadFling(); // a pad touch stops the glide
      padDispatch(padEngine.current.start(r.pad, now));
    }
  }

  function onCtlTouchMove(e) {
    const pad = padRouter.current.move(evTouches(e?.nativeEvent?.touches));
    if (pad.length) padDispatch(padEngine.current.move(pad, Date.now()));
  }

  function onCtlTouchEnd(e) {
    const r = padRouter.current.end(evTouches(e?.nativeEvent?.touches));
    for (const b of r.release) liftBtn(b);
    if (r.padLifted) padEnd(r.pad, Date.now());
    if (!e?.nativeEvent?.touches?.length) measurePadRects(); // fresh rects for the next touch
  }

  function padEnd(still, now) {
    padDispatch(padEngine.current.end(still, now));
    if (still.length) return;
    // A tap made while a Klik button is held never clicks (it would release
    // the button): drop the engine's held-back tap now. due() is set only
    // when no pad gesture is live, so cancel() just clears that tap.
    if (dragRef.current && padEngine.current.due() != null) padDispatch(padEngine.current.cancel());
    notePadGesture();
  }

  /** Abort the pad gesture and release anything held (engine drag / Alt, Klik button). */
  function cancelPad() {
    padRouter.current.cancel();
    stopPadFling();
    padDispatch(padEngine.current.cancel());
    releaseHoldSilent();
  }

  function notePadGesture() {
    if (!padHintCount.loaded || padHintCount.n >= PAD_HINT_SHOWS) return;
    padHintCount.n += 1;
    SecureStore.setItemAsync(STORE_PAD_HINT, String(padHintCount.n)).catch(() => {});
    if (padHintCount.n >= PAD_HINT_SHOWS) setPadHint(false);
  }

  // Klik kiri / tengah / kanan work like a laptop's physical touchpad
  // buttons: press = mouse button down on the PC, lift = up. A quick tap is
  // a normal click; held, another finger on the pad drags.
  function pressBtn(btn) {
    // The pad's tap-and-drag already holds this button: nothing to add.
    if (padEngineDown.current === btn) return;
    // A pad tap made before this press still clicks, now, before the button
    // goes down (poll(Infinity) = "it is due").
    if (padEngine.current.due() != null) padDispatch(padEngine.current.poll(Number.POSITIVE_INFINITY));
    if (dragRef.current) releaseHoldSilent();
    dragRef.current = btn;
    setPressedBtn(btn);
    sendMouse(msg.click(btn, true, false));
    holdTimer.current = setTimeout(() => {
      holdTimer.current = null;
      if (dragRef.current === btn) setHeldBtn(btn);
    }, HOLD_SHOW_MS);
  }

  function liftBtn(btn) {
    if (dragRef.current !== btn) return; // already released (blur, reconnect, ...) or never pressed
    releaseHoldSilent();
  }

  /** A Klik button: a plain View driven by the control-area touch router
   * (onCtlTouch*). TalkBack/VoiceOver "activate" sends a full click. */
  function klikBtn(btn, name, corner, icon) {
    const held = heldBtn === btn;
    return (
      <View
        ref={padElRef[btn]}
        collapsable={false}
        onLayout={measurePadRects}
        style={[styles.btn, corner, btn === "middle" && styles.btnMid, pressedBtn === btn && styles.btnPressed, held && styles.btnHeld]}
        accessible
        accessibilityRole="button"
        accessibilityLabel={name}
        accessibilityActions={A11Y_ACTIVATE}
        onAccessibilityAction={(e) => {
          if (e.nativeEvent.actionName === "activate") sendMouse(msg.click(btn, true, true));
        }}
      >
        {icon ? (
          <MaterialCommunityIcons name={icon} size={20} color={held ? COLORS.onFill : COLORS.text} />
        ) : (
          <Text cap={CAP.control} style={[styles.btnText, held && styles.btnTextHeld]} numberOfLines={1}>
            {held ? t("Ditahan") : name}
          </Text>
        )}
      </View>
    );
  }

  function releaseHoldSilent() {
    // Best-effort UP so the PC never thinks a button is stuck DOWN after
    // tab blur / unmount / reconnect / click-button switch. Releases a held
    // Klik button; the pad's tap-and-drag is released by the engine's cancel().
    const btn = dragRef.current;
    if (holdTimer.current) clearTimeout(holdTimer.current);
    holdTimer.current = null;
    setHeldBtn(null);
    setPressedBtn(null);
    if (btn) {
      dragRef.current = false;
      try {
        sendMouse(msg.click(btn, false, true));
      } catch {
        // teardown is best-effort
      }
    }
  }

  // Zoom slider: RELATIVE drag on a log scale. Touching never jumps the
  // zoom; sliding up one full track = 1x -> MAX_ZOOM. Zooms around the view
  // centre, live. A light buzz when passing 1x / 2x / 4x / 8x, and a gentle
  // snap onto a tick when released close to it.
  function zoomFromLog(l, n, g) {
    const z = Math.pow(2, Math.max(0, Math.min(LOG_MAX, l)));
    applyCamInstant(camFor(z, n.cx, n.cy, g.fit, g.vw, g.vh), true);
    requestRegion(true);
  }

  function heatSlider(on) {
    if (sliderHotTimer.current) clearTimeout(sliderHotTimer.current);
    sliderHotTimer.current = null;
    if (on) setSliderHot(true);
    else sliderHotTimer.current = setTimeout(() => setSliderHot(false), 2500);
  }

  // Ruler (A2): the scale slides under a fixed centre needle. Dragging the
  // finger left brings bigger zoom to the needle (RULER_UNIT px per 2x).
  // A short tap without sliding jumps to the 1x/2x/4x/8x mark nearest to
  // where it landed.
  function onSliderStart(e) {
    const t = e.nativeEvent.touches?.[0];
    const g = geom();
    if (!t || !g) return;
    heatSlider(true);
    const l0 = Math.log2(Math.max(1, camRef.current.s || 1));
    sliderDrag.current = {
      x0: t.pageX,
      lx: e.nativeEvent.locationX,
      at: Date.now(),
      moved: false,
      l0,
      n: camToNorm(camRef.current, g.fit, g.vw, g.vh),
    };
  }

  function onSliderMove(e) {
    const t = e.nativeEvent.touches?.[0];
    const st = sliderDrag.current;
    const g = geom();
    if (!t || !st || !g) return;
    if (!st.moved && Math.abs(t.pageX - st.x0) < 6) return; // still a tap
    st.moved = true;
    const l = Math.max(0, Math.min(LOG_MAX, st.l0 + (st.x0 - t.pageX) / RULER_UNIT));
    // Buzz when crossing an integer power of two (a tick).
    const prev = st.lastL ?? st.l0;
    if (Math.floor(prev + 1e-6) !== Math.floor(l + 1e-6) || (l === 0 && prev > 0) || (l === LOG_MAX && prev < LOG_MAX)) {
      try {
        Vibration.vibrate(8);
      } catch {
        // haptics optional
      }
    }
    st.lastL = l;
    zoomFromLog(l, st.n, g);
  }

  function onSliderEnd() {
    const st = sliderDrag.current;
    sliderDrag.current = null;
    heatSlider(false);
    const g = geom();
    if (st && g && !st.moved && Date.now() - st.at < 350 && typeof st.lx === "number") {
      // Tap: jump to the nearest power-of-two mark under the finger.
      const target = Math.max(0, Math.min(Math.floor(LOG_MAX), Math.round(st.l0 + (st.lx - RULER_W / 2) / RULER_UNIT)));
      try {
        Vibration.vibrate(8);
      } catch {
        // haptics optional
      }
      animateCamTo(camFor(Math.pow(2, target), st.n.cx, st.n.cy, g.fit, g.vw, g.vh));
      return;
    }
    if (st && g && typeof st.lastL === "number") {
      const near = Math.round(st.lastL);
      if (Math.abs(st.lastL - near) < 0.12) {
        animateCamTo(camFor(Math.pow(2, near), st.n.cx, st.n.cy, g.fit, g.vw, g.vh));
        return;
      }
    }
    const c = camRef.current;
    onCamRest(c.s, c.tx, c.ty);
  }

  // Minimap: tap or drag to put that point of the monitor in the centre.
  function onMiniTouch(e, end) {
    const g = geom();
    const t = e.nativeEvent.touches?.[0] || e.nativeEvent;
    const { w, h } = miniRef.current;
    if (!g || !w || !h || typeof t.locationX !== "number") return;
    heatSlider(true);
    const cx = clamp01(t.locationX / w);
    const cy = clamp01(t.locationY / h);
    applyCamInstant(camFor(camRef.current.s, cx, cy, g.fit, g.vw, g.vh), !end);
    requestRegion(true);
    if (end) {
      heatSlider(false);
      const c = camRef.current;
      onCamRest(c.s, c.tx, c.ty);
    }
  }

  function toggleFull() {
    setFull((v) => !v);
  }

  // Fullscreen: hide the tab bar + status bar and turn landscape; restore on
  // exit. PAD / TYPE / WIN are all portrait tabs.
  const fullMounted = useRef(false);
  useEffect(() => {
    // First run = mount: the tab's own focus lock already decided.
    if (!fullMounted.current) {
      fullMounted.current = true;
      return;
    }
    // The tabs layout hides the tab bar while full.
    setSel({ full });
    applyOrientation(full ? "landscape" : "portrait");
  }, [full]);
  useEffect(() => () => setSel({ full: false }), []);

  function onFrame(f) {
    // Dropped frames still carry fresh cursor/size metadata, but they were
    // NOT displayed: skip the byte meters so "real fps" means displayed
    // frames (honest).
    if (f?.w && f?.h) {
      frameSize.current = { w: f.w, h: f.h };
      // All / Cam have no single monitor size: derive the shape from frames.
      const real = (monitors || []).some(
        (mm) => current !== "all" && current !== "cam" && String(mm.id) === String(current) && mm.w && mm.h,
      );
      if (!real) {
        const c = snapCrop(f.crop);
        setAspect(f.w / Math.max(0.001, c.w) / (f.h / Math.max(0.001, c.h)));
      }
    }
    if (typeof f?.cx === "number") feedCursor(f.cx, f.cy);
    lastFrameAt.current = Date.now();
    if (stalled) setStalled(false);
    if (f?._dropped) return;
    trackFrameBytes(f?.jpeg?.length);
    // Sharp = the newest shown frame is the region we last asked for.
    const want = lastSentCrop || { x: 0, y: 0, w: 1, h: 1 };
    let got = null;
    try {
      got = snapCrop(f?.crop);
    } catch {
      got = null;
    }
    const ok = !!got && Math.abs(got.x - want.x) < 0.003 && Math.abs(got.y - want.y) < 0.003 &&
      Math.abs(got.w - want.w) < 0.003 && Math.abs(got.h - want.h) < 0.003;
    if (ok !== sharpRef.current) {
      sharpRef.current = ok;
      setSharp(ok);
    }
  }

  // H.264 (beta): access-unit metadata keeps cursor, stall watchdog and
  // meters alive exactly like JPEG frames do.
  function onVideoPacket(p) {
    if (p.w && p.h) frameSize.current = { w: p.w, h: p.h };
    if (typeof p.cx === "number") feedCursor(p.cx, p.cy);
    lastFrameAt.current = Date.now();
    if (stalled) setStalled(false);
    trackFrameBytes(p.bytes);
    if (!sharpRef.current) {
      sharpRef.current = true;
      setSharp(true);
    }
  }

  // Back on JPEG: ask for the region around the current view again.
  function onVideoActive(on) {
    if (!on) requestRegion(false);
  }

  // Stable identities for the memoized stream layers; each call reaches the
  // newest closure (fresh monitors/current/stalled) through the ref.
  const streamCbs = useRef(null);
  streamCbs.current = { onFrame, onVideoPacket, onVideoActive };
  const stableOnFrame = useCallback((f) => streamCbs.current.onFrame(f), []);
  const stableOnPacket = useCallback((p) => streamCbs.current.onVideoPacket(p), []);
  const stableOnActive = useCallback((on) => streamCbs.current.onVideoActive(on), []);

  const [sheetOpen, setSheetOpen] = useState(false);

  // Gesture hint: shown as a small overlay for a few seconds after the mode
  // or click button changes, instead of a text line that pushed the viewer.
  const hintText = reticle
    ? t("Geser untuk memindahkan bidikan, ketuk untuk klik")
    : looking
      ? t("Geser untuk melihat, cubit untuk zoom")
      : t("Ketuk untuk klik, geser untuk menyeret");
  const [hintOn, setHintOn] = useState(false);
  // Brief chip when the clipboard just synced (clipsync.js).
  const clipNotice = useClipSync().notice;
  useEffect(() => {
    if (!takeHint()) return undefined;
    setHintOn(true);
    const t = setTimeout(() => setHintOn(false), 3500);
    return () => clearTimeout(t);
  }, [reticle, clickBtn, looking]);
  // Minimap / badge / slider read the JS camera mirror (~10 Hz while moving).
  const g0 = geom();
  const vis = g0 ? visibleRect(camRef.current, g0.fit, g0.vw, g0.vh) : { x: 0, y: 0, w: 1, h: 1 };
  const effZoom = camRef.current.s || 1;
  // Ruler tape follows the live zoom on the UI thread (pinch included, no
  // React render per move); only the value bubble waits for the next render.
  const tapeStyle = useAnimatedStyle(() => {
    const z = camS.value > 1 ? camS.value : 1;
    const l = Math.min(LOG_MAX, Math.log2(z));
    return { transform: [{ translateX: RULER_W / 2 - l * RULER_UNIT }] };
  });
  const zoomed = effZoom > 1.02;
  const camTools = current !== "cam";
  const rulerOn = camTools && (zoomOpen || sliderHot);
  // Zoomed with the ruler folded: the level stays readable on a small pill.
  const pillOn = camTools && zoomed && !rulerOn;
  // Jendela opens in the control area under the viewer, not over the stream.
  const thumbsOn = thumbs && current !== "cam";
  const winStream = useWindowStream({
    win,
    current,
    onMonitor: (id) => onPick(id),
    fitTo: (r) => {
      const g = geom();
      if (g) animateCamTo(camForRect(r, g.fit, g.vw, g.vh));
    },
    reset: resetCrop,
  });
  function pickMonitorChip(id) {
    // Choosing a screen by hand leaves single-window mode.
    if (getSel().win) setSel({ win: null });
    onPick(id);
  }
  const miniAspect = monitorAspect() || 16 / 9;
  const MINI_W = full ? 120 : 104;
  const miniH = Math.round(Math.max(36, Math.min(90, MINI_W / miniAspect)));
  // Messages and tools in the top-left corner start right of the minimap.
  const topLeft = EDGE + (camTools && zoomed ? MINI_W + 8 : 0);
  const controlsOpen = !fold || thumbsOn;
  const foldH = foldHeight(controlH);
  const foldAnim = useFold({ open: controlsOpen, height: foldH, onSettled: () => setTimeout(measurePadRects, 60) });
  function setControlsOpen(open) {
    setMoreOpen(false);
    setClickMenuOpen(false);
    setSel(open ? { fold: false } : { fold: true, thumbs: false });
  }
  const rows = padRows(controlH);
  const heldName = heldBtn ? t(MOUSE_BTNS.find((b) => b.id === heldBtn).label) : "";
  const heldLatched = useLatched(heldName || null);
  const thumb = zoomed ? getLastFullFrame(current) : null;

  return (
    // skipEntering: on mount (tab switch) the chrome just appears; entering
    // fades only play when it comes back later (e.g. leaving typing mode).
    <LayoutAnimationConfig skipEntering>
    <View style={styles.root}>
      {full && <StatusBar hidden />}
      {!full && !typing && (
        <ViewerHeader onOpen={() => setSheetOpen(true)} monitors={monitors} current={current} onPick={pickMonitorChip} />
      )}
      <View style={[styles.viewerBox, typing && kbPad > 0 && { minHeight: 0, marginBottom: kbPad }]}>
        <GestureDetector gesture={lookGesture}>
        <View
          ref={wrapRef}
          style={styles.viewerWrap}
          collapsable={false}
          onLayout={(e) => {
            const { width, height } = e.nativeEvent.layout;
            const prev = viewSize.current;
            viewSize.current = { w: width, h: height };
            vwS.value = width;
            vhS.value = height;
            measureOrigin();
            // Keep the same monitor point centred when the view resizes
            // (soft keyboard, rotation), clamped to the new edges.
            const a = monitorAspect();
            if (typingRef.current && caretActiveRef.current && caretFollowRef.current && caretLastRef.current && prev.w && (prev.w !== width || prev.h !== height)) {
              // Keyboard just resized the view: re-aim at the caret.
              applyCaret(true);
            } else if (a && prev.w && prev.h && (prev.w !== width || prev.h !== height)) {
              const n = camToNorm(camRef.current, fitCanvas(prev.w, prev.h, a), prev.w, prev.h);
              applyCamInstant(normToCam(n, fitCanvas(width, height, a), width, height));
            } else if (!prev.w) {
              adoptSharedCam();
            }
            // Throttled: the handle resizes the view on every frame.
            bumpTick(false);
          }}
          onTouchStart={onViewerTouchStart}
          onTouchMove={onViewerTouchMove}
          onTouchEnd={onViewerTouchEnd}
        >
          {/* Camera canvas: whole monitor, frames placed at their own crop. */}
          <Reanimated.View style={canvasStyle} pointerEvents="none">
            <ScreenView style={styles.canvasFill} onFrame={stableOnFrame} monKey={current} placed resolveCrop={snapCrop} />
            <VideoLayer enabled={current !== "cam"} onPacket={stableOnPacket} onActive={stableOnActive} />
          </Reanimated.View>
          {!!cur && (
            <Reanimated.View
              pointerEvents="none"
              style={[styles.ring, ptr?.local && styles.ringLocal, ptr?.shape === "none" && styles.ringHidden, ringStyle]}
            >
              <RingEdge />
              {!!pointerIcon(ptr?.shape) && (
                <MaterialCommunityIcons name={pointerIcon(ptr?.shape)} size={14} color={COLORS.text} style={styles.ringIcon} />
              )}
            </Reanimated.View>
          )}
        </View>
        </GestureDetector>
        {/* Look controls sit beside (not inside) the gesture view so a drag on
            the slider or a tap on a button never pans the camera. */}
          {pillOn && (
            <PressScale
              onPress={() => setZoomOpen(true)}
              style={styles.zoomPill}
              accessibilityLabel={t("Zoom {n} kali, ketuk untuk mengatur", { n: effZoom.toFixed(1) })}
            >
              <Text cap={CAP.dense} style={styles.zoomPillText}>{effZoom.toFixed(1)}x</Text>
            </PressScale>
          )}
          {rulerOn && (
            <View style={[styles.rulerWrap]} pointerEvents="box-none">
              <View style={styles.rulerValue} pointerEvents="none">
                <Text cap={CAP.dense} style={styles.rulerValueText}>{effZoom.toFixed(1)}x</Text>
              </View>
              <Block
                style={styles.ruler}
                onTouchStart={onSliderStart}
                onTouchMove={onSliderMove}
                onTouchEnd={onSliderEnd}
                onTouchCancel={onSliderEnd}
                accessibilityLabel={t("Zoom {n} kali, geser untuk mengubah", { n: effZoom.toFixed(1) })}
              >
                <Reanimated.View pointerEvents="none" style={[styles.tape, tapeStyle]}>
                  {RULER_TICKS.map((i) => (
                    <View key={i} style={[styles.rTick, i % RULER_PER_UNIT === 0 && styles.rTickBig, { left: i * RULER_STEP }]} />
                  ))}
                  {ZOOM_TICKS.map((z) => (
                    <Text key={z} cap={1} style={[styles.rLabel, { left: Math.log2(z) * RULER_UNIT - 12 }]}>
                      {z}x
                    </Text>
                  ))}
                </Reanimated.View>
                <View pointerEvents="none" style={styles.needle} />
              </Block>
            </View>
          )}
          {/* Clean viewer (B): only the zoom ruler sits at the bottom; the
              minimap is a small corner card while zoomed; L/R/M lives in
              the toolbar's Klik ▾ menu; Jendela opens in the control area. */}
          {camTools && zoomed && (
                  <Block
                    style={[styles.minimap, { width: MINI_W, height: miniH }]}
                    onLayout={(e) => {
                      miniRef.current = { w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height };
                      miniWS.value = Math.max(0, e.nativeEvent.layout.width - 2);
                      miniHS.value = Math.max(0, e.nativeEvent.layout.height - 2);
                    }}
                    onTouchStart={(e) => onMiniTouch(e, false)}
                    onTouchMove={(e) => onMiniTouch(e, false)}
                    onTouchEnd={(e) => onMiniTouch(e, true)}
                  >
                    {!!thumb && (
                      <Image source={{ uri: thumb }} style={StyleSheet.absoluteFill} resizeMode="stretch" fadeDuration={0} pointerEvents="none" />
                    )}
                    <View
                      pointerEvents="none"
                      style={[
                        styles.viewport,
                        {
                          left: `${(vis.x * 100).toFixed(1)}%`,
                          top: `${(vis.y * 100).toFixed(1)}%`,
                          width: `${(vis.w * 100).toFixed(1)}%`,
                          height: `${(vis.h * 100).toFixed(1)}%`,
                        },
                      ]}
                    />
                    <Reanimated.View pointerEvents="none" style={[styles.miniDot, miniDotStyle]} />
                  </Block>
          )}
          {camTools && zoomed && cursorAway && (
            <Reanimated.View style={[styles.hintWrap, hintStyle]} pointerEvents="box-none">
              <Block>
                <Pressable onPress={goToCursor} style={styles.hintBtn} hitSlop={8} accessibilityRole="button" accessibilityLabel={t("Ke kursor PC")}>
                  <Reanimated.View style={hintArrowStyle}>
                    <MaterialCommunityIcons name="arrow-right" size={18} color={COLORS.text} />
                  </Reanimated.View>
                </Pressable>
              </Block>
            </Reanimated.View>
          )}
          {camTools && reticle && (
            <View style={[styles.lookBar, { bottom: rulerOn ? RULER_SPACE : 0 }]} pointerEvents="box-none">
              <Block style={styles.aimWrap}>
                <PressScale onPress={() => clickAtReticle()} style={styles.aimBtn}>
                  <Text cap={CAP.control} style={styles.aimText}>{t("Klik")}</Text>
                </PressScale>
              </Block>
            </View>
          )}
          {camTools && reticle && (
            <Reanimated.View pointerEvents="none" style={[styles.reticle, retStyle]}>
              <View style={[styles.retLine, { width: 2, height: 18, top: 0, left: 19 }]} />
              <View style={[styles.retLine, { width: 2, height: 18, bottom: 0, left: 19 }]} />
              <View style={[styles.retLine, { height: 2, width: 18, left: 0, top: 19 }]} />
              <View style={[styles.retLine, { height: 2, width: 18, right: 0, top: 19 }]} />
              <View style={styles.retDot} />
            </Reanimated.View>
          )}
          {!connected && <Reanimated.View entering={FadeIn.duration(MOTION.moveMs)} exiting={FadeOut.duration(MOTION.closeMs)} style={styles.offline} pointerEvents="none" />}
          {full && (
            <Block style={[styles.fullTools, { left: topLeft }]}>
              <PressScale onPress={toggleFull} style={styles.fullBtn} accessibilityLabel={t("Keluar dari layar penuh")}>
                <MaterialCommunityIcons name="fullscreen-exit" size={24} color={COLORS.text} />
              </PressScale>
              <PressScale onPress={() => setSheetOpen(true)} style={styles.fullBtn} accessibilityLabel={t("Koneksi dan pengaturan stream")}>
                <MaterialCommunityIcons name="cog-outline" size={24} color={COLORS.text} />
              </PressScale>
            </Block>
          )}
        <View style={[styles.overlayTop, { left: topLeft }, full && styles.belowFullTools]} pointerEvents="none" accessibilityLiveRegion="polite">
          {hintOn && !sheetOpen && (
            <Reanimated.View entering={FadeIn.duration(MOTION.moveMs)} exiting={FadeOut.duration(MOTION.closeMs)} style={styles.chip}>
              <Text cap={CAP.control} style={styles.chipText}>{hintText}</Text>
            </Reanimated.View>
          )}
          {!!clipNotice && (
            <Reanimated.View entering={FadeIn.duration(MOTION.moveMs)} exiting={FadeOut.duration(MOTION.closeMs)} style={styles.chip}>
              <MaterialCommunityIcons name="clipboard-check-outline" size={16} color={COLORS.text} />
              <Text cap={CAP.control} style={styles.chipText}>{clipNotice.dir === "in" ? t("Salinan dari PC masuk ke HP") : t("Salinan dari HP masuk ke PC")}</Text>
            </Reanimated.View>
          )}
          {stalled && connected && (
            <Reanimated.View entering={FadeIn.duration(MOTION.moveMs)} exiting={FadeOut.duration(MOTION.closeMs)} style={styles.chip}>
              <MaterialCommunityIcons name="alert-outline" size={16} color={COLORS.warn} />
              <Text cap={CAP.control} style={styles.chipText}>{t("Gambar berhenti. Mencoba lagi")}</Text>
            </Reanimated.View>
          )}
          {camTools && zoomed && detailLate && !stalled && connected && (
            <Reanimated.View entering={FadeIn.duration(MOTION.moveMs)} exiting={FadeOut.duration(MOTION.closeMs)} style={styles.chip}>
              <Text cap={CAP.control} style={styles.chipText}>{t("Memuat detail")}</Text>
            </Reanimated.View>
          )}
          {tapBlocked && !stalled && (
            <View style={styles.chip}>
              <Text cap={CAP.control} style={styles.chipText}>{t("Menunggu info layar, coba lagi sebentar")}</Text>
            </View>
          )}
          {camError && (
            <View style={styles.chip}>
              <MaterialCommunityIcons name="alert-outline" size={16} color={COLORS.warn} />
              <Text cap={CAP.control} style={styles.chipText}>{t("Kamera PC tidak bisa dipakai")}</Text>
            </View>
          )}
        </View>
        {typing && caretPref.follow && current !== "cam" && (
          <View style={[styles.chip, styles.caretBadge]} pointerEvents="none">
            <Text cap={CAP.control} style={styles.chipText}>{t(caretLabel)}</Text>
          </View>
        )}
        {!!ptr?.local && current !== "cam" && (
          <View style={[styles.chip, styles.localChip]} pointerEvents="none">
            <MaterialCommunityIcons name="mouse" size={16} color={COLORS.warn} />
            <Text cap={CAP.control} style={styles.chipText}>{t("Mouse PC sedang dipakai")}</Text>
          </View>
        )}
        {!!win && current !== "cam" && (
          <Block style={[styles.winWrap, { left: topLeft }, full && styles.belowFullTools]}>
            <WindowBar
              win={win}
              onRefit={() => {
                send(msg.winAct(win.id, "focus"));
                if (!win.min) winStream.fitTo(win);
                else winStream.refresh();
              }}
              onExit={winStream.exit}
            />
          </Block>
        )}
        {!sheetOpen && !full && current !== "cam" && (
          <Block style={[styles.lagWrap, !!win && styles.lagBelowWin, { left: topLeft }]} pointerEvents="box-none">
            <LagBanner />
          </Block>
        )}
        {/* Scroll rail on the right edge: always there, no menu trip. */}
        {current !== "cam" && <EdgeRail style={{ bottom: pillOn ? 56 : 8 }} />}
        {overlay}
        {!full && <TransferPanel style={styles.transferWrap} />}
        {(moreOpen || clickMenuOpen) && (
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={() => {
              setMoreOpen(false);
              setClickMenuOpen(false);
            }}
            accessibilityRole="button"
            accessibilityLabel={t("Tutup menu")}
          />
        )}
        <MotionView visible={moreOpen && !typing} kind="pop" origin="bottom right" style={styles.morePop}>
          <Block>
            <Menu
              onClose={() => setMoreOpen(false)}
              items={[
                {
                  id: "file",
                  icon: "file-upload-outline",
                  label: t("Kirim file ke PC"),
                  note: t("Masuk ke folder Downloads"),
                  onPress: () => {
                    pickAndSend().catch((err) => showMessage({ title: t("Kirim file ke PC"), body: t(String(err?.message || err)) }));
                  },
                },
                camTools && { id: "aim", icon: "crosshairs", label: t("Bidik presisi"), on: reticle, onPress: () => setReticle((v) => !v) },
                touchpad && { id: "gestures", icon: "gesture-tap", label: t("Panduan gestur"), onPress: () => setGuideOpen(true) },
              ]}
            />
          </Block>
        </MotionView>
        <MotionView visible={clickMenuOpen && !looking && !typing} kind="pop" origin="bottom left" style={styles.clickPop}>
          <Block>
            <Menu
              title={t("Ketuk di layar sama dengan")}
              onClose={() => setClickMenuOpen(false)}
              items={MOUSE_BTNS.map((b) => ({ id: b.id, icon: b.icon, label: t(b.label), on: clickBtn === b.id, onPress: () => setSel({ clickBtn: b.id }) }))}
            />
          </Block>
        </MotionView>
        <GestureGuide visible={guideOpen} onClose={() => setGuideOpen(false)} />
      </View>
      {!full && !typing && <ViewerHandle fold={foldAnim} open={controlsOpen} height={foldH} onChange={setControlsOpen} />}
      {!full && !typing && (
        <Toolbar
          looking={looking}
          clickBtn={clickBtn}
          onLook={() => {
            setClickMenuOpen(false);
            setSel({ mode: "Look" });
          }}
          onClick={() => setSel({ mode: "Click" })}
          onClickMenu={() => {
            setMoreOpen(false);
            setClickMenuOpen((v) => !v);
          }}
          tools={[
            // One Zoom / Pas layar toggle: at Fit it opens/closes the zoom
            // slider; once zoomed (or in single-window mode) it fits back.
            camTools &&
              (zoomed || win
                ? {
                    id: "zoom",
                    icon: "fit-to-screen-outline",
                    label: t("Pas"),
                    on: true,
                    onPress: () => {
                      setZoomOpen(false);
                      if (win) winStream.exit();
                      else resetCrop();
                    },
                  }
                : { id: "zoom", icon: "magnify-plus-outline", label: t("Zoom"), on: zoomOpen, onPress: () => setZoomOpen((v) => !v) }),
            camTools && { id: "win", icon: "application-outline", label: t("Jendela"), on: thumbs || !!win, onPress: () => setSel({ thumbs: !thumbs }) },
            camTools && { id: "full", icon: "fullscreen", label: t("Penuh"), onPress: toggleFull },
            {
              id: "more",
              icon: "dots-horizontal",
              label: t("Lainnya"),
              menu: true,
              // Lit while a tool from the menu is active, so it is never "lost".
              on: moreOpen || reticle,
              onPress: () => {
                setClickMenuOpen(false);
                setMoreOpen((v) => !v);
              },
            },
          ]}
        />
      )}
      {!full && !typing && (
      <FoldArea fold={foldAnim} open={controlsOpen} height={foldH}>
      <View
        style={[styles.controls, { height: controlH }]}
        onLayout={measurePadRects}
        onTouchStart={onCtlTouchStart}
        onTouchMove={onCtlTouchMove}
        onTouchEnd={onCtlTouchEnd}
        onTouchCancel={cancelPad}
      >
      {thumbsOn ? (
        // Jendela (B): the window list takes the control area, the stream stays clear.
        <WindowThumbBar
          activeId={win?.id ?? null}
          onClose={() => setSel({ thumbs: false })}
          onFocus={(w) => {
            // In single-window mode the camera follows the new window too.
            if (win) winStream.pickWindow(w);
            else send(msg.winAct(w.id, "focus"));
          }}
          onStream={(w) => {
            winStream.pickWindow(w);
            setSel({ thumbs: false });
          }}
        />
      ) : (
      <>
      {touchpad && (
        <View ref={padElRef.pad} collapsable={false} onLayout={measurePadRects} style={[styles.pad, { height: rows.surface }]}>
          {heldName ? (
            <View pointerEvents="none" style={styles.padTexts} accessibilityLiveRegion="polite">
              <Text cap={CAP.control} style={styles.padText}>{t("Menyeret")}</Text>
              <Text cap={CAP.control} style={styles.padSub}>{t("Lepas {button} untuk selesai", { button: heldLatched })}</Text>
            </View>
          ) : (
            padHint && (
              <View pointerEvents="none" style={styles.padTexts}>
                <Text cap={CAP.control} style={styles.padText}>{t("Geser untuk menggerakkan kursor")}</Text>
                <Text cap={CAP.control} style={styles.padSub}>{t("2 jari menggulir, cubit untuk zoom")}</Text>
              </View>
            )
          )}
          <View pointerEvents="none" style={styles.padLabelWrap}>
            <MotionView visible={!!padLabel && !heldName} kind="fade" style={styles.padLabel} pointerEvents="none">
              <Text cap={CAP.control} style={styles.padLabelText} numberOfLines={1}>
                {t(padLabelText)}
              </Text>
            </MotionView>
          </View>
        </View>
      )}
      {actions && (
        <View style={[styles.btnRow, { height: rows.button }]}>
          {klikBtn("left", t("Klik kiri"), styles.btnLeft)}
          {klikBtn("middle", t("Klik tengah"), null, "mouse-outline")}
          {klikBtn("right", t("Klik kanan"), styles.btnRight)}
        </View>
      )}
      {children}
      </>
      )}
      </View>
      </FoldArea>
      )}
      <StreamSheet visible={sheetOpen} onClose={() => setSheetOpen(false)} />
    </View>
    </LayoutAnimationConfig>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  // Messages over the stream: one look for all of them, status shown by an icon.
  chip: { alignSelf: "flex-start", maxWidth: "100%", flexDirection: "row", alignItems: "center", gap: 8, minHeight: 32, backgroundColor: COLORS.card, borderRadius: 12, paddingVertical: 6, paddingHorizontal: 12 },
  chipText: { color: COLORS.text, fontSize: 14, fontWeight: "500", flexShrink: 1 },
  overlayTop: { position: "absolute", right: RAIL_ROOM, top: EDGE, gap: 4 },
  belowFullTools: { top: EDGE + 52 },
  localChip: { position: "absolute", left: EDGE, bottom: EDGE },
  caretBadge: { position: "absolute", top: EDGE, right: EDGE },
  winWrap: { position: "absolute", right: RAIL_ROOM, top: EDGE },
  lagWrap: { position: "absolute", right: RAIL_ROOM, top: EDGE },
  lagBelowWin: { top: EDGE + 56 },
  transferWrap: { position: "absolute", left: EDGE, right: EDGE, top: EDGE },
  morePop: { position: "absolute", right: SIDE, bottom: 8 },
  clickPop: { position: "absolute", left: SIDE, bottom: 8 },
  fullTools: { position: "absolute", top: EDGE, flexDirection: "row", gap: 8 },
  fullBtn: { width: 44, height: 44, borderRadius: 12, backgroundColor: "rgba(24,24,27,0.9)", alignItems: "center", justifyContent: "center" },
  offline: { position: "absolute", left: 0, right: 0, top: 0, bottom: 0, backgroundColor: "rgba(0,0,0,0.6)" },
  viewerBox: { flex: 1, minHeight: 80, position: "relative" },
  viewerWrap: { flex: 1, overflow: "hidden", backgroundColor: "#000" },
  canvasFill: { width: "100%", height: "100%" },
  ring: {
    position: "absolute",
    left: 0,
    top: 0,
    width: RING,
    height: RING,
    borderRadius: RING / 2,
    borderWidth: 2,
    borderColor: COLORS.text,
    backgroundColor: "transparent",
    alignItems: "center",
    justifyContent: "center",
  },
  ringLocal: { borderColor: COLORS.warn },
  ringHidden: { borderStyle: "dashed", borderColor: "rgba(250,250,250,0.45)" },
  ringIcon: { textShadowColor: "#000", textShadowRadius: 3 },
  zoomPill: { position: "absolute", right: EDGE, bottom: EDGE, minWidth: 60, height: 36, paddingHorizontal: 12, borderRadius: 12, backgroundColor: COLORS.card, alignItems: "center", justifyContent: "center" },
  zoomPillText: { color: COLORS.text, fontSize: 14, fontWeight: "600", fontVariant: ["tabular-nums"] },
  lookBar: { position: "absolute", left: 0, right: 0, bottom: 0, padding: EDGE },
  rulerWrap: { position: "absolute", left: 0, right: 0, bottom: 8, alignItems: "center", gap: 6 },
  rulerValue: { height: 28, paddingHorizontal: 12, borderRadius: 8, backgroundColor: COLORS.card, alignItems: "center", justifyContent: "center" },
  rulerValueText: { color: COLORS.text, fontSize: 14, fontWeight: "600", fontVariant: ["tabular-nums"] },
  ruler: { width: RULER_W, height: 48, borderRadius: 16, backgroundColor: COLORS.card, overflow: "hidden" },
  tape: { position: "absolute", left: 0, top: 0, bottom: 0, width: RULER_UNIT * LOG_MAX + 2 },
  rTick: { position: "absolute", top: 13, width: 2, height: 9, marginLeft: -1, borderRadius: 1, backgroundColor: COLORS.dim },
  rTickBig: { top: 6, height: 16, backgroundColor: COLORS.muted },
  rLabel: { position: "absolute", top: 26, width: 24, textAlign: "center", color: COLORS.muted, fontSize: 12, fontWeight: "500" },
  needle: { position: "absolute", left: RULER_W / 2 - 1.5, top: 4, height: 22, width: 3, borderRadius: 2, backgroundColor: COLORS.fill },
  aimWrap: { alignSelf: "flex-start" },
  aimBtn: { minWidth: 72, minHeight: 44, backgroundColor: COLORS.fill, borderRadius: 12, paddingHorizontal: 16, alignItems: "center", justifyContent: "center" },
  aimText: { color: COLORS.onFill, fontWeight: "700", fontSize: 14 },
  reticle: { position: "absolute", left: "50%", top: "50%", width: 40, height: 40, marginLeft: -20, marginTop: -20 },
  retLine: { position: "absolute", backgroundColor: COLORS.text, borderRadius: 1, shadowColor: "#000", shadowOpacity: 0.8, shadowRadius: 2, elevation: 2 },
  retDot: { position: "absolute", left: 17, top: 17, width: 6, height: 6, borderRadius: 3, backgroundColor: COLORS.danger },
  minimap: { position: "absolute", left: EDGE, top: EDGE, backgroundColor: COLORS.card, borderRadius: 8, borderWidth: 1, borderColor: COLORS.dim, overflow: "hidden" },
  miniDot: {
    position: "absolute",
    left: 0,
    top: 0,
    width: MINI_DOT,
    height: MINI_DOT,
    borderRadius: MINI_DOT / 2,
    backgroundColor: COLORS.text,
    borderWidth: 2,
    borderColor: COLORS.bg,
  },
  viewport: { position: "absolute", borderWidth: 2, borderColor: COLORS.text, backgroundColor: "rgba(250,250,250,0.18)" },
  hintWrap: { position: "absolute", left: 0, top: 0, width: HINT, height: HINT },
  hintBtn: { width: HINT, height: HINT, borderRadius: HINT / 2, backgroundColor: COLORS.card, alignItems: "center", justifyContent: "center" },
  controls: { marginTop: CONTROL_TOP, paddingHorizontal: SIDE, gap: GAP, overflow: "hidden" },
  pad: { overflow: "hidden", alignItems: "center", justifyContent: "center", backgroundColor: COLORS.card, borderTopLeftRadius: 16, borderTopRightRadius: 16, borderBottomLeftRadius: 4, borderBottomRightRadius: 4 },
  padTexts: { alignItems: "center", gap: 4, paddingHorizontal: 16 },
  padText: { color: COLORS.text, fontSize: 14, textAlign: "center" },
  padSub: { color: COLORS.muted, fontSize: 14, textAlign: "center" },
  padLabelWrap: { position: "absolute", top: 12, left: 0, right: 0, alignItems: "center" },
  padLabel: { height: 32, borderRadius: 12, paddingHorizontal: 12, alignItems: "center", justifyContent: "center", backgroundColor: COLORS.chip },
  padLabelText: { color: COLORS.text, fontSize: 14, fontWeight: "500" },
  // The buttons sit 2 px under the pad, like on a laptop.
  btnRow: { flexDirection: "row", gap: 2, marginTop: 2 - GAP },
  btn: { flex: 1, borderRadius: 4, backgroundColor: COLORS.chip, alignItems: "center", justifyContent: "center" },
  btnLeft: { borderBottomLeftRadius: 16 },
  btnRight: { borderBottomRightRadius: 16 },
  btnMid: { flexGrow: 0, flexBasis: 58 },
  btnText: { color: COLORS.text, fontWeight: "500", fontSize: 14 },
  // Under a finger (a quick tap too); "Ditahan" (btnHeld) takes over after HOLD_SHOW_MS. Fill only:
  // a scale would skew the hit rects measurePadRects() reads when the last finger lifts.
  btnPressed: { backgroundColor: COLORS.hi },
  btnHeld: { backgroundColor: COLORS.fill },
  btnTextHeld: { color: COLORS.onFill, fontWeight: "600" },
});
