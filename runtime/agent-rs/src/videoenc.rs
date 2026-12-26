//! H.264 / HEVC stream: ffmpeg arguments, FLV framing, the "PV" packet header.
//!
//! ffmpeg writes FLV because every tag holds exactly one access unit with its
//! length up front, so a frame is complete the moment its last byte arrives.
//! What goes to the phone is plain Annex-B with parameter sets on every keyframe.
use crate::js::{clamp, clamp_int, num, round};
use crate::plan::Rect;
use serde_json::Value;

pub const H264: [&str; 5] = ["h264_nvenc", "h264_nvenc_legacy", "h264_qsv", "h264_amf", "libx264"];
/// Tried first when the phone decodes HEVC. Hardware only. hevc_amf is left out:
/// on a Radeon iGPU (1080p text, 2.5 Mbps) it scored VMAF 78 where h264_amf scored 91.
pub const HEVC: [&str; 2] = ["hevc_nvenc", "hevc_qsv"];

pub fn codec_of(encoder: &str) -> &'static str {
    if encoder.starts_with("hevc_") { "hevc" } else { "h264" }
}

#[derive(Clone, Debug, PartialEq)]
pub struct VideoRequest {
    pub fps: u32,
    pub kbps: u32,
    pub max_width: u32,
    /// Width to use with HEVC; 0 = this phone cannot decode it.
    pub hevc_width: u32,
}

impl VideoRequest {
    pub fn from_msg(m: &Value) -> Self {
        let get = |k: &str, lo, hi, missing| clamp_int(num(&m[k]), lo, hi, missing) as u32;
        Self {
            fps: get("fps", 5.0, 60.0, 30.0),
            kbps: get("kbps", 300.0, 20_000.0, 4000.0),
            max_width: get("width", 480.0, 1920.0, 1600.0),
            hevc_width: get("hevcWidth", 480.0, 1920.0, 0.0),
        }
    }

    pub fn candidates(&self) -> Vec<&'static str> {
        let hevc: &[&str] = if self.hevc_width > 0 { &HEVC } else { &[] };
        hevc.iter().chain(&H264).copied().collect()
    }
}

/// Even size, aspect kept, never enlarged, at most 1600 high (phone decoders).
pub fn output_size(src_w: f64, src_h: f64, max_width: f64) -> (u32, u32) {
    let (sw, sh) = (round(src_w).max(2.0), round(src_h).max(2.0));
    let mut w = sw.min(round(max_width).max(160.0));
    let mut h = round(sh * w / sw);
    if h > 1600.0 {
        h = 1600.0;
        w = round(sw * h / sh);
    }
    let even = |n: f64| (n as u32 & !1).max(2);
    (even(w), even(h))
}

fn even_rect(r: &Rect) -> (i32, i32, i32, i32) {
    (r.left, r.top, (r.w() & !1).max(2), (r.h() & !1).max(2))
}

fn encoder_args(encoder: &str, kbps: u32, fps: u32) -> Vec<String> {
    // One keyframe a second: after a dropped frame the phone waits for the next one.
    let g = fps.max(1).to_string();
    // About three frames of buffer, so a keyframe cannot fill half a second of queue.
    let buf = format!("{}k", round(f64::from(kbps) * 3.0 / f64::from(fps.max(1))).max(150.0));
    let nvenc = |name: &'static str| vec!["-c:v", name, "-preset", "p1", "-tune", "ull", "-zerolatency", "1", "-rc", "cbr", "-profile:v", "main"];
    let head: Vec<&str> = match encoder {
        "h264_nvenc" => nvenc("h264_nvenc"),
        "hevc_nvenc" => nvenc("hevc_nvenc"),
        // ffmpeg < 4.3: no p1..p7 presets.
        "h264_nvenc_legacy" => vec!["-c:v", "h264_nvenc", "-preset", "llhp", "-zerolatency", "1", "-rc", "cbr", "-profile:v", "main"],
        "h264_qsv" => vec!["-c:v", "h264_qsv", "-preset", "veryfast", "-async_depth", "1", "-profile:v", "main"],
        "hevc_qsv" => vec!["-c:v", "hevc_qsv", "-preset", "veryfast", "-async_depth", "1", "-profile:v", "main"],
        "h264_amf" => vec!["-c:v", "h264_amf", "-usage", "ultralowlatency", "-quality", "speed", "-rc", "cbr", "-profile:v", "main"],
        _ => vec!["-c:v", "libx264", "-preset", "ultrafast", "-tune", "zerolatency", "-profile:v", "baseline", "-keyint_min", &g, "-sc_threshold", "0"],
    };
    let b = format!("{kbps}k");
    let tail = ["-g", &g, "-bf", "0", "-b:v", &b, "-maxrate", &b, "-bufsize", &buf];
    head.iter().chain(&tail).map(|s| s.to_string()).collect()
}

fn pix_fmt(encoder: &str) -> &'static str {
    if matches!(encoder, "h264_qsv" | "h264_amf" | "hevc_qsv") { "nv12" } else { "yuv420p" }
}

/// `ffmpeg -filters` lists the Desktop Duplication source (ffmpeg >= 6.1)?
pub fn has_ddagrab(filters: &str) -> bool {
    filters.match_indices("ddagrab").any(|(i, w)| {
        let edge = |c: Option<char>| c.is_none_or(char::is_whitespace);
        edge(filters[..i].chars().next_back()) && filters[i + w.len()..].starts_with(char::is_whitespace)
    })
}

#[derive(Clone, Debug)]
pub struct DxgiOutput {
    pub idx: u32,
    pub rect: Rect,
    pub rotation: i32,
    pub attached: bool,
}

/// Region of one DXGI output for ddagrab.
#[derive(Clone, Debug, PartialEq)]
pub struct DdaTarget {
    pub idx: u32,
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

/// ddagrab reads the compositor's frames; gdigrab makes the real cursor flicker,
/// so it is only the fallback. Err = why ddagrab cannot be used.
pub fn choose_capture(supported: bool, dda_failed: bool, rect: &Rect, outputs: &[DxgiOutput], forced: &str) -> Result<DdaTarget, &'static str> {
    if forced.trim().eq_ignore_ascii_case("gdigrab") {
        return Err("PCREMOTE_CAPTURE=gdigrab");
    }
    if !supported {
        return Err("ffmpeg tanpa ddagrab");
    }
    if dda_failed {
        return Err("ddagrab gagal");
    }
    let (l, t, w, h) = even_rect(rect);
    outputs
        .iter()
        .filter(|o| o.attached && o.rotation <= 1)
        .find(|o| l >= o.rect.left && t >= o.rect.top && l + w <= o.rect.right && t + h <= o.rect.bottom)
        .map(|o| DdaTarget { idx: o.idx, x: l - o.rect.left, y: t - o.rect.top, w, h })
        .ok_or("monitor tidak cocok dengan output DXGI")
}

const QUIET: [&str; 4] = ["-hide_banner", "-loglevel", "error", "-nostdin"];

/// ffmpeg command line for one screen and the picture size it makes. The mouse is
/// not drawn: the phone shows its own ring.
pub fn capture_args(encoder: &str, rect: &Rect, req: &VideoRequest, dda: Option<&DdaTarget>) -> (Vec<String>, (u32, u32)) {
    let (l, t, w, h) = even_rect(rect);
    let max = if codec_of(encoder) == "hevc" && req.hevc_width > 0 { req.hevc_width } else { req.max_width };
    let (sw, sh) = dda.map_or((w, h), |d| (d.w, d.h));
    let out = output_size(sw.into(), sh.into(), max.into());
    let mut a: Vec<String> = QUIET.map(String::from).to_vec();
    let mut push = |list: &[&str]| a.extend(list.iter().map(|s| s.to_string()));
    match dda {
        Some(d) => push(&[
            "-f", "lavfi", "-i",
            &format!("ddagrab=output_idx={}:framerate={}:draw_mouse=0:offset_x={}:offset_y={}:video_size={}x{}", d.idx, req.fps, d.x, d.y, d.w, d.h),
        ]),
        None => push(&[
            "-f", "gdigrab", "-framerate", &req.fps.to_string(), "-draw_mouse", "0", "-offset_x", &l.to_string(), "-offset_y", &t.to_string(),
            "-video_size", &format!("{w}x{h}"), "-i", "desktop",
        ]),
    }
    let copy = if dda.is_some() { "hwdownload,format=bgra," } else { "" };
    push(&["-vf", &format!("{copy}scale={}:{}:flags=fast_bilinear,format={}", out.0, out.1, pix_fmt(encoder))]);
    a.extend(encoder_args(encoder, req.kbps, req.fps));
    a.extend(["-an", "-flush_packets", "1", "-flvflags", "no_duration_filesize", "-f", "flv", "pipe:1"].map(String::from));
    (a, out)
}

/// Five black frames: does this encoder work here?
pub fn probe_args(encoder: &str) -> Vec<String> {
    let mut a: Vec<String> = QUIET.map(String::from).to_vec();
    a.extend(["-f", "lavfi", "-i", "color=c=black:s=320x240:r=30", "-frames:v", "5", "-vf"].map(String::from));
    a.push(format!("format={}", pix_fmt(encoder)));
    a.extend(encoder_args(encoder, 1000, 30));
    a.extend(["-f", "null", "-"].map(String::from));
    a
}

pub fn encoder_label(encoder: &str) -> &str {
    if encoder == "h264_nvenc_legacy" { "h264_nvenc" } else { encoder }
}

// ---- FLV -> access units

#[derive(Default, Debug)]
pub struct ParamSets {
    pub sets: Vec<Vec<u8>>,
    pub length_size: usize,
}

struct Reader<'a>(&'a [u8]);

impl<'a> Reader<'a> {
    fn take(&mut self, n: usize) -> Option<&'a [u8]> {
        let (a, b) = self.0.split_at_checked(n)?;
        self.0 = b;
        Some(a)
    }
    fn u8(&mut self) -> Option<usize> {
        self.take(1).map(|b| b[0].into())
    }
    fn u16(&mut self) -> Option<usize> {
        self.take(2).map(|b| usize::from(b[0]) << 8 | usize::from(b[1]))
    }
    fn set(&mut self) -> Option<Vec<u8>> {
        let n = self.u16()?;
        self.take(n).map(<[u8]>::to_vec)
    }
}

/// (SPS list, PPS list, bytes per NAL length) from an AVCDecoderConfigurationRecord.
pub fn parse_avc_config(b: &[u8]) -> Option<(Vec<Vec<u8>>, Vec<Vec<u8>>, usize)> {
    if b.len() < 7 || b[0] != 1 {
        return None;
    }
    let mut r = Reader(&b[5..]);
    let n = r.u8()? & 0x1f;
    let sps = (0..n).map(|_| r.set()).collect::<Option<Vec<_>>>()?;
    let n = r.u8().unwrap_or(0);
    let pps = (0..n).map(|_| r.set()).collect::<Option<Vec<_>>>()?;
    Some((sps, pps, usize::from(b[4] & 3) + 1))
}

/// VPS, SPS and PPS (in that order) from an HEVCDecoderConfigurationRecord.
fn parse_hevc_config(b: &[u8]) -> Option<ParamSets> {
    if b.len() < 23 || b[0] != 1 {
        return None;
    }
    let mut lists: [Vec<Vec<u8>>; 3] = Default::default();
    let mut r = Reader(&b[23..]);
    for _ in 0..b[22] {
        let kind = r.u8()? & 0x3f;
        for _ in 0..r.u16()? {
            let set = r.set()?;
            if (32..=34).contains(&kind) {
                lists[kind - 32].push(set);
            }
        }
    }
    let ok = !lists[1].is_empty();
    ok.then(|| ParamSets { sets: lists.concat(), length_size: usize::from(b[21] & 3) + 1 })
}

fn split_nals(mut b: &[u8], size: usize) -> Vec<&[u8]> {
    let mut out = vec![];
    while b.len() >= size {
        let n = b[..size].iter().fold(0usize, |n, x| n << 8 | usize::from(*x));
        if n == 0 || size + n > b.len() {
            break;
        }
        out.push(&b[size..size + n]);
        b = &b[size + n..];
    }
    out
}

#[derive(Debug, PartialEq)]
pub struct AccessUnit {
    pub data: Vec<u8>,
    pub key: bool,
    /// Starts with (or holds) SPS/PPS.
    pub config: bool,
    pub ms: u32,
}

#[derive(Default)]
pub struct FlvDemuxer {
    buf: Vec<u8>,
    started: bool,
    params: Option<ParamSets>,
}

impl FlvDemuxer {
    const MAX_TAG: usize = 8_000_000;

    /// Complete frames in `chunk` (any size). Err = this is not FLV.
    pub fn push(&mut self, chunk: &[u8], mut on_au: impl FnMut(AccessUnit)) -> Result<(), &'static str> {
        self.buf.extend_from_slice(chunk);
        let mut at = 0;
        if !self.started {
            if self.buf.len() < 13 {
                return Ok(());
            }
            if !self.buf.starts_with(b"FLV") {
                return Err("not an FLV stream");
            }
            let off = u32::from_be_bytes([self.buf[5], self.buf[6], self.buf[7], self.buf[8]]) as usize + 4;
            if self.buf.len() < off {
                return Ok(());
            }
            at = off;
            self.started = true;
        }
        while let Some(b) = self.buf.get(at..at + 11) {
            let size = usize::from(b[1]) << 16 | usize::from(b[2]) << 8 | usize::from(b[3]);
            if size > Self::MAX_TAG {
                return Err("FLV tag too large");
            }
            let ms = u32::from_be_bytes([b[7], b[4], b[5], b[6]]);
            let kind = b[0] & 0x1f;
            let Some(tag) = self.buf.get(at + 11..at + 11 + size).filter(|_| self.buf.len() >= at + 15 + size) else { break };
            if kind == 9 {
                if let Some(au) = Self::video_tag(&mut self.params, tag, ms) {
                    on_au(au);
                }
            }
            at += 15 + size;
        }
        self.buf.drain(..at);
        Ok(())
    }

    fn video_tag(params: &mut Option<ParamSets>, tag: &[u8], ms: u32) -> Option<AccessUnit> {
        if tag.len() < 5 {
            return None;
        }
        let size = params.as_ref().map_or(4, |p| p.length_size);
        let (nals, mut key, is_key, is_params): (_, _, fn(u8) -> bool, fn(u8) -> bool);
        if tag[0] & 0x80 != 0 {
            // Enhanced FLV: frame type, packet type, FourCC.
            if &tag[1..5] != b"hvc1" {
                return None;
            }
            let body = match tag[0] & 0x0f {
                0 => {
                    if let Some(p) = parse_hevc_config(&tag[5..]) {
                        *params = Some(p);
                    }
                    return None;
                }
                1 => tag.get(8..)?, // 3 bytes of composition time first
                3 => &tag[5..],
                _ => return None,
            };
            nals = split_nals(body, size);
            key = (tag[0] >> 4) & 7 == 1;
            is_key = |b| (16..=21).contains(&((b >> 1) & 0x3f));
            is_params = |b| (b >> 1) & 0x3f == 33;
        } else {
            if tag[0] & 0x0f != 7 {
                return None;
            }
            match tag[1] {
                0 => {
                    if let Some((sps, pps, length_size)) = parse_avc_config(&tag[5..]).filter(|c| !c.0.is_empty()) {
                        *params = Some(ParamSets { sets: [sps, pps].concat(), length_size });
                    }
                    return None;
                }
                1 => {}
                _ => return None,
            }
            nals = split_nals(&tag[5..], size);
            key = tag[0] >> 4 == 1;
            is_key = |b| b & 0x1f == 5;
            is_params = |b| b & 0x1f == 7;
        }
        if nals.is_empty() {
            return None;
        }
        key |= nals.iter().any(|n| is_key(n[0]));
        let has = nals.iter().any(|n| is_params(n[0]));
        let sets: &[Vec<u8>] = params.as_ref().map_or(&[], |p| &p.sets);
        let add: &[Vec<u8>] = if key && !has { sets } else { &[] };
        let mut data = Vec::with_capacity(tag.len() + 256);
        for n in add.iter().map(Vec::as_slice).chain(nals) {
            data.extend_from_slice(&[0, 0, 0, 1]);
            data.extend_from_slice(n);
        }
        Some(AccessUnit { data, key, config: has || !add.is_empty(), ms })
    }
}

// ---- on the wire

pub struct VideoMeta {
    /// None = all monitors.
    pub mon: Option<usize>,
    pub w: f64,
    pub h: f64,
    pub cursor: (f64, f64),
    pub key: bool,
    pub config: bool,
    pub hevc: bool,
    pub seq: u32,
}

/// "PV", all?, monitor, w, h, cursor x/y (0..10000), flags (1 key, 2 SPS/PPS),
/// codec (0 H.264, 1 HEVC), sequence number; numbers are u16 LE.
pub fn video_header(m: &VideoMeta) -> [u8; 16] {
    let mut b = [0u8; 16];
    b[..4].copy_from_slice(&[0x50, 0x56, u8::from(m.mon.is_none()), m.mon.unwrap_or(0) as u8]);
    let mut put = |at: usize, v: f64, hi: f64| b[at..at + 2].copy_from_slice(&(clamp(round(v), 0.0, hi) as u16).to_le_bytes());
    put(4, m.w, 65535.0);
    put(6, m.h, 65535.0);
    put(8, m.cursor.0 * 10000.0, 10000.0);
    put(10, m.cursor.1 * 10000.0, 10000.0);
    b[12] = u8::from(m.key) | u8::from(m.config) << 1;
    b[13] = m.hevc.into();
    b[14..].copy_from_slice(&(m.seq as u16).to_le_bytes());
    b
}

/// Drop frames on a full socket. After a gap only a keyframe decodes, so the
/// stream then waits for the next one.
pub fn should_send(wait_key: &mut bool, key: bool, buffered: usize, budget: usize, hard_cap: usize) -> bool {
    let ok = if key { buffered <= hard_cap } else { !*wait_key && buffered <= budget };
    if key || !ok {
        *wait_key = !ok;
    }
    ok
}

/// (~250 ms of video, ~2 s of video) in bytes.
pub fn video_budget(kbps: u32) -> (usize, usize) {
    let per_sec = f64::from(kbps) * 125.0;
    (round(per_sec * 0.25).max(64_000.0) as usize, round(per_sec * 2.0).max(1_000_000.0) as usize)
}

/// Last line ffmpeg complained with.
pub fn ffmpeg_reason(stderr: &str) -> String {
    let last = stderr.lines().map(str::trim).rfind(|l| !l.is_empty()).unwrap_or("");
    crate::js::cut(last, 160)
}
