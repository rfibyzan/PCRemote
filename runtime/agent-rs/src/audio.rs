//! PC sound for the phones that turned it on.
//!
//! PCRemoteAudio.exe (WASAPI loopback, s16le) -> ffmpeg (Opus in Ogg) -> "PA" packets.
//! One capture for all listeners, only while someone listens.
use crate::audioproto::*;
use crate::js::Lock;
use crate::phone::AnyPhone;
use crate::proc::{agent_dir, compile, find_csc, hidden, mtime, run, spawn_owned};
use serde_json::json;
use std::{path::PathBuf, process::Stdio, sync::{Arc, Mutex}, time::{Duration, Instant}};
use tokio::{io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader}, task::AbortHandle};

/// A phone that cannot keep up loses packets instead of falling behind.
const MAX_BUFFERED: usize = 128 * 1024;

#[derive(Default)]
struct State {
    listeners: Vec<AnyPhone>,
    task: Option<AbortHandle>,
    running: bool,
    kbps: u32,
    crashes: Vec<Instant>,
    error: String,
}

#[derive(Default)]
pub struct Audio(Mutex<State>);

impl State {
    fn wanted_kbps(&self) -> u32 {
        audio_kbps(self.listeners.iter().map(|p| p.link()))
    }
    fn halt(&mut self) {
        self.running = false;
        if let Some(t) = self.task.take() {
            t.abort();
        }
    }
    fn tell(&self, phone: &AnyPhone) {
        let on = self.listeners.iter().any(|p| p.id() == phone.id());
        let mut m = json!({ "t": "audio", "on": on, "running": self.running });
        if on && !self.running && !self.error.is_empty() {
            m["error"] = self.error.clone().into();
        }
        phone.send(&m);
    }
    fn tell_all(&self) {
        self.listeners.iter().for_each(|p| self.tell(p));
    }
}

impl Audio {
    /// The phone's switch.
    pub fn set(self: &Arc<Self>, phone: &AnyPhone, on: bool) {
        let mut s = self.0.lck();
        s.listeners.retain(|p| p.id() != phone.id());
        if on {
            s.listeners.push(phone.clone());
        }
        if s.listeners.is_empty() {
            if s.task.is_some() {
                crate::say!("audio: tidak ada HP yang mendengar, berhenti");
            }
            s.halt();
        } else {
            self.tune(&mut s);
        }
        s.tell(phone);
    }

    pub fn drop_phone(self: &Arc<Self>, id: u64) {
        let mut s = self.0.lck();
        let before = s.listeners.len();
        s.listeners.retain(|p| p.id() != id);
        if s.listeners.is_empty() {
            s.halt();
        } else if s.listeners.len() != before {
            self.tune(&mut s);
        }
    }

    /// (Re)start when nothing runs or the listeners' links want another bitrate.
    fn tune(self: &Arc<Self>, s: &mut State) {
        let kbps = s.wanted_kbps();
        if s.task.is_some() && s.kbps == kbps {
            return;
        }
        s.halt();
        s.crashes.clear();
        s.error.clear();
        s.kbps = kbps;
        s.task = Some(tokio::spawn(self.clone().run(kbps)).abort_handle());
    }

    fn fail(&self, msg: String) {
        crate::say!("audio: {msg}");
        let mut s = self.0.lck();
        s.error = msg;
        s.running = false;
        s.task = None;
        s.tell_all();
    }

    async fn run(self: Arc<Self>, kbps: u32) {
        let Some(bin) = crate::webcam::find_ffmpeg() else { return self.fail("ffmpeg tidak ditemukan di PC".into()) };
        let helper = match ensure_helper().await {
            Ok(h) => h,
            Err(e) => return self.fail(e),
        };
        let encoder = pick_encoder(&run(&bin, &["-hide_banner", "-encoders"], 15).await.stdout);
        if encoder.is_empty() {
            return self.fail("ffmpeg PC ini tidak punya encoder Opus".into());
        }
        let mut seq = 0;
        loop {
            let started = Instant::now();
            let end = self.capture(&helper, &bin, encoder, kbps, &mut seq).await;
            self.0.lck().running = false;
            match end {
                Err(e) => return self.fail(e),
                Ok((3, _)) => {
                    crate::say!("audio: output device berubah, mulai ulang capture");
                    tokio::time::sleep(Duration::from_millis(300)).await;
                }
                Ok((code, why)) => {
                    let why = if why.is_empty() { format!("keluar ({code})") } else { why };
                    let crashes = {
                        let mut s = self.0.lck();
                        s.crashes.retain(|t| t.elapsed() < Duration::from_secs(60));
                        s.crashes.push(Instant::now());
                        s.crashes.len()
                    };
                    if crashes > 3 || started.elapsed() < Duration::from_millis(1500) {
                        return self.fail(format!("capture suara berhenti: {why}"));
                    }
                    crate::say!("audio: capture berhenti ({why}), mulai ulang");
                    tokio::time::sleep(Duration::from_secs(1)).await;
                }
            }
        }
    }

    /// Runs until the capture helper ends: Ok((exit code, its last words)).
    async fn capture(&self, helper: &PathBuf, bin: &PathBuf, encoder: &str, kbps: u32, seq: &mut u32) -> Result<(i32, String), String> {
        let mut hp = spawn_owned(hidden(helper).stdout(Stdio::piped()).stderr(Stdio::piped())).map_err(|e| format!("helper suara gagal jalan: {e}"))?;
        let mut pcm = hp.stdout.take().ok_or("helper suara: tanpa pipa")?;
        let mut lines = BufReader::new(hp.stderr.take().ok_or("helper suara: tanpa pipa")?).lines();
        let mut words = String::new();
        let rate = loop {
            match lines.next_line().await {
                Ok(Some(l)) => match parse_fmt(&l) {
                    Some(r) => break r,
                    None if l.trim().is_empty() => {}
                    None => words = l.trim().into(),
                },
                _ => return Ok((exit_code(&mut hp).await, words)),
            }
        };
        let mut ff = spawn_owned(hidden(bin).args(ffmpeg_args(rate, kbps, encoder)).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()))
            .map_err(|e| format!("ffmpeg suara gagal jalan: {e}"))?;
        let (Some(mut to), Some(mut from), Some(mut err)) = (ff.stdin.take(), ff.stdout.take(), ff.stderr.take()) else {
            return Err("ffmpeg suara: tanpa pipa".into());
        };
        {
            let mut s = self.0.lck();
            s.running = true;
            s.error.clear();
            crate::say!("audio: jalan ({rate} Hz -> Opus {kbps} kbps, {encoder}, {} HP)", s.listeners.len());
            s.tell_all();
        }
        let feed = async {
            let _ = tokio::io::copy(&mut pcm, &mut to).await;
            let _ = to.shutdown().await;
        };
        let speak = async {
            let (mut ogg, mut buf) = (OggDepacketizer::default(), vec![0u8; 8192]);
            while let Ok(n @ 1..) = from.read(&mut buf).await {
                ogg.push(&buf[..n], |p| {
                    let packet = [&audio_header(*seq), p].concat();
                    *seq += 1;
                    for phone in self.0.lck().listeners.iter().filter(|p| p.open() && p.buffered() <= MAX_BUFFERED) {
                        phone.send_bin(packet.clone());
                    }
                });
            }
        };
        let ffmpeg_words = async {
            let mut all = String::new();
            let _ = err.read_to_string(&mut all).await;
            all.lines().map(str::trim).rfind(|l| !l.is_empty()).unwrap_or("").to_string()
        };
        let helper_words = async {
            while let Ok(Some(l)) = lines.next_line().await {
                if !l.trim().is_empty() {
                    words = l.trim().into();
                }
            }
        };
        tokio::select! {
            // The helper stopped: its exit code says why.
            () = async { tokio::join!(feed, helper_words); } => {}
            (_, w) = async { tokio::join!(speak, ffmpeg_words) } => {
                return Err(format!("ffmpeg suara berhenti: {w}").trim_end_matches([':', ' ']).into());
            }
        }
        Ok((exit_code(&mut hp).await, words))
    }
}

async fn exit_code(p: &mut tokio::process::Child) -> i32 {
    let done = tokio::time::timeout(Duration::from_secs(2), p.wait()).await;
    done.ok().and_then(Result::ok).and_then(|c| c.code()).unwrap_or(1)
}

/// PCRemoteAudio.exe, compiled here with csc when it is missing or older than its source.
async fn ensure_helper() -> Result<PathBuf, String> {
    let dir = agent_dir().join("audio");
    let (exe, src) = (dir.join("PCRemoteAudio.exe"), dir.join("PCRemoteAudio.cs"));
    let have = exe.is_file();
    if have && mtime(&exe) >= mtime(&src) {
        return Ok(exe);
    }
    let made = match find_csc() {
        None => Err("csc.exe (.NET Framework 4) tidak ada di PC".to_string()),
        Some(csc) => {
            let args = |out: &str| {
                let mut a: Vec<String> = ["/nologo", "/noconfig", "/target:exe", "/platform:x64", "/optimize+", "/r:System.dll"].map(String::from).to_vec();
                a.extend([format!("/out:{out}"), src.to_string_lossy().into_owned()]);
                a
            };
            compile(&csc, &exe, args).await.map_err(|e| format!("helper suara: {e}"))
        }
    };
    if have { Ok(exe) } else { made.map(|()| exe) }
}
