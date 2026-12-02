const express = require('express');
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const { createStore, DEFAULT_MODEL_DISPLAY } = require('./store');
const {
    fetchGeminiModels,
    testProviderConnection,
    getActiveProviderConfig,
    callLLMChat,
} = require('./llmProviders');
const {
    checkIsOsAdmin,
    indexProjectItems,
    buildProjectOverview,
    resolveAtMentionsContext,
    listAllSkills,
    resolveSkillsContext,
    classifyToolRisk,
    executeLocalTool,
} = require('./pcTools');

function initSse(res) {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof res.flushHeaders === 'function') res.flushHeaders();
}

function sendSse(res, payload) {
    if (res.writableEnded) return;
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

function extractFirstJsonObject(text) {
    const cleaned = String(text || '').trim();
    const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
    const candidate = fenceMatch ? fenceMatch[1].trim() : cleaned;
    const start = candidate.indexOf('{');
    if (start === -1) return null;
    let depth = 0;
    let inStr = false;
    let escaped = false;
    for (let i = start; i < candidate.length; i++) {
        const ch = candidate[i];
        if (escaped) { escaped = false; continue; }
        if (ch === '\\') { escaped = true; continue; }
        if (ch === '"') { inStr = !inStr; continue; }
        if (inStr) continue;
        if (ch === '{') depth++;
        else if (ch === '}') {
            depth--;
            if (depth === 0) {
                try {
                    return JSON.parse(candidate.slice(start, i + 1));
                } catch (_) {
                    return null;
                }
            }
        }
    }
    return null;
}

function isAgentTaskRequest(message, mentions = [], skills = []) {
    const txt = String(message || '').toLowerCase();
    if (Array.isArray(mentions) && mentions.length > 0) return true;
    if (Array.isArray(skills) && skills.some(s => ['plan', 'admin', 'project'].includes(String(s).toLowerCase()))) return true;
    if (/\/(plan|admin|project)\b/.test(txt)) return true;
    if (/@[A-Za-z0-9_.\-\/\\]+/.test(txt)) return true;
    const keywords = [
        'buatkan', 'buat file', 'tulis file', 'edit file', 'ubah kode', 'perbaiki',
        'fix bug', 'debug', 'jalankan', 'eksekusi', 'powershell', 'terminal', 'cmd',
        'install', 'npm ', 'pip ', 'python ', 'node ', 'git ', 'cek folder', 'baca project',
        'analisis project', 'refactor', 'build', 'compile', 'hapus file', 'buat folder',
        'administrat', 'run_command', 'create file', 'write file', 'modify ', 'test ',
    ];
    return keywords.some(k => txt.includes(k));
}

function createAgentBackend({
    templatesDir,
    staticDir,
    profileDir,
    userDataDir,
    safeStorage = null,
    onOpenExternal = null,
}) {
    const app = express();
    const store = createStore({ userDataDir, safeStorage });
    const pendingTasks = new Map();

    app.use(express.json({ limit: '25mb' }));
    app.use(express.urlencoded({ extended: true, limit: '25mb' }));

    if (staticDir && fs.existsSync(staticDir)) {
        app.use('/static', express.static(staticDir));
    }

    app.get('/', (req, res) => {
        const indexPath = path.join(templatesDir, 'index.html');
        if (!fs.existsSync(indexPath)) {
            return res.status(404).send('templates/index.html tidak ditemukan');
        }
        res.sendFile(indexPath);
    });

    // --- Core Compatibility Routes ---
    app.get('/api/health', (req, res) => {
        const activeProv = getActiveProviderConfig(store);
        res.json({
            status: 'ok',
            model_loaded: true,
            model_name: DEFAULT_MODEL_DISPLAY,
            model_display_name: DEFAULT_MODEL_DISPLAY,
            is_lyra_active: true,
            lyra_tier: 'ultra_high',
            busy: false,
            active_provider: activeProv ? activeProv.id : null,
            active_context_window: 1000000,
            is_colab: false,
            timestamp: new Date().toISOString(),
        });
    });

    function readProfileFile(type) {
        const customFile = path.join(store.baseDir, 'profile', `${type}.json`);
        if (fs.existsSync(customFile)) {
            try { return JSON.parse(fs.readFileSync(customFile, 'utf8')); } catch (_) {}
        }
        const bundledFile = profileDir ? path.join(profileDir, `${type}.json`) : '';
        if (bundledFile && fs.existsSync(bundledFile)) {
            try { return JSON.parse(fs.readFileSync(bundledFile, 'utf8')); } catch (_) {}
        }
        return type === 'ai'
            ? { name: 'ShiroHaru', description: 'ShiroHaru Autonomous AI Agent' }
            : { name: 'User', description: '' };
    }

    app.get('/api/profile', (req, res) => {
        res.json({
            user: readProfileFile('user'),
            ai: readProfileFile('ai'),
        });
    });

    app.post('/api/profile/upload', (req, res) => {
        const body = req.body || {};
        const profileType = body.type === 'ai' ? 'ai' : 'user';
        const existing = readProfileFile(profileType);
        const updated = {
            name: body.name || existing.name || 'User',
            description: body.description !== undefined ? body.description : (existing.description || ''),
            image: body.image || existing.image || null,
            image_mime: body.image_mime || existing.image_mime || 'image/png',
        };
        const outDir = path.join(store.baseDir, 'profile');
        fs.mkdirSync(outDir, { recursive: true });
        fs.writeFileSync(path.join(outDir, `${profileType}.json`), JSON.stringify(updated, null, 2), 'utf8');
        res.json({ success: true, profile: updated });
    });

    app.get('/api/models', (req, res) => {
        res.json({
            current_model: DEFAULT_MODEL_DISPLAY,
            current_model_display_name: DEFAULT_MODEL_DISPLAY,
            is_lyra_active: true,
            lyra_tier: 'ultra_high',
            lyra_tiers: [
                { id: 'low', label: 'ShiroHaru-Lyra Low', tokens: 190000 },
                { id: 'medium', label: 'ShiroHaru-Lyra Medium', tokens: 262144 },
                { id: 'high', label: 'ShiroHaru-Lyra High', tokens: 500000 },
                { id: 'extra_high', label: 'ShiroHaru-Lyra Extra High', tokens: 700000 },
                { id: 'ultra_high', label: 'ShiroHaru-Lyra Ultra High', tokens: 1000000 },
            ],
            auto_detect: true,
            available_models: [DEFAULT_MODEL_DISPLAY],
            model_info: {},
            active_context_window: 1000000,
            is_colab: false,
        });
    });

    app.post(['/api/models/context-tier', '/v1/models/context-tier'], (req, res) => {
        const tier = (req.body && (req.body.tier || req.body.lyra_tier)) || 'ultra_high';
        res.json({
            success: true,
            display_name: DEFAULT_MODEL_DISPLAY,
            is_lyra_active: true,
            lyra_tier: tier,
            active_context_window: 1000000,
            reloaded: false,
            message: `Context tier ${tier} aktif.`,
        });
    });

    app.post('/api/models/switch', (req, res) => {
        res.json({
            success: true,
            display_name: DEFAULT_MODEL_DISPLAY,
            is_lyra_active: true,
            lyra_tier: 'ultra_high',
            active_context_window: 1000000,
            reloaded: false,
        });
    });

    app.all(['/api/moe', '/api/moe/settings', '/v1/moe'], (req, res) => {
        res.json({
            success: true,
            mode: (req.body && req.body.mode) || 'auto',
            active_expert: 'primary',
            vision_expert_path: null,
        });
    });

    app.get('/api/key', (req, res) => {
        const key = store.getLocalApiKey();
        const hostUrl = `${req.protocol}://${req.get('host')}`;
        res.json({
            api_key: key,
            openai_base_url: `${hostUrl}/v1`,
            chat_completions_url: `${hostUrl}/v1/chat/completions`,
            direct_chat_url: `${hostUrl}/api/chat`,
            endpoints: {
                v1: { name: 'ShiroHaru Primary API', base_url: `${hostUrl}/v1`, chat_completions: `${hostUrl}/v1/chat/completions` },
                v2: { name: 'ShiroHaru Secondary API', base_url: `${hostUrl}/v2`, chat_completions: `${hostUrl}/v2/chat/completions` },
                v3: { name: 'ShiroHaru Custom API', base_url: `${hostUrl}/v3`, chat_completions: `${hostUrl}/v3/chat/completions` },
            },
        });
    });

    app.post('/api/key/regenerate', (req, res) => {
        const key = store.regenerateLocalApiKey();
        res.json({ success: true, api_key: key });
    });

    app.get(['/api/memory-count', '/api/memories'], (req, res) => {
        res.json({ count: 0, facts: [], memories: [] });
    });

    app.get('/api/settings/privacy', (req, res) => {
        const priv = store.getPrivacySettings();
        res.json({
            ...priv,
            learned_patterns_count: 0,
            archived_training_count: 0,
        });
    });

    app.post('/api/settings/privacy', (req, res) => {
        const priv = store.savePrivacySettings(req.body || {});
        res.json({ success: true, ...priv });
    });

    app.get('/api/history', (req, res) => {
        const sState = store.loadSessionsState();
        const messages = store.getSessionMessages(sState.active_session_id);
        const priv = store.getPrivacySettings();
        const auth = store.getAuthSession();
        res.json({
            history: messages,
            count: messages.length,
            active_session_id: sState.active_session_id,
            metadata: {},
            user_profile: { name: auth.account ? auth.account.name : 'User' },
            agent_persona: { name: DEFAULT_MODEL_DISPLAY },
            ...priv,
        });
    });

    // --- Sessions Routes ---
    app.get('/api/sessions', (req, res) => {
        const sState = store.loadSessionsState();
        const messages = store.getSessionMessages(sState.active_session_id);
        res.json({
            sessions: sState.sessions,
            running_sessions: [],
            active_session_id: sState.active_session_id,
            messages,
        });
    });

    app.post('/api/sessions/new', (req, res) => {
        const title = req.body && req.body.title;
        const created = store.createSession(title);
        res.json({
            success: true,
            session_id: created.session.id,
            sessions: created.state.sessions,
            running_sessions: [],
            active_session_id: created.session.id,
            messages: [],
        });
    });

    app.post('/api/sessions/switch', (req, res) => {
        const sessionId = req.body && req.body.session_id;
        const found = store.switchSession(sessionId);
        if (!found) return res.status(404).json({ error: 'Sesi tidak ditemukan' });
        const sState = store.loadSessionsState();
        res.json({
            success: true,
            active_session_id: sessionId,
            messages: store.getSessionMessages(sessionId),
            sessions: sState.sessions,
            running_sessions: [],
        });
    });

    app.get('/api/sessions/:id', (req, res) => {
        const sState = store.loadSessionsState();
        const found = sState.sessions.find(s => s.id === req.params.id);
        if (!found) return res.status(404).json({ found: false, error: 'Sesi tidak ditemukan' });
        res.json({
            found: true,
            session: { ...found, is_running: false },
            messages: store.getSessionMessages(req.params.id),
        });
    });

    app.delete('/api/sessions/:id', (req, res) => {
        const sState = store.deleteSession(req.params.id);
        res.json({
            success: true,
            active_session_id: sState.active_session_id,
            messages: store.getSessionMessages(sState.active_session_id),
            sessions: sState.sessions,
            running_sessions: [],
        });
    });

    app.post('/api/sessions/delete', (req, res) => {
        const id = req.body && req.body.session_id;
        const sState = store.deleteSession(id);
        res.json({
            success: true,
            active_session_id: sState.active_session_id,
            messages: store.getSessionMessages(sState.active_session_id),
            sessions: sState.sessions,
            running_sessions: [],
        });
    });

    app.post('/api/sessions/:id/rename', (req, res) => {
        const title = (req.body && req.body.title) || '';
        const sState = store.renameSession(req.params.id, title);
        res.json({ success: true, session_id: req.params.id, title, sessions: sState.sessions });
    });

    app.post('/api/sessions/rename', (req, res) => {
        const id = req.body && req.body.session_id;
        const title = (req.body && req.body.title) || '';
        const sState = store.renameSession(id, title);
        res.json({ success: true, session_id: id, title, sessions: sState.sessions });
    });

    app.post('/api/sessions/:id/pin', (req, res) => {
        const pinned = req.body ? req.body.pinned : undefined;
        const sState = store.pinSession(req.params.id, pinned);
        const found = sState.sessions.find(s => s.id === req.params.id);
        res.json({ success: true, session_id: req.params.id, pinned: Boolean(found && found.pinned), sessions: sState.sessions });
    });

    app.post('/api/sessions/pin', (req, res) => {
        const id = req.body && req.body.session_id;
        const pinned = req.body ? req.body.pinned : undefined;
        const sState = store.pinSession(id, pinned);
        const found = sState.sessions.find(s => s.id === id);
        res.json({ success: true, session_id: id, pinned: Boolean(found && found.pinned), sessions: sState.sessions });
    });

    // --- Google OAuth 2.0 PKCE Loopback & Account Sync ---
    app.get('/api/auth/session', (req, res) => {
        res.json(store.getAuthSession());
    });

    app.post('/api/auth/config', (req, res) => {
        const body = req.body || {};
        res.json({
            success: true,
            ...store.saveOAuthConfig({
                google_client_id: body.google_client_id,
                google_client_secret: body.google_client_secret,
            }),
        });
    });

    app.post('/api/auth/profile', (req, res) => {
        const body = req.body || {};
        const name = String(body.name || '').trim();
        const email = String(body.email || '').trim();
        if (!name && !email) {
            return res.status(400).json({ success: false, error: 'Nama atau email wajib diisi.' });
        }
        const rawId = email || name;
        const id = crypto.createHash('sha256').update(rawId.toLowerCase()).digest('hex').slice(0, 16);
        const sess = store.setActiveAccount({
            id,
            name: name || email,
            email: email || `${name.toLowerCase().replace(/\s+/g, '.')}@shiroharu.local`,
            picture: '',
            provider: 'google_profile',
        });
        res.json({ success: true, ...sess });
    });

    app.post('/api/auth/logout', (req, res) => {
        res.json({ success: true, ...store.clearActiveAccount() });
    });

    app.post('/api/auth/google/start', async (req, res) => {
        const oauth = store.getOAuthCredentials();
        if (!oauth.client_id) {
            return res.json({
                success: false,
                needs_client_id: true,
                message: 'Masukkan Google OAuth Client ID di Pengaturan -> Account & Sync atau gunakan Quick Account Profile.',
            });
        }

        const verifier = crypto.randomBytes(32).toString('base64url');
        const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
        const oauthState = crypto.randomBytes(16).toString('hex');

        try {
            const server = http.createServer(async (cbReq, cbRes) => {
                try {
                    const reqUrl = new URL(cbReq.url, 'http://127.0.0.1');
                    if (reqUrl.pathname !== '/oauth2callback') {
                        cbRes.writeHead(404); cbRes.end(); return;
                    }
                    const code = reqUrl.searchParams.get('code');
                    const returnedState = reqUrl.searchParams.get('state');
                    if (!code || returnedState !== oauthState) {
                        cbRes.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
                        cbRes.end('<body style="background:#0f1012;color:#e4e6eb;font-family:sans-serif;padding:40px;"><h2>Login Google dibatalkan atau state tidak cocok.</h2></body>');
                        server.close();
                        return;
                    }

                    const addr = server.address();
                    const redirectUri = `http://127.0.0.1:${addr.port}/oauth2callback`;
                    const tokenParams = new URLSearchParams({
                        client_id: oauth.client_id,
                        code,
                        code_verifier: verifier,
                        grant_type: 'authorization_code',
                        redirect_uri: redirectUri,
                    });
                    if (oauth.client_secret) tokenParams.set('client_secret', oauth.client_secret);

                    const tokenResp = await fetch('https://oauth2.googleapis.com/token', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                        body: tokenParams.toString(),
                    });
                    const tokenJson = await tokenResp.json();
                    if (!tokenResp.ok || !tokenJson.access_token) {
                        cbRes.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' });
                        cbRes.end(`<body style="background:#0f1012;color:#e4e6eb;font-family:sans-serif;padding:40px;"><h2>Gagal menukar token Google OAuth</h2><p>${String(tokenJson.error_description || tokenJson.error || '')}</p></body>`);
                        server.close();
                        return;
                    }

                    const uiResp = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
                        headers: { Authorization: `Bearer ${tokenJson.access_token}` },
                    });
                    const profile = await uiResp.json();
                    const accId = String(profile.sub || profile.email || crypto.randomBytes(6).toString('hex')).replace(/[^a-zA-Z0-9_-]/g, '_');
                    store.setActiveAccount({
                        id: accId,
                        name: profile.name || profile.email || 'Google User',
                        email: profile.email || '',
                        picture: profile.picture || '',
                        provider: 'google',
                    });

                    cbRes.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
                    cbRes.end(
                        '<html><body style="background:#0f1012;color:#e4e6eb;font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;">' +
                        '<div style="border:1px solid #2a2c32;background:#17181c;border-radius:12px;padding:28px 32px;max-width:420px;text-align:center;">' +
                        '<h2 style="margin:0 0 8px;font-size:18px;">Login Google Berhasil</h2>' +
                        '<p style="margin:0;color:#9aa0a6;font-size:14px;">Akun Anda telah tersambung ke ShiroHaru Desktop. Silakan tutup tab ini dan kembali ke aplikasi.</p>' +
                        '</div></body></html>'
                    );
                    server.close();
                } catch (_) {
                    try { cbRes.writeHead(500); cbRes.end(); } catch (__) {}
                    server.close();
                }
            });

            await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
            const port = server.address().port;
            setTimeout(() => { try { server.close(); } catch (_) {} }, 180000);

            const redirectUri = `http://127.0.0.1:${port}/oauth2callback`;
            const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
            authUrl.searchParams.set('client_id', oauth.client_id);
            authUrl.searchParams.set('redirect_uri', redirectUri);
            authUrl.searchParams.set('response_type', 'code');
            authUrl.searchParams.set('scope', 'openid email profile');
            authUrl.searchParams.set('code_challenge', challenge);
            authUrl.searchParams.set('code_challenge_method', 'S256');
            authUrl.searchParams.set('state', oauthState);
            authUrl.searchParams.set('prompt', 'select_account');

            if (req.body && req.body.open_browser !== false && typeof onOpenExternal === 'function') {
                onOpenExternal(authUrl.toString());
            }
            res.json({ success: true, auth_url: authUrl.toString(), redirect_uri: redirectUri });
        } catch (err) {
            res.status(500).json({ success: false, error: err.message });
        }
    });

    // --- Providers (Sandbase AI, Google AI Studio, ShiroHaru-KEY) ---
    app.get('/api/providers', (req, res) => {
        res.json(store.getPublicProviders());
    });

    app.post('/api/providers', (req, res) => {
        const saved = store.saveProviders(req.body || {});
        res.json({ success: true, ...saved });
    });

    app.post('/api/providers/test', async (req, res) => {
        const body = req.body || {};
        const prov = String(body.provider || '').trim();
        if (!['sandbase', 'google_studio', 'shiroharu_key'].includes(prov)) {
            return res.status(400).json({ success: false, error: 'Provider tidak dikenal.' });
        }
        const result = await testProviderConnection(store, prov, body.config);
        res.json(result);
    });

    app.all('/api/providers/gemini-models', async (req, res) => {
        const keyFromReq = (req.body && req.body.api_key) || req.query.api_key || '';
        const stored = store.getProvidersRaw().google_studio.api_key;
        const models = await fetchGeminiModels(keyFromReq || stored);
        res.json({ success: true, models });
    });

    // --- Multi-Project Manager, @ Workspace Index & / Global Skills ---
    app.get('/api/projects', (req, res) => {
        res.json(store.loadProjects());
    });

    app.post('/api/projects/add', (req, res) => {
        try {
            const result = store.addOrActivateProject(req.body?.path || '', req.body?.name);
            store.saveAgentSettings({ workspace_root: result.active_project.path });
            res.json({ success: true, ...result });
        } catch (err) {
            res.status(400).json({ success: false, error: err.message });
        }
    });

    app.post('/api/projects/switch', (req, res) => {
        try {
            const result = store.switchProject(req.body?.project_id || '');
            store.saveAgentSettings({ workspace_root: result.active_project.path });
            res.json({ success: true, ...result });
        } catch (err) {
            res.status(400).json({ success: false, error: err.message });
        }
    });

    app.delete('/api/projects/:id', (req, res) => {
        const result = store.removeProject(req.params.id);
        store.saveAgentSettings({ workspace_root: store.getActiveProjectRoot() });
        res.json({ success: true, ...result });
    });

    app.get('/api/workspace/index', (req, res) => {
        const ws = store.getActiveProjectRoot();
        const q = String(req.query.q || '');
        const limit = parseInt(req.query.limit || '40', 10) || 40;
        res.json({ workspace_root: ws, items: indexProjectItems(ws, q, limit) });
    });

    app.get('/api/skills', (req, res) => {
        const ws = store.getActiveProjectRoot();
        const q = String(req.query.q || '');
        res.json({ skills: listAllSkills(ws, q) });
    });

    // --- Agent Settings ---
    app.get('/api/agent/settings', (req, res) => {
        const s = store.getAgentSettings();
        res.json({
            ...s,
            is_local_pc: true,
            is_os_admin: checkIsOsAdmin(),
            os_name: 'Windows',
            effective_enabled: s.enabled,
            effective_workspace: s.workspace_root,
        });
    });

    app.post('/api/agent/settings', (req, res) => {
        const s = store.saveAgentSettings(req.body || {});
        res.json({
            success: true,
            ...s,
            is_local_pc: true,
            is_os_admin: checkIsOsAdmin(),
            os_name: 'Windows',
            effective_enabled: s.enabled,
            effective_workspace: s.workspace_root,
        });
    });

    // --- Autonomous Plan -> Execute -> Observe -> Auto-Fix -> Verify Runner ---
    async function runAutonomousLoop({ res, taskState }) {
        const settings = store.getAgentSettings();
        const maxSteps = settings.max_steps || 30;
        let lastToolFailed = false;

        const systemPrompt = [
            `Kamu adalah ShiroHaru-Lyra-Agent, Autonomous AI Software & Windows System Engineer.`,
            `Workspace aktif saat ini: ${taskState.workspace}`,
            `Hak OS Windows Administrator proses ini: ${checkIsOsAdmin() ? 'Elevated' : 'Standard User (UAC tersedia lewat run_admin_command)'}.`,
            `ATURAN EKSEKUSI:`,
            `1. Kamu HARUS bekerja otonom sampai tugas benar-benar selesai dan terverifikasi.`,
            `2. Kamu HANYA boleh menjawab dengan 1 objek JSON valid per langkah (tanpa teks tambahan di luar JSON).`,
            `3. Skema JSON yang valid:`,
            `   - Perbarui rencana kerja: {"action":"update_plan","thought":"...","plan":{"goal":"...","steps":["langkah 1","langkah 2"]}}`,
            `   - Panggil tool: {"action":"tool","thought":"...","tool":"NAMA_TOOL","args":{...}}`,
            `   - Selesai: {"action":"finish","thought":"...","summary":"Ringkasan akhir untuk pengguna dalam Markdown yang jelas"}`,
            `4. Tool yang tersedia:`,
            `   - list_dir: {"path":"."}`,
            `   - search_files: {"pattern":"nama_file","path":"."}`,
            `   - read_file: {"path":"relatif/atau/absolut","start_line":1,"end_line":250}`,
            `   - write_file: {"path":"...","content":"..."}`,
            `   - edit_file: {"path":"...","target":"exact text","replacement":"new text"}`,
            `   - delete_file: {"path":"..."}`,
            `   - run_command: {"command":"perintah powershell","cwd":"."}`,
            `   - run_admin_command: {"command":"perintah powershell elevated UAC","cwd":"."}`,
            `5. WAJIB SELF-FIX: Jika hasil tool sebelumnya gagal/error, JANGAN pilih finish. Diagnosis penyebabnya, perbaiki kode/perintah, lalu jalankan ulang tes/verifikasi hingga berhasil.`,
        ].join('\n');

        while (taskState.stepCount < maxSteps) {
            if (taskState.sessionAutoAll === undefined) {
                taskState.sessionAutoAll = (settings.approval_mode === 'auto_all');
            }
            const messagesForLLM = [
                { role: 'system', content: systemPrompt },
                ...taskState.agentMessages,
            ];
            if (lastToolFailed) {
                messagesForLLM.push({
                    role: 'system',
                    content: 'PERINGATAN VERIFIKASI: Langkah eksekusi terakhir GAGAL (ok=false). Kamu DILARANG memilih action "finish" sekarang. Perbaiki bug/error atau jalankan ulang verifikasi sampai berhasil.',
                });
            }

            let rawReply = '';
            try {
                rawReply = await callLLMChat({ store, messages: messagesForLLM, maxTokens: 4096, temperature: 0.15 });
            } catch (err) {
                sendSse(res, { type: 'error', error: err.message });
                sendSse(res, { type: 'done', status: 'error', reply: `Error menjalankan Agent: ${err.message}`, plan: taskState.plan });
                return;
            }

            const parsed = extractFirstJsonObject(rawReply);
            if (!parsed || !parsed.action) {
                // Model returned plain text summary directly
                taskState.finalReply = rawReply;
                sendSse(res, { type: 'token', token: rawReply });
                sendSse(res, { type: 'done', status: 'completed', reply: rawReply, plan: taskState.plan });
                return;
            }

            taskState.agentMessages.push({ role: 'assistant', content: rawReply });

            if (parsed.action === 'update_plan') {
                if (parsed.plan) taskState.plan = parsed.plan;
                sendSse(res, { type: 'agent_plan', task_id: taskState.taskId, plan: taskState.plan });
                sendSse(res, {
                    type: 'agent_trace_step',
                    step_id: `plan-${taskState.stepCount}`,
                    title: 'Menyusun Rencana Eksekusi',
                    subtitle: taskState.plan?.goal || 'Mengevaluasi langkah kerja',
                    status: 'done',
                });
                taskState.agentMessages.push({ role: 'user', content: 'Rencana dicatat. Lanjutkan langsung ke eksekusi tool langkah pertama.' });
                continue;
            }

            if (parsed.action === 'finish') {
                if (lastToolFailed && taskState.selfFixRetries < 3) {
                    taskState.selfFixRetries++;
                    taskState.agentMessages.push({
                        role: 'user',
                        content: 'Ditolak sistem: perintah sebelumnya masih gagal. Silakan perbaiki terlebih dahulu sebelum finish.',
                    });
                    continue;
                }
                const summary = parsed.summary || 'Semua langkah telah selesai dieksekusi.';
                taskState.finalReply = summary;
                sendSse(res, { type: 'thought_done' });
                sendSse(res, { type: 'token', token: summary });
                sendSse(res, { type: 'done', status: 'completed', reply: summary, plan: taskState.plan });
                return;
            }

            if (parsed.action === 'tool') {
                const toolName = String(parsed.tool || '');
                const args = parsed.args || {};
                const riskInfo = classifyToolRisk(toolName, args);

                const needsAsk = (() => {
                    if (riskInfo.risk === 'read') return false;
                    if (riskInfo.risk === 'admin') return !(settings.allow_admin && taskState.sessionAutoAdmin);
                    if (taskState.sessionAutoAll) return false;
                    if (settings.approval_mode === 'auto_all') return false;
                    if (settings.approval_mode === 'auto_safe' && riskInfo.risk === 'write') return false;
                    return true;
                })();

                if (needsAsk) {
                    taskState.pendingTool = { tool: toolName, args, risk: riskInfo.risk, reason: riskInfo.reason };
                    pendingTasks.set(taskState.taskId, taskState);
                    sendSse(res, {
                        type: 'approval_required',
                        task_id: taskState.taskId,
                        plan: taskState.plan,
                        pending_action: {
                            tool: toolName,
                            args,
                            risk: riskInfo.risk,
                            reason: riskInfo.reason,
                        },
                    });
                    return;
                }

                taskState.stepCount++;
                sendSse(res, {
                    type: 'agent_trace_step',
                    step_id: `exec-${taskState.stepCount}`,
                    title: `Menjalankan ${toolName}`,
                    subtitle: riskInfo.reason,
                    status: 'running',
                });

                const toolRes = executeLocalTool(toolName, args, taskState.workspace);
                lastToolFailed = !toolRes.ok;

                sendSse(res, {
                    type: 'agent_trace_step',
                    step_id: `exec-${taskState.stepCount}`,
                    title: `Menjalankan ${toolName}`,
                    subtitle: toolRes.ok ? 'Selesai' : `Gagal (memicu auto-fix): ${toolRes.output.slice(0, 80)}`,
                    status: toolRes.ok ? 'done' : 'error',
                });

                sendSse(res, {
                    type: 'agent_step',
                    task_id: taskState.taskId,
                    plan: taskState.plan,
                    step_index: taskState.stepCount,
                    tool: toolName,
                    args,
                    risk: riskInfo.risk,
                    status: toolRes.ok ? 'done' : 'error',
                    output: toolRes.output,
                });

                taskState.agentMessages.push({
                    role: 'user',
                    content: `Hasil Tool ${toolName} (ok=${toolRes.ok}):\n${toolRes.output}`,
                });
                continue;
            }
        }

        const capMsg = 'Batas maksimum langkah otonom tercapai. Gunakan lanjutkan jika masih ada pekerjaan tersisa.';
        taskState.finalReply = capMsg;
        sendSse(res, { type: 'token', token: capMsg });
        sendSse(res, { type: 'done', status: 'completed', reply: capMsg, plan: taskState.plan });
    }

    app.post('/api/agent/approve', async (req, res) => {
        const { task_id, decision } = req.body || {};
        const taskState = pendingTasks.get(task_id);
        if (!taskState || !taskState.pendingTool) {
            return res.status(404).json({ error: 'Task persetujuan tidak ditemukan atau sudah kedaluwarsa.' });
        }

        initSse(res);
        const pending = taskState.pendingTool;
        taskState.pendingTool = null;

        if (decision === 'reject') {
            pendingTasks.delete(task_id);
            const msg = `Aksi \`${pending.tool}\` dibatalkan oleh pengguna.`;
            sendSse(res, { type: 'token', token: msg });
            sendSse(res, { type: 'done', status: 'rejected', reply: msg, plan: taskState.plan });
            res.end();
            return;
        }

        if (decision === 'approve_all') taskState.sessionAutoAll = true;
        if (decision === 'approve_admin') taskState.sessionAutoAdmin = true;

        taskState.stepCount++;
        const toolRes = executeLocalTool(pending.tool, pending.args, taskState.workspace);
        sendSse(res, {
            type: 'agent_step',
            task_id: taskState.taskId,
            plan: taskState.plan,
            step_index: taskState.stepCount,
            tool: pending.tool,
            args: pending.args,
            risk: pending.risk,
            status: toolRes.ok ? 'done' : 'error',
            output: toolRes.output,
        });
        taskState.agentMessages.push({
            role: 'user',
            content: `Pengguna menyetujui (${decision}). Hasil Tool ${pending.tool} (ok=${toolRes.ok}):\n${toolRes.output}`,
        });

        await runAutonomousLoop({ res, taskState });

        if (taskState.finalReply) {
            const history = store.getSessionMessages(taskState.sessionId);
            history.push({ id: 'msg-' + Date.now(), role: 'assistant', content: taskState.finalReply, timestamp: new Date().toISOString() });
            store.saveSessionMessages(taskState.sessionId, history);
        }
        res.end();
    });

    app.post('/api/chat', async (req, res) => {
        const body = req.body || {};
        const message = String(body.message || '').trim();
        const mentions = Array.isArray(body.mentions) ? body.mentions : [];
        const skills = Array.isArray(body.skills) ? body.skills : [];

        const sState = store.loadSessionsState();
        const sessionId = body.session_id || sState.active_session_id;
        const history = store.getSessionMessages(sessionId);

        initSse(res);
        sendSse(res, { type: 'init', session_id: sessionId });

        // Handle quick security commands (/turbo, /default)
        if (/^\/turbo\b/i.test(message)) {
            store.saveAgentSettings({ approval_mode: 'auto_all' });
            const reply = 'Mode keamanan **Turbo (`auto_all`)** diaktifkan. Agent sekarang merencanakan, mengeksekusi, dan memperbaiki error secara otonom penuh.';
            history.push({ id: 'u-' + Date.now(), role: 'user', content: message });
            history.push({ id: 'a-' + Date.now(), role: 'assistant', content: reply });
            store.saveSessionMessages(sessionId, history);
            sendSse(res, { type: 'token', token: reply });
            sendSse(res, { type: 'done', reply, session_id: sessionId });
            res.end();
            return;
        }
        if (/^\/default\b/i.test(message)) {
            store.saveAgentSettings({ approval_mode: 'ask' });
            const reply = 'Mode keamanan **Default (`ask`)** diaktifkan. Agent akan meminta konfirmasi sebelum mengubah berkas atau mengeksekusi perintah sistem.';
            history.push({ id: 'u-' + Date.now(), role: 'user', content: message });
            history.push({ id: 'a-' + Date.now(), role: 'assistant', content: reply });
            store.saveSessionMessages(sessionId, history);
            sendSse(res, { type: 'token', token: reply });
            sendSse(res, { type: 'done', reply, session_id: sessionId });
            res.end();
            return;
        }

        const userMsgObj = {
            id: 'u-' + Date.now(),
            role: 'user',
            content: message,
            timestamp: new Date().toISOString(),
        };
        history.push(userMsgObj);
        store.saveSessionMessages(sessionId, history);

        const workspace = store.getActiveProjectRoot();
        const agentSettings = store.getAgentSettings();

        sendSse(res, {
            type: 'agent_trace_step',
            step_id: 'ctx-read',
            title: 'Memuat Konteks Project & Skills',
            subtitle: `Workspace: ${path.basename(workspace)}`,
            status: 'running',
        });

        const mentionCtx = resolveAtMentionsContext(workspace, mentions, message);
        const skillCtx = resolveSkillsContext(workspace, skills, message);
        let extraContext = '';
        if (mentionCtx) extraContext += `\n\n[REFERENSI KONTEKS @]\n${mentionCtx}`;
        if (skillCtx) extraContext += `\n\n[INSTRUKSI SKILL AKTIF /]\n${skillCtx}`;

        sendSse(res, {
            type: 'agent_trace_step',
            step_id: 'ctx-read',
            title: 'Memuat Konteks Project & Skills',
            subtitle: 'Konteks siap',
            status: 'done',
        });

        const shouldRunAgent = agentSettings.enabled && isAgentTaskRequest(message, mentions, skills);

        if (shouldRunAgent) {
            const taskId = 'task-' + crypto.randomBytes(5).toString('hex');
            const initialUserContent = message + (extraContext ? `\n\n${extraContext}` : `\n\n[PROJECT OVERVIEW]\n${buildProjectOverview(workspace, 4000)}`);
            const taskState = {
                taskId,
                sessionId,
                workspace,
                stepCount: 0,
                selfFixRetries: 0,
                sessionAutoAll: agentSettings.approval_mode === 'auto_all',
                sessionAutoAdmin: Boolean(agentSettings.allow_admin),
                plan: { goal: message.slice(0, 120), steps: ['Inspeksi & Analisis', 'Eksekusi Perubahan', 'Verifikasi Hasil'] },
                agentMessages: [
                    ...history.slice(-8, -1).map(m => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content || '') })),
                    { role: 'user', content: initialUserContent },
                ],
                pendingTool: null,
                finalReply: '',
            };

            sendSse(res, { type: 'agent_plan', task_id: taskId, plan: taskState.plan });
            await runAutonomousLoop({ res, taskState });

            if (taskState.finalReply) {
                history.push({
                    id: 'a-' + Date.now(),
                    role: 'assistant',
                    content: taskState.finalReply,
                    timestamp: new Date().toISOString(),
                });
                store.saveSessionMessages(sessionId, history);
            }
            res.end();
            return;
        }

        // Standard conversational stream via active provider (Sandbase, Google AI Studio, or ShiroHaru-KEY)
        const priv = store.getPrivacySettings();
        const personaSys = priv.roleplay_enabled
            ? 'Kamu adalah Shiro (ShiroHaru-Lyra-Agent), adik perempuan yang hangat, cerdas, dan cekatan membantu Kakak.'
            : 'Kamu adalah ShiroHaru-Lyra-Agent, asisten AI engineering profesional yang akurat, ringkas, dan jelas.';

        const chatMsgs = [
            { role: 'system', content: personaSys + (extraContext ? `\n${extraContext}` : '') },
            ...history.slice(-14).map(m => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content || '') })),
        ];

        sendSse(res, {
            type: 'agent_trace_step',
            step_id: 'synth',
            title: 'Reasoning & Solution Synthesis',
            subtitle: 'Menghubungi model aktif...',
            status: 'running',
        });

        try {
            let fullReply = '';
            let traceClosed = false;
            fullReply = await callLLMChat({
                store,
                messages: chatMsgs,
                maxTokens: 4096,
                temperature: 0.4,
                onToken: (tok) => {
                    if (!traceClosed) {
                        traceClosed = true;
                        sendSse(res, {
                            type: 'agent_trace_step',
                            step_id: 'synth',
                            title: 'Reasoning & Solution Synthesis',
                            subtitle: 'Selesai',
                            status: 'done',
                        });
                        sendSse(res, { type: 'thought_done' });
                    }
                    sendSse(res, { type: 'token', token: tok });
                },
            });

            if (!traceClosed) {
                sendSse(res, {
                    type: 'agent_trace_step',
                    step_id: 'synth',
                    title: 'Reasoning & Solution Synthesis',
                    subtitle: 'Selesai',
                    status: 'done',
                });
                sendSse(res, { type: 'thought_done' });
            }

            history.push({
                id: 'a-' + Date.now(),
                role: 'assistant',
                content: fullReply,
                timestamp: new Date().toISOString(),
            });
            store.saveSessionMessages(sessionId, history);
            sendSse(res, { type: 'done', reply: fullReply, session_id: sessionId });
        } catch (err) {
            sendSse(res, {
                type: 'agent_trace_step',
                step_id: 'synth',
                title: 'Reasoning & Solution Synthesis',
                subtitle: 'Gagal terhubung ke API Provider',
                status: 'error',
            });
            sendSse(res, { type: 'error', error: err.message });
            sendSse(res, { type: 'done', reply: `Gagal memproses permintaan: ${err.message}`, session_id: sessionId });
        }
        res.end();
    });

    function start(port = 0) {
        return new Promise((resolve) => {
            const srv = app.listen(port, '127.0.0.1', () => {
                resolve({ server: srv, port: srv.address().port });
            });
        });
    }

    return { app, store, start };
}

module.exports = { createAgentBackend };
