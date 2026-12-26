//! Small decisions without Windows calls: held keys, typing, zoom, windows, caret, pointer, tunnels, versions.
use crate::js::{clamp, cut, jnum, num, num0, parse_int, round, text};
use serde_json::{json, Value};

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl Rect {
    pub fn w(&self) -> i32 {
        self.right - self.left
    }
    pub fn h(&self) -> i32 {
        self.bottom - self.top
    }
}

// ---- what one phone holds down, so a dropped socket can let go

#[derive(Default, Clone, Debug, PartialEq)]
pub struct Held {
    pub keys: Vec<String>,
    pub buttons: Vec<String>,
}

fn key_name(k: &Value) -> String {
    text(k).trim().to_lowercase()
}

fn btn_name(b: &Value) -> String {
    let n = key_name(b);
    if n.is_empty() { "left".into() } else { n }
}

fn set(list: &mut Vec<String>, name: String, on: bool) {
    if !on {
        list.retain(|x| *x != name);
    } else if !list.contains(&name) {
        list.push(name);
    }
}

impl Held {
    pub fn note(&mut self, msg: &Value) {
        match msg["t"].as_str().unwrap_or("") {
            "combo" => {
                let list: Vec<String> = msg["keys"].as_array().into_iter().flatten().map(key_name).filter(|k| !k.is_empty()).collect();
                // A held combo keeps every key but the last one down.
                let hold = crate::js::truthy(&msg["hold"]) && !crate::js::truthy(&msg["release"]);
                let n = if hold { list.len().saturating_sub(1) } else { list.len() };
                for k in list.into_iter().take(n) {
                    set(&mut self.keys, k, hold);
                }
            }
            // Down only stays down; key up and a plain tap both leave it up.
            "key" => {
                let k = key_name(&msg["key"]);
                if !k.is_empty() {
                    set(&mut self.keys, k, msg["down"] == true && msg["up"] != true);
                }
            }
            "click" => {
                if msg["up"] != false {
                    set(&mut self.buttons, btn_name(&msg["btn"]), false);
                } else if msg["down"] != false {
                    set(&mut self.buttons, btn_name(&msg["btn"]), true);
                }
            }
            "drag" => match msg["phase"].as_str() {
                Some("start") => set(&mut self.buttons, btn_name(&msg["btn"]), true),
                Some("end") => set(&mut self.buttons, btn_name(&msg["btn"]), false),
                _ => {}
            },
            _ => {}
        }
    }

    /// What is left after other live phones keep theirs: after a Wi-Fi blip the
    /// phone may already hold the same key on its new socket.
    pub fn minus(mut self, others: &[Held]) -> Held {
        self.keys.retain(|k| !others.iter().any(|o| o.keys.contains(k)));
        self.buttons.retain(|b| !others.iter().any(|o| o.buttons.contains(b)));
        self
    }
}

// ---- typing as real key presses

/// One character -> (virtual key, needs Shift) from VkKeyScanW's answer, or None
/// for characters the layout only makes with AltGr or not at all.
pub fn plan_char(ch: char, scan: i32, caps_on: bool) -> Option<(u16, bool)> {
    if scan < 0 || scan & 0xffff == 0xffff {
        return None;
    }
    let (vk, state) = ((scan & 0xff) as u16, (scan >> 8) & 0xff);
    if vk == 0 || vk == 0xff || state & 0x06 != 0 {
        return None;
    }
    let letter = (0x41..=0x5a).contains(&vk) && !ch.to_lowercase().eq(ch.to_uppercase());
    // Caps Lock flips letters only.
    Some((vk, (state & 1 == 1) != (letter && caps_on)))
}

pub fn force_unicode(ch: char) -> bool {
    let c = ch as u32;
    c > 0xffff || (c < 0x20 && ch != '\n' && ch != '\t')
}

/// Wheel amount for a pinch (Ctrl is held around it), 0 = nothing.
pub fn zoom_wheel(dy: f64) -> i32 {
    if dy.is_finite() { clamp(round(dy), -1200.0, 1200.0) as i32 } else { 0 }
}

// ---- clipboard text

/// Without the last line break, at most 20 000 characters.
pub fn norm_clip(s: &str) -> String {
    let s = s.strip_suffix('\n').map_or(s, |s| s.strip_suffix('\r').unwrap_or(s));
    cut(s, 20_000)
}

// ---- windows, normalised to the monitor they are on

pub struct Placed {
    pub mon: usize,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

pub fn place_window(r: &Rect, monitors: &[(usize, Rect)]) -> Option<Placed> {
    let (cx, cy) = (f64::from(r.left + r.right) / 2.0, f64::from(r.top + r.bottom) / 2.0);
    let inside = |m: &Rect| cx >= m.left.into() && cx < m.right.into() && cy >= m.top.into() && cy < m.bottom.into();
    let overlap = |m: &Rect| {
        let (w, h) = (r.right.min(m.right) - r.left.max(m.left), r.bottom.min(m.bottom) - r.top.max(m.top));
        if w > 0 && h > 0 { i64::from(w) * i64::from(h) } else { 0 }
    };
    let (mon, m) = monitors.iter().find(|(_, m)| inside(m)).or_else(|| {
        let mut best = None;
        let mut area = 0;
        for c in monitors {
            if overlap(&c.1) > area {
                area = overlap(&c.1);
                best = Some(c);
            }
        }
        best
    })?;
    let fx = |v: i32| clamp(f64::from(v - m.left) / f64::from(m.w().max(1)), 0.0, 1.0);
    let fy = |v: i32| clamp(f64::from(v - m.top) / f64::from(m.h().max(1)), 0.0, 1.0);
    let (x0, y0, x1, y1) = (fx(r.left), fy(r.top), fx(r.right), fy(r.bottom));
    if x1 - x0 < 0.01 || y1 - y0 < 0.01 {
        return None;
    }
    let q = |v: f64| round(v * 10000.0) / 10000.0;
    Some(Placed { mon: *mon, x: q(x0), y: q(y0), w: q(x1 - x0), h: q(y1 - y0) })
}

pub fn listable(visible: bool, title: &str, tool_window: bool, cloaked: bool, w: i32, h: i32) -> bool {
    visible && !cloaked && !tool_window && !title.trim().is_empty() && w > 40 && h > 40
}

/// "C:\...\chrome.exe" -> "chrome"
pub fn exe_name(path: &str) -> String {
    let base = path.rsplit(['\\', '/']).next().unwrap_or("");
    let cut = base.len().saturating_sub(4);
    match base.get(cut..) {
        Some(e) if e.eq_ignore_ascii_case(".exe") => base[..cut].to_string(),
        _ => base.to_string(),
    }
}

// ---- caret for the typing zoom

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Caret {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// Caret in the frame of the monitor a phone is viewing.
pub fn norm_caret(rect: Option<Caret>, mon: Option<Rect>) -> Value {
    let (Some(r), Some(m)) = (rect, mon) else { return json!({ "none": true }) };
    let (w, h) = (f64::from(m.w().max(1)), f64::from(m.h().max(1)));
    let (left, top) = (f64::from(m.left), f64::from(m.top));
    let (cx, cy) = (r.x + r.w / 2.0, r.y + r.h / 2.0);
    json!({
        "x": (r.x - left) / w, "y": (r.y - top) / h, "h": r.h / h,
        "on": cx >= left && cx < left + w && cy >= top && cy < top + h,
    })
}

/// Same key = not worth sending again.
pub fn caret_key(msg: &Value) -> String {
    if msg["none"] == true {
        return "none".into();
    }
    let r = |k: &str| round(num(&msg[k]) * 1000.0);
    format!("{}:{}:{}:{}", r("x"), r("y"), r("h"), u8::from(msg["on"] == true))
}

// ---- is someone using the PC's own mouse?

/// The cursor moved while the agent injected nothing for a moment.
#[derive(Default)]
pub struct Presence {
    at: Option<(i32, i32)>,
    local_at: Option<f64>,
}

impl Presence {
    const INJECT_GRACE_MS: f64 = 350.0;
    const LOCAL_HOLD_MS: f64 = 2500.0;

    pub fn step(&mut self, pos: (i32, i32), now: f64, last_inject: f64) -> bool {
        let moved = self.at.is_some_and(|(x, y)| (pos.0 - x).abs() > 1 || (pos.1 - y).abs() > 1);
        self.at = Some(pos);
        if moved && now - last_inject > Self::INJECT_GRACE_MS {
            self.local_at = Some(now);
        }
        self.local_at.is_some_and(|t| t > 0.0 && now - t < Self::LOCAL_HOLD_MS)
    }
}

// ---- tunnels

pub fn tunnel_backoff_ms(prev: u64) -> u64 {
    (prev * 2).clamp(2000, 60_000)
}

/// A new trycloudflare.com name can take minutes to appear in DNS, and a restart
/// makes another new name: one that never answered yet gets this long.
const TUNNEL_WARMUP_MS: f64 = 15.0 * 60_000.0;

pub fn tunnel_unhealthy(fails: u32, ever_ok: bool, age_ms: f64) -> bool {
    fails >= 3 && (ever_ok || age_ms >= TUNNEL_WARMUP_MS)
}

/// Addresses for the phone, the ones that answered last first.
pub fn order_tunnels<'a>(slots: impl Iterator<Item = (&'a str, bool)> + Clone) -> Vec<String> {
    let of = |ok: bool| slots.clone().filter(move |s| !s.0.is_empty() && s.1 == ok).map(|s| s.0.to_string());
    of(true).chain(of(false)).collect()
}

/// The quick tunnel's address in cloudflared's output, as wss://.
pub fn tunnel_url(text: &str) -> Option<String> {
    const END: &str = ".trycloudflare.com";
    let low = text.to_ascii_lowercase();
    low.match_indices("https://").find_map(|(at, p)| {
        let name = &low[at + p.len()..];
        let n = name.find(|c: char| !c.is_ascii_alphanumeric() && c != '-').unwrap_or(name.len());
        (n > 0 && name[n..].starts_with(END)).then(|| format!("wss://{}{END}", &name[..n]))
    })
}

// ---- versions

/// -1 / 0 / 1 for "v1.2.0" style tags.
pub fn compare_versions(a: &str, b: &str) -> i32 {
    let parts = |s: &str| -> Vec<u64> { s.strip_prefix(['v', 'V']).unwrap_or(s).split(['.', '+', '-']).map(parse_int).collect() };
    let (a, b) = (parts(a), parts(b));
    let at = |v: &[u64], i: usize| v.get(i).copied().unwrap_or(0);
    (0..a.len().max(b.len())).map(|i| at(&a, i).cmp(&at(&b, i)) as i32).find(|c| *c != 0).unwrap_or(0)
}

/// The zip a one-click update downloads: the small one when the release has it.
fn update_asset(release: &Value) -> Value {
    let find = |end: &str| {
        release["assets"].as_array().into_iter().flatten().find(|a| {
            a["browser_download_url"].as_str().is_some_and(|u| u.starts_with("https://")) && text(&a["name"]).to_ascii_lowercase().ends_with(end)
        })
    };
    let small = find("-update.zip");
    match small.or_else(|| find("-windows.zip")) {
        Some(a) => json!({ "name": a["name"], "url": a["browser_download_url"], "size": jnum(num0(&a["size"])), "full": small.is_none() }),
        None => Value::Null,
    }
}

pub const RELEASES_PAGE: &str = "https://github.com/rfibyzan/PCRemote/releases/latest";

/// { tag, url, asset } when the latest release is newer than `current`, else null.
pub fn newer_release(current: &str, latest: &Value) -> Value {
    let tag = text(&latest["tag_name"]);
    let hidden = crate::js::truthy(&latest["draft"]) || crate::js::truthy(&latest["prerelease"]);
    if current.is_empty() || tag.is_empty() || hidden || compare_versions(&tag, current) <= 0 {
        return Value::Null;
    }
    json!({ "tag": tag, "url": latest["html_url"].as_str().unwrap_or(RELEASES_PAGE), "asset": update_asset(latest) })
}

pub fn progress_text(p: &Value) -> String {
    let mb = |k: &str| format!("{:.1}", num0(&p[k]) / 1_048_576.0);
    match p["phase"].as_str().unwrap_or("") {
        "download" if num0(&p["total"]) > 0.0 => {
            format!("Mengunduh {}% ({} / {} MB)", (num0(&p["done"]) / num0(&p["total"]) * 100.0).floor(), mb("done"), mb("total"))
        }
        "download" => format!("Mengunduh {} MB", mb("done")),
        "extract" => "Membuka paket…".into(),
        "apply" => "Memasang, PC Remote akan mulai ulang…".into(),
        "error" => format!("Gagal: {}", text(&p["error"])),
        _ => String::new(),
    }
}

// ---- Start menu apps

const JUNK_NAME: [&str; 11] =
    ["uninstall", "uninstaller", "hapus instal", "readme", "read me", "help", "documentation", "release notes", "website", "license", "changelog"];
const JUNK_TARGET: [&str; 10] = [".url", ".htm", ".html", ".chm", ".txt", ".pdf", ".md", ".rtf", ".ini", ".log"];

/// `word` in `hay` with no letter, digit or _ directly next to it (regex \b).
pub fn has_word(hay: &str, word: &str) -> bool {
    let edge = |c: Option<char>| !c.is_some_and(|c| c.is_ascii_alphanumeric() || c == '_');
    hay.match_indices(word).any(|(i, w)| edge(hay[..i].chars().next_back()) && edge(hay[i + w.len()..].chars().next()))
}

/// Order of an app list: symbols, digits, letters; accents count as their letter.
fn sort_key(name: &str) -> Vec<(u8, char)> {
    let base = |c: char| match c {
        'à'..='å' => 'a',
        'è'..='ë' => 'e',
        'ì'..='ï' => 'i',
        'ò'..='ö' => 'o',
        'ù'..='ü' => 'u',
        'ç' => 'c',
        'ñ' => 'n',
        c => c,
    };
    let class = |c: char| if c.is_alphabetic() { 2 } else { u8::from(c.is_numeric()) };
    name.to_lowercase().chars().map(base).map(|c| (class(c), c)).collect()
}

/// Rows from the PowerShell scan -> clean A-Z list without doubles.
pub fn clean_apps(rows: &Value) -> Vec<Value> {
    let one = [rows.clone()];
    let rows = rows.as_array().map_or(&one[..], |a| a);
    let mut seen = std::collections::HashSet::new();
    let mut out = vec![];
    for r in rows {
        let get = |k: &str| text(&r[k]).trim().to_string();
        let (id, name, target) = (get("id"), get("name"), get("target"));
        let (low, tl) = (name.to_lowercase(), target.to_ascii_lowercase());
        let junk = JUNK_NAME.iter().any(|w| has_word(&low, w)) || JUNK_TARGET.iter().any(|e| tl.ends_with(e)) || tl.starts_with("http:") || tl.starts_with("https:");
        if id.is_empty() || name.is_empty() || junk || !seen.insert(low) {
            continue;
        }
        let target = if target.is_empty() { Value::Null } else { target.into() };
        out.push(json!({ "id": id, "name": name, "icon": r["icon"], "admin": tl.ends_with(".exe"), "target": target }));
    }
    out.sort_by_cached_key(|a| sort_key(&text(&a["name"])));
    out
}

/// What goes to the phone: no target paths.
pub fn apps_for_phone(list: &[Value]) -> Value {
    list.iter().map(|a| json!({ "id": a["id"], "name": a["name"], "icon": a["icon"], "admin": a["admin"] })).collect()
}

#[cfg(test)]
mod held_tests {
    use super::Held;
    use serde_json::json;

    /// Type tab: a tapped modifier is a key that only goes down.
    #[test]
    fn a_key_sent_down_only_is_held_until_it_comes_up() {
        let mut h = Held::default();
        for m in [json!({ "t": "key", "key": "Ctrl", "down": true }), json!({ "t": "key", "key": "win", "down": true }), json!({ "t": "key", "key": "a" })] {
            h.note(&m);
        }
        assert_eq!(h.keys, ["ctrl", "win"]);
        h.note(&json!({ "t": "key", "key": "win", "up": true }));
        h.note(&json!({ "t": "combo", "keys": ["ctrl"], "release": true }));
        assert!(h.keys.is_empty());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_tunnel_address_in_cloudflared_output() {
        let log = "INF |  https://Fancy-words-9.trycloudflare.com  |\nhttps://developers.cloudflare.com/x";
        assert_eq!(tunnel_url(log).as_deref(), Some("wss://fancy-words-9.trycloudflare.com"));
        assert_eq!(tunnel_url("see https://developers.cloudflare.com and https://.trycloudflare.com"), None);
    }

    #[test]
    fn phones_do_not_get_target_paths() {
        let list = clean_apps(&json!([{ "id": "1", "name": "Zoom", "target": "C:\\z.exe", "icon": "aa" }]));
        assert_eq!(apps_for_phone(&list), json!([{ "id": "1", "name": "Zoom", "icon": "aa", "admin": true }]));
    }
}
