//! The dashboard: its page for the browser, its JSON for the PCRemote.exe window, the
//! pairing QR, and the Explorer "Send to" script that talks to the same local API.
use crate::js::{jnum, num0, text};
use qrcodegen::{QrCode, QrCodeEcc};
use serde_json::{json, Value};

pub const PROJECT_URL: &str = "https://github.com/rfibyzan/PCRemote";
const CREDIT: &str = "PCRemote di GitHub";
const RESULT_TTL_MS: f64 = 10.0 * 60_000.0;

/// What the phone's scanner reads: the code, and addresses that skip the search.
pub fn pair_uri(code: &str, lan: &[String], port: u16) -> String {
    let hosts: Vec<String> = lan.iter().map(|ip| format!("{ip}%3A{port}")).collect();
    let hosts = if hosts.is_empty() { String::new() } else { format!("&h={}", hosts.join("%2C")) };
    format!("pcremote://pair?c={code}{hosts}")
}

fn qr(uri: &str) -> Option<QrCode> {
    QrCode::encode_text(uri, QrCodeEcc::Medium).ok()
}

/// { size, modules: "0110..." }, row by row.
pub fn qr_json(uri: &str) -> Value {
    let Some(q) = qr(uri) else { return Value::Null };
    let n = q.size();
    let modules: String = (0..n * n).map(|i| if q.get_module(i % n, i / n) { '1' } else { '0' }).collect();
    json!({ "size": n, "modules": modules })
}

fn qr_svg(uri: &str) -> String {
    let Some(q) = qr(uri) else { return "<div class=\"qr qr-off\"><span>QR tidak tersedia</span></div>".into() };
    let n = q.size();
    let mut path = String::new();
    for y in 0..n {
        for x in (0..n).filter(|x| q.get_module(*x, y)) {
            path += &format!("M{} {}h1v1h-1z", x + 1, y + 1);
        }
    }
    let side = n + 2;
    format!(
        "<div class=\"qr\" title=\"Scan di aplikasi PC Remote (Scan QR di layar connect)\"><svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 {side} {side}\" shape-rendering=\"crispEdges\"><path fill=\"#fafafa\" d=\"M0 0h{side}v{side}H0z\"/><path fill=\"#09090b\" d=\"{path}\"/></svg></div>"
    )
}

/// Everything both dashboards show besides the live state (`api`).
#[derive(Default)]
pub struct View {
    pub api: Value,
    pub code: String,
    pub code_raw: String,
    pub lan: Vec<String>,
    pub monitors: usize,
    pub version: String,
    pub check_text: String,
    pub update: Value,
    pub update_result: Value,
    pub now: f64,
    pub restart_supported: bool,
    pub qr: Value,
}

impl View {
    /// The last update's result, for ten minutes.
    fn result(&self) -> Option<&Value> {
        Some(&self.update_result).filter(|r| !r.is_null() && self.now - num0(&r["at"]) < RESULT_TTL_MS)
    }

    pub fn json(&self) -> Value {
        let u = &self.update;
        let mut v = self.api.clone();
        let more = json!({
            "code": self.code,
            "codeRaw": self.code_raw,
            "qr": self.qr,
            "ip": self.lan.first().map_or("", String::as_str),
            "monitors": self.monitors,
            "version": self.version,
            "checkText": self.check_text,
            "update": if u.is_null() { Value::Null } else { json!({ "tag": u["tag"], "url": u["url"], "size": jnum(num0(&u["asset"]["size"])) }) },
            "updateResult": self.result().map(|r| json!({ "ok": r["ok"], "tag": r["tag"], "at": r["at"] })),
            "restartSupported": self.restart_supported,
            "credit": { "text": CREDIT, "url": PROJECT_URL },
        });
        if let (Some(v), Value::Object(more)) = (v.as_object_mut(), more) {
            v.extend(more);
        }
        v
    }

    fn banner(&self) -> String {
        if let Some(r) = self.result() {
            let tag = escape(&text(&r["tag"]));
            return if r["ok"] == true {
                format!("<div class=\"update ok\"><span>PC Remote diperbarui ke {tag} ✓</span></div>")
            } else {
                format!("<div class=\"update bad\"><span>Pembaruan ke {tag} gagal, versi lama dipakai lagi. Lihat update.log di folder PC Remote.</span></div>")
            };
        }
        let u = &self.update;
        if u.is_null() {
            return String::new();
        }
        let tag = escape(&text(&u["tag"]));
        let notes = format!("<a href=\"{}\" target=\"_blank\" rel=\"noopener\">Catatan rilis ›</a>", escape(&text(&u["url"])));
        if u["asset"].is_null() {
            return format!("<div class=\"update\"><span>Versi baru {tag} tersedia</span>{notes}</div>");
        }
        let size = num0(&u["asset"]["size"]);
        let mb = if size > 0.0 { format!(" · {:.0} MB", size / 1_048_576.0) } else { String::new() };
        format!("<div class=\"update\"><span class=\"msg\">Versi baru {tag} tersedia<small id=\"updateSub\">Unduh dan pasang otomatis{mb}. Pengaturan dan pairing tetap.</small></span><span class=\"acts\">{notes}<button type=\"button\" class=\"pri\" id=\"doUpdate\" data-tag=\"{tag}\">Perbarui sekarang</button></span></div>")
    }

    pub fn page(&self, uri: &str) -> String {
        let phones = self.api["phones"].as_array().map_or(0, Vec::len);
        let off = |on: bool| if on { "" } else { " disabled" }.to_string();
        let restart = if self.restart_supported {
            "Memuat ulang kode agent, HP tersambung lagi otomatis dalam beberapa detik"
        } else {
            "Hanya tersedia bila dijalankan lewat PCRemote.exe atau start.bat"
        };
        let script_safe = |v: &Value| v.to_string().replace('<', "\\u003c");
        let fill = |key: &str| -> String {
            match key {
                "name" => escape(&text(&self.api["name"])),
                "count" => phones.to_string(),
                "count_dot" => if phones > 0 { "on" } else { "off" }.into(),
                "banner" => self.banner(),
                "code" => escape(&self.code),
                "chip_lan" => chip("lan", "Wi‑Fi lokal", !self.lan.is_empty(), "siap", "belum ada jaringan"),
                "chip_net" => chip("net", "Internet", self.api["internet"] == true, "siap", "menyiapkan…"),
                "chip_mon" => chip("mon", "Layar", self.monitors > 0, &self.monitors.to_string(), "0"),
                "qr" => qr_svg(uri),
                "restart_text" => restart.into(),
                "restart_off" => off(self.restart_supported),
                "check_text" => escape(&self.check_text),
                "check_off" => off(!self.version.is_empty()),
                "url" => PROJECT_URL.into(),
                "credit" => CREDIT.into(),
                "code_json" => script_safe(&self.code_raw.clone().into()),
                "state" => script_safe(&self.api),
                other => format!("{{{{{other}}}}}"),
            }
        };
        // One pass, so text that came from a phone is never searched for markers.
        let mut parts = include_str!("../assets/dashboard.html").split("{{");
        let mut out = parts.next().unwrap_or("").to_string();
        for p in parts {
            match p.split_once("}}") {
                Some((key, rest)) if key.bytes().all(|c| c.is_ascii_lowercase() || c == b'_') => {
                    out += &fill(key);
                    out += rest;
                }
                _ => {
                    out += "{{";
                    out += p;
                }
            }
        }
        out
    }
}

fn chip(id: &str, label: &str, ok: bool, yes: &str, no: &str) -> String {
    let (dot, v) = if ok { ("on", yes) } else { ("", no) };
    format!("<div class=\"chip\"><span id=\"{id}-dot\" class=\"dot {dot}\"></span><span class=\"k\">{label}</span><span id=\"{id}\" class=\"v\">{v}</span></div>")
}

fn escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;").replace('\'', "&#39;")
}

// ---- Explorer "Send to > PC Remote (HP)"

pub fn sendto_script(port: u16) -> String {
    include_str!("../assets/sendto.ps1").replace("\r\n", "\n").replace("{{port}}", &port.to_string())
}

/// Writes the script for this port and, once, the Explorer shortcut that runs it.
pub async fn install_sendto(port: u16) {
    use crate::proc::{agent_dir, ps_quote, run};
    let dir = crate::store::local_app_data().join("PCRemote");
    let script = dir.join("sendto.ps1");
    if std::fs::create_dir_all(&dir).and_then(|()| std::fs::write(&script, sendto_script(port))).is_err() {
        return;
    }
    let lnk = crate::store::roaming().join("Microsoft\\Windows\\SendTo\\PC Remote (HP).lnk");
    if lnk.exists() {
        return;
    }
    let icon = agent_dir().join("icon.ico");
    let icon = if icon.is_file() { format!("$s.IconLocation = {}; ", ps_quote(&icon.to_string_lossy())) } else { String::new() };
    let ps = format!(
        "$s = (New-Object -ComObject WScript.Shell).CreateShortcut({}); $s.TargetPath = \"$env:WINDIR\\System32\\WindowsPowerShell\\v1.0\\powershell.exe\"; $s.Arguments = {}; $s.WindowStyle = 7; {icon}$s.Description = 'Kirim ke HP lewat PC Remote'; $s.Save()",
        ps_quote(&lnk.to_string_lossy()),
        ps_quote(&format!("-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File \"{}\"", script.display())),
    );
    let r = run("powershell.exe", &["-NoProfile", "-Command", &ps], 15).await;
    if r.ok {
        crate::say!("Send to: menu 'PC Remote (HP)' dipasang di Explorer");
    } else {
        crate::say!("Send to: shortcut gagal dibuat ({})", r.why());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn page_has_no_markers_left_and_escapes_what_phones_send() {
        let v = View {
            api: json!({ "name": "PC <b>", "phones": [{ "name": "</script><script>x {{code}}" }], "internet": true }),
            code: "ABCD 2345".into(),
            code_raw: "ABCD2345".into(),
            monitors: 2,
            version: "v2.0.0".into(),
            ..View::default()
        };
        let p = v.page(&pair_uri("ABCD2345", &[], 1));
        assert!(p.contains("PC &lt;b&gt;") && p.contains("ABCD 2345") && p.contains("<svg"));
        assert!(!p.contains("</script><script>x"));
        assert_eq!(p.matches("{{").count(), 1, "only the phone's own text");
        for id in ["id=\"lan\"", "id=\"net\"", "id=\"mon\"", "id=\"checkSub\""] {
            assert!(p.contains(id), "{id}");
        }
    }

    #[test]
    fn pairing_link_carries_code_and_addresses() {
        let lan = ["192.168.1.2".to_string(), "10.0.0.3".to_string()];
        assert_eq!(pair_uri("ABCD2345", &lan, 18765), "pcremote://pair?c=ABCD2345&h=192.168.1.2%3A18765%2C10.0.0.3%3A18765");
        assert_eq!(pair_uri("ABCD2345", &[], 1), "pcremote://pair?c=ABCD2345");
    }
}
