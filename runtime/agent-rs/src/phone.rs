//! What the streams and transfers need from one connected phone. A trait, so tests
//! can stand in for the socket.
use crate::plan::Rect;
use serde_json::Value;
use std::sync::Arc;

/// The monitor a phone looks at; `mon` None = all of them together.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct View {
    pub mon: Option<usize>,
    pub rect: Rect,
}

impl View {
    pub fn id(&self) -> Value {
        self.mon.map_or_else(|| "all".into(), Value::from)
    }
}

pub trait Phone: Send + Sync {
    fn id(&self) -> u64;
    fn open(&self) -> bool;
    fn send(&self, msg: &Value);
    fn send_bin(&self, data: Vec<u8>);
    /// Bytes still waiting for the socket.
    fn buffered(&self) -> usize;
    fn view(&self) -> Option<View>;
    /// Screen subscription on, and not looking at the webcam.
    fn wants_screen(&self) -> bool;
    fn link(&self) -> &str;
    /// The video stream produced its first frame (codec, "ddagrab+h264_nvenc, 1280x720").
    fn video_started(&self, codec: &str, what: &str);
    /// One video frame: sent, or dropped because the socket was full.
    fn video_frame(&self, sent: bool, bytes: usize);
}

pub type AnyPhone = Arc<dyn Phone>;

#[cfg(test)]
pub mod fake {
    use crate::js::Lock;
    use super::*;
    use std::sync::{atomic::{AtomicBool, AtomicUsize, Ordering::SeqCst}, Mutex};

    pub struct FakePhone {
        pub id: u64,
        pub open: AtomicBool,
        pub screen: AtomicBool,
        pub queued: AtomicUsize,
        pub sent: Mutex<Vec<Value>>,
        pub bin: Mutex<Vec<Vec<u8>>>,
        pub started: Mutex<Vec<String>>,
        pub link: &'static str,
        pub rect: Mutex<Rect>,
        #[allow(clippy::type_complexity)]
        pub on_send: Mutex<Option<Box<dyn Fn(Value) + Send>>>,
    }

    impl FakePhone {
        pub fn new(id: u64) -> Arc<Self> {
            Arc::new(Self {
                id,
                open: true.into(),
                screen: true.into(),
                queued: 0.into(),
                sent: Mutex::default(),
                bin: Mutex::default(),
                started: Mutex::default(),
                link: "wifi",
                rect: Mutex::new(Rect { left: 0, top: 0, right: 1920, bottom: 1080 }),
                on_send: Mutex::default(),
            })
        }
        pub fn all(&self, t: &str) -> Vec<Value> {
            self.sent.lck().iter().filter(|m| m["t"] == t).cloned().collect()
        }
        pub fn last(&self, t: &str) -> Value {
            self.all(t).pop().unwrap_or_default()
        }
    }

    impl Phone for FakePhone {
        fn id(&self) -> u64 {
            self.id
        }
        fn open(&self) -> bool {
            self.open.load(SeqCst)
        }
        fn send(&self, msg: &Value) {
            self.sent.lck().push(msg.clone());
            if let Some(f) = &*self.on_send.lck() {
                f(msg.clone());
            }
        }
        fn send_bin(&self, data: Vec<u8>) {
            self.bin.lck().push(data);
        }
        fn buffered(&self) -> usize {
            self.queued.load(SeqCst)
        }
        fn view(&self) -> Option<View> {
            Some(View { mon: Some(0), rect: *self.rect.lck() })
        }
        fn wants_screen(&self) -> bool {
            self.open() && self.screen.load(SeqCst)
        }
        fn link(&self) -> &str {
            self.link
        }
        fn video_started(&self, codec: &str, _what: &str) {
            self.started.lck().push(codec.into());
        }
        fn video_frame(&self, _sent: bool, _bytes: usize) {}
    }
}
