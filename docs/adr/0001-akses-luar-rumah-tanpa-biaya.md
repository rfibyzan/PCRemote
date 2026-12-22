# Akses dari luar rumah: quick tunnel + tunnel cadangan + Tailscale, tanpa biaya

Akses PC lewat kuota HP wajib bisa tanpa biaya langganan apa pun. Karena itu kita tetap memakai quick tunnel Cloudflare (gratis, tanpa akun, tetapi alamatnya berubah tiap start dan bisa butuh ±8 menit sebelum terjangkau), menambah tunnel cadangan supaya tunnel yang mati tidak memaksa HP menunggu, dan memakai Tailscale (gratis) sebagai satu-satunya jalur beralamat tetap yang langsung siap setelah PC restart.

## Considered Options

- **Cloudflare named tunnel**: alamat tetap tanpa aplikasi tambahan di HP, tetapi butuh domain sendiri (biaya tahunan). Ditolak karena syarat tanpa biaya.
- **Domain gratis `eu.org` + named tunnel**: gratis, tetapi persetujuan domain bisa berminggu-minggu dan belum pasti diterima Cloudflare. Ditunda.
- **ngrok**: paket gratis tidak lagi punya domain statis dan dibatasi 1 GB/bulan, tidak cukup untuk streaming layar.
