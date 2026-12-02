# Shiro-LLMA Workspace Rules

## 1. Isolasi Scope Modifikasi
- Ketika tugas secara eksplisit ditujukan ke `Preview-Demo/`, jangan memodifikasi file apa pun di luar `Preview-Demo/` (termasuk `model_config.json`, `ingatan_shiro.json`, atau paket `shiro/`).
- Ketika tugas ditujukan ke aplikasi desktop (`desktop/` / `ShiroHaru.exe`) atau inti `shiro/`, jangan mengubah `Preview-Demo/` kecuali diminta secara eksplisit.

## 2. Branding Profesional & Kebijakan Zero-Leak
- Nama model utama yang ditampilkan ke pengguna adalah `ShiroHaru-Lyra` (atau `ShiroHaru-Lyra-Agent` pada versi Agent desktop), dan API key utama adalah `ShiroHaru-KEY`.
- DILARANG mencantumkan nama provider upstream (`DeepSeek`, `OpenAI`, `Qwen`, `Alibaba`, dll.), perintah/nama bot (`!setai`, `Discord`, `WA`), atau istilah infrastruktur non-komersial (`Colab`, `Google Colab`, `trycloudflare`, `ngrok`) pada UI, installer, maupun pesan sistem yang terlihat pengguna.

## 3. Standar UI Bersih (Antigravity-Grade, Anti AI-Slop)
- Gunakan desain dark minimalis dengan border hairline 1px, ikon monokrom standar (Phosphor/Google/FA), dan hindari efek neon/glow berlebih serta spam emoji.
- Fitur opsional/non-esensial (`Basis Ingatan`, `Alur Eksekusi`, `Kamera`, `Mode Roleplay`, `Dataset Training Logging`, `Endpoint Bot V1-V3`) dinonaktifkan secara default pada tampilan utama dan dapat diaktifkan kembali kapan saja lewat **Pengaturan (Settings)**.
- Semua notifikasi/toast harus dapat ditutup oleh pengguna.
- Saat memperbarui blok analisis/loading secara streaming, lakukan *in-place DOM patching* (jangan memanggil `replaceWith()` pada elemen spinner agar animasi tidak macet/reset).

## 4. Invarian Markdown, Copy & Unduh
- Saat memulihkan placeholder blok kode/inline di `String.prototype.replace()`, selalu gunakan fungsi callback `() => html` agar karakter `$&`, `` $` ``, `$'`, dan `$$` di dalam kode tidak merusak DOM.
- Simpan raw code di `Map` memori (bukan atribut HTML yang di-decode dua kali), gunakan `Blob` URL tanpa `target="_blank"` untuk unduhan, dan izinkan `data:image/*;base64,` pada sanitizer Markdown.

## 5. Git Push & Verifikasi di Windows
- Jangan menjalankan `git push` interaktif yang menggantung pada prompt GUI; gunakan kredensial non-interaktif yang aman, hapus skrip sementara segera setelah selesai, dan selalu verifikasi hasil secara lokal maupun live.
