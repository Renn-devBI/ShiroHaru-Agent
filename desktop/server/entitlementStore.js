const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { LLMError } = require('./llmError');

const DEFAULT_TIERS = Object.freeze({
    low: { id: 'low', label: 'Low', tokens: 190000, max_output: 2048, thinking_mode: 'off', max_history_turns: 16, top_k: 20, default_model_id: 'gemini-flash' },
    medium: { id: 'medium', label: 'Medium', tokens: 262144, max_output: 4096, thinking_mode: 'light', max_history_turns: 32, top_k: 30, default_model_id: 'gemini-flash' },
    high: { id: 'high', label: 'High', tokens: 500000, max_output: 16384, thinking_mode: 'standard', max_history_turns: 64, top_k: 40, default_model_id: 'gemini-high' },
    extra_high: { id: 'extra_high', label: 'Extra High', tokens: 700000, max_output: 24576, thinking_mode: 'deep', max_history_turns: 128, top_k: 40, default_model_id: 'shiroharu-lyra2' },
    ultra_high: { id: 'ultra_high', label: 'Ultra High', tokens: 1000000, max_output: 32768, thinking_mode: 'ultra', max_history_turns: null, top_k: 50, default_model_id: 'shiroharu-lyra2' },
    orchestrator: { id: 'orchestrator', label: 'Orchestrator (Auto)', tokens: 262144, max_output: 16384, thinking_mode: 'auto', max_history_turns: null, top_k: 40, is_orchestrator: true, default_model_id: 'shiroharu-lyra2' },
});

const DEFAULT_FALLBACK_MODELS = Object.freeze([
    {
        id: 'shiroharu-lyra2',
        label: 'ShiroHaru-Lyra-2',
        provider: 'shiroharu',
        tier: 'shiroharu',
        context_tiers: ['low', 'medium', 'high', 'extra_high', 'ultra_high', 'orchestrator'],
        personal_key_allowed: false,
        max_output_tokens: 32768,
        context_window: 1000000,
        supports: { tools: true, vision: true },
        variants: [
            { id: 'ShiroHaru-Lyra-2-Agent', label: 'ShiroHaru-Lyra-2 Agent' },
            { id: 'ShiroHaru-Lyra-2-Fast', label: 'ShiroHaru-Lyra-2 Fast' },
            { id: 'ShiroHaru-Lyra-2-Deep', label: 'ShiroHaru-Lyra-2 Deep' },
        ],
        access: 'locked',
        expires_at: null,
    },
    {
        id: 'shiroharu',
        label: 'ShiroHaru-Lyra',
        provider: 'shiroharu',
        tier: 'shiroharu',
        context_tiers: ['low', 'medium', 'high', 'extra_high', 'ultra_high', 'orchestrator'],
        personal_key_allowed: false,
        max_output_tokens: 32768,
        context_window: 500000,
        supports: { tools: true, vision: false },
        variants: [
            { id: 'ShiroHaru-Lyra-Agent', label: 'ShiroHaru-Lyra Agent' },
            { id: 'ShiroHaru-Lyra-Fast', label: 'ShiroHaru-Lyra Fast' },
            { id: 'ShiroHaru-Lyra-Deep', label: 'ShiroHaru-Lyra Deep' },
        ],
        access: 'locked',
        expires_at: null,
    },
    {
        id: 'gemini-high',
        label: 'Gemini High',
        provider: 'gemini',
        tier: 'gemini_high',
        context_tiers: ['high', 'extra_high', 'ultra_high'],
        personal_key_allowed: true,
        max_output_tokens: 32768,
        context_window: 1000000,
        supports: { tools: true, vision: true },
        variants: [
            { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon' },
            { id: 'gemini-4-neon', label: 'Gemini 4 Neon' },
            { id: 'gemini-4-argon', label: 'Gemini 4 Argon' },
            { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen' },
            { id: 'gemini-3.1-pro-preview', label: 'Gemini 3.1 Pro Preview' },
            { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro' },
        ],
        access: 'locked',
        expires_at: null,
    },
    {
        id: 'gemini-flash',
        label: 'Gemini Flash',
        provider: 'gemini',
        tier: 'gemini_standard',
        context_tiers: ['low', 'medium', 'high'],
        personal_key_allowed: true,
        max_output_tokens: 16384,
        context_window: 1000000,
        supports: { tools: true, vision: true },
        variants: [
            { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash' },
            { id: 'gemini-3.6-flash', label: 'Gemini 3.6 Flash' },
            { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite' },
            { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash' },
            { id: 'gemini-2.5-flash-lite', label: 'Gemini 2.5 Flash-Lite' },
            { id: 'gemini-2.0-flash', label: 'Gemini 2.0 Flash' },
            { id: 'gemini-2.0-flash-lite', label: 'Gemini 2.0 Flash-Lite' },
        ],
        access: 'locked',
        expires_at: null,
    },
    {
        id: 'sandbase',
        label: 'Sandbase AI',
        provider: 'sandbase',
        tier: 'sandbase',
        context_tiers: ['low', 'medium', 'high', 'extra_high', 'ultra_high'],
        personal_key_allowed: true,
        max_output_tokens: 16384,
        context_window: 131072,
        supports: { tools: true, vision: false },
        variants: [
            { id: 'deepseek/deepseek-v4.1-flash:free', label: 'Sandbase Fast' },
            { id: 'deepseek/deepseek-v4-flash', label: 'Sandbase Standard' },
            { id: 'deepseek/deepseek-r1', label: 'Sandbase Reasoning' },
        ],
        access: 'locked',
        expires_at: null,
    },
]);

function clone(v) {
    return JSON.parse(JSON.stringify(v));
}

function normalizeServerModel(m) {
    if (!m || !m.id) return null;
    const baseDef = DEFAULT_FALLBACK_MODELS.find(x => x.id === m.id);
    const personalAllowed = Boolean(m.personal_key_allowed ?? m.byok_allowed ?? baseDef?.personal_key_allowed);
    return {
        ...baseDef,
        ...m,
        personal_key_allowed: personalAllowed,
        context_tiers: Array.isArray(m.context_tiers) && m.context_tiers.length
            ? m.context_tiers
            : (baseDef?.context_tiers || ['low', 'medium', 'high', 'extra_high', 'ultra_high']),
        variants: Array.isArray(m.variants) && m.variants.length
            ? m.variants
            : (baseDef?.variants || []),
        max_output_tokens: Number(m.max_output_tokens || baseDef?.max_output_tokens || 16384),
        context_window: Number(m.context_window || baseDef?.context_window || 500000),
    };
}

function createEntitlementStore({ authManager, userDataDir = '', fetchImpl = null, internetCheckImpl = null, syncIntervalMs = 60 * 1000 }) {
    const emitter = new EventEmitter();
    const doFetch = fetchImpl || global.fetch;
    const cacheFilePath = userDataDir ? path.join(userDataDir, 'entitlements_cache.json') : '';

    async function checkUserInternetOnline() {
        if (typeof internetCheckImpl === 'function') {
            try { return Boolean(await internetCheckImpl()); } catch (_) { return false; }
        }
        const probes = ['https://connectivitycheck.gstatic.com/generate_204', 'https://www.google.com/generate_204'];
        for (const url of probes) {
            const ctrl = new AbortController();
            const to = setTimeout(() => ctrl.abort(), 2500);
            try {
                await doFetch(url, { method: 'HEAD', signal: ctrl.signal });
                clearTimeout(to);
                return true;
            } catch (_) {
                clearTimeout(to);
            }
        }
        return false;
    }

    function readCachedPayload() {
        if (!cacheFilePath) return null;
        try {
            if (!fs.existsSync(cacheFilePath)) return null;
            const parsed = JSON.parse(fs.readFileSync(cacheFilePath, 'utf8'));
            if (parsed && typeof parsed === 'object' && parsed.user && Array.isArray(parsed.models)) {
                return parsed;
            }
        } catch (_) {}
        return null;
    }

    function writeCachedPayload(payload) {
        if (!cacheFilePath) return;
        try {
            fs.mkdirSync(path.dirname(cacheFilePath), { recursive: true });
            if (!payload) {
                if (fs.existsSync(cacheFilePath)) fs.unlinkSync(cacheFilePath);
                return;
            }
            fs.writeFileSync(cacheFilePath, JSON.stringify({
                user: payload.user || null,
                entitlements: payload.entitlements || {},
                tiers: payload.tiers || clone(DEFAULT_TIERS),
                models: payload.models || [],
                subscribe_info: payload.subscribe_info || '',
                discord_oauth_enabled: Boolean(payload.discord_oauth_enabled),
                discord_invite_url: payload.discord_invite_url || '',
                server_time: payload.server_time || null,
                cached_at: new Date().toISOString(),
            }, null, 2), 'utf8');
        } catch (_) {}
    }

    let state = {
        user: null,
        entitlements: {},
        tiers: clone(DEFAULT_TIERS),
        models: clone(DEFAULT_FALLBACK_MODELS),
        subscribe_info: 'Hubungi admin ShiroHaru melalui Discord untuk aktivasi atau perpanjangan paket Paid.',
        server_time: null,
        last_synced_at: null,
        offline: false,
        network_offline: false,
        needs_relogin: false,
        sync_error: null,
        banned: false,
        ban_reason: '',
        discord_oauth_enabled: false,
        discord_invite_url: '',
    };

    if (authManager && typeof authManager.isAuthenticated === 'function' && authManager.isAuthenticated()) {
        const cached = readCachedPayload();
        if (cached) {
            const isCachedBanned = Boolean(cached.user?.banned);
            const nowMs = Date.now();
            const isOwner = cached.user?.role === 'owner';
            const validatedModels = (cached.models.length ? cached.models : clone(DEFAULT_FALLBACK_MODELS))
                .map(normalizeServerModel)
                .filter(Boolean)
                .map(m => {
                    if (isCachedBanned) return { ...m, access: 'locked', banned: true };
                    if (!isOwner && m.access === 'server' && m.expires_at) {
                        const expMs = Date.parse(m.expires_at);
                        if (Number.isFinite(expMs) && expMs <= nowMs) {
                            return { ...m, access: 'locked' };
                        }
                    }
                    return m;
                });
            state = {
                ...state,
                user: cached.user,
                entitlements: isCachedBanned ? {} : (cached.entitlements || {}),
                tiers: cached.tiers && typeof cached.tiers === 'object' ? cached.tiers : clone(DEFAULT_TIERS),
                models: validatedModels,
                subscribe_info: cached.subscribe_info || state.subscribe_info,
                discord_oauth_enabled: Boolean(cached.discord_oauth_enabled),
                discord_invite_url: cached.discord_invite_url || '',
                server_time: cached.server_time || null,
                banned: isCachedBanned,
                ban_reason: isCachedBanned ? String(cached.user?.ban_reason || '') : '',
            };
        }
    }

    let syncInFlight = null;
    let pollTimer = null;

    function getState() {
        return clone(state);
    }

    function getModelMap() {
        const map = {};
        for (const m of state.models) {
            if (m && m.id) map[m.id] = { ...m };
        }
        return map;
    }

    function markBanned(reason) {
        const cleanReason = String(reason || 'Akun Anda diblokir karena melanggar Terms of Service ShiroHaru.').trim();
        state = {
            ...state,
            user: state.user ? { ...state.user, banned: true, ban_reason: cleanReason } : { banned: true, ban_reason: cleanReason, plan: 'banned', role: 'user' },
            entitlements: {},
            models: (Array.isArray(state.models) && state.models.length ? state.models : clone(DEFAULT_FALLBACK_MODELS)).map(m => ({
                ...m,
                access: 'locked',
                banned: true,
            })),
            banned: true,
            ban_reason: cleanReason,
            offline: false,
            network_offline: false,
            needs_relogin: false,
            sync_error: cleanReason,
            last_synced_at: new Date().toISOString(),
        };
        emitter.emit('entitlements:changed', getState());
        return getState();
    }

    function applyServerPayload(payload) {
        if (!payload || typeof payload !== 'object') return getState();
        const isBanned = Boolean(payload.user?.banned);
        const banReason = isBanned
            ? String(payload.user?.ban_reason || 'Akun Anda diblokir karena melanggar Terms of Service ShiroHaru.')
            : '';
        const nextModels = Array.isArray(payload.models) && payload.models.length
            ? payload.models.map(normalizeServerModel).filter(Boolean)
            : clone(DEFAULT_FALLBACK_MODELS);
        if (isBanned) {
            for (const m of nextModels) {
                m.access = 'locked';
                m.banned = true;
            }
        }
        const nextTiers = payload.tiers && typeof payload.tiers === 'object' && Object.keys(payload.tiers).length > 0
            ? clone(payload.tiers)
            : state.tiers;

        state = {
            user: payload.user || null,
            entitlements: isBanned ? {} : (payload.entitlements || {}),
            tiers: nextTiers,
            models: nextModels,
            subscribe_info: String(payload.subscribe_info || state.subscribe_info || ''),
            discord_oauth_enabled: typeof payload.discord_oauth_enabled === 'boolean' ? payload.discord_oauth_enabled : Boolean(state.discord_oauth_enabled),
            discord_invite_url: typeof payload.discord_invite_url === 'string' ? payload.discord_invite_url : (state.discord_invite_url || ''),
            server_time: payload.server_time || new Date().toISOString(),
            last_synced_at: new Date().toISOString(),
            offline: false,
            network_offline: false,
            needs_relogin: false,
            sync_error: isBanned ? banReason : null,
            banned: isBanned,
            ban_reason: banReason,
        };
        if (state.user) writeCachedPayload(state);
        emitter.emit('entitlements:changed', getState());
        return getState();
    }

    function resetToSignedOut({ preserveBan = false } = {}) {
        const keepBan = Boolean(preserveBan && state.banned);
        const keepReason = keepBan ? state.ban_reason : '';
        writeCachedPayload(null);
        state = {
            user: null,
            entitlements: {},
            tiers: clone(DEFAULT_TIERS),
            models: clone(DEFAULT_FALLBACK_MODELS).map(m => keepBan ? { ...m, access: 'locked', banned: true } : m),
            subscribe_info: state.subscribe_info,
            server_time: null,
            last_synced_at: null,
            offline: false,
            network_offline: false,
            needs_relogin: false,
            sync_error: keepBan ? keepReason : null,
            banned: keepBan,
            ban_reason: keepReason,
            discord_oauth_enabled: Boolean(state.discord_oauth_enabled),
            discord_invite_url: state.discord_invite_url || '',
        };
        emitter.emit('entitlements:changed', getState());
        return getState();
    }

    async function sync({ reason = 'manual' } = {}) {
        if (syncInFlight) return syncInFlight;
        syncInFlight = (async () => {
            if (!authManager || !authManager.isAuthenticated()) {
                return resetToSignedOut({ preserveBan: state.banned });
            }
            const gwInitial = typeof authManager.resolveGatewayUrl === 'function'
                ? await authManager.resolveGatewayUrl()
                : authManager.getGatewayUrl();
            if (!gwInitial) {
                const online = await checkUserInternetOnline();
                state.network_offline = !online;
                state.offline = !online;
                state.needs_relogin = Boolean(authManager.getAuthStatus?.().needs_relogin);
                state.sync_error = online
                    ? 'Sinkronisasi akun belum terhubung. Silakan coba lagi sebentar.'
                    : 'Koneksi internet Anda terputus.';
                emitter.emit('entitlements:changed', getState());
                return getState();
            }

            let gw = gwInitial;
            let retriedToken = false;
            let retriedDiscovery = false;

            while (true) {
                let token;
                try {
                    token = await authManager.getAccessToken({ forceRefresh: retriedToken });
                } catch (err) {
                    if (err instanceof LLMError && err.code === 'ACCOUNT_BANNED') {
                        return markBanned(err.banReason || err.message);
                    }
                    if (err instanceof LLMError && (err.code === 'SESSION_INVALID' || err.status === 401)) {
                        return resetToSignedOut();
                    }
                    const online = await checkUserInternetOnline();
                    state.network_offline = !online;
                    state.offline = !online;
                    state.needs_relogin = Boolean(authManager.getAuthStatus?.().needs_relogin);
                    state.sync_error = online
                        ? (err?.message || 'Gagal memperoleh token akses.')
                        : 'Koneksi internet Anda terputus.';
                    emitter.emit('entitlements:changed', getState());
                    return getState();
                }

                try {
                    const res = await doFetch(`${gw}/api/auth/entitlements`, {
                        method: 'GET',
                        headers: {
                            'Authorization': `Bearer ${token}`,
                            'Accept': 'application/json',
                            'X-Sync-Reason': String(reason),
                        },
                        signal: AbortSignal.timeout(15000),
                    });
                    const data = await res.json().catch(() => ({}));
                    if (res.status === 403 && data?.error?.code === 'ACCOUNT_BANNED') {
                        return markBanned(data.error.ban_reason || data.error.message);
                    }
                    if (res.status === 401 && data?.error?.code === 'TOKEN_EXPIRED' && !retriedToken) {
                        retriedToken = true;
                        continue;
                    }
                    if (!res.ok) {
                        if (res.status === 401) {
                            return resetToSignedOut();
                        }
                        if (res.status >= 500 && !retriedDiscovery && typeof authManager.reportGatewayFailure === 'function') {
                            retriedDiscovery = true;
                            const nextGw = await authManager.reportGatewayFailure();
                            if (nextGw && nextGw !== gw) {
                                gw = nextGw;
                                continue;
                            }
                        }
                        state.network_offline = false;
                        state.offline = false;
                        state.sync_error = data?.error?.message || `HTTP ${res.status}`;
                        emitter.emit('entitlements:changed', getState());
                        return getState();
                    }
                    return applyServerPayload(data);
                } catch (err) {
                    if (!retriedDiscovery && typeof authManager.reportGatewayFailure === 'function') {
                        retriedDiscovery = true;
                        const nextGw = await authManager.reportGatewayFailure();
                        if (nextGw && nextGw !== gw) {
                            gw = nextGw;
                            continue;
                        }
                    }
                    const online = await checkUserInternetOnline();
                    state.network_offline = !online;
                    state.offline = !online;
                    state.sync_error = online
                        ? (err?.message || 'Sinkronisasi akun tertunda sementara.')
                        : 'Koneksi internet Anda terputus.';
                    emitter.emit('entitlements:changed', getState());
                    return getState();
                }
            }
        })();

        try {
            return await syncInFlight;
        } finally {
            syncInFlight = null;
        }
    }

    function startPolling() {
        if (pollTimer) return;
        pollTimer = setInterval(() => {
            if (authManager && authManager.isAuthenticated()) {
                sync({ reason: 'interval' }).catch(() => {});
            }
        }, syncIntervalMs);
        pollTimer.unref?.();
    }

    function stopPolling() {
        if (pollTimer) {
            clearInterval(pollTimer);
            pollTimer = null;
        }
    }

    if (authManager && typeof authManager.on === 'function') {
        authManager.on('auth:changed', (ev) => {
            if (ev && ev.authenticated && ev.models) {
                applyServerPayload(ev);
            } else if (ev && !ev.authenticated) {
                resetToSignedOut({ preserveBan: false });
            }
        });
        authManager.on('auth:banned', (ev) => {
            markBanned(ev?.reason);
        });
    }

    return {
        on: (ev, fn) => emitter.on(ev, fn),
        off: (ev, fn) => emitter.off(ev, fn),
        getState,
        getModelMap,
        markBanned,
        applyServerPayload,
        resetToSignedOut,
        sync,
        startPolling,
        stopPolling,
    };
}

module.exports = {
    DEFAULT_TIERS,
    DEFAULT_FALLBACK_MODELS,
    createEntitlementStore,
};
