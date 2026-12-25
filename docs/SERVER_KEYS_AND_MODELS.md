# Server Keys & Model Catalog Administration Guide (v1.7.5)

Panduan ini menjelaskan cara mengelola API key upstream dan katalog model/tier di sisi server (`ShiroBotDcv4/ShiroHaru/`) tanpa memerlukan update aplikasi desktop.

---

## 1. Arsitektur Keamanan Key (Client vs. Server)

- **Aplikasi Desktop (Client):** Tidak pernah menyimpan API key milik owner, URL provider upstream, maupun logika autentikasi server. Semua permintaan pengguna **Paid**, **Owner**, serta model default/server dikirim ke Gateway melalui `POST /ai/chat` (atau `POST /api/v1/chat/stream`) dengan bearer token pengguna.
- **Gateway Server (`ShiroBotDcv4/ShiroHaru/`):** Satu-satunya tempat API key upstream (`GOOGLE_API_KEY`, `SANDBASE_API_KEY`, `DEEPSEEK_API_KEY`, `SHIROHARU_API_KEY`) disimpan dan disuntikkan saat meneruskan permintaan.
- **Personal Key (Free Plan Only):** Pengguna paket **Free** dapat memasukkan API key pribadi (khusus **Google AI Studio** atau **Sandbase**) di aplikasi desktop. Key tersebut divalidasi langsung di perangkat (`POST /api/providers/personal-key`), dienkripsi menggunakan OS keychain (`safeStorage` / DPAPI), dan **tidak pernah dikirim** ke server Gateway. Untuk pengguna **Paid** dan **Owner**, fitur Personal Key disembunyikan dan seluruh permintaan selalu melewati Gateway.

---

## 2. Cara Menambah / Mengubah API Key di Server

Gateway membaca konfigurasi upstream pada setiap request (`config.load()` dengan cache `mtimeMs`), sehingga perubahan langsung berlaku tanpa restart proses.

### Opsi A — Via Perintah Discord Bot (Owner Only, Live Hot-Reload)
Bot menyimpan perubahan key ke `config/ai.json` dan **menghapus otomatis pesan perintah** dari Discord agar key tidak tertinggal di riwayat chat. Key tidak pernah ditampilkan ulang dalam balasan bot maupun log server.

- **Google AI Studio (Gemini):**
  `!setai api2 <GOOGLE_API_KEY>` atau `!geminikey <GOOGLE_API_KEY>`
- **Sandbase AI (Primary / Alt API):**
  `!setai api3 <SANDBASE_API_KEY>` atau `!sandbasekey <SANDBASE_API_KEY>`
- **Custom Upstream Endpoint (DeepSeek / OpenAI-compatible / ShiroHaru):**
  - Mode umum: `!setai ctm <BASE_URL> <API_KEY> [MODEL_ID]`
  - Endpoint utama ShiroHaru: `!setshiro ctm <BASE_URL> <API_KEY> [MODEL_ID]`
  - Toggle aktif/nonaktif ShiroHaru: `!shiroharu on` / `!shiroharu off`
  - Reset konfigurasi ShiroHaru runtime ke env/config default: `!setshiro reset`
- **Status Konfigurasi (Owner Only):**
  `!aistatus` — hanya menampilkan status `Configured` / `Not set` tanpa membocorkan potongan key.

> **Urutan Prioritas Config Server:**
> `Runtime override (!setshiro)` > `Discord Bot Store (config/ai.json)` > `.env` / environment variables.

### Opsi B — Via Environment Variables (`.env` di VPS)
Edit file `.env` pada folder Bot/Gateway, lalu simpan (atau reload `runtimeConfig`):

```env
# Gemini (Google AI Studio)
GEMINI_API_KEY=...

# Sandbase
SANDBASE_API_KEY=...
SANDBASE_BASE_URL=https://api.sandbase.ai/v1

# Upstream ShiroHaru
SHIROHARU_BASE_URL=https://...
SHIROHARU_API_KEY=...

# DeepSeek upstream (opsional jika menggunakan adapter deepseek)
DEEPSEEK_API_KEY=...
DEEPSEEK_BASE_URL=https://api.deepseek.com/v1
```

Pastikan `config/ai.json` tidak menimpa variabel yang ingin dikendalikan lewat `.env`, atau perbarui key lewat Discord bot agar `config/ai.json` sinkron seketika.

---

## 3. Cara Mengedit Tier, Daftar Model & Varian Tanpa Update Aplikasi

Desktop memuat definisi **Tier** dan **Model** secara dinamis dari Gateway via:
- `GET /ai/models` (dan alias `GET /api/v1/models`)
- Payload login/entitlements (`GET /api/auth/entitlements`)

Seluruh definisi berada di **`ShiroBotDcv4/ShiroHaru/models.json`** (`version: 2`). Gateway memantau `mtimeMs` file ini secara real-time, jadi cukup edit & simpan `models.json` di VPS — client akan otomatis mendapatkan daftar terbaru saat sinkronisasi atau membuka pemilih model (refresh interval 30 detik).

### Contoh Struktur `models.json`
- **`tiers`**: Mendefinisikan `low`, `medium`, `high`, `extra_high`, dan `ultra_high` (`label`, `tokens`, `max_output`, `thinking_mode`, `default_model_id`).
- **`models[]`**:
  - `id`: ID kanonik (`shiroharu`, `gemini-high`, `gemini-flash`, `sandbase`).
  - `provider`: Adapter Gateway (`shiroharu`, `gemini`, `sandbase`, `deepseek`).
  - `context_tiers`: Daftar tier di mana model ini muncul di selector.
  - `upstream_id` & `fallback_upstream_id`: Model default & fallback otomatis di sisi server (mis. fallback saat upstream primer timeout/unavailable).
  - `personal_key_allowed`: `false` untuk `shiroharu`, `true` untuk `gemini-high`, `gemini-flash`, `sandbase` (hanya berlaku bagi akun Free).
  - `variants[]`: Sub-model yang tampil di dropdown varian per tier:
    - **Gemini Flash:** `gemini-3.8-flash`, `gemini-3.6-flash`, `gemini-3.5-flash-lite`, `gemini-2.5-flash`, `gemini-2.5-flash-lite`, `gemini-2.0-flash`, `gemini-2.0-flash-lite`
    - **Gemini High:** `gemini-4-carbon`, `gemini-4-neon`, `gemini-4-argon`, `gemini-4-hydrogen`, `gemini-3.1-pro-preview`, `gemini-2.5-pro`

Setelah mengedit `models.json`, verifikasi validitas JSON di VPS dengan:
```bash
node -e "JSON.parse(require('fs').readFileSync('ShiroHaru/models.json','utf8')); console.log('models.json OK')"
```

---

## 4. Validasi & Keamanan Gateway

- Endpoint streaming utama: `POST /ai/chat` dan `POST /api/v1/chat/stream`.
- Autentikasi token Bearer wajib (`Authorization: Bearer <token>`) disertai pengecekan status ban & masa aktif entitlement.
- Rate limit & batas konkurensi aktif secara atomik sebelum stream dibuka.
- SSE keep-alive heartbeat dikirim setiap 12 detik (`: ping`) dengan `server.requestTimeout = 0` dan `idleMs = 90000` agar tugas agent jangka panjang tetap stabil melalui proxy.
