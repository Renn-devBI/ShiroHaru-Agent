# ShiroHaru-Agent

**ShiroHaru** (`ShiroHaru-Lyra-Agent`) adalah aplikasi desktop Agent otonom berbasis Windows dengan antarmuka minimalis berstandar dark IDE, integrasi workspace lokal, terminal & browser tersemat, sinkronisasi akun & lisensi otomatis, serta pembaruan rilis otomatis melalui GitHub Releases.

## Fitur Utama

- **Arsitektur Agen Otonom**: Dukungan eksekusi file workspace, terminal terintegrasi, pratinjau multi-format, dan review perubahan kode.
- **Keamanan & Isolasi Paket**:
  - Konfigurasi dan kunci API pribadi dienkripsi secara lokal menggunakan Windows DPAPI (`safeStorage`).
  - Token API lokal acak per sesi boot (`X-Shiro-Local-Token`) pada binding loopback epemeral `127.0.0.1` dengan proteksi host dan pemblokiran flag inspeksi pada build rilis.
  - Bundel aplikasi dikemas dalam arsip `app.asar` dengan kode terobfuskasi untuk mencegah inspeksi langsung.
- **Pembaruan Otomatis (GitHub Releases)**:
  - Memeriksa rilis terbaru secara otomatis di latar belakang, memverifikasi ukuran serta hash SHA-256 installer, dan menampilkan tombol **Restart to Update** di pojok kiri atas jendela aplikasi untuk memasang pembaruan dan me-restart aplikasi secara otomatis.

## Pengembangan Lokal (Desktop)

```powershell
cd desktop
npm install
npm start
```

Untuk membangun paket rilis yang telah dikeraskan dan installer Windows (`.exe`):

```powershell
cd desktop
npm run dist
```

Untuk menjalankan suite pengujian unit & integrasi:

```powershell
node --test desktop/test/desktop.test.js
```
