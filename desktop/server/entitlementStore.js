const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { LLMError } = require('./llmError');

const DEFAULT_FALLBACK_MODELS = Object.freeze([
    {
        id: 'shiroharu',
        label: 'ShiroHaru',
        provider: 'shiroharu',
        tier: 'shiroharu',
        byok_allowed: false,
        max_output_tokens: 8192,
        supports: { tools: true, vision: false },
        access: 'locked',
        expires_at: null,
    },
    {
        id: 'gemini-high',
        label: 'Gemini High',
        provider: 'gemini',
        tier: 'gemini_high',
        byok_allowed: true,
        max_output_tokens: 8192,
        supports: { tools: true, vision: true },
        access: 'locked',
        expires_at: null,
    },
    {
        id: 'gemini-flash',
        label: 'Gemini Flash',
        provider: 'gemini',
        tier: 'gemini_standard',
        byok_allowed: true,
        max_output_tokens: 8192,
        supports: { tools: true, vision: true },
        access: 'locked',
        expires_at: null,
    },
    {
        id: 'sandbase',
        label: 'Sandbase AI',
        provider: 'sandbase',
        tier: 'sandbase',
        byok_allowed: true,
        max_output_tokens: 8192,
        supports: { tools: true, vision: false },
        access: 'locked',
        expires_at: null,
    },
]);

function clone(v) {
    return JSON.parse(JSON.stringify(v));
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
            state = {
                ...state,
                user: cached.user,
                entitlements: isCachedBanned ? {} : (cached.entitlements || {}),
                models: cached.models.length ? cached.models : clone(DEFAULT_FALLBACK_MODELS),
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
            ? clone(payload.models)
            : clone(DEFAULT_FALLBACK_MODELS);
        if (isBanned) {
            for (const m of nextModels) {
                m.access = 'locked';
                m.banned = true;
            }
        }
        state = {
            user: payload.user || null,
            entitlements: isBanned ? {} : (payload.entitlements || {}),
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
    DEFAULT_FALLBACK_MODELS,
    createEntitlementStore,
};
