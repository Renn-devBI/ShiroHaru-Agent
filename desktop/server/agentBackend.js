const express = require('express');
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const crypto = require('crypto');

const { createStore, DEFAULT_MODEL_DISPLAY } = require('./store');
const {
    fetchGeminiModels,
    testProviderConnection,
    getActiveProviderConfig,
    callLLMAgentTurn,
} = require('./llmProviders');
const {
    checkIsOsAdmin,
    indexProjectItems,
    buildProjectOverview,
    getWorkspaceTree,
    readWorkspaceFilePreview,
    resolveAtMentionsContext,
    listAllSkills,
    resolveSkillsContext,
    classifyToolRisk,
    executeLocalToolAsync,
} = require('./pcTools');

const AGENT_TOOLS = [
    {
        name: 'update_plan',
        description: 'Announce or update a structured step-by-step execution plan for multi-step engineering tasks.',
        parameters: {
            type: 'object',
            properties: {
                goal: { type: 'string', description: 'Short task objective' },
                steps: {
                    type: 'array',
                    items: { type: 'string' },
                    description: 'Ordered short imperative steps (2-8 items)',
                },
            },
            required: ['goal', 'steps'],
        },
    },
    {
        name: 'list_dir',
        description: 'List files and subdirectories in any project or Windows folder ($USER, %USERPROFILE%, ~ supported).',
        parameters: {
            type: 'object',
            properties: { path: { type: 'string', description: 'Relative or absolute path (e.g., "." or "$USER/Desktop")' } },
            required: ['path'],
        },
    },
    {
        name: 'search_files',
        description: 'Search files recursively by filename or substring inside a folder.',
        parameters: {
            type: 'object',
            properties: {
                pattern: { type: 'string', description: 'Filename or partial text match' },
                path: { type: 'string', description: 'Base directory (default ".")' },
            },
            required: ['pattern'],
        },
    },
    {
        name: 'read_file',
        description: 'Read text lines from a file on disk ($USER, %USERPROFILE%, relative workspace paths supported).',
        parameters: {
            type: 'object',
            properties: {
                path: { type: 'string', description: 'File path' },
                start_line: { type: 'integer', description: '1-based start line (default 1)' },
                end_line: { type: 'integer', description: '1-based end line (default start+349)' },
            },
            required: ['path'],
        },
    },
    {
        name: 'write_file',
        description: 'Create or overwrite a file on disk cleanly (creates parent directories automatically).',
        parameters: {
            type: 'object',
            properties: {
                path: { type: 'string', description: 'Target file path' },
                content: { type: 'string', description: 'Complete file content' },
            },
            required: ['path', 'content'],
        },
    },
    {
        name: 'edit_file',
        description: 'Replace an exact snippet in an existing file.',
        parameters: {
            type: 'object',
            properties: {
                path: { type: 'string', description: 'Target file path' },
                target: { type: 'string', description: 'Exact string to replace' },
                replacement: { type: 'string', description: 'Replacement text' },
            },
            required: ['path', 'target', 'replacement'],
        },
    },
    {
        name: 'delete_file',
        description: 'Delete a file on disk.',
        parameters: {
            type: 'object',
            properties: { path: { type: 'string', description: 'File path to delete' } },
            required: ['path'],
        },
    },
    {
        name: 'run_command',
        description: 'Execute a Windows PowerShell command directly ($USER is mapped to $env:USERPROFILE).',
        parameters: {
            type: 'object',
            properties: {
                command: { type: 'string', description: 'PowerShell command to execute' },
                cwd: { type: 'string', description: 'Working directory (optional)' },
            },
            required: ['command'],
        },
    },
    {
        name: 'run_admin_command',
        description: 'Execute an elevated Windows PowerShell command via Administrator UAC prompt.',
        parameters: {
            type: 'object',
            properties: {
                command: { type: 'string', description: 'Elevated PowerShell command' },
                cwd: { type: 'string', description: 'Working directory (optional)' },
            },
            required: ['command'],
        },
    },
    {
        name: 'open_app',
        description: 'Open an application, folder, file, or URL on Windows via Start-Process.',
        parameters: {
            type: 'object',
            properties: { target: { type: 'string', description: 'Executable name, file path, or URL' } },
            required: ['target'],
        },
    },
    {
        name: 'get_system_info',
        description: 'Get local Windows environment details ($USER home, Desktop path, OS, CPU/RAM, admin status).',
        parameters: { type: 'object', properties: {} },
    },
];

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

function formatPlanSteps(steps) {
    if (!Array.isArray(steps)) return [];
    return steps.map((s) => {
        if (typeof s === 'string') {
            return { title: s, status: 'pending', risk: 'exec' };
        }
        return {
            title: String(s.title || s.name || s.step || 'Task step'),
            status: s.status || 'pending',
            risk: s.risk || 'exec',
        };
    });
}

function readBundledOAuthClient() {
    if (process.env.SHIROHARU_GOOGLE_CLIENT_ID) {
        return {
            client_id: process.env.SHIROHARU_GOOGLE_CLIENT_ID.trim(),
            client_secret: (process.env.SHIROHARU_GOOGLE_CLIENT_SECRET || '').trim(),
        };
    }
    const candidates = [
        path.resolve(__dirname, '..', 'config', 'oauth.json'),
        process.resourcesPath ? path.join(process.resourcesPath, 'config', 'oauth.json') : '',
    ].filter(Boolean);
    for (const c of candidates) {
        if (fs.existsSync(c)) {
            try {
                const parsed = JSON.parse(fs.readFileSync(c, 'utf8'));
                if (parsed && parsed.client_id) {
                    return {
                        client_id: String(parsed.client_id).trim(),
                        client_secret: String(parsed.client_secret || '').trim(),
                    };
                }
            } catch (_) {}
        }
    }
    return { client_id: '', client_secret: '' };
}

function createAgentBackend({
    templatesDir,
    staticDir,
    profileDir,
    userDataDir,
    safeStorage = null,
    onOpenExternal = null,
    onNotify = null,
}) {
    const app = express();
    const store = createStore({ userDataDir, safeStorage });
    const pendingTasks = new Map();
    const activeAutoRuns = new Set();

    function notifyDesktop(title, body) {
        try {
            const prefs = store.getAgentPrefs();
            const priv = store.getPrivacySettings();
            if (prefs.native_os_notifications === false || priv.notifications_enabled === false) return;
            if (typeof onNotify === 'function') {
                onNotify({ title, body });
            }
        } catch (_) {}
    }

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

    // --- Health & Desktop Profile (Clean Non-Roleplay Defaults) ---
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
        return type === 'ai'
            ? { name: 'ShiroHaru', description: '', image: null }
            : { name: '', description: '', image: null };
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
            name: body.name !== undefined ? String(body.name).trim() : (existing.name || ''),
            description: body.description !== undefined ? String(body.description) : (existing.description || ''),
            image: body.image !== undefined ? body.image : (existing.image || null),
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
        res.json({ success: true, mode: (req.body && req.body.mode) || 'auto', active_expert: 'primary', vision_expert_path: null });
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
        res.json({ success: true, api_key: store.regenerateLocalApiKey() });
    });

    app.get(['/api/memory-count', '/api/memories'], (req, res) => {
        res.json({ count: 0, facts: [], memories: [] });
    });

    app.get('/api/settings/privacy', (req, res) => {
        res.json({ ...store.getPrivacySettings(), learned_patterns_count: 0, archived_training_count: 0 });
    });

    app.post('/api/settings/privacy', (req, res) => {
        res.json({ success: true, ...store.savePrivacySettings(req.body || {}) });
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
            active_project_id: sState.active_project_id,
            metadata: {},
            user_profile: readProfileFile('user'),
            agent_persona: readProfileFile('ai'),
            auth,
            ...priv,
        });
    });

    // --- Usage Quota API ---
    app.get('/api/usage', (req, res) => {
        res.json(store.getUsageQuota());
    });

    // --- Per-Project Isolated Sessions Routes ---
    app.get('/api/sessions', (req, res) => {
        const projectId = req.query.project_id ? String(req.query.project_id) : null;
        const sState = store.loadSessionsState(projectId);
        res.json({
            sessions: sState.sessions,
            running_sessions: [],
            active_session_id: sState.active_session_id,
            active_project_id: sState.active_project_id,
            messages: store.getSessionMessages(sState.active_session_id),
        });
    });

    app.post('/api/sessions/new', (req, res) => {
        const title = req.body && req.body.title;
        const projectId = req.body && req.body.project_id;
        const created = store.createSession(title, projectId);
        res.json({
            success: true,
            session_id: created.session.id,
            sessions: created.state.sessions,
            running_sessions: [],
            active_session_id: created.session.id,
            active_project_id: created.state.active_project_id,
            messages: [],
        });
    });

    app.post('/api/sessions/switch', (req, res) => {
        const sessionId = req.body && req.body.session_id;
        const found = store.switchSession(sessionId);
        if (!found) return res.status(404).json({ error: 'Session not found' });
        const sState = store.loadSessionsState(found.project_id);
        res.json({
            success: true,
            active_session_id: sessionId,
            active_project_id: sState.active_project_id,
            messages: store.getSessionMessages(sessionId),
            sessions: sState.sessions,
            running_sessions: [],
        });
    });

    app.get('/api/sessions/:id', (req, res) => {
        const sState = store.loadSessionsState();
        const found = sState.sessions.find(s => s.id === req.params.id);
        if (!found) return res.status(404).json({ found: false, error: 'Session not found' });
        res.json({ found: true, session: { ...found, is_running: false }, messages: store.getSessionMessages(req.params.id) });
    });

    app.delete('/api/sessions/:id', (req, res) => {
        const sState = store.deleteSession(req.params.id);
        res.json({
            success: true,
            active_session_id: sState.active_session_id,
            active_project_id: sState.active_project_id,
            messages: store.getSessionMessages(sState.active_session_id),
            sessions: sState.sessions,
            running_sessions: [],
        });
    });

    app.post('/api/sessions/delete', (req, res) => {
        const sState = store.deleteSession(req.body && req.body.session_id);
        res.json({
            success: true,
            active_session_id: sState.active_session_id,
            active_project_id: sState.active_project_id,
            messages: store.getSessionMessages(sState.active_session_id),
            sessions: sState.sessions,
            running_sessions: [],
        });
    });

    app.post('/api/sessions/clear-all', (req, res) => {
        const projectId = req.body && req.body.project_id;
        const sState = store.clearAllSessions(projectId);
        res.json({
            success: true,
            active_session_id: sState.active_session_id,
            active_project_id: sState.active_project_id,
            messages: [],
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
        const sState = store.pinSession(req.params.id, req.body ? req.body.pinned : undefined);
        const found = sState.sessions.find(s => s.id === req.params.id);
        res.json({ success: true, session_id: req.params.id, pinned: Boolean(found && found.pinned), sessions: sState.sessions });
    });

    app.post('/api/sessions/pin', (req, res) => {
        const id = req.body && req.body.session_id;
        const sState = store.pinSession(id, req.body ? req.body.pinned : undefined);
        const found = sState.sessions.find(s => s.id === id);
        res.json({ success: true, session_id: id, pinned: Boolean(found && found.pinned), sessions: sState.sessions });
    });

    // --- Direct Google OAuth 2.0 PKCE Flow Only (No manual email-input form!) ---
    app.get('/api/auth/session', (req, res) => {
        const bundled = readBundledOAuthClient();
        const sess = store.getAuthSession();
        res.json({
            ...sess,
            has_client_id: Boolean(sess.has_client_id || bundled.client_id),
            quota: store.getUsageQuota(),
        });
    });

    app.post('/api/auth/config', (req, res) => {
        const body = req.body || {};
        res.json({ success: true, ...store.saveOAuthConfig(body) });
    });

    app.post('/api/auth/profile', (req, res) => {
        const body = req.body || {};
        const name = String(body.name || '').trim();
        const email = String(body.email || '').trim();
        if (!name && !email) {
            return res.status(400).json({ success: false, error: 'Name or email is required.' });
        }
        const rawId = email || name;
        const id = crypto.createHash('sha256').update(rawId.toLowerCase()).digest('hex').slice(0, 16);
        const sess = store.setActiveAccount({
            id,
            name: name || email.split('@')[0],
            email: email || `${name.toLowerCase().replace(/\s+/g, '.')}@shiroharu.local`,
            picture: '',
            provider: 'google',
        });
        res.json({ success: true, ...sess, quota: store.getUsageQuota() });
    });

    app.post('/api/auth/logout', (req, res) => {
        res.json({ success: true, ...store.clearActiveAccount(), quota: store.getUsageQuota() });
    });

    app.post('/api/auth/google/start', async (req, res) => {
        const storedOAuth = store.getOAuthCredentials();
        const bundledOAuth = readBundledOAuthClient();
        const clientId = storedOAuth.client_id || bundledOAuth.client_id;
        const clientSecret = storedOAuth.client_secret || bundledOAuth.client_secret;

        if (!clientId) {
            return res.json({
                success: false,
                needs_oauth_setup: true,
                console_url: 'https://console.cloud.google.com/apis/credentials',
                message: 'Google Desktop OAuth Client ID belum dikonfigurasi. Tambahkan Desktop Client ID Anda sekali agar tombol langsung membuka accounts.google.com.',
            });
        }

        const verifier = crypto.randomBytes(32).toString('base64url');
        const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
        const oauthState = crypto.randomBytes(16).toString('hex');

        const donePageHtml = (title, subtitle) => (
            '<!doctype html><html><body style="background:#f8f9fc;color:#14161b;font-family:system-ui,-apple-system,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;">' +
            '<div style="border:1px solid #e2e6f0;background:#ffffff;border-radius:14px;padding:30px 34px;max-width:440px;text-align:center;box-shadow:0 12px 32px rgba(15,23,42,0.08);">' +
            `<h2 style="margin:0 0 8px;font-size:19px;">${title}</h2>` +
            `<p style="margin:0;color:#5f6675;font-size:14px;line-height:1.5;">${subtitle}</p>` +
            '</div></body></html>'
        );

        try {
            const server = http.createServer(async (cbReq, cbRes) => {
                try {
                    const reqUrl = new URL(cbReq.url, 'http://127.0.0.1');
                    if (reqUrl.pathname !== '/oauth2callback') {
                        cbRes.writeHead(404);
                        cbRes.end();
                        return;
                    }
                    const code = reqUrl.searchParams.get('code');
                    const returnedState = reqUrl.searchParams.get('state');
                    if (!code || returnedState !== oauthState) {
                        cbRes.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
                        cbRes.end(donePageHtml('Google Sign In Cancelled', 'Login Google dibatalkan atau state tidak cocok.'));
                        server.close();
                        return;
                    }
                    const addr = server.address();
                    const redirectUri = `http://127.0.0.1:${addr.port}/oauth2callback`;
                    const tokenParams = new URLSearchParams({
                        client_id: clientId,
                        code,
                        code_verifier: verifier,
                        grant_type: 'authorization_code',
                        redirect_uri: redirectUri,
                    });
                    if (clientSecret) tokenParams.set('client_secret', clientSecret);

                    const tokenResp = await fetch('https://oauth2.googleapis.com/token', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                        body: tokenParams.toString(),
                    });
                    const tokenJson = await tokenResp.json();
                    if (!tokenResp.ok || !tokenJson.access_token) {
                        cbRes.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' });
                        cbRes.end(donePageHtml('Google Auth Error', String(tokenJson.error_description || tokenJson.error || 'Token exchange failed')));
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
                    cbRes.end(donePageHtml('Google Sign In Successful', `Akun <strong>${profile.email || profile.name}</strong> terhubung ke ShiroHaru. Silakan tutup tab ini.`));
                    notifyDesktop('Google Sign In', `Signed in as ${profile.email || profile.name}`);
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
            authUrl.searchParams.set('client_id', clientId);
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
            res.json({ success: true, auth_url: authUrl.toString(), opened_by_host: Boolean(onOpenExternal) });
        } catch (err) {
            res.status(500).json({ success: false, error: err.message });
        }
    });

    // --- Providers (Sandbase AI, Google AI Studio + Auto-Switch, ShiroHaru-KEY) ---
    app.get('/api/providers', (req, res) => {
        res.json(store.getPublicProviders());
    });

    app.post('/api/providers', (req, res) => {
        res.json({ success: true, ...store.saveProviders(req.body || {}) });
    });

    app.post('/api/providers/test', async (req, res) => {
        const body = req.body || {};
        const prov = String(body.provider || '').trim();
        if (!['sandbase', 'google_studio', 'shiroharu_key'].includes(prov)) {
            return res.status(400).json({ success: false, error: 'Provider tidak dikenal.' });
        }
        res.json(await testProviderConnection(store, prov, body.config));
    });

    app.all('/api/providers/gemini-models', async (req, res) => {
        const keyFromReq = (req.body && req.body.api_key) || req.query.api_key || '';
        const stored = store.getProvidersRaw().google_studio.api_key;
        const models = await fetchGeminiModels(keyFromReq || stored);
        res.json({ success: true, models });
    });

    // --- Projects (Returns Per-Project Isolated Sessions!) ---
    app.get('/api/projects', (req, res) => {
        res.json(store.loadProjects());
    });

    app.post('/api/projects/add', (req, res) => {
        try {
            const result = store.addOrActivateProject(req.body?.path || '', req.body?.name);
            store.saveAgentSettings({ workspace_root: result.active_project.path });
            const sess = result.sessions_state;
            res.json({
                success: true,
                projects: result.projects,
                active_project_id: result.active_project_id,
                active_project: result.active_project,
                sessions: sess.sessions,
                active_session_id: sess.active_session_id,
                messages: store.getSessionMessages(sess.active_session_id),
            });
        } catch (err) {
            res.status(400).json({ success: false, error: err.message });
        }
    });

    app.post('/api/projects/switch', (req, res) => {
        try {
            const result = store.switchProject(req.body?.project_id || '');
            store.saveAgentSettings({ workspace_root: result.active_project.path });
            const sess = result.sessions_state;
            res.json({
                success: true,
                projects: result.projects,
                active_project_id: result.active_project_id,
                active_project: result.active_project,
                sessions: sess.sessions,
                active_session_id: sess.active_session_id,
                messages: store.getSessionMessages(sess.active_session_id),
            });
        } catch (err) {
            res.status(400).json({ success: false, error: err.message });
        }
    });

    app.delete('/api/projects/:id', (req, res) => {
        const result = store.removeProject(req.params.id);
        store.saveAgentSettings({ workspace_root: store.getActiveProjectRoot() });
        const sess = result.sessions_state;
        res.json({
            success: true,
            projects: result.projects,
            active_project_id: result.active_project_id,
            sessions: sess.sessions,
            active_session_id: sess.active_session_id,
            messages: store.getSessionMessages(sess.active_session_id),
        });
    });

    app.get('/api/workspace/index', (req, res) => {
        const ws = store.getActiveProjectRoot();
        const q = String(req.query.q || '');
        const limit = parseInt(req.query.limit || '40', 10) || 40;
        res.json({ workspace_root: ws, items: indexProjectItems(ws, q, limit) });
    });

    app.get('/api/workspace/tree', (req, res) => {
        const ws = store.getActiveProjectRoot();
        const depth = Math.min(3, Math.max(1, parseInt(req.query.depth || '2', 10) || 2));
        res.json({ workspace_root: ws, tree: getWorkspaceTree(ws, depth) });
    });

    app.get('/api/workspace/file', (req, res) => {
        try {
            const ws = store.getActiveProjectRoot();
            const target = String(req.query.path || '');
            if (!target) return res.status(400).json({ error: 'path required' });
            res.json({ success: true, ...readWorkspaceFilePreview(ws, target) });
        } catch (err) {
            res.status(400).json({ success: false, error: err.message });
        }
    });

    app.post('/api/workspace/restore', async (req, res) => {
        const backupDir = path.join(store.getAccountDir(), 'snapshots');
        const out = await executeLocalToolAsync('restore_file_backup', { backup_id: req.body?.backup_id }, store.getActiveProjectRoot(), { backupDir });
        res.json({ success: out.ok, output: out.output });
    });

    app.post('/api/terminal/run', async (req, res) => {
        const cmd = String(req.body?.command || '').trim();
        if (!cmd) return res.status(400).json({ success: false, output: 'Command empty' });
        const ws = store.getActiveProjectRoot();
        const prefs = store.getAgentPrefs();
        const out = await executeLocalToolAsync('run_command', { command: cmd }, ws, {
            timeoutSec: prefs.terminal_timeout_sec,
            commandDenylist: prefs.command_denylist,
        });
        res.json({ success: out.ok, returncode: out.returncode, output: out.output });
    });

    app.get('/api/skills', (req, res) => {
        const ws = store.getActiveProjectRoot();
        res.json({ skills: listAllSkills(ws, String(req.query.q || '')) });
    });

    // --- Agent Settings & Extended Agent Capabilities ---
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

    app.get('/api/agent/prefs', (req, res) => {
        res.json(store.getAgentPrefs());
    });

    app.post('/api/agent/prefs', (req, res) => {
        res.json({ success: true, ...store.saveAgentPrefs(req.body || {}) });
    });

    // --- Async Native Tool-Calling Agent Loop ---
    async function runNativeAgentLoop({ res, taskState }) {
        const settings = store.getAgentSettings();
        const prefs = store.getAgentPrefs();
        const priv = store.getPrivacySettings();
        const maxSteps = settings.max_steps || 30;
        const backupDir = path.join(store.getAccountDir(), 'snapshots');
        const toolOpts = {
            autoSnapshots: prefs.auto_file_snapshots !== false,
            backupDir,
            timeoutSec: prefs.terminal_timeout_sec || 120,
            commandDenylist: prefs.command_denylist || [],
        };

        const personaBlock = priv.roleplay_enabled
            ? 'Identitas: Shiro (ShiroHaru-Lyra-Agent), asisten teknik ramah.'
            : 'Identitas: ShiroHaru (ShiroHaru-Lyra-Agent), Autonomous Desktop AI Software & Windows Engineer. Berkomunikasi profesional dan akurat (bukan roleplay).';

        const systemPrompt = [
            personaBlock,
            `Lingkungan PC Nyata: Windows (${os.release()}) | User Home ($USER / %USERPROFILE%): ${os.homedir()} | Workspace Aktif: ${taskState.workspace}`,
            `Status Admin UAC: ${checkIsOsAdmin() ? 'Elevated Administrator' : 'Standard User (tersedia tool run_admin_command untuk hak Administrator)'}.`,
            `ATURAN EKSEKUSI:`,
            `- Kamu memiliki akses langsung ke filesystem dan Windows PowerShell melalui tool calls (${AGENT_TOOLS.map(t => t.name).join(', ')}).`,
            `- Jangan pernah bilang tidak punya akses ke file lokal, folder $USER, atau terminal.`,
            `- Jika pertanyaan bersifat percakapan biasa, jawab langsung dengan jelas dalam bahasa pengguna.`,
            `- Jika diminta membaca/membuat/mengubah file atau menjalankan PowerShell: eksekusi lewat tool lalu berikan ringkasan jawaban yang lengkap berdasarkan hasil nyata.`,
            `- Jika tool gagal, analisis penyebab error lalu coba perbaiki.`,
        ].join('\n');

        let lastToolFailed = false;

        while (taskState.stepCount < maxSteps) {
            if (taskState.sessionAutoAll === undefined) {
                taskState.sessionAutoAll = (settings.approval_mode === 'auto_all');
            }

            const llmMessages = [
                { role: 'system', content: systemPrompt },
                ...taskState.agentMessages,
            ];
            if (lastToolFailed && prefs.auto_verify_self_heal !== false) {
                llmMessages.push({
                    role: 'system',
                    content: 'TOOL_FAILURE_DETECTED: Eksekusi tool terakhir gagal. Periksa path atau sintaks perintah, lalu jalankan tool perbaikan atau beri penjelasan akurat.',
                });
            }

            let turnResult;
            try {
                turnResult = await callLLMAgentTurn({
                    store,
                    messages: llmMessages,
                    tools: settings.enabled ? AGENT_TOOLS : [],
                    maxTokens: 4096,
                    temperature: 0.2,
                    onModelSwitch: ({ from, to, reason }) => {
                        sendSse(res, {
                            type: 'agent_trace_step',
                            step: {
                                id: 'msw-' + Date.now(),
                                title: `Auto-switching Gemini model -> ${to}`,
                                detail: `${from} (${reason})`,
                                status: 'done',
                            },
                        });
                    },
                });
            } catch (err) {
                if (taskState.hasEmittedPlan) {
                    taskState.plan.steps = taskState.plan.steps.map(st =>
                        st.status === 'in_progress' || st.status === 'pending' ? { ...st, status: 'failed' } : st
                    );
                    sendSse(res, { type: 'agent_plan', task_id: taskState.taskId, plan: taskState.plan });
                }
                sendSse(res, {
                    type: 'agent_trace_step',
                    step: { id: 'llm-err', title: 'Model Request Error', detail: err.message, status: 'error' },
                });
                sendSse(res, { type: 'error', error: err.message });
                sendSse(res, {
                    type: 'done',
                    status: 'error',
                    reply: `Error: ${err.message}`,
                    plan: taskState.hasEmittedPlan ? taskState.plan : null,
                    elapsed_ms: Date.now() - taskState.startedAt,
                });
                return;
            }

            if (turnResult.thoughtText) {
                sendSse(res, { type: 'thought', token: turnResult.thoughtText });
            }

            const toolCalls = Array.isArray(turnResult.toolCalls) ? turnResult.toolCalls : [];

            if (toolCalls.length === 0) {
                if (lastToolFailed && taskState.selfFixRetries < 2 && prefs.auto_verify_self_heal !== false && !turnResult.text.trim()) {
                    taskState.selfFixRetries++;
                    taskState.agentMessages.push({
                        role: 'assistant',
                        content: turnResult.text || '',
                        rawGeminiParts: turnResult.rawGeminiParts,
                    });
                    taskState.agentMessages.push({
                        role: 'user',
                        content: 'Tolong selesaikan atau berikan ringkasan hasil akhir untuk pengguna.',
                    });
                    continue;
                }

                let finalReply = (turnResult.text || '').trim();
                if (!finalReply && taskState.toolLogs.length > 0) {
                    // Forced synthesis call without tools so model never returns empty output after running tools!
                    try {
                        const synth = await callLLMAgentTurn({
                            store,
                            messages: [
                                { role: 'system', content: 'Summarize the completed tool results clearly and accurately for the user in their language using Markdown.' },
                                ...taskState.agentMessages,
                            ],
                            tools: [],
                            maxTokens: 2048,
                            temperature: 0.2,
                        });
                        finalReply = (synth.text || '').trim();
                    } catch (_) {}
                    if (!finalReply) {
                        finalReply = taskState.toolLogs
                            .map(lg => `### \`${lg.tool}\`\n\`\`\`\n${lg.output.slice(0, 2000)}\n\`\`\``)
                            .join('\n\n');
                    }
                }
                if (!finalReply) finalReply = 'Task completed.';

                taskState.finalReply = finalReply;
                if (taskState.hasEmittedPlan) {
                    taskState.plan.steps = taskState.plan.steps.map(st =>
                        st.status === 'in_progress' || st.status === 'pending' ? { ...st, status: 'done' } : st
                    );
                    sendSse(res, { type: 'agent_plan', task_id: taskState.taskId, plan: taskState.plan });
                }
                sendSse(res, {
                    type: 'agent_trace_step',
                    step: { id: 'synth', title: 'Response Ready', detail: `${turnResult.modelUsed || 'Active Model'}`, status: 'done' },
                });
                sendSse(res, { type: 'thought_done', elapsed_ms: Date.now() - taskState.startedAt });
                sendSse(res, { type: 'token', token: finalReply });
                sendSse(res, {
                    type: 'done',
                    status: 'completed',
                    reply: finalReply,
                    plan: taskState.hasEmittedPlan ? taskState.plan : null,
                    elapsed_ms: Date.now() - taskState.startedAt,
                    quota: store.getUsageQuota(),
                });
                if (taskState.stepCount > 0) {
                    notifyDesktop('ShiroHaru Task Complete', `Completed ${taskState.stepCount} action(s) in ${Math.max(1, Math.round((Date.now() - taskState.startedAt) / 1000))}s.`);
                }
                return;
            }

            // Record assistant tool_call turn WITH exact rawGeminiParts for thought_signature fidelity!
            taskState.agentMessages.push({
                role: 'assistant',
                content: turnResult.text || '',
                tool_calls: toolCalls,
                rawGeminiParts: turnResult.rawGeminiParts,
            });

            for (const tc of toolCalls) {
                if (tc.name === 'update_plan') {
                    taskState.hasEmittedPlan = true;
                    taskState.plan = {
                        goal: String(tc.args?.goal || taskState.plan.goal),
                        steps: formatPlanSteps(tc.args?.steps || []),
                    };
                    sendSse(res, { type: 'agent_plan', task_id: taskState.taskId, plan: taskState.plan });
                    taskState.agentMessages.push({
                        role: 'tool',
                        tool_call_id: tc.id,
                        name: tc.name,
                        content: 'Plan updated.',
                    });
                    continue;
                }

                const riskInfo = classifyToolRisk(tc.name, tc.args || {});
                const needsAsk = (() => {
                    if (riskInfo.risk === 'read') return false;
                    if (riskInfo.risk === 'admin') return !(settings.allow_admin && taskState.sessionAutoAdmin);
                    if (taskState.sessionAutoAll) return false;
                    if (settings.approval_mode === 'auto_all') return false;
                    if (settings.approval_mode === 'auto_safe' && riskInfo.risk === 'write') return false;
                    return true;
                })();

                const stepDesc = `${tc.name}: ${String(tc.args?.path || tc.args?.command || tc.args?.pattern || tc.args?.target || '').slice(0, 72)}`.replace(/:\s*$/, '');
                if (!taskState.hasEmittedPlan) {
                    taskState.hasEmittedPlan = true;
                    taskState.plan = { goal: taskState.goalTitle, steps: [] };
                }

                if (needsAsk) {
                    const stepIdx = taskState.plan.steps.length;
                    taskState.plan.steps.push({ title: stepDesc, status: 'awaiting_approval', risk: riskInfo.risk });
                    taskState.pendingTool = { id: tc.id, tool: tc.name, args: tc.args || {}, risk: riskInfo.risk, reason: riskInfo.reason, stepIdx };
                    pendingTasks.set(taskState.taskId, taskState);
                    sendSse(res, {
                        type: 'approval_required',
                        task_id: taskState.taskId,
                        plan: taskState.plan,
                        pending_action: {
                            tool: tc.name,
                            args: tc.args || {},
                            risk: riskInfo.risk,
                            reason: riskInfo.reason,
                        },
                    });
                    notifyDesktop('ShiroHaru Requires Approval', `${tc.name}: ${riskInfo.reason}`);
                    return;
                }

                taskState.stepCount++;
                const traceId = `exec-${taskState.stepCount}`;
                const stepIdx = taskState.plan.steps.length;
                taskState.plan.steps.push({ title: stepDesc, status: 'in_progress', risk: riskInfo.risk });

                sendSse(res, {
                    type: 'agent_trace_step',
                    step: { id: traceId, title: `Running ${tc.name}`, detail: riskInfo.reason, status: 'running' },
                });

                const toolRes = await executeLocalToolAsync(tc.name, tc.args || {}, taskState.workspace, toolOpts);
                lastToolFailed = !toolRes.ok;
                taskState.toolLogs.push({ tool: tc.name, ok: toolRes.ok, output: toolRes.output });

                taskState.plan.steps[stepIdx].status = toolRes.ok ? 'done' : 'failed';

                sendSse(res, {
                    type: 'agent_trace_step',
                    step: {
                        id: traceId,
                        title: `Executed ${tc.name}`,
                        detail: toolRes.ok ? 'Completed' : `Failed: ${String(toolRes.output || '').slice(0, 90)}`,
                        status: toolRes.ok ? 'done' : 'error',
                    },
                });

                sendSse(res, {
                    type: 'agent_step',
                    task_id: taskState.taskId,
                    plan: taskState.plan,
                    step_index: taskState.stepCount,
                    tool: tc.name,
                    args: tc.args || {},
                    risk: riskInfo.risk,
                    status: toolRes.ok ? 'done' : 'error',
                    output: toolRes.output,
                });

                taskState.agentMessages.push({
                    role: 'tool',
                    tool_call_id: tc.id,
                    name: tc.name,
                    content: toolRes.output,
                });
            }
        }

        const fallbackOut = taskState.toolLogs.length
            ? taskState.toolLogs.slice(-3).map(l => `**${l.tool}**\n\`\`\`\n${l.output.slice(0, 1400)}\n\`\`\``).join('\n\n')
            : 'Reached maximum autonomous step limit.';
        taskState.finalReply = fallbackOut;
        sendSse(res, { type: 'thought_done', elapsed_ms: Date.now() - taskState.startedAt });
        sendSse(res, { type: 'token', token: fallbackOut });
        sendSse(res, {
            type: 'done',
            status: 'completed',
            reply: fallbackOut,
            plan: taskState.hasEmittedPlan ? taskState.plan : null,
            elapsed_ms: Date.now() - taskState.startedAt,
            quota: store.getUsageQuota(),
        });
    }

    app.post('/api/agent/approve', async (req, res) => {
        const { task_id, decision } = req.body || {};
        const taskState = pendingTasks.get(task_id);
        if (!taskState || !taskState.pendingTool) {
            return res.status(404).json({ error: 'Task approval not found or expired.' });
        }

        initSse(res);
        const pending = taskState.pendingTool;
        taskState.pendingTool = null;

        if (decision === 'reject') {
            pendingTasks.delete(task_id);
            if (taskState.plan.steps[pending.stepIdx]) {
                taskState.plan.steps[pending.stepIdx].status = 'skipped';
            }
            const msg = `Action \`${pending.tool}\` was cancelled by user.`;
            sendSse(res, { type: 'token', token: msg });
            sendSse(res, { type: 'done', status: 'rejected', reply: msg, plan: taskState.plan, elapsed_ms: Date.now() - taskState.startedAt });
            res.end();
            return;
        }

        if (decision === 'approve_all') taskState.sessionAutoAll = true;
        if (decision === 'approve_admin') taskState.sessionAutoAdmin = true;

        taskState.stepCount++;
        const prefs = store.getAgentPrefs();
        const backupDir = path.join(store.getAccountDir(), 'snapshots');
        const toolRes = await executeLocalToolAsync(pending.tool, pending.args, taskState.workspace, {
            autoSnapshots: prefs.auto_file_snapshots !== false,
            backupDir,
            timeoutSec: prefs.terminal_timeout_sec || 120,
            commandDenylist: prefs.command_denylist || [],
        });

        taskState.toolLogs.push({ tool: pending.tool, ok: toolRes.ok, output: toolRes.output });
        if (taskState.plan.steps[pending.stepIdx]) {
            taskState.plan.steps[pending.stepIdx].status = toolRes.ok ? 'done' : 'failed';
        }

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
            role: 'tool',
            tool_call_id: pending.id || ('fc_' + pending.tool),
            name: pending.tool,
            content: toolRes.output,
        });

        await runNativeAgentLoop({ res, taskState });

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

        if (/^\/turbo\b/i.test(message)) {
            store.saveAgentSettings({ approval_mode: 'auto_all' });
            const reply = 'Security mode switched to **Turbo (`auto_all`)**.';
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
            const reply = 'Security mode switched to **Default (`ask`)**.';
            history.push({ id: 'u-' + Date.now(), role: 'user', content: message });
            history.push({ id: 'a-' + Date.now(), role: 'assistant', content: reply });
            store.saveSessionMessages(sessionId, history);
            sendSse(res, { type: 'token', token: reply });
            sendSse(res, { type: 'done', reply, session_id: sessionId });
            res.end();
            return;
        }

        const quotaRes = store.consumeUsageQuota();
        if (!quotaRes.allowed) {
            sendSse(res, { type: 'error', error: quotaRes.reason });
            sendSse(res, { type: 'done', status: 'quota_exceeded', reply: quotaRes.reason, quota: quotaRes.quota, session_id: sessionId });
            res.end();
            return;
        }

        history.push({ id: 'u-' + Date.now(), role: 'user', content: message, timestamp: new Date().toISOString() });
        store.saveSessionMessages(sessionId, history);

        const workspace = store.getActiveProjectRoot();
        const taskId = 'task-' + crypto.randomBytes(5).toString('hex');

        sendSse(res, {
            type: 'agent_trace_step',
            step: { id: 'ctx-read', title: 'Analyze Request & Workspace Context', detail: `Project: ${path.basename(workspace)}`, status: 'running' },
        });

        const mentionCtx = resolveAtMentionsContext(workspace, mentions, message);
        const skillCtx = resolveSkillsContext(workspace, skills, message);
        let extraContext = '';
        if (mentionCtx) extraContext += `\n\n[REFERENSI KONTEKS @]\n${mentionCtx}`;
        if (skillCtx) extraContext += `\n\n[INSTRUKSI SKILL AKTIF /]\n${skillCtx}`;

        sendSse(res, {
            type: 'agent_trace_step',
            step: { id: 'ctx-read', title: 'Analyze Request & Workspace Context', detail: 'Context ready', status: 'done' },
        });

        const initialUserContent = message + (extraContext || `\n\n[ACTIVE WORKSPACE OVERVIEW]\n${buildProjectOverview(workspace, 4000)}`);
        const taskState = {
            taskId,
            sessionId,
            workspace,
            startedAt: Date.now(),
            goalTitle: message.slice(0, 120),
            hasEmittedPlan: false,
            stepCount: 0,
            selfFixRetries: 0,
            toolLogs: [],
            sessionAutoAll: store.getAgentSettings().approval_mode === 'auto_all',
            sessionAutoAdmin: Boolean(store.getAgentSettings().allow_admin),
            plan: { goal: message.slice(0, 120), steps: [] },
            agentMessages: [
                ...history.slice(-10, -1).map(m => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content || '') })),
                { role: 'user', content: initialUserContent },
            ],
            pendingTool: null,
            finalReply: '',
        };

        await runNativeAgentLoop({ res, taskState });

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
    });

    // --- Automations CRUD & Async Scheduler ---
    async function executeAutomationItem(autoItem) {
        if (!autoItem || activeAutoRuns.has(autoItem.id)) return autoItem;
        activeAutoRuns.add(autoItem.id);
        try {
            const ws = autoItem.workspace && fs.existsSync(autoItem.workspace) ? autoItem.workspace : store.getActiveProjectRoot();
            const turn = await callLLMAgentTurn({
                store,
                messages: [
                    { role: 'system', content: `You are running scheduled automation "${autoItem.name}" inside Windows workspace "${ws}".` },
                    { role: 'user', content: autoItem.prompt },
                ],
                tools: AGENT_TOOLS,
                maxTokens: 2048,
                temperature: 0.2,
            });
            let outText = turn.text || '';
            if (Array.isArray(turn.toolCalls) && turn.toolCalls.length > 0) {
                const logs = [];
                for (const tc of turn.toolCalls.slice(0, 6)) {
                    const tr = await executeLocalToolAsync(tc.name, tc.args || {}, ws, { autoSnapshots: true, backupDir: path.join(store.getAccountDir(), 'snapshots') });
                    logs.push(`[${tc.name}] ${tr.output}`);
                }
                outText = logs.join('\n') || outText;
            }
            const updated = store.recordAutomationRun(autoItem.id, { status: 'done', output: outText || 'Completed', run_at: Date.now() });
            notifyDesktop(`Automation: ${autoItem.name}`, (outText || 'Completed successfully').slice(0, 140));
            return updated;
        } catch (err) {
            const updated = store.recordAutomationRun(autoItem.id, { status: 'error', output: err.message, run_at: Date.now() });
            notifyDesktop(`Automation Failed: ${autoItem.name}`, err.message.slice(0, 140));
            return updated;
        } finally {
            activeAutoRuns.delete(autoItem.id);
        }
    }

    const schedulerTimer = setInterval(() => {
        const now = Date.now();
        for (const item of store.loadAutomations()) {
            if (item.enabled && item.next_run_at && now >= item.next_run_at && !activeAutoRuns.has(item.id)) {
                executeAutomationItem(item).catch(() => {});
            }
        }
    }, 30000);
    if (schedulerTimer.unref) schedulerTimer.unref();

    app.get('/api/automations', (req, res) => {
        res.json({ automations: store.loadAutomations() });
    });

    app.post('/api/automations', (req, res) => {
        const body = req.body || {};
        if (!String(body.prompt || '').trim()) {
            return res.status(400).json({ success: false, error: 'Prompt automation wajib diisi.' });
        }
        const saved = store.saveAutomation(body);
        res.json({ success: true, automation: saved, automations: store.loadAutomations() });
    });

    app.put('/api/automations/:id', (req, res) => {
        const saved = store.saveAutomation({ ...(req.body || {}), id: req.params.id });
        res.json({ success: true, automation: saved, automations: store.loadAutomations() });
    });

    app.delete('/api/automations/:id', (req, res) => {
        res.json({ success: true, automations: store.deleteAutomation(req.params.id) });
    });

    app.post('/api/automations/:id/run', async (req, res) => {
        const found = store.loadAutomations().find(a => a.id === req.params.id);
        if (!found) return res.status(404).json({ success: false, error: 'Automation not found' });
        const updated = await executeAutomationItem(found);
        res.json({ success: true, automation: updated, automations: store.loadAutomations() });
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
