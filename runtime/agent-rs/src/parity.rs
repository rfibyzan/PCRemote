//! Replays tests/golden.json (answers from the Node agent) against this code.
use crate::js::{num, num0, text};
use crate::picture::{Area, Crop, Tune};
use crate::plan::Rect;
use crate::{audioproto, autostart, crypto, dashboard, filexfer, gamepad, input, net, picture, plan, store, videoenc, webcam};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use serde_json::{json, Value};
use std::collections::BTreeMap;

pub fn b64(b: &[u8]) -> Value {
    json!({ "$b64": B64.encode(b) })
}

fn bytes(v: &Value) -> Vec<u8> {
    B64.decode(v["$b64"].as_str().unwrap_or("")).unwrap()
}

/// Same value, numbers compared as numbers (1 == 1.0). A key with null on one
/// side may be missing on the other: JSON has no `undefined`.
fn same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => (x.as_f64().unwrap() - y.as_f64().unwrap()).abs() < 1e-9,
        (Value::Array(x), Value::Array(y)) => x.len() == y.len() && x.iter().zip(y).all(|(p, q)| same(p, q)),
        (Value::Object(x), Value::Object(y)) => x.keys().chain(y.keys()).all(|k| same(&a[k.as_str()], &b[k.as_str()])),
        _ => a == b,
    }
}

fn rect(v: &Value) -> Rect {
    let n = |k: &str| num0(&v[k]) as i32;
    let right = if v["right"].is_null() { n("left") + n("w") } else { n("right") };
    let bottom = if v["bottom"].is_null() { n("top") + n("h") } else { n("bottom") };
    Rect { left: n("left"), top: n("top"), right, bottom }
}

fn tune(v: &Value) -> Tune {
    let n = |k: &str| num0(&v[k]);
    Tune { q_step: n("qStep"), fps_step: n("fpsStep"), width: n("width"), jpeg: n("jpeg"), fps: n("fps"), view_px: n("viewPx") }
}

fn camera(v: &Value) -> webcam::Camera {
    webcam::Camera { name: text(&v["name"]), alt: text(&v["alt"]) }
}

fn cameras(l: &[webcam::Camera]) -> Value {
    l.iter().map(|c| json!({ "name": c.name, "alt": c.alt })).collect()
}

fn held(v: &Value) -> plan::Held {
    let l = |k: &str| list(&v[k]).iter().map(text).collect();
    plan::Held { keys: l("keys"), buttons: l("buttons") }
}

fn held_json(h: &plan::Held) -> Value {
    json!({ "keys": h.keys, "buttons": h.buttons })
}

fn list(v: &Value) -> &[Value] {
    v.as_array().map_or(&[], |a| a)
}

fn headers(v: &Value) -> axum::http::HeaderMap {
    let one = |(k, v): (&String, &Value)| (k.parse::<axum::http::HeaderName>().unwrap(), text(v).parse().unwrap());
    v.as_object().into_iter().flatten().map(one).collect()
}

/// The outputs golden.mjs calls `outs`.
fn outputs() -> Vec<videoenc::DxgiOutput> {
    [(0, 0, 0, 1920, 1080, 1, true), (1, 1920, 0, 3000, 1920, 2, true), (2, -1366, 0, 0, 768, 0, true), (3, 5000, 0, 6920, 1080, 0, false)]
        .map(|(idx, left, top, right, bottom, rotation, attached)| videoenc::DxgiOutput { idx, rect: Rect { left, top, right, bottom }, rotation, attached })
        .to_vec()
}

fn dda_json(d: &videoenc::DdaTarget) -> Value {
    json!({ "idx": d.idx, "offX": d.x, "offY": d.y, "w": d.w, "h": d.h })
}

fn opt<T>(v: Option<T>, f: impl FnOnce(T) -> Value) -> Value {
    v.map_or(Value::Null, f)
}

fn call(name: &str, a: &[Value]) -> Option<Value> {
    let nil = Value::Null;
    let arg = |i: usize| a.get(i).unwrap_or(&nil);
    let s = |i: usize| text(arg(i));
    let n = |i: usize| num0(arg(i));
    let o = arg(0);
    Some(match name {
        "normalizeCode" => crypto::normalize_code(&s(0)).into(),
        "roomId" => crypto::room_id(&s(0)).into(),
        "keyFromCode" => b64(&crypto::key_from_code(&s(0))),
        "decryptJson" => crypto::decrypt_json(&s(0), &crypto::key_from_code(&s(1))).into(),
        "displayCode" => store::display_code(&s(0)).into(),
        "sanitizeDevice" => store::sanitize_device(o, &s(1)).into(),
        "linkOf" => {
            let p = net::link_of(s(0).parse().ok(), &headers(arg(1)));
            json!({ "link": p.link, "ip": p.ip })
        }
        "isLocalRequest" => net::is_local(s(0).parse().ok(), &headers(arg(1))).into(),
        "mergeSettings" => {
            let (items, changed) = store::merge_settings(&o.as_object().cloned().unwrap_or_default(), arg(1));
            json!({ "items": items, "changed": changed })
        }
        "held" => {
            let mut h = plan::Held::default();
            list(o).iter().for_each(|m| h.note(m));
            held_json(&h)
        }
        "subtractHeld" => held_json(&held(o).minus(&list(arg(1)).iter().map(held).collect::<Vec<_>>())),
        "normClip" => plan::norm_clip(&s(0)).into(),
        "placeWindow" => {
            let mons: Vec<_> = list(arg(1)).iter().map(|m| (num0(&m["id"]) as usize, rect(m))).collect();
            opt(plan::place_window(&rect(o), &mons), |p| json!({ "mon": p.mon, "x": p.x, "y": p.y, "w": p.w, "h": p.h }))
        }
        "listable" => plan::listable(o["visible"] == true, &text(&o["title"]), o["toolWindow"] == true, o["cloaked"] == true, num0(&o["w"]) as i32, num0(&o["h"]) as i32).into(),
        "exeName" => plan::exe_name(&s(0)).into(),
        "compareVersions" => plan::compare_versions(&s(0), &s(1)).into(),
        "newerRelease" => plan::newer_release(&s(0), arg(1)),
        "progressText" => plan::progress_text(o).into(),
        "encodeProfile" => {
            let p = picture::encode_profile(&s(0), arg(1) == true, arg(2) == true, &tune(arg(3)));
            json!({ "width": p.width, "quality": p.quality, "fps": p.fps })
        }
        "resolveDestWidth" => picture::dest_width(n(0), n(1), n(2)).into(),
        "applyCrop" => {
            let i = |k: &str| num0(&o[k]) as i32;
            let c = arg(1);
            let crop = if c.is_null() { Crop::FULL } else { Crop { x: num0(&c["x"]), y: num0(&c["y"]), w: num0(&c["w"]), h: num0(&c["h"]) } };
            let r = picture::apply_crop(Area { left: i("left"), top: i("top"), w: i("w"), h: i("h") }, &crop);
            json!({ "left": r.left, "top": r.top, "w": r.w, "h": r.h })
        }
        "captureLooksBlank" => picture::looks_blank(&bytes(o)).into(),
        "describeKey" => opt(input::describe(&s(0)), |k| {
            json!({ "key": s(0).to_lowercase(), "vk": k.vk, "scan": k.scan, "extended": k.flags & 1 != 0, "flagsDown": k.flags, "flagsUp": k.flags | 2, "shell": k.shell })
        }),
        "monitorPoint" => {
            let (x, y) = input::monitor_point(Some(rect(o)), n(1), n(2));
            json!({ "x": x, "y": y })
        }
        "planChar" => opt(plan::plan_char(s(0).chars().next()?, n(1) as i32, arg(2) == true), |(vk, shift)| json!({ "vk": vk, "shift": shift })),
        "forceUnicode" => plan::force_unicode(s(0).chars().next()?).into(),
        "zoomPlan" => match plan::zoom_wheel(num(o)) {
            0 => json!([]),
            w => json!(["ctrl-down", { "wheel": w }, "ctrl-up"]),
        },
        "presence" => {
            let mut p = plan::Presence::default();
            list(o).iter().map(|c| p.step((num0(&c["x"]) as i32, num0(&c["y"]) as i32), num0(&c["now"]), num0(&c["inj"]))).collect()
        }
        "tunnelBackoffMs" => plan::tunnel_backoff_ms(n(0) as u64).into(),
        "tunnelUnhealthy" => plan::tunnel_unhealthy(num0(&o["fails"]) as u32, o["everOk"] == true, num0(&o["ageMs"])).into(),
        "orderTunnels" => plan::order_tunnels(list(o).iter().map(|t| (t["url"].as_str().unwrap(), t["lastOk"] == true))).into(),
        "normCaret" | "caretKey" => {
            let c = (!o.is_null()).then(|| plan::Caret { x: num0(&o["x"]), y: num0(&o["y"]), w: num0(&o["w"]), h: num0(&o["h"]) });
            let v = plan::norm_caret(c, (!arg(1).is_null()).then(|| rect(arg(1))));
            if name == "caretKey" { plan::caret_key(&v).into() } else { v }
        }
        "videoRequest" => {
            let r = videoenc::VideoRequest::from_msg(o);
            json!({ "fps": r.fps, "kbps": r.kbps, "maxWidth": r.max_width, "hevcWidth": (r.hevc_width > 0).then_some(r.hevc_width) })
        }
        "encoderCandidates" => videoenc::VideoRequest::from_msg(o).candidates().into(),
        "outputSize" => {
            let (w, h) = videoenc::output_size(n(0), n(1), n(2));
            json!({ "w": w, "h": h })
        }
        "ffmpegHasDdagrab" => videoenc::has_ddagrab(&s(0)).into(),
        "chooseCapture" => match videoenc::choose_capture(o["supported"] == true, !list(&o["bad"]).is_empty(), &rect(&o["rect"]), &outputs(), &text(&o["forced"])) {
            Ok(d) => json!({ "capture": "ddagrab", "dda": dda_json(&d), "why": "" }),
            Err(why) => json!({ "capture": "gdigrab", "why": why }),
        },
        "buildCaptureArgs" => {
            let u = |k: &str| num0(&o[k]) as u32;
            let req = videoenc::VideoRequest { fps: u("fps"), kbps: u("kbps"), max_width: u("maxWidth"), hevc_width: u("hevcWidth") };
            let dda = videoenc::choose_capture(o["dda"] == true, false, &rect(&o["rect"]), &outputs(), "").ok();
            let (args, out) = videoenc::capture_args(&text(&o["encoder"]), &rect(&o["rect"]), &req, dda.as_ref());
            json!({ "args": args, "out": { "w": out.0, "h": out.1 }, "capture": if dda.is_some() { "ddagrab" } else { "gdigrab" } })
        }
        "buildProbeArgs" => videoenc::probe_args(&s(0)).into(),
        "encoderLabel" => videoenc::encoder_label(&s(0)).into(),
        "codecOf" => videoenc::codec_of(&s(0)).into(),
        "videoBudget" => {
            let (budget, cap) = videoenc::video_budget(n(0) as u32);
            json!({ "budget": budget, "hardCap": cap })
        }
        "ffmpegReason" => videoenc::ffmpeg_reason(&s(0)).into(),
        "videoHeader" => b64(&videoenc::video_header(&videoenc::VideoMeta {
            mon: o["mon"].as_u64().map(|m| m as usize),
            w: num0(&o["w"]),
            h: num0(&o["h"]),
            cursor: (num0(&o["cx"]), num0(&o["cy"])),
            key: o["key"] == true,
            config: o["config"] == true,
            hevc: o["codec"] == "hevc",
            seq: num0(&o["seq"]) as u32,
        })),
        "shouldSendAu" => {
            let mut wait = true;
            list(o).iter().map(|x| videoenc::should_send(&mut wait, x["key"] == true, num0(&x["buffered"]) as usize, 100, 1000)).collect()
        }
        "flvDemux" => {
            let (mut d, mut aus, mut error) = (videoenc::FlvDemuxer::default(), vec![], false);
            for c in list(o) {
                error |= d.push(&bytes(c), |u| aus.push(json!({ "data": b64(&u.data), "key": u.key, "config": u.config, "ms": u.ms }))).is_err();
                if error {
                    break;
                }
            }
            json!({ "aus": aus, "error": error })
        }
        "parseAvcConfig" => opt(videoenc::parse_avc_config(&bytes(o)), |(sps, pps, size)| {
            let all = |l: Vec<Vec<u8>>| l.iter().map(|x| b64(x)).collect::<Value>();
            json!({ "sps": all(sps), "pps": all(pps), "lengthSize": size })
        }),
        "audioHeader" => b64(&audioproto::audio_header(n(0) as u32)),
        "audioKbps" => audioproto::audio_kbps(list(o).iter().filter_map(Value::as_str)).into(),
        "ffmpegAudioArgs" => audioproto::ffmpeg_args(num0(&o["rate"]) as u32, num0(&o["kbps"]) as u32, &text(&o["encoder"])).into(),
        "pickOpusEncoder" => audioproto::pick_encoder(&s(0)).into(),
        "parseFmtLine" => audioproto::parse_fmt(&s(0)).unwrap_or(0).into(),
        "oggDepack" => {
            let (mut d, mut out) = (audioproto::OggDepacketizer::default(), vec![]);
            list(o).iter().for_each(|c| d.push(&bytes(c), |p| out.push(b64(p))));
            out.into()
        }
        "parseDshowList" => cameras(&webcam::parse_dshow(&s(0))),
        "cameraScore" => webcam::camera_score(&camera(o)).into(),
        "rankCameras" => cameras(&webcam::rank(list(o).iter().map(camera).collect())),
        "captureIds" => webcam::capture_ids(&camera(o)).into(),
        "jpegSize" => {
            let (w, h) = webcam::jpeg_size(&bytes(o));
            json!({ "w": w, "h": h })
        }
        "applyCamTune" => {
            let q = webcam::cam_tune(webcam::CamQuality { width: num0(&o["width"]), qv: num0(&o["qv"]), fps: num0(&o["fps"]) }, &tune(arg(1)));
            json!({ "width": q.width, "qv": q.qv, "fps": q.fps })
        }
        "safeName" => filexfer::safe_name(&s(0)).into(),
        "uniquePath" => {
            let have: Vec<String> = list(arg(2)).iter().map(text).collect();
            filexfer::unique_path(s(0).as_ref(), &s(1), |p| have.iter().any(|h| p.as_os_str() == h.as_str())).to_string_lossy().into()
        }
        "cleanApps" => plan::clean_apps(o).into(),
        "buildTaskXml" => autostart::task_xml(&text(&o["exePath"]), &text(&o["userId"]), o["workDir"].as_str()).into(),
        "encodeTaskXml" => b64(&autostart::encode_task_xml(&s(0))),
        "buildRunCommand" => autostart::run_command(&s(0)).into(),
        "classifyRunValue" => autostart::classify_run_value(&s(0)).into(),
        "cscArgs" => autostart::csc_args(&text(&o["src"]), &text(&o["ico"]), &text(&o["out"])).into(),
        "helperNeedsBuild" => autostart::needs_build(num0(&o["exeMtime"]), num0(&o["srcMtime"]), num0(&o["icoMtime"])).into(),
        "parseStartupApproved" => {
            let b = autostart::approved_byte(&s(0));
            json!({ "present": b.is_some(), "disabled": b.is_some_and(|b| b & 1 == 1), "first": b })
        }
        "parseRegQuery" => opt(autostart::parse_reg_query(&s(0), &s(1)), |(kind, data)| json!({ "type": kind, "data": data })),
        "parseTaskCommand" => autostart::parse_task_command(&s(0)).into(),
        "computeAutostart" => autostart::compute(&autostart::Probe {
            exe: text(&o["exePath"]),
            task_exists: o["taskExists"] == true,
            task_command: text(&o["taskCommand"]),
            task_alive: false,
            run_value: text(&o["runValue"]),
            approved_hex: text(&o["approvedHex"]),
            helper_note: text(&o["helperNote"]),
        }),
        "sendtoScript" => dashboard::sendto_script(n(0) as u16).into(),
        "dashboardJson" => dashboard::View {
            api: o["api"].clone(),
            code: text(&o["code"]["display"]),
            code_raw: text(&o["code"]["raw"]),
            lan: list(&o["lan"]).iter().map(text).collect(),
            monitors: list(&o["monitors"]).len(),
            version: text(&o["version"]),
            check_text: text(&o["checkText"]),
            update: o["update"].clone(),
            update_result: o["updateResult"].clone(),
            now: num0(&o["now"]),
            restart_supported: o["restartSupported"] == true,
            qr: o["qr"].clone(),
        }
        .json(),
        "normalizeGamepadState" => {
            let r = gamepad::normalize(o);
            json!({ "buttons": r.buttons, "lt": r.lt, "rt": r.rt, "lx": r.lx, "ly": r.ly, "rx": r.rx, "ry": r.ry })
        }
        _ => return None,
    })
}

#[test]
fn rust_answers_like_the_node_agent() {
    let cases: Vec<Value> = serde_json::from_str(include_str!("../tests/golden.json")).unwrap();
    let mut bad: BTreeMap<String, (usize, usize, String)> = BTreeMap::new();
    for c in &cases {
        let name = c["fn"].as_str().unwrap();
        let got = call(name, c["args"].as_array().unwrap());
        let e = bad.entry(name.to_string()).or_default();
        e.0 += 1;
        if !got.as_ref().is_some_and(|g| same(g, &c["out"])) {
            e.1 += 1;
            if e.2.is_empty() {
                let cut = |v: String| v.chars().take(700).collect::<String>();
                let got = got.map_or("not written yet".into(), |g| cut(g.to_string()));
                e.2 = format!("args {}\n     want {}\n     got  {got}", cut(c["args"].to_string()), cut(c["out"].to_string()));
            }
        }
    }
    let failed: Vec<_> = bad.iter().filter(|(_, v)| v.1 > 0).collect();
    for (k, v) in &failed {
        println!("{k}: {} of {} wrong\n     {}", v.1, v.0, v.2);
    }
    assert!(failed.is_empty(), "{} of {} functions differ from the Node agent", failed.len(), bad.len());
}
