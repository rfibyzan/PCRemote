//! The JPEG stream, webcam pictures and the pointer. One thread; it sleeps while no phone
//! looks.
use crate::agent::App;
use crate::client::Client;
use crate::js::{jnum, now_ms, round, Lock};
use crate::phone::{Phone, View};
use crate::picture::*;
use crate::plan::Presence;
use crate::screen::{cursor_on, cursor_shape, Grabber};
use crate::webcam::CamFrame;
use serde_json::json;
use std::{sync::Arc, time::{Duration, Instant}};

/// Everything that decides how one picture looks: phones with the same shot share it.
#[derive(Clone, PartialEq)]
struct Shot {
    view: View,
    crop: Crop,
    quality: f64,
    width: i32,
    small: bool,
}

/// A deeper queue only shows an old picture. The floor is per link, the ceiling follows
/// the real frame size: a fixed limit below it would allow one frame per round trip.
fn budget(remote: bool, last: usize) -> usize {
    (if remote { 40_000 } else { 80_000 }).max(last * 8 / 5)
}

#[derive(Default)]
struct Camera {
    screen: Grabber,
    sharp: Vec<u8>,
    /// Last picture made, for a screen that stands still.
    last: Option<(Shot, u64, Arc<Vec<u8>>)>,
}

/// Every pixel counts, eight bytes at a time.
fn pixel_hash(px: &[u8]) -> u64 {
    let (words, _) = px.as_chunks::<8>();
    words.iter().fold(px.len() as u64, |h, w| (h.rotate_left(5) ^ u64::from_le_bytes(*w)).wrapping_mul(0x517c_c1b7_2722_0a95))
}

impl Camera {
    /// (which picture this is, JPEG). A picture that did not change is not encoded again.
    fn take(&mut self, shot: &Shot) -> Result<(u64, Arc<Vec<u8>>), String> {
        let r = &shot.view.rect;
        let area = apply_crop(Area { left: r.left, top: r.top, w: r.w(), h: r.h() }, &shot.crop);
        let h = round(f64::from(area.h) * f64::from(shot.width) / f64::from(area.w.max(1))).max(1.0) as i32;
        let (mut w, mut h) = self.screen.grab(area, shot.width, h)?;
        let hash = pixel_hash(&self.screen.px);
        if let Some((s, seen, jpeg)) = &self.last {
            if s == shot && *seen == hash {
                return Ok((hash, jpeg.clone()));
            }
        }
        let mut px = &self.screen.px;
        let small;
        if w != shot.width as usize {
            let full = Area { left: 0, top: 0, w: w as i32, h: h as i32 };
            let s = shrink(px, w * 4, full, shot.width as usize);
            (small, w, h) = s;
            px = &small;
        }
        if let Some(a) = sharpen_amount(shot.quality) {
            sharpen(px, w, h, a, &mut self.sharp);
            px = &self.sharp;
        }
        let data = Arc::new(jpeg(px, w, h, shot.quality, shot.small)?);
        self.last = Some((shot.clone(), hash, data.clone()));
        Ok((hash, data))
    }
}

fn shot_of(c: &Client) -> Option<Shot> {
    let view = c.view()?;
    let w = c.wish.lck().clone();
    let p = w.profile();
    let r = &view.rect;
    let region = apply_crop(Area { left: r.left, top: r.top, w: r.w(), h: r.h() }, &w.crop).w;
    let width = dest_width(p.width, w.tune.view_px, region.into()) as i32;
    Some(Shot { view, crop: w.crop, quality: p.quality, width, small: w.remote() })
}

/// Shape of the cursor and whether somebody uses the PC's own mouse.
fn push_pointer(phones: &[Arc<Client>], presence: &mut Presence) {
    let local = presence.step(crate::input::cursor_pos(), now_ms(), crate::input::last_inject());
    let now = (cursor_shape(), local);
    for c in phones {
        if c.shown.lck().pointer.replace(now) != Some(now) {
            c.send(&json!({ "t": "ptr", "shape": now.0, "local": now.1 }));
        }
    }
}

fn send_cursor(c: &Client, view: &View) {
    let (cx, cy, _) = cursor_on(&view.rect);
    c.send(&json!({ "t": "cur", "cx": cx, "cy": cy }));
}

fn send_picture(c: &Client, view: &View, crop: &Crop, jpeg: &[u8]) {
    let (cx, cy, _) = cursor_on(&view.rect);
    let kind = u8::from(view.mon.is_none());
    let head = frame_header(kind, view.mon.unwrap_or(0) as u8, view.rect.w(), view.rect.h(), (cx, cy), crop);
    c.send_bin([&head, jpeg].concat());
}

fn push_stats(c: &Client) {
    let mut s = c.shown.lck();
    let sec = s.stats.since.elapsed().as_secs_f64();
    if sec < 2.0 {
        return;
    }
    let st = std::mem::take(&mut s.stats);
    drop(s);
    let per_sec = |n: u32| jnum(round(f64::from(n) / sec * 10.0) / 10.0);
    let cap = if st.caps > 0 { round(st.cap_ms / f64::from(st.caps)) } else { 0.0 };
    c.send(&json!({ "t": "streamStats", "sent": per_sec(st.sent), "same": per_sec(st.same), "busy": per_sec(st.busy), "capMs": jnum(cap) }));
}

fn send_webcam(app: App, phones: &[Arc<Client>], last: &mut Option<Arc<CamFrame>>) {
    let Some(f) = app.webcam.latest() else { return };
    let new = !last.as_ref().is_some_and(|l| Arc::ptr_eq(l, &f));
    let head = frame_header(2, 0, f.w.into(), f.h.into(), (0.0, 0.0), &Crop::FULL);
    for c in phones {
        // A phone that just switched to the webcam gets the current picture too.
        let first = c.shown.lck().picture.replace(1) != Some(1);
        let remote = c.wish.lck().remote();
        if (new || first) && c.buffered() <= budget(remote, f.jpeg.len()) {
            c.send_bin([&head, &f.jpeg[..]].concat());
        }
    }
    *last = Some(f);
}

pub fn run(app: App) {
    let (mut camera, mut presence, mut cam_last) = (Camera::default(), Presence::default(), None);
    loop {
        let phones = app.phones();
        let (cams, rest): (Vec<_>, Vec<_>) = phones.into_iter().partition(|c| c.wish.lck().cam);
        let screens: Vec<_> = rest.into_iter().filter(|c| c.wants_screen()).collect();
        if cams.is_empty() && screens.is_empty() {
            // Nobody looks: give the pixels back after a while and wait for a phone.
            if !app.wait_for_viewer(Duration::from_secs(30)) {
                (camera, cam_last) = (Camera::default(), None);
                app.wait_for_viewer(Duration::MAX);
            }
            continue;
        }
        let started = Instant::now();
        send_webcam(app, &cams, &mut cam_last);
        push_pointer(&screens, &mut presence);

        let mut groups: Vec<(Shot, Vec<Arc<Client>>)> = vec![];
        for c in &screens {
            let Some(shot) = shot_of(c) else { continue };
            let video = c.video.active();
            {
                let mut s = c.shown.lck();
                // Back from video to JPEG: a new picture even if nothing moves.
                if std::mem::replace(&mut s.video, video) && !video {
                    s.picture = None;
                }
                if !video && s.picture.is_some() && c.buffered() > budget(shot.small, s.frame_bytes) {
                    s.stats.busy += 1;
                    continue;
                }
            }
            if video {
                send_cursor(c, &shot.view);
                continue;
            }
            match groups.iter_mut().find(|g| g.0 == shot) {
                Some(g) => g.1.push(c.clone()),
                None => groups.push((shot, vec![c.clone()])),
            }
        }
        for (shot, phones) in groups {
            let t = Instant::now();
            let (hash, jpeg) = match camera.take(&shot) {
                Ok(p) => p,
                Err(e) => {
                    app.warn_rarely(&format!("screenshot failed: {e}"));
                    continue;
                }
            };
            let ms = t.elapsed().as_secs_f64() * 1000.0;
            for c in phones {
                // It may have switched while we were drawing.
                if !c.wants_screen() || c.video.active() || shot_of(&c).as_ref() != Some(&shot) {
                    continue;
                }
                let new = {
                    let mut s = c.shown.lck();
                    s.stats.cap_ms += ms;
                    s.stats.caps += 1;
                    let new = s.picture.replace(hash) != Some(hash);
                    if new {
                        s.frame_bytes = jpeg.len();
                        s.stats.sent += 1;
                    } else {
                        s.stats.same += 1;
                    }
                    new
                };
                if new {
                    send_picture(&c, &shot.view, &shot.crop, &jpeg);
                } else {
                    send_cursor(&c, &shot.view);
                }
            }
        }
        screens.iter().for_each(|c| push_stats(c));

        let fps = cams.iter().chain(&screens).map(|c| c.wish.lck().profile().fps).fold(1.0, f64::max);
        let left = Duration::from_secs_f64(1.0 / fps).saturating_sub(started.elapsed());
        std::thread::sleep(left.max(Duration::from_millis(8)));
    }
}


#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_changed_pixel_makes_another_picture() {
        let mut px = vec![7u8; 1920 * 1080 * 4];
        let before = pixel_hash(&px);
        assert_eq!(pixel_hash(&px), before);
        px[4_000_001] += 1;
        assert_ne!(pixel_hash(&px), before);
    }

    #[test]
    fn a_big_frame_raises_the_budget() {
        assert_eq!((budget(true, 0), budget(false, 0), budget(true, 100_000)), (40_000, 80_000, 160_000));
    }
}
