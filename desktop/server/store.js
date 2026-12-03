const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const DEFAULT_MODEL_DISPLAY = 'ShiroHaru-Lyra-Agent';
const DEV_EMAILS = new Set(['rendywidjaya9@gmail.com', 'rendywidjaya9@gmai.com']);
const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const FIVE_HOUR_LIMIT = 40;
const WEEKLY_LIMIT = 250;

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
        const account = (sess && sess.account) || null;
        const emailLower = String(account?.email || '').trim().toLowerCase();
        return {
            authenticated: Boolean(account && account.id),
            account,
            is_developer: DEV_EMAILS.has(emailLower),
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

    // --- Usage Quota (5-Hour Rolling + 7-Day Weekly + Developer Unlimited) ---
    function loadRawQuota() {
        const file = path.join(getAccountDir(), 'usage_quota.json');
        const now = Date.now();
        const cur = readJsonSafe(file, {
            five_hour_used: 0,
            five_hour_reset_at: now + FIVE_HOURS_MS,
            weekly_used: 0,
            weekly_reset_at: now + SEVEN_DAYS_MS,
        });
        let changed = false;
        if (!cur.five_hour_reset_at || now >= cur.five_hour_reset_at) {
            cur.five_hour_used = 0;
            cur.five_hour_reset_at = now + FIVE_HOURS_MS;
            changed = true;
        }
        if (!cur.weekly_reset_at || now >= cur.weekly_reset_at) {
            cur.weekly_used = 0;
            cur.weekly_reset_at = now + SEVEN_DAYS_MS;
            changed = true;
        }
        if (changed) writeJsonSafe(file, cur);
        return { file, cur };
    }

    function formatQuotaView(cur) {
        const auth = getAuthSession();
        const emailLower = String(auth.account?.email || '').trim().toLowerCase();
        const isDev = DEV_EMAILS.has(emailLower);
        const now = Date.now();
        if (isDev) {
            return {
                is_developer: true,
                unlimited: true,
                account_email: auth.account?.email || '',
                plan_label: 'Developer · Unlimited',
                five_hour: {
                    used: cur.five_hour_used || 0,
                    limit: null,
                    remaining: null,
                    percent_left: 100,
                    reset_at: null,
                    resets_in_ms: 0,
                },
                weekly: {
                    used: cur.weekly_used || 0,
                    limit: null,
                    remaining: null,
                    percent_left: 100,
                    reset_at: null,
                    resets_in_ms: 0,
                },
            };
        }
        const fhUsed = cur.five_hour_used || 0;
        const wkUsed = cur.weekly_used || 0;
        const fhRem = Math.max(0, FIVE_HOUR_LIMIT - fhUsed);
        const wkRem = Math.max(0, WEEKLY_LIMIT - wkUsed);
        return {
            is_developer: false,
            unlimited: false,
            account_email: auth.account?.email || '',
            plan_label: auth.authenticated ? 'ShiroHaru Standard' : 'Guest Plan',
            five_hour: {
                used: fhUsed,
                limit: FIVE_HOUR_LIMIT,
                remaining: fhRem,
                percent_left: Math.round((fhRem / FIVE_HOUR_LIMIT) * 100),
                reset_at: cur.five_hour_reset_at,
                resets_in_ms: Math.max(0, (cur.five_hour_reset_at || now) - now),
            },
            weekly: {
                used: wkUsed,
                limit: WEEKLY_LIMIT,
                remaining: wkRem,
                percent_left: Math.round((wkRem / WEEKLY_LIMIT) * 100),
                reset_at: cur.weekly_reset_at,
                resets_in_ms: Math.max(0, (cur.weekly_reset_at || now) - now),
            },
        };
    }

    function getUsageQuota() {
        const { cur } = loadRawQuota();
        return formatQuotaView(cur);
    }

    function consumeUsageQuota() {
        const { file, cur } = loadRawQuota();
        const auth = getAuthSession();
        const emailLower = String(auth.account?.email || '').trim().toLowerCase();
        if (DEV_EMAILS.has(emailLower)) {
            cur.five_hour_used = (cur.five_hour_used || 0) + 1;
            cur.weekly_used = (cur.weekly_used || 0) + 1;
            writeJsonSafe(file, cur);
            return { allowed: true, quota: formatQuotaView(cur) };
        }
        if ((cur.five_hour_used || 0) >= FIVE_HOUR_LIMIT) {
            return {
                allowed: false,
                reason: 'Kuota 5 jam Anda telah habis. Reset otomatis pada ' + new Date(cur.five_hour_reset_at).toLocaleString(),
                quota: formatQuotaView(cur),
            };
        }
        if ((cur.weekly_used || 0) >= WEEKLY_LIMIT) {
            return {
                allowed: false,
                reason: 'Kuota mingguan (7 hari) Anda telah habis. Reset otomatis pada ' + new Date(cur.weekly_reset_at).toLocaleString(),
                quota: formatQuotaView(cur),
            };
        }
        cur.five_hour_used = (cur.five_hour_used || 0) + 1;
        cur.weekly_used = (cur.weekly_used || 0) + 1;
        writeJsonSafe(file, cur);
        return { allowed: true, quota: formatQuotaView(cur) };
    }

    // --- API Keys (Sandbase AI, Google AI Studio + Auto-Switch, ShiroHaru-KEY) ---
    function getProvidersRaw() {
        const accDir = getAccountDir();
        const file = path.join(accDir, 'providers.json');
        const fallback = {
            active_provider: 'shiroharu_key',
            sandbase: { api_key_enc: '', base_url: 'https://api.sandbase.ai/v1', model: 'sandbase-pro' },
            google_studio: { api_key_enc: '', model: 'gemini-3.8-flash', custom_model: '', auto_switch_model: true },
            shiroharu_key: { api_key_enc: '', endpoint_url: '', model: DEFAULT_MODEL_DISPLAY },
        };
        const raw = readJsonSafe(file, fallback);
        return {
            active_provider: raw.active_provider || 'shiroharu_key',
            sandbase: {
                api_key: decryptSecret(raw.sandbase?.api_key_enc || raw.sandbase?.api_key || ''),
                base_url: (raw.sandbase?.base_url || 'https://api.sandbase.ai/v1').trim(),
                model: (raw.sandbase?.model || 'sandbase-pro').trim(),
            },
            google_studio: {
                api_key: decryptSecret(raw.google_studio?.api_key_enc || raw.google_studio?.api_key || ''),
                model: (raw.google_studio?.model || 'gemini-3.8-flash').trim(),
                custom_model: (raw.google_studio?.custom_model || '').trim(),
                auto_switch_model: raw.google_studio?.auto_switch_model !== false,
            },
            shiroharu_key: {
                api_key: decryptSecret(raw.shiroharu_key?.api_key_enc || raw.shiroharu_key?.api_key || ''),
                endpoint_url: (raw.shiroharu_key?.endpoint_url || '').trim(),
                model: (raw.shiroharu_key?.model || DEFAULT_MODEL_DISPLAY).trim(),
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
                auto_switch_model: raw.google_studio.auto_switch_model !== false,
            },
            shiroharu_key: {
                has_key: Boolean(raw.shiroharu_key.api_key),
                api_key_masked: maskSecret(raw.shiroharu_key.api_key),
                endpoint_url: raw.shiroharu_key.endpoint_url,
                model: raw.shiroharu_key.model,
            },
        };
    }

    function providerIsConfigured(current, id) {
        if (id === 'google_studio') return Boolean(current.google_studio?.api_key);
        if (id === 'sandbase') return Boolean(current.sandbase?.api_key);
        if (id === 'shiroharu_key') return Boolean(current.shiroharu_key?.api_key && current.shiroharu_key?.endpoint_url);
        return false;
    }

    function saveProviders(payload) {
        const current = getProvidersRaw();
        const mergeKey = (incoming, oldVal) => {
            if (typeof incoming !== 'string') return oldVal;
            const trimmed = incoming.replace(/[\r\n]/g, '').trim();
            if (!trimmed) return oldVal;
            if (trimmed.includes('...') || /^\*+$/.test(trimmed)) return oldVal;
            return trimmed;
        };

        let newlyConfigured = null;
        if (payload.sandbase) {
            const newK = mergeKey(payload.sandbase.api_key, current.sandbase.api_key);
            if (newK && newK !== current.sandbase.api_key) newlyConfigured = 'sandbase';
            current.sandbase.api_key = newK;
            if (typeof payload.sandbase.base_url === 'string' && payload.sandbase.base_url.trim()) {
                current.sandbase.base_url = payload.sandbase.base_url.trim().replace(/\/+$/, '');
            }
            if (typeof payload.sandbase.model === 'string' && payload.sandbase.model.trim()) {
                current.sandbase.model = payload.sandbase.model.trim();
            }
        }
        if (payload.google_studio) {
            const newK = mergeKey(payload.google_studio.api_key, current.google_studio.api_key);
            if (newK && newK !== current.google_studio.api_key) newlyConfigured = 'google_studio';
            current.google_studio.api_key = newK;
            if (typeof payload.google_studio.model === 'string' && payload.google_studio.model.trim()) {
                current.google_studio.model = payload.google_studio.model.trim();
            }
            if (typeof payload.google_studio.custom_model === 'string') {
                current.google_studio.custom_model = payload.google_studio.custom_model.trim();
            }
            if (typeof payload.google_studio.auto_switch_model === 'boolean') {
                current.google_studio.auto_switch_model = payload.google_studio.auto_switch_model;
            }
        }
        if (payload.shiroharu_key) {
            const newK = mergeKey(payload.shiroharu_key.api_key, current.shiroharu_key.api_key);
            if (newK && newK !== current.shiroharu_key.api_key) newlyConfigured = 'shiroharu_key';
            current.shiroharu_key.api_key = newK;
            if (typeof payload.shiroharu_key.endpoint_url === 'string') {
                current.shiroharu_key.endpoint_url = payload.shiroharu_key.endpoint_url.trim().replace(/\/+$/, '');
            }
            if (typeof payload.shiroharu_key.model === 'string' && payload.shiroharu_key.model.trim()) {
                current.shiroharu_key.model = payload.shiroharu_key.model.trim();
            }
        }

        if (['sandbase', 'google_studio', 'shiroharu_key', 'local'].includes(payload.active_provider)) {
            const requested = payload.active_provider === 'local' ? 'shiroharu_key' : payload.active_provider;
            if (!providerIsConfigured(current, requested) && newlyConfigured && providerIsConfigured(current, newlyConfigured)) {
                current.active_provider = newlyConfigured;
            } else {
                current.active_provider = requested;
            }
        } else if (newlyConfigured && !providerIsConfigured(current, current.active_provider)) {
            current.active_provider = newlyConfigured;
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
                auto_switch_model: current.google_studio.auto_switch_model,
            },
            shiroharu_key: {
                api_key_enc: encryptSecret(current.shiroharu_key.api_key),
                endpoint_url: current.shiroharu_key.endpoint_url,
                model: current.shiroharu_key.model,
            },
        });
        return getPublicProviders();
    }

    // --- Projects (Strict Per-Project Session Isolation) ---
    function loadProjects() {
        const accDir = getAccountDir();
        const file = path.join(accDir, 'projects.json');
        if (!fs.existsSync(file)) {
            const defaultWs = os.homedir();
            const initData = {
                active_project_id: 'default-workspace',
                projects: [{
                    id: 'default-workspace',
                    name: path.basename(defaultWs) || 'Workspace',
                    path: defaultWs,
                    added_at: Date.now(),
                }],
            };
            writeJsonSafe(file, initData);
            return initData;
        }
        const data = readJsonSafe(file, { active_project_id: null, projects: [] });
        if (!Array.isArray(data.projects)) data.projects = [];
        if (data.projects.length === 0) {
            data.active_project_id = null;
        } else if (!data.projects.some(p => p.id === data.active_project_id)) {
            data.active_project_id = data.projects[0].id;
        }
        return data;
    }

    function saveProjects(data) {
        const accDir = getAccountDir();
        writeJsonSafe(path.join(accDir, 'projects.json'), data);
    }

    function getActiveProjectId() {
        const data = loadProjects();
        return data.active_project_id || 'unassigned';
    }

    function getActiveProjectRoot() {
        const data = loadProjects();
        const active = data.projects.find(p => p.id === data.active_project_id) || data.projects[0];
        return active && active.path && fs.existsSync(active.path) ? active.path : os.homedir();
    }

    // --- Per-Project Sessions & History ---
    function getSessionsIndexPath() {
        return path.join(getAccountDir(), 'sessions_index.json');
    }

    function getSessionsDir() {
        return ensureDir(path.join(getAccountDir(), 'sessions'));
    }

    function loadRawSessionsStore() {
        const idxPath = getSessionsIndexPath();
        let data = readJsonSafe(idxPath, null);
        if (!data || !Array.isArray(data.sessions)) {
            data = { active_session_id: null, active_by_project: {}, sessions: [] };
        }
        if (!data.active_by_project || typeof data.active_by_project !== 'object') {
            data.active_by_project = {};
        }
        const curProjId = getActiveProjectId();
        let migrated = false;
        for (const s of data.sessions) {
            if (!s.project_id) {
                s.project_id = curProjId;
                migrated = true;
            }
        }
        if (migrated) writeJsonSafe(idxPath, data);
        return data;
    }

    function saveRawSessionsStore(data) {
        writeJsonSafe(getSessionsIndexPath(), data);
    }

    function loadSessionsState(projectIdOverride = null) {
        const targetProjId = projectIdOverride || getActiveProjectId();
        const raw = loadRawSessionsStore();
        let projSessions = raw.sessions.filter(s => s.project_id === targetProjId);

        if (projSessions.length === 0) {
            const id = 'sess-' + crypto.randomBytes(6).toString('hex');
            const fresh = {
                id,
                project_id: targetProjId,
                title: 'New Conversation',
                created_at: Date.now(),
                updated_at: Date.now(),
                pinned: false,
                message_count: 0,
            };
            raw.sessions.unshift(fresh);
            raw.active_by_project[targetProjId] = id;
            raw.active_session_id = id;
            saveRawSessionsStore(raw);
            saveSessionMessages(id, []);
            projSessions = [fresh];
        }

        let activeId = raw.active_by_project[targetProjId];
        if (!activeId || !projSessions.some(s => s.id === activeId)) {
            activeId = projSessions[0].id;
            raw.active_by_project[targetProjId] = activeId;
            raw.active_session_id = activeId;
            saveRawSessionsStore(raw);
        }

        return {
            active_project_id: targetProjId,
            active_session_id: activeId,
            sessions: projSessions,
        };
    }

    function getSessionMessages(sessionId) {
        if (!sessionId) return [];
        const file = path.join(getSessionsDir(), `${sessionId}.json`);
        return readJsonSafe(file, []);
    }

    function saveSessionMessages(sessionId, messages) {
        const file = path.join(getSessionsDir(), `${sessionId}.json`);
        writeJsonSafe(file, messages);
        const raw = loadRawSessionsStore();
        const item = raw.sessions.find(s => s.id === sessionId);
        if (item) {
            item.updated_at = Date.now();
            item.message_count = messages.length;
            if ((!item.title || item.title === 'New Conversation' || item.title === 'Obrolan Baru') && messages.length > 0) {
                const firstUser = messages.find(m => m.role === 'user');
                if (firstUser && firstUser.content) {
                    item.title = firstUser.content.replace(/\s+/g, ' ').trim().slice(0, 44) || 'New Conversation';
                }
            }
            saveRawSessionsStore(raw);
        }
    }

    function createSession(title, projectIdOverride = null) {
        const targetProjId = projectIdOverride || getActiveProjectId();
        const raw = loadRawSessionsStore();
        const id = 'sess-' + crypto.randomBytes(6).toString('hex');
        const entry = {
            id,
            project_id: targetProjId,
            title: (title || 'New Conversation').trim(),
            created_at: Date.now(),
            updated_at: Date.now(),
            pinned: false,
            message_count: 0,
        };
        raw.sessions.unshift(entry);
        raw.active_by_project[targetProjId] = id;
        raw.active_session_id = id;
        saveRawSessionsStore(raw);
        saveSessionMessages(id, []);
        return { session: entry, state: loadSessionsState(targetProjId) };
    }

    function switchSession(sessionId) {
        const raw = loadRawSessionsStore();
        const found = raw.sessions.find(s => s.id === sessionId);
        if (!found) return null;
        const projId = found.project_id || getActiveProjectId();
        raw.active_by_project[projId] = sessionId;
        raw.active_session_id = sessionId;
        saveRawSessionsStore(raw);
        return found;
    }

    function deleteSession(sessionId) {
        const raw = loadRawSessionsStore();
        const target = raw.sessions.find(s => s.id === sessionId);
        const projId = (target && target.project_id) || getActiveProjectId();
        raw.sessions = raw.sessions.filter(s => s.id !== sessionId);
        try {
            const f = path.join(getSessionsDir(), `${sessionId}.json`);
            if (fs.existsSync(f)) fs.unlinkSync(f);
        } catch (_) {}
        if (raw.active_by_project[projId] === sessionId) {
            delete raw.active_by_project[projId];
        }
        saveRawSessionsStore(raw);
        return loadSessionsState(projId);
    }

    function clearAllSessions(projectIdOverride = null) {
        const targetProjId = projectIdOverride || getActiveProjectId();
        const raw = loadRawSessionsStore();
        const toDelete = raw.sessions.filter(s => s.project_id === targetProjId);
        for (const s of toDelete) {
            try {
                const f = path.join(getSessionsDir(), `${s.id}.json`);
                if (fs.existsSync(f)) fs.unlinkSync(f);
            } catch (_) {}
        }
        raw.sessions = raw.sessions.filter(s => s.project_id !== targetProjId);
        delete raw.active_by_project[targetProjId];
        saveRawSessionsStore(raw);
        return loadSessionsState(targetProjId);
    }

    function renameSession(sessionId, title) {
        const raw = loadRawSessionsStore();
        const found = raw.sessions.find(s => s.id === sessionId);
        const projId = (found && found.project_id) || getActiveProjectId();
        if (found && title) {
            found.title = String(title).trim().slice(0, 80);
            saveRawSessionsStore(raw);
        }
        return loadSessionsState(projId);
    }

    function pinSession(sessionId, pinned) {
        const raw = loadRawSessionsStore();
        const found = raw.sessions.find(s => s.id === sessionId);
        const projId = (found && found.project_id) || getActiveProjectId();
        if (found) {
            found.pinned = pinned !== undefined ? Boolean(pinned) : !found.pinned;
            saveRawSessionsStore(raw);
        }
        return loadSessionsState(projId);
    }

    function addOrActivateProject(folderPath, customName) {
        const resolved = path.resolve(folderPath);
        if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
            throw new Error(`Folder not found: ${folderPath}`);
        }
        const data = loadProjects();
        let found = data.projects.find(p => path.resolve(p.path).toLowerCase() === resolved.toLowerCase());
        let isBrandNew = false;
        if (!found) {
            isBrandNew = true;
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

        // Isolated per-project session: newly opened project always creates a brand-new conversation!
        const sessState = isBrandNew
            ? createSession('New Conversation', found.id).state
            : loadSessionsState(found.id);

        return {
            ...data,
            active_project: found,
            sessions_state: sessState,
        };
    }

    function switchProject(projectId) {
        const data = loadProjects();
        const found = data.projects.find(p => p.id === projectId);
        if (!found) throw new Error('Project not found');
        data.active_project_id = found.id;
        saveProjects(data);
        return {
            ...data,
            active_project: found,
            sessions_state: loadSessionsState(found.id),
        };
    }

    function removeProject(projectId) {
        const data = loadProjects();
        data.projects = data.projects.filter(p => p.id !== projectId);
        if (data.projects.length === 0) {
            data.active_project_id = null;
        } else if (!data.projects.some(p => p.id === data.active_project_id)) {
            data.active_project_id = data.projects[0].id;
        }
        saveProjects(data);
        const sessState = loadSessionsState(data.active_project_id || 'unassigned');
        return { ...data, sessions_state: sessState };
    }

    // --- Agent Settings & Extended Agent Capabilities ---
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

    function getAgentPrefs() {
        const file = path.join(getAccountDir(), 'agent_prefs.json');
        return readJsonSafe(file, {
            auto_verify_self_heal: true,
            auto_file_snapshots: true,
            auto_compact_context: true,
            deep_workspace_index: true,
            auto_open_artifacts: true,
            native_os_notifications: true,
            terminal_timeout_sec: 120,
            command_denylist: [],
        });
    }

    function saveAgentPrefs(patch) {
        const cur = getAgentPrefs();
        const boolKeys = [
            'auto_verify_self_heal',
            'auto_file_snapshots',
            'auto_compact_context',
            'deep_workspace_index',
            'auto_open_artifacts',
            'native_os_notifications',
        ];
        for (const k of boolKeys) {
            if (typeof patch[k] === 'boolean') cur[k] = patch[k];
        }
        if (patch.terminal_timeout_sec !== undefined) {
            cur.terminal_timeout_sec = Math.max(10, Math.min(600, parseInt(patch.terminal_timeout_sec, 10) || 120));
        }
        if (Array.isArray(patch.command_denylist)) {
            cur.command_denylist = patch.command_denylist.map(x => String(x).trim()).filter(Boolean);
        }
        writeJsonSafe(path.join(getAccountDir(), 'agent_prefs.json'), cur);
        return cur;
    }

    // --- Automations ---
    function loadAutomations() {
        const file = path.join(getAccountDir(), 'automations.json');
        const list = readJsonSafe(file, []);
        return Array.isArray(list) ? list : [];
    }

    function saveAutomation(item) {
        const list = loadAutomations();
        const intervalMin = Math.max(1, Math.min(10080, parseInt(item.interval_minutes || 60, 10) || 60));
        if (item.id) {
            const idx = list.findIndex(x => x.id === item.id);
            if (idx >= 0) {
                const updated = {
                    ...list[idx],
                    name: item.name !== undefined ? String(item.name).trim() : list[idx].name,
                    prompt: item.prompt !== undefined ? String(item.prompt).trim() : list[idx].prompt,
                    interval_minutes: item.interval_minutes !== undefined ? intervalMin : list[idx].interval_minutes,
                    enabled: item.enabled !== undefined ? Boolean(item.enabled) : list[idx].enabled,
                    workspace: item.workspace !== undefined ? String(item.workspace) : list[idx].workspace,
                };
                if (updated.enabled && !updated.next_run_at) {
                    updated.next_run_at = Date.now() + updated.interval_minutes * 60000;
                }
                list[idx] = updated;
                writeJsonSafe(path.join(getAccountDir(), 'automations.json'), list);
                return updated;
            }
        }
        const entry = {
            id: 'auto-' + crypto.randomBytes(5).toString('hex'),
            name: String(item.name || 'Scheduled Agent Task').trim(),
            prompt: String(item.prompt || '').trim(),
            interval_minutes: intervalMin,
            enabled: item.enabled !== false,
            workspace: String(item.workspace || getActiveProjectRoot()),
            created_at: Date.now(),
            last_run_at: null,
            next_run_at: item.enabled !== false ? Date.now() + intervalMin * 60000 : null,
            last_status: 'idle',
            last_output: '',
        };
        list.unshift(entry);
        writeJsonSafe(path.join(getAccountDir(), 'automations.json'), list);
        return entry;
    }

    function deleteAutomation(id) {
        const list = loadAutomations().filter(x => x.id !== id);
        writeJsonSafe(path.join(getAccountDir(), 'automations.json'), list);
        return list;
    }

    function recordAutomationRun(id, { status, output, run_at }) {
        const list = loadAutomations();
        const found = list.find(x => x.id === id);
        if (!found) return null;
        const ts = run_at || Date.now();
        found.last_run_at = ts;
        found.next_run_at = found.enabled ? ts + (found.interval_minutes || 60) * 60000 : null;
        found.last_status = status || 'done';
        found.last_output = String(output || '').slice(0, 4000);
        writeJsonSafe(path.join(getAccountDir(), 'automations.json'), list);
        return found;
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
        getAccountDir,
        getAuthSession,
        saveOAuthConfig,
        getOAuthCredentials,
        setActiveAccount,
        clearActiveAccount,
        getUsageQuota,
        consumeUsageQuota,
        getProvidersRaw,
        getPublicProviders,
        saveProviders,
        loadProjects,
        addOrActivateProject,
        switchProject,
        removeProject,
        getActiveProjectId,
        getActiveProjectRoot,
        getAgentSettings,
        saveAgentSettings,
        getAgentPrefs,
        saveAgentPrefs,
        loadAutomations,
        saveAutomation,
        deleteAutomation,
        recordAutomationRun,
        getPrivacySettings,
        savePrivacySettings,
        loadSessionsState,
        getSessionMessages,
        saveSessionMessages,
        createSession,
        switchSession,
        deleteSession,
        clearAllSessions,
        renameSession,
        pinSession,
        getLocalApiKey,
        regenerateLocalApiKey,
    };
}

module.exports = { createStore, DEFAULT_MODEL_DISPLAY, DEV_EMAILS };
