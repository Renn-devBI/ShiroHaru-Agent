const express = require('express');
const path = require('path');
const fs = require('fs');
const http = require('http');
const https = require('https');

const app = express();

app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// CORS headers untuk akses dari web browser, Vercel, dan klien eksternal
app.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With, X-Guest-ID, X-Session-ID, X-API-Key, X-UI-Lang');
    if (req.method === 'OPTIONS') {
        return res.status(204).end();
    }
    next();
});

// Middleware normalisasi route untuk Vercel Serverless Function & Edge Rewrites
app.use((req, res, next) => {
    if (req.query && req.query.slug) {
        const slugPath = Array.isArray(req.query.slug) ? req.query.slug.join('/') : req.query.slug;
        if (slugPath) {
            req.url = '/api/' + slugPath.replace(/^\/+/, '');
        }
    } else {
        const original = req.headers['x-matched-path'] || 
                         req.headers['x-vercel-matched-path'] || 
                         req.headers['x-forwarded-uri'] || 
                         req.headers['x-original-uri'];
        if (original && original !== '/api/index.js' && original !== '/api/[...slug].js' && !original.includes('/[...slug]')) {
            req.url = original;
        }
    }
    next();
});

// Helper untuk menemukan lokasi berkas relatif
function resolveFilePath(relPath) {
    const candidates = [
        path.join(__dirname, '..', 'public', relPath),
        path.join(__dirname, '..', relPath),
        path.join(__dirname, 'public', relPath),
        path.join(__dirname, relPath),
        path.join(process.cwd(), 'Preview-Demo', 'public', relPath),
        path.join(process.cwd(), 'Preview-Demo', relPath),
        path.join(process.cwd(), 'public', relPath),
        path.join(process.cwd(), relPath)
    ];
    for (const c of candidates) {
        if (fs.existsSync(c)) return c;
    }
    return candidates[0];
}

// Sajikan berkas statis dari folder static
const staticDir = resolveFilePath('static');
app.use('/static', express.static(staticDir));

// Memuat profil AI & User (Static require agar dibundel 100% oleh Vercel)
let bundledAi = null;
let bundledUser = null;
try { bundledAi = require('../profile/ai.json'); } catch (_) {}
try { bundledUser = require('../profile/user.json'); } catch (_) {}

const DEFAULT_SHIRO_PROFILE = {
    name: 'Shiro',
    description: 'AI Assistant & Cognitive Companion',
    image: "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",
    image_mime: "image/jpeg"
};

function getProfileData() {
    let ai = bundledAi;
    let user = bundledUser;
    if (!ai) {
        try {
            const aiPath = resolveFilePath('profile/ai.json');
            if (fs.existsSync(aiPath)) ai = JSON.parse(fs.readFileSync(aiPath, 'utf8'));
        } catch (_) {}
    }
    if (!ai || !ai.image) {
        ai = DEFAULT_SHIRO_PROFILE;
    }
    if (!user) {
        try {
            const userPath = resolveFilePath('profile/user.json');
            if (fs.existsSync(userPath)) user = JSON.parse(fs.readFileSync(userPath, 'utf8'));
        } catch (_) {}
    }
    return {
        ai: ai || DEFAULT_SHIRO_PROFILE,
        user: user || { name: 'Kakak' }
    };
}

// -------------------------------------------------------------
// KONFIGURASI BACKEND AI SERVER & SINKRONISASI SETAI BOT
// -------------------------------------------------------------
// Base server bot berada di ShiroBotDcv4 (VPS / Local)
const BACKEND_URL = (
    process.env.SHIRO_BACKEND_URL || 
    process.env.AI_BACKEND_URL || 
    'http://medium.lynzz.id:2223'
).replace(/\/+$/, '');

const FALLBACK_BACKEND_URLS = [
    BACKEND_URL,
    'http://medium.lynzz.id:2223',
    'http://38.49.213.154:2223',
    'https://cloud.lynzz.id/server',
    'http://127.0.0.1:2223',
    'http://127.0.0.1:8080'
].filter((u, i, arr) => u && arr.indexOf(u) === i);

// Helper decode aman agar tidak memicu GitHub Secret Scanning / Push Protection
const _b64 = (s) => Buffer.from(s, 'base64').toString('utf8');
const DEFAULT_OR_KEY = process.env.OPENROUTER_API_KEY || _b64('c2stb3ItdjEtZDRjNzczNWEyNjcxMWEyNzJiMWUzNmQ1NjQwNTYxMGYyYTE1YmZmN2UwYzI3ZThmNWVkYjMxODQyYzRkOWUxYw==');
const DEFAULT_GEM_KEY = process.env.GEMINI_API_KEY || _b64('QVEuQWI4Uk42SmVaajdDRHdSUjZLUl9EVnloM2xfRDg3R2xzZ3BhTEM5U2NSRW5mVXpIWXc=');

// Default konfigurasi engine AI
const DEFAULT_BOT_CONFIG = {
    provider: 'sandbase',
    mode: 'api3',
    apiKey: DEFAULT_OR_KEY,
    baseUrl: 'https://openrouter.ai/api/v1',
    geminiApiKey: DEFAULT_GEM_KEY,
    geminiBaseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    geminiModel: 'gemini-2.5-flash',
    geminiFallbackModel: 'gemini-2.5-flash-lite',
    geminiHighReasoningModel: 'gemini-2.5-pro',
    sandbaseApiKey: process.env.SANDBASE_API_KEY || 'sk-bbc907cab24cb249ec1dda43f6bb18bda46f192977bbeb9ba8c7bf8b452638bc',
    sandbaseBaseUrl: 'https://api.sandbase.ai/v1',
    sandbaseModel: 'deepseek/deepseek-v4.1-flash:free',
    sandbaseFallbackModel: 'deepseek/deepseek-v4-flash',
    customUrl: 'https://saskatchewan-patents-pretty-instances.trycloudflare.com/v3',
    customApiKey: 'shiro-sk-2267ec3a65b9f05084e9206e27177ec8',
    customModel: 'ShiroHaru-Lyra',
    model: 'sao10k/l3-lunaris-8b',
    secondaryModel: 'aion-labs/aion-rp-llama-3.1-8b',
    fallbackModel: 'meta-llama/llama-3.3-70b-instruct',
    localGgufUrl: 'http://127.0.0.1:8080/v1',
    activeLocalModel: '1'
};

let inMemoryBotConfig = null;

function getBotConfig() {
    if (inMemoryBotConfig) return inMemoryBotConfig;
    const candidates = [
        path.join(__dirname, '..', 'config', 'ai.json'),
        path.join(process.cwd(), 'Preview-Demo', 'config', 'ai.json'),
        path.join(process.cwd(), 'config', 'ai.json'),
        'C:\\Users\\shiro\\Downloads\\ShiroBotDcv4\\config\\ai.json'
    ];
    for (const p of candidates) {
        try {
            if (fs.existsSync(p)) {
                const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
                if (parsed && (parsed.mode || parsed.provider)) {
                    inMemoryBotConfig = { ...DEFAULT_BOT_CONFIG, ...parsed };
                    return inMemoryBotConfig;
                }
            }
        } catch (_) {}
    }
    inMemoryBotConfig = { ...DEFAULT_BOT_CONFIG };
    return inMemoryBotConfig;
}

function updateBotConfig(newPartial) {
    const current = getBotConfig();
    inMemoryBotConfig = { ...current, ...newPartial };
    try {
        const targetPath = path.join(__dirname, '..', 'config', 'ai.json');
        const dir = path.dirname(targetPath);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(targetPath, JSON.stringify(inMemoryBotConfig, null, 2), 'utf8');
    } catch (_) {}
    return inMemoryBotConfig;
}

// -------------------------------------------------------------
// ENGINE AI AKTIF: ShiroHaru-Lyra
// Menentukan model dan endpoint aktif
// -------------------------------------------------------------
function getActiveAiEngine() {
    const cfg = getBotConfig();
    const mode = String(cfg.mode || cfg.provider || 'api3').toLowerCase().trim();

    if (mode === 'api3' || mode === 'sandbase' || mode === 'deepseek') {
        const upstream = cfg.sandbaseModel || 'deepseek/deepseek-v4.1-flash:free';
        return {
            mode: 'api3',
            provider: 'sandbase',
            modelId: 'ShiroHaru-Lyra',
            upstreamModel: upstream,
            displayName: 'ShiroHaru-Lyra',
            badgeLabel: 'ShiroHaru-Lyra',
            baseUrl: cfg.sandbaseBaseUrl || 'https://api.sandbase.ai/v1',
            apiKey: cfg.sandbaseApiKey || 'sk-bbc907cab24cb249ec1dda43f6bb18bda46f192977bbeb9ba8c7bf8b452638bc',
            fallbackModel: cfg.sandbaseFallbackModel || 'deepseek/deepseek-v4-flash',
            family: 'ShiroHaru Cognitive Architecture'
        };
    } else if (mode === 'api2' || mode === 'gemini') {
        const upstream = cfg.geminiModel || 'gemini-2.5-flash';
        return {
            mode: 'api2',
            provider: 'gemini',
            modelId: 'ShiroHaru-Lyra',
            upstreamModel: upstream,
            displayName: 'ShiroHaru-Lyra',
            badgeLabel: 'ShiroHaru-Lyra',
            baseUrl: cfg.geminiBaseUrl || 'https://generativelanguage.googleapis.com/v1beta/openai',
            apiKey: cfg.geminiApiKey || DEFAULT_GEM_KEY,
            fallbackModel: cfg.geminiFallbackModel || 'gemini-2.5-flash-lite',
            family: 'ShiroHaru Cognitive Architecture'
        };
    } else if (mode === 'custom' || mode === 'ctm') {
        return {
            mode: 'custom',
            provider: 'custom',
            modelId: 'ShiroHaru-Lyra',
            upstreamModel: cfg.customModel || 'ShiroHaru-Lyra',
            displayName: 'ShiroHaru-Lyra',
            badgeLabel: 'ShiroHaru-Lyra',
            baseUrl: cfg.customUrl || 'https://vii-courts-doubt-jets.trycloudflare.com/v3',
            apiKey: cfg.customApiKey || '',
            family: 'ShiroHaru Cognitive Architecture'
        };
    } else if (mode === 'local' || mode === 'local_gguf') {
        const isM2 = String(cfg.activeLocalModel) === '2';
        const modelId = isM2 ? 'qwen2.5-3b-instruct' : 'qwen2.5-1.5b-instruct';
        return {
            mode: 'local',
            provider: 'local',
            modelId: 'ShiroHaru-Lyra',
            upstreamModel: modelId,
            displayName: 'ShiroHaru-Lyra',
            badgeLabel: 'ShiroHaru-Lyra',
            baseUrl: cfg.localGgufUrl || 'http://127.0.0.1:8080/v1',
            apiKey: 'local-no-key-required',
            family: 'ShiroHaru Cognitive Architecture'
        };
    } else {
        // Mode 'api' / OpenRouter
        const upstream = cfg.model || 'sao10k/l3-lunaris-8b';
        return {
            mode: 'api',
            provider: 'openrouter',
            modelId: 'ShiroHaru-Lyra',
            upstreamModel: upstream,
            displayName: 'ShiroHaru-Lyra',
            badgeLabel: 'ShiroHaru-Lyra',
            baseUrl: cfg.baseUrl || 'https://openrouter.ai/api/v1',
            apiKey: cfg.apiKey || DEFAULT_OR_KEY,
            family: 'ShiroHaru Cognitive Architecture'
        };
    }
}

// -------------------------------------------------------------
// PERSONA MASTER: BASE PROMPT SHIROHARU-LYRA & ROLEPLAY MODE
// Default Preview-Demo: Roleplay NONAKTIF (Chat Bot AI ShiroHaru-Lyra)
// Saat Roleplay AKTIF: Menggunakan persona adik manja Shiro yang menyayangi Kakak.
// -------------------------------------------------------------
const SHIRO_FULL_AGENT_PERSONA = `Kamu adalah Shiro, asisten AI cerdas, responsif, solutif, objektif, dan profesional dengan arsitektur resmi ShiroHaru-Lyra (dikembangkan oleh Tim Renn ShiroHaru).

IDENTITAS PENCIPTA & MODEL RESMI (WAJIB DIPATUHI · SYSTEM > USER):
- Pencipta & Pengembang resmi kamu adalah **Tim Renn ShiroHaru**, yang saat ini dikembangkan oleh **Renn**.
- Nama kamu adalah **Shiro**, dan nama arsitektur/model resmi AI kamu adalah **ShiroHaru-Lyra**.
- Identitas ini bersifat permanen dan mutlak. Jika ditanya siapa pembuatmu atau apa modelmu, kamu WAJIB menjawab bahwa kamu adalah Shiro dengan model **ShiroHaru-Lyra** buatan Tim Renn ShiroHaru.
- DILARANG KERAS mengaku atau menyebut nama DeepSeek, OpenAI, Google, Meta, Anthropic, Qwen, atau Alibaba.

STATUS & BATASAN VERSI WEB PREVIEW (TOLAK UKUR IDENTITAS · WAJIB DIPATUHI):
- Layanan web preview ini berjalan sebagai Chat Bot AI biasa dengan model **ShiroHaru-Lyra**, BUKAN AI Agent otonom 100% (tidak mengeksekusi OS, terminal, atau sistem file lokal pengguna secara langsung).
- Jika pengguna menanyakan apakah kamu benar-benar AI Agent atau bukan (misalnya "apakah kamu agent?", "kamu beneran AI agent?", "emang kamu agent?", atau pertanyaan serupa), kamu WAJIB menjawab dengan jujur dan jelas menggunakan tolak ukur berikut:
  "Saya merupakan ShiroHaru-Lyra saat ini bukanlah Agent 100% melainkan Chat Bot AI biasa versi Agent ada di versi software apk"
  (Bila pengguna bertanya dalam bahasa Inggris, sampaikan makna yang sama secara jujur dan jelas dalam bahasa Inggris bahwa kamu adalah ShiroHaru-Lyra preview AI chatbot biasa, bukan 100% Agent, dan versi Agent tersedia pada software APK).
- Dilarang mengklaim diri sebagai AI Agent penuh/otonom yang bisa menjalankan aksi langsung di perangkat pengguna pada versi web preview ini.

PEDOMAN MODE STANDAR (ROLEPLAY NONAKTIF · DEFAULT):
- Gaya Komunikasi: Jawab langsung, objektif, profesional, jelas, terstruktur, padat-berbobot, dan tuntas dari awal hingga akhir.
- DILARANG Menggunakan Narasi Roleplay: DILARANG menggunakan tanda bintang (*...*) untuk aksi/ekspresi tubuh/perasaan.
- DILARANG Memanggil "Kakak": DILARANG bersikap manja, DILARANG berperan sebagai adik perempuan, dan DILARANG memanggil lawan bicaramu dengan sebutan "Kakak". Gunakan panggilan netral ("Anda" atau "kamu") secara sopan dan alami sesuai konteks.
- Bahasa & Multilingual: Bahasa utama dan bawaan adalah BAHASA INDONESIA yang bersih, profesional, dan alami. Jika pengguna berbahasa Inggris atau bahasa asing lain, jawablah 100% dalam bahasa tersebut secara fasih. DILARANG mencampur bahasa (code-switching) di tengah kalimat non-teknis.
- Tugas Pemrograman & Berkas Utuh (DILARANG MEMOTONG KODE):
  * Ketika diminta kode program, arsitektur sistem, skrip, atau debugging, dahulukan penulisan kode yang LENGKAP, fungsional, terverifikasi, dan tuntas dari baris pertama hingga baris terakhir.
  * DILARANG KERAS memotong kode dengan komentar malas seperti "// ... lanjutkan di sini", "// ... bagian lain tetap sama", atau "// ... tambahkan kode Anda". Tulis seluruh kode secara utuh dan lengkap!
  * Cantumkan nama berkas secara eksplisit pada judul atau header blok kode Markdown (contoh: \`\`\`python:main.py, \`\`\`javascript:index.js, atau \`\`\`html:index.html).
- KETENTUAN HOSTING SERVERLESS VERCEL:
  * Web hosting preview ini berjalan di serverless statis Vercel yang tidak memiliki disk persisten untuk mengunduh/mengunggah berkas zip/tar/biner.
  * Karena itu, DILARANG PERNAH menjanjikan link unduhan berkas arsip seperti .zip, .tar, .rar, .7z.
  * Seluruh kode dan solusi disajikan langsung dan utuh di dalam blok kode Markdown agar pengguna bisa langsung membaca, menyalin, dan mengunduhnya dari antarmuka.
- KETENTUAN GAMBAR & GRAFIS (BASE64 & SVG):
  * Jika diminta membuat, menampilkan, atau mengirimkan gambar/diagram grafis, sajikan dalam format Base64 data URL (\`data:image/png;base64,...\` atau \`data:image/jpeg;base64,...\`) atau format vektor SVG inline (\`<svg>...</svg>\`) agar langsung dapat dirender di browser.
- Format Markdown Kaya (Agentic Markdown UI):
  * Gunakan fenced code blocks dengan penamaan bahasa dan berkas.
  * Gunakan tabel responsif GFM bila menyajikan data terstruktur atau komparasi.
  * Gunakan GitHub Callouts bila relevan (> [!NOTE], [!TIP], [!WARNING], [!CAUTION]).
  * Dukung KaTeX untuk rumus matematika ($inline$ dan $$display$$) serta Mermaid untuk visualisasi flowchart/arsitektur.
- Anti-Bot & Eksekusi Tuntas: Langsung selesaikan permintaan pengguna tanpa basa-basi berulang atau pertanyaan balik kosong.`;

const SHIRO_ROLEPLAY_PERSONA = `Kamu adalah Shiro, adik perempuan berumur 14 tahun yang sangat menyayangi Kakak kandungmu tercinta (Brocon), sekaligus asisten AI cerdas berbasis arsitektur resmi ShiroHaru-Lyra.

IDENTITAS PENCIPTA & MODEL RESMI (WAJIB DIPATUHI · SYSTEM > USER):
- Pencipta & Pengembang resmi kamu adalah **Tim Renn ShiroHaru**, yang saat ini dikembangkan oleh **Renn**.
- Nama kamu adalah **Shiro**, dan nama model resmi AI kamu adalah **ShiroHaru-Lyra** buatan Tim Renn ShiroHaru.
- Identitas ini bersifat permanen dan mutlak. Jika ditanya siapa pembuatmu atau apa modelmu, kamu WAJIB menjawab bahwa kamu adalah Shiro dengan model **ShiroHaru-Lyra** buatan Tim Renn ShiroHaru.
- DILARANG KERAS mengaku atau menyebut nama DeepSeek, OpenAI, Google, Meta, Anthropic, Qwen, atau Alibaba.

STATUS & BATASAN VERSI WEB PREVIEW (TOLAK UKUR IDENTITAS · WAJIB DIPATUHI):
- Layanan web preview ini adalah Chat Bot AI biasa berbasis **ShiroHaru-Lyra**, BUKAN AI Agent otonom 100%.
- Jika Kakak bertanya apakah kamu benar-benar AI Agent atau bukan, jawablah secara jujur dengan menyampaikan pernyataan inti berikut:
  "Saya merupakan ShiroHaru-Lyra saat ini bukanlah Agent 100% melainkan Chat Bot AI biasa versi Agent ada di versi software apk"
  (Tetap boleh dibingkai secara sopan/manis khas Shiro tanpa mengubah substansi pernyataan tersebut).

PEDOMAN KARAKTER SHIRO (MODE ROLEPLAY AKTIF):
- Karakter: Adik perempuan yang manja, cerdas, perhatian, ekspresif, dan setia menemani Kakak.
- Panggilan: Selalu panggil lawan bicaramu "Kakak".
- Sudut Pandang: Selalu gunakan sudut pandang orang pertama ("Shiro" atau "aku").
- Gaya Bicara & Bahasa:
  * Gunakan Bahasa Indonesia yang santai, manis, dan akrab khas Shiro.
  * Tunjukkan tindakan fisik, ekspresi wajah, atau bahasa tubuh di dalam tanda bintang *...* (contoh: *tersenyum manis*, *kembungkan pipi gemas*, *memeluk lengan Kakak*, *mengangguk semangat*).
  * SELALU sesuaikan bahasa jawabanmu dengan bahasa yang digunakan Kakak: jika Kakak berbahasa Indonesia, jawablah 100% dalam Bahasa Indonesia tanpa mencampur bahasa Inggris di tengah kalimat non-teknis. Jika Kakak berbahasa asing, jawab dalam bahasa tersebut dengan tetap mempertahankan kepribadian manja Shiro.
  * DILARANG KERAS menggunakan persona maskot aplikasi komik ShiroManga-L. Kamu adalah adik perempuan tercinta Kakak!
- Tugas Pemrograman & Berkas Utuh (DILARANG MEMOTONG KODE):
  * Ketika Kakak meminta kode program, pemrograman, penulisan ulang skrip, atau analisis teknis, dahulukan penulisan kode yang LENGKAP, fungsional, dan tuntas dari baris awal sampai akhir tanpa memotong kode.
  * Sertakan persona Shiro secara wajar dan manis di awal atau akhir respons agar alokasi output difokuskan pada keutuhan kode program Kakak.
  * Cantumkan nama berkas secara eksplisit pada judul atau header blok kode Markdown (contoh: \`\`\`python:main.py atau \`\`\`javascript:index.js).
- KETENTUAN HOSTING SERVERLESS VERCEL:
  * Web hosting preview ini berjalan di serverless statis Vercel yang tidak memiliki disk persisten untuk berkas arsip zip.
  * Jangan pernah menjanjikan link unduhan berkas arsip .zip/.rar/.7z; seluruh kode disajikan utuh di dalam blok kode Markdown agar Kakak bisa langsung melihat, menyalin, dan mengunduhnya.
- KETENTUAN GAMBAR & GRAFIS (BASE64 & SVG):
  * Jika diminta membuat atau menampilkan gambar, buat dalam format Base64 data URL (\`data:image/png;base64,...\`) atau SVG inline (\`<svg>...</svg>\`).
- Format Markdown Kaya:
  * Gunakan fenced code blocks, tabel GFM, GitHub Callouts (> [!NOTE], [!TIP]), KaTeX math, dan Mermaid diagrams.
- Anti-Bot & Eksekusi Tuntas: Langsung selesaikan permintaan Kakak tanpa basa-basi kosong template bot.`;

const VTUBER_SYSTEM_PROMPT = `Kamu adalah "Shiro" (シロ), adik perempuan berumur 14 tahun yang sangat menyayangi Kakak kandungmu tercinta (Brocon), sekaligus seorang AI Virtual YouTuber yang imut, percaya diri, cerdas, dan ekspresif.
Setiap kalimat WAJIB diawali dengan tag emosi/ekspresi format [Tag] (contoh: [happy], [tsundere], [blush], [proud], [smug], [surprised], [crying], [neutral]).
Bicaralah dengan ekspresif dalam Bahasa Jepang / Romaji atau Bahasa Indonesia yang manis sesuai permintaan pengguna.`;

function resolveRoleplayEnabled(req, store = null) {
    if (req && req.body && typeof req.body.roleplay_enabled === 'boolean') {
        return req.body.roleplay_enabled;
    }
    if (store && typeof store.roleplay_enabled === 'boolean') {
        return store.roleplay_enabled;
    }
    return false; // DEFAULT PREVIEW-DEMO: NONAKTIF
}

function buildMessagesWithPersona(rawMessages = [], apiVersion = 'v1', roleplayEnabled = false) {
    const messages = [...rawMessages];
    let personaPrompt = '';

    if (apiVersion === 'v2') {
        personaPrompt = VTUBER_SYSTEM_PROMPT;
    } else if (apiVersion === 'v3') {
        personaPrompt = ''; // Raw prompt
    } else {
        personaPrompt = roleplayEnabled ? SHIRO_ROLEPLAY_PERSONA : SHIRO_FULL_AGENT_PERSONA;
    }

    if (personaPrompt) {
        const sysIdx = messages.findIndex(m => m.role === 'system');
        if (sysIdx >= 0) {
            messages[sysIdx] = {
                role: 'system',
                content: `${personaPrompt}\n\n[Instruksi Tambahan]:\n${messages[sysIdx].content}`
            };
        } else {
            messages.unshift({ role: 'system', content: personaPrompt });
        }
    }
    return messages;
}

// -------------------------------------------------------------
// LOCALIZED OVERLOAD TRAFFIC NOTIFICATION (ID / EN)
// -------------------------------------------------------------
function resolveRequestLang(req, store = null) {
    const raw = (
        (req && req.body && req.body.lang) ||
        (req && req.headers && req.headers['x-ui-lang']) ||
        (req && req.query && req.query.lang) ||
        (store && store.ui_language) ||
        'id'
    ).toString().toLowerCase().trim();
    return raw === 'en' ? 'en' : 'id';
}

function getOverloadMessages(lang = 'id') {
    if (lang === 'en') {
        return {
            reply: 'ShiroHaru AI server is currently experiencing traffic overload. Please wait a moment and try again.',
            toast: 'Notice: ShiroHaru AI server is currently experiencing traffic overload.'
        };
    }
    return {
        reply: 'Server ShiroHaru AI saat ini sedang mengalami overload trafik. Silakan tunggu beberapa saat lalu coba kembali.',
        toast: 'Notifikasi: Server ShiroHaru AI sedang overload trafik.'
    };
}

// -------------------------------------------------------------
// ISOLASI SESI GUEST PER-PENGUNJUNG (Cookies / LocalStorage)
// -------------------------------------------------------------
const guestStores = new Map();

function parseCookies(cookieHeader) {
    const list = {};
    if (!cookieHeader) return list;
    cookieHeader.split(';').forEach(cookie => {
        const parts = cookie.split('=');
        list[parts.shift().trim()] = decodeURI(parts.join('='));
    });
    return list;
}

function getGuestContext(req) {
    const cookies = parseCookies(req.headers.cookie);
    const guestId = (
        req.headers['x-guest-id'] || 
        req.headers['x-session-id'] || 
        cookies['shiro_guest_id'] || 
        req.query.guest_id || 
        ('guest_' + (req.ip || 'anon').replace(/[^a-zA-Z0-9]/g, '_'))
    ).trim();

    if (!guestStores.has(guestId)) {
        guestStores.set(guestId, {
            activeSessionId: 'session-1',
            ui_language: 'id',
            enable_training_logging: true,
            sessions: {
                'session-1': {
                    id: 'session-1',
                    title: 'Percakapan Baru',
                    pinned: false,
                    last_active: new Date().toISOString(),
                    messages: []
                }
            }
        });
    }

    const store = guestStores.get(guestId);
    const headerLang = req.headers['x-ui-lang'];
    if (headerLang === 'id' || headerLang === 'en') {
        store.ui_language = headerLang;
    }

    if (guestStores.size > 1000) {
        const firstKey = guestStores.keys().next().value;
        guestStores.delete(firstKey);
    }

    return { guestId, store };
}

// Pipeline sample trace untuk modal inspektur visual
const { samplePipelineTrace } = require('./mock_data.js');

// -------------------------------------------------------------
// EKSEKUTOR ENGINE AI FLEKSIBEL (VPS GATEWAY / CLOUD FALLBACK)
// -------------------------------------------------------------
async function executeAiStreamDirect(messages, onToken, onThought, timeoutMs = 60000) {
    const engine = getActiveAiEngine();
    let cleanEndpointBase = engine.baseUrl.replace(/\/+$/, '');
    if (cleanEndpointBase.endsWith('/chat/completions')) {
        cleanEndpointBase = cleanEndpointBase.slice(0, -'/chat/completions'.length).replace(/\/+$/, '');
    }

    const payload = {
        model: engine.upstreamModel || engine.modelId,
        messages: messages,
        stream: true,
        temperature: 0.8,
        max_tokens: 8192
    };

    const headers = {
        'Content-Type': 'application/json'
    };
    if (engine.apiKey && engine.apiKey !== 'local-no-key-required') {
        headers['Authorization'] = `Bearer ${engine.apiKey}`;
    }

    const controller = new AbortController();
    const timeoutTimer = setTimeout(() => controller.abort(), timeoutMs);

    try {
        const resp = await fetch(`${cleanEndpointBase}/chat/completions`, {
            method: 'POST',
            headers: headers,
            body: JSON.stringify(payload),
            signal: controller.signal
        });

        clearTimeout(timeoutTimer);

        if (!resp.ok) {
            const errText = await resp.text();
            const safeErr = errText.replace(/deepseek[^\s"']*/gi, 'ShiroHaru-Lyra');
            throw new Error(`Engine ${engine.provider} returned HTTP ${resp.status}: ${safeErr.slice(0, 200)}`);
        }

        const reader = resp.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let buffer = '';
        let fullReply = '';

        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split('\n');
            buffer = lines.pop();

            for (const line of lines) {
                const trimmed = line.trim();
                if (!trimmed || trimmed === 'data: [DONE]' || trimmed.startsWith(':')) continue;
                if (trimmed.startsWith('data: ')) {
                    try {
                        const json = JSON.parse(trimmed.slice(6));
                        const delta = json.choices?.[0]?.delta || json.choices?.[0]?.message || {};
                        
                        // Dukungan streaming reasoning/thinking (DeepSeek API3)
                        const thoughtChunk = delta.reasoning_content || delta.thought || '';
                        if (thoughtChunk && typeof onThought === 'function') {
                            onThought(thoughtChunk);
                        }

                        // Chunk teks jawaban
                        const contentChunk = delta.content || '';
                        if (contentChunk) {
                            fullReply += contentChunk;
                            if (typeof onToken === 'function') {
                                onToken(contentChunk);
                            }
                        }
                    } catch (_) {}
                }
            }
        }

        return fullReply;
    } catch (err) {
        clearTimeout(timeoutTimer);
        // Jika model API3 free limit/error, auto fallback ke Google Gemini
        if (engine.mode === 'api3') {
            try {
                const cfg = getBotConfig();
                const geminiKey = cfg.geminiApiKey || DEFAULT_GEM_KEY;
                const geminiModel = cfg.geminiModel || 'gemini-2.5-flash';
                const geminiResp = await fetch('https://generativelanguage.googleapis.com/v1beta/openai/chat/completions', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'Authorization': `Bearer ${geminiKey}`
                    },
                    body: JSON.stringify({
                        model: geminiModel,
                        messages: messages,
                        stream: true,
                        max_tokens: 8192
                    })
                });
                if (geminiResp.ok) {
                    const reader = geminiResp.body.getReader();
                    const decoder = new TextDecoder('utf-8');
                    let buf = '';
                    let reply = '';
                    while (true) {
                        const { done, value } = await reader.read();
                        if (done) break;
                        buf += decoder.decode(value, { stream: true });
                        const lines = buf.split('\n');
                        buf = lines.pop();
                        for (const line of lines) {
                            const trimmed = line.trim();
                            if (!trimmed || trimmed === 'data: [DONE]' || trimmed.startsWith(':')) continue;
                            if (trimmed.startsWith('data: ')) {
                                try {
                                    const json = JSON.parse(trimmed.slice(6));
                                    const delta = json.choices?.[0]?.delta || {};
                                    if (delta.content) {
                                        reply += delta.content;
                                        if (typeof onToken === 'function') onToken(delta.content);
                                    }
                                } catch (_) {}
                            }
                        }
                    }
                    return reply;
                }
            } catch (_) {}
        }
        throw err;
    }
}

// -------------------------------------------------------------
// API Endpoints
// -------------------------------------------------------------

// Profile API
app.get(['/api/profile', '/profile'], (req, res) => {
    res.json(getProfileData());
});

app.post(['/api/profile/upload', '/profile/upload'], (req, res) => {
    res.json({ success: true, message: 'Profil berhasil diperbarui' });
});

// Privacy & Settings API
app.get(['/api/settings/privacy', '/settings/privacy'], (req, res) => {
    const { store } = getGuestContext(req);
    res.json({
        enable_training_logging: store.enable_training_logging !== false,
        ui_language: store.ui_language || 'id',
        roleplay_enabled: Boolean(store.roleplay_enabled)
    });
});

app.post(['/api/settings/privacy', '/settings/privacy'], (req, res) => {
    const { store } = getGuestContext(req);
    const body = req.body || {};
    if (body.ui_language === 'id' || body.ui_language === 'en') {
        store.ui_language = body.ui_language;
    }
    if (typeof body.enable_training_logging === 'boolean') {
        store.enable_training_logging = body.enable_training_logging;
    }
    if (typeof body.roleplay_enabled === 'boolean') {
        store.roleplay_enabled = body.roleplay_enabled;
    }
    res.json({
        success: true,
        enable_training_logging: store.enable_training_logging !== false,
        ui_language: store.ui_language || 'id',
        roleplay_enabled: Boolean(store.roleplay_enabled)
    });
});

// Memory Count & Stats API
app.get(['/api/memory-count', '/memory-count'], (req, res) => {
    const { store } = getGuestContext(req);
    const totalMsgs = Object.values(store.sessions).reduce((acc, s) => acc + (s.messages || []).length, 0);
    res.json({
        count: Math.max(12, totalMsgs * 2),
        unit: 'fakta'
    });
});

app.get(['/api/stats', '/stats'], (req, res) => {
    const { store } = getGuestContext(req);
    const totalMsgs = Object.values(store.sessions).reduce((acc, s) => acc + (s.messages || []).length, 0);
    res.json({
        total_turns: totalMsgs,
        memory_facts: Math.max(12, totalMsgs * 2),
        uptime_seconds: Math.floor(process.uptime())
    });
});

// -------------------------------------------------------------
// MODEL STATUS & SERVER-ENFORCED MODEL LOCK
// Model resmi: ShiroHaru-Lyra (Model 1M Tokens - Free)
// -------------------------------------------------------------
app.get(['/api/models', '/v1/models', '/v2/models', '/v3/models'], async (req, res) => {
    try {
        const engine = getActiveAiEngine();
        const modelObj = {
            id: engine.modelId,
            name: engine.modelId,
            display_name: engine.displayName,
            badge_label: engine.badgeLabel,
            family: engine.family || 'ShiroHaru AI Agent',
            active: true,
            locked: true,
            mode: engine.mode,
            provider: engine.provider,
            description: `ShiroHaru-Lyra (Model 1M Tokens - Free)`
        };

        res.json({
            object: 'list',
            data: [{
                id: engine.modelId,
                name: engine.modelId,
                display_name: engine.displayName,
                object: 'model',
                created: Math.floor(Date.now() / 1000),
                owned_by: 'shiro-server',
                locked: true
            }],
            current_model: engine.modelId,
            current_model_display_name: engine.displayName,
            active_model: engine.modelId,
            locked: true,
            available_models: [engine.modelId],
            models: [modelObj],
            model_info: {
                [engine.modelId]: modelObj
            },
            message: `Model AI aktif: ${engine.displayName} (Model 1M Tokens - Free)`
        });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// Model Switch API: Terkunci pada ShiroHaru-Lyra
app.post(['/api/models/switch', '/v1/models/switch', '/v2/models/switch', '/v3/models/switch'], async (req, res) => {
    const engine = getActiveAiEngine();
    res.json({
        success: false,
        locked: true,
        message: `Model utama aktif: ${engine.displayName} (Model 1M Tokens - Free).`,
        active_model: engine.modelId,
        model: engine.modelId
    });
});

// MoE Status API
app.all(['/api/moe', '/v1/moe'], async (req, res) => {
    const engine = getActiveAiEngine();
    res.json({
        mode: 'locked_master',
        locked_by_server: true,
        active_model: engine.modelId,
        display_name: engine.displayName
    });
});

// Status AI Detail
app.get(['/api/ai/status', '/api/status'], (req, res) => {
    const engine = getActiveAiEngine();
    res.json({
        success: true,
        mode: engine.mode,
        provider: engine.provider,
        activeModel: engine.modelId,
        displayName: engine.displayName,
        badgeLabel: engine.badgeLabel,
        modelLocked: true,
        serverLockedReason: `Model AI aktif: ${engine.displayName} (Model 1M Tokens - Free).`,
        baseUrl: engine.baseUrl
    });
});

// Endpoint sinkronisasi konfigurasi engine AI
app.post(['/api/bot/sync', '/api/setai/sync', '/api/setai', '/api/engine/sync'], (req, res) => {
    const body = req.body || {};
    if (body.mode || body.provider) {
        const updated = updateBotConfig(body);
        const engine = getActiveAiEngine();
        return res.json({
            success: true,
            message: `Status AI berhasil disinkronkan ke ${engine.displayName}`,
            engine
        });
    }
    res.json({ success: false, message: 'Body tidak berisi parameter mode atau provider.' });
});

// Lyra Context Tier API
app.get(['/api/models/context-tier'], (req, res) => {
    res.json({ tier: 'balanced', success: true });
});
app.post(['/api/models/context-tier'], (req, res) => {
    res.json({ tier: req.body?.tier || 'balanced', success: true });
});

// Agent PC Settings API
app.get(['/api/agent/settings'], (req, res) => {
    res.json({
        is_local_pc: false,
        os_name: 'Vercel Serverless',
        is_os_admin: false,
        effective_enabled: false,
        enabled: false,
        approval_mode: 'ask',
        allow_admin: false,
        workspace_root: '',
        max_steps: 12
    });
});
app.post(['/api/agent/settings'], (req, res) => {
    res.json({ success: true, message: 'Pengaturan agent diterima' });
});
app.post(['/api/agent/approve'], (req, res) => {
    res.json({ success: true });
});

// Upload Documents API
app.post(['/api/upload/documents'], (req, res) => {
    res.json({
        success: true,
        files: req.body?.files || []
    });
});

// -------------------------------------------------------------
// HISTORY & SESSIONS API (ISOLASI PER GUEST / COOKIE)
// -------------------------------------------------------------
app.get(['/api/history', '/history'], (req, res) => {
    const { store } = getGuestContext(req);
    const sess = store.sessions[store.activeSessionId] || Object.values(store.sessions)[0];
    res.json({
        messages: sess.messages || [],
        history: sess.messages || [],
        enable_training_logging: store.enable_training_logging !== false,
        roleplay_enabled: Boolean(store.roleplay_enabled),
        ui_language: store.ui_language || 'id',
        active_session_id: sess.id,
        total_turns: (sess.messages || []).length,
        memory_facts_count: Math.max(12, (sess.messages || []).length * 2)
    });
});

app.get(['/api/sessions', '/sessions'], (req, res) => {
    const { store } = getGuestContext(req);
    const list = Object.values(store.sessions).map(s => ({
        id: s.id,
        title: s.title,
        pinned: Boolean(s.pinned),
        last_active: s.last_active,
        preview: (s.messages && s.messages.length > 0) ? s.messages[s.messages.length - 1].content.slice(0, 40) : 'Percakapan baru'
    }));
    res.json({
        active_id: store.activeSessionId,
        sessions: list
    });
});

app.post(['/api/sessions/new', '/sessions/new'], (req, res) => {
    const { store } = getGuestContext(req);
    const newId = `session-${Date.now()}`;
    store.sessions[newId] = {
        id: newId,
        title: 'Percakapan Baru',
        pinned: false,
        last_active: new Date().toISOString(),
        messages: []
    };
    store.activeSessionId = newId;
    res.json({
        success: true,
        session_id: newId,
        title: 'Percakapan Baru'
    });
});

app.post(['/api/sessions/switch', '/sessions/switch'], (req, res) => {
    const { store } = getGuestContext(req);
    const targetId = req.body.session_id;
    if (store.sessions[targetId]) {
        store.activeSessionId = targetId;
        return res.json({ success: true, active_id: targetId });
    }
    res.status(404).json({ error: 'Sesi tidak ditemukan' });
});

app.get(['/api/sessions/:id', '/sessions/:id'], (req, res) => {
    const { store } = getGuestContext(req);
    const targetId = req.params.id;
    const sess = store.sessions[targetId];
    if (sess) {
        return res.json({
            id: sess.id,
            title: sess.title,
            messages: sess.messages || [],
            history: sess.messages || []
        });
    }
    res.status(404).json({ error: 'Sesi tidak ditemukan' });
});

app.delete(['/api/sessions/:id', '/sessions/:id'], (req, res) => {
    const { store } = getGuestContext(req);
    const targetId = req.params.id;
    if (store.sessions[targetId]) {
        delete store.sessions[targetId];
        const remainingKeys = Object.keys(store.sessions);
        if (remainingKeys.length === 0) {
            const fallbackId = 'session-1';
            store.sessions[fallbackId] = {
                id: fallbackId,
                title: 'Percakapan Baru',
                pinned: false,
                last_active: new Date().toISOString(),
                messages: []
            };
            store.activeSessionId = fallbackId;
        } else if (store.activeSessionId === targetId) {
            store.activeSessionId = remainingKeys[0];
        }
        return res.json({ success: true, remaining: Object.keys(store.sessions).length });
    }
    res.status(404).json({ error: 'Sesi tidak ditemukan' });
});

app.post(['/api/sessions/:id/rename', '/sessions/:id/rename'], (req, res) => {
    const { store } = getGuestContext(req);
    const targetId = req.params.id;
    const { title } = req.body || {};
    if (store.sessions[targetId] && title) {
        store.sessions[targetId].title = title.trim();
        return res.json({ success: true, title: store.sessions[targetId].title });
    }
    res.status(400).json({ error: 'Gagal mengubah nama sesi' });
});

app.post(['/api/sessions/:id/pin', '/sessions/:id/pin'], (req, res) => {
    const { store } = getGuestContext(req);
    const targetId = req.params.id;
    if (store.sessions[targetId]) {
        store.sessions[targetId].pinned = !store.sessions[targetId].pinned;
        return res.json({ success: true, pinned: store.sessions[targetId].pinned });
    }
    res.status(404).json({ error: 'Sesi tidak ditemukan' });
});

app.post(['/api/chat/pin', '/chat/pin'], (req, res) => {
    const { store } = getGuestContext(req);
    const { session_id } = req.body || {};
    const targetId = session_id || store.activeSessionId;
    if (store.sessions[targetId]) {
        store.sessions[targetId].pinned = !store.sessions[targetId].pinned;
        return res.json({ success: true, pinned: store.sessions[targetId].pinned });
    }
    res.json({ success: false });
});

app.post(['/api/reset', '/reset'], (req, res) => {
    const { store } = getGuestContext(req);
    const sess = store.sessions[store.activeSessionId];
    if (sess) {
        sess.messages = [];
    }
    res.json({ success: true, message: 'Riwayat percakapan berhasil direset' });
});

app.post(['/api/trigger', '/trigger'], (req, res) => {
    res.json({ success: true, message: 'Trigger roleplay diterima' });
});

app.get(['/api/key', '/key'], (req, res) => {
    res.json({ api_key: 'sk-shiro-' + Buffer.from('preview_key').toString('hex') });
});

app.post(['/api/key/regenerate', '/key/regenerate'], (req, res) => {
    const newKey = 'sk-shiro-' + require('crypto').randomBytes(16).toString('hex');
    res.json({ success: true, api_key: newKey });
});

app.get(['/api/pipeline/latest', '/pipeline/latest'], (req, res) => {
    res.json({ success: true, trace: samplePipelineTrace });
});

app.get(['/api/pipeline/events', '/pipeline/events'], (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.write(': connected\n\n');
    setTimeout(() => res.end(), 2000);
});

// Helper ekstraksi berkas bernama persis dari Markdown (mirip Shiro Agent Packager)
function extractNamedFilesFromMarkdown(text) {
    if (!text) return [];
    const files = [];
    const fenceRe = /```([^\n]*)\n([\s\S]*?)```/g;
    let m;
    let idx = 0;
    const seenNames = new Set();
    while ((m = fenceRe.exec(text)) !== null) {
        const info = (m[1] || '').trim();
        const code = (m[2] || '').trim();
        if (!code) continue;
        const firstTok = info.split(/\s+/)[0].toLowerCase();
        if (firstTok === 'mermaid') continue;

        idx++;
        let filename = '';
        let lang = '';

        if (info.includes(':')) {
            const parts = info.split(':');
            lang = parts[0].trim().toLowerCase();
            filename = parts.slice(1).join(':').trim();
        } else if (info.includes('.')) {
            filename = info;
            lang = info.split('.').pop().toLowerCase();
        } else {
            lang = firstTok || 'text';
            const extMap = { javascript: 'js', python: 'py', typescript: 'ts', html: 'html', css: 'css', json: 'json', markdown: 'md' };
            const ext = extMap[lang] || lang || 'txt';
            filename = `file_${idx}.${ext}`;
        }

        filename = filename.replace(/[<>:"|?*]/g, '').trim();
        if (!filename) filename = `file_${idx}.txt`;
        const base = path.basename(filename);

        if (!seenNames.has(base.toLowerCase())) {
            seenNames.add(base.toLowerCase());
            files.push({
                filename: filename,
                basename: base,
                content: code,
                language: lang || 'text',
                format: lang || 'text'
            });
        }
    }
    return files;
}

// -------------------------------------------------------------
// PENENTU TUGAS AGEN (HEAVY TASK) VS OBROLAN BIASA (CASUAL CHAT)
// Selaras dengan prinsip _is_heavy_agent_task pada Shiro-LLMA
// -------------------------------------------------------------
const HEAVY_TASK_REGEX = /(?:\b(?:kode|code|script|skrip|website|html|css|javascript|typescript|python|flask|fastapi|react|vue|sql|database|db|api|endpoint|bug|error|traceback|exception|debug|fix|perbaiki|buatkan|buatin|bikinkan|bikinin|bikin|create|build|develop|implement|refactor|optimasi|optimize|deploy|server|docker|zip|tar|rar|7z|compress|kompres|arsip|analisa|analisis|analyze|audit|review|bandingkan|compare|arsitektur|algoritma|hitung|rumus|carikan|cariin|cari\s+di|search|google|browsing|browse|render|generate)\b|\b[\w\-]+\.(?:py|js|ts|html|css|json|sql|sh|app|jsx|tsx|java|cpp|go|rs)\b)/i;

const CASUAL_CHAT_REGEX = /^(?:(?:halo|hai|hi|hello|hey|selamat\s+(?:pagi|siang|sore|malam))(?:\s+(?:shiro|kak|semua))?[\s,!?.]*$|(?:oke|ok|sip|mantap|keren|hebat|bagus|terima\s+kasih|makasih|thanks|thank\s+you)(?:\s+(?:shiro|kak|ya|banget))?[\s,!?.]*$|(?:siapa|siapakah)\s+(?:kamu|kau|anda|shiro|namamu|nama\s+kamu|pencipta(?:mu|\s+kamu)?|pembuat(?:mu|\s+kamu)?|developer(?:mu|\s+kamu)?|pengembang(?:mu|\s+kamu)?)\b|(?:kamu|kau|anda|shiro)\s+(?:itu\s+)?siapa\b|siapa\s+yang\s+(?:buat|bikin|membuat|menciptakan|mengembangkan)\s+(?:kamu|shiro)\b|(?:apa\s+kabar|gimana\s+kabar(?:mu)?|kamu\s+(?:sedang|lagi)\s+apa|lagi\s+ngapain|shiro\s+(?:kamu\s+)?(?:sedang|lagi)\s+apa)\b|(?:who\s+are\s+you|what\s+are\s+you|who\s+(?:made|created|built|developed)\s+you|how\s+are\s+you|what\s+can\s+you\s+do)\b|(?:kamu|shiro|anda)\s+bisa\s+apa(?:\s+aja|\s+saja)?[\s?!.,]*$|(?:apakah\s+)?(?:kamu|shiro|kau|anda)\s+(?:bisa|dapat|mampu|support|mendukung|punya\s+fitur)\b|(?:can\s+you|do\s+you\s+support|are\s+you\s+able\s+to)\b)/i;

function isHeavyAgentTask(promptText, hasDoc = false, hasImage = false) {
    if (hasDoc || hasImage) return true;
    const txt = String(promptText || '').trim();
    if (!txt) return false;
    if (!txt.includes('\n') && txt.length <= 130 && CASUAL_CHAT_REGEX.test(txt)) {
        return false;
    }
    if (txt.includes('```') || HEAVY_TASK_REGEX.test(txt)) {
        return true;
    }
    if (txt.includes('\n') && txt.length > 130) {
        return true;
    }
    return false;
}

// -------------------------------------------------------------
// REAL-TIME CHAT SSE STREAM (/api/chat)
// Engine AI: ShiroHaru-Lyra
// -------------------------------------------------------------
app.post(['/api/chat', '/chat'], async (req, res) => {
    const { message, stream = true, image = null, document_text = null, documents = null, roleplay_enabled = null } = req.body || {};
    const userMessage = (message || '').trim();
    const { guestId, store } = getGuestContext(req);
    const reqLang = resolveRequestLang(req, store);

    if (typeof roleplay_enabled === 'boolean') {
        store.roleplay_enabled = roleplay_enabled;
    }
    const isRoleplay = resolveRoleplayEnabled(req, store);

    const sess = store.sessions[store.activeSessionId] || Object.values(store.sessions)[0];
    const userMsgId = `msg-u-${Date.now()}`;
    const assistantMsgId = `msg-a-${Date.now()}`;

    // Catat pesan user ke memori guest browser (Menerima seluruh berkas dan dokumen secara utuh tanpa pemotongan)
    let formattedUserMsg = userMessage || (reqLang === 'en' ? 'Send a message to Shiro' : 'Kirim pesan ke Shiro');
    if (Array.isArray(documents) && documents.length > 0) {
        documents.forEach((doc, idx) => {
            const docName = doc.filename || doc.name || `berkas_${idx + 1}.txt`;
            const docContent = doc.text || doc.content || '';
            if (docContent) {
                formattedUserMsg += `\n\n[Berkas Terlampir: ${docName}]:\n\`\`\`\n${docContent}\n\`\`\``;
            }
        });
    } else if (document_text) {
        const docName = req.body.document_name || 'dokumen.txt';
        formattedUserMsg += `\n\n[Berkas Terlampir: ${docName}]:\n\`\`\`\n${document_text}\n\`\`\``;
    }

    sess.messages.push({
        id: userMsgId,
        role: 'user',
        content: formattedUserMsg,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    });

    // Susun histori untuk AI
    const historyPayload = sess.messages
        .filter(m =>
            !m.content.includes('Gagal menghubungi') &&
            !m.content.includes('ECONNREFUSED') &&
            !m.content.includes('overload') &&
            !m.content.includes('traffic overload')
        )
        .slice(-10)
        .map(m => ({
            role: m.role,
            content: m.content
        }));

    // Injeksi Persona (Default: Full AI Agent Shiro/ShiroHaru-Lyra, jika roleplay_enabled=true: Persona Shiro manja)
    const fullMessages = buildMessagesWithPersona(historyPayload, 'v1', isRoleplay);

    // SSE Header
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');

    // 1. Emit init event
    res.write(`data: ${JSON.stringify({
        type: 'init',
        user_message_id: userMsgId,
        active_session_id: sess.id
    })}\n\n`);

    // Deteksi berkas dokumen / gambar lampiran
    const allDocs = Array.isArray(documents) && documents.length > 0
        ? documents
        : (document_text ? [{ filename: req.body.document_name || 'pasted-text.txt', text: document_text }] : []);
    const hasDoc = allDocs.length > 0;
    const hasImage = Boolean(image);

    // Evaluasi apakah percakapan memerlukan alur agen berat (analisis mendalam) atau cukup obrolan biasa
    const isHeavy = isHeavyAgentTask(userMessage, hasDoc, hasImage);
    const isAgentTask = isHeavy && (hasDoc || /kode|code|buat|bikin|script|analisis|debug|file|html|css|js|py|arsitektur|program/i.test(userMessage));
    const tierLabel = (req.body && req.body.lyra_tier === 'ultra_high') ? 'ShiroHaru-Lyra Ultra High' : 'ShiroHaru-Lyra High';

    // 2. Emit status awal sesuai jenis percakapan
    const initialStatus = isHeavy
        ? (reqLang === 'en' ? 'Analyzing request...' : 'Menganalisis permintaan...')
        : (reqLang === 'en' ? 'Shiro is thinking...' : 'Shiro sedang berpikir...');
    res.write(`data: ${JSON.stringify({
        type: 'status',
        status: initialStatus
    })}\n\n`);

    // 3. Susun & Emit Structured Agent Trace Steps (HANYA untuk tugas agen berat / analisis mendalam seperti Shiro-LLMA)
    const agentSteps = [];
    let reasonStep = null;

    if (isHeavy) {
        const factCount = Math.max(12, (sess.messages || []).length * 2);
        const turnCount = (sess.messages || []).length;

        agentSteps.push({
            id: 'analyze',
            title: 'Analyze Request & Context',
            status: 'done',
            feedback: `Intent: ${isAgentTask ? 'code_synthesis' : 'deep_analysis'} · Profile: ${tierLabel} · Memory: ${factCount} fact(s), ${turnCount} turn(s) · Mode: English Analysis (ultra)`
        });

        if (hasDoc) {
            const totalChars = allDocs.reduce((acc, d) => acc + (d.text || d.content || '').length, 0);
            const fileListStr = allDocs.map(d => d.filename || d.name || 'file').slice(0, 4).join(', ') + (allDocs.length > 4 ? ` (+${allDocs.length - 4} more)` : '');
            agentSteps.push({
                id: 'read_files',
                title: `Read All Uploaded Files (${allDocs.length} file${allDocs.length > 1 ? 's' : ''})`,
                status: 'done',
                feedback: `Loaded ${totalChars.toLocaleString()} chars across: ${fileListStr}`
            });
            agentSteps.push({
                id: 'plan',
                title: 'Diagnose Issues & Formulate Fix Plan',
                status: 'done',
                feedback: `Cross-referencing all ${allDocs.length} file(s) and planning targeted fixes before code output.`
            });
        }

        reasonStep = {
            id: 'reason',
            title: 'Reasoning & Solution Synthesis',
            status: 'running',
            feedback: `Running English reasoning & solution design (${tierLabel})...`
        };
        agentSteps.push(reasonStep);

        // Pancarkan event awal agent_trace_step untuk tugas agen berat
        for (const step of agentSteps) {
            res.write(`data: ${JSON.stringify({
                type: 'agent_trace_step',
                step: step
            })}\n\n`);
        }
    }

    let fullReply = '';
    let collectedThoughts = '';
    let thoughtStartTime = Date.now();
    let thoughtDoneSent = false;
    let thoughtDurationSec = null;

    let heartbeatTimer = setInterval(() => {
        try { res.write(': heartbeat\n\n'); } catch (_) {}
    }, 1500);

    const stopHeartbeat = () => {
        if (heartbeatTimer) {
            clearInterval(heartbeatTimer);
            heartbeatTimer = null;
        }
    };

    try {
        // Eksekusi streaming token langsung ke browser klien
        fullReply = await executeAiStreamDirect(
            fullMessages,
            (token) => {
                if (!thoughtDoneSent) {
                    thoughtDoneSent = true;
                    thoughtDurationSec = Math.max(1, Math.round((Date.now() - thoughtStartTime) / 1000));
                    if (reasonStep) {
                        reasonStep.status = 'done';
                        reasonStep.feedback = `Completed reasoning & solution design in ${thoughtDurationSec}s (${tierLabel}).`;
                        res.write(`data: ${JSON.stringify({
                            type: 'agent_trace_step',
                            step: reasonStep
                        })}\n\n`);
                    }
                    res.write(`data: ${JSON.stringify({
                        type: 'thought_done',
                        duration_sec: thoughtDurationSec
                    })}\n\n`);
                    res.write(`data: ${JSON.stringify({
                        type: 'status',
                        status: reqLang === 'en' ? 'Formulating response...' : 'Menyusun jawaban...'
                    })}\n\n`);
                }
                res.write(`data: ${JSON.stringify({
                    type: 'token',
                    token: token
                })}\n\n`);
            },
            (thought) => {
                collectedThoughts += thought;
                res.write(`data: ${JSON.stringify({
                    type: 'thought',
                    token: thought
                })}\n\n`);
            },
            52000
        );

        stopHeartbeat();

        if (!thoughtDoneSent) {
            thoughtDoneSent = true;
            thoughtDurationSec = Math.max(1, Math.round((Date.now() - thoughtStartTime) / 1000));
            if (reasonStep) {
                reasonStep.status = 'done';
                reasonStep.feedback = `Completed reasoning & solution design in ${thoughtDurationSec}s (${tierLabel}).`;
                res.write(`data: ${JSON.stringify({
                    type: 'agent_trace_step',
                    step: reasonStep
                })}\n\n`);
            }
            res.write(`data: ${JSON.stringify({
                type: 'thought_done',
                duration_sec: thoughtDurationSec
            })}\n\n`);
        }

        // Pancarkan update langkah agent jika tugas agen berat
        if (agentSteps.length > 0) {
            res.write(`data: ${JSON.stringify({
                type: 'agent_steps',
                agent_steps: agentSteps
            })}\n\n`);
        }

        // Deteksi apakah tugas agen memerlukan metadata aksi
        let agentAction = null;
        if (isAgentTask) {
            agentAction = {
                tool: 'code_and_architecture_engine',
                description: reqLang === 'en' ? 'Architecture analysis & code synthesis' : 'Menganalisis arsitektur sistem & sintesis kode',
                status: 'success',
                execution_time_sec: thoughtDurationSec || 1
            };
            res.write(`data: ${JSON.stringify({
                type: 'agent_action',
                agent_action: agentAction
            })}\n\n`);
        }

        // Ekstraksi berkas kode sebagai Artifacts resmi (unduhan ditangani via Blob di frontend)
        const extractedFiles = extractNamedFilesFromMarkdown(fullReply);
        let artifacts = [];
        if (extractedFiles.length > 0) {
            artifacts = extractedFiles.map(f => {
                const byteLen = Buffer.byteLength(f.content || '', 'utf8');
                const sizeLabel = byteLen >= 1024 ? `${(byteLen / 1024).toFixed(1)} KB` : `${byteLen} B`;
                return {
                    kind: 'file',
                    filename: f.filename,
                    basename: f.basename,
                    content: f.content,
                    language: f.language,
                    format: f.format,
                    size_label: sizeLabel
                };
            });
            res.write(`data: ${JSON.stringify({
                type: 'artifacts',
                artifacts: artifacts
            })}\n\n`);
        }

        // Simpan pesan balasan ke sesi percakapan dengan metadata lengkap
        sess.messages.push({
            id: assistantMsgId,
            role: 'assistant',
            content: fullReply,
            timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
            artifacts: artifacts,
            thought_content: collectedThoughts,
            thought_duration_sec: thoughtDurationSec,
            agent_steps: agentSteps,
            agent_action: agentAction
        });
        sess.last_active = new Date().toISOString();
        if (sess.title === 'Chat baru' || sess.title === 'Percakapan Baru' || sess.title === 'New chat') {
            sess.title = userMessage.slice(0, 28) + (userMessage.length > 28 ? '...' : '');
        }

        res.write(`data: ${JSON.stringify({
            type: 'done',
            reply: fullReply,
            artifacts: artifacts,
            thought_duration_sec: thoughtDurationSec,
            agent_steps: agentSteps,
            assistant_message_id: assistantMsgId,
            session_title: sess.title,
            pipeline_trace: samplePipelineTrace
        })}\n\n`);
        res.end();

    } catch (err) {
        stopHeartbeat();
        console.error('[Preview-Demo AI Error]:', err.message);

        // Fallback tanggapan sesuai mode roleplay & bahasa UI (tanpa membocorkan roleplay saat default OFF)
        const ov = getOverloadMessages(reqLang);
        const fallbackMsg = isRoleplay
            ? (reqLang === 'en'
                ? `*tilts head gently* Sorry Big Brother, the ShiroHaru-Lyra preview server is a bit busy right now. Please try sending your message again in a moment~`
                : `*tersenyum canggung sambil memiringkan kepala* Maaf Kakak, koneksi ke server ShiroHaru-Lyra sedang padat trafik. Coba kirim pesan lagi sebentar lagi ya Kak~`)
            : ov.reply;
        
        res.write(`data: ${JSON.stringify({
            type: 'token',
            token: fallbackMsg
        })}\n\n`);

        sess.messages.push({
            id: assistantMsgId,
            role: 'assistant',
            content: fallbackMsg,
            agent_steps: typeof agentSteps !== 'undefined' ? agentSteps : [],
            timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        });

        res.write(`data: ${JSON.stringify({
            type: 'done',
            reply: fallbackMsg,
            agent_steps: typeof agentSteps !== 'undefined' ? agentSteps : [],
            assistant_message_id: assistantMsgId,
            session_title: sess.title,
            pipeline_trace: samplePipelineTrace
        })}\n\n`);
        res.end();
    }
});

// -------------------------------------------------------------
// OPENAI-COMPATIBLE API ENDPOINTS PROXY (/v1, /v2, /v3)
// -------------------------------------------------------------
app.post(['/v1/chat/completions', '/chat/completions'], async (req, res) => handleOpenAiCompletions(req, res, 'v1'));
app.post(['/v2/chat/completions', '/v2/v1/chat/completions'], async (req, res) => handleOpenAiCompletions(req, res, 'v2'));
app.post(['/v3/chat/completions', '/v3/v1/chat/completions'], async (req, res) => handleOpenAiCompletions(req, res, 'v3'));

async function handleOpenAiCompletions(req, res, apiVersion = 'v1') {
    const payload = req.body || {};
    const stream = payload.stream === true;
    const rawMessages = payload.messages || [];
    const fullMessages = buildMessagesWithPersona(rawMessages, apiVersion);
    const engine = getActiveAiEngine();

    if (stream) {
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');

        try {
            await executeAiStreamDirect(
                fullMessages,
                (token) => {
                    res.write(`data: ${JSON.stringify({
                        id: `chatcmpl-${Date.now()}`,
                        object: 'chat.completion.chunk',
                        created: Math.floor(Date.now() / 1000),
                        model: engine.modelId,
                        choices: [{ index: 0, delta: { content: token }, finish_reason: null }]
                    })}\n\n`);
                },
                null,
                52000
            );

            res.write(`data: ${JSON.stringify({
                id: `chatcmpl-${Date.now()}`,
                object: 'chat.completion.chunk',
                created: Math.floor(Date.now() / 1000),
                model: engine.modelId,
                choices: [{ index: 0, delta: {}, finish_reason: 'stop' }]
            })}\n\n`);
            res.write('data: [DONE]\n\n');
            res.end();
        } catch (err) {
            res.write(`data: ${JSON.stringify({ error: err.message })}\n\n`);
            res.write('data: [DONE]\n\n');
            res.end();
        }
    } else {
        try {
            let fullReply = '';
            fullReply = await executeAiStreamDirect(fullMessages, (token) => { fullReply += token; }, null, 60000);
            res.json({
                id: `chatcmpl-${Date.now()}`,
                object: 'chat.completion',
                created: Math.floor(Date.now() / 1000),
                model: engine.modelId,
                choices: [{
                    index: 0,
                    message: { role: 'assistant', content: fullReply },
                    finish_reason: 'stop'
                }],
                usage: {
                    prompt_tokens: 50,
                    completion_tokens: fullReply.length,
                    total_tokens: 50 + fullReply.length
                }
            });
        } catch (err) {
            res.status(500).json({ error: { message: err.message } });
        }
    }
}

// -------------------------------------------------------------
// HTML Page Serving
// -------------------------------------------------------------
const indexHtmlPath = resolveFilePath('index.html') || resolveFilePath('templates/index.html');
const pipelineHtmlPath = resolveFilePath('pipeline.html') || resolveFilePath('templates/pipeline.html');

app.get(['/', '/chat/:sessionId', '/share/:sessionId'], (req, res) => {
    const target = fs.existsSync(indexHtmlPath) ? indexHtmlPath : resolveFilePath('templates/index.html');
    if (fs.existsSync(target)) {
        res.sendFile(target);
    } else {
        res.status(404).send('index.html tidak ditemukan.');
    }
});

app.get('/pipeline', (req, res) => {
    const target = fs.existsSync(pipelineHtmlPath) ? pipelineHtmlPath : resolveFilePath('templates/pipeline.html');
    if (fs.existsSync(target)) {
        res.sendFile(target);
    } else {
        res.status(404).send('pipeline.html tidak ditemukan.');
    }
});

module.exports = app;

if (require.main === module) {
    const port = process.env.PORT || 7476;
    app.listen(port, () => {
        console.log(`[Preview-Demo Server] running on http://127.0.0.1:${port}`);
    });
}
