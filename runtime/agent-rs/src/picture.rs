//! JPEG stream: size and quality choices, crop, sharpening, encoding.
use crate::js::{clamp, round};
use jpeg_encoder::{ColorType, Encoder, SamplingFactor};

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Profile {
    pub width: f64,
    pub quality: f64,
    pub fps: f64,
}

/// Per-phone wishes from {t:"quality"}; 0 = not set.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Tune {
    pub q_step: f64,
    pub fps_step: f64,
    pub width: f64,
    pub jpeg: f64,
    pub fps: f64,
    pub view_px: f64,
}

/// Part of a monitor, 0..1.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Crop {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

impl Crop {
    pub const FULL: Crop = Crop { x: 0.0, y: 0.0, w: 1.0, h: 1.0 };

    pub fn active(&self) -> bool {
        self.w < 0.995 || self.h < 0.995 || self.x > 0.004 || self.y > 0.004
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Area {
    pub left: i32,
    pub top: i32,
    pub w: i32,
    pub h: i32,
}

pub const QUALITIES: [&str; 5] = ["lite", "low", "med", "high", "super"];

/// Un-zoomed, a 2560 px desktop is unreadable on a phone at any width, so that
/// view stays modest and the budget goes to the zoomed-in crop.
pub fn encode_profile(quality: &str, remote: bool, cropped: bool, t: &Tune) -> Profile {
    let (w, q, fps) = match (quality, cropped, remote) {
        ("super" | "high", true, true) => (1600, 44, 14),
        ("super" | "high", true, false) => (1920, 44, 22),
        ("super" | "high", false, true) => (900, 40, 14),
        ("super" | "high", false, false) => (1000, 40, 22),
        ("lite", true, true) => (560, 20, 4),
        ("lite", true, false) => (640, 22, 6),
        ("lite", false, true) => (480, 18, 4),
        ("lite", false, false) => (560, 18, 6),
        (_, true, true) => (900, 30, 8),
        (_, true, false) => (1100, 30, 13),
        (_, false, true) => (720, 26, 8),
        (_, false, false) => (800, 26, 13),
    };
    let steps = |n: f64, hi: f64| clamp(round(n), -5.0, hi);
    let mut p = Profile {
        width: clamp(w.into(), 320.0, 1920.0),
        quality: clamp(f64::from(q) + steps(t.q_step, 8.0) * 8.0, 18.0, 92.0),
        fps: clamp(f64::from(fps) + steps(t.fps_step, 10.0) * 2.0, 1.0, 30.0),
    };
    // The phone may only lower the width: the PC's budget is the upper bound.
    if t.width >= 320.0 {
        p.width = p.width.min(clamp(round(t.width), 320.0, 1920.0));
    }
    if t.jpeg >= 18.0 {
        p.quality = clamp(round(t.jpeg), 18.0, 92.0);
    }
    if t.fps >= 1.0 {
        p.fps = clamp(round(t.fps), 1.0, 30.0);
    }
    p
}

/// Smallest of: the preset's width, the phone's real pixels, the captured region.
pub fn dest_width(cap: f64, view_px: f64, region: f64) -> f64 {
    let cap = round(cap);
    let cap = clamp(if cap == 0.0 { 320.0 } else { cap }, 320.0, 1920.0);
    let phone = round(view_px);
    let ceiling = if phone >= 320.0 { cap.min(phone) } else { cap };
    ceiling.min(round(region)).max(1.0)
}

pub fn apply_crop(t: Area, crop: &Crop) -> Area {
    if !crop.active() {
        return t;
    }
    let (x, y) = (clamp(crop.x, 0.0, 1.0), clamp(crop.y, 0.0, 1.0));
    let or1 = |n: f64| if n == 0.0 { 1.0 } else { n };
    let w = or1(crop.w).min(1.0 - x).max(0.02);
    let h = or1(crop.h).min(1.0 - y).max(0.02);
    let (tw, th) = (f64::from(t.w), f64::from(t.h));
    Area {
        left: round(f64::from(t.left) + x * tw) as i32,
        top: round(f64::from(t.top) + y * th) as i32,
        w: round(w * tw).max(16.0) as i32,
        h: round(h * th).max(16.0) as i32,
    }
}

pub fn looks_blank(px: &[u8]) -> bool {
    let step = (px.len() / 4096 * 4).max(4);
    !px.iter().step_by(step).any(|v| *v > 12)
}

/// 3x3 unsharp mask (identity + a * Laplacian) on BGRA, edges repeated.
pub fn sharpen(px: &[u8], w: usize, h: usize, a: f32, out: &mut Vec<u8>) {
    let (row, ka, kc) = (w * 4, (a * 256.0) as i32, 256 + 4 * (a * 256.0) as i32);
    out.resize(px.len(), 0);
    for y in 0..h {
        let line = |y: usize| &px[y * row..(y + 1) * row];
        let (up, mid, down) = (line(y.saturating_sub(1)), line(y), line((y + 1).min(h - 1)));
        let dst = &mut out[y * row..(y + 1) * row];
        let mix = |l: u8, r: u8, i: usize| {
            let near = i32::from(up[i]) + i32::from(down[i]) + i32::from(l) + i32::from(r);
            ((i32::from(mid[i]) * kc - near * ka + 128) >> 8).clamp(0, 255) as u8
        };
        for i in 0..4.min(row) {
            dst[i] = mix(mid[i], mid[(i + 4).min(row - 4 + i)], i);
            dst[row - 4 + i] = mix(mid[(row - 4 + i).saturating_sub(4).max(i)], mid[row - 4 + i], row - 4 + i);
        }
        if row > 8 {
            let n = row - 8;
            let (l, m, r) = (&mid[..n], &mid[4..4 + n], &mid[8..8 + n]);
            let (u, d, o) = (&up[4..4 + n], &down[4..4 + n], &mut dst[4..4 + n]);
            for i in 0..n {
                let near = i32::from(u[i]) + i32::from(d[i]) + i32::from(l[i]) + i32::from(r[i]);
                o[i] = ((i32::from(m[i]) * kc - near * ka + 128) >> 8).clamp(0, 255) as u8;
            }
        }
    }
}

/// Average of the source pixels under each target pixel; never enlarges.
pub fn shrink(px: &[u8], stride: usize, a: Area, dest_w: usize) -> (Vec<u8>, usize, usize) {
    let (sw, sh) = (a.w as usize, a.h as usize);
    let w = dest_w.min(sw).max(1);
    let h = ((sh * w + sw / 2) / sw).max(1);
    let mut out = vec![0u8; w * h * 4];
    for y in 0..h {
        let (y0, y1) = (y * sh / h, ((y + 1) * sh / h).max(y * sh / h + 1));
        for x in 0..w {
            let (x0, x1) = (x * sw / w, ((x + 1) * sw / w).max(x * sw / w + 1));
            let mut sum = [0u32; 4];
            for sy in y0..y1 {
                let at = (a.top as usize + sy) * stride + a.left as usize * 4;
                for p in px[at + x0 * 4..at + x1 * 4].chunks_exact(4) {
                    for c in 0..4 {
                        sum[c] += u32::from(p[c]);
                    }
                }
            }
            let n = ((y1 - y0) * (x1 - x0)) as u32;
            for c in 0..4 {
                out[(y * w + x) * 4 + c] = ((sum[c] + n / 2) / n) as u8;
            }
        }
    }
    (out, w, h)
}

/// The presets for internet links were tuned with mozjpeg in the Node agent. This is the
/// quality at which this encoder makes files of the same size, measured on screens; the
/// picture is then as good within 0.5 dB up to quality 64, better above, and six times
/// faster to make.
fn small_quality(q: f64) -> f64 {
    const SAME: [(f64, f64); 11] = [(1.0, 1.0), (10.0, 4.0), (18.0, 9.0), (26.0, 14.0), (40.0, 22.5), (55.0, 31.7), (64.0, 43.0), (72.0, 57.0), (80.0, 70.0), (88.0, 82.0), (100.0, 97.0)];
    let i = SAME.iter().position(|p| p.0 >= q).unwrap_or(SAME.len() - 1).max(1);
    let ((a, x), (b, y)) = (SAME[i - 1], SAME[i]);
    clamp(x + (q - a) / (b - a) * (y - x), 1.0, 100.0)
}

/// BGRA -> JPEG. `small` for internet links.
pub fn jpeg(px: &[u8], w: usize, h: usize, quality: f64, small: bool) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity(w * h / 8 + 1024);
    let mut e = Encoder::new(&mut out, if small { small_quality(quality) } else { quality } as u8);
    // Coloured text needs full chroma; the cheap presets do not pay for it.
    e.set_sampling_factor(if quality >= 56.0 { SamplingFactor::F_1_1 } else { SamplingFactor::F_2_2 });
    e.set_optimized_huffman_tables(true);
    e.encode(&px[..w * h * 4], w as u16, h as u16, ColorType::Bgra).map_err(|e| e.to_string())?;
    Ok(out)
}

/// Text edges get sharper from the "read" quality up.
pub fn sharpen_amount(quality: f64) -> Option<f32> {
    let amount = clamp((quality - 38.0) / 54.0, 0.0, 1.0);
    (quality >= 38.0).then_some((0.15 + amount * 0.35) as f32)
}

/// 16-byte "PR" header of a JPEG frame.
pub fn frame_header(kind: u8, mon: u8, w: i32, h: i32, cursor: (f64, f64), crop: &Crop) -> [u8; 16] {
    let mut b = [0u8; 16];
    b[..4].copy_from_slice(&[0x50, 0x52, kind, mon]);
    b[4..6].copy_from_slice(&(w as u16).to_le_bytes());
    b[6..8].copy_from_slice(&(h as u16).to_le_bytes());
    let frac = |v: f64| clamp(round(v * 10000.0), 0.0, 10000.0) as u16;
    b[8..10].copy_from_slice(&frac(cursor.0).to_le_bytes());
    b[10..12].copy_from_slice(&frac(cursor.1).to_le_bytes());
    for (i, v) in [crop.x, crop.y, crop.w, crop.h].into_iter().enumerate() {
        b[12 + i] = clamp(round(v * 255.0), 0.0, 255.0) as u8;
    }
    b
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn internet_pictures_are_as_small_as_the_node_agents() {
        assert_eq!([18.0, 26.0, 33.0, 40.0].map(small_quality), [9.0, 14.0, 18.25, 22.5]);
        assert!((1..100).all(|q| small_quality(q.into()) <= small_quality((q + 1).into())), "never backwards");
        let px: Vec<u8> = (0..64 * 48 * 4).map(|i| (i * i % 251) as u8).collect();
        let len = |small| jpeg(&px, 64, 48, 26.0, small).unwrap().len();
        assert!(len(true) < len(false));
    }

    #[test]
    fn sharpening_leaves_flat_colour_and_raises_edges() {
        let mut px = [100u8; 5 * 4 * 4].to_vec();
        let mut out = vec![];
        sharpen(&px, 5, 4, 0.3, &mut out);
        assert_eq!(out, px);
        px[(5 + 2) * 4] = 140;
        sharpen(&px, 5, 4, 0.3, &mut out);
        assert!(out[(5 + 2) * 4] > 140, "the bright pixel gets brighter");
        assert!(out[(5 + 1) * 4] < 100 && out[2 * 4] < 100, "its neighbours get darker");
    }

    #[test]
    fn shrink_averages_inside_the_crop_only() {
        // 4x2 image, left half black, right half 200.
        let px: Vec<u8> = (0..8).flat_map(|i| [if i % 4 < 2 { 0 } else { 200 }; 4]).collect();
        let (out, w, h) = shrink(&px, 16, Area { left: 0, top: 0, w: 4, h: 2 }, 2);
        assert_eq!((w, h), (2, 1));
        assert_eq!(out, [0, 0, 0, 0, 200, 200, 200, 200]);
        let (out, w, _) = shrink(&px, 16, Area { left: 1, top: 0, w: 2, h: 2 }, 1);
        assert_eq!((w, out[0]), (1, 100));
    }

    #[test]
    fn frame_header_matches_what_the_phone_reads() {
        let h = frame_header(0, 1, 1920, 1080, (0.5, 2.0), &Crop { x: 0.0, y: 0.5, w: 1.0, h: 0.25 });
        assert_eq!(h, [0x50, 0x52, 0, 1, 0x80, 7, 0x38, 4, 0x88, 0x13, 0x10, 0x27, 0, 128, 255, 64]);
    }

    #[test]
    fn jpeg_has_the_right_size_and_markers() {
        let j = jpeg(&vec![90u8; 64 * 48 * 4], 64, 48, 40.0, false).unwrap();
        assert_eq!(j[..2], [0xff, 0xd8]);
        assert_eq!(crate::webcam::jpeg_size(&j), (64, 48));
    }
}
