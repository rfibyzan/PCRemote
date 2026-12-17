# PC Remote

Aplikasi HP untuk mengendalikan PC Windows, di Wi-Fi rumah maupun dari luar rumah lewat kuota.

## Akses dari luar rumah

**Alamat tunnel**:
Alamat publik sementara (`*.trycloudflare.com`) yang didapat PC dari Cloudflare; berganti setiap kali tunnel dibuat ulang dan belum tentu bisa dibuka.
_Avoid_: Internet siap, URL

**Terjangkau dari internet**:
Keadaan ketika alamat tunnel terbukti bisa dibuka dari luar dan dijawab PC. Hanya keadaan ini yang ditampilkan sebagai "Siap".
_Avoid_: Online, internet aktif

**Masa tunggu Cloudflare**:
Jeda antara alamat tunnel dibuat dan alamat itu terjangkau dari internet; bisa beberapa menit.
_Avoid_: Propagasi operator

**Tunnel cadangan**:
Alamat tunnel kedua yang dijaga tetap terjangkau selagi yang pertama dipakai, supaya HP bisa langsung pindah tanpa masa tunggu Cloudflare.
_Avoid_: Tunnel backup, failover

**Jalur Tailscale**:
Akses dari luar rumah lewat jaringan pribadi Tailscale dengan alamat PC yang tetap; butuh aplikasi Tailscale aktif di HP dengan akun yang sama.
_Avoid_: VPN, LAN virtual
