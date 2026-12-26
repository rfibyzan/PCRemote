//! PC sound on the wire: "PA", version, channels, seq (u16 LE), frame ms (u16 LE), one Opus packet.

pub fn audio_header(seq: u32) -> [u8; 8] {
    let s = (seq as u16).to_le_bytes();
    [0x50, 0x41, 1, 2, s[0], s[1], 20, 0]
}

/// The tunnel is shared with the video, so stay small there.
pub fn audio_kbps<'a>(links: impl Iterator<Item = &'a str>) -> u32 {
    links.map(|l| if matches!(l, "internet" | "tailscale") { 48 } else { 96 }).min().unwrap_or(0)
}

/// s16le stereo on stdin -> Ogg Opus, one 20 ms packet per page so nothing waits.
pub fn ffmpeg_args(rate: u32, kbps: u32, encoder: &str) -> Vec<String> {
    let (rate, bits) = (rate.to_string(), format!("{kbps}k"));
    let tune: &[&str] = match encoder {
        "libopus" => &["-application", "lowdelay", "-frame_duration", "20", "-vbr", "on"],
        _ => &["-strict", "-2"], // ffmpeg's own experimental encoder
    };
    ["-hide_banner", "-loglevel", "error", "-f", "s16le", "-ar", &rate, "-ac", "2", "-i", "pipe:0", "-c:a", encoder, "-b:a", &bits, "-ar", "48000", "-ac", "2"]
        .iter()
        .chain(tune)
        .chain(&["-flush_packets", "1", "-page_duration", "20000", "-f", "ogg", "pipe:1"])
        .map(|s| s.to_string())
        .collect()
}

/// Opus encoder in `ffmpeg -encoders`, "" when there is none.
pub fn pick_encoder(list: &str) -> &'static str {
    let has = |name: &str| {
        list.lines().any(|l| {
            let mut w = l.split_whitespace();
            w.next().is_some_and(|f| f.starts_with('A')) && w.next() == Some(name)
        })
    };
    if has("libopus") { "libopus" } else if has("opus") { "opus" } else { "" }
}

/// "fmt 48000" from PCRemoteAudio.exe.
pub fn parse_fmt(line: &str) -> Option<u32> {
    let mut w = line.split_whitespace();
    let rate = (w.next() == Some("fmt")).then(|| w.next()).flatten()?;
    ((4..=6).contains(&rate.len()) && w.next().is_none()).then(|| rate.parse().ok()).flatten()
}

/// Ogg bytes -> Opus packets, without the two header packets of each stream.
#[derive(Default)]
pub struct OggDepacketizer {
    buf: Vec<u8>,
    partial: Vec<u8>,
    seen_headers: u8,
}

impl OggDepacketizer {
    pub fn push(&mut self, chunk: &[u8], mut on_packet: impl FnMut(&[u8])) {
        self.buf.extend_from_slice(chunk);
        let mut at = 0;
        loop {
            let rest = &self.buf[at..];
            let Some(i) = rest.windows(4).position(|w| w == b"OggS") else {
                at += rest.len().saturating_sub(3);
                break;
            };
            at += i;
            let p = &self.buf[at..];
            let Some(segs) = p.get(26).and_then(|n| p.get(27..27 + usize::from(*n))) else { break };
            let body = 27 + segs.len();
            let total = body + segs.iter().map(|s| usize::from(*s)).sum::<usize>();
            if p.len() < total {
                break;
            }
            if p[5] & 2 != 0 {
                self.seen_headers = 0;
            }
            if p[5] & 1 == 0 || p[5] & 2 != 0 {
                self.partial.clear();
            }
            let mut off = body;
            for s in segs {
                let n = usize::from(*s);
                self.partial.extend_from_slice(&p[off..off + n]);
                off += n;
                if n < 255 {
                    if self.seen_headers < 2 {
                        self.seen_headers += 1;
                    } else if !self.partial.is_empty() {
                        on_packet(&self.partial);
                    }
                    self.partial.clear();
                }
            }
            at += total;
        }
        self.buf.drain(..at);
    }
}
