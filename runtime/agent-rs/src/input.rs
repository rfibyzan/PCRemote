//! Mouse and keyboard through SendInput.
use crate::js::{Lock, clamp, num, num0, now_ms, round, text, truthy};
use crate::plan::{force_unicode, plan_char, zoom_wheel, Rect};
use serde_json::Value;
use std::{sync::{Mutex, atomic::{AtomicU64, Ordering::Relaxed}}, time::{Duration, Instant}};
use windows::Win32::{
    Foundation::{HWND, POINT},
    System::Threading::{AttachThreadInput, GetCurrentThreadId},
    UI::{Input::KeyboardAndMouse::*, WindowsAndMessaging::*},
};

pub struct Key {
    pub vk: u16,
    pub scan: u16,
    pub flags: u32,
    /// Shell shortcuts need a moment before the release.
    pub shell: bool,
}

const EXT: u32 = KEYEVENTF_EXTENDEDKEY.0;
const UP: u32 = KEYEVENTF_KEYUP.0;
const SCAN: u32 = KEYEVENTF_SCANCODE.0;

fn vk_of(key: &str) -> Option<u16> {
    if let [c] = key.as_bytes() {
        let vk = match c {
            b'a'..=b'z' => c.to_ascii_uppercase().into(),
            b'0'..=b'9' => (*c).into(),
            b'-' => 0xbd,
            b'=' => 0xbb,
            b',' => 0xbc,
            b'.' => 0xbe,
            b'/' => 0xbf,
            b';' => 0xba,
            b'\'' => 0xde,
            b'[' => 0xdb,
            b']' => 0xdd,
            b'\\' => 0xdc,
            b'`' => 0xc0,
            _ => return None,
        };
        return Some(vk);
    }
    if let Some(n) = key.strip_prefix('f').and_then(|n| n.parse::<u16>().ok()).filter(|n| (1..=12).contains(n) && !key.starts_with("f0")) {
        return Some(0x6f + n);
    }
    if let Some([d @ b'0'..=b'9']) = key.strip_prefix("num").map(str::as_bytes) {
        return Some(0x60 + u16::from(d - b'0'));
    }
    Some(match key {
        "backspace" => 0x08,
        "tab" => 0x09,
        "enter" | "return" => 0x0d,
        "shift" => 0x10,
        "ctrl" | "control" => 0x11,
        "alt" | "menu" => 0x12,
        "pause" => 0x13,
        "caps" => 0x14,
        "esc" | "escape" => 0x1b,
        "space" => 0x20,
        "pageup" | "pgup" => 0x21,
        "pagedown" | "pgdn" => 0x22,
        "end" => 0x23,
        "home" => 0x24,
        "left" => 0x25,
        "up" => 0x26,
        "right" => 0x27,
        "down" => 0x28,
        "printscreen" => 0x2c,
        "insert" | "ins" => 0x2d,
        "delete" | "del" => 0x2e,
        "win" | "windows" | "start" | "cmd" | "meta" | "lwin" => 0x5b,
        "rwin" => 0x5c,
        "apps" => 0x5d,
        "nummul" => 0x6a,
        "numadd" => 0x6b,
        "numsub" => 0x6d,
        "numdec" => 0x6e,
        "numdiv" => 0x6f,
        "numlock" => 0x90,
        "scrolllock" => 0x91,
        "lshift" => 0xa0,
        "rshift" => 0xa1,
        "lctrl" => 0xa2,
        "rctrl" => 0xa3,
        "lalt" => 0xa4,
        "ralt" => 0xa5,
        "volmute" => 0xad,
        "voldown" => 0xae,
        "volup" => 0xaf,
        "next" => 0xb0,
        "prev" => 0xb1,
        "stop" => 0xb3,
        "play" => 0xb4,
        _ => return None,
    })
}

fn is_extended(vk: u16) -> bool {
    matches!(vk, 0x21..=0x28 | 0x2c..=0x2e | 0x5b..=0x5d | 0x6f | 0x90 | 0xa3 | 0xa5)
}

/// Keys sent as virtual keys, with the scancode only going along: Num Lock and Pause
/// share 0x45, a numpad digit's scancode means Home, End, ... while Num Lock is off,
/// and MapVirtualKey has no scancode for Pause.
fn vk_scan(vk: u16) -> Option<u16> {
    const NUMPAD: [u16; 10] = [0x52, 0x4f, 0x50, 0x51, 0x4b, 0x4c, 0x4d, 0x47, 0x48, 0x49];
    Some(match vk {
        0x2c | 0x6a => 0x37,
        0x13 | 0x90 => 0x45,
        0x91 => 0x46,
        0x6f => 0x35,
        0x6d => 0x4a,
        0x6b => 0x4e,
        0x6e => 0x53,
        0x60..=0x69 => NUMPAD[usize::from(vk - 0x60)],
        _ => return None,
    })
}

fn scan_of(vk: u16) -> u16 {
    unsafe { MapVirtualKeyW(vk.into(), MAPVK_VK_TO_VSC) as u16 }
}

pub fn describe(name: &str) -> Option<Key> {
    let key = name.to_lowercase();
    let vk = vk_of(&key)?;
    let ext = if is_extended(vk) { EXT } else { 0 };
    let (scan, flags) = match vk_scan(vk) {
        Some(s) => (s, ext),
        None => (match scan_of(vk) { 0 => vk, s => s }, SCAN | ext),
    };
    let shell = matches!(&*key, "win" | "windows" | "start" | "lwin" | "rwin" | "alt" | "tab");
    Some(Key { vk, scan, flags, shell })
}

/// Pixel under a 0..1 position on a monitor (None = the main screen).
pub fn monitor_point(mon: Option<Rect>, nx: f64, ny: f64) -> (i32, i32) {
    let Some(m) = mon else {
        let (w, h) = main_size();
        let at = |n: f64, size: i32| clamp(round(n * f64::from(size - 1)), 0.0, f64::from(size - 1)) as i32;
        return (at(nx, w), at(ny, h));
    };
    let at = |n: f64, from: i32, size: i32| round(f64::from(from) + n * f64::from((size - 1).max(1))) as i32;
    (at(nx, m.left, m.w()), at(ny, m.top, m.h()))
}

fn main_size() -> (i32, i32) {
    let or = |v: i32, d: i32| if v == 0 { d } else { v };
    unsafe { (or(GetSystemMetrics(SM_CXSCREEN), 1920), or(GetSystemMetrics(SM_CYSCREEN), 1080)) }
}

// ---- SendInput

static LAST_INJECT: AtomicU64 = AtomicU64::new(0);
static LAST_POS: Mutex<Option<(i32, i32)>> = Mutex::new(None);

/// When the agent last injected input: tells the phone's moves from the PC's own mouse.
pub fn last_inject() -> f64 {
    LAST_INJECT.load(Relaxed) as f64
}

fn touch_clock() {
    LAST_INJECT.store(now_ms() as u64, Relaxed);
}

fn send(items: &[INPUT]) {
    // Small batches, so a long text does not block other input.
    for part in items.chunks(24) {
        touch_clock();
        unsafe { SendInput(part, size_of::<INPUT>() as i32) };
    }
}

fn mouse(dx: i32, dy: i32, data: i32, flags: MOUSE_EVENT_FLAGS) -> INPUT {
    INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 { mi: MOUSEINPUT { dx, dy, mouseData: data as u32, dwFlags: flags, time: 0, dwExtraInfo: 0 } },
    }
}

fn key(vk: u16, scan: u16, flags: u32) -> INPUT {
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: VIRTUAL_KEY(vk), wScan: scan, dwFlags: KEYBD_EVENT_FLAGS(flags), time: 0, dwExtraInfo: 0 } },
    }
}

impl Key {
    fn input(&self, down: bool) -> INPUT {
        key(self.vk, self.scan, self.flags | if down { 0 } else { UP })
    }
    fn press(&self, down: bool) {
        send(&[self.input(down)]);
    }
}

async fn wait(ms: u64) {
    tokio::time::sleep(Duration::from_millis(ms)).await;
}

pub fn cursor_pos() -> (i32, i32) {
    let mut p = POINT::default();
    let _ = unsafe { GetCursorPos(&mut p) };
    (p.x, p.y)
}

fn pin(x: i32, y: i32) {
    touch_clock();
    let _ = unsafe { SetCursorPos(x, y) };
    *LAST_POS.lck() = Some((x, y));
}

pub fn set_cursor(x: i32, y: i32) {
    let m = |i| unsafe { GetSystemMetrics(i) };
    let (w, h) = main_size();
    let (vx, vy) = (m(SM_XVIRTUALSCREEN), m(SM_YVIRTUALSCREEN));
    let vw = match m(SM_CXVIRTUALSCREEN) { 0 => w, v => v };
    let vh = match m(SM_CYVIRTUALSCREEN) { 0 => h, v => v };
    let abs = |v: i32, from: i32, size: i32| round(f64::from(v - from) * 65535.0 / f64::from((size - 1).max(1))) as i32;
    send(&[mouse(abs(x, vx, vw), abs(y, vy, vh), 0, MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK | MOUSEEVENTF_MOVE_NOCOALESCE)]);
    pin(x, y);
}

pub fn move_by(dx: f64, dy: f64) {
    let r = |v: f64| if v.is_finite() { round(v) as i32 } else { 0 };
    let (x, y) = (r(dx), r(dy));
    if x == 0 && y == 0 {
        return;
    }
    send(&[mouse(x, y, 0, MOUSEEVENTF_MOVE | MOUSEEVENTF_MOVE_NOCOALESCE)]);
    if let Some(p) = &mut *LAST_POS.lck() {
        *p = (p.0 + x, p.1 + y);
    }
}

pub fn move_to(mon: Option<Rect>, nx: f64, ny: f64) {
    let (x, y) = monitor_point(mon, nx, ny);
    set_cursor(x, y);
}

pub fn click(button: &str, down: bool, up: bool) {
    let (d, u, data) = match &*button.to_lowercase() {
        "x1" | "back" | "side1" => (MOUSEEVENTF_XDOWN, MOUSEEVENTF_XUP, 1),
        "x2" | "forward" | "side2" => (MOUSEEVENTF_XDOWN, MOUSEEVENTF_XUP, 2),
        "right" => (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP, 0),
        "middle" => (MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP, 0),
        _ => (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP, 0),
    };
    let mut p = vec![];
    if down {
        p.push(mouse(0, 0, data, d));
    }
    if up {
        p.push(mouse(0, 0, data, u));
    }
    send(&p);
}

fn wheel(amount: f64, flags: MOUSE_EVENT_FLAGS) {
    let n = round(amount) as i32;
    if n != 0 {
        send(&[mouse(0, 0, n, flags)]);
    }
}

pub fn scroll(dy: f64) {
    wheel(dy, MOUSEEVENTF_WHEEL);
}

pub fn scroll_h(dx: f64) {
    wheel(dx, MOUSEEVENTF_HWHEEL);
}

pub fn zoom(dy: f64) {
    let n = zoom_wheel(dy);
    if let (true, Some(ctrl)) = (n != 0, describe("ctrl")) {
        send(&[ctrl.input(true), mouse(0, 0, n, MOUSEEVENTF_WHEEL), ctrl.input(false)]);
    }
}

/// Brings a window forward. Windows only lets the foreground thread do that, so the
/// input queues are joined for a moment.
pub fn raise(root: HWND, restore: bool) {
    unsafe {
        let me = GetCurrentThreadId();
        let thread = |h: HWND| if h.is_invalid() { 0 } else { GetWindowThreadProcessId(h, None) };
        let others: Vec<u32> = [thread(GetForegroundWindow()), thread(root)].into_iter().filter(|t| *t != 0 && *t != me).collect();
        for t in &others {
            let _ = AttachThreadInput(me, *t, true);
        }
        if restore {
            let _ = ShowWindow(root, SW_RESTORE);
        }
        let _ = BringWindowToTop(root);
        let _ = SetForegroundWindow(root);
        for t in &others {
            let _ = AttachThreadInput(me, *t, false);
        }
    }
}

fn focus_window_at(x: i32, y: i32) {
    static LAST: Mutex<Option<Instant>> = Mutex::new(None);
    {
        let mut last = LAST.lck();
        if last.is_some_and(|t| t.elapsed() < Duration::from_millis(250)) {
            return;
        }
        *last = Some(Instant::now());
    }
    unsafe {
        let _ = AllowSetForegroundWindow(ASFW_ANY);
        let hwnd = WindowFromPoint(POINT { x, y });
        if hwnd.is_invalid() {
            return;
        }
        let root = match GetAncestor(hwnd, GA_ROOT) {
            r if r.is_invalid() => hwnd,
            r => r,
        };
        raise(root, IsIconic(root).as_bool());
    }
}

fn env_ms(name: &str, default: u64) -> u64 {
    std::env::var(name).ok().and_then(|v| v.parse().ok()).unwrap_or(default)
}

// Games such as Roblox read the cursor once per rendered frame: when move and button
// come inside one frame (33 ms at 30 fps), the click lands where the cursor was before.
// So a tap moves first, waits two frames, then holds for at least one. Roblox also
// ignores a pure absolute jump until a relative move arrives, hence the 1 px nudge.
fn settle_ms() -> u64 {
    env_ms("PCREMOTE_TAP_SETTLE_MS", 70)
}

async fn move_for_click((x, y): (i32, i32)) {
    set_cursor(x, y);
    focus_window_at(x, y);
    wait(8).await;
    let f = MOUSEEVENTF_MOVE | MOUSEEVENTF_MOVE_NOCOALESCE;
    send(&[mouse(1, 0, 0, f), mouse(-1, 0, 0, f)]);
    pin(x, y);
    wait(settle_ms()).await;
}

pub async fn tap(mon: Option<Rect>, nx: f64, ny: f64, button: &str) {
    move_for_click(monitor_point(mon, nx, ny)).await;
    click(button, true, false);
    wait(env_ms("PCREMOTE_TAP_HOLD_MS", 50)).await;
    click(button, false, true);
}

pub async fn begin_drag(mon: Option<Rect>, nx: f64, ny: f64, button: &str) {
    move_for_click(monitor_point(mon, nx, ny)).await;
    click(button, true, false);
}

/// Relative moves for games, then pinned to the finger's pixel: Windows pointer
/// acceleration would let a long selection drift away.
pub fn move_drag(mon: Option<Rect>, nx: f64, ny: f64) {
    let (x, y) = monitor_point(mon, nx, ny);
    let last = *LAST_POS.lck();
    match last {
        None => set_cursor(x, y),
        Some((lx, ly)) => {
            move_by((x - lx).into(), (y - ly).into());
            pin(x, y);
        }
    }
}

pub async fn end_drag(mon: Option<Rect>, nx: f64, ny: f64, button: &str) {
    move_drag(mon, nx, ny);
    wait(settle_ms()).await;
    click(button, false, true);
}

pub fn key_up(name: &str) {
    if let Some(k) = describe(name) {
        k.press(false);
    }
}

pub async fn key_tap(name: &str) {
    if let Some(k) = describe(name) {
        k.press(true);
        if k.shell {
            wait(50).await;
        }
        k.press(false);
    }
}

pub async fn combo(keys: &Value, hold: bool, release: bool) {
    let plan: Vec<Key> = keys.as_array().into_iter().flatten().filter_map(|k| describe(&text(k))).collect();
    let Some((last, mods)) = plan.split_last() else { return };
    let up_all = || plan.iter().rev().for_each(|k| k.press(false));
    if release {
        up_all();
    } else if hold {
        mods.iter().for_each(|k| k.press(true));
        wait(40).await;
        last.press(true);
        wait(50).await;
        last.press(false);
    } else {
        plan.iter().for_each(|k| k.press(true));
        wait(if plan.iter().any(|k| k.shell) { 60 } else { 20 }).await;
        up_all();
    }
}

fn unicode(units: &[u16], out: &mut Vec<INPUT>) {
    for u in units {
        out.push(key(0, *u, KEYEVENTF_UNICODE.0));
        out.push(key(0, *u, KEYEVENTF_UNICODE.0 | UP));
    }
}

/// Plain Unicode text.
pub fn type_text(s: &str) {
    let mut out = vec![];
    for c in s.chars() {
        match describe("enter") {
            Some(e) if c == '\n' => out.extend([key(0, e.scan, e.flags), key(0, e.scan, e.flags | UP)]),
            _ => unicode(c.encode_utf16(&mut [0; 2]), &mut out),
        }
    }
    send(&out);
}

/// Text as real key presses on the PC's layout, so games and hotkeys see it.
/// What the layout cannot make (emoji, accents, AltGr) goes as Unicode.
pub fn type_keys(s: &str) {
    let caps = unsafe { GetKeyState(0x14) } & 1 == 1;
    let user_shift = unsafe { GetAsyncKeyState(0x10) } < 0;
    let Some(shift) = describe("shift") else { return };
    let mut out = vec![];
    for c in s.chars() {
        if let Some(k) = match c { '\n' => describe("enter"), '\t' => describe("tab"), _ => None } {
            out.extend([k.input(true), k.input(false)]);
            continue;
        }
        let mut units = [0; 2];
        let units = c.encode_utf16(&mut units);
        let plan = if force_unicode(c) { None } else { plan_char(c, unsafe { VkKeyScanW(units[0]) }.into(), caps) };
        let Some((vk, needs_shift)) = plan else {
            unicode(units, &mut out);
            continue;
        };
        // A Shift the user already holds stays theirs.
        let add = needs_shift && !user_shift;
        let flags = SCAN | if is_extended(vk) { EXT } else { 0 };
        if add {
            out.push(shift.input(true));
        }
        out.extend([key(vk, scan_of(vk), flags), key(vk, scan_of(vk), flags | UP)]);
        if add {
            out.push(shift.input(false));
        }
    }
    send(&out);
}

/// Media keys carry the E0 scancode of a real media keyboard: the low byte alone
/// types letters, and 0xB4 without a scancode opens the mail program.
pub async fn media(action: &str) {
    let (vk, scan) = match &*action.to_lowercase() {
        "play" | "pause" => (0xb4, 0x22),
        "next" => (0xb0, 0x19),
        "prev" => (0xb1, 0x10),
        "stop" => (0xb3, 0x24),
        "mute" => (0xad, 0x20),
        "volup" => (0xaf, 0x30),
        "voldown" => (0xae, 0x2e),
        _ => return key_tap(action).await,
    };
    send(&[key(vk, scan, EXT | SCAN)]);
    send(&[key(vk, scan, EXT | SCAN | UP)]);
}

pub fn screen_size() -> Value {
    let m = |i| unsafe { GetSystemMetrics(i) };
    let (w, h) = main_size();
    let or = |v: i32, d: i32| if v == 0 { d } else { v };
    serde_json::json!({
        "w": w, "h": h, "vx": m(SM_XVIRTUALSCREEN), "vy": m(SM_YVIRTUALSCREEN),
        "vw": or(m(SM_CXVIRTUALSCREEN), w), "vh": or(m(SM_CYVIRTUALSCREEN), h),
    })
}

// ---- messages from the phone

/// These run one after another per phone; everything else may overlap.
pub fn is_ordered(t: &str) -> bool {
    matches!(t, "move" | "click" | "scroll" | "zoom" | "abs" | "drag" | "key" | "combo" | "text" | "media")
}

/// `mon` = the monitor this phone looks at.
pub async fn on_message(m: &Value, mon: Option<Rect>) {
    let (x, y) = (num0(&m["x"]), num0(&m["y"]));
    let btn = Some(text(&m["btn"])).filter(|b| !b.is_empty()).unwrap_or_else(|| "left".into());
    match m["t"].as_str().unwrap_or("") {
        "move" => move_by(num(&m["dx"]), num(&m["dy"])),
        "click" => click(&btn, m["down"] != false, m["up"] != false),
        "scroll" => {
            scroll_h(num0(&m["dx"]));
            scroll(num0(&m["dy"]));
        }
        "zoom" => zoom(num(&m["dy"])),
        "abs" if truthy(&m["click"]) => tap(mon, x, y, &text(&m["click"])).await,
        "abs" => move_to(mon, x, y),
        "drag" => match m["phase"].as_str().unwrap_or("") {
            "start" => begin_drag(mon, x, y, &btn).await,
            "move" => move_drag(mon, x, y),
            "end" => end_drag(mon, x, y, &btn).await,
            _ => {}
        },
        // Hold = down only, release = up only. A release is never a tap: that typed
        // the key again when the finger went up.
        "key" => {
            let name = text(&m["key"]);
            if m["up"] == true {
                key_up(&name);
            } else if m["down"] == true {
                if let Some(k) = describe(&name) {
                    k.press(true);
                }
            } else {
                key_tap(&name).await;
            }
        }
        "combo" => combo(&m["keys"], truthy(&m["hold"]), truthy(&m["release"])).await,
        "text" if truthy(&m["k"]) => type_keys(&text(&m["s"])),
        "text" => type_text(&text(&m["s"])),
        "media" => media(&text(&m["a"])).await,
        _ => {}
    }
}

/// Let go of what a phone that left still held.
pub async fn release(held: crate::plan::Held) {
    combo(&held.keys.into(), false, true).await;
    for b in held.buttons {
        click(&b, false, true);
    }
}
