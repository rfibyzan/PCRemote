//! PC webcam -> JPEG frames: ffmpeg reads the DirectShow camera, one capture for all phones.
use crate::js::{Lock, clamp, round};
use crate::picture::Tune;
use crate::plan::has_word;
use crate::proc::{find_tool, hidden, run};
use std::{path::PathBuf, process::Stdio, sync::{Arc, Mutex}, time::{Duration, Instant}};
use tokio::{io::AsyncReadExt, process::Child, task::AbortHandle};

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Camera {
    pub name: String,
    /// "@device_pnp_..." when ffmpeg lists it.
    pub alt: String,
}

/// Text between the first pair of quotes, and what follows it.
fn quoted(line: &str) -> Option<(&str, &str)> {
    line.split_once('"')?.1.split_once('"').filter(|q| !q.0.is_empty())
}

/// `ffmpeg -list_devices true -f dshow` output, old and new format.
pub fn parse_dshow(out: &str) -> Vec<Camera> {
    let mut all: Vec<Camera> = vec![];
    let (mut video_section, mut on_camera) = (false, false);
    for line in out.lines().map(str::trim) {
        let low = line.to_ascii_lowercase();
        if low.contains("audio devices") {
            (video_section, on_camera) = (false, false);
        } else if low.contains("video devices") {
            video_section = true;
        } else if let Some((alt, _)) = low.find("alternative name").and_then(|i| quoted(&line[i..])) {
            if let (true, Some(c)) = (on_camera, all.last_mut()) {
                c.alt = alt.into();
            }
        } else if let Some((name, rest)) = quoted(line) {
            let rest = rest.trim_start().to_ascii_lowercase();
            let bare = rest.is_empty() && line.starts_with('"') && video_section;
            if rest.starts_with("(video)") || bare {
                all.push(Camera { name: name.into(), alt: String::new() });
                on_camera = true;
            } else if rest.starts_with("(audio)") {
                on_camera = false;
            }
        }
    }
    all
}

/// Real webcams first; infrared, virtual and phone cameras last.
pub fn camera_score(c: &Camera) -> i32 {
    let n = format!("{} {}", c.name, c.alt).to_lowercase();
    let any = |words: &[&str]| words.iter().any(|w| n.contains(w));
    // "usb cam", "usb-cam", "usbcam"
    let near = |a: &str| n.match_indices(a).any(|(i, _)| {
        let rest = &n[i + a.len()..];
        rest.starts_with("cam") || rest.chars().next().is_some_and(|c| rest[c.len_utf8()..].starts_with("cam"))
    });
    let mut s = 0;
    if any(&["webcam", "logitech", "c920", "c270", "c922"]) || near("usb") || near("life") || near("hd") {
        s += 12;
    }
    if any(&["integrated", "built-in", "builtin", "laptop", "front"]) {
        s += 8;
    }
    if any(&["camera", "webcam"]) {
        s += 4;
    }
    if has_word(&n, "ir") || any(&["infrared", "winmojis", "metadata", "virtual", "obs", "snap camera", "manycam", "droidcam", "nvidia broadcast"]) {
        s -= 25;
    }
    s
}

pub fn rank(mut list: Vec<Camera>) -> Vec<Camera> {
    list.sort_by_key(|c| -camera_score(c));
    list
}

pub fn capture_ids(c: &Camera) -> Vec<String> {
    let mut out = vec![];
    if !c.alt.is_empty() {
        out.push(c.alt.clone());
    }
    if !c.name.is_empty() && c.name != c.alt {
        out.push(c.name.clone());
    }
    out
}

/// (width, height) from a JPEG's frame header, (0, 0) when there is none.
pub fn jpeg_size(b: &[u8]) -> (u16, u16) {
    let be = |i: usize| u16::from_be_bytes([b[i], b[i + 1]]);
    let mut i = 2;
    while b.len() >= 10 && i < b.len() - 8 {
        match (b[i], b[i + 1]) {
            (0xff, 0xc0..=0xc2) => return (be(i + 7), be(i + 5)),
            (0xff, 0x01 | 0xd0..=0xd9) => i += 2,
            (0xff, _) => match be(i + 2) {
                0 | 1 => break,
                n => i += 2 + usize::from(n),
            },
            _ => i += 1,
        }
    }
    (0, 0)
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct CamQuality {
    pub width: f64,
    pub qv: f64,
    pub fps: f64,
}

pub fn cam_tune(b: CamQuality, t: &Tune) -> CamQuality {
    let q = clamp(round(t.q_step), -5.0, 8.0);
    let f = clamp(round(t.fps_step), -5.0, 10.0);
    CamQuality {
        width: clamp(round(b.width), 240.0, 1920.0),
        qv: clamp(round(b.qv - q * 2.0), 2.0, 14.0),
        fps: clamp(round(b.fps + f * 4.0), 3.0, 30.0),
    }
}

/// The JPEG pictures in a run of bytes from ffmpeg's mjpeg output.
#[derive(Default)]
struct MjpegSplitter(Vec<u8>);

impl MjpegSplitter {
    /// The newest complete picture in the stream so far.
    fn push(&mut self, chunk: &[u8]) -> Option<Vec<u8>> {
        self.0.extend_from_slice(chunk);
        if self.0.len() > 8_000_000 {
            self.0.drain(..self.0.len() - 2_000_000);
        }
        let find = |b: &[u8], m: [u8; 2]| b.windows(2).position(|w| w == m);
        let mut newest = None;
        while let Some(s) = find(&self.0, [0xff, 0xd8]) {
            let Some(e) = find(&self.0[s + 2..], [0xff, 0xd9]) else { break };
            newest = Some(self.0[s..s + e + 4].to_vec());
            self.0.drain(..s + e + 4);
        }
        newest
    }
}

pub struct CamFrame {
    pub jpeg: Vec<u8>,
    pub w: u16,
    pub h: u16,
}

#[derive(Default)]
struct Running {
    key: String,
    latest: Option<Arc<CamFrame>>,
    task: Option<AbortHandle>,
}

#[derive(Default)]
pub struct Webcam {
    now: Arc<Mutex<Running>>,
    cameras: Mutex<Option<(Instant, Vec<Camera>)>>,
    starting: tokio::sync::Mutex<()>,
}

pub fn find_ffmpeg() -> Option<PathBuf> {
    static FOUND: Mutex<Option<PathBuf>> = Mutex::new(None);
    let mut found = FOUND.lck();
    if !found.as_ref().is_some_and(|p| p.is_file()) {
        let set = std::env::var_os("FFMPEG_PATH").map(PathBuf::from).filter(|p| p.is_file());
        let usual = ["C:\\ffmpeg\\bin\\ffmpeg.exe", "C:\\Program Files\\ffmpeg\\bin\\ffmpeg.exe"];
        *found = set
            .or_else(|| find_tool("ffmpeg.exe"))
            .or_else(|| find_below(&crate::store::local_app_data().join("Microsoft\\WinGet\\Packages"), 5))
            .or_else(|| usual.iter().map(PathBuf::from).find(|p| p.is_file()));
    }
    found.clone()
}

fn find_below(dir: &std::path::Path, depth: u8) -> Option<PathBuf> {
    let here = dir.join("ffmpeg.exe");
    if here.is_file() {
        return Some(here);
    }
    let dirs = std::fs::read_dir(dir).ok()?.flatten().filter(|e| depth > 0 && e.path().is_dir());
    dirs.into_iter().find_map(|e| find_below(&e.path(), depth - 1))
}

impl Webcam {
    pub fn latest(&self) -> Option<Arc<CamFrame>> {
        self.now.lck().latest.clone()
    }

    /// (running, width, height) for /health.
    pub fn status(&self) -> (bool, u16, u16) {
        let s = self.now.lck();
        let (w, h) = s.latest.as_ref().map_or((0, 0), |f| (f.w, f.h));
        (s.task.is_some(), w, h)
    }

    pub fn stop(&self) {
        if let Some(t) = std::mem::take(&mut *self.now.lck()).task {
            t.abort(); // drops the ffmpeg handle, which ends the process
        }
    }

    async fn cameras(&self) -> Result<Vec<Camera>, String> {
        if let Some((at, list)) = &*self.cameras.lck() {
            if at.elapsed() < Duration::from_secs(60) {
                return Ok(list.clone());
            }
        }
        let bin = find_ffmpeg().ok_or("ffmpeg is not installed on this PC")?;
        let r = run(bin, &["-hide_banner", "-f", "dshow", "-list_devices", "true", "-i", "dummy"], 15).await;
        let list = rank(parse_dshow(&format!("{}\n{}", r.stdout, r.stderr)));
        if list.is_empty() {
            return Err("No webcam found".into());
        }
        *self.cameras.lck() = Some((Instant::now(), list.clone()));
        Ok(list)
    }

    /// Webcam running with this quality; its first or newest picture.
    pub async fn ensure(&self, quality: &str, tune: &Tune) -> Result<Arc<CamFrame>, String> {
        let _one = self.starting.lock().await;
        let (key, base) = match quality {
            "super" | "high" => ("high", (960.0, 5.0, 6.0)),
            "lite" => ("lite", (320.0, 10.0, 5.0)),
            _ => ("low", (480.0, 8.0, 8.0)),
        };
        let q = cam_tune(CamQuality { width: base.0, qv: base.1, fps: base.2 }, tune);
        let key = format!("{key}:{}:{}:{}", q.width, q.qv, q.fps);
        {
            let s = self.now.lck();
            if let (true, Some(f)) = (s.task.is_some() && s.key == key, &s.latest) {
                return Ok(f.clone());
            }
        }
        self.stop();
        let bin = find_ffmpeg().ok_or("ffmpeg is not installed on this PC")?;
        let tries: [&[&str]; 5] =
            [&["-video_size", "640x480", "-framerate", "15"], &["-video_size", "1280x720", "-framerate", "15"], &["-framerate", "15"], &["-vcodec", "mjpeg"], &[]];
        let mut last = "Could not start webcam".to_string();
        for cam in self.cameras().await? {
            for id in capture_ids(&cam) {
                for extra in tries {
                    match self.open(&bin, &id, q, extra, &key).await {
                        Ok(f) => return Ok(f),
                        Err(e) => last = e,
                    }
                    tokio::time::sleep(Duration::from_millis(150)).await;
                }
            }
        }
        Err(last)
    }

    async fn open(&self, bin: &PathBuf, id: &str, q: CamQuality, extra: &[&str], key: &str) -> Result<Arc<CamFrame>, String> {
        let mut child = hidden(bin)
            .args(["-hide_banner", "-loglevel", "warning", "-fflags", "nobuffer", "-flags", "low_delay", "-f", "dshow", "-rtbufsize", "32M", "-thread_queue_size", "64"])
            .args(extra)
            .args(["-i", &format!("video={id}"), "-an", "-vf", &format!("scale={}:-2", q.width), "-r", &q.fps.to_string(), "-q:v", &q.qv.to_string()])
            .args(["-f", "image2pipe", "-vcodec", "mjpeg", "pipe:1"])
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| e.to_string())?;
        let mut split = MjpegSplitter::default();
        let first = tokio::time::timeout(Duration::from_secs(7), first_picture(&mut child, &mut split)).await;
        let first = first.unwrap_or_else(|_| Err("Webcam started but sent no picture".into()))?;
        let mut s = self.now.lck();
        s.key = key.into();
        s.latest = Some(first.clone());
        let shared = self.now.clone();
        s.task = Some(tokio::spawn(keep_reading(child, split, shared)).abort_handle());
        Ok(first)
    }
}

fn frame(jpeg: Vec<u8>, before: Option<&CamFrame>) -> Arc<CamFrame> {
    let (w, h) = match jpeg_size(&jpeg) {
        (0, _) | (_, 0) => before.map_or((0, 0), |f| (f.w, f.h)),
        size => size,
    };
    Arc::new(CamFrame { jpeg, w, h })
}

async fn first_picture(child: &mut Child, split: &mut MjpegSplitter) -> Result<Arc<CamFrame>, String> {
    const BAD: [&str; 7] = ["error", "fail", "busy", "cannot", "not found", "invalid", "unsupported"];
    let (Some(out), Some(err)) = (child.stdout.as_mut(), child.stderr.as_mut()) else { return Err("Webcam closed".into()) };
    let (mut buf, mut ebuf) = (vec![0u8; 64 * 1024], vec![0u8; 4096]);
    let mut err_open = true;
    loop {
        tokio::select! {
            n = out.read(&mut buf) => match n {
                Ok(n) if n > 0 => if let Some(j) = split.push(&buf[..n]) { return Ok(frame(j, None)) },
                _ => return Err("Webcam closed".into()),
            },
            n = err.read(&mut ebuf), if err_open => {
                let n = n.unwrap_or(0);
                err_open = n > 0;
                let t = String::from_utf8_lossy(&ebuf[..n]).trim().to_string();
                let low = t.to_ascii_lowercase();
                if BAD.iter().any(|b| low.contains(b)) {
                    return Err(t.lines().last().unwrap_or("").trim().to_string());
                }
            }
        }
    }
}

async fn keep_reading(mut child: Child, mut split: MjpegSplitter, shared: Arc<Mutex<Running>>) {
    let mut out = child.stdout.take();
    let mut err = child.stderr.take();
    let (mut buf, mut ebuf) = (vec![0u8; 64 * 1024], vec![0u8; 4096]);
    let (Some(out), Some(err)) = (out.as_mut(), err.as_mut()) else { return };
    let mut err_open = true;
    loop {
        tokio::select! {
            n = out.read(&mut buf) => match n {
                Ok(n) if n > 0 => if let Some(j) = split.push(&buf[..n]) {
                    let mut s = shared.lck();
                    let f = frame(j, s.latest.as_deref());
                    s.latest = Some(f);
                },
                _ => break,
            },
            // Read and ignored: a full pipe would stop ffmpeg.
            n = err.read(&mut ebuf), if err_open => err_open = n.unwrap_or(0) > 0,
        }
    }
    let mut s = shared.lck();
    s.key.clear();
    s.task = None;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_pictures_across_chunks_and_keeps_the_newest() {
        let mut s = MjpegSplitter::default();
        assert_eq!(s.push(&[9, 0xff, 0xd8, 1]), None);
        assert_eq!(s.push(&[2, 0xff]), None);
        assert_eq!(s.push(&[0xd9, 0xff, 0xd8, 3, 0xff, 0xd9, 0xff]).unwrap(), [0xff, 0xd8, 3, 0xff, 0xd9]);
        assert_eq!(s.push(&[0xd8, 4, 0xff, 0xd9]).unwrap(), [0xff, 0xd8, 4, 0xff, 0xd9]);
    }
}
