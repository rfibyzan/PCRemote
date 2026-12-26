//! The agent itself: shared state, the local web API, and the start.
use crate::client::{self, public_monitors, Client};
use crate::js::{jnum, now_ms, text, Lock};
use crate::net::{is_local, lan_addresses, link_of};
use crate::phone::{AnyPhone, Phone};
use crate::proc::{agent_dir, env_is, hidden, launch, run, spawn_owned, version};
use crate::store::{display_code, load_code, new_code, Devices, Settings};
use crate::tunnel::{Snapshot, Tunnels};
use crate::{apps, audio, autostart, caret, crypto, dashboard, filexfer, input, pictures, plan, update, video, web, webcam};
use axum::{
    body::Body,
    extract::{ConnectInfo, FromRequestParts, Request, State, WebSocketUpgrade},
    http::{header, HeaderMap, Method, StatusCode},
    response::{IntoResponse, Response},
    serve::ListenerExt,
    Router,
};
use serde_json::{json, Value};
use std::{
    env,
    net::SocketAddr,
    process::{exit, Stdio},
    sync::{atomic::{AtomicU16, Ordering::Relaxed}, Arc, Condvar, Mutex},
    time::{Duration, Instant},
};
use tokio::{io::{AsyncBufReadExt, BufReader}, net::TcpListener};
use windows::{
    core::{w, PWSTR},
    Win32::{
        Foundation::{GetLastError, ERROR_ALREADY_EXISTS, SYSTEMTIME},
        System::{Console::GetConsoleWindow, SystemInformation::{ComputerNameDnsHostname, GetComputerNameExW, GetLocalTime}, Threading::CreateMutexW},
        UI::{HiDpi::{SetProcessDpiAwareness, PROCESS_PER_MONITOR_DPI_AWARE}, WindowsAndMessaging::{ShowWindow, SW_HIDE}},
    },
};

const PORT: u16 = 18765;
const PORTS: u16 = 10;
/// Tells PCRemote.exe / start.bat to start the agent again.
const RESTART: i32 = 75;

/// What changes while the agent runs.
#[derive(Default)]
pub struct Live {
    pub code: String,
    lan: Vec<String>,
    tunnels: Snapshot,
    /// Last announcement that got through.
    announced: Option<(String, Instant)>,
    /// Newer release or null.
    update: Value,
    /// ("09.41", error)
    checked: Option<(String, String)>,
    /// Progress of the running update.
    job: Value,
    /// What the last update did.
    result: Value,
}

pub struct Shared {
    name: String,
    port: AtomicU16,
    pub live: Mutex<Live>,
    pub clients: Mutex<Vec<Arc<Client>>>,
    pub devices: Mutex<Devices>,
    pub settings: Mutex<Settings>,
    autostart: autostart::Cache,
    pub files: filexfer::Files,
    pub audio: Arc<audio::Audio>,
    pub caret: Arc<caret::CaretWatch>,
    pub clip: Arc<caret::ClipSync>,
    pub webcam: webcam::Webcam,
    pub ffmpeg: Arc<video::Ffmpeg>,
    viewer: (Mutex<bool>, Condvar),
    warned: Mutex<Option<Instant>>,
}

/// Lives as long as the process.
pub type App = &'static Shared;

impl Shared {
    fn new() -> App {
        let live = Live { code: load_code(), lan: lan_addresses(), result: update::take_result(), ..Live::default() };
        Box::leak(Box::new(Self {
            name: pc_name(),
            port: PORT.into(),
            live: Mutex::new(live),
            clients: Mutex::default(),
            devices: Mutex::new(Devices::open()),
            settings: Mutex::new(Settings::open()),
            autostart: autostart::Cache::new(),
            files: filexfer::Files::new(inbox()),
            audio: Arc::default(),
            caret: Arc::default(),
            clip: Arc::default(),
            webcam: webcam::Webcam::default(),
            ffmpeg: Arc::default(),
            viewer: Default::default(),
            warned: Mutex::default(),
        }))
    }

    fn port(&self) -> u16 {
        self.port.load(Relaxed)
    }

    /// Paired phones that are connected now.
    pub fn phones(&self) -> Vec<Arc<Client>> {
        self.clients.lck().iter().filter(|c| c.open()).cloned().collect()
    }

    pub fn hello(&self) -> Value {
        json!({
            "t": "hello",
            "name": self.name,
            "screen": input::screen_size(),
            "monitors": public_monitors(),
            "mode": "direct",
            // A phone on the tunnel tries these to hop onto the home Wi-Fi.
            "lan": self.live.lck().lan,
            "port": self.port(),
            // Lets the phone tell an old agent from a failing feature.
            "features": ["winThumbs", "winMax", "apps", "settings", "lan", "audio", "zoom", "held", "keys"],
            "version": version(),
        })
    }

    pub fn stop_unused_webcam(&self) {
        if !self.phones().iter().any(|c| c.wish.lck().cam) {
            self.webcam.stop();
        }
    }

    /// A phone looks at the screen, or wants a fresh picture.
    pub fn wake_pictures(&self) {
        *self.viewer.0.lck() = true;
        self.viewer.1.notify_all();
    }

    /// Sleeps until `wake_pictures`; false = nobody came in `limit`.
    pub fn wait_for_viewer(&self, limit: Duration) -> bool {
        let mut on = self.viewer.0.lck();
        if limit == Duration::MAX {
            on = self.viewer.1.wait_while(on, |on| !*on).unwrap_or_else(std::sync::PoisonError::into_inner);
        } else {
            on = self.viewer.1.wait_timeout_while(on, limit, |on| !*on).unwrap_or_else(std::sync::PoisonError::into_inner).0;
        }
        std::mem::take(&mut *on)
    }

    /// Problems that would otherwise repeat with every frame.
    pub fn warn_rarely(&self, line: &str) {
        let mut last = self.warned.lck();
        if last.is_none_or(|t| t.elapsed() > Duration::from_secs(30)) {
            *last = Some(Instant::now());
            crate::say!("{line}");
        }
    }

    // ---- for the dashboard

    fn api_state(&self) -> Value {
        let phones: Vec<Value> = self
            .phones()
            .iter()
            .map(|c| {
                let f = |k: &str| c.device_field(k, "");
                json!({ "id": f("id"), "name": c.device_field("name", "Unknown phone"), "model": f("model"), "os": f("os"), "app": f("app"), "link": c.peer.link, "ip": c.peer.ip, "since": jnum(c.since) })
            })
            .collect();
        let (recent, log) = {
            let d = self.devices.lck();
            let recent: Vec<Value> = d.list().into_iter().filter(|d| !phones.iter().any(|p| p["id"] == d["id"])).take(12).collect();
            (recent, d.logs().iter().take(30).cloned().collect::<Vec<_>>())
        };
        let l = self.live.lck();
        json!({
            "name": self.name, "phones": phones, "recent": recent, "log": log,
            "lan": !l.lan.is_empty(), "internet": l.tunnels.reachable, "tunnel": !l.tunnels.tunnels.is_empty(),
            "autostart": self.autostart.public().0, "now": jnum(now_ms()),
        })
    }

    fn check_text(&self) -> String {
        let v = version();
        let l = self.live.lck();
        match &l.checked {
            _ if v.is_empty() => "Versi dev (git). Perbarui dengan git pull.".into(),
            None => format!("Versi {v}"),
            Some((at, e)) if !e.is_empty() => format!("Versi {v} · gagal mengecek pukul {at} ({e})"),
            Some(_) if !l.update.is_null() => format!("Versi {v} · {} tersedia", text(&l.update["tag"])),
            Some((at, _)) => format!("Versi {v} · sudah terbaru (dicek pukul {at})"),
        }
    }

    fn view(&self) -> (dashboard::View, String) {
        let (api, check_text) = (self.api_state(), self.check_text());
        let l = self.live.lck();
        let uri = dashboard::pair_uri(&l.code, &l.lan, self.port());
        let v = dashboard::View {
            api,
            code: display_code(&l.code),
            code_raw: l.code.clone(),
            lan: l.lan.clone(),
            monitors: crate::screen::monitors().len(),
            version: version().into(),
            check_text,
            update: l.update.clone(),
            update_result: l.result.clone(),
            now: now_ms(),
            restart_supported: supervised(),
            qr: Value::Null,
        };
        (v, uri)
    }

    async fn check_update(&self) {
        let r = update::check().await;
        let mut l = self.live.lck();
        l.checked = Some((clock(), r.as_ref().err().cloned().unwrap_or_default()));
        if let Ok(u) = r {
            if !u.is_null() {
                crate::say!("PC Remote {} is available (running {}): {}", text(&u["tag"]), version(), text(&u["url"]));
            }
            l.update = u;
        }
    }

    /// Ends every socket of one phone. It shows the reason and waits for the user.
    fn kick(&self, id: &str, reason: &str) -> usize {
        let mut n = 0;
        for c in self.phones().iter().filter(|c| c.device_field("id", "") == id) {
            n += 1;
            c.kicked.store(true, Relaxed);
            c.send(&json!({ "t": "kicked", "m": reason }));
            c.close(4001, "kicked");
        }
        n
    }

    // ---- telling phones where this PC is

    /// Puts the current addresses, encrypted with the pairing code, on public boards
    /// under a name only that code gives.
    async fn announce(&self, force: bool) {
        if !online() {
            return;
        }
        let (body, sig, room, key) = {
            let l = self.live.lck();
            let port = self.port();
            let lan: Vec<String> = l.lan.iter().map(|ip| format!("{ip}:{port}")).collect();
            let t = &l.tunnels.tunnels;
            let room = crypto::room_id(&l.code);
            // With the room, so a new code is announced at once.
            let sig = format!("{room}|{}|{}|{port}", lan.join(","), t.join(","));
            if !force && l.announced.as_ref().is_some_and(|a| a.0 == sig && a.1.elapsed() < Duration::from_secs(480)) {
                return;
            }
            let body = json!({ "name": self.name, "lan": lan, "tunnel": t.first().map_or("", String::as_str), "tunnels": t, "port": port, "ts": jnum(now_ms()) });
            (body, sig, room, crypto::key_from_code(&l.code))
        };
        let sealed: Arc<str> = crypto::encrypt_json(&body, &key).into();
        let posts = crypto::NTFY_HOSTS.map(|host| {
            let (url, sealed) = (format!("{host}/{}{room}", crypto::NTFY_PREFIX), sealed.clone());
            web::blocking(move || web::post(&url, &[("Title", "announce"), ("Priority", "min")], &sealed, 4))
        });
        if futures_util::future::join_all(posts).await.contains(&Some(true)) {
            self.live.lck().announced = Some((sig, Instant::now()));
        } else {
            crate::say!("announce failed on every board");
        }
    }

    fn tunnels_changed(&'static self, now: Snapshot) {
        self.live.lck().tunnels = now;
        tokio::spawn(self.announce(false));
    }
}

/// Downloads\PC Remote
fn inbox() -> std::path::PathBuf {
    env::var_os("PCREMOTE_INBOX").map_or_else(|| crate::store::home().join("Downloads").join("PC Remote"), Into::into)
}

/// Test run next to a real agent: own port, this PC only, Windows' settings untouched.
fn dev() -> bool {
    env::var_os("PCREMOTE_DEV").is_some()
}

/// Tunnels and announcements; a test run has them with PCREMOTE_DEV=net only.
fn online() -> bool {
    !dev() || env_is("PCREMOTE_DEV", "net")
}

/// Somebody starts the agent again when it ends with RESTART.
fn supervised() -> bool {
    env_is("PCREMOTE_LAUNCHER", "1") || env_is("PCREMOTE_SUPERVISED", "1")
}

/// As its owner wrote it; %COMPUTERNAME% is all capitals.
fn pc_name() -> String {
    let (mut buf, mut n) = ([0u16; 256], 256);
    let got = unsafe { GetComputerNameExW(ComputerNameDnsHostname, Some(PWSTR(buf.as_mut_ptr())), &mut n) };
    match String::from_utf16_lossy(&buf[..buf.len().min(n as usize)]) {
        name if got.is_ok() && !name.is_empty() => crate::js::cut(&name, 40),
        _ => "PC".into(),
    }
}

fn clock() -> String {
    let t: SYSTEMTIME = unsafe { GetLocalTime() };
    format!("{:02}.{:02}", t.wHour, t.wMinute)
}

/// Ends the agent a moment later, so the answer still reaches who asked.
fn quit(code: i32, ms: u64) {
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(ms)).await;
        exit(code);
    });
}

// ---- HTTP

fn reply(status: StatusCode, kind: &'static str, body: impl Into<Body>) -> Response {
    (status, [(header::CONTENT_TYPE, kind), (header::CACHE_CONTROL, "no-store")], body.into()).into_response()
}

fn answer(v: Value) -> Response {
    reply(StatusCode::OK, "application/json", v.to_string())
}

fn refuse(error: &str) -> Response {
    reply(StatusCode::CONFLICT, "application/json", json!({ "ok": false, "error": error }).to_string())
}

async fn body(req: Request, max: usize) -> Value {
    let bytes = axum::body::to_bytes(req.into_body(), max).await.unwrap_or_default();
    serde_json::from_slice(&bytes).unwrap_or_default()
}

async fn handle(State(app): State<App>, ConnectInfo(from): ConnectInfo<SocketAddr>, req: Request) -> Response {
    let remote = Some(from.ip());
    if req.headers().contains_key(header::UPGRADE) {
        let peer = link_of(remote, req.headers());
        let (mut parts, _) = req.into_parts();
        return match WebSocketUpgrade::from_request_parts(&mut parts, &()).await {
            Ok(up) => up.max_message_size(8 << 20).max_frame_size(8 << 20).on_upgrade(move |s| client::serve(app, s, peer)),
            Err(e) => e.into_response(),
        };
    }
    let (path, headers) = (req.uri().path().to_string(), req.headers());
    match &*path {
        "/favicon.ico" => {
            return match std::fs::read(agent_dir().join("icon.ico")) {
                Ok(ico) => (StatusCode::OK, [(header::CONTENT_TYPE, "image/x-icon"), (header::CACHE_CONTROL, "max-age=86400")], ico).into_response(),
                Err(_) => StatusCode::NOT_FOUND.into_response(),
            }
        }
        "/health" => {
            let (running, w, h) = app.webcam.status();
            let (lan, internet) = {
                let l = app.live.lck();
                (!l.lan.is_empty(), l.tunnels.reachable)
            };
            return answer(json!({
                "ok": true, "name": app.name, "port": app.port(), "lanReady": lan, "internet": internet, "monitors": public_monitors(),
                "camera": { "running": running, "w": w, "h": h }, "clients": app.phones().len(),
            }));
        }
        _ => {}
    }
    // Everything else shows the pairing code or changes something: this PC only.
    if !is_local(remote, headers) {
        return reply(StatusCode::FORBIDDEN, "text/plain; charset=utf-8", "PC Remote: open the dashboard from the tray icon on this PC.");
    }
    if req.method() == Method::POST {
        // A page from another origin cannot send this header without our consent.
        let ours = |h: &HeaderMap| h.get("x-pcremote").is_some_and(|v| v == "1");
        return if ours(headers) { admin(app, &path, req).await } else { StatusCode::FORBIDDEN.into_response() };
    }
    match &*path {
        "/api/state" => answer(refreshed(app).api_state()),
        "/api/update/status" => {
            let l = app.live.lck();
            answer(json!({ "phase": l.job["phase"].as_str().unwrap_or("idle"), "text": plan::progress_text(&l.job) }))
        }
        "/api/dashboard" => {
            let (mut v, uri) = refreshed(app).view();
            v.qr = dashboard::qr_json(&uri);
            answer(v.json())
        }
        _ => {
            let (v, uri) = refreshed(app).view();
            reply(StatusCode::OK, "text/html; charset=utf-8", v.page(&uri))
        }
    }
}

/// The dashboard is open: look at the autostart state now and then.
fn refreshed(app: App) -> App {
    if app.autostart.public().1 {
        tokio::spawn(app.autostart.refresh());
    }
    app
}

async fn admin(app: App, path: &str, req: Request) -> Response {
    let log = |line: &str, kind: &str| app.devices.lck().log(line, kind);
    match path {
        "/api/quit" => {
            crate::say!("Quit requested from this PC; shutting down.");
            quit(0, 300);
            answer(json!({ "ok": true, "quit": true }))
        }
        "/api/restart" => {
            if !supervised() {
                return refuse("Agent tidak dijalankan lewat PCRemote.exe / start.bat");
            }
            crate::say!("Restart requested from this PC; restarting.");
            log("Agent dimulai ulang dari dashboard", "warn");
            quit(RESTART, 500);
            answer(json!({ "ok": true, "restart": true }))
        }
        "/api/update/check" => {
            app.check_update().await;
            let text = app.check_text();
            let l = app.live.lck();
            answer(json!({ "ok": l.checked.as_ref().is_some_and(|c| c.1.is_empty()), "update": l.update, "text": text }))
        }
        "/api/update" => start_update(app),
        "/revoke" => {
            let old = std::mem::take(&mut *app.clients.lck());
            app.live.lck().code = new_code();
            log("Kode baru dibuat, semua HP diputus", "warn");
            for c in old {
                c.send(&json!({ "t": "error", "m": "New lock code — pair again on the phone" }));
                c.close(1000, "");
            }
            tokio::spawn(app.announce(true));
            answer(json!({ "ok": true }))
        }
        "/api/send-files" => {
            let b = body(req, 64 * 1024).await;
            let paths: Vec<String> = b["paths"].as_array().into_iter().flatten().filter_map(|p| p.as_str().map(String::from)).take(50).collect();
            let phones: Vec<AnyPhone> = app.phones().into_iter().map(|c| c as AnyPhone).collect();
            let error = if paths.is_empty() { "tidak ada file" } else if phones.is_empty() { "tidak ada HP yang tersambung" } else { "" };
            if !error.is_empty() {
                return answer(json!({ "ok": false, "error": error }));
            }
            let r = json!({ "ok": true, "phones": phones.len(), "files": paths.len() });
            tokio::spawn(async move {
                let (_, ok) = app.files.send_paths(&paths, &phones).await;
                crate::say!("Send to: {ok} kiriman ke HP selesai");
            });
            answer(r)
        }
        "/api/autostart" => {
            let want = body(req, 4096).await["on"] == true;
            let error = match autostart::set(want).await {
                Ok(v) => {
                    let done = v["available"] != false && v["on"] == want;
                    let why = v["reason"].as_str().unwrap_or("status tidak berubah").to_string();
                    app.autostart.set(v);
                    log(if want { "Mulai otomatis dinyalakan" } else { "Mulai otomatis dimatikan" }, "info");
                    (!done).then_some(why)
                }
                Err(e) => {
                    app.autostart.refresh().await;
                    Some(crate::js::cut(&e, 240))
                }
            };
            let mut r = json!({ "ok": error.is_none(), "autostart": app.autostart.public().0 });
            if let Some(e) = error {
                r["error"] = e.into();
            }
            answer(r)
        }
        _ => match path.strip_prefix("/api/device/") {
            Some(action) => {
                let id = text(&body(req, 4096).await["id"]);
                let name = app.devices.lck().name(&id).unwrap_or_else(|| "HP".into());
                let mut kicked = 0;
                match action {
                    "kick" => {
                        kicked = app.kick(&id, "Diputus dari PC");
                        log(&format!("{name} diputus dari dashboard"), "warn");
                    }
                    "block" => {
                        app.devices.lck().set_blocked(&id, true);
                        kicked = app.kick(&id, "blocked: HP ini diblokir di dashboard PC");
                        log(&format!("{name} diblokir"), "warn");
                    }
                    "unblock" => {
                        app.devices.lck().set_blocked(&id, false);
                        log(&format!("{name} dibuka blokirnya"), "info");
                    }
                    "forget" => {
                        app.devices.lck().forget(&id);
                        log(&format!("{name} dihapus dari daftar"), "info");
                    }
                    _ => {}
                }
                answer(json!({ "ok": true, "kicked": kicked }))
            }
            None => StatusCode::NOT_FOUND.into_response(),
        },
    }
}

fn start_update(app: App) -> Response {
    let mut l = app.live.lck();
    let no = if version().is_empty() {
        "Versi git: perbarui dengan git pull"
    } else if l.update.is_null() {
        "Tidak ada versi baru"
    } else if l.update["asset"].is_null() {
        "Rilis ini tidak punya paket Windows"
    } else {
        ""
    };
    if !no.is_empty() {
        return refuse(no);
    }
    if l.job.is_null() || l.job["phase"] == "error" {
        let target = l.update.clone();
        l.job = json!({ "phase": "download", "done": 0, "total": target["asset"]["size"] });
        tokio::spawn(async move {
            let tag = text(&target["tag"]);
            crate::say!("Updating to {tag} from {}", text(&target["asset"]["name"]));
            app.devices.lck().log(&format!("Memperbarui ke {tag}"), "warn");
            match update::stage(&target, |p| app.live.lck().job = p).await {
                Ok(()) => {
                    crate::say!("Update staged; exiting so apply-update.ps1 can swap the files.");
                    quit(0, 800);
                }
                Err(e) => {
                    crate::say!("Update failed: {e}");
                    app.devices.lck().log(&format!("Pembaruan gagal: {e}"), "warn");
                    app.live.lck().job = json!({ "phase": "error", "error": e });
                }
            }
        });
    }
    answer(json!({ "ok": true }))
}

// ---- start

async fn bind(first: u16) -> Option<(TcpListener, u16)> {
    // A test run stays inside this PC, so Windows Firewall has nothing to ask.
    let host = if dev() { "127.0.0.1" } else { "0.0.0.0" };
    for port in first..first + PORTS {
        if let Ok(l) = TcpListener::bind((host, port)).await {
            return Some((l, port));
        }
    }
    None
}

/// An agent (this one or the older Node one) that already answers on one of our ports.
async fn running_agent() -> Option<u16> {
    let ask = (PORT..PORT + PORTS).map(|port| async move {
        let url = format!("http://127.0.0.1:{port}/health");
        let up = web::blocking(move || web::get_json(&url, 1).is_ok_and(|v| v["ok"] == true && v["monitors"].is_array())).await;
        (up == Some(true)).then_some(port)
    });
    futures_util::future::join_all(ask).await.into_iter().flatten().next()
}

fn first_instance() -> bool {
    // Never closed: the name is taken for as long as we run.
    let made = unsafe { CreateMutexW(None, true, w!("Local\\PCRemote.Agent")) };
    made.is_err() || unsafe { GetLastError() } != ERROR_ALREADY_EXISTS
}

/// Exactly one rule names this program or port. Agents up to 1.7 added one more at every
/// start, so there can be hundreds.
fn one_rule(listing: &str, sign: &str) -> bool {
    listing.to_lowercase().matches(&sign.to_lowercase()).count() == 1
}

/// One firewall rule for this exe and one for the port. Before we listen: otherwise
/// Windows asks the user, and a "Cancel" there would lock phones out for good.
async fn open_firewall(port: u16) {
    let exe = env::current_exe().unwrap_or_default().to_string_lossy().into_owned();
    let port = port.to_string();
    let (program, local) = (format!("program={exe}"), format!("localport={port}"));
    let rule = |name: &'static str, sign: String, what: Vec<String>| async move {
        let have = run("netsh.exe", &["advfirewall", "firewall", "show", "rule", name, "verbose"], 5).await;
        if one_rule(&have.stdout, &sign) {
            return;
        }
        // Without admin rights both of these do nothing.
        run("netsh.exe", &["advfirewall", "firewall", "delete", "rule", name], 20).await;
        let mut args = vec!["advfirewall", "firewall", "add", "rule", name, "dir=in", "action=allow", "enable=yes", "profile=any"];
        args.extend(what.iter().map(String::as_str));
        run("netsh.exe", &args, 5).await;
    };
    tokio::join!(rule("name=PC Remote", exe, vec![program]), rule("name=PC Remote Port", port, vec!["protocol=TCP".into(), local]));
}

/// The icon next to the clock when no PCRemote.exe shows one (start.bat).
async fn tray(port: u16) {
    let dir = agent_dir();
    let mut c = hidden("powershell.exe");
    c.args(["-NoProfile", "-STA", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File"])
        .arg(dir.join("tray.ps1"))
        .args(["-ParentPid", &std::process::id().to_string(), "-Icon"])
        .arg(dir.join("icon.ico"))
        .args(["-Dashboard", &format!("http://127.0.0.1:{port}/")])
        .stdout(Stdio::piped());
    let Ok(mut child) = spawn_owned(&mut c) else { return };
    let Some(out) = child.stdout.take() else { return };
    let mut lines = BufReader::new(out).lines();
    while let Ok(Some(l)) = lines.next_line().await {
        if l.trim() == "EXIT" {
            exit(0);
        }
    }
}

/// Every 30 s: addresses, tunnels, announcement. A long gap means the PC slept.
async fn watch(app: App, tunnels: Arc<Tunnels>) {
    let mut last = now_ms();
    loop {
        tokio::time::sleep(Duration::from_secs(30)).await;
        let now = now_ms();
        if now - last > 90_000.0 {
            crate::say!("PC woke from sleep; restarting tunnels");
            tunnels.restart_all();
        }
        last = now;
        app.live.lck().lan = lan_addresses();
        tunnels.check(&|s| app.tunnels_changed(s)).await;
        app.announce(false).await;
    }
}

fn banner(app: App) {
    let lan = if app.live.lck().lan.is_empty() { "no network yet" } else { "ready" };
    crate::say!(
        "==============================================\n  PC Remote agent is running\n  {}\n  Pair code:    open the tray dashboard\n  Dashboard:    open the tray icon\n  Local Wi-Fi:  {lan}\n  Internet:     starting\n==============================================",
        dashboard::PROJECT_URL
    );
}

pub async fn main() {
    let _ = unsafe { SetProcessDpiAwareness(PROCESS_PER_MONITOR_DPI_AWARE) };
    if !dev() {
        if !first_instance() {
            crate::say!("PC Remote is already running.");
            return;
        }
        if let Some(port) = running_agent().await {
            crate::say!("PC Remote is already running on port {port}.");
            return;
        }
    }
    let app = Shared::new();
    let result = app.live.lck().result.clone();
    if !result.is_null() {
        let tag = text(&result["tag"]);
        let line = if result["ok"] == true { format!("Diperbarui ke {tag}") } else { format!("Pembaruan ke {tag} gagal (versi lama dipakai)") };
        app.devices.lck().log(&line, "warn");
    }

    let first = env::var("PCREMOTE_PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(PORT);
    if !dev() {
        open_firewall(first).await;
    }
    let Some((listener, port)) = bind(first).await else {
        crate::say!("No free port between {first} and {}.", first + PORTS - 1);
        exit(1);
    };
    app.port.store(port, Relaxed);
    let listener = listener.tap_io(|tcp| {
        let s = socket2::SockRef::from(&*tcp);
        let _ = s.set_tcp_nodelay(true);
        let _ = s.set_tcp_keepalive(&socket2::TcpKeepalive::new().with_time(Duration::from_secs(15)));
    });
    std::thread::spawn(move || pictures::run(app));
    banner(app);
    if online() {
        let tunnels = Tunnels::start(port, |s| app.tunnels_changed(s));
        tokio::spawn(watch(app, tunnels));
    }
    if !dev() {
        tokio::spawn(settle_in(app, port));
    }
    let routes = Router::new().fallback(handle).with_state(app).into_make_service_with_connect_info::<SocketAddr>();
    if let Err(e) = axum::serve(listener, routes).await {
        crate::say!("server: {e}");
        exit(1);
    }
}

/// Everything that touches the rest of the PC.
async fn settle_in(app: App, port: u16) {
    if env_is("PCREMOTE_TRAY", "1") {
        let _ = unsafe { ShowWindow(GetConsoleWindow(), SW_HIDE) };
    }
    if !env_is("PCREMOTE_LAUNCHER", "1") {
        tokio::spawn(tray(port));
    }
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(20)).await;
        apps::warm().await;
    });
    if !version().is_empty() {
        tokio::spawn(async move {
            loop {
                app.check_update().await;
                tokio::time::sleep(Duration::from_secs(6 * 3600)).await;
            }
        });
    }
    launch("adb.exe", &["reverse", &format!("tcp:{port}"), &format!("tcp:{port}")]); // USB debugging, if any
    dashboard::install_sendto(port).await;
    // The folder moved since autostart was switched on, or it still has the old form.
    let a = app.autostart.refresh().await;
    if a["on"] == true && (a["stale"] == true || (a["upgrade"] == true && autostart::helper_buildable())) {
        if let Ok(v) = autostart::set(true).await {
            app.autostart.set(v);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_missing_or_repeated_firewall_rule_is_noticed() {
        let rule = "Rule Name: PC Remote\r\nProgram: D:\\PCRemote\\runtime\\agent\\pcremote-agent.exe\r\n";
        let exe = "d:\\pcremote\\runtime\\agent\\PCRemote-agent.exe";
        assert!(one_rule(rule, exe));
        assert!(!one_rule("No rules match the specified criteria.", exe));
        assert!(!one_rule(&rule.repeat(3), exe));
        assert!(!one_rule("Program: D:\\PCRemote\\runtime\\node.exe", exe));
    }
}
