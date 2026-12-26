//! Pairing code, the ntfy room it names, and the NaCl secretbox around announcements.
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use crypto_secretbox::{aead::Aead, KeyInit, XSalsa20Poly1305};
use serde_json::Value;
use sha2::{Digest, Sha256};

const CODE_ALPHABET: &[u8; 32] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
pub const NTFY_PREFIX: &str = "pcremote";
pub const NTFY_HOSTS: [&str; 3] = ["https://ntfy.sh", "https://ntfy.adminforge.de", "https://ntfy.envs.net"];

pub type Key = [u8; 32];

pub fn random<const N: usize>() -> [u8; N] {
    let mut b = [0u8; N];
    getrandom::fill(&mut b).expect("Windows random numbers");
    b
}

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

pub fn normalize_code(code: &str) -> String {
    code.to_uppercase().chars().filter(char::is_ascii_alphanumeric).collect()
}

pub fn generate_code() -> String {
    random::<8>().iter().map(|b| CODE_ALPHABET[(b % 32) as usize] as char).collect()
}

fn digest(prefix: &str, code: &str) -> Key {
    Sha256::digest(format!("{prefix}{}", normalize_code(code))).into()
}

pub fn room_id(code: &str) -> String {
    hex(&digest("pcremote-room:", code))[..20].to_string()
}

pub fn key_from_code(code: &str) -> Key {
    digest("pcremote-v1:", code)
}

pub fn encrypt_json(obj: &Value, key: &Key) -> String {
    let nonce = random::<24>();
    let boxed = XSalsa20Poly1305::new(key.into()).encrypt((&nonce).into(), obj.to_string().as_bytes()).expect("secretbox");
    format!("{}.{}", B64.encode(nonce), B64.encode(boxed))
}

#[cfg(test)]
pub fn decrypt_json(payload: &str, key: &Key) -> Option<Value> {
    let (nonce, boxed) = payload.split_once('.')?;
    let nonce: [u8; 24] = B64.decode(nonce).ok()?.try_into().ok()?;
    let plain = XSalsa20Poly1305::new(key.into()).decrypt((&nonce).into(), B64.decode(boxed).ok()?.as_slice()).ok()?;
    serde_json::from_slice(&plain).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn announcement_opens_again_with_the_same_code_only() {
        let msg = serde_json::json!({ "name": "PC", "lan": ["10.0.0.2:18765"] });
        let sealed = encrypt_json(&msg, &key_from_code("ABCD2345"));
        assert_eq!(decrypt_json(&sealed, &key_from_code("abcd 2345")), Some(msg));
        assert_eq!(decrypt_json(&sealed, &key_from_code("ABCD2346")), None);
    }

    #[test]
    fn new_codes_use_the_alphabet_and_differ() {
        let (a, b) = (generate_code(), generate_code());
        assert_eq!(a.len(), 8);
        assert!(a.bytes().all(|c| CODE_ALPHABET.contains(&c)));
        assert_ne!(a, b);
    }
}
