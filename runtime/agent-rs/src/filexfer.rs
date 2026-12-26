//! Files PC <-> phone over the same WebSocket, as base64 pieces.
//!
//!   sender   {t:"fileStart", id, name, size}   receiver {t:"fileReady", id}
//!   sender   {t:"fileChunk", id, seq, b64}     receiver {t:"fileAck", id, got}
//!   sender   {t:"fileEnd", id}                 receiver {t:"fileDone", id, name, path}
//!   either   {t:"fileCancel", id}              either   {t:"fileError", id, error}
//!
//! At most WINDOW pieces wait for an answer, so a big file never floods the socket
//! that also carries the picture and the input.
use crate::js::{Lock, cut, num, text};
use crate::phone::{AnyPhone, Phone};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use serde_json::{json, Value};
use std::{collections::HashMap, fs, io::{Read, Write}, path::{Path, PathBuf}, sync::{Arc, Mutex}, time::Duration};
use tokio::sync::Notify;

const CHUNK: usize = 48 * 1024;
const WINDOW: u64 = 8;
const MAX_FILE: f64 = 2.0 * 1024.0 * 1024.0 * 1024.0;
const STEP_TIMEOUT: Duration = Duration::from_secs(20);

/// Safe as one Windows file name.
pub fn safe_name(name: &str) -> String {
    let base = name.rsplit(['\\', '/']).next().unwrap_or("");
    let s: String = base.chars().map(|c| if (c as u32) < 0x20 || ":*?\"<>|".contains(c) { '_' } else { c }).collect();
    let s = cut(s.trim_matches(|c: char| c == '.' || c.is_whitespace()), 180);
    if s.is_empty() {
        return "file".into();
    }
    let stem = s.split('.').next().unwrap_or("").to_ascii_lowercase();
    let port = |p: &str| stem.strip_prefix(p).is_some_and(|n| n.len() == 1 && n.as_bytes()[0].is_ascii_digit());
    if matches!(&*stem, "con" | "prn" | "aux" | "nul") || port("com") || port("lpt") { format!("_{s}") } else { s }
}

/// dir\name, or "name (1).ext", "name (2).ext", ... when that exists.
pub fn unique_path(dir: &Path, name: &str, exists: impl Fn(&Path) -> bool) -> PathBuf {
    let (base, ext) = match name.rfind('.') {
        Some(i) if i > 0 => name.split_at(i),
        _ => (name, ""),
    };
    let mut p = dir.join(name);
    let mut i = 1;
    while exists(&p) {
        p = dir.join(format!("{base} ({i}){ext}"));
        i += 1;
    }
    p
}

struct Incoming {
    file: fs::File,
    path: PathBuf,
    size: u64,
    got: u64,
    seq: u64,
}

#[derive(Default)]
struct Progress {
    ready: bool,
    acked: u64,
    done: bool,
    error: Option<String>,
}

struct Outgoing {
    phone: u64,
    state: Mutex<Progress>,
    wake: Notify,
}

impl Outgoing {
    async fn wait(&self, ok: impl Fn(&Progress) -> bool) -> Result<(), String> {
        let step = async {
            loop {
                let woken = self.wake.notified();
                {
                    let s = self.state.lck();
                    if let Some(e) = &s.error {
                        return Err(e.clone());
                    }
                    if ok(&s) {
                        return Ok(());
                    }
                }
                woken.await;
            }
        };
        tokio::time::timeout(STEP_TIMEOUT, step).await.unwrap_or_else(|_| Err("HP tidak menjawab".into()))
    }

    fn set(&self, f: impl FnOnce(&mut Progress)) {
        f(&mut self.state.lck());
        // notify_one keeps a permit, so an answer between check and wait is not lost.
        self.wake.notify_one();
    }
}

pub struct Files {
    inbox: PathBuf,
    incoming: Mutex<HashMap<(u64, String), Incoming>>,
    outgoing: Mutex<HashMap<String, Arc<Outgoing>>>,
}

impl Files {
    pub fn new(inbox: PathBuf) -> Self {
        Self { inbox, incoming: Mutex::default(), outgoing: Mutex::default() }
    }

    /// Handles one of the file messages.
    pub fn on_message(&self, phone: &dyn Phone, m: &Value) {
        let id = text(&m["id"]);
        let r = match m["t"].as_str().unwrap_or("") {
            "fileStart" => self.start(phone, &id, m),
            "fileChunk" => self.chunk(phone, &id, m),
            "fileEnd" => self.end(phone, &id),
            "fileCancel" if !self.answer(&id, m) => {
                self.abort((phone.id(), id));
                return;
            }
            _ => {
                self.answer(&id, m);
                return;
            }
        };
        if let Err(e) = r {
            self.abort((phone.id(), id.clone()));
            phone.send(&json!({ "t": "fileError", "id": id, "error": e }));
        }
    }

    fn abort(&self, key: (u64, String)) {
        if let Some(e) = self.incoming.lck().remove(&key) {
            drop(e.file);
            let _ = fs::remove_file(e.path);
        }
    }

    fn start(&self, phone: &dyn Phone, id: &str, m: &Value) -> Result<(), String> {
        let size = num(&m["size"]);
        if id.is_empty() || !size.is_finite() || size < 0.0 {
            return Err("permintaan tidak valid".into());
        }
        if size > MAX_FILE {
            return Err("file lebih dari 2 GB".into());
        }
        let fail = |e: std::io::Error| format!("tidak bisa menyimpan: {e}");
        fs::create_dir_all(&self.inbox).map_err(fail)?;
        let path = unique_path(&self.inbox, &safe_name(&text(&m["name"])), Path::exists);
        let file = fs::File::create(&path).map_err(fail)?;
        self.incoming.lck().insert((phone.id(), id.into()), Incoming { file, path, size: size as u64, got: 0, seq: 0 });
        phone.send(&json!({ "t": "fileReady", "id": id }));
        Ok(())
    }

    fn chunk(&self, phone: &dyn Phone, id: &str, m: &Value) -> Result<(), String> {
        let mut all = self.incoming.lck();
        let Some(e) = all.get_mut(&(phone.id(), id.into())) else { return Ok(()) };
        if num(&m["seq"]) != e.seq as f64 {
            return Err("potongan file tidak berurutan".into());
        }
        let data = B64.decode(m["b64"].as_str().unwrap_or("")).map_err(|_| "potongan file rusak")?;
        if e.got + data.len() as u64 > e.size {
            return Err("ukuran file tidak cocok".into());
        }
        e.file.write_all(&data).map_err(|e| format!("gagal menulis: {e}"))?;
        e.got += data.len() as u64;
        e.seq += 1;
        let got = e.got;
        drop(all);
        phone.send(&json!({ "t": "fileAck", "id": id, "got": got }));
        Ok(())
    }

    fn end(&self, phone: &dyn Phone, id: &str) -> Result<(), String> {
        let key = (phone.id(), id.to_string());
        let mut all = self.incoming.lck();
        match all.get(&key) {
            None => return Ok(()),
            Some(e) if e.got != e.size => return Err("file tidak lengkap".into()),
            _ => {}
        }
        let path = all.remove(&key).map(|e| e.path).unwrap_or_default();
        drop(all);
        crate::say!("File diterima dari HP: {}", path.display());
        let name = path.file_name().unwrap_or_default().to_string_lossy();
        phone.send(&json!({ "t": "fileDone", "id": id, "name": name, "path": path.to_string_lossy() }));
        Ok(())
    }

    /// The phone's answer to a file we send; false when it is about another one.
    fn answer(&self, id: &str, m: &Value) -> bool {
        let Some(o) = self.outgoing.lck().get(id).cloned() else { return false };
        o.set(|p| match m["t"].as_str().unwrap_or("") {
            "fileReady" => p.ready = true,
            "fileAck" => p.acked += 1,
            "fileDone" => p.done = true,
            _ => p.error = Some(m["error"].as_str().unwrap_or("dibatalkan di HP").into()),
        });
        true
    }

    async fn send_one(&self, phone: &AnyPhone, path: &Path, name: &str, size: u64) -> bool {
        let id = crate::crypto::hex(&crate::crypto::random::<6>());
        let o = Arc::new(Outgoing { phone: phone.id(), state: Mutex::default(), wake: Notify::new() });
        self.outgoing.lck().insert(id.clone(), o.clone());
        let send = async {
            phone.send(&json!({ "t": "fileStart", "id": id, "name": name, "size": size }));
            o.wait(|p| p.ready).await?;
            let mut file = fs::File::open(path).map_err(|e| e.to_string())?;
            let mut buf = vec![0u8; CHUNK];
            let (mut seq, mut sent) = (0u64, 0u64);
            while sent < size {
                o.wait(|p| seq - p.acked.min(seq) < WINDOW).await?;
                if !phone.open() {
                    return Err("HP terputus".into());
                }
                let want = CHUNK.min((size - sent) as usize);
                file.read_exact(&mut buf[..want]).map_err(|_| "file berubah saat dikirim")?;
                phone.send(&json!({ "t": "fileChunk", "id": id, "seq": seq, "b64": B64.encode(&buf[..want]) }));
                sent += want as u64;
                seq += 1;
            }
            o.wait(|p| p.acked >= seq).await?;
            phone.send(&json!({ "t": "fileEnd", "id": id }));
            o.wait(|p| p.done).await
        };
        let r: Result<(), String> = send.await;
        self.outgoing.lck().remove(&id);
        if let Err(e) = &r {
            if o.state.lck().error.is_none() {
                phone.send(&json!({ "t": "fileCancel", "id": id }));
            }
            crate::say!("Kirim {name} ke HP gagal: {e}");
        }
        r.is_ok()
    }

    /// Explorer "Send to": these files to every phone. (files found, transfers done)
    pub async fn send_paths(&self, paths: &[String], phones: &[AnyPhone]) -> (usize, usize) {
        let files: Vec<(PathBuf, String, u64)> = paths
            .iter()
            .filter_map(|p| {
                let meta = fs::metadata(p).ok().filter(|m| m.is_file() && m.len() as f64 <= MAX_FILE)?;
                let p = PathBuf::from(p);
                let name = safe_name(&p.file_name()?.to_string_lossy());
                Some((p, name, meta.len()))
            })
            .collect();
        let mut ok = 0;
        for phone in phones {
            for (p, name, size) in &files {
                ok += usize::from(self.send_one(phone, p, name, *size).await);
            }
        }
        (files.len(), ok)
    }

    /// A phone left: drop its half-received files, stop sending to it.
    pub fn drop_phone(&self, id: u64) {
        let keys: Vec<_> = self.incoming.lck().keys().filter(|k| k.0 == id).cloned().collect();
        for k in keys {
            self.abort(k);
        }
        for o in self.outgoing.lck().values().filter(|o| o.phone == id) {
            o.set(|p| p.error = Some("HP terputus".into()));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::phone::fake::FakePhone;

    fn temp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("pcremote-xfer-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    /// Two transfers wired back to back: one sends as the PC, one receives as the phone.
    #[tokio::test]
    async fn a_file_arrives_unchanged_through_many_pieces() {
        let dir = temp("loop");
        let data: Vec<u8> = (0..CHUNK * 20 + 1234).map(|i| (i * 7 % 251) as u8).collect();
        fs::write(dir.join("laporan.bin"), &data).unwrap();
        let pc = Arc::new(Files::new(dir.join("unused")));
        let hp = Arc::new(Files::new(dir.join("inbox")));
        let (to_hp, to_pc) = (FakePhone::new(1), FakePhone::new(2));
        // Delivered from another task, like a real socket.
        let wire = |files: Arc<Files>, from: Arc<FakePhone>| {
            let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<Value>();
            tokio::spawn(async move { while let Some(m) = rx.recv().await { files.on_message(&*from, &m); } });
            Box::new(move |m| drop(tx.send(m))) as Box<dyn Fn(Value) + Send>
        };
        *to_hp.on_send.lck() = Some(wire(hp, to_pc.clone()));
        *to_pc.on_send.lck() = Some(wire(pc.clone(), to_hp.clone()));
        let paths = [dir.join("laporan.bin"), dir.join("missing.txt")].map(|p| p.to_string_lossy().into_owned());
        assert_eq!(pc.send_paths(&paths, &[to_hp.clone()]).await, (1, 1));
        assert_eq!(fs::read(dir.join("inbox").join("laporan.bin")).unwrap(), data);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_half_received_file_goes_away_with_the_phone() {
        let dir = temp("half");
        let f = Files::new(dir.clone());
        let hp = FakePhone::new(1);
        f.on_message(&*hp, &json!({ "t": "fileStart", "id": "x", "name": "half.bin", "size": 100 }));
        f.on_message(&*hp, &json!({ "t": "fileChunk", "id": "x", "seq": 0, "b64": B64.encode([0u8; 10]) }));
        assert_eq!(hp.last("fileAck")["got"], 10);
        assert!(dir.join("half.bin").exists());
        f.drop_phone(1);
        assert!(!dir.join("half.bin").exists());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn wrong_pieces_are_refused_and_removed() {
        let dir = temp("bad");
        let f = Files::new(dir.clone());
        let hp = FakePhone::new(1);
        let start = |id: &str, size: f64| f.on_message(&*hp, &json!({ "t": "fileStart", "id": id, "name": id, "size": size }));
        let piece = |id: &str, seq: u32, n: usize| f.on_message(&*hp, &json!({ "t": "fileChunk", "id": id, "seq": seq, "b64": B64.encode(vec![1u8; n]) }));
        start("order", 9.0);
        piece("order", 1, 3);
        assert_eq!(hp.last("fileError")["error"], "potongan file tidak berurutan");
        start("large", 2.0);
        piece("large", 0, 3);
        assert_eq!(hp.last("fileError")["error"], "ukuran file tidak cocok");
        start("short", 9.0);
        piece("short", 0, 3);
        f.on_message(&*hp, &json!({ "t": "fileEnd", "id": "short" }));
        assert_eq!(hp.last("fileError")["error"], "file tidak lengkap");
        start("huge", 3e9);
        assert_eq!(hp.last("fileError")["error"], "file lebih dari 2 GB");
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 0);
        fs::remove_dir_all(dir).unwrap();
    }
}
