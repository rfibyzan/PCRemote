//! Other programs (ffmpeg, cloudflared, PowerShell, reg, ...), always without a window,
//! and where this agent's own files are.
use std::{env, path::{Path, PathBuf}, process::Stdio, sync::OnceLock, time::Duration};
use tokio::process::Command;
use windows::Win32::{Foundation::HANDLE, System::JobObjects::*};

/// println! that never panics: the launcher may have closed our output.
#[macro_export]
macro_rules! say {
    ($($a:tt)*) => {{
        #[cfg(test)] // so the test runner can hold it back
        println!($($a)*);
        #[cfg(not(test))]
        {
            use std::io::Write as _;
            let _ = writeln!(std::io::stdout(), $($a)*);
        }
    }};
}

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Dies with its handle (kill_on_drop), so a stopped stream never leaves ffmpeg behind.
pub fn hidden(program: impl AsRef<std::ffi::OsStr>) -> Command {
    let mut c = Command::new(program);
    c.creation_flags(CREATE_NO_WINDOW).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).kill_on_drop(true);
    c
}

/// A helper that must not outlive the agent, however the agent ends: Windows closes the
/// job with our last handle and stops everything in it.
pub fn spawn_owned(cmd: &mut Command) -> std::io::Result<tokio::process::Child> {
    static JOB: OnceLock<usize> = OnceLock::new();
    let job = *JOB.get_or_init(|| unsafe {
        let Ok(job) = CreateJobObjectW(None, None) else { return 0 };
        let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let size = size_of_val(&info) as u32;
        let _ = SetInformationJobObject(job, JobObjectExtendedLimitInformation, (&raw const info).cast(), size);
        job.0 as usize
    });
    let child = cmd.spawn()?;
    if let (Some(h), true) = (child.raw_handle(), job != 0) {
        let _ = unsafe { AssignProcessToJobObject(HANDLE(job as _), HANDLE(h)) };
    }
    Ok(child)
}

/// Start and forget.
pub fn launch(program: &str, args: &[&str]) {
    // Not from our folder: whatever it starts would keep that folder busy during an update.
    let _ = hidden(program).args(args).current_dir(crate::store::home()).kill_on_drop(false).spawn();
}

#[derive(Debug, Default)]
pub struct Done {
    pub ok: bool,
    pub code: i32,
    pub stdout: String,
    pub stderr: String,
}

impl Done {
    /// One line for the user.
    pub fn why(&self) -> String {
        let t = if self.stderr.trim().is_empty() { &self.stdout } else { &self.stderr };
        let t = t.split_whitespace().collect::<Vec<_>>().join(" ");
        if t.is_empty() { format!("exit {}", self.code) } else { crate::js::cut(&t, 200) }
    }
}

pub async fn run<S: AsRef<std::ffi::OsStr>>(program: impl AsRef<std::ffi::OsStr>, args: &[S], secs: u64) -> Done {
    let out = hidden(program).args(args).stdout(Stdio::piped()).stderr(Stdio::piped()).output();
    match tokio::time::timeout(Duration::from_secs(secs), out).await {
        Ok(Ok(o)) => Done {
            ok: o.status.success(),
            code: o.status.code().unwrap_or(1),
            stdout: String::from_utf8_lossy(&o.stdout).into_owned(),
            stderr: String::from_utf8_lossy(&o.stderr).into_owned(),
        },
        Ok(Err(e)) => Done { code: 1, stderr: e.to_string(), ..Done::default() },
        Err(_) => Done { code: 1, stderr: format!("tidak selesai dalam {secs} detik"), ..Done::default() },
    }
}

pub const POWERSHELL: [&str; 4] = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass"];

/// 'text' for a PowerShell command.
pub fn ps_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}

/// runtime\agent: icon, scripts, helpers and version.txt live next to the exe.
pub fn agent_dir() -> &'static Path {
    static DIR: OnceLock<PathBuf> = OnceLock::new();
    DIR.get_or_init(|| match env::var_os("PCREMOTE_AGENT_DIR") {
        Some(d) if !d.is_empty() => PathBuf::from(d),
        _ => env::current_exe().ok().and_then(|e| e.parent().map(Path::to_path_buf)).unwrap_or_default(),
    })
}

/// Release tag from version.txt, "" in a development build.
pub fn version() -> &'static str {
    static V: OnceLock<String> = OnceLock::new();
    V.get_or_init(|| std::fs::read_to_string(agent_dir().join("version.txt")).unwrap_or_default().trim().to_string())
}

pub fn env_is(name: &str, value: &str) -> bool {
    env::var(name).is_ok_and(|v| v == value)
}

/// `name` in the install folder, then on PATH.
pub fn find_tool(name: &str) -> Option<PathBuf> {
    let agent = agent_dir();
    let near = [env::var_os("PCREMOTE_HOME").map(PathBuf::from), env::var_os("PCREMOTE_RUNTIME").map(PathBuf::from), env::current_dir().ok()];
    let near = near.into_iter().flatten().chain([agent.to_path_buf(), agent.join("..")]);
    let path = env::var_os("PATH").unwrap_or_default();
    near.chain(env::split_paths(&path)).map(|d| d.join(name)).find(|p| p.is_file())
}

pub fn system32(name: &str) -> PathBuf {
    PathBuf::from(env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into())).join("System32").join(name)
}

/// csc.exe of .NET Framework 4, which every Windows 10/11 has.
pub fn find_csc() -> Option<PathBuf> {
    let root = PathBuf::from(env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into())).join("Microsoft.NET");
    ["Framework64", "Framework"].iter().map(|f| root.join(f).join("v4.0.30319").join("csc.exe")).find(|p| p.is_file())
}

/// Last change of a file in ms, 0 when it is missing.
pub fn mtime(p: &Path) -> f64 {
    let t = std::fs::metadata(p).and_then(|m| m.modified()).ok();
    t.and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0.0, |d| d.as_millis() as f64)
}

/// Compile `src` to `exe` with csc. Goes through a temp file, so a running or
/// half-written exe never gets in the way.
pub async fn compile(csc: &Path, exe: &Path, args: impl Fn(&str) -> Vec<String>) -> Result<(), String> {
    let tmp = exe.with_extension(format!("{}.tmp.exe", std::process::id()));
    let r = run(csc, &args(&tmp.to_string_lossy()), 60).await;
    if !r.ok || !tmp.is_file() {
        let _ = std::fs::remove_file(&tmp);
        let all = format!("{}\n{}", r.stdout, r.stderr);
        return Err(all.lines().find(|l| l.to_ascii_lowercase().contains("error")).unwrap_or("kompilasi gagal").trim().to_string());
    }
    std::fs::rename(&tmp, exe).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        e.to_string()
    })
}
