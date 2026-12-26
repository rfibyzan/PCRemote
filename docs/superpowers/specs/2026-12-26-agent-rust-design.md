# Agent PC dari Node.js ke Rust

Diputuskan pengguna 2026-12-26 ("Saya ingin pindah ke rust"), setelah melihat ukurannya: agent Node memakai
sekitar 108 MB RAM dan 142 MB disk (node.exe 83 MB, node_modules 58 MB).

## Tujuan
- Satu `pcremote-agent.exe` menggantikan `node.exe`, `node_modules`, dan `runtime/agent/src/*.js`.
- HP yang sudah terpasang tetap tersambung tanpa pairing ulang.

## Bukan tujuan
- Aplikasi HP, `PCRemote.exe` (C#), ffmpeg, dan cloudflared tidak ditulis ulang.
- Tidak ada fitur baru dan tidak ada perubahan protokol di pekerjaan ini.

## Harus sama persis
- Port (mulai 18765), WebSocket JSON, bingkai biner "PR", "PV", "PA", dan jawaban HTTP (`/health`, `/api/*`).
- File di `%APPDATA%\PCRemote`: kode kunci, perangkat, pengaturan, hasil pembaruan.
- Enkripsi pengumuman ntfy (NaCl secretbox, SHA-256 dari kode).
- Kode keluar (0 = selesai, 75 = mulai ulang) dan variabel lingkungan `PCREMOTE_*`.

## Pendekatan
1. **Agent baru di `runtime/agent-rs`, dialihkan di akhir (dipilih).** Agent Node tetap bisa dirilis sampai versi Rust
   lulus `selftest.js` yang sama. Kerugiannya: dua agent di repo untuk sementara.
2. Memindahkan modul satu per satu ke dalam Node (napi). Ditolak: Node dan RAM-nya tetap ada sampai modul terakhir.
3. Menulis ulang agent bersama `PCRemote.exe`. Ditolak: `PCRemote.exe` tidak memakai Node, risikonya bertambah tanpa hasil.

## Teknik
- Target `x86_64-pc-windows-msvc` dengan CRT statis, jadi tidak perlu Visual C++ Redistributable.
- tokio + axum (HTTP dan WebSocket di satu port), crate `windows` untuk Win32.
- Pembantu yang sudah ada tetap dipakai: `PCRemoteAudio.exe`, `PCRemoteStart.exe`, `ViGEmClient.dll`,
  `caret-uia.ps1`, `tray.ps1`, `apply-update.ps1`.

## Tahap
1. Fondasi: kode kunci, enkripsi, perangkat, pengaturan, HTTP, WebSocket, login.
2. Input: mouse, keyboard, clipboard, jendela, daftar aplikasi, gamepad.
3. Gambar: monitor, tangkapan JPEG, kursor, video H.264/HEVC, webcam, suara.
4. Layanan: tunnel, pengumuman, pembaruan, mulai otomatis, tray, kirim file, posisi kursor teks.
5. Uji: `selftest.js` dan uji perbandingan terhadap agent Node, ukur RAM, CPU, dan ukuran.
6. Peralihan: `PCRemote.exe`, `start.bat`, `apply-update.ps1`, CI, dan rilis memakai exe baru.

Tahap 6 hanya dikerjakan kalau tahap 5 lulus.

## Keadaan per 26 Desember 2026

Semua enam tahap sudah ditulis dan diuji di PC ini. Belum di-commit dan belum dirilis.

| Diuji | Dengan |
|---|---|
| 76 fungsi menjawab sama dengan agent Node (3005 kasus) | `cargo test` |
| Gambar, HEVC/H.264, suara, berkas, jendela, aplikasi, dashboard, blokir, kode baru | `tests/selftest.mjs` |
| Mouse, keyboard, papan klip, posisi kursor teks, warna gambar | `tests/inputtest.mjs` |
| Tunnel Cloudflare dan pengumuman terenkripsi | `tests/nettest.mjs` |
| Pembaruan dari v1.7.3, pembaruan Rust ke Rust, paket rusak | `tests/updatetest.mjs` |

Start sungguhan lewat `PCRemote.exe` dari folder proyek juga berhasil: mengganti agent Node yang
jalan, kode pairing tetap, aturan firewall rapi, mulai ulang dari API, terjangkau dari internet.

Belum diuji: HP sungguhan, webcam, `start.bat` dengan ikon tray sendiri, serta alur CI dan rilis.

Beda yang disengaja dari agent Node:
- Papan klip lewat Win32 langsung, bukan PowerShell.
- Cadangan `screenshot-desktop` tidak ada lagi.
- Tautan dibuka dengan ShellExecute, jadi `&` di alamat tidak bisa menjadi perintah.
- JPEG untuk internet tanpa mozjpeg: angka kualitas dipetakan ke ukuran berkas yang sama.
- Aturan firewall diperiksa dulu dan dirapikan jadi satu; agent Node menambah dua di tiap start.
- Salinan kedua (misalnya folder proyek) tidak mengambil alih mulai otomatis selama yang terdaftar masih ada.
- Tombol yang ditekan saja (Ctrl/Alt/Win di tab Ketik) dilepas saat HP putus. Agent Node ikut diperbaiki.

`runtime/agent/src` (Node) tetap ada sebagai pembanding untuk `tests/golden.mjs` dan boleh dihapus
setelah rilis Rust pertama terbukti baik. Paket rilis tidak lagi memuatnya; `src/index.js` di paket
hanya berkas kecil supaya v1.7.x mau menerima pembaruan.
