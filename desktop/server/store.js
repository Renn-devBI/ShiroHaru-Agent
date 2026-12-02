const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const DEFAULT_MODEL_DISPLAY = 'ShiroHaru-Lyra-Agent';

function ensureDir(dirPath) {
    if (!fs.existsSync(dirPath)) {
        fs.mkdirSync(dirPath, { recursive: true });
    }
    return dirPath;
}

function readJsonSafe(filePath, fallback) {
    try {
        if (!fs.existsSync(filePath)) return fallback;
        const raw = fs.readFileSync(filePath, 'utf8');
        return JSON.parse(raw);
    } catch (_) {
        return fallback;
    }
}

function writeJsonSafe(filePath, data) {
    ensureDir(path.dirname(filePath));
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
}

function maskSecret(val) {
    if (!val || typeof val !== 'string') return '';
    if (val.length <= 8) return '*'.repeat(val.length);
    return `${val.slice(0, 4)}...${val.slice(-4)}`;
}

function createStore({ userDataDir, safeStorage }) {
    const baseDir = ensureDir(userDataDir || path.join(os.homedir(), '.shiroharu'));
    const accountsDir = ensureDir(path.join(baseDir, 'accounts'));
    const authFile = path.join(baseDir, 'auth_session.json');
    const oauthCfgFile = path.join(baseDir, 'oauth_config.json');
    const installerPermFile = path.join(baseDir, 'installer_permissions.json');
    const keyFile = path.join(baseDir, 'local_api_key.txt');

    function encryptSecret(plain) {
        if (!plain) return '';
        try {
            if (safeStorage && typeof safeStorage.isEncryptionAvailable === 'function' && safeStorage.isEncryptionAvailable()) {
                const buf = safeStorage.encryptString(plain);
                return 'dpapi:' + buf.toString('base64');
            }
        } catch (_) {}
        return 'b64:' + Buffer.from(plain, 'utf8').toString('base64');
    }

    function decryptSecret(stored) {
        if (!stored || typeof stored !== 'string') return '';
        if (stored.startsWith('dpapi:')) {
            try {
                if (safeStorage && typeof safeStorage.decryptString === 'function') {
                    return safeStorage.decryptString(Buffer.from(stored.slice(6), 'base64'));
                }
            } catch (_) {
                return '';
            }
        }
        if (stored.startsWith('b64:')) {
            try {
                return Buffer.from(stored.slice(4), 'base64').toString('utf8');
            } catch (_) {
                return '';
            }
        }
        return stored;
    }

    function getAuthSession() {
        const sess = readJsonSafe(authFile, { authenticated: false, account: null });
        const oauth = readJsonSafe(oauthCfgFile, { google_client_id: '', google_client_secret: '' });
        return {
            authenticated: Boolean(sess && sess.account && sess.account.id),
            account: (sess && sess.account) || null,
            google_client_id: oauth.google_client_id || '',
            has_client_id: Boolean(oauth.google_client_id),
        };
    }

    function saveOAuthConfig({ google_client_id, google_client_secret }) {
        const cur = readJsonSafe(oauthCfgFile, { google_client_id: '', google_client_secret: '' });
        if (typeof google_client_id === 'string') cur.google_client_id = google_client_id.trim();
        if (typeof google_client_secret === 'string' && google_client_secret.trim()) {
            cur.google_client_secret = encryptSecret(google_client_secret.trim());
        }
        writeJsonSafe(oauthCfgFile, cur);
        return getAuthSession();
    }

    function getOAuthCredentials() {
        const cur = readJsonSafe(oauthCfgFile, { google_client_id: '', google_client_secret: '' });
        return {
            client_id: cur.google_client_id || '',
            client_secret: decryptSecret(cur.google_client_secret || ''),
        };
    }

    function setActiveAccount(account) {
        writeJsonSafe(authFile, { authenticated: true, account });
        return getAuthSession();
    }

    function clearActiveAccount() {
        writeJsonSafe(authFile, { authenticated: false, account: null });
        return getAuthSession();
    }

    function getAccountDir() {
        const sess = getAuthSession();
        const id = sess.account && sess.account.id ? String(sess.account.id).replace(/[^a-zA-Z0-9_-]/g, '_') : 'default';
        return ensureDir(path.join(accountsDir, id));
    }

    // --- API Keys (Sandbase AI, Google AI Studio, ShiroHaru-KEY) ---
    function getProvidersRaw() {
        const accDir = getAccountDir();
        const file = path.join(accDir, 'providers.json');
        const fallback = {
            active_provider: 'shiroharu_key',
            sandbase: { api_key_enc: '', base_url: 'https://api.sandbase.ai/v1', model: 'sandbase-pro' },
            google_studio: { api_key_enc: '', model: 'gemini-2.5-flash', custom_model: '' },
            shiroharu_key: { api_key_enc: '', endpoint_url: '', model: DEFAULT_MODEL_DISPLAY },
        };
        const raw = readJsonSafe(file, fallback);
        return {
            active_provider: raw.active_provider || 'shiroharu_key',
            sandbase: {
                api_key: decryptSecret(raw.sandbase?.api_key_enc || raw.sandbase?.api_key || ''),
                base_url: raw.sandbase?.base_url || 'https://api.sandbase.ai/v1',
                model: raw.sandbase?.model || 'sandbase-pro',
            },
            google_studio: {
                api_key: decryptSecret(raw.google_studio?.api_key_enc || raw.google_studio?.api_key || ''),
                model: raw.google_studio?.model || 'gemini-2.5-flash',
                custom_model: raw.google_studio?.custom_model || '',
            },
            shiroharu_key: {
                api_key: decryptSecret(raw.shiroharu_key?.api_key_enc || raw.shiroharu_key?.api_key || ''),
                endpoint_url: raw.shiroharu_key?.endpoint_url || '',
                model: raw.shiroharu_key?.model || DEFAULT_MODEL_DISPLAY,
            },
        };
    }

    function getPublicProviders() {
        const raw = getProvidersRaw();
        return {
            active_provider: raw.active_provider,
            sandbase: {
                has_key: Boolean(raw.sandbase.api_key),
                api_key_masked: maskSecret(raw.sandbase.api_key),
                base_url: raw.sandbase.base_url,
                model: raw.sandbase.model,
            },
            google_studio: {
                has_key: Boolean(raw.google_studio.api_key),
                api_key_masked: maskSecret(raw.google_studio.api_key),
                model: raw.google_studio.model,
                custom_model: raw.google_studio.custom_model,
            },
            shiroharu_key: {
                has_key: Boolean(raw.shiroharu_key.api_key),
                api_key_masked: maskSecret(raw.shiroharu_key.api_key),
                endpoint_url: raw.shiroharu_key.endpoint_url,
                model: raw.shiroharu_key.model,
            },
        };
    }

    function saveProviders(payload) {
        const current = getProvidersRaw();
        const mergeKey = (incoming, oldVal) => {
            if (typeof incoming !== 'string') return oldVal;
            const trimmed = incoming.trim();
            if (!trimmed) return oldVal;
            if (trimmed.includes('...') || /^\*+$/.test(trimmed)) return oldVal;
            return trimmed;
        };

        if (['sandbase', 'google_studio', 'shiroharu_key', 'local'].includes(payload.active_provider)) {
            current.active_provider = payload.active_provider === 'local' ? 'shiroharu_key' : payload.active_provider;
        }
        if (payload.sandbase) {
            current.sandbase.api_key = mergeKey(payload.sandbase.api_key, current.sandbase.api_key);
            if (typeof payload.sandbase.base_url === 'string' && payload.sandbase.base_url.trim()) {
                current.sandbase.base_url = payload.sandbase.base_url.trim().replace(/\/+$/, '');
            }
            if (typeof payload.sandbase.model === 'string' && payload.sandbase.model.trim()) {
                current.sandbase.model = payload.sandbase.model.trim();
            }
        }
        if (payload.google_studio) {
            current.google_studio.api_key = mergeKey(payload.google_studio.api_key, current.google_studio.api_key);
            if (typeof payload.google_studio.model === 'string' && payload.google_studio.model.trim()) {
                current.google_studio.model = payload.google_studio.model.trim();
            }
            if (typeof payload.google_studio.custom_model === 'string') {
                current.google_studio.custom_model = payload.google_studio.custom_model.trim();
            }
        }
        if (payload.shiroharu_key) {
            current.shiroharu_key.api_key = mergeKey(payload.shiroharu_key.api_key, current.shiroharu_key.api_key);
            if (typeof payload.shiroharu_key.endpoint_url === 'string') {
                current.shiroharu_key.endpoint_url = payload.shiroharu_key.endpoint_url.trim().replace(/\/+$/, '');
            }
            if (typeof payload.shiroharu_key.model === 'string' && payload.shiroharu_key.model.trim()) {
                current.shiroharu_key.model = payload.shiroharu_key.model.trim();
            }
        }

        const accDir = getAccountDir();
        writeJsonSafe(path.join(accDir, 'providers.json'), {
            active_provider: current.active_provider,
            sandbase: {
                api_key_enc: encryptSecret(current.sandbase.api_key),
                base_url: current.sandbase.base_url,
                model: current.sandbase.model,
            },
            google_studio: {
                api_key_enc: encryptSecret(current.google_studio.api_key),
                model: current.google_studio.model,
                custom_model: current.google_studio.custom_model,
            },
            shiroharu_key: {
                api_key_enc: encryptSecret(current.shiroharu_key.api_key),
                endpoint_url: current.shiroharu_key.endpoint_url,
                model: current.shiroharu_key.model,
            },
        });
        return getPublicProviders();
    }

    // --- Projects ---
    function loadProjects() {
        const accDir = getAccountDir();
        const file = path.join(accDir, 'projects.json');
        const defaultWs = os.homedir();
        const data = readJsonSafe(file, {
            active_project_id: 'default-workspace',
            projects: [{
                id: 'default-workspace',
                name: path.basename(defaultWs) || 'Workspace',
                path: defaultWs,
                added_at: Date.now(),
            }],
        });
        if (!Array.isArray(data.projects) || data.projects.length === 0) {
            data.projects = [{
                id: 'default-workspace',
                name: path.basename(defaultWs) || 'Workspace',
                path: defaultWs,
                added_at: Date.now(),
            }];
            data.active_project_id = data.projects[0].id;
        }
        if (!data.projects.some(p => p.id === data.active_project_id)) {
            data.active_project_id = data.projects[0].id;
        }
        return data;
    }

    function saveProjects(data) {
        const accDir = getAccountDir();
        writeJsonSafe(path.join(accDir, 'projects.json'), data);
    }

    function addOrActivateProject(folderPath, customName) {
        const resolved = path.resolve(folderPath);
        if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
            throw new Error(`Folder tidak ditemukan: ${folderPath}`);
        }
        const data = loadProjects();
        let found = data.projects.find(p => path.resolve(p.path).toLowerCase() === resolved.toLowerCase());
        if (!found) {
            found = {
                id: 'proj-' + crypto.randomBytes(4).toString('hex'),
                name: (customName || path.basename(resolved) || resolved).trim(),
                path: resolved,
                added_at: Date.now(),
            };
            data.projects.unshift(found);
        }
        data.active_project_id = found.id;
        saveProjects(data);
        return { ...data, active_project: found };
    }

    function switchProject(projectId) {
        const data = loadProjects();
        const found = data.projects.find(p => p.id === projectId);
        if (!found) throw new Error('Project tidak ditemukan');
        data.active_project_id = found.id;
        saveProjects(data);
        return { ...data, active_project: found };
    }

    function removeProject(projectId) {
        const data = loadProjects();
        if (data.projects.length <= 1) return data;
        data.projects = data.projects.filter(p => p.id !== projectId);
        if (!data.projects.some(p => p.id === data.active_project_id)) {
            data.active_project_id = data.projects[0].id;
        }
        saveProjects(data);
        return data;
    }

    function getActiveProjectRoot() {
        const data = loadProjects();
        const active = data.projects.find(p => p.id === data.active_project_id) || data.projects[0];
        return active && active.path && fs.existsSync(active.path) ? active.path : os.homedir();
    }

    // --- Agent Settings ---
    function getAgentSettings() {
        const accDir = getAccountDir();
        const file = path.join(accDir, 'agent_settings.json');
        let installerDefaults = null;
        if (!fs.existsSync(file) && fs.existsSync(installerPermFile)) {
            installerDefaults = readJsonSafe(installerPermFile, null);
        }
        const defaults = {
            enabled: true,
            approval_mode: 'ask',
            allow_admin: Boolean(installerDefaults && installerDefaults.allow_admin),
            workspace_root: getActiveProjectRoot(),
            max_steps: 30,
        };
        const saved = readJsonSafe(file, defaults);
        const modeMap = { default: 'ask', turbo: 'auto_all', ask: 'ask', auto_safe: 'auto_safe', auto_all: 'auto_all' };
        saved.approval_mode = modeMap[String(saved.approval_mode || 'ask').toLowerCase()] || 'ask';
        saved.enabled = saved.enabled !== false;
        saved.allow_admin = Boolean(saved.allow_admin);
        saved.max_steps = Math.max(1, Math.min(50, parseInt(saved.max_steps || 30, 10) || 30));
        if (!saved.workspace_root || !fs.existsSync(saved.workspace_root)) {
            saved.workspace_root = getActiveProjectRoot();
        }
        return saved;
    }

    function saveAgentSettings(patch) {
        const cur = getAgentSettings();
        const modeMap = { default: 'ask', turbo: 'auto_all', ask: 'ask', auto_safe: 'auto_safe', auto_all: 'auto_all' };
        if (typeof patch.enabled === 'boolean') cur.enabled = patch.enabled;
        if (patch.approval_mode && modeMap[String(patch.approval_mode).toLowerCase()]) {
            cur.approval_mode = modeMap[String(patch.approval_mode).toLowerCase()];
        }
        if (typeof patch.allow_admin === 'boolean') cur.allow_admin = patch.allow_admin;
        if (typeof patch.workspace_root === 'string' && patch.workspace_root.trim()) {
            const ws = path.resolve(patch.workspace_root.trim());
            if (fs.existsSync(ws) && fs.statSync(ws).isDirectory()) {
                cur.workspace_root = ws;
            }
        }
        if (patch.max_steps !== undefined) {
            cur.max_steps = Math.max(1, Math.min(50, parseInt(patch.max_steps, 10) || 30));
        }
        const accDir = getAccountDir();
        writeJsonSafe(path.join(accDir, 'agent_settings.json'), cur);
        return cur;
    }

    // --- Privacy & App Settings (Disabled non-essentials by default) ---
    function getPrivacySettings() {
        const accDir = getAccountDir();
        const file = path.join(accDir, 'privacy.json');
        return readJsonSafe(file, {
            enable_training_logging: false,
            roleplay_enabled: false,
            notifications_enabled: true,
            ui_language: 'id',
        });
    }

    function savePrivacySettings(patch) {
        const cur = getPrivacySettings();
        if (typeof patch.enable_training_logging === 'boolean') cur.enable_training_logging = patch.enable_training_logging;
        if (typeof patch.roleplay_enabled === 'boolean') cur.roleplay_enabled = patch.roleplay_enabled;
        if (typeof patch.notifications_enabled === 'boolean') cur.notifications_enabled = patch.notifications_enabled;
        if (typeof patch.ui_language === 'string' && (patch.ui_language === 'id' || patch.ui_language === 'en')) {
            cur.ui_language = patch.ui_language;
        }
        const accDir = getAccountDir();
        writeJsonSafe(path.join(accDir, 'privacy.json'), cur);
        return cur;
    }

    // --- Sessions & History ---
    function getSessionsIndexPath() {
        return path.join(getAccountDir(), 'sessions_index.json');
    }

    function getSessionsDir() {
        return ensureDir(path.join(getAccountDir(), 'sessions'));
    }

    function loadSessionsState() {
        const idxPath = getSessionsIndexPath();
        let data = readJsonSafe(idxPath, null);
        if (!data || !Array.isArray(data.sessions) || data.sessions.length === 0) {
            const id = 'sess-' + crypto.randomBytes(6).toString('hex');
            data = {
                active_session_id: id,
                sessions: [{
                    id,
                    title: 'Obrolan Baru',
                    created_at: Date.now(),
                    updated_at: Date.now(),
                    pinned: false,
                    message_count: 0,
                }],
            };
            writeJsonSafe(idxPath, data);
        }
        if (!data.sessions.some(s => s.id === data.active_session_id)) {
            data.active_session_id = data.sessions[0].id;
            writeJsonSafe(idxPath, data);
        }
        return data;
    }

    function saveSessionsState(data) {
        writeJsonSafe(getSessionsIndexPath(), data);
    }

    function getSessionMessages(sessionId) {
        const file = path.join(getSessionsDir(), `${sessionId}.json`);
        return readJsonSafe(file, []);
    }

    function saveSessionMessages(sessionId, messages) {
        const file = path.join(getSessionsDir(), `${sessionId}.json`);
        writeJsonSafe(file, messages);
        const state = loadSessionsState();
        const item = state.sessions.find(s => s.id === sessionId);
        if (item) {
            item.updated_at = Date.now();
            item.message_count = messages.length;
            if ((!item.title || item.title === 'Obrolan Baru') && messages.length > 0) {
                const firstUser = messages.find(m => m.role === 'user');
                if (firstUser && firstUser.content) {
                    item.title = firstUser.content.replace(/\s+/g, ' ').trim().slice(0, 44) || 'Obrolan Baru';
                }
            }
            saveSessionsState(state);
        }
    }

    function createSession(title) {
        const state = loadSessionsState();
        const id = 'sess-' + crypto.randomBytes(6).toString('hex');
        const entry = {
            id,
            title: (title || 'Obrolan Baru').trim(),
            created_at: Date.now(),
            updated_at: Date.now(),
            pinned: false,
            message_count: 0,
        };
        state.sessions.unshift(entry);
        state.active_session_id = id;
        saveSessionsState(state);
        saveSessionMessages(id, []);
        return { session: entry, state };
    }

    function switchSession(sessionId) {
        const state = loadSessionsState();
        const found = state.sessions.find(s => s.id === sessionId);
        if (!found) return null;
        state.active_session_id = sessionId;
        saveSessionsState(state);
        return found;
    }

    function deleteSession(sessionId) {
        const state = loadSessionsState();
        state.sessions = state.sessions.filter(s => s.id !== sessionId);
        try {
            const f = path.join(getSessionsDir(), `${sessionId}.json`);
            if (fs.existsSync(f)) fs.unlinkSync(f);
        } catch (_) {}
        if (state.sessions.length === 0) {
            const id = 'sess-' + crypto.randomBytes(6).toString('hex');
            state.sessions.push({
                id,
                title: 'Obrolan Baru',
                created_at: Date.now(),
                updated_at: Date.now(),
                pinned: false,
                message_count: 0,
            });
            state.active_session_id = id;
        } else if (!state.sessions.some(s => s.id === state.active_session_id)) {
            state.active_session_id = state.sessions[0].id;
        }
        saveSessionsState(state);
        return state;
    }

    function renameSession(sessionId, title) {
        const state = loadSessionsState();
        const found = state.sessions.find(s => s.id === sessionId);
        if (found && title) {
            found.title = String(title).trim().slice(0, 80);
            saveSessionsState(state);
        }
        return state;
    }

    function pinSession(sessionId, pinned) {
        const state = loadSessionsState();
        const found = state.sessions.find(s => s.id === sessionId);
        if (found) {
            found.pinned = pinned !== undefined ? Boolean(pinned) : !found.pinned;
            saveSessionsState(state);
        }
        return state;
    }

    function getLocalApiKey() {
        if (fs.existsSync(keyFile)) {
            const existing = fs.readFileSync(keyFile, 'utf8').trim();
            if (existing) return existing;
        }
        const generated = 'shk-' + crypto.randomBytes(20).toString('hex');
        fs.writeFileSync(keyFile, generated, 'utf8');
        return generated;
    }

    function regenerateLocalApiKey() {
        const generated = 'shk-' + crypto.randomBytes(20).toString('hex');
        fs.writeFileSync(keyFile, generated, 'utf8');
        return generated;
    }

    return {
        baseDir,
        getAuthSession,
        saveOAuthConfig,
        getOAuthCredentials,
        setActiveAccount,
        clearActiveAccount,
        getProvidersRaw,
        getPublicProviders,
        saveProviders,
        loadProjects,
        addOrActivateProject,
        switchProject,
        removeProject,
        getActiveProjectRoot,
        getAgentSettings,
        saveAgentSettings,
        getPrivacySettings,
        savePrivacySettings,
        loadSessionsState,
        getSessionMessages,
        saveSessionMessages,
        createSession,
        switchSession,
        deleteSession,
        renameSession,
        pinSession,
        getLocalApiKey,
        regenerateLocalApiKey,
    };
}

module.exports = { createStore, DEFAULT_MODEL_DISPLAY };
