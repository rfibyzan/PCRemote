//! Small HTTPS client on Windows' own TLS. Blocking: call it through `spawn_blocking`.
use serde_json::Value;
use std::{io::{Read, Write}, path::Path, sync::OnceLock, time::{Duration, Instant}};
use ureq::tls::{RootCerts, TlsConfig, TlsProvider};

fn agent() -> &'static ureq::Agent {
    static AGENT: OnceLock<ureq::Agent> = OnceLock::new();
    AGENT.get_or_init(|| {
        let tls = TlsConfig::builder().provider(TlsProvider::NativeTls).root_certs(RootCerts::PlatformVerifier).build();
        ureq::Agent::config_builder().tls_config(tls).user_agent("pcremote-agent").build().new_agent()
    })
}

pub fn get_json(url: &str, secs: u64) -> Result<Value, ureq::Error> {
    let mut r = agent().get(url).config().timeout_global(Some(Duration::from_secs(secs))).build().call()?;
    let text = r.body_mut().read_to_string()?;
    Ok(serde_json::from_str(&text).unwrap_or_default())
}

pub fn post(url: &str, headers: &[(&str, &str)], body: &str, secs: u64) -> bool {
    let mut r = agent().post(url).config().timeout_global(Some(Duration::from_secs(secs))).build();
    for (k, v) in headers {
        r = r.header(*k, *v);
    }
    r.send(body).is_ok()
}

/// Saves `url` to `file`; `progress(done, total)` a few times a second. Returns the size.
pub fn download(url: &str, file: &Path, expect: u64, mut progress: impl FnMut(u64, u64)) -> Result<u64, String> {
    let slow = Some(Duration::from_secs(60));
    let r = agent().get(url).config().timeout_connect(slow).timeout_recv_response(slow).timeout_per_read(slow).build().call();
    let mut r = r.map_err(|e| match e {
        ureq::Error::StatusCode(c) => format!("Unduhan gagal (HTTP {c})"),
        e => e.to_string(),
    })?;
    let total = r.body().content_length().unwrap_or(expect);
    let mut out = std::fs::File::create(file).map_err(|e| e.to_string())?;
    let mut from = r.body_mut().as_reader();
    let (mut buf, mut done, mut last) = (vec![0u8; 64 * 1024], 0u64, Instant::now());
    loop {
        let n = from.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        out.write_all(&buf[..n]).map_err(|e| e.to_string())?;
        done += n as u64;
        if last.elapsed() > Duration::from_millis(250) {
            last = Instant::now();
            progress(done, total);
        }
    }
    if total > 0 && done != total {
        return Err("Unduhan tidak lengkap".into());
    }
    progress(done, done);
    Ok(done)
}

pub async fn blocking<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Option<T> {
    tokio::task::spawn_blocking(f).await.ok()
}
