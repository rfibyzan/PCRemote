//! One phone on its WebSocket: what it wants to see, and every message it sends.
use crate::agent::App;
use crate::gamepad::Pad;
use crate::js::{clamp, jnum, now_ms, num0, round, text, truthy, Lock};
use crate::net::Peer;
use crate::phone::{AnyPhone, Phone, View};
use crate::picture::{encode_profile, Crop, Profile, Tune, QUALITIES};
use crate::plan::Held;
use crate::{desktop, input, screen, video};
use axum::extract::ws::{close_code, CloseFrame, Message, WebSocket};
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Map, Value};
use std::{sync::{atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering::SeqCst}, Arc, Mutex, OnceLock}, time::{Duration, Instant}};
use tokio::sync::{mpsc, Notify};

/// What this phone asked to see.
#[derive(Clone, Debug, PartialEq)]
pub struct Wish {
    pub all: bool,
    pub monitor: usize,
    pub quality: String,
    pub tune: Tune,
    pub crop: Crop,
    /// "wifi", "usb" or "remote".
    pub link: String,
    pub screen: bool,
    pub cam: bool,
}

impl Wish {
    pub fn remote(&self) -> bool {
        self.link == "remote"
    }
    pub fn profile(&self) -> Profile {
        encode_profile(&self.quality, self.remote(), self.crop.active(), &self.tune)
    }
}

/// Where frames go missing, told to the phone every two seconds.
pub struct Stats {
    pub since: Instant,
    pub sent: u32,
    pub same: u32,
    pub busy: u32,
    pub cap_ms: f64,
    pub caps: u32,
}

impl Default for Stats {
    fn default() -> Self {
        Self { since: Instant::now(), sent: 0, same: 0, busy: 0, cap_ms: 0.0, caps: 0 }
    }
}

/// What the picture loop remembers about this phone.
#[derive(Default)]
pub struct Shown {
    /// Last picture sent; None = send the next one even if nothing changed.
    pub picture: Option<u64>,
    pub frame_bytes: usize,
    pub pointer: Option<(&'static str, bool)>,
    pub video: bool,
    pub stats: Stats,
}

pub struct Client {
    app: App,
    id: u64,
    pub peer: Peer,
    pub since: f64,
    pub device: OnceLock<Map<String, Value>>,
    out: mpsc::UnboundedSender<Message>,
    queued: AtomicUsize,
    open: AtomicBool,
    gone: Notify,
    pub kicked: AtomicBool,
    pub wish: Mutex<Wish>,
    pub shown: Mutex<Shown>,
    pub video: Arc<video::Stream>,
    held: Mutex<Held>,
    pad: Mutex<(Option<Pad>, String)>,
    thumbs: AtomicBool,
}

impl Phone for Client {
    fn id(&self) -> u64 {
        self.id
    }
    fn open(&self) -> bool {
        self.open.load(SeqCst)
    }
    fn send(&self, msg: &Value) {
        self.push(Message::Text(msg.to_string().into()));
    }
    fn send_bin(&self, data: Vec<u8>) {
        self.push(Message::Binary(data.into()));
    }
    fn buffered(&self) -> usize {
        self.queued.load(SeqCst)
    }
    fn view(&self) -> Option<View> {
        let (all, monitor) = {
            let w = self.wish.lck();
            (w.all, w.monitor)
        };
        let mons = screen::monitors();
        if all {
            return screen::desktop(&mons).map(|rect| View { mon: None, rect });
        }
        let i = if monitor < mons.len() { monitor } else { mons.iter().position(|m| m.primary).unwrap_or(0) };
        mons.get(i).map(|m| View { mon: Some(i), rect: m.rect })
    }
    fn wants_screen(&self) -> bool {
        let w = self.wish.lck();
        self.open() && w.screen && !w.cam
    }
    fn link(&self) -> &str {
        self.peer.link
    }
    fn video_started(&self, codec: &str, what: &str) {
        // Written out in full: the launcher's DashLangTest looks for these texts.
        let name = self.name();
        let line = if codec == "hevc" { format!("{name}: HEVC aktif ({what})") } else { format!("{name}: H.264 aktif ({what})") };
        self.app.devices.lck().log(&line, "info");
    }
    fn video_frame(&self, sent: bool, bytes: usize) {
        let mut s = self.shown.lck();
        if sent {
            s.stats.sent += 1;
            s.frame_bytes = bytes;
        } else {
            s.stats.busy += 1;
        }
    }
}

fn size_of_message(m: &Message) -> usize {
    match m {
        Message::Text(t) => t.len(),
        Message::Binary(b) => b.len(),
        _ => 0,
    }
}

impl Client {
    fn push(&self, m: Message) {
        if self.open() {
            self.queued.fetch_add(size_of_message(&m), SeqCst);
            let _ = self.out.send(m);
        }
    }

    pub fn close(&self, code: u16, reason: &'static str) {
        self.push(Message::Close(Some(CloseFrame { code, reason: reason.into() })));
        self.open.store(false, SeqCst);
    }

    pub fn name(&self) -> String {
        self.device_field("name", "HP")
    }

    pub fn device_field(&self, key: &str, default: &str) -> String {
        let v = self.device.get().map(|d| text(&d[key])).unwrap_or_default();
        if v.is_empty() { default.into() } else { v }
    }

    /// The next picture goes out even if the screen stands still.
    fn repaint(&self) {
        self.shown.lck().picture = None;
        self.app.wake_pictures();
    }

    fn send_quality(&self) {
        let w = self.wish.lck().clone();
        let p = w.profile();
        self.send(&json!({
            "t": "qualityAck",
            "effective": { "width": jnum(p.width), "quality": jnum(p.quality), "fps": jnum(p.fps) },
            "link": w.link, "cropped": w.crop.active(), "quality": w.quality,
        }));
    }

    fn gamepad(&self, state: &Value) {
        let mut pad = self.pad.lck();
        let result = match &pad.0 {
            Some(p) => p.update(state),
            None => Pad::plug().and_then(|p| {
                p.update(state)?;
                pad.0 = Some(p);
                self.send(&json!({ "t": "gamepad", "on": true }));
                Ok(())
            }),
        };
        match result {
            Ok(()) => pad.1.clear(),
            Err(e) => {
                pad.0 = None;
                // The phone sends its state many times a second: say it once.
                if pad.1 != e {
                    self.send(&json!({ "t": "gamepad", "on": false, "error": e }));
                    pad.1 = e;
                }
            }
        }
    }

    async fn set_cam(self: Arc<Self>, on: bool) {
        let me: AnyPhone = self.clone();
        if !on {
            self.wish.lck().cam = false;
            self.app.stop_unused_webcam();
            return self.send(&json!({ "t": "cam", "on": false }));
        }
        let (quality, tune) = {
            let w = self.wish.lck();
            (w.quality.clone(), w.tune)
        };
        match self.app.webcam.ensure(&quality, &tune).await {
            Ok(f) => {
                {
                    let mut w = self.wish.lck();
                    (w.cam, w.screen) = (true, false);
                }
                self.video.sync(&me);
                self.send(&json!({ "t": "cam", "on": true, "w": f.w, "h": f.h }));
                self.app.wake_pictures();
            }
            Err(e) => {
                crate::say!("webcam: {e}");
                self.wish.lck().cam = false;
                self.send(&json!({ "t": "cam", "on": false, "error": "Webcam is not available" }));
            }
        }
    }
}

/// Everything but the ordered input.
fn command(c: &Arc<Client>, m: Value) {
    let (app, me): (App, AnyPhone) = (c.app, c.clone());
    let on = truthy(&m["on"]);
    match m["t"].as_str().unwrap_or("") {
        "screen" => {
            c.wish.lck().screen = on;
            c.video.sync(&me);
            app.wake_pictures();
        }
        "video" => c.video.request(&me, &m),
        "ping" => {
            let mut r = json!({ "t": "pong", "ts": jnum(now_ms()) });
            if m["c"].is_number() {
                r["c"] = m["c"].clone();
            }
            c.send(&r);
        }
        "monitor" => {
            let current = {
                let mut w = c.wish.lck();
                w.all = m["id"] == "all";
                if !w.all {
                    w.monitor = num0(&m["id"]).max(0.0) as usize;
                }
                if w.all { "all".into() } else { Value::from(w.monitor) }
            };
            c.send(&json!({ "t": "monitors", "monitors": public_monitors(), "current": current }));
            c.send_quality();
            c.video.sync(&me); // ffmpeg moves to the other monitor
            c.repaint();
        }
        "quality" => {
            let int = |k: &str, lo, hi| clamp(round(num0(&m[k])), lo, hi);
            let cam = {
                let mut w = c.wish.lck();
                let q = m["q"].as_str().unwrap_or("");
                w.quality = if QUALITIES.contains(&q) { q } else { "low" }.into();
                w.tune = Tune {
                    q_step: int("qStep", -5.0, 8.0),
                    fps_step: int("fpsStep", -5.0, 10.0),
                    width: int("width", 0.0, 1920.0),
                    jpeg: int("jpeg", 0.0, 92.0),
                    fps: int("fps", 0.0, 30.0),
                    view_px: int("viewPx", 0.0, 2560.0),
                };
                match m["link"].as_str().unwrap_or("") {
                    l @ ("remote" | "wifi" | "usb") => w.link = l.into(),
                    "tailscale" => w.link = "remote".into(), // mobile data: small pictures
                    _ => {}
                }
                w.cam
            };
            c.send_quality();
            c.repaint();
            if cam {
                tokio::spawn(c.clone().set_cam(true));
            }
        }
        "crop" => {
            let get = |k: &str, lo: f64, missing: f64| clamp(Some(num0(&m[k])).filter(|n| *n != 0.0).unwrap_or(missing), lo, 1.0);
            c.wish.lck().crop = Crop { x: get("x", 0.0, 0.0), y: get("y", 0.0, 0.0), w: get("w", 0.02, 1.0), h: get("h", 0.02, 1.0) };
            c.send_quality();
            c.repaint();
        }
        "cam" => drop(tokio::spawn(c.clone().set_cam(on))),
        "audio" => app.audio.set(&me, on),
        "gamepad" => c.gamepad(&m["state"]),
        "gamepadEnd" => {
            *c.pad.lck() = (None, String::new());
            c.send(&json!({ "t": "gamepad", "on": false }));
        }
        "caretWatch" => app.caret.set(&me, m["on"] == true),
        "clipSync" => app.clip.set(&me, on),
        "clipboard" => {
            let c = c.clone();
            tokio::spawn(async move {
                if truthy(&m["auto"]) {
                    if let Some(s) = m["s"].as_str() {
                        app.clip.from_phone(c.id, s).await;
                    }
                    return;
                }
                let now = tokio::task::spawn_blocking(move || {
                    if !m["s"].is_null() {
                        desktop::set_clipboard(&text(&m["s"]));
                    }
                    desktop::clipboard_text()
                });
                c.send(&json!({ "t": "clipboard", "s": now.await.unwrap_or_default() }));
            });
        }
        "settings" => {
            let mut store = app.settings.lck();
            if !m["set"].is_object() {
                return c.send(&json!({ "t": "settings", "items": store.items, "full": true }));
            }
            let changed = store.apply(&m["set"]);
            drop(store);
            if !changed.is_empty() {
                let news = json!({ "t": "settings", "items": changed });
                app.phones().iter().filter(|p| p.id != c.id).for_each(|p| p.send(&news));
            }
            c.send(&json!({ "t": "settingsAck", "keys": changed.keys().collect::<Vec<_>>() }));
        }
        t if t.starts_with("file") => app.files.on_message(&**c, &m),
        "windows" => {
            // Drawing thumbnails takes a while; one round at a time.
            let draw = truthy(&m["thumbs"]) && !c.thumbs.swap(true, SeqCst);
            let c = c.clone();
            tokio::task::spawn_blocking(move || {
                let list = desktop::windows();
                c.send(&json!({ "t": "windows", "list": list }));
                if draw {
                    c.send(&desktop::thumbs(&list));
                    c.thumbs.store(false, SeqCst);
                }
            });
        }
        "winAct" => {
            let a = text(&m["a"]);
            if let Some(ok) = desktop::window_action(&m["id"], &a) {
                c.send(&json!({ "t": "winAct", "id": m["id"], "a": a, "ok": ok }));
            }
        }
        "apps" => drop(tokio::spawn(crate::apps::send_list(me, truthy(&m["refresh"])))),
        "appOpen" => c.send(&json!({ "t": "appOpen", "id": m["id"], "ok": crate::apps::open(&text(&m["id"]), truthy(&m["admin"])) })),
        "lock" => desktop::lock(),
        "open" => {
            let to = if truthy(&m["target"]) { text(&m["target"]) } else { text(&m["url"]) };
            tokio::task::spawn_blocking(move || desktop::open_target(&to));
        }
        _ => {}
    }
}

pub fn public_monitors() -> Value {
    let name = |i: usize, primary: bool| if primary { "Main screen".to_string() } else { format!("Screen {}", i + 1) };
    let one = |(i, m): (usize, &screen::Monitor)| json!({ "id": i, "name": name(i, m.primary), "w": m.rect.w(), "h": m.rect.h(), "primary": m.primary });
    screen::monitors().iter().enumerate().map(one).collect()
}

fn link_label(link: &str) -> &'static str {
    match link {
        "internet" => "Internet",
        "usb" => "USB",
        "tailscale" => "Tailscale",
        _ => "Wi-Fi",
    }
}

/// First message of a socket. True = this phone is in.
fn authenticate(c: &Arc<Client>, m: &Value) -> bool {
    let app = c.app;
    let dev = crate::store::sanitize_device(&m["device"], &c.peer.ip);
    let (name, via) = (text(&dev["name"]), link_label(c.peer.link));
    let mut devices = app.devices.lck();
    if m["t"] != "auth" || crate::crypto::normalize_code(&text(&m["token"])) != app.live.lck().code {
        let who = if m["device"].is_object() { &*name } else { "perangkat" };
        devices.log(&format!("Kode salah dari {who} via {via}"), "warn");
        c.send(&json!({ "t": "error", "m": "bad token" }));
        c.close(close_code::NORMAL, "");
        return false;
    }
    if devices.is_blocked(&text(&dev["id"])) {
        devices.log(&format!("{name} diblokir, koneksi ditolak ({via})"), "warn");
        c.send(&json!({ "t": "error", "m": "blocked: HP ini diblokir di dashboard PC" }));
        c.close(4003, "blocked");
        return false;
    }
    devices.seen(&dev, &c.peer.ip, c.peer.link, now_ms());
    let ip = if c.peer.ip.is_empty() || c.peer.link == "internet" { String::new() } else { format!(" ({})", c.peer.ip) };
    devices.log(&format!("{name} terhubung via {via}{ip}"), "ok");
    drop(devices);
    let _ = c.device.set(dev);
    app.clients.lck().push(c.clone());
    c.send(&app.hello());
    c.send_quality();
    true
}

/// A phone's socket from start to end.
pub async fn serve(app: App, socket: WebSocket, peer: Peer) {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    let (tx, mut rx) = mpsc::unbounded_channel::<Message>();
    let primary = screen::monitors().iter().position(|m| m.primary).unwrap_or(0);
    let c = Arc::new(Client {
        app,
        id: NEXT.fetch_add(1, SeqCst),
        peer,
        since: now_ms(),
        device: OnceLock::new(),
        out: tx,
        queued: 0.into(),
        open: true.into(),
        gone: Notify::new(),
        kicked: false.into(),
        wish: Mutex::new(Wish {
            all: false,
            monitor: primary,
            quality: "lite".into(),
            tune: Tune::default(),
            crop: Crop::FULL,
            link: "wifi".into(),
            screen: false,
            cam: false,
        }),
        shown: Mutex::default(),
        video: video::Stream::new(app.ffmpeg.clone()),
        held: Mutex::default(),
        pad: Mutex::default(),
        thumbs: false.into(),
    });

    let (mut sink, mut stream) = socket.split();
    let me = c.clone();
    let writer = tokio::spawn(async move {
        while let Some(m) = rx.recv().await {
            let (n, last) = (size_of_message(&m), matches!(m, Message::Close(_)));
            let ok = sink.send(m).await.is_ok();
            me.queued.fetch_sub(n, SeqCst);
            if last {
                // Give the phone a moment to answer the close.
                tokio::time::sleep(Duration::from_secs(3)).await;
            }
            if last || !ok {
                break;
            }
        }
        me.gone.notify_one();
    });

    // Input must reach Windows in the order it was sent, and a tap waits between move
    // and click. So it has its own queue, next to everything else.
    let (input_tx, mut input_rx) = mpsc::unbounded_channel::<Value>();
    let me = c.clone();
    let inputs = tokio::spawn(async move {
        while let Some(m) = input_rx.recv().await {
            input::on_message(&m, me.view().map(|v| v.rect)).await;
        }
    });

    let (mut authed, mut alive, mut code) = (false, true, 1006u16);
    let mut beat = tokio::time::interval(Duration::from_secs(25));
    beat.tick().await;
    loop {
        tokio::select! {
            m = stream.next() => {
                alive = true;
                let msg = match m {
                    Some(Ok(Message::Text(t))) => serde_json::from_str::<Value>(&t),
                    Some(Ok(Message::Binary(b))) => serde_json::from_slice(&b),
                    Some(Ok(Message::Close(f))) => {
                        code = f.map_or(1005, |f| f.code);
                        // The next read sends our half of the goodbye.
                        let _ = tokio::time::timeout(Duration::from_secs(1), stream.next()).await;
                        break;
                    }
                    Some(Ok(_)) => continue,
                    _ => break,
                };
                let Ok(msg) = msg else { continue };
                if !c.open() {
                    continue;
                }
                if !authed {
                    authed = authenticate(&c, &msg);
                } else if input::is_ordered(msg["t"].as_str().unwrap_or("")) {
                    c.held.lck().note(&msg);
                    let _ = input_tx.send(msg);
                } else {
                    command(&c, msg);
                }
            }
            _ = beat.tick() => {
                if !std::mem::replace(&mut alive, false) {
                    break;
                }
                c.push(Message::Ping(Default::default()));
            }
            () = c.gone.notified() => break,
        }
    }

    c.open.store(false, SeqCst);
    if authed {
        app.devices.lck().touch(&c.device_field("id", ""), now_ms());
        let kicked = c.kicked.load(SeqCst);
        let why = if kicked { "diputus dari dashboard".into() } else if code == 1000 { "keluar".into() } else { format!("terputus ({code})") };
        app.devices.lck().log(&format!("{} {why}", c.name()), if kicked { "warn" } else { "info" });
    }
    app.clients.lck().retain(|x| x.id != c.id);
    c.video.stop();
    app.clip.drop_phone(c.id);
    app.files.drop_phone(c.id);
    app.caret.drop_phone(c.id);
    app.audio.drop_phone(c.id);
    *c.pad.lck() = (None, String::new());
    app.stop_unused_webcam();
    writer.abort();
    // After input still in the queue, so a late "hold" cannot outlive the release.
    drop(input_tx);
    let _ = inputs.await;
    let others: Vec<Held> = app.phones().iter().map(|p| p.held.lck().clone()).collect();
    let held = std::mem::take(&mut *c.held.lck()).minus(&others);
    input::release(held).await;
}
