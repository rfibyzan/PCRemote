//! Start-menu apps for the phone's launcher. One PowerShell run (~6 s) makes the list with
//! icons; it is kept on disk only, so its ~1 MB does not sit in memory.
use crate::js::{jnum, now_ms, text};
use crate::phone::AnyPhone;
use crate::plan::{apps_for_phone, clean_apps};
use crate::proc::{launch, ps_quote, run, POWERSHELL};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use serde_json::{json, Value};
use std::{fs, path::PathBuf};

const FRESH_MS: f64 = 10.0 * 60_000.0;

fn cache_file() -> PathBuf {
    let dir = std::env::var_os("PCREMOTE_CACHE").map_or_else(|| crate::store::local_app_data().join("PCRemote"), PathBuf::from);
    dir.join("apps-cache.json")
}

/// (age in ms, full list)
fn cached() -> Option<(f64, Vec<Value>)> {
    let mut v: Value = serde_json::from_slice(&fs::read(cache_file()).ok()?).ok()?;
    let age = now_ms() - v["at"].as_f64()?;
    match v["list"].take() {
        Value::Array(l) => Some((age, l)),
        _ => None,
    }
}

async fn powershell(script: &str, secs: u64) -> crate::proc::Done {
    let bytes: Vec<u8> = script.encode_utf16().flat_map(u16::to_le_bytes).collect();
    run("powershell.exe", &[&POWERSHELL[..], &["-EncodedCommand", &B64.encode(bytes)]].concat(), secs).await
}

/// One scan at a time; whoever waited behind another gets that one's result.
async fn scan() -> Result<Vec<Value>, String> {
    static ONE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let asked = now_ms();
    let _one = ONE.lock().await;
    if let Some((_, list)) = cached().filter(|c| now_ms() - c.0 > asked) {
        return Ok(list);
    }
    let r = powershell(include_str!("../assets/apps.ps1"), 90).await;
    let at = r.stdout.find(['[', '{']);
    if at.is_none() && !r.ok {
        return Err(r.why());
    }
    let rows = at.map_or(Ok(json!([])), |i| serde_json::from_str(&r.stdout[i..])).map_err(|e| e.to_string())?;
    let list = clean_apps(&rows);
    let file = cache_file();
    let _ = file.parent().map(fs::create_dir_all);
    let _ = fs::write(&file, json!({ "at": jnum(now_ms()), "list": list }).to_string());
    Ok(list)
}

/// Answers from the cache at once and sends again when a new scan found changes;
/// `refresh` (the button) waits for a new scan.
pub async fn send_list(phone: AnyPhone, refresh: bool) {
    let send = |list: Value| phone.send(&json!({ "t": "apps", "list": list }));
    let mut before = None;
    if let Some((age, list)) = cached().filter(|_| !refresh) {
        let list = apps_for_phone(&list);
        send(list.clone());
        if age < FRESH_MS {
            return;
        }
        before = Some(list);
    }
    match (scan().await, before) {
        (Ok(list), before) => {
            let list = apps_for_phone(&list);
            if before.as_ref() != Some(&list) {
                send(list);
            }
        }
        (Err(e), None) => phone.send(&json!({ "t": "apps", "list": [], "error": crate::js::cut(&e, 300) })),
        _ => {}
    }
}

/// The list is ready before a phone asks for it.
pub async fn warm() {
    if cached().is_none_or(|c| c.0 >= FRESH_MS) {
        let _ = scan().await;
    }
}

/// Only apps from the list start. `admin` asks Windows for elevation on the PC's screen.
pub fn open(id: &str, admin: bool) -> bool {
    let Some(app) = cached().and_then(|(_, l)| l.into_iter().find(|a| a["id"] == id)) else { return false };
    let target = text(&app["target"]);
    if admin && app["admin"] == true && !target.is_empty() {
        let script = format!("Start-Process -FilePath {} -Verb RunAs", ps_quote(&target));
        tokio::spawn(async move { powershell(&script, 30).await });
    } else {
        launch("explorer.exe", &[&format!("shell:AppsFolder\\{id}")]);
    }
    true
}
