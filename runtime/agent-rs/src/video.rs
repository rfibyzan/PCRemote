//! H.264 / HEVC screen stream, one ffmpeg per phone that asks for it.
//!
//! phone {t:"video", on, fps?, kbps?, width?, hevcWidth?} -> {t:"videoState", ...} and "PV"
//! packets. Whatever goes wrong ends in {on:false, reason} and the phone is back on JPEG.
use crate::js::{truthy, Lock};
use crate::phone::{AnyPhone, View};
use crate::proc::{hidden, run, spawn_owned};
use crate::videoenc::*;
use futures_util::future::BoxFuture;
use serde_json::{json, Value};
use std::{collections::HashMap, process::Stdio, sync::{Arc, Mutex}, time::{Duration, Instant}};
use tokio::{io::AsyncReadExt, task::AbortHandle};

/// ddagrab that opened but shows nothing for this long (secure desktop, odd driver).
const FIRST_FRAME: Duration = Duration::from_secs(5);

/// ffmpeg, or a stand-in for tests.
pub trait Engine: Send + Sync {
    fn found(&self) -> bool;
    /// Encoder set by the user, "" = choose.
    fn forced(&self) -> String;
    fn works<'a>(&'a self, encoder: &'a str) -> BoxFuture<'a, bool>;
    fn has_ddagrab(&self) -> BoxFuture<'_, bool>;
    fn outputs(&self) -> Arc<Vec<DxgiOutput>>;
    fn start(&self, args: &[String]) -> Result<Box<dyn Feed>, String>;
}

/// One running ffmpeg; dropping it stops it.
pub trait Feed: Send {
    /// Bytes read, 0 at the end.
    fn read<'a>(&'a mut self, buf: &'a mut [u8]) -> BoxFuture<'a, usize>;
    /// Why it ended.
    fn reason(&mut self) -> BoxFuture<'_, String>;
}

struct State {
    want: bool,
    req: VideoRequest,
    /// Bumped on every stop or restart: an older task may no longer send.
    gen: u64,
    task: Option<(View, VideoRequest, AbortHandle)>,
    active: bool,
    codec: &'static str,
    /// Last videoState, repeated only when it changed.
    announced: String,
    bad_encoders: Vec<String>,
    dda_failed: bool,
    crashes: Vec<Instant>,
    why: String,
    wait_key: bool,
    seq: u32,
}

/// The video of one phone.
pub struct Stream {
    engine: Arc<dyn Engine>,
    st: Mutex<State>,
}

enum End {
    /// Try again now, with what was learned.
    Again,
    Later,
    Fail(String),
    Off,
}

impl Stream {
    pub fn new(engine: Arc<dyn Engine>) -> Arc<Self> {
        let st = State {
            want: false,
            req: VideoRequest::from_msg(&Value::Null),
            gen: 0,
            task: None,
            active: false,
            codec: "h264",
            announced: String::new(),
            bad_encoders: vec![],
            dda_failed: false,
            crashes: vec![],
            why: String::new(),
            wait_key: true,
            seq: 0,
        };
        Arc::new(Self { engine, st: Mutex::new(st) })
    }

    /// Video replaces JPEG for this phone right now.
    pub fn active(&self) -> bool {
        let s = self.st.lck();
        s.active && s.want
    }

    fn halt(s: &mut State) -> bool {
        s.gen += 1;
        let ran = s.task.take().map(|t| t.2.abort()).is_some();
        std::mem::take(&mut s.active) || ran
    }

    /// {t:"video"} from the phone.
    pub fn request(self: &Arc<Self>, phone: &AnyPhone, msg: &Value) {
        {
            let mut s = self.st.lck();
            s.want = truthy(&msg["on"]);
            if !s.want {
                Self::halt(&mut s);
                phone.send(&json!({ "t": "videoState", "on": false, "codec": s.codec }));
                return;
            }
            s.req = VideoRequest::from_msg(msg);
            s.bad_encoders.clear();
            s.dda_failed = false;
            s.crashes.clear();
            s.why.clear();
        }
        self.sync(phone);
    }

    /// Start, restart (other monitor or numbers) or stop, as the phone's state asks.
    pub fn sync(self: &Arc<Self>, phone: &AnyPhone) {
        let mut s = self.st.lck();
        if !s.want || !phone.wants_screen() {
            if Self::halt(&mut s) {
                phone.send(&json!({ "t": "videoState", "on": false, "codec": s.codec }));
            }
            return;
        }
        let Some(view) = phone.view() else {
            drop(s);
            return self.fail(phone, None, "monitor tidak ditemukan");
        };
        if s.task.as_ref().is_some_and(|(v, r, _)| *v == view && *r == s.req) {
            return;
        }
        // Still "active": the old picture stays until the new stream's first frame.
        if let Some((_, _, old)) = s.task.take() {
            old.abort();
        }
        s.gen += 1;
        let (gen, req) = (s.gen, s.req.clone());
        let task = tokio::spawn(self.clone().run(phone.clone(), gen, view, req.clone()));
        s.task = Some((view, req, task.abort_handle()));
    }

    pub fn stop(&self) {
        let mut s = self.st.lck();
        s.want = false;
        Self::halt(&mut s);
    }

    fn fail(&self, phone: &AnyPhone, gen: Option<u64>, reason: &str) {
        let mut s = self.st.lck();
        if gen.is_some_and(|g| g != s.gen) {
            return;
        }
        crate::say!("video: {reason}");
        s.want = false;
        Self::halt(&mut s);
        phone.send(&json!({ "t": "videoState", "on": false, "codec": s.codec, "reason": reason }));
    }

    /// First encoder for this request that works here and did not fail before.
    async fn pick(&self, req: &VideoRequest) -> Option<String> {
        let forced = self.engine.forced();
        let list = if !forced.is_empty() && (codec_of(&forced) == "h264" || req.hevc_width > 0) {
            vec![forced]
        } else {
            req.candidates().into_iter().map(String::from).collect()
        };
        let bad = self.st.lck().bad_encoders.clone();
        for e in list.into_iter().filter(|e| !bad.contains(e)) {
            if self.engine.works(&e).await {
                return Some(e);
            }
        }
        None
    }

    async fn run(self: Arc<Self>, phone: AnyPhone, gen: u64, view: View, req: VideoRequest) {
        if !self.engine.found() {
            return self.fail(&phone, Some(gen), "ffmpeg tidak ditemukan di PC");
        }
        let dda = self.engine.has_ddagrab().await;
        loop {
            let Some(encoder) = self.pick(&req).await else {
                let why = match &*self.st.lck().why {
                    "" => String::new(),
                    w => format!(" ({w})"),
                };
                return self.fail(&phone, Some(gen), &format!("tidak ada encoder H.264 yang jalan di ffmpeg PC ini{why}"));
            };
            match self.play(&phone, gen, &view, &req, &encoder, dda).await {
                End::Again => {}
                End::Later => tokio::time::sleep(Duration::from_millis(400)).await,
                End::Fail(why) => return self.fail(&phone, Some(gen), &why),
                End::Off => return,
            }
        }
    }

    /// One ffmpeg from start to end.
    async fn play(&self, phone: &AnyPhone, gen: u64, view: &View, req: &VideoRequest, encoder: &str, dda: bool) -> End {
        let failed = self.st.lck().dda_failed;
        let outputs = if dda { self.engine.outputs() } else { Arc::default() };
        let target = choose_capture(dda, failed, &view.rect, &outputs, &std::env::var("PCREMOTE_CAPTURE").unwrap_or_default());
        if let Err(why) = &target {
            crate::say!("video: pakai gdigrab ({why})");
        }
        let (args, (w, h)) = capture_args(encoder, &view.rect, req, target.as_ref().ok());
        let capture = if target.is_ok() { "ddagrab" } else { "gdigrab" };
        let (label, codec) = (format!("{capture}+{}", encoder_label(encoder)), codec_of(encoder));
        let mut feed = match self.engine.start(&args) {
            Ok(f) => f,
            Err(e) => return End::Fail(format!("ffmpeg gagal jalan: {e}")),
        };
        let started = Instant::now();
        let state = json!({ "t": "videoState", "on": true, "codec": codec, "encoder": label, "capture": capture, "w": w, "h": h, "mon": view.id() });
        let (budget, cap) = video_budget(req.kbps);
        self.st.lck().wait_key = true;

        let on_au = |au: AccessUnit| {
            let mut s = self.st.lck();
            if s.gen != gen || !phone.open() {
                return;
            }
            let fresh = !s.active || s.codec != codec;
            let text = state.to_string();
            if !s.active || s.announced != text {
                phone.send(&state);
            }
            (s.active, s.codec, s.announced) = (true, codec, text);
            if fresh {
                crate::say!("video: {label} {w}x{h} {}fps {}kbps (monitor {})", req.fps, req.kbps, view.id());
                phone.video_started(codec, &format!("{label}, {w}x{h}"));
            }
            let sent = should_send(&mut s.wait_key, au.key, phone.buffered(), budget, cap);
            if sent {
                s.seq += 1;
                let (cx, cy, _) = crate::screen::cursor_on(&view.rect);
                let header = video_header(&VideoMeta {
                    mon: view.mon,
                    w: view.rect.w().into(),
                    h: view.rect.h().into(),
                    cursor: (cx, cy),
                    key: au.key,
                    config: au.config,
                    hevc: codec == "hevc",
                    seq: s.seq,
                });
                phone.send_bin([&header, &au.data[..]].concat());
            }
            phone.video_frame(sent, au.data.len());
        };

        let (mut demux, mut frames, mut buf) = (FlvDemuxer::default(), 0u64, vec![0u8; 64 * 1024]);
        let why = loop {
            let read = feed.read(&mut buf);
            let n = if frames == 0 && target.is_ok() {
                match tokio::time::timeout_at((started + FIRST_FRAME).into(), read).await {
                    Ok(n) => n,
                    Err(_) => break format!("tidak ada frame dalam {} detik", FIRST_FRAME.as_secs()),
                }
            } else {
                read.await
            };
            if n == 0 {
                break feed.reason().await;
            }
            let pushed = demux.push(&buf[..n], |au| {
                frames += 1;
                on_au(au);
            });
            if let Err(e) = pushed {
                break e.into();
            }
        };
        drop(feed);

        let mut s = self.st.lck();
        if s.gen != gen {
            return End::Off;
        }
        if !phone.wants_screen() {
            Self::halt(&mut s);
            phone.send(&json!({ "t": "videoState", "on": false, "codec": s.codec }));
            return End::Off;
        }
        if frames == 0 {
            if target.is_ok() {
                crate::say!("video: ddagrab gagal ({why}), pindah ke gdigrab");
                s.dda_failed = true;
            } else {
                crate::say!("video: {encoder} gagal ({why}), coba encoder lain");
                s.bad_encoders.push(encoder.into());
                s.why = crate::js::cut(&format!("{}: {why}", encoder_label(encoder)), 160);
            }
            if std::mem::take(&mut s.active) {
                phone.send(&json!({ "t": "videoState", "on": false, "codec": s.codec, "restarting": true }));
            }
            return End::Again;
        }
        s.crashes.retain(|t| t.elapsed() < Duration::from_secs(30));
        s.crashes.push(Instant::now());
        if s.crashes.len() > 3 || started.elapsed() < Duration::from_millis(1500) {
            if codec != "hevc" {
                return End::Fail(format!("ffmpeg berhenti: {why}"));
            }
            // HEVC keeps dying: H.264 gets its own chance before JPEG.
            crate::say!("video: {encoder} berhenti ({why}), coba encoder lain");
            s.bad_encoders.push(encoder.into());
            s.crashes.clear();
            return End::Again;
        }
        crate::say!("video: ffmpeg berhenti ({why}), mulai ulang");
        End::Later
    }
}

// ---- the real ffmpeg

#[derive(Default)]
pub struct Ffmpeg {
    known: Mutex<HashMap<String, bool>>,
}

impl Ffmpeg {
    /// Asked once per run of the agent.
    async fn once(&self, key: &str, args: &[String], ok: impl Fn(crate::proc::Done) -> bool) -> bool {
        if let Some(v) = self.known.lck().get(key) {
            return *v;
        }
        let Some(bin) = crate::webcam::find_ffmpeg() else { return false };
        let v = ok(run(bin, args, 12).await);
        self.known.lck().insert(key.into(), v);
        v
    }
}

impl Engine for Ffmpeg {
    fn found(&self) -> bool {
        crate::webcam::find_ffmpeg().is_some()
    }
    fn forced(&self) -> String {
        std::env::var("PCREMOTE_H264_ENCODER").unwrap_or_default().trim().into()
    }
    fn works<'a>(&'a self, encoder: &'a str) -> BoxFuture<'a, bool> {
        Box::pin(async move { self.once(encoder, &probe_args(encoder), |r| r.ok).await })
    }
    fn has_ddagrab(&self) -> BoxFuture<'_, bool> {
        Box::pin(async { self.once("ddagrab", &["-hide_banner", "-filters"].map(String::from), |r| r.ok && has_ddagrab(&r.stdout)).await })
    }
    fn outputs(&self) -> Arc<Vec<DxgiOutput>> {
        crate::screen::dxgi_outputs()
    }
    fn start(&self, args: &[String]) -> Result<Box<dyn Feed>, String> {
        let bin = crate::webcam::find_ffmpeg().ok_or("ffmpeg tidak ditemukan di PC")?;
        let mut child = spawn_owned(hidden(bin).args(args).stdout(Stdio::piped()).stderr(Stdio::piped())).map_err(|e| e.to_string())?;
        let (Some(out), Some(mut err)) = (child.stdout.take(), child.stderr.take()) else { return Err("tanpa pipa".into()) };
        // Read all the time, so ffmpeg never waits on a full pipe; the last lines matter.
        let log = tokio::spawn(async move {
            let (mut tail, mut buf) = (vec![], [0u8; 1024]);
            while let Ok(n @ 1..) = err.read(&mut buf).await {
                tail.extend_from_slice(&buf[..n]);
                tail.drain(..tail.len().saturating_sub(4000));
            }
            String::from_utf8_lossy(&tail).into_owned()
        });
        Ok(Box::new(Running { child, out, log }))
    }
}

struct Running {
    child: tokio::process::Child,
    out: tokio::process::ChildStdout,
    log: tokio::task::JoinHandle<String>,
}

impl Feed for Running {
    fn read<'a>(&'a mut self, buf: &'a mut [u8]) -> BoxFuture<'a, usize> {
        Box::pin(async move { self.out.read(buf).await.unwrap_or(0) })
    }
    fn reason(&mut self) -> BoxFuture<'_, String> {
        Box::pin(async move {
            let done = tokio::time::timeout(Duration::from_secs(2), async { (self.child.wait().await, (&mut self.log).await) }).await;
            let (code, log) = done.map_or((None, String::new()), |(c, l)| (c.ok().and_then(|c| c.code()), l.unwrap_or_default()));
            match ffmpeg_reason(&log) {
                r if r.is_empty() => format!("ffmpeg keluar ({})", code.unwrap_or(1)),
                r => r,
            }
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::phone::fake::FakePhone;
    use tokio::sync::mpsc;

    fn flv(tag: &[u8]) -> Vec<u8> {
        let mut b = b"FLV\x01\x01\x00\x00\x00\x09\x00\x00\x00\x00\x09\x00\x00".to_vec();
        b.push(tag.len() as u8);
        b.extend([0; 7]);
        b.extend(tag);
        b.extend([0; 4]);
        b
    }

    fn keyframe(encoder: &str) -> Vec<u8> {
        if encoder.starts_with("hevc") {
            flv(b"\x93hvc1\x00\x00\x00\x03\x26\x01\xaf")
        } else {
            flv(b"\x17\x01\x00\x00\x00\x00\x00\x00\x03\x65\x88\x84")
        }
    }

    /// What one started stand-in ffmpeg looks like from outside.
    struct Run {
        encoder: String,
        scale: String,
        capture: String,
        tx: mpsc::UnboundedSender<Vec<u8>>,
    }

    impl Run {
        fn play(&self) {
            self.tx.send(keyframe(&self.encoder)).unwrap();
        }
        fn die(self) {}
    }

    struct Pc {
        working: Vec<&'static str>,
        dda: bool,
        forced: &'static str,
        runs: Mutex<Vec<Run>>,
    }

    struct FakeFeed(mpsc::UnboundedReceiver<Vec<u8>>);

    impl Feed for FakeFeed {
        fn read<'a>(&'a mut self, buf: &'a mut [u8]) -> BoxFuture<'a, usize> {
            Box::pin(async {
                let b = self.0.recv().await.unwrap_or_default();
                buf[..b.len()].copy_from_slice(&b);
                b.len()
            })
        }
        fn reason(&mut self) -> BoxFuture<'_, String> {
            Box::pin(async { "mati".into() })
        }
    }

    impl Engine for Pc {
        fn found(&self) -> bool {
            true
        }
        fn forced(&self) -> String {
            self.forced.into()
        }
        fn works<'a>(&'a self, e: &'a str) -> BoxFuture<'a, bool> {
            Box::pin(async move { self.working.contains(&e) })
        }
        fn has_ddagrab(&self) -> BoxFuture<'_, bool> {
            Box::pin(async { self.dda })
        }
        fn outputs(&self) -> Arc<Vec<DxgiOutput>> {
            let rect = crate::plan::Rect { left: 0, top: 0, right: 1920, bottom: 1080 };
            Arc::new(vec![DxgiOutput { idx: 0, rect, rotation: 1, attached: true }])
        }
        fn start(&self, args: &[String]) -> Result<Box<dyn Feed>, String> {
            let after = |k: &str| args[args.iter().position(|a| a == k).unwrap() + 1].clone();
            let vf = after("-vf");
            let scale = vf.split("scale=").nth(1).unwrap().split(':').next().unwrap().into();
            let (tx, rx) = mpsc::unbounded_channel();
            self.runs.lck().push(Run { encoder: after("-c:v"), scale, capture: if vf.contains("hwdownload") { "ddagrab" } else { "gdigrab" }.into(), tx });
            Ok(Box::new(FakeFeed(rx)))
        }
    }

    struct Rig {
        pc: Arc<Pc>,
        hp: Arc<FakePhone>,
        phone: AnyPhone,
        video: Arc<Stream>,
    }

    fn rig(working: &[&'static str]) -> Rig {
        rig_with(Pc { working: working.to_vec(), dda: false, forced: "", runs: Mutex::default() })
    }

    fn rig_with(pc: Pc) -> Rig {
        let (pc, hp) = (Arc::new(pc), FakePhone::new(1));
        Rig { video: Stream::new(pc.clone()), phone: hp.clone(), hp, pc }
    }

    impl Rig {
        async fn ask(&self, hevc: bool) -> Run {
            let mut m = json!({ "on": true, "fps": 30, "kbps": 2000, "width": 1280 });
            if hevc {
                m["hevcWidth"] = 1920.into();
            }
            self.video.request(&self.phone, &m);
            self.started().await
        }
        /// The next ffmpeg this PC starts.
        async fn started(&self) -> Run {
            for _ in 0..400 {
                if let Some(r) = self.pc.runs.lck().pop() {
                    return r;
                }
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
            panic!("no ffmpeg started");
        }
        async fn settle(&self) {
            tokio::time::sleep(Duration::from_millis(30)).await;
        }
        fn state(&self) -> (bool, String, u64) {
            let s = self.hp.last("videoState");
            (s["on"] == true, crate::js::text(&s["codec"]), s["w"].as_u64().unwrap_or(0))
        }
        fn packet_codec(&self) -> u8 {
            self.hp.bin.lck().last().unwrap()[13]
        }
    }

    #[tokio::test]
    async fn hevc_when_the_phone_can_and_h264_when_it_asks_again_without() {
        let r = rig(&["hevc_nvenc", "h264_nvenc"]);
        let run = r.ask(true).await;
        assert_eq!((&*run.encoder, &*run.scale), ("hevc_nvenc", "1920"));
        assert!(!r.video.active(), "JPEG goes on until the first frame");
        run.play();
        r.settle().await;
        assert!(r.video.active());
        assert_eq!(r.state(), (true, "hevc".into(), 1920));
        assert_eq!(r.packet_codec(), 1);
        let run = r.ask(false).await;
        assert_eq!((&*run.encoder, &*run.scale), ("h264_nvenc", "1280"));
        run.play();
        r.settle().await;
        assert_eq!(r.state(), (true, "h264".into(), 1280));
        assert_eq!(r.packet_codec(), 0);
        assert_eq!(*r.hp.started.lck(), ["hevc", "h264"]);
    }

    #[tokio::test]
    async fn a_phone_without_hevc_never_gets_it() {
        let forced = Pc { working: vec!["hevc_nvenc", "h264_nvenc"], dda: false, forced: "hevc_nvenc", runs: Mutex::default() };
        for r in [rig(&["hevc_nvenc", "h264_nvenc"]), rig_with(forced)] {
            assert_eq!(r.ask(false).await.encoder, "h264_nvenc");
        }
    }

    #[tokio::test]
    async fn a_pc_without_an_hevc_encoder_uses_h264_at_its_own_width() {
        let run = rig(&["h264_amf"]).ask(true).await;
        assert_eq!((&*run.encoder, &*run.scale), ("h264_amf", "1280"));
    }

    #[tokio::test]
    async fn dying_hevc_falls_to_h264_and_then_to_jpeg() {
        let r = rig(&["hevc_nvenc", "h264_nvenc"]);
        let run = r.ask(true).await;
        run.play();
        r.settle().await;
        run.die();
        let run = r.started().await;
        assert_eq!(run.encoder, "h264_nvenc");
        run.play();
        r.settle().await;
        assert_eq!(r.state(), (true, "h264".into(), 1280));
        run.die();
        r.settle().await;
        assert_eq!(r.hp.last("videoState")["reason"], "ffmpeg berhenti: mati");
        assert!(!r.video.active());
    }

    #[tokio::test]
    async fn ddagrab_without_a_frame_moves_to_gdigrab_with_the_same_encoder() {
        let r = rig_with(Pc { working: vec!["h264_qsv", "libx264"], dda: true, forced: "", runs: Mutex::default() });
        let run = r.ask(false).await;
        assert_eq!((&*run.capture, &*run.encoder), ("ddagrab", "h264_qsv"));
        run.die();
        let run = r.started().await;
        assert_eq!((&*run.capture, &*run.encoder), ("gdigrab", "h264_qsv"));
        run.die();
        assert_eq!(r.started().await.encoder, "libx264", "then the next encoder");
    }

    #[tokio::test]
    async fn no_working_encoder_tells_why() {
        let r = rig(&["libx264"]);
        r.ask(false).await.die();
        r.settle().await;
        assert_eq!(r.hp.last("videoState")["reason"], "tidak ada encoder H.264 yang jalan di ffmpeg PC ini (libx264: mati)");
    }

    #[tokio::test]
    async fn follows_the_monitor_and_stops_with_the_screen() {
        let r = rig(&["libx264"]);
        let first = r.ask(false).await;
        first.play();
        r.settle().await;
        r.video.sync(&r.phone);
        r.settle().await;
        assert!(r.pc.runs.lck().is_empty(), "nothing changed, nothing restarts");
        r.hp.rect.lck().right = 1280;
        r.video.sync(&r.phone);
        let second = r.started().await;
        assert!(r.video.active(), "the old picture stays until the new one is there");
        assert!(first.tx.send(vec![1]).is_err(), "the old ffmpeg is gone");
        second.play();
        r.settle().await;
        let before = r.hp.bin.lck().len();
        r.hp.screen.store(false, std::sync::atomic::Ordering::SeqCst);
        r.video.sync(&r.phone);
        assert!(!r.state().0 && !r.video.active());
        let _ = second.tx.send(keyframe("h264"));
        r.settle().await;
        assert_eq!(r.hp.bin.lck().len(), before, "no late frames");
    }

    #[tokio::test]
    async fn a_full_socket_drops_frames_until_the_next_keyframe() {
        let r = rig(&["libx264"]);
        let run = r.ask(false).await;
        run.play();
        r.settle().await;
        r.hp.queued.store(5_000_000, std::sync::atomic::Ordering::SeqCst);
        run.tx.send(keyframe("h264")[13..].to_vec()).unwrap();
        r.settle().await;
        assert_eq!(r.hp.bin.lck().len(), 1);
        r.hp.queued.store(0, std::sync::atomic::Ordering::SeqCst);
        run.tx.send(keyframe("h264")[13..].to_vec()).unwrap();
        r.settle().await;
        assert_eq!(r.hp.bin.lck().len(), 2);
    }
}
