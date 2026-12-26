//! Other programs' windows, their thumbnails and caret, the clipboard, opening things.
use crate::js::{Lock, cut, now_ms, num0, round, text};
use crate::plan::{exe_name, listable, place_window, Caret, Rect};
use crate::screen::{monitors, Canvas};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use serde_json::{json, Map, Value};
use std::{collections::HashMap, ffi::c_void, sync::Mutex, time::Duration};
use windows::{
    core::{w, BOOL, HSTRING, PCWSTR, PWSTR},
    Win32::{
        Foundation::*,
        Graphics::{Dwm::*, Gdi::{ClientToScreen, MonitorFromWindow, MONITOR_DEFAULTTONEAREST}},
        Storage::Xps::{PrintWindow, PRINT_WINDOW_FLAGS},
        System::{DataExchange::*, Memory::*, Shutdown::LockWorkStation, Threading::*},
        UI::{HiDpi::*, Shell::ShellExecuteW, WindowsAndMessaging::*},
    },
};

fn handle(id: &Value) -> Option<HWND> {
    let h = HWND(num0(id) as isize as *mut c_void);
    (!h.is_invalid() && unsafe { IsWindow(Some(h)) }.as_bool()).then_some(h)
}

fn dwm<T: Default>(h: HWND, attr: DWMWINDOWATTRIBUTE) -> Option<T> {
    let mut v = T::default();
    unsafe { DwmGetWindowAttribute(h, attr, (&raw mut v).cast(), size_of::<T>() as u32) }.ok().map(|()| v)
}

/// Without the invisible resize border Windows adds.
fn frame(h: HWND) -> RECT {
    dwm(h, DWMWA_EXTENDED_FRAME_BOUNDS).unwrap_or_else(|| outer(h))
}

fn outer(h: HWND) -> RECT {
    let mut r = RECT::default();
    let _ = unsafe { GetWindowRect(h, &mut r) };
    r
}

fn pid_of(h: HWND) -> u32 {
    let mut pid = 0;
    unsafe { GetWindowThreadProcessId(h, Some(&mut pid)) };
    pid
}

fn process_name(pid: u32) -> String {
    let read = || -> Option<String> {
        let mut buf = [0u16; 520];
        let mut n = buf.len() as u32;
        unsafe {
            let p = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
            let ok = QueryFullProcessImageNameW(p, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut n);
            let _ = CloseHandle(p);
            ok.ok()?;
        }
        Some(exe_name(&String::from_utf16_lossy(&buf[..n as usize])))
    };
    read().unwrap_or_default()
}

/// App windows, top one first: { id, title, exe, min, max, mon, x, y, w, h }.
pub fn windows() -> Vec<Value> {
    unsafe extern "system" fn each(h: HWND, out: LPARAM) -> BOOL {
        let out = &mut *(out.0 as *mut Vec<HWND>);
        out.push(h);
        true.into()
    }
    let mut all: Vec<HWND> = vec![];
    let _ = unsafe { EnumWindows(Some(each), LPARAM(&raw mut all as isize)) };
    let mons: Vec<(usize, Rect)> = monitors().iter().enumerate().map(|(i, m)| (i, m.rect)).collect();
    all.into_iter().filter_map(|h| describe(h, &mons)).take(60).collect()
}

fn describe(h: HWND, mons: &[(usize, Rect)]) -> Option<Value> {
    if !unsafe { IsWindowVisible(h) }.as_bool() {
        return None;
    }
    let mut buf = [0u16; 256];
    let n = unsafe { GetWindowTextW(h, &mut buf) }.max(0) as usize;
    let title = String::from_utf16_lossy(&buf[..n]);
    let tool = unsafe { GetWindowLongPtrW(h, GWL_EXSTYLE) } as u32 & WS_EX_TOOLWINDOW.0 != 0;
    let cloaked = dwm::<u32>(h, DWMWA_CLOAKED).unwrap_or(0) != 0;
    let min = unsafe { IsIconic(h) }.as_bool();
    let r = Rect::from(frame(h));
    let (w, hgt) = if min { (999, 999) } else { (r.w(), r.h()) };
    let pid = pid_of(h);
    if !listable(true, &title, tool, cloaked, w, hgt) || pid == std::process::id() {
        return None;
    }
    let max = unsafe { IsZoomed(h) }.as_bool();
    let mut v = json!({ "id": h.0 as isize, "title": cut(&title, 120), "exe": process_name(pid), "min": min, "max": max, "mon": null });
    if !min {
        let p = place_window(&r, mons)?;
        v["mon"] = p.mon.into();
        for (k, n) in [("x", p.x), ("y", p.y), ("w", p.w), ("h", p.h)] {
            v[k] = crate::js::jnum(n);
        }
    }
    Some(v)
}

/// focus | min | max | close; None = no such action, Some(false) = window gone.
pub fn window_action(id: &Value, action: &str) -> Option<bool> {
    if !matches!(action, "focus" | "min" | "max" | "close") {
        return None;
    }
    let Some(h) = handle(id) else { return Some(false) };
    unsafe {
        match action {
            "min" => drop(ShowWindow(h, SW_MINIMIZE)),
            "close" => drop(PostMessageW(Some(h), WM_CLOSE, WPARAM(0), LPARAM(0))),
            _ => {
                if action == "max" {
                    let _ = ShowWindow(h, if IsZoomed(h).as_bool() { SW_RESTORE } else { SW_MAXIMIZE });
                }
                crate::input::raise(h, IsIconic(h).as_bool());
            }
        }
    }
    Some(true)
}

// ---- thumbnails

/// PrintWindow draws a window even when others cover it.
fn draw_thumb(h: HWND) -> Result<String, String> {
    let o = outer(h);
    let (w, hgt) = (o.right - o.left, o.bottom - o.top);
    if !(8..=4096).contains(&w) || !(8..=4096).contains(&hgt) {
        return Err("PrintWindow gagal".into());
    }
    let c = Canvas::new(w, hgt)?;
    const PW_RENDERFULLCONTENT: PRINT_WINDOW_FLAGS = PRINT_WINDOW_FLAGS(2);
    if !unsafe { PrintWindow(h, c.dc, PW_RENDERFULLCONTENT) }.as_bool() {
        return Err("PrintWindow gagal".into());
    }
    let mut px = vec![];
    c.read(&mut px)?;
    let f = frame(h);
    let mut area = crate::picture::Area { left: (f.left - o.left).max(0), top: (f.top - o.top).max(0), w: 0, h: 0 };
    area.w = (w - area.left).min(f.right - f.left);
    area.h = (hgt - area.top).min(f.bottom - f.top);
    if area.w <= 8 || area.h <= 8 {
        area = crate::picture::Area { left: 0, top: 0, w, h: hgt };
    }
    let (small, w, h) = crate::picture::shrink(&px, w as usize * 4, area, 192);
    Ok(B64.encode(crate::picture::jpeg(&small, w, h, 55.0, false)?))
}

/// { thumbs: { id: base64 JPEG }, err? } for the first 12 windows. Minimized ones have
/// no picture. `err` only when every window failed.
pub fn thumbs(list: &[Value]) -> Value {
    static CACHE: Mutex<Option<HashMap<isize, (f64, Option<String>)>>> = Mutex::new(None);
    let mut cache = CACHE.lck();
    let cache = cache.get_or_insert_default();
    let now = now_ms();
    cache.retain(|_, v| now - v.0 < 1800.0);
    let (mut out, mut err) = (Map::new(), String::new());
    for w in list.iter().take(12).filter(|w| w["min"] != true) {
        let Some(h) = handle(&w["id"]) else { continue };
        let pic = cache.entry(h.0 as isize).or_insert_with(|| (now, draw_thumb(h).map_err(|e| err = e).ok()));
        if let Some(p) = &pic.1 {
            out.insert(text(&w["id"]), p.clone().into());
        }
    }
    let mut v = json!({ "t": "winThumbs", "thumbs": out });
    if v["thumbs"].as_object().is_some_and(Map::is_empty) && !err.is_empty() {
        v["err"] = err.into();
    }
    v
}

// ---- caret

/// Text cursor of classic Windows edits (Notepad, dialogs), in screen pixels.
pub fn win32_caret() -> Option<Caret> {
    unsafe {
        let thread = GetWindowThreadProcessId(GetForegroundWindow(), None);
        if thread == 0 {
            return None;
        }
        let mut g = GUITHREADINFO { cbSize: size_of::<GUITHREADINFO>() as u32, ..Default::default() };
        GetGUIThreadInfo(thread, &mut g).ok()?;
        let r = Rect::from(g.rcCaret);
        if g.hwndCaret.is_invalid() || r.h() <= 0 {
            return None;
        }
        let mut o = POINT::default();
        if !ClientToScreen(g.hwndCaret, &mut o).as_bool() {
            return None;
        }
        // rcCaret is in the window's own units; we count real pixels.
        let (win, mut dx, mut dy) = (GetDpiForWindow(g.hwndCaret), 0, 0);
        let mon = MonitorFromWindow(g.hwndCaret, MONITOR_DEFAULTTONEAREST);
        let known = win != 0 && GetDpiForMonitor(mon, MDT_EFFECTIVE_DPI, &mut dx, &mut dy).is_ok() && dx != 0;
        let k = if known { f64::from(dx) / f64::from(win) } else { 1.0 };
        let px = |v: i32| f64::from(v) * k;
        Some(Caret {
            x: round(f64::from(o.x) + px(r.left)),
            y: round(f64::from(o.y) + px(r.top)),
            w: round(px(r.w())).max(1.0),
            h: round(px(r.h())),
        })
    }
}

// ---- clipboard

const CF_UNICODETEXT: u32 = 13;

struct Clipboard;

impl Clipboard {
    /// Another program may hold it for a moment.
    fn open() -> Option<Self> {
        (0..10).find_map(|i| {
            if i > 0 {
                std::thread::sleep(Duration::from_millis(20));
            }
            unsafe { OpenClipboard(None) }.ok().map(|()| Self)
        })
    }
}

impl Drop for Clipboard {
    fn drop(&mut self) {
        let _ = unsafe { CloseClipboard() };
    }
}

/// Changes with every copy.
pub fn clipboard_seq() -> u32 {
    unsafe { GetClipboardSequenceNumber() }
}

pub fn clipboard_text() -> String {
    let read = || -> Option<String> {
        let _c = Clipboard::open()?;
        unsafe {
            let h = HGLOBAL(GetClipboardData(CF_UNICODETEXT).ok()?.0);
            let p = GlobalLock(h).cast::<u16>();
            if p.is_null() {
                return None;
            }
            let max = (GlobalSize(h) / 2).min(20_000);
            let units = std::slice::from_raw_parts(p, max);
            let n = units.iter().position(|u| *u == 0).unwrap_or(max);
            let s = String::from_utf16_lossy(&units[..n]);
            let _ = GlobalUnlock(h);
            Some(s)
        }
    };
    read().unwrap_or_default()
}

pub fn set_clipboard(s: &str) {
    let units: Vec<u16> = s.replace("\r\n", "\n").replace('\n', "\r\n").encode_utf16().chain([0]).collect();
    let Some(_c) = Clipboard::open() else { return };
    unsafe {
        let _ = EmptyClipboard();
        let Ok(h) = GlobalAlloc(GMEM_MOVEABLE, units.len() * 2) else { return };
        let p = GlobalLock(h).cast::<u16>();
        if p.is_null() {
            return;
        }
        std::ptr::copy_nonoverlapping(units.as_ptr(), p, units.len());
        let _ = GlobalUnlock(h);
        // Windows owns the memory once this succeeds.
        let _ = SetClipboardData(CF_UNICODETEXT, Some(HANDLE(h.0)));
    }
}

// ---- opening things

pub fn lock() {
    let _ = unsafe { LockWorkStation() };
}

/// A known program or a web address; anything else is refused.
pub fn open_target(target: &str) {
    let t = target.trim();
    let low = t.to_ascii_lowercase();
    let what = match t {
        "explorer" => "explorer.exe",
        "taskmgr" => "taskmgr.exe",
        "notepad" => "notepad.exe",
        "terminal" => "wt.exe",
        "browser" => "https://www.google.com",
        "settings" => "ms-settings:",
        "calc" => "calc.exe",
        _ if low.starts_with("http://") || low.starts_with("https://") => t,
        _ => return,
    };
    let what = HSTRING::from(what);
    // Not from our folder: the opened program would keep it busy during an update.
    let home = HSTRING::from(crate::store::home().as_os_str());
    unsafe { ShellExecuteW(None, w!("open"), &what, PCWSTR::null(), &home, SW_SHOWNORMAL) };
}
