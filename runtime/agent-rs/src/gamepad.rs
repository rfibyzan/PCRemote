//! Virtual Xbox 360 controller through ViGEmBus. The DLL is loaded on first use; without
//! the driver everything else works and the phone gets the reason.
use crate::js::{Lock, clamp, num, round, truthy};
use serde_json::Value;
use std::{ffi::c_void, path::PathBuf, sync::{Arc, Mutex, OnceLock}, time::{Duration, Instant}};

const BUTTONS: [(&str, u16); 15] = [
    ("up", 0x0001), ("down", 0x0002), ("left", 0x0004), ("right", 0x0008), ("start", 0x0010), ("back", 0x0020), ("l3", 0x0040), ("r3", 0x0080),
    ("lb", 0x0100), ("rb", 0x0200), ("guide", 0x0400), ("a", 0x1000), ("b", 0x2000), ("x", 0x4000), ("y", 0x8000),
];

/// XUSB_REPORT of ViGEmClient.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Report {
    pub buttons: u16,
    pub lt: u8,
    pub rt: u8,
    pub lx: i16,
    pub ly: i16,
    pub rx: i16,
    pub ry: i16,
}

/// 0..1 or 0..255
fn trigger(v: &Value) -> u8 {
    let n = num(v);
    if !n.is_finite() {
        return 0;
    }
    clamp(round(if n <= 1.0 { n.max(0.0) * 255.0 } else { n }), 0.0, 255.0) as u8
}

/// -1..1 or -32768..32767; a hair around the centre counts as centre.
fn axis(v: &Value) -> i16 {
    let n = num(v);
    if !n.is_finite() || n.abs() < 0.004 {
        return 0;
    }
    let n = if n.abs() > 1.0 { n } else if n < 0.0 { n * 32768.0 } else { n * 32767.0 };
    clamp(round(n), -32768.0, 32767.0) as i16
}

/// Never trusts the phone's numbers.
pub fn normalize(s: &Value) -> Report {
    let b = num(&s["buttons"]);
    let mut buttons = if b.is_finite() { clamp(round(b), 0.0, 65535.0) as u16 } else { 0 };
    for (name, bit) in BUTTONS {
        if truthy(&s["btn"][name]) {
            buttons |= bit;
        } else if s["btn"][name] == false {
            buttons &= !bit;
        }
    }
    Report { buttons, lt: trigger(&s["lt"]), rt: trigger(&s["rt"]), lx: axis(&s["lx"]), ly: axis(&s["ly"]), rx: axis(&s["rx"]), ry: axis(&s["ry"]) }
}

/// ViGEm's "no error" is not zero.
const VIGEM_OK: u32 = 0x2000_0000;
type Ptr = *mut c_void;

struct Vigem {
    bus: Ptr,
    x360_alloc: unsafe extern "C" fn() -> Ptr,
    add: unsafe extern "C" fn(Ptr, Ptr) -> u32,
    remove: unsafe extern "C" fn(Ptr, Ptr) -> u32,
    free: unsafe extern "C" fn(Ptr),
    update: unsafe extern "C" fn(Ptr, Ptr, Report) -> u32,
    _lib: libloading::Library,
}
// The bus handle may be used from any thread; ViGEmClient locks per target.
unsafe impl Send for Vigem {}
unsafe impl Sync for Vigem {}

fn vigem() -> Result<&'static Vigem, String> {
    static BUS: OnceLock<Result<Vigem, String>> = OnceLock::new();
    BUS.get_or_init(load).as_ref().map_err(Clone::clone)
}

fn load() -> Result<Vigem, String> {
    let near = [std::env::var_os("VIGEMCLIENT_PATH").map(PathBuf::from), Some(crate::proc::agent_dir().join("ViGEmClient.dll"))];
    let file = near.into_iter().flatten().find(|p| p.is_file()).unwrap_or_else(|| "ViGEmClient.dll".into());
    unsafe {
        let lib = libloading::Library::new(&file)
            .map_err(|e| format!("ViGEmBus client not found. Reinstall PC Remote so ViGEmClient.dll ships with it. ({e})"))?;
        macro_rules! func {
            ($name:literal) => {
                *lib.get($name).map_err(|e| e.to_string())?
            };
        }
        let alloc: unsafe extern "C" fn() -> Ptr = func!(b"vigem_alloc");
        let connect: unsafe extern "C" fn(Ptr) -> u32 = func!(b"vigem_connect");
        let free_bus: unsafe extern "C" fn(Ptr) = func!(b"vigem_free");
        let bus = alloc();
        if bus.is_null() {
            return Err("vigem_alloc failed".into());
        }
        let rc = connect(bus);
        if rc != VIGEM_OK {
            free_bus(bus);
            return Err(format!("ViGEmBus connect failed (0x{rc:x})"));
        }
        Ok(Vigem {
            bus,
            x360_alloc: func!(b"vigem_target_x360_alloc"),
            add: func!(b"vigem_target_add"),
            remove: func!(b"vigem_target_remove"),
            free: func!(b"vigem_target_free"),
            update: func!(b"vigem_target_x360_update"),
            _lib: lib,
        })
    }
}

struct Plugged {
    target: Ptr,
    last_seen: Instant,
    zeroed: bool,
}
unsafe impl Send for Plugged {}

/// One phone's controller; unplugged when dropped.
pub struct Pad(Arc<Mutex<Plugged>>);

impl Pad {
    pub fn plug() -> Result<Self, String> {
        let v = vigem()?;
        let target = unsafe { (v.x360_alloc)() };
        if target.is_null() {
            return Err("x360_alloc failed".into());
        }
        let rc = unsafe { (v.add)(v.bus, target) };
        if rc != VIGEM_OK {
            unsafe { (v.free)(target) };
            return Err(format!("target_add failed (0x{rc:x})"));
        }
        let p = Arc::new(Mutex::new(Plugged { target, last_seen: Instant::now(), zeroed: true }));
        // Connection lost mid-press: let go of everything after 2 s of silence.
        let weak = Arc::downgrade(&p);
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_millis(500)).await;
                let Some(p) = weak.upgrade() else { return };
                let mut p = p.lck();
                if !p.zeroed && p.last_seen.elapsed() >= Duration::from_secs(2) {
                    let _ = push(&p, Report::default());
                    p.zeroed = true;
                }
            }
        });
        Ok(Self(p))
    }

    pub fn update(&self, state: &Value) -> Result<(), String> {
        let mut p = self.0.lck();
        p.last_seen = Instant::now();
        p.zeroed = false;
        push(&p, normalize(state))
    }
}

fn push(p: &Plugged, r: Report) -> Result<(), String> {
    let v = vigem()?;
    match unsafe { (v.update)(v.bus, p.target, r) } {
        VIGEM_OK => Ok(()),
        rc => Err(format!("x360_update failed (0x{rc:x})")),
    }
}

impl Drop for Plugged {
    fn drop(&mut self) {
        let _ = push(self, Report::default());
        if let Ok(v) = vigem() {
            unsafe {
                (v.remove)(v.bus, self.target);
                (v.free)(self.target);
            }
        }
    }
}
