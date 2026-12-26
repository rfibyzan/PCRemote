//! Two Cloudflare quick tunnels. When one dies the phone moves to the other, which has
//! already waited out Cloudflare, while the dead one is replaced in the background.
use crate::js::{now_ms, Lock};
use crate::plan::{order_tunnels, tunnel_backoff_ms, tunnel_unhealthy, tunnel_url};
use crate::proc::{agent_dir, find_tool, hidden, spawn_owned};
use std::{env, path::PathBuf, process::Stdio, sync::{Arc, Mutex}, time::{Duration, Instant}};
use tokio::{io::{AsyncReadExt, AsyncRead}, sync::Notify};

/// Grace after a new address before it is asked at all.
const FIRST_PROBE_MS: f64 = 20_000.0;
const COUNT: usize = 2;

#[derive(Clone, Default)]
struct Slot {
    url: String,
    ready_at: f64,
    ever_ok: bool,
    last_ok: bool,
    fails: u32,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Snapshot {
    pub tunnels: Vec<String>,
    pub reachable: bool,
}

#[derive(Default)]
struct Pool {
    slots: [Slot; COUNT],
}

impl Pool {
    fn snapshot(&self) -> Snapshot {
        Snapshot { tunnels: order_tunnels(self.slots.iter().map(|s| (&*s.url, s.last_ok))), reachable: self.slots.iter().any(|s| s.last_ok) }
    }

    /// cloudflared printed an address, or "" when it ended.
    fn set_url(&mut self, i: usize, url: &str, now: f64) {
        if self.slots[i].url == url {
            return;
        }
        crate::say!("Tunnel {}: {}", i + 1, if url.is_empty() { "down" } else { "address ready, waiting for Cloudflare" });
        self.slots[i] = Slot { url: url.into(), ready_at: now, ..Slot::default() };
    }

    /// Address to ask now, if any.
    fn due(&self, i: usize, now: f64) -> Option<String> {
        let s = &self.slots[i];
        (!s.url.is_empty() && now - s.ready_at > FIRST_PROBE_MS).then(|| s.url.clone())
    }

    /// The answer; true = replace this tunnel.
    fn probed(&mut self, i: usize, url: &str, ok: bool, now: f64) -> bool {
        let s = &mut self.slots[i];
        if s.url != url {
            return false; // replaced while we asked
        }
        s.last_ok = ok;
        if ok {
            s.ever_ok = true;
            s.fails = 0;
            return false;
        }
        s.fails += 1;
        let dead = tunnel_unhealthy(s.fails, s.ever_ok, now - s.ready_at);
        if dead {
            crate::say!("Tunnel {}: health check failed; restarting cloudflared", i + 1);
            s.fails = 0;
        }
        dead
    }
}

#[derive(Default)]
pub struct Tunnels {
    pool: Mutex<Pool>,
    restart: [Notify; COUNT],
    last: Mutex<Snapshot>,
}

impl Tunnels {
    /// `changed` runs whenever the addresses or their reachability change.
    pub fn start(port: u16, changed: impl Fn(Snapshot) + Send + Sync + 'static) -> Arc<Self> {
        let me = Arc::new(Self::default());
        let changed: Arc<dyn Fn(Snapshot) + Send + Sync> = Arc::new(changed);
        for i in 0..COUNT {
            tokio::spawn(me.clone().supervise(i, port, changed.clone()));
        }
        me
    }

    fn sync(&self, changed: &(dyn Fn(Snapshot) + Sync)) {
        let next = self.pool.lck().snapshot();
        let old = std::mem::replace(&mut *self.last.lck(), next.clone());
        if old == next {
            return;
        }
        if old.reachable != next.reachable {
            crate::say!("Internet: {}", if next.reachable { "reachable from outside" } else { "not reachable" });
        }
        changed(next);
    }

    /// Asks every tunnel for /health from the internet side.
    pub async fn check(&self, changed: &(dyn Fn(Snapshot) + Sync)) {
        let ask = (0..COUNT).map(|i| async move {
            let Some(url) = self.pool.lck().due(i, now_ms()) else { return };
            let at = format!("{}/health", url.replacen("wss:", "https:", 1));
            let ok = crate::web::blocking(move || crate::web::get_json(&at, 8).is_ok_and(|v| v["ok"] == true)).await == Some(true);
            if self.pool.lck().probed(i, &url, ok, now_ms()) {
                self.restart[i].notify_one();
            }
        });
        futures_util::future::join_all(ask).await;
        self.sync(changed);
    }

    /// After sleep the old connections are dead.
    pub fn restart_all(&self) {
        self.restart.iter().for_each(Notify::notify_one);
    }

    async fn supervise(self: Arc<Self>, i: usize, port: u16, changed: Arc<dyn Fn(Snapshot) + Send + Sync>) {
        let mut delay = 2000;
        loop {
            if let Some(bin) = cloudflared().await {
                let mut had_url = false;
                let on_url = |url: String| {
                    had_url = true;
                    self.pool.lck().set_url(i, &url, now_ms());
                    self.sync(&*changed);
                };
                let asked = run_once(&bin, port, &self.restart[i], on_url).await;
                self.pool.lck().set_url(i, "", now_ms());
                self.sync(&*changed);
                if had_url || asked {
                    delay = 2000;
                }
                crate::say!("cloudflared exited; retrying in {}s", delay / 1000);
            }
            tokio::time::sleep(Duration::from_millis(delay)).await;
            delay = tunnel_backoff_ms(delay);
        }
    }
}

/// One cloudflared until it ends, is asked to restart (true) or gives no address in 90 s.
async fn run_once(bin: &PathBuf, port: u16, restart: &Notify, mut on_url: impl FnMut(String)) -> bool {
    let mut cmd = hidden(bin);
    cmd.args(["tunnel", "--url", &format!("http://127.0.0.1:{port}"), "--no-autoupdate", "--protocol", "http2", "--edge-ip-version", "4"]);
    let mut child = match spawn_owned(cmd.stderr(Stdio::piped())) {
        Ok(c) => c,
        Err(e) => {
            crate::say!("cloudflared not started: {e}");
            return false;
        }
    };
    let Some(mut err) = child.stderr.take() else { return false };
    let deadline = Instant::now() + Duration::from_secs(90);
    let (mut found, mut tail) = (String::new(), String::new());
    loop {
        tokio::select! {
            more = read_some(&mut err, &mut tail) => {
                if !more {
                    let _ = child.wait().await;
                    return false;
                }
                if let Some(url) = tunnel_url(&tail).filter(|u| *u != found) {
                    found.clone_from(&url);
                    on_url(url);
                }
            }
            () = restart.notified() => return true,
            () = tokio::time::sleep_until(deadline.into()), if found.is_empty() => {
                crate::say!("cloudflared produced no URL; restarting");
                return true;
            }
        }
    }
}

/// Appends output, keeping the last few KB: an address may be split over two reads.
async fn read_some(from: &mut (impl AsyncRead + Unpin), tail: &mut String) -> bool {
    let mut buf = [0u8; 4096];
    let n = from.read(&mut buf).await.unwrap_or(0);
    tail.push_str(&String::from_utf8_lossy(&buf[..n]));
    if tail.len() > 8192 {
        let at = (tail.len() - 4096..tail.len()).find(|i| tail.is_char_boundary(*i)).unwrap_or(0);
        tail.drain(..at);
    }
    n > 0
}

/// Next to the agent, installed, or fetched once (~50 MB, not in the release zip).
async fn cloudflared() -> Option<PathBuf> {
    static ONE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    const URL: &str = "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe";
    let _one = ONE.lock().await;
    let usual = [
        "C:\\Program Files\\cloudflared\\cloudflared.exe".into(),
        "C:\\Program Files (x86)\\cloudflared\\cloudflared.exe".into(),
        crate::store::local_app_data().join("Microsoft\\WinGet\\Links\\cloudflared.exe"),
    ];
    if let Some(p) = find_tool("cloudflared.exe").or_else(|| usual.into_iter().find(|p: &PathBuf| p.is_file())) {
        return Some(p);
    }
    let dir = env::var_os("PCREMOTE_RUNTIME").map_or_else(|| agent_dir().join(".."), PathBuf::from);
    let (to, tmp) = (dir.join("cloudflared.exe"), dir.join("cloudflared.exe.part"));
    crate::say!("cloudflared belum ada, mengunduh sekali (~50 MB)...");
    let part = tmp.clone();
    let got = crate::web::blocking(move || crate::web::download(URL, &part, 0, |_, _| {})).await?;
    let saved = match got {
        Ok(n) if n < 5_000_000 => Err("file terlalu kecil".into()),
        Ok(_) => std::fs::rename(&tmp, &to).map_err(|e| e.to_string()),
        Err(e) => Err(e),
    };
    match saved {
        Ok(()) => {
            crate::say!("cloudflared terunduh: {}", to.display());
            Some(to)
        }
        Err(e) => {
            crate::say!("unduh cloudflared gagal: {e}");
            let _ = std::fs::remove_file(tmp);
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const A: &str = "wss://a.trycloudflare.com";
    const B: &str = "wss://b.trycloudflare.com";

    fn check(p: &mut Pool, now: f64, up: &[&str]) -> Vec<usize> {
        (0..COUNT).filter(|i| p.due(*i, now).is_some_and(|u| p.probed(*i, &u, up.contains(&&*u), now))).collect()
    }

    #[test]
    fn addresses_show_at_once_and_the_one_that_answers_goes_first() {
        let mut p = Pool::default();
        assert_eq!(p.snapshot(), Snapshot::default());
        p.set_url(0, A, 0.0);
        p.set_url(1, B, 0.0);
        assert_eq!(p.snapshot(), Snapshot { tunnels: vec![A.into(), B.into()], reachable: false });
        check(&mut p, 19_000.0, &[B]);
        assert!(!p.snapshot().reachable, "not asked in the first 20 s");
        check(&mut p, 21_000.0, &[B]);
        assert_eq!(p.snapshot(), Snapshot { tunnels: vec![B.into(), A.into()], reachable: true });
        p.set_url(1, "", 22_000.0);
        assert_eq!(p.snapshot(), Snapshot { tunnels: vec![A.into()], reachable: false });
    }

    #[test]
    fn a_new_tunnel_keeps_its_name_while_a_dead_one_is_replaced_fast() {
        let mut p = Pool::default();
        p.set_url(0, A, 0.0);
        for _ in 0..5 {
            assert!(check(&mut p, 21_000.0, &[]).is_empty(), "Cloudflare may still be catching up");
        }
        assert_eq!(check(&mut p, 901_000.0, &[]), [0], "replaced after the warm-up");
        p.set_url(1, B, 901_000.0);
        assert!(check(&mut p, 930_000.0, &[A, B]).is_empty());
        let rounds: Vec<_> = (0..3).map(|_| check(&mut p, 960_000.0, &[A])).collect();
        assert_eq!(rounds, [vec![], vec![], vec![1]]);
    }

    #[tokio::test]
    async fn finds_an_address_split_over_two_reads() {
        let mut tail = String::new();
        read_some(&mut &b"INF https://some-name.trycl"[..], &mut tail).await;
        assert_eq!(tunnel_url(&tail), None);
        read_some(&mut &b"oudflare.com |"[..], &mut tail).await;
        assert_eq!(tunnel_url(&tail).as_deref(), Some("wss://some-name.trycloudflare.com"));
    }
}
