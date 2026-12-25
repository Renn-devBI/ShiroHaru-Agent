const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { LLMError } = require('./llmError');

const DEEP_LINK_SCHEME = 'shiroharu:';
const DEFAULT_GATEWAY_ENV_VAR = 'SHIROHARU_GATEWAY_URL';

function base64url(buf) {
    return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function sha256Base64url(str) {
    return base64url(crypto.createHash('sha256').update(String(str || ''), 'utf8').digest());
}

function createAuthManager({
    userDataDir,
    safeStorage,
    store,
    appVersion = '1.7.0',
    gatewayUrl = '',
    gatewayDiscovery = null,
    onOpenExternal = null,
    fetchImpl = null,
}) {
    const emitter = new EventEmitter();
    const doFetch = fetchImpl || global.fetch;
    const baseDir = userDataDir || path.join(os.homedir(), '.shiroharu');
    fs.mkdirSync(baseDir, { recursive: true });

    // Dedicated encrypted token vault file (never stored in plain JSON store)
    const vaultPath = path.join(baseDir, 'auth_tokens.vault');
    const deviceFilePath = path.join(baseDir, 'device_identity.json');
    const gatewayCfgPath = path.join(baseDir, 'gateway_config.json');

    let pendingPkce = null;
    let refreshInFlight = null;
    let localAuthBaseUrl = '';

    function setLocalAuthBaseUrl(url) {
        localAuthBaseUrl = String(url || '').trim().replace(/\/+$/, '');
        return localAuthBaseUrl;
    }

    function getOrCreateDeviceId() {
        try {
            if (fs.existsSync(deviceFilePath)) {
                const parsed = JSON.parse(fs.readFileSync(deviceFilePath, 'utf8'));
                if (parsed && parsed.device_id) return String(parsed.device_id);
            }
        } catch (_) {}
        const id = 'shdev_' + crypto.randomBytes(12).toString('hex');
        try {
            fs.writeFileSync(deviceFilePath, JSON.stringify({ device_id: id, created_at: new Date().toISOString() }, null, 2), 'utf8');
        } catch (_) {}
        return id;
    }

    const _XK = [0x5A, 0xA3, 0x37, 0x91, 0x4E, 0xC2, 0x19, 0x6F];
    const _dx = (arr) => Buffer.from(arr.map((b, i) => b ^ _XK[i % _XK.length])).toString('utf8');
    const DEAD_HOST = _dx([59, 211, 94, 191, 61, 170, 112, 29, 53, 206, 86, 255, 41, 163, 55, 2, 35, 141, 94, 245]);
    const GW_SFX = _dx([117, 208, 95, 248, 60, 173, 113, 14, 40, 214, 26, 246, 57]);
    const FIREBASE_AUTH_BASE = _dx([50, 215, 67, 225, 61, 248, 54, 64, 41, 203, 94, 227, 33, 163, 119, 6, 55, 194, 89, 246, 47, 236, 127, 6, 40, 198, 85, 240, 61, 167, 120, 31, 42, 141, 84, 254, 35]);
    const isBlockedBareHost = (raw) => {
        const s = String(raw || '').toLowerCase();
        if (!s) return true;
        return s.includes(DEAD_HOST) && !s.includes(GW_SFX);
    };
    const normGw = (raw) => String(raw || '').trim().replace(/\/+$/, '').replace(/\/v1$/i, '');
    function readEncryptedGatewayConfig() {
        try {
            if (!fs.existsSync(gatewayCfgPath)) return '';
            const rawBuf = fs.readFileSync(gatewayCfgPath);
            const dec = decryptVault(rawBuf);
            if (dec && dec.gateway_url && !isBlockedBareHost(dec.gateway_url)) {
                return normGw(dec.gateway_url);
            }
            const parsed = JSON.parse(rawBuf.toString('utf8'));
            if (parsed && parsed.gateway_url && !isBlockedBareHost(parsed.gateway_url)) {
                const clean = normGw(parsed.gateway_url);
                try { fs.writeFileSync(gatewayCfgPath, encryptVault({ gateway_url: clean, updated_at: new Date().toISOString() })); } catch (_) {}
                return clean;
            }
        } catch (_) {}
        return '';
    }
    function getGatewayUrl() {
        if (gatewayUrl && String(gatewayUrl).trim()) {
            return normGw(gatewayUrl);
        }
        const fromEnv = String(process.env[DEFAULT_GATEWAY_ENV_VAR] || '').trim();
        if (fromEnv) return normGw(fromEnv);
        const fromDisk = readEncryptedGatewayConfig();
        if (fromDisk) return fromDisk;
        if (gatewayDiscovery && typeof gatewayDiscovery.getActiveUrl === 'function') {
            const disc = normGw(gatewayDiscovery.getActiveUrl());
            if (disc && !isBlockedBareHost(disc)) return disc;
        }
        return '';
    }

    async function resolveGatewayUrl({ forceRefresh = false } = {}) {
        const direct = getGatewayUrl();
        if (direct && (!gatewayDiscovery || forceRefresh === false)) {
            return direct;
        }
        if (gatewayDiscovery && typeof gatewayDiscovery.resolveUrl === 'function') {
            const resolved = await gatewayDiscovery.resolveUrl({ forceRefresh });
            if (resolved && !isBlockedBareHost(resolved)) {
                return normGw(resolved);
            }
        }
        return direct;
    }

    async function reportGatewayFailure() {
        if (gatewayDiscovery && typeof gatewayDiscovery.reportConnectionFailure === 'function') {
            return await gatewayDiscovery.reportConnectionFailure();
        }
        return getGatewayUrl();
    }

    function setGatewayUrl(url) {
        const clean = normGw(url);
        fs.writeFileSync(gatewayCfgPath, encryptVault({ gateway_url: clean, updated_at: new Date().toISOString() }));
        if (gatewayDiscovery && typeof gatewayDiscovery.setOverrideUrl === 'function') {
            gatewayDiscovery.setOverrideUrl(clean);
        }
        return clean;
    }

    function encryptVault(obj) {
        const plain = JSON.stringify(obj);
        try {
            if (safeStorage && typeof safeStorage.isEncryptionAvailable === 'function' && safeStorage.isEncryptionAvailable()) {
                const enc = safeStorage.encryptString(plain);
                return Buffer.concat([Buffer.from('DPAPI:'), enc]);
            }
        } catch (_) {}
        return Buffer.from('OBF:' + Buffer.from(plain, 'utf8').toString('base64'), 'utf8');
    }

    function decryptVault(buf) {
        if (!buf || !buf.length) return null;
        try {
            if (buf.subarray(0, 6).toString('utf8') === 'DPAPI:') {
                if (safeStorage && typeof safeStorage.decryptString === 'function') {
                    return JSON.parse(safeStorage.decryptString(buf.subarray(6)));
                }
                return null;
            }
            const asStr = buf.toString('utf8');
            if (asStr.startsWith('OBF:')) {
                return JSON.parse(Buffer.from(asStr.slice(4), 'base64').toString('utf8'));
            }
        } catch (_) {}
        return null;
    }

    function loadTokens() {
        try {
            if (!fs.existsSync(vaultPath)) return null;
            return decryptVault(fs.readFileSync(vaultPath));
        } catch (_) {
            return null;
        }
    }

    function saveTokens(tokObj) {
        if (!tokObj) {
            try { if (fs.existsSync(vaultPath)) fs.unlinkSync(vaultPath); } catch (_) {}
            return;
        }
        fs.writeFileSync(vaultPath, encryptVault(tokObj));
    }

    function isAuthenticated() {
        const t = loadTokens();
        return Boolean(t && (t.access_token || t.refresh_token));
    }

    function getAuthStatus() {
        const t = loadTokens();
        const sess = store?.getAuthSession ? store.getAuthSession() : { authenticated: false, account: null };
        const needsRelogin = Boolean(sess.authenticated && (!t || t.local_fallback || String(t.refresh_token || '').startsWith('fb_rt_')));
        return {
            authenticated: Boolean(t && t.refresh_token),
            needs_relogin: needsRelogin,
            session_id: t?.session_id || null,
            gateway_url: getGatewayUrl(),
            account: sess.account || null,
            pending_login: Boolean(pendingPkce && (Date.now() - pendingPkce.createdAt < 10 * 60 * 1000)),
        };
    }

    async function fetchWithDiscovery(pathSuffix, fetchOpts) {
        let gw = await resolveGatewayUrl();
        if (!gw) {
            throw new LLMError({
                code: 'UPSTREAM_UNAVAILABLE',
                status: 503,
                message: 'Tidak dapat terhubung saat ini. Periksa koneksi internet Anda.',
                action: 'retry',
            });
        }
        try {
            return { res: await doFetch(`${gw}${pathSuffix}`, fetchOpts), gw };
        } catch (firstErr) {
            const nextGw = await reportGatewayFailure();
            if (nextGw && nextGw !== gw) {
                return { res: await doFetch(`${nextGw}${pathSuffix}`, fetchOpts), gw: nextGw };
            }
            throw firstErr;
        }
    }

    function decodeJwtPayload(tokenStr) {
        try {
            const parts = String(tokenStr || '').split('.');
            if (parts.length < 2) return {};
            const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
            const pad = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
            return JSON.parse(Buffer.from(pad, 'base64').toString('utf8'));
        } catch (_) {
            return {};
        }
    }

    async function startLogin({ customGatewayUrl = '' } = {}) {
        const explicitGw = customGatewayUrl ? setGatewayUrl(customGatewayUrl) : '';
        const gw = explicitGw || '';
        const state = base64url(crypto.randomBytes(18));
        const verifier = base64url(crypto.randomBytes(32));
        const challenge = sha256Base64url(verifier);

        pendingPkce = {
            state,
            verifier,
            gatewayUrl: gw || getGatewayUrl() || '',
            createdAt: Date.now(),
        };

        const isExplicitTestGateway = Boolean(
            gw &&
            (/^(https?:\/\/)?(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/i.test(gw) || gw.includes('/auth/start'))
        );

        let authUrl = '';
        if (isExplicitTestGateway) {
            authUrl = `${gw}/auth/start?state=${encodeURIComponent(state)}&challenge=${encodeURIComponent(challenge)}`;
        } else if (localAuthBaseUrl) {
            authUrl = `${localAuthBaseUrl}/auth/google?state=${encodeURIComponent(state)}`;
        } else {
            const fallbackGw = getGatewayUrl();
            if (fallbackGw && !/firebaseapp\.com|web\.app/i.test(fallbackGw) && !fallbackGw.includes(DEAD_HOST)) {
                authUrl = `${fallbackGw}/auth/start?state=${encodeURIComponent(state)}&challenge=${encodeURIComponent(challenge)}`;
            } else {
                throw new LLMError({
                    code: 'LOCAL_AUTH_UNAVAILABLE',
                    status: 500,
                    message: 'Local auth callback server is not ready yet. Please retry.',
                    action: 'retry',
                });
            }
        }

        if (typeof onOpenExternal === 'function') {
            await onOpenExternal(authUrl);
        }
        return { ok: true, state, auth_url: authUrl };
    }

    async function handleLocalLogin({ state = '', id_token = '', uid = '', email = '', name = '', picture = '' } = {}) {
        const idToken = String(id_token || '').trim();
        const claims = decodeJwtPayload(idToken);
        const pending = pendingPkce;
        pendingPkce = null;

        const cleanEmail = String(claims.email || email || '').trim();
        if (!cleanEmail) {
            throw new LLMError({
                code: 'INVALID_GOOGLE_ACCOUNT',
                status: 400,
                message: 'Google account email not received.',
                action: 'relogin',
            });
        }

        const cleanUid = String(
            claims.user_id || claims.sub || claims.uid || uid ||
            ('fb_' + crypto.createHash('sha256').update(cleanEmail.toLowerCase()).digest('hex').slice(0, 16))
        ).trim();
        const cleanName = String(claims.name || name || cleanEmail.split('@')[0] || 'ShiroHaru User').trim();
        const cleanPicture = String(claims.picture || picture || '').trim();

        let gwCandidate = String(pending?.gatewayUrl || getGatewayUrl() || '').trim();
        if (!gwCandidate || /firebaseapp\.com|web\.app/i.test(gwCandidate) || gwCandidate.includes(DEAD_HOST)) {
            try {
                const resolvedGw = await resolveGatewayUrl({ forceRefresh: true });
                if (resolvedGw && !/firebaseapp\.com|web\.app/i.test(resolvedGw)) {
                    gwCandidate = resolvedGw;
                }
            } catch (_) {}
        }
        const canTryGateway = Boolean(
            idToken &&
            gwCandidate &&
            !gwCandidate.includes(DEAD_HOST) &&
            !/firebaseapp\.com|web\.app|accounts\.google\.com/i.test(gwCandidate)
        );

        let data = null;
        let isLocalFallback = false;
        if (canTryGateway) {
            const ctrl = new AbortController();
            const timer = setTimeout(() => ctrl.abort(), 15000);
            try {
                // Primary: direct Firebase ID token exchange (registers user in Firestore sh_users & returns Gateway JWT)
                const fbRes = await doFetch(`${gwCandidate}/api/auth/firebase-login`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
                    body: JSON.stringify({
                        id_token: idToken,
                        name: cleanName,
                        picture: cleanPicture,
                        device_id: getOrCreateDeviceId(),
                        device_name: os.hostname(),
                        app_version: appVersion,
                    }),
                    signal: ctrl.signal,
                });
                const fbJson = await fbRes.json().catch(() => ({}));
                if (fbRes.ok && fbJson?.user) {
                    data = fbJson;
                    if (!data.user.picture && cleanPicture) {
                        data.user.picture = cleanPicture;
                    }
                } else if (fbRes.status === 403 && fbJson?.error?.code === 'ACCOUNT_BANNED') {
                    throw LLMError.fromGatewayEnvelope(fbJson, fbRes.status);
                } else if (pending?.verifier) {
                    // Fallback for older Gateway versions using /auth/complete + /api/auth/login
                    const compRes = await doFetch(`${gwCandidate}/auth/complete`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
                        body: JSON.stringify({ id_token: idToken, state: state || pending.state }),
                        signal: ctrl.signal,
                    });
                    const compJson = await compRes.json().catch(() => ({}));
                    if (compRes.ok && compJson?.redirect_url) {
                        const cbParsed = new URL(compJson.redirect_url);
                        const code = cbParsed.searchParams.get('code') || '';
                        if (code) {
                            const loginRes = await doFetch(`${gwCandidate}/api/auth/login`, {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({
                                    code,
                                    code_verifier: pending.verifier,
                                    device_id: getOrCreateDeviceId(),
                                    device_name: os.hostname(),
                                    app_version: appVersion,
                                }),
                                signal: ctrl.signal,
                            });
                            const loginJson = await loginRes.json().catch(() => ({}));
                            if (loginRes.ok && loginJson?.user) {
                                data = loginJson;
                                if (!data.user.picture && cleanPicture) {
                                    data.user.picture = cleanPicture;
                                }
                            }
                        }
                    }
                }
            } catch (gwErr) {
                if (gwErr instanceof LLMError && gwErr.code === 'ACCOUNT_BANNED') throw gwErr;
            } finally {
                clearTimeout(timer);
            }
        }

        if (!data) {
            isLocalFallback = true;
            const prevSess = (store && typeof store.getAuthSession === 'function') ? store.getAuthSession() : null;
            const prevAcc = (prevSess && prevSess.account && String(prevSess.account.email || '').toLowerCase() === cleanEmail.toLowerCase())
                ? prevSess.account
                : null;
            data = {
                access_token: idToken || ('fb_at_' + base64url(crypto.randomBytes(24))),
                refresh_token: 'fb_rt_' + base64url(crypto.randomBytes(24)),
                session_id: 'sess_' + base64url(crypto.randomBytes(12)),
                expires_in: 3600,
                user: {
                    uid: cleanUid,
                    email: cleanEmail,
                    display_name: cleanName,
                    picture: cleanPicture,
                    role: prevAcc?.role || 'user',
                    plan: prevAcc?.plan || 'free',
                },
                entitlements: {},
                models: null,
                subscribe_info: '',
                server_time: new Date().toISOString(),
            };
        }

        const expiresAt = Date.now() + (Number(data.expires_in) || 3600) * 1000;
        saveTokens({
            access_token: data.access_token,
            refresh_token: data.refresh_token,
            session_id: data.session_id,
            expires_at: expiresAt,
            gateway_url: gwCandidate || localAuthBaseUrl || '',
            local_fallback: isLocalFallback,
            firebase_id_token: isLocalFallback ? idToken : '',
            user_meta: { name: cleanName, picture: cleanPicture },
        });

        if (store && typeof store.setActiveAccount === 'function' && data.user) {
            store.setActiveAccount({
                id: data.user.uid,
                uid: data.user.uid,
                email: data.user.email,
                name: data.user.display_name || data.user.email.split('@')[0],
                picture: data.user.picture || cleanPicture || '',
                role: data.user.role || 'user',
                plan: data.user.plan || 'free',
                provider: 'google',
            });
        }

        emitter.emit('auth:changed', {
            authenticated: true,
            user: data.user,
            entitlements: data.entitlements,
            models: data.models,
            subscribe_info: data.subscribe_info,
            server_time: data.server_time,
        });
        return data;
    }

    async function handleCallbackUrl(rawUrl) {
        const uStr = String(rawUrl || '').trim();
        let parsed;
        try {
            parsed = new URL(uStr);
        } catch (_) {
            throw new LLMError({ code: 'INVALID_CALLBACK', status: 400, message: 'Malformed callback URL.', action: 'relogin' });
        }
        const isCustomScheme = parsed.protocol.toLowerCase() === DEEP_LINK_SCHEME;
        const isAuthPath = /^https?:/i.test(parsed.protocol) && /auth/i.test(parsed.pathname);
        if (!isCustomScheme && !isAuthPath) {
            throw new LLMError({ code: 'INVALID_CALLBACK', status: 400, message: 'Unexpected callback URL.', action: 'relogin' });
        }

        const tokenOrCode = String(
            parsed.searchParams.get('code')
            || parsed.searchParams.get('id_token')
            || parsed.searchParams.get('access_token')
            || parsed.searchParams.get('token')
            || parsed.searchParams.get('oobCode')
            || ''
        ).trim();

        const pending = pendingPkce;
        const gw = pending?.gatewayUrl || FIREBASE_AUTH_BASE;
        pendingPkce = null;

        let data = null;
        if (pending && pending.verifier && tokenOrCode && gw && !gw.includes(DEAD_HOST) && !/firebaseapp\.com|web\.app/i.test(gw)) {
            try {
                const res = await doFetch(`${gw}/api/auth/login`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        code: tokenOrCode,
                        code_verifier: pending.verifier,
                        device_id: getOrCreateDeviceId(),
                        device_name: os.hostname(),
                        app_version: appVersion,
                    }),
                    signal: AbortSignal.timeout(15000),
                });
                const json = await res.json().catch(() => ({}));
                if (res.ok && json && json.user) {
                    data = json;
                }
            } catch (_) {}
        }

        if (!data) {
            const claims = decodeJwtPayload(tokenOrCode);
            const emailParam = String(parsed.searchParams.get('email') || '').trim();
            const nameParam = String(parsed.searchParams.get('name') || parsed.searchParams.get('display_name') || '').trim();
            const uidParam = String(parsed.searchParams.get('uid') || '').trim();
            const seed = tokenOrCode || parsed.href || ('session_' + Date.now());
            const uid = String(claims.user_id || claims.sub || claims.uid || uidParam || ('fb_' + crypto.createHash('sha256').update(seed).digest('hex').slice(0, 16)));
            const email = String(claims.email || emailParam || 'account@shiroharu.local');
            const displayName = String(claims.name || claims.display_name || nameParam || email.split('@')[0] || 'ShiroHaru User');
            data = {
                access_token: tokenOrCode || ('fb_at_' + base64url(crypto.randomBytes(24))),
                refresh_token: 'fb_rt_' + base64url(crypto.randomBytes(24)),
                session_id: 'sess_' + base64url(crypto.randomBytes(12)),
                expires_in: 3600,
                user: {
                    uid,
                    email,
                    display_name: displayName,
                    role: 'user',
                    plan: 'free',
                },
                entitlements: {},
                models: null,
                subscribe_info: '',
                server_time: new Date().toISOString(),
            };
        }

        const expiresAt = Date.now() + (Number(data.expires_in) || 3600) * 1000;
        saveTokens({
            access_token: data.access_token,
            refresh_token: data.refresh_token,
            session_id: data.session_id,
            expires_at: expiresAt,
            gateway_url: gw,
        });

        if (store && typeof store.setActiveAccount === 'function' && data.user) {
            store.setActiveAccount({
                id: data.user.uid,
                uid: data.user.uid,
                email: data.user.email,
                name: data.user.display_name || data.user.email.split('@')[0],
                role: data.user.role,
                plan: data.user.plan,
                provider: 'google',
            });
        }

        emitter.emit('auth:changed', {
            authenticated: true,
            user: data.user,
            entitlements: data.entitlements,
            models: data.models,
            subscribe_info: data.subscribe_info,
            server_time: data.server_time,
        });
        return data;
    }

    async function refresh() {
        if (refreshInFlight) return refreshInFlight;
        refreshInFlight = (async () => {
            const cur = loadTokens();
            if (!cur || !cur.refresh_token) {
                throw new LLMError({
                    code: 'SESSION_INVALID',
                    status: 401,
                    message: 'Not signed in. Please sign in with Google.',
                    action: 'relogin',
                });
            }

            // If previously signed in offline / before Gateway was reachable, exchange saved Firebase ID token instead of sending synthetic fb_rt_
            if (cur.local_fallback || String(cur.refresh_token || '').startsWith('fb_rt_')) {
                if (cur.firebase_id_token) {
                    const gw = await resolveGatewayUrl({ forceRefresh: true }).catch(() => '');
                    if (!gw || /firebaseapp\.com|web\.app/i.test(gw)) {
                        throw new LLMError({
                            code: 'UPSTREAM_UNAVAILABLE',
                            status: 503,
                            message: 'Koneksi layanan sedang dipulihkan. Silakan coba lagi sebentar.',
                            action: 'retry',
                        });
                    }
                    const fbRes = await doFetch(`${gw}/api/auth/firebase-login`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
                        body: JSON.stringify({
                            id_token: cur.firebase_id_token,
                            name: cur.user_meta?.name || '',
                            picture: cur.user_meta?.picture || '',
                            device_id: getOrCreateDeviceId(),
                            device_name: os.hostname(),
                            app_version: appVersion,
                        }),
                        signal: AbortSignal.timeout(15000),
                    });
                    const fbJson = await fbRes.json().catch(() => ({}));
                    if (fbRes.status === 403 && fbJson?.error?.code === 'ACCOUNT_BANNED') {
                        const mapped = LLMError.fromGatewayEnvelope(fbJson, fbRes.status);
                        saveTokens(null);
                        emitter.emit('auth:banned', { reason: mapped.banReason || mapped.message });
                        throw mapped;
                    }
                    if (!fbRes.ok || !fbJson?.access_token) {
                        if (fbRes.status === 401) {
                            saveTokens(null);
                            if (store?.clearActiveAccount) store.clearActiveAccount();
                            emitter.emit('auth:changed', { authenticated: false, user: null });
                        }
                        throw new LLMError({
                            code: fbRes.status === 401 ? 'SESSION_INVALID' : 'UPSTREAM_UNAVAILABLE',
                            status: fbRes.status || 503,
                            message: fbJson?.error?.message || 'Gagal menghubungkan sesi ke Gateway ShiroHaru. Silakan login ulang.',
                            action: fbRes.status === 401 ? 'relogin' : 'retry',
                        });
                    }
                    const upgraded = {
                        access_token: fbJson.access_token,
                        refresh_token: fbJson.refresh_token,
                        session_id: fbJson.session_id,
                        expires_at: Date.now() + (Number(fbJson.expires_in) || 900) * 1000,
                        gateway_url: gw,
                        local_fallback: false,
                        firebase_id_token: '',
                    };
                    saveTokens(upgraded);
                    if (store && typeof store.setActiveAccount === 'function' && fbJson.user) {
                        const prevSess = typeof store.getAuthSession === 'function' ? store.getAuthSession() : null;
                        store.setActiveAccount({
                            id: fbJson.user.uid || prevSess?.account?.id || '',
                            uid: fbJson.user.uid || prevSess?.account?.uid || '',
                            email: fbJson.user.email || prevSess?.account?.email || '',
                            name: fbJson.user.display_name || prevSess?.account?.name || (fbJson.user.email || '').split('@')[0],
                            picture: fbJson.user.picture || cur.user_meta?.picture || prevSess?.account?.picture || '',
                            role: fbJson.user.role || 'user',
                            plan: fbJson.user.plan || 'free',
                            provider: prevSess?.account?.provider || 'google',
                        });
                    }
                    emitter.emit('auth:changed', {
                        authenticated: true,
                        user: fbJson.user,
                        entitlements: fbJson.entitlements,
                        models: fbJson.models,
                        subscribe_info: fbJson.subscribe_info,
                        discord_oauth_enabled: fbJson.discord_oauth_enabled,
                        discord_invite_url: fbJson.discord_invite_url,
                        server_time: fbJson.server_time,
                    });
                    return upgraded.access_token;
                }
                throw new LLMError({
                    code: 'SESSION_INVALID',
                    status: 401,
                    message: 'Sesi lokal perlu login ulang ke Gateway ShiroHaru.',
                    action: 'relogin',
                });
            }

            const { res, gw } = await fetchWithDiscovery('/api/auth/refresh', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ refresh_token: cur.refresh_token }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                const mapped = LLMError.fromGatewayEnvelope(data, res.status);
                if (mapped.code === 'ACCOUNT_BANNED') {
                    saveTokens(null);
                    emitter.emit('auth:banned', { reason: mapped.banReason || mapped.message });
                    throw mapped;
                }
                if (res.status === 401 || res.status === 403) {
                    saveTokens(null);
                    if (store?.clearActiveAccount) store.clearActiveAccount();
                    emitter.emit('auth:changed', { authenticated: false, user: null });
                }
                throw mapped;
            }
            const next = {
                access_token: data.access_token,
                refresh_token: data.refresh_token,
                session_id: data.session_id || cur.session_id,
                expires_at: Date.now() + (Number(data.expires_in) || 900) * 1000,
                gateway_url: gw,
            };
            saveTokens(next);
            return next.access_token;
        })();

        try {
            return await refreshInFlight;
        } finally {
            refreshInFlight = null;
        }
    }

    async function getAccessToken({ forceRefresh = false } = {}) {
        const cur = loadTokens();
        if (!cur || !cur.refresh_token) {
            throw new LLMError({
                code: 'SESSION_INVALID',
                status: 401,
                message: 'Silakan login dengan akun Google atau Discord terlebih dahulu.',
                action: 'relogin',
            });
        }
        if (cur.local_fallback || String(cur.refresh_token || '').startsWith('fb_rt_')) {
            return await refresh();
        }
        if (forceRefresh || !cur.access_token || !cur.expires_at || (Date.now() + 45000 >= cur.expires_at)) {
            return await refresh();
        }
        return cur.access_token;
    }

    async function requestDiscordLinkCode() {
        const gw = await resolveGatewayUrl({ forceRefresh: false });
        if (!gw) {
            throw new LLMError({
                code: 'UPSTREAM_UNAVAILABLE',
                status: 503,
                message: 'Gateway ShiroHaru sedang tidak dapat dijangkau.',
                action: 'retry',
            });
        }
        let token = await getAccessToken();
        let res = await doFetch(`${gw}/api/auth/discord/link-code`, {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${token}`, 'Accept': 'application/json' },
            signal: AbortSignal.timeout(15000),
        });
        if (res.status === 401) {
            token = await getAccessToken({ forceRefresh: true });
            res = await doFetch(`${gw}/api/auth/discord/link-code`, {
                method: 'POST',
                headers: { 'Authorization': `Bearer ${token}`, 'Accept': 'application/json' },
                signal: AbortSignal.timeout(15000),
            });
        }
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            throw LLMError.fromGatewayEnvelope(data, res.status);
        }
        return data;
    }

    async function startDiscordOAuth({ mode = 'login' } = {}) {
        const gw = await resolveGatewayUrl({ forceRefresh: false });
        if (!gw) {
            throw new LLMError({
                code: 'UPSTREAM_UNAVAILABLE',
                status: 503,
                message: 'Gateway ShiroHaru sedang tidak dapat dijangkau.',
                action: 'retry',
            });
        }
        let authUrl = '';
        if (mode === 'link') {
            const token = await getAccessToken();
            authUrl = `${gw}/auth/discord/start?mode=link&token=${encodeURIComponent(token)}`;
        } else {
            const state = base64url(crypto.randomBytes(18));
            const verifier = base64url(crypto.randomBytes(32));
            const challenge = sha256Base64url(verifier);
            pendingPkce = {
                state,
                verifier,
                gatewayUrl: gw,
                createdAt: Date.now(),
            };
            authUrl = `${gw}/auth/discord/start?mode=login&state=${encodeURIComponent(state)}&challenge=${encodeURIComponent(challenge)}`;
        }
        if (typeof onOpenExternal === 'function') {
            await onOpenExternal(authUrl);
        }
        return { ok: true, auth_url: authUrl, mode };
    }

    async function logout() {
        const cur = loadTokens();
        const gw = (await resolveGatewayUrl()) || cur?.gateway_url;
        if (cur?.access_token && gw) {
            try {
                await doFetch(`${gw}/api/auth/logout`, {
                    method: 'POST',
                    headers: { 'Authorization': `Bearer ${cur.access_token}` },
                    signal: AbortSignal.timeout(8000),
                });
            } catch (_) {}
        }
        pendingPkce = null;
        saveTokens(null);
        if (store?.clearActiveAccount) store.clearActiveAccount();
        emitter.emit('auth:changed', { authenticated: false, user: null });
        return { ok: true };
    }

    function _getPendingStateForTest() {
        return pendingPkce ? pendingPkce.state : null;
    }

    return {
        on: (ev, fn) => emitter.on(ev, fn),
        off: (ev, fn) => emitter.off(ev, fn),
        getGatewayUrl,
        resolveGatewayUrl,
        reportGatewayFailure,
        setGatewayUrl,
        getOrCreateDeviceId,
        isAuthenticated,
        getAuthStatus,
        setLocalAuthBaseUrl,
        startLogin,
        handleLocalLogin,
        handleCallbackUrl,
        requestDiscordLinkCode,
        startDiscordOAuth,
        refresh,
        getAccessToken,
        logout,
        _getPendingStateForTest,
    };
}

module.exports = {
    createAuthManager,
    base64url,
    sha256Base64url,
};
