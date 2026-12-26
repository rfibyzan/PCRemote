//! What the agent keeps in %APPDATA%\PCRemote: pairing code, known phones, phone settings.
use crate::crypto::{generate_code, normalize_code};
use crate::js::{cut, jnum, len16, now_ms, num, num0, text};
use serde_json::{json, Map, Value};
use std::{env, fs, path::PathBuf};

fn data_file(override_var: &str, name: &str) -> PathBuf {
    env::var_os(override_var).filter(|v| !v.is_empty()).map_or_else(|| lock_path().with_file_name(name), PathBuf::from)
}

pub fn roaming() -> PathBuf {
    env::var_os("APPDATA").map_or_else(|| home().join("AppData").join("Roaming"), PathBuf::from)
}

pub fn home() -> PathBuf {
    env::var_os("USERPROFILE").map_or_else(|| PathBuf::from("."), PathBuf::from)
}

pub fn local_app_data() -> PathBuf {
    env::var_os("LOCALAPPDATA").map_or_else(|| home().join("AppData").join("Local"), PathBuf::from)
}

// ---- pairing code (lock.json)

pub fn lock_path() -> PathBuf {
    env::var_os("PCREMOTE_LOCK").filter(|v| !v.is_empty()).map_or_else(|| roaming().join("PCRemote").join("lock.json"), PathBuf::from)
}

fn read_json(file: &PathBuf) -> Option<Value> {
    serde_json::from_slice(&fs::read(file).ok()?).ok()
}

/// Written next to the file and renamed over it, so a crash never leaves half a file.
fn write_json(file: &PathBuf, v: &Value) -> std::io::Result<()> {
    if let Some(dir) = file.parent() {
        fs::create_dir_all(dir)?;
    }
    let tmp = file.with_extension("json.tmp");
    fs::write(&tmp, format!("{v:#}\n"))?;
    fs::rename(&tmp, file)
}

pub fn load_code() -> String {
    let code = read_json(&lock_path()).map(|v| normalize_code(&text(&v["code"]))).unwrap_or_default();
    if code.len() >= 8 { code } else { new_code() }
}

/// Makes and stores a fresh code: first run, or "Buat ulang" in the dashboard.
pub fn new_code() -> String {
    let code = generate_code();
    if let Err(e) = write_json(&lock_path(), &json!({ "code": code, "created": jnum(now_ms()) })) {
        crate::say!("kode pairing tidak tersimpan: {e}");
    }
    code
}

pub fn display_code(code: &str) -> String {
    let n = normalize_code(code);
    if n.len() == 8 { format!("{} {}", &n[..4], &n[4..]) } else { n }
}

// ---- phones (devices.json)

const MAX_DEVICES: usize = 30;
const MAX_LOG: usize = 60;

fn clip(v: &str, max: usize) -> String {
    let clean: String = v.chars().filter(|c| *c as u32 > 0x1f).collect();
    cut(clean.trim(), max)
}

/// Clean what the phone claims about itself. Never trusted for auth.
pub fn sanitize_device(raw: &Value, ip: &str) -> Map<String, Value> {
    let get = |k: &str, n: usize| clip(&text(&raw[k]), n);
    let or = |s: String, d: &str| if s.is_empty() { d.to_string() } else { s };
    let mut id: String = get("id", 64).chars().filter(|c| c.is_ascii_alphanumeric() || "_.:-".contains(*c)).collect();
    if id.is_empty() {
        id = format!("ip-{}", or(clip(ip, 45), "unknown"));
    }
    let dev = json!({ "id": id, "name": or(get("name", 60), "Unknown phone"), "model": get("model", 60), "os": get("os", 30), "app": get("app", 20) });
    match dev {
        Value::Object(m) => m,
        _ => Map::new(),
    }
}

pub struct Devices {
    file: PathBuf,
    known: Map<String, Value>,
    blocked: Vec<String>,
    log: Vec<Value>,
}

impl Devices {
    pub fn open() -> Self {
        Self::at(data_file("PCREMOTE_DEVICES", "devices.json"))
    }

    pub fn at(file: PathBuf) -> Self {
        let raw = read_json(&file).unwrap_or_default();
        Self {
            known: raw["devices"].as_object().cloned().unwrap_or_default(),
            blocked: raw["blocked"].as_array().map(|a| a.iter().map(text).collect()).unwrap_or_default(),
            log: vec![],
            file,
        }
    }

    fn save(&self) {
        let _ = write_json(&self.file, &json!({ "devices": self.known, "blocked": self.blocked }));
    }

    pub fn is_blocked(&self, id: &str) -> bool {
        self.blocked.iter().any(|b| b == id)
    }

    /// Record a successful connection.
    pub fn seen(&mut self, dev: &Map<String, Value>, ip: &str, link: &str, now: f64) {
        let id = text(&dev["id"]);
        let mut d = self.known.get(&id).and_then(Value::as_object).cloned().unwrap_or_else(|| {
            let mut m = Map::new();
            m.insert("firstSeen".into(), jnum(now));
            m
        });
        let count = d.get("count").map_or(0.0, num0) + 1.0;
        d.extend(dev.clone());
        d.insert("lastSeen".into(), jnum(now));
        d.insert("lastIp".into(), clip(ip, 45).into());
        d.insert("lastLink".into(), link.into());
        d.insert("count".into(), jnum(count));
        self.known.insert(id, d.into());
        for old in self.newest_first().into_iter().skip(MAX_DEVICES) {
            let id = text(&old["id"]);
            if !self.is_blocked(&id) {
                self.known.shift_remove(&id);
            }
        }
        self.save();
    }

    pub fn touch(&mut self, id: &str, now: f64) {
        if let Some(Value::Object(d)) = self.known.get_mut(id) {
            d.insert("lastSeen".into(), jnum(now));
            self.save();
        }
    }

    pub fn set_blocked(&mut self, id: &str, on: bool) {
        self.blocked.retain(|b| b != id);
        if on {
            self.blocked.push(id.into());
        }
        self.save();
    }

    pub fn forget(&mut self, id: &str) {
        self.known.shift_remove(id);
        self.set_blocked(id, false);
    }

    pub fn name(&self, id: &str) -> Option<String> {
        self.known.get(id).map(|d| text(&d["name"])).filter(|n| !n.is_empty())
    }

    fn newest_first(&self) -> Vec<Value> {
        let mut all: Vec<Value> = self.known.values().cloned().collect();
        all.sort_by(|a, b| num0(&b["lastSeen"]).total_cmp(&num0(&a["lastSeen"])));
        all
    }

    pub fn list(&self) -> Vec<Value> {
        let mut all = self.newest_first();
        for d in &mut all {
            d["blocked"] = self.is_blocked(&text(&d["id"])).into();
        }
        all
    }

    /// One line in the dashboard's connection log.
    pub fn log(&mut self, line: &str, kind: &str) {
        self.log.insert(0, json!({ "ts": jnum(now_ms()), "kind": kind, "text": clip(line, 160) }));
        self.log.truncate(MAX_LOG);
        crate::say!("[conn] {line}");
    }

    pub fn logs(&self) -> &[Value] {
        &self.log
    }
}

// ---- phone settings (settings.json): { v: 1, items: { key: { v, ts } } }, newest ts wins

const MAX_VALUE: usize = 64 * 1024;
const MAX_TOTAL: usize = 512 * 1024;
const MAX_KEYS: usize = 64;

fn valid_key(k: &str) -> bool {
    k.len() <= 48 && k.starts_with(|c: char| c.is_ascii_alphabetic()) && k.bytes().all(|c| c.is_ascii_alphanumeric() || b"_.-".contains(&c))
}

/// (all items after the merge, only the changed ones)
pub fn merge_settings(items: &Map<String, Value>, set: &Value) -> (Map<String, Value>, Map<String, Value>) {
    let mut next = items.clone();
    let mut changed = Map::new();
    for (key, entry) in set.as_object().into_iter().flatten() {
        let ts = num(&entry["ts"]);
        let Some(v) = entry.get("v") else { continue };
        if !valid_key(key) || !ts.is_finite() || ts <= 0.0 || len16(&v.to_string()) > MAX_VALUE {
            continue;
        }
        match next.get(key) {
            Some(cur) if num(&cur["ts"]) >= ts => continue,
            None if next.len() >= MAX_KEYS => continue,
            _ => {}
        }
        let entry = json!({ "v": v, "ts": jnum(ts) });
        next.insert(key.clone(), entry.clone());
        changed.insert(key.clone(), entry);
    }
    if len16(&serde_json::to_string(&next).unwrap_or_default()) > MAX_TOTAL {
        return (items.clone(), Map::new());
    }
    (next, changed)
}

pub struct Settings {
    file: PathBuf,
    pub items: Map<String, Value>,
}

impl Settings {
    pub fn open() -> Self {
        Self::at(data_file("PCREMOTE_SETTINGS", "settings.json"))
    }

    pub fn at(file: PathBuf) -> Self {
        let items = read_json(&file).and_then(|v| v["items"].as_object().cloned()).unwrap_or_default();
        Self { file, items }
    }

    /// Merge and store; returns what changed.
    pub fn apply(&mut self, set: &Value) -> Map<String, Value> {
        let (items, changed) = merge_settings(&self.items, set);
        if !changed.is_empty() {
            self.items = items;
            let _ = write_json(&self.file, &json!({ "v": 1, "items": self.items }));
        }
        changed
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let dir = env::temp_dir().join(format!("pcremote-test-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        dir.join("data.json")
    }

    fn dev(id: &str) -> Map<String, Value> {
        sanitize_device(&json!({ "id": id, "name": format!("HP {id}") }), "")
    }

    #[test]
    fn phones_survive_a_restart_with_count_and_block() {
        let f = temp("dev");
        let mut d = Devices::at(f.clone());
        d.seen(&dev("a"), "10.0.0.9", "wifi", 1000.0);
        d.seen(&dev("a"), "10.0.0.9", "usb", 2000.0);
        d.seen(&dev("b"), "", "internet", 3000.0);
        d.set_blocked("a", true);
        let d = Devices::at(f.clone());
        let l = d.list();
        assert_eq!(l.iter().map(|x| text(&x["id"])).collect::<Vec<_>>(), ["b", "a"]);
        assert_eq!(l[1]["count"], 2);
        assert_eq!(l[1]["firstSeen"], 1000);
        assert_eq!(l[1]["lastLink"], "usb");
        assert_eq!(l[1]["blocked"], true);
        assert!(d.is_blocked("a") && !d.is_blocked("b"));
        fs::remove_dir_all(f.parent().unwrap()).unwrap();
    }

    #[test]
    fn old_phones_are_pruned_but_blocked_ones_stay() {
        let f = temp("prune");
        let mut d = Devices::at(f.clone());
        d.seen(&dev("first"), "", "wifi", 1.0);
        d.seen(&dev("second"), "", "wifi", 2.0);
        d.set_blocked("first", true);
        for i in 0..30 {
            d.seen(&dev(&format!("n{i}")), "", "wifi", 10.0 + f64::from(i));
        }
        assert!(d.name("first").is_some());
        assert!(d.name("second").is_none());
        d.forget("first");
        assert!(!d.is_blocked("first") && d.name("first").is_none());
        fs::remove_dir_all(f.parent().unwrap()).unwrap();
    }

    #[test]
    fn settings_are_stored_and_older_values_lose() {
        let f = temp("set");
        let mut s = Settings::at(f.clone());
        assert_eq!(s.apply(&json!({ "a": { "v": 1, "ts": 5 } })).len(), 1);
        assert!(s.apply(&json!({ "a": { "v": 2, "ts": 4 } })).is_empty());
        assert_eq!(Settings::at(f.clone()).items["a"]["v"], 1);
        fs::remove_dir_all(f.parent().unwrap()).unwrap();
    }

    #[test]
    fn connection_log_keeps_the_newest_60() {
        let mut d = Devices::at(temp("log"));
        for i in 0..70 {
            d.log(&format!("baris {i}"), "info");
        }
        assert_eq!(d.logs().len(), 60);
        assert_eq!(d.logs()[0]["text"], "baris 69");
    }
}
