//! Text cursor for phones in live typing, and clipboard sync. Both poll only while a
//! phone asks for them.
use crate::desktop::{clipboard_seq, clipboard_text, set_clipboard, win32_caret};
use crate::js::{num, Lock};
use crate::phone::AnyPhone;
use crate::plan::{caret_key, norm_caret, norm_clip, Caret};
use crate::proc::{agent_dir, hidden, spawn_owned, POWERSHELL};
use futures_util::future::BoxFuture;
use serde_json::{json, Value};
use std::{process::Stdio, sync::{Arc, Mutex}, time::{Duration, Instant}};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

const TICK: Duration = Duration::from_millis(100);
const UIA_EVERY: Duration = Duration::from_millis(250);

/// Where the caret is. UI Automation (browsers, Office) is slow, so it is asked only
/// when Windows itself does not know.
pub trait Source: Send {
    fn win32(&mut self) -> Option<Caret>;
    /// None = no answer in time.
    fn uia(&mut self) -> BoxFuture<'_, Option<Option<Caret>>>;
}

#[derive(Default)]
struct Follow {
    asked: Option<Instant>,
    uia: Option<Caret>,
}

impl Follow {
    async fn read(&mut self, src: &mut dyn Source, now: Instant) -> Option<Caret> {
        if let Some(c) = src.win32() {
            self.uia = None;
            return Some(c);
        }
        if self.asked.is_none_or(|t| now - t >= UIA_EVERY) {
            self.asked = Some(now);
            // A busy app does not answer in time: keep the last place.
            if let Some(answer) = src.uia().await {
                self.uia = answer;
            }
        }
        self.uia
    }
}

#[derive(Default)]
struct Watchers {
    /// Phone and what it was last told.
    list: Vec<(AnyPhone, Option<String>)>,
    running: bool,
}

#[derive(Default)]
pub struct CaretWatch(Mutex<Watchers>);

impl CaretWatch {
    pub fn set(self: &Arc<Self>, phone: &AnyPhone, on: bool) {
        if self.want(phone, on) {
            let me = self.clone();
            tokio::spawn(async move {
                let (mut src, mut follow) = (Windows::default(), Follow::default());
                while me.tick(&mut src, &mut follow, Instant::now()).await {
                    tokio::time::sleep(TICK).await;
                }
            });
        }
    }

    pub fn drop_phone(&self, id: u64) {
        self.0.lck().list.retain(|w| w.0.id() != id);
    }

    /// True when the watching has to start.
    fn want(&self, phone: &AnyPhone, on: bool) -> bool {
        self.drop_phone(phone.id());
        let mut w = self.0.lck();
        if on {
            w.list.push((phone.clone(), None));
        }
        on && !std::mem::replace(&mut w.running, true)
    }

    /// One round; false when nobody watches any more.
    async fn tick(&self, src: &mut dyn Source, follow: &mut Follow, now: Instant) -> bool {
        let caret = if self.0.lck().list.is_empty() { None } else { follow.read(src, now).await };
        let mut w = self.0.lck();
        w.running = !w.list.is_empty();
        for (phone, told) in &mut w.list {
            let mut m = norm_caret(caret, phone.view().map(|v| v.rect));
            let key = caret_key(&m);
            if told.as_ref() != Some(&key) {
                m["t"] = "caret".into();
                phone.send(&m);
                *told = Some(key);
            }
        }
        w.running
    }
}

/// The real sources: Win32 and one long-lived PowerShell with caret-uia.ps1.
#[derive(Default)]
struct Windows {
    uia: Option<Uia>,
    died: Option<Instant>,
    n: u64,
}

struct Uia {
    _child: tokio::process::Child,
    to: tokio::process::ChildStdin,
    from: tokio::io::Lines<BufReader<tokio::process::ChildStdout>>,
}

impl Uia {
    fn start() -> Option<Self> {
        let mut c = hidden("powershell.exe");
        c.args(POWERSHELL).arg("-File").arg(agent_dir().join("caret-uia.ps1")).stdin(Stdio::piped()).stdout(Stdio::piped());
        let mut child = spawn_owned(&mut c).ok()?;
        Some(Self { to: child.stdin.take()?, from: BufReader::new(child.stdout.take()?).lines(), _child: child })
    }

    /// Err = the process is gone.
    async fn ask(&mut self, n: u64) -> std::io::Result<Option<Caret>> {
        self.to.write_all(format!("q {n}\n").as_bytes()).await?;
        self.to.flush().await?;
        while let Some(line) = self.from.next_line().await? {
            let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
            // Late answers to earlier questions have another number.
            if v["n"].as_u64() == Some(n) {
                return Ok(parse_rect(&v));
            }
        }
        Err(std::io::ErrorKind::BrokenPipe.into())
    }
}

fn parse_rect(v: &Value) -> Option<Caret> {
    let c = Caret { x: num(&v["x"]), y: num(&v["y"]), w: v["w"].as_f64().unwrap_or(1.0), h: num(&v["h"]) };
    (c.x.is_finite() && c.y.is_finite() && c.h > 0.0).then_some(c)
}

impl Source for Windows {
    fn win32(&mut self) -> Option<Caret> {
        win32_caret()
    }
    fn uia(&mut self) -> BoxFuture<'_, Option<Option<Caret>>> {
        Box::pin(async {
            if self.uia.is_none() && self.died.is_none_or(|t| t.elapsed() > Duration::from_secs(10)) {
                self.uia = Uia::start();
                self.died = self.uia.is_none().then(Instant::now);
            }
            self.n += 1;
            let Some(p) = &mut self.uia else { return Some(None) };
            match tokio::time::timeout(Duration::from_millis(300), p.ask(self.n)).await {
                Err(_) => None,
                Ok(Ok(c)) => Some(c),
                Ok(Err(_)) => {
                    self.uia = None;
                    self.died = Some(Instant::now());
                    Some(None)
                }
            }
        })
    }
}

// ---- clipboard

#[derive(Default)]
struct Clip {
    phones: Vec<AnyPhone>,
    /// Text synced last: never sent back to where it came from.
    last: String,
    seq: u32,
    running: bool,
}

impl Clip {
    /// This text goes to every syncing phone but `from`; None = nothing new.
    fn share(&mut self, text: &str, from: Option<u64>) -> Option<Vec<AnyPhone>> {
        if text.is_empty() || text == self.last {
            return None;
        }
        self.last = text.into();
        Some(self.phones.iter().filter(|p| Some(p.id()) != from).cloned().collect())
    }
}

#[derive(Default)]
pub struct ClipSync(Mutex<Clip>);

fn send_clip(phones: Vec<AnyPhone>, text: &str) {
    phones.iter().for_each(|p| p.send(&json!({ "t": "clipboard", "s": text, "auto": true })));
}

impl ClipSync {
    pub fn set(self: &Arc<Self>, phone: &AnyPhone, on: bool) {
        self.drop_phone(phone.id());
        let mut c = self.0.lck();
        if !on {
            return;
        }
        c.phones.push(phone.clone());
        if std::mem::replace(&mut c.running, true) {
            return;
        }
        c.seq = clipboard_seq(); // only copies from now on
        let me = self.clone();
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_millis(800)).await;
                {
                    let mut c = me.0.lck();
                    c.running = !c.phones.is_empty();
                    if !c.running {
                        return;
                    }
                    let seq = clipboard_seq();
                    if std::mem::replace(&mut c.seq, seq) == seq {
                        continue;
                    }
                }
                let text = norm_clip(&tokio::task::spawn_blocking(clipboard_text).await.unwrap_or_default());
                let to = me.0.lck().share(&text, None);
                send_clip(to.unwrap_or_default(), &text);
            }
        });
    }

    pub fn drop_phone(&self, id: u64) {
        self.0.lck().phones.retain(|p| p.id() != id);
    }

    /// The phone copied something: onto the PC and to the other phones.
    pub async fn from_phone(&self, id: u64, s: &str) {
        let text = norm_clip(s);
        let Some(to) = self.0.lck().share(&text, Some(id)) else { return };
        let put = text.clone();
        let _ = tokio::task::spawn_blocking(move || set_clipboard(&put)).await;
        self.0.lck().seq = clipboard_seq(); // our own write is not a new copy
        send_clip(to, &text);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::phone::fake::FakePhone;

    const RECT: Caret = Caret { x: 192.0, y: 540.0, w: 1.0, h: 20.0 };

    #[derive(Default)]
    struct Fake {
        win32: Option<Caret>,
        /// None = no answer in time.
        uia: Option<Option<Caret>>,
        asked: u32,
    }

    impl Source for Fake {
        fn win32(&mut self) -> Option<Caret> {
            self.win32
        }
        fn uia(&mut self) -> BoxFuture<'_, Option<Option<Caret>>> {
            self.asked += 1;
            let v = self.uia;
            Box::pin(async move { v })
        }
    }

    struct Rig {
        watch: CaretWatch,
        follow: Follow,
        t0: Instant,
        src: Fake,
    }

    fn rig(src: Fake) -> Rig {
        Rig { watch: CaretWatch::default(), follow: Follow::default(), t0: Instant::now(), src }
    }

    impl Rig {
        async fn tick(&mut self, ms: u64) -> bool {
            self.watch.tick(&mut self.src, &mut self.follow, self.t0 + Duration::from_millis(ms)).await
        }
    }

    fn phone(id: u64) -> (Arc<FakePhone>, AnyPhone) {
        let p = FakePhone::new(id);
        (p.clone(), p)
    }

    #[tokio::test]
    async fn the_same_place_is_sent_once() {
        let mut r = rig(Fake { win32: Some(RECT), ..Fake::default() });
        let (hp, a) = phone(1);
        assert!(r.watch.want(&a, true), "first watcher starts it");
        r.tick(0).await;
        r.tick(100).await;
        assert_eq!(hp.all("caret").len(), 1);
        assert_eq!((&hp.last("caret")["x"], &hp.last("caret")["on"]), (&json!(0.1), &json!(true)));
        assert_eq!(r.src.asked, 0, "UI Automation only when Windows has nothing");
    }

    #[tokio::test]
    async fn no_caret_is_told_once() {
        let mut r = rig(Fake { uia: Some(None), ..Fake::default() });
        let (hp, a) = phone(1);
        r.watch.want(&a, true);
        r.tick(0).await;
        r.tick(300).await;
        assert_eq!(hp.all("caret"), [json!({ "t": "caret", "none": true })]);
    }

    #[tokio::test]
    async fn ui_automation_is_asked_every_250_ms_and_a_late_answer_keeps_the_place() {
        let mut r = rig(Fake { uia: Some(Some(RECT)), ..Fake::default() });
        let (hp, a) = phone(1);
        r.watch.want(&a, true);
        for (ms, asked) in [(0, 1), (100, 1), (200, 1), (260, 2)] {
            r.tick(ms).await;
            assert_eq!(r.src.asked, asked, "at {ms} ms");
        }
        r.src.uia = None;
        r.tick(600).await;
        assert_eq!(hp.all("caret").len(), 1);
    }

    #[tokio::test]
    async fn each_phone_has_its_own_last_place_and_the_last_one_ends_it() {
        let mut r = rig(Fake { win32: Some(RECT), ..Fake::default() });
        let ((ha, a), (hb, b)) = (phone(1), phone(2));
        r.watch.want(&a, true);
        r.tick(0).await;
        assert!(!r.watch.want(&b, true), "already running");
        r.tick(100).await;
        assert_eq!((ha.all("caret").len(), hb.all("caret").len()), (1, 1));
        r.watch.want(&a, false);
        r.watch.want(&a, true);
        r.tick(200).await;
        assert_eq!(ha.all("caret").len(), 2, "asking again gets the place again");
        r.watch.drop_phone(1);
        r.watch.drop_phone(2);
        assert!(!r.tick(300).await);
    }

    #[test]
    fn a_copy_goes_to_the_other_syncing_phones_and_never_bounces() {
        let (a, b) = (phone(1).1, phone(2).1);
        let mut c = Clip { phones: vec![a, b], ..Clip::default() };
        let ids = |v: Option<Vec<AnyPhone>>| v.map(|v| v.iter().map(|p| p.id()).collect::<Vec<_>>());
        assert_eq!(ids(c.share("dari HP", Some(1))), Some(vec![2]));
        assert_eq!(ids(c.share("dari HP", Some(2))), None);
        assert_eq!(ids(c.share("dari HP", None)), None, "the PC's own echo");
        assert_eq!(ids(c.share("", None)), None);
        assert_eq!(ids(c.share("baru", None)), Some(vec![1, 2]));
    }
}
