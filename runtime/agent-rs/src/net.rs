//! Where a request comes from, and this PC's own addresses.
use axum::http::HeaderMap;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use windows::Win32::NetworkManagement::IpHelper::{
    GetAdaptersAddresses, GAA_FLAG_SKIP_ANYCAST, GAA_FLAG_SKIP_DNS_SERVER, GAA_FLAG_SKIP_MULTICAST, IP_ADAPTER_ADDRESSES_LH,
};
use windows::Win32::Networking::WinSock::{AF_INET, SOCKADDR_IN};

#[derive(Clone, Debug, PartialEq)]
pub struct Peer {
    pub link: &'static str,
    pub ip: String,
}

fn header<'a>(h: &'a HeaderMap, k: &str) -> &'a str {
    h.get(k).and_then(|v| v.to_str().ok()).unwrap_or("")
}

fn plain(remote: Option<IpAddr>) -> String {
    remote.map_or(String::new(), |ip| ip.to_canonical().to_string())
}

fn is_loopback(remote: Option<IpAddr>) -> bool {
    matches!(remote.map(|ip| ip.to_canonical()), Some(IpAddr::V4(Ipv4Addr::LOCALHOST) | IpAddr::V6(Ipv6Addr::LOCALHOST)))
}

/// How the phone reached us. cloudflared connects from loopback, so its headers tell.
pub fn link_of(remote: Option<IpAddr>, h: &HeaderMap) -> Peer {
    let ip = plain(remote);
    if !header(h, "cf-connecting-ip").is_empty() || !header(h, "cf-ray").is_empty() {
        let from = header(h, "cf-connecting-ip").split(',').next().unwrap_or("").trim();
        return Peer { link: "internet", ip: if from.is_empty() { "internet" } else { from }.into() };
    }
    let link = match remote.map(|ip| ip.to_canonical()) {
        _ if is_loopback(remote) => "usb",
        // Tailscale hands out 100.64.0.0/10.
        Some(IpAddr::V4(v)) if v.octets()[0] == 100 && v.octets()[1] & 0xc0 == 64 => "tailscale",
        _ => "wifi",
    };
    Peer { link, ip }
}

/// Dashboard and admin API: only this PC, never the LAN, the tunnel or a rebound DNS name.
pub fn is_local(remote: Option<IpAddr>, h: &HeaderMap) -> bool {
    if !is_loopback(remote) || ["cf-connecting-ip", "cf-ray", "x-forwarded-for", "cdn-loop"].iter().any(|k| !header(h, k).is_empty()) {
        return false;
    }
    let host = header(h, "host").to_ascii_lowercase();
    let name = match host.rsplit_once(':') {
        Some((name, port)) if !port.is_empty() && port.bytes().all(|b| b.is_ascii_digit()) => name,
        _ => &host,
    };
    matches!(name.trim_start_matches('[').trim_end_matches(']'), "127.0.0.1" | "localhost" | "::1")
}

/// IPv4 addresses phones on the same network can use.
pub fn lan_addresses() -> Vec<String> {
    let mut size = 16 * 1024u32;
    let flags = GAA_FLAG_SKIP_ANYCAST | GAA_FLAG_SKIP_MULTICAST | GAA_FLAG_SKIP_DNS_SERVER;
    for _ in 0..3 {
        // u64 keeps the 8-byte alignment the structs need.
        let mut buf = vec![0u64; size as usize / 8 + 1];
        let first = buf.as_mut_ptr().cast::<IP_ADAPTER_ADDRESSES_LH>();
        match unsafe { GetAdaptersAddresses(AF_INET.0.into(), flags, None, Some(first), &mut size) } {
            0 => return unsafe { collect(first) },
            111 => continue, // ERROR_BUFFER_OVERFLOW: size now holds what it needs
            _ => break,
        }
    }
    vec![]
}

unsafe fn collect(mut a: *const IP_ADAPTER_ADDRESSES_LH) -> Vec<String> {
    let mut out = vec![];
    while !a.is_null() {
        let adapter = &*a;
        if adapter.OperStatus.0 == 1 {
            let mut u = adapter.FirstUnicastAddress;
            while !u.is_null() {
                let sa = (*u).Address.lpSockaddr.cast::<SOCKADDR_IN>();
                if !sa.is_null() && (*sa).sin_family == AF_INET {
                    let ip = Ipv4Addr::from(u32::from_be((*sa).sin_addr.S_un.S_addr));
                    if !ip.is_loopback() && !ip.is_link_local() {
                        out.push(ip.to_string());
                    }
                }
                u = (*u).Next;
            }
        }
        a = adapter.Next;
    }
    out
}
