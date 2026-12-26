//! Monitors, DXGI outputs, the cursor's shape and GDI pixel grabs.
use crate::js::Lock;
use crate::picture::{looks_blank, Area};
use crate::plan::Rect;
use crate::videoenc::DxgiOutput;
use std::{collections::HashMap, sync::{Arc, Mutex, OnceLock}, time::{Duration, Instant}};
use windows::{
    core::BOOL,
    Win32::{
        Foundation::{HWND, LPARAM, RECT},
        Graphics::{Dxgi::{CreateDXGIFactory1, IDXGIFactory1}, Gdi::*},
        UI::WindowsAndMessaging::{GetCursorInfo, LoadCursorW, CURSORINFO, CURSOR_SHOWING},
    },
};

#[derive(Clone, Debug)]
pub struct Monitor {
    pub rect: Rect,
    pub primary: bool,
}

impl From<RECT> for Rect {
    fn from(r: RECT) -> Self {
        Rect { left: r.left, top: r.top, right: r.right, bottom: r.bottom }
    }
}

type Cached<T> = Mutex<Option<(Instant, Arc<Vec<T>>)>>;

fn cached<T>(cache: &Cached<T>, make: impl FnOnce() -> Vec<T>) -> Arc<Vec<T>> {
    let mut c = cache.lck();
    match &*c {
        Some((at, list)) if at.elapsed() < Duration::from_secs(2) => list.clone(),
        _ => {
            let list = Arc::new(make());
            *c = Some((Instant::now(), list.clone()));
            list
        }
    }
}

/// All monitors, left to right; the position in the list is the phone's monitor id.
pub fn monitors() -> Arc<Vec<Monitor>> {
    static CACHE: Cached<Monitor> = Mutex::new(None);
    unsafe extern "system" fn each(h: HMONITOR, _: HDC, _: *mut RECT, out: LPARAM) -> BOOL {
        let out = &mut *(out.0 as *mut Vec<Monitor>);
        let mut info = MONITORINFO { cbSize: size_of::<MONITORINFO>() as u32, ..Default::default() };
        if GetMonitorInfoW(h, &mut info).as_bool() {
            out.push(Monitor { rect: info.rcMonitor.into(), primary: info.dwFlags & 1 == 1 });
        }
        true.into()
    }
    cached(&CACHE, || {
        let mut found: Vec<Monitor> = vec![];
        let _ = unsafe { EnumDisplayMonitors(None, None, Some(each), LPARAM(&raw mut found as isize)) };
        found.sort_by_key(|m| (m.rect.left, m.rect.top));
        found
    })
}

/// One rectangle around all monitors.
pub fn desktop(mons: &[Monitor]) -> Option<Rect> {
    mons.iter().map(|m| m.rect).reduce(|a, b| Rect {
        left: a.left.min(b.left),
        top: a.top.min(b.top),
        right: a.right.max(b.right),
        bottom: a.bottom.max(b.bottom),
    })
}

/// Outputs of the default adapter, the one ffmpeg's ddagrab uses. Their order is not
/// always the order of EnumDisplayMonitors.
pub fn dxgi_outputs() -> Arc<Vec<DxgiOutput>> {
    static CACHE: Cached<DxgiOutput> = Mutex::new(None);
    cached(&CACHE, || {
        let list = || -> windows::core::Result<Vec<DxgiOutput>> {
            let adapter = unsafe { CreateDXGIFactory1::<IDXGIFactory1>()?.EnumAdapters1(0)? };
            let outputs = (0..16).map_while(|i| unsafe { adapter.EnumOutputs(i) }.ok().map(|o| (i, o)));
            Ok(outputs
                .filter_map(|(idx, o)| {
                    let d = unsafe { o.GetDesc() }.ok()?;
                    Some(DxgiOutput { idx, rect: d.DesktopCoordinates.into(), rotation: d.Rotation.0, attached: d.AttachedToDesktop.as_bool() })
                })
                .collect())
        };
        list().unwrap_or_default()
    })
}

/// Name of the cursor Windows shows now, for the pointer the phone draws.
pub fn cursor_shape() -> &'static str {
    const SHAPES: [(u16, &str); 14] = [
        (32512, "arrow"), (32513, "text"), (32514, "wait"), (32515, "cross"), (32516, "arrow"), (32642, "nwse"), (32643, "nesw"),
        (32644, "ew"), (32645, "ns"), (32646, "move"), (32648, "no"), (32649, "hand"), (32650, "busy"), (32651, "help"),
    ];
    // System cursors are shared handles, so GetCursorInfo reports the same ones.
    static TABLE: OnceLock<HashMap<usize, &str>> = OnceLock::new();
    let table = TABLE.get_or_init(|| {
        let load = |id: u16| unsafe { LoadCursorW(None, windows::core::PCWSTR(id as usize as *const u16)) };
        SHAPES.iter().rev().filter_map(|(id, name)| Some((load(*id).ok()?.0 as usize, *name))).collect()
    });
    let mut info = CURSORINFO { cbSize: size_of::<CURSORINFO>() as u32, ..Default::default() };
    if unsafe { GetCursorInfo(&mut info) }.is_err() {
        return "arrow";
    }
    if info.flags.0 & CURSOR_SHOWING.0 == 0 {
        return "none";
    }
    table.get(&(info.hCursor.0 as usize)).copied().unwrap_or("arrow")
}

/// (x, y) of the cursor as a fraction of `r`, and whether it is inside.
pub fn cursor_on(r: &Rect) -> (f64, f64, bool) {
    let (x, y) = crate::input::cursor_pos();
    let on = x >= r.left && x < r.right && y >= r.top && y < r.bottom;
    (f64::from(x - r.left) / f64::from(r.w().max(1)), f64::from(y - r.top) / f64::from(r.h().max(1)), on)
}

// ---- pixels

/// A memory bitmap as big as the picture, freed on drop.
pub struct Canvas {
    screen: HDC,
    pub dc: HDC,
    bmp: HBITMAP,
    old: HGDIOBJ,
    w: i32,
    h: i32,
}

impl Canvas {
    pub fn new(w: i32, h: i32) -> Result<Self, &'static str> {
        unsafe {
            let screen = GetDC(None);
            if screen.is_invalid() {
                return Err("no screen dc");
            }
            let dc = CreateCompatibleDC(Some(screen));
            let bmp = CreateCompatibleBitmap(screen, w, h);
            let old = SelectObject(dc, bmp.into());
            Ok(Self { screen, dc, bmp, old, w, h })
        }
    }

    /// BGRA, top row first, into `out` (reused between frames).
    pub fn read(&self, out: &mut Vec<u8>) -> Result<(), &'static str> {
        out.resize(self.w as usize * self.h as usize * 4, 0);
        let mut info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: self.w,
                biHeight: -self.h,
                biPlanes: 1,
                biBitCount: 32,
                ..Default::default()
            },
            ..Default::default()
        };
        // GetDIBits wants the bitmap out of the DC.
        let got = unsafe {
            SelectObject(self.dc, self.old);
            GetDIBits(self.dc, self.bmp, 0, self.h as u32, Some(out.as_mut_ptr().cast()), &mut info, DIB_RGB_COLORS)
        };
        if got <= 0 {
            return Err("getdibits failed");
        }
        out[got as usize * self.w as usize * 4..].fill(0);
        Ok(())
    }
}

impl Drop for Canvas {
    fn drop(&mut self) {
        unsafe {
            SelectObject(self.dc, self.old);
            let _ = DeleteObject(self.bmp.into());
            let _ = DeleteDC(self.dc);
            ReleaseDC(None::<HWND>, self.screen);
        }
    }
}

fn blit(a: Area, w: i32, h: i32, out: &mut Vec<u8>) -> Result<(), &'static str> {
    let c = Canvas::new(w, h)?;
    let done = unsafe {
        if (w, h) == (a.w, a.h) {
            BitBlt(c.dc, 0, 0, w, h, Some(c.screen), a.left, a.top, SRCCOPY).is_ok()
        } else {
            SetStretchBltMode(c.dc, COLORONCOLOR);
            StretchBlt(c.dc, 0, 0, w, h, Some(c.screen), a.left, a.top, a.w, a.h, SRCCOPY).as_bool()
        }
    };
    if !done {
        return Err("bitblt failed");
    }
    c.read(out)
}

/// Grabs part of the desktop, scaled by GDI to w x h, and reuses its buffer.
#[derive(Default)]
pub struct Grabber {
    pub px: Vec<u8>,
    dark_until: Option<(Area, Instant)>,
}

impl Grabber {
    /// Pixels in `self.px`; returns their real size.
    pub fn grab(&mut self, a: Area, w: i32, h: i32) -> Result<(usize, usize), &'static str> {
        let (w, h) = (w.max(1), h.max(1));
        blit(a, w, h, &mut self.px)?;
        let size = (w as usize, h as usize);
        if (w, h) == (a.w, a.h) || !looks_blank(&self.px) {
            return Ok(size);
        }
        // A scaled blit sometimes comes back empty on some drivers. Ask again at full
        // size, but not all the time: the screen may simply be dark.
        if self.dark_until.is_some_and(|(area, until)| area == a && Instant::now() < until) {
            return Ok(size);
        }
        let mut full = vec![];
        blit(a, a.w, a.h, &mut full)?;
        if looks_blank(&full) {
            self.dark_until = Some((a, Instant::now() + Duration::from_secs(3)));
            return Ok(size);
        }
        self.dark_until = None;
        self.px = full;
        Ok((a.w as usize, a.h as usize))
    }
}
