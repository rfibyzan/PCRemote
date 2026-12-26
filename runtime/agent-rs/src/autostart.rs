//! "Start PC Remote when Windows starts", as Task Manager > Startup shows it.
//!
//! PCRemote.exe asks for admin and Windows skips such programs in HKCU\...\Run, so a
//! Scheduled Task "PCRemote" (no trigger, highest rights) starts it without UAC and the
//! Run value "PC Remote" fires that task through PCRemoteStart.exe, a tiny helper that
//! gives the entry its name. Without csc.exe the Run value calls schtasks directly.
use crate::js::{find_ci, Lock};
use crate::proc::{agent_dir, compile, find_csc, mtime, run, system32};
use serde_json::{json, Value};
use std::{env, path::PathBuf, sync::Mutex};

const TASK: &str = "PCRemote";
const RUN_VALUE: &str = "PC Remote";
const RUN_KEY: &str = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
const APPROVED_KEY: &str = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run";
const HELPER: &str = "PCRemoteStart.exe";

fn xml(v: &str) -> String {
    v.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;").replace('\'', "&apos;")
}

/// On demand only, highest rights, runs on battery, no time limit, one at a time.
pub fn task_xml(exe: &str, user: &str, dir: Option<&str>) -> String {
    let dir = dir.unwrap_or_else(|| exe.rsplit_once('\\').map_or("", |p| p.0));
    include_str!("../assets/task.xml")
        .replace("\r\n", "\n")
        .replace("{{user}}", &xml(user))
        .replace("{{exe}}", &xml(exe))
        .replace("{{dir}}", &xml(dir))
}

/// UTF-16LE with BOM, which schtasks /XML expects.
pub fn encode_task_xml(x: &str) -> Vec<u8> {
    let crlf = x.replace("\r\n", "\n").replace('\n', "\r\n");
    [0xfeff].into_iter().chain(crlf.encode_utf16()).flat_map(u16::to_le_bytes).collect()
}

pub fn run_command(schtasks: &str) -> String {
    format!("\"{schtasks}\" /run /tn \"{TASK}\"")
}

/// "helper", "schtasks", "other" or "" (no value).
pub fn classify_run_value(v: &str) -> &'static str {
    let v = v.trim();
    if v.is_empty() {
        return "";
    }
    let file = match v.strip_prefix('"').and_then(|r| r.split_once('"')) {
        Some((f, _)) => f,
        None => v.split_whitespace().next().unwrap_or(""),
    };
    let file = file.rsplit(['\\', '/']).next().unwrap_or("").to_ascii_lowercase();
    if file == HELPER.to_ascii_lowercase() {
        return "helper";
    }
    let names_task = find_ci(v, "/tn").is_some_and(|i| v[i + 3..].trim().trim_matches('"').eq_ignore_ascii_case(TASK));
    if file.trim_end_matches(".exe") == "schtasks" && names_task { "schtasks" } else { "other" }
}

pub fn csc_args(src: &str, ico: &str, out: &str) -> Vec<String> {
    let mut a: Vec<String> = ["/nologo", "/noconfig", "/target:winexe", "/platform:anycpu", "/optimize+", "/r:System.dll"].map(String::from).to_vec();
    a.push(format!("/out:{out}"));
    if !ico.is_empty() {
        a.push(format!("/win32icon:{ico}"));
    }
    a.push(src.into());
    a
}

pub fn needs_build(exe: f64, src: f64, ico: f64) -> bool {
    exe == 0.0 || exe < src || exe < ico
}

/// First byte of the StartupApproved value: odd = switched off in Task Manager.
/// A missing value counts as on, as in Explorer.
pub fn approved_byte(hex: &str) -> Option<u8> {
    let clean: String = hex.chars().filter(char::is_ascii_hexdigit).collect();
    u8::from_str_radix(clean.get(..2)?, 16).ok()
}

/// One value out of `reg query KEY /v NAME`: (type, data).
pub fn parse_reg_query(out: &str, name: &str) -> Option<(String, String)> {
    out.lines().filter(|l| l.starts_with("  ")).find_map(|l| {
        let at = l.find("  REG_")?;
        let (kind, data) = l[at + 2..].split_once("  ").unwrap_or((&l[at + 2..], ""));
        l[..at].trim().eq_ignore_ascii_case(name).then(|| (kind.trim().to_string(), data.trim().to_string()))
    })
}

/// <Command> of `schtasks /Query /XML`.
pub fn parse_task_command(x: &str) -> String {
    let Some(from) = find_ci(x, "<Command>").map(|i| i + 9) else { return String::new() };
    let Some(len) = find_ci(&x[from..], "</Command>") else { return String::new() };
    let c = x[from..from + len].replace("&quot;", "\"").replace("&apos;", "'").replace("&lt;", "<").replace("&gt;", ">").replace("&amp;", "&");
    let c = c.trim();
    c.strip_prefix('"').and_then(|c| c.strip_suffix('"')).unwrap_or(c).to_string()
}

fn same_path(a: &str, b: &str) -> bool {
    let norm = |p: &str| {
        let mut out: Vec<String> = vec![];
        for part in p.split(['\\', '/']).filter(|s| !s.is_empty() && *s != ".") {
            if part == ".." { out.pop(); } else { out.push(part.to_lowercase()); }
        }
        out
    };
    norm(a) == norm(b)
}

#[derive(Default)]
pub struct Probe {
    pub exe: String,
    pub task_exists: bool,
    pub task_command: String,
    /// The program that the task starts is still there.
    pub task_alive: bool,
    pub run_value: String,
    pub approved_hex: String,
    pub helper_note: String,
}

/// What the dashboard shows. "on" needs the task, the Run value and no switch-off
/// in Task Manager. `stale` / `upgrade` (internal) ask for a repair at start.
pub fn compute(p: &Probe) -> Value {
    if p.exe.is_empty() {
        return json!({ "available": false, "on": false, "reason": "PCRemote.exe tidak ditemukan di folder ini" });
    }
    let disabled = approved_byte(&p.approved_hex).is_some_and(|b| b & 1 == 1);
    let kind = classify_run_value(&p.run_value);
    let has_run = !kind.is_empty();
    let on = p.task_exists && has_run && !disabled;
    let mut out = json!({ "available": true, "on": on });
    if has_run && disabled {
        out["reason"] = "Dimatikan di Task Manager › Startup".into();
    } else if p.task_exists && !has_run {
        out["reason"] = "Entri Startup hilang".into();
    } else if has_run && !p.task_exists {
        out["reason"] = "Task Scheduler \"PCRemote\" hilang".into();
    }
    if on && !p.task_alive && !p.task_command.is_empty() && !same_path(&p.task_command, &p.exe) {
        out["stale"] = true.into();
    }
    if on && kind != "helper" {
        out["upgrade"] = true.into();
        if !p.helper_note.is_empty() {
            out["note"] = p.helper_note.clone().into();
        }
    }
    out
}

// ---- Windows side

fn find_exe() -> Option<PathBuf> {
    let env_path = |k: &str| env::var_os(k).filter(|v| !v.is_empty()).map(PathBuf::from);
    [env_path("PCREMOTE_EXE"), env_path("PCREMOTE_HOME").map(|h| h.join("PCRemote.exe")), std::path::absolute(agent_dir().join("..\\..\\PCRemote.exe")).ok()]
        .into_iter()
        .flatten()
        .find(|p| p.is_file())
}

fn helper_dir() -> PathBuf {
    agent_dir().join("autostart")
}

/// Path of PCRemoteStart.exe, built here when it is missing or older than its source.
/// Err = why the schtasks form is used instead.
async fn ensure_helper() -> Result<PathBuf, &'static str> {
    let dir = helper_dir();
    let (exe, src, ico) = (dir.join(HELPER), dir.join("PCRemoteStart.cs"), dir.join("PCRemoteStart.ico"));
    let have = exe.is_file();
    let keep = |why| if have { Ok(exe.clone()) } else { Err(why) };
    if !src.is_file() {
        return keep("sumber helper tidak ada");
    }
    if !needs_build(mtime(&exe), mtime(&src), mtime(&ico)) {
        return Ok(exe);
    }
    let Some(csc) = find_csc() else { return keep("csc tidak ada") };
    let ico = if ico.is_file() { ico.to_string_lossy().into_owned() } else { String::new() };
    match compile(&csc, &exe, |out| csc_args(&src.to_string_lossy(), &ico, out)).await {
        Ok(()) => Ok(exe.clone()),
        Err(e) => {
            crate::say!("PCRemoteStart.exe build failed: {e}");
            keep("kompilasi gagal")
        }
    }
}

pub fn helper_buildable() -> bool {
    let dir = helper_dir();
    dir.join(HELPER).is_file() || (dir.join("PCRemoteStart.cs").is_file() && find_csc().is_some())
}

async fn reg_value(key: &str) -> String {
    let r = run(system32("reg.exe"), &["query", key, "/v", RUN_VALUE], 15).await;
    if r.ok { parse_reg_query(&r.stdout, RUN_VALUE).map_or(String::new(), |v| v.1) } else { String::new() }
}

pub async fn get() -> Value {
    let Some(exe) = find_exe() else { return compute(&Probe::default()) };
    let schtasks = system32("schtasks.exe");
    let (task, run_value, approved_hex) = tokio::join!(run(&schtasks, &["/Query", "/TN", TASK, "/XML"], 15), reg_value(RUN_KEY), reg_value(APPROVED_KEY));
    let task_command = if task.ok { parse_task_command(&task.stdout) } else { String::new() };
    compute(&Probe {
        exe: exe.to_string_lossy().into_owned(),
        task_exists: task.ok,
        task_alive: std::path::Path::new(&task_command).is_file(),
        task_command,
        run_value,
        approved_hex,
        helper_note: if helper_buildable() { String::new() } else { "Nama di Task Manager: schtasks (csc tidak ada)".into() },
    })
}

pub async fn set(on: bool) -> Result<Value, String> {
    let (reg, schtasks) = (system32("reg.exe"), system32("schtasks.exe"));
    if !on {
        // Missing values are fine; only a task that will not go is an error.
        for key in [RUN_KEY, APPROVED_KEY] {
            run(&reg, &["delete", key, "/v", RUN_VALUE, "/f"], 15).await;
        }
        if run(&schtasks, &["/Query", "/TN", TASK], 15).await.ok {
            let del = run(&schtasks, &["/Delete", "/TN", TASK, "/F"], 15).await;
            if !del.ok {
                return Err(format!("Task Scheduler: {}", del.why()));
            }
        }
        return Ok(get().await);
    }
    let Some(exe) = find_exe() else { return Ok(get().await) };
    let user = env::var("USERNAME").unwrap_or_default();
    let user = env::var("USERDOMAIN").map_or(user.clone(), |d| format!("{d}\\{user}"));
    let tmp = env::temp_dir().join(format!("pcremote-task-{}.xml", std::process::id()));
    std::fs::write(&tmp, encode_task_xml(&task_xml(&exe.to_string_lossy(), &user, None))).map_err(|e| e.to_string())?;
    let made = run(&schtasks, &["/Create", "/TN", TASK, "/XML", &tmp.to_string_lossy(), "/F"], 15).await;
    let _ = std::fs::remove_file(&tmp);
    if !made.ok {
        return Err(format!("Task Scheduler: {}", made.why()));
    }
    let command = match ensure_helper().await {
        Ok(helper) => format!("\"{}\"", helper.display()),
        Err(_) => run_command(&schtasks.to_string_lossy()),
    };
    let r = run(&reg, &["add", RUN_KEY, "/v", RUN_VALUE, "/t", "REG_SZ", "/d", &command, "/f"], 15).await;
    if !r.ok {
        return Err(format!("Registry Run: {}", r.why()));
    }
    // 02 and eleven zero bytes = enabled.
    let r = run(&reg, &["add", APPROVED_KEY, "/v", RUN_VALUE, "/t", "REG_BINARY", "/d", "020000000000000000000000", "/f"], 15).await;
    if !r.ok {
        return Err(format!("StartupApproved: {}", r.why()));
    }
    Ok(get().await)
}

/// Last known answer for the dashboard, which asks every 2 s.
pub struct Cache {
    value: Mutex<Value>,
    asked: Mutex<Option<std::time::Instant>>,
}

impl Cache {
    pub fn new() -> Self {
        Self { value: Mutex::new(json!({ "available": false, "on": false, "reason": "Memeriksa…" })), asked: Mutex::new(None) }
    }

    pub fn raw(&self) -> Value {
        self.value.lck().clone()
    }

    pub fn set(&self, v: Value) {
        *self.value.lck() = v;
        *self.asked.lck() = Some(std::time::Instant::now());
    }

    /// Without the internal fields. True = older than 5 s, the caller should refresh.
    pub fn public(&self) -> (Value, bool) {
        let mut v = self.raw();
        if let Some(o) = v.as_object_mut() {
            o.retain(|k, _| k != "stale" && k != "upgrade");
        }
        let mut asked = self.asked.lck();
        let old = asked.is_none_or(|t| t.elapsed().as_secs() >= 5);
        if old {
            *asked = Some(std::time::Instant::now());
        }
        (v, old)
    }

    pub async fn refresh(&self) -> Value {
        let v = get().await;
        self.set(v.clone());
        v
    }
}


#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_second_copy_does_not_take_over_automatic_start() {
        let p = |task_alive| Probe {
            exe: "D:\\src\\PCRemote.exe".into(),
            task_exists: true,
            task_command: "D:\\app\\PCRemote.exe".into(),
            task_alive,
            run_value: "\"D:\\app\\runtime\\agent\\autostart\\PCRemoteStart.exe\"".into(),
            ..Probe::default()
        };
        assert_eq!(compute(&p(false))["stale"], true, "the folder moved: repair");
        assert_eq!(compute(&p(true)), json!({ "available": true, "on": true }), "the other copy still works: leave it");
    }
}
