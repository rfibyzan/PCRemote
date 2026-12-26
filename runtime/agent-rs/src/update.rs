//! One-click update of a release install.
//!
//! Download the release zip, unpack and check it, start apply-update.ps1 and leave: the
//! script swaps the files with nothing running, rolls back on an error and starts PC
//! Remote again. Settings and pairing live in %APPDATA%\PCRemote and stay.
use crate::js::{num0, text};
use crate::plan::newer_release;
use crate::proc::{agent_dir, env_is, hidden, ps_quote, run, version, POWERSHELL};
use crate::web::{blocking, download, get_json};
use serde_json::{json, Value};
use std::{env, fs, path::{Path, PathBuf}};

const RELEASES_API: &str = "https://api.github.com/repos/rfibyzan/PCRemote/releases/latest";

/// A test run (tests/updatetest.mjs) brings its own releases.
fn test_server() -> Option<String> {
    env::var("PCREMOTE_DEV").and(env::var("PCREMOTE_RELEASES")).ok()
}

/// The newer release (null = up to date), or why GitHub could not be asked.
pub async fn check() -> Result<Value, String> {
    if version().is_empty() {
        return Err("dev".into());
    }
    let api = test_server().map_or(RELEASES_API.into(), |s| s + "/latest");
    match blocking(move || get_json(&api, 8)).await {
        Some(Ok(latest)) => Ok(newer_release(version(), &latest)),
        Some(Err(ureq::Error::StatusCode(c))) => Err(format!("GitHub {c}")),
        Some(Err(ureq::Error::Timeout(_))) => Err("Tidak ada respons dari GitHub".into()),
        _ => Err("Tidak bisa menghubungi GitHub".into()),
    }
}

/// The unpacked folder that holds a complete agent: the zip's top folder or `dir` itself.
fn staged_root(dir: &Path) -> Option<PathBuf> {
    let below = fs::read_dir(dir).ok()?.flatten().map(|e| e.path());
    [dir.to_path_buf()].into_iter().chain(below).find(|d| d.join("runtime\\agent\\pcremote-agent.exe").is_file())
}

/// Resolves once apply-update.ps1 runs; the caller then ends the agent with code 0.
pub async fn stage(update: &Value, progress: impl Fn(Value) + Send + Sync + 'static) -> Result<(), String> {
    let (tag, asset) = (text(&update["tag"]), &update["asset"]);
    let script = agent_dir().join("update\\apply-update.ps1");
    if !script.is_file() {
        return Err("apply-update.ps1 tidak ditemukan".into());
    }
    let clean: String = tag.chars().filter(|c| c.is_ascii_alphanumeric() || "_.-".contains(*c)).collect();
    let work = env::temp_dir().join(format!("PCRemote-update-{clean}"));
    let _ = fs::remove_dir_all(&work);
    fs::create_dir_all(&work).map_err(|e| e.to_string())?;
    let (zip, out) = (work.join("update.zip"), work.join("files"));

    let mut url = text(&asset["url"]);
    if let Some(s) = test_server() {
        url = url.replace("https://test.invalid", &s);
    }
    let progress = std::sync::Arc::new(progress);
    let (tell, url, to, size) = (progress.clone(), url, zip.clone(), num0(&asset["size"]) as u64);
    let got = blocking(move || download(&url, &to, size, |done, total| tell(json!({ "phase": "download", "done": done, "total": total })))).await;
    got.unwrap_or_else(|| Err("Unduhan tidak lengkap".into()))?;

    progress(json!({ "phase": "extract" }));
    let cmd = format!("Expand-Archive -LiteralPath {} -DestinationPath {} -Force", ps_quote(&zip.to_string_lossy()), ps_quote(&out.to_string_lossy()));
    let r = run("powershell.exe", &[&POWERSHELL[..], &["-Command", &cmd]].concat(), 300).await;
    if !r.ok {
        return Err(r.why());
    }
    let _ = fs::remove_file(&zip);
    let stage = staged_root(&out).ok_or("Paket pembaruan tidak berisi agent yang lengkap")?;
    let staged = fs::read_to_string(stage.join("runtime\\agent\\version.txt")).unwrap_or_default();
    if staged.trim() != tag {
        return Err(format!("Versi paket ({}) tidak sama dengan {tag}", if staged.trim().is_empty() { "?" } else { staged.trim() }));
    }

    // A copy outside the folder it replaces.
    progress(json!({ "phase": "apply" }));
    let copy = work.join("apply-update.ps1");
    fs::copy(&script, &copy).map_err(|e| e.to_string())?;
    let root = env::var_os("PCREMOTE_HOME").map_or_else(|| agent_dir().join("..\\.."), PathBuf::from);
    let root = std::path::absolute(root).map_err(|e| e.to_string())?;
    let relaunch = if env_is("PCREMOTE_LAUNCHER", "1") { "exe" } else { "bat" };
    hidden("powershell.exe")
        .args(POWERSHELL)
        .args(["-WindowStyle", "Hidden", "-File"])
        .arg(copy)
        .arg("-Root")
        .arg(root)
        .arg("-Stage")
        .arg(stage)
        .args(["-AgentPid", &std::process::id().to_string(), "-Tag", &tag, "-Relaunch", relaunch])
        .current_dir(&work)
        .kill_on_drop(false)
        .spawn()
        .map(drop)
        .map_err(|e| e.to_string())
}

/// What the script left for this start: { tag, ok, at }, read once.
pub fn take_result() -> Value {
    let file = crate::store::roaming().join("PCRemote\\update-result.json");
    let Ok(s) = fs::read_to_string(&file) else { return Value::Null };
    let _ = fs::remove_file(&file);
    serde_json::from_str::<Value>(s.trim_start_matches('\u{feff}')).ok().filter(Value::is_object).unwrap_or_default()
}
