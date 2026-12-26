//! Reading loosely typed JSON the way the phone app's JavaScript means it.
use serde_json::{Number, Value};

/// `Number(v)`; a missing value is NaN.
pub fn num(v: &Value) -> f64 {
    match v {
        Value::Number(n) => n.as_f64().unwrap_or(f64::NAN),
        Value::Bool(b) => f64::from(u8::from(*b)),
        Value::String(s) if s.trim().is_empty() => 0.0,
        Value::String(s) => s.trim().parse().unwrap_or(f64::NAN),
        _ => f64::NAN,
    }
}

/// `Number(v) || 0`
pub fn num0(v: &Value) -> f64 {
    let n = num(v);
    if n.is_nan() { 0.0 } else { n }
}

/// `Math.round`: halves go up, also below zero.
pub fn round(n: f64) -> f64 {
    (n + 0.5).floor()
}

/// `Math.max(lo, Math.min(hi, n))`
pub fn clamp(n: f64, lo: f64, hi: f64) -> f64 {
    lo.max(hi.min(n))
}

pub fn clamp_int(n: f64, lo: f64, hi: f64, missing: f64) -> f64 {
    let n = round(n);
    if n.is_finite() { clamp(n, lo, hi) } else { missing }
}

pub fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().is_some_and(|n| n != 0.0),
        Value::String(s) => !s.is_empty(),
        _ => true,
    }
}

/// `String(v ?? "")`
pub fn text(v: &Value) -> String {
    match v {
        Value::Null => String::new(),
        Value::String(s) => s.clone(),
        Value::Array(a) => a.iter().map(text).collect::<Vec<_>>().join(","),
        Value::Object(_) => "[object Object]".into(),
        other => other.to_string(),
    }
}

/// A JSON number without ".0" when it is whole: the C# dashboard reads those as int.
pub fn jnum(n: f64) -> Value {
    if n.fract() == 0.0 && n.abs() < 9e15 {
        Value::from(n as i64)
    } else {
        Number::from_f64(n).map_or(Value::Null, Value::Number)
    }
}

/// The first `max` UTF-16 units, as `s.slice(0, max)` counts them.
pub fn cut(s: &str, max: usize) -> String {
    let mut used = 0;
    s.chars()
        .take_while(|c| {
            used += c.len_utf16();
            used <= max
        })
        .collect()
}

pub fn len16(s: &str) -> usize {
    s.encode_utf16().count()
}

/// Leading digits of `s`, like `parseInt(s, 10) || 0`.
pub fn parse_int(s: &str) -> u64 {
    let s = s.trim_start();
    let end = s.find(|c: char| !c.is_ascii_digit()).unwrap_or(s.len());
    s[..end].parse().unwrap_or(0)
}

/// `needle` in `hay`, both compared in ASCII lower case; byte offset.
pub fn find_ci(hay: &str, needle: &str) -> Option<usize> {
    hay.to_ascii_lowercase().find(&needle.to_ascii_lowercase())
}

/// A lock that survives a panic in another task: one bad message must not stop the agent.
pub trait Lock<T> {
    fn lck(&self) -> std::sync::MutexGuard<'_, T>;
}

impl<T> Lock<T> for std::sync::Mutex<T> {
    fn lck(&self) -> std::sync::MutexGuard<'_, T> {
        self.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }
}

pub fn now_ms() -> f64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0.0, |d| d.as_millis() as f64)
}
