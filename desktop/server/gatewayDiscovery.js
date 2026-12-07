const { EventEmitter } = require('events');

const _XK = [0x5A, 0xA3, 0x37, 0x91, 0x4E, 0xC2, 0x19, 0x6F];
function _dx(arr) {
    const out = Buffer.allocUnsafe(arr.length);
    for (let i = 0; i < arr.length; i++) {
        out[i] = arr[i] ^ _XK[i % _XK.length];
    }
    return out.toString('utf8');
}

// Encoded endpoints & host markers (never store plaintext infra hosts/ports in client source)
const _EP_WW = [50, 215, 67, 225, 61, 248, 54, 64, 45, 212, 64, 191, 61, 170, 112, 29, 53, 206, 86, 255, 41, 163, 55, 2, 35, 141, 94, 245, 97, 163, 105, 6, 117, 208, 82, 227, 56, 167, 107];
const _EP_VC = [50, 215, 67, 225, 61, 248, 54, 64, 41, 203, 94, 227, 33, 175, 120, 1, 61, 194, 26, 245, 33, 161, 106, 65, 44, 198, 69, 242, 43, 174, 55, 14, 42, 211, 24, 240, 62, 171, 54, 28, 63, 209, 65, 244, 60];
const _EP_RT = [50, 215, 67, 225, 61, 248, 54, 64, 41, 203, 94, 227, 33, 175, 120, 1, 61, 194, 25, 252, 55, 236, 112, 11, 117, 194, 71, 248, 97, 177, 124, 29, 44, 198, 69];
const _EP_FS = [50, 215, 67, 225, 61, 248, 54, 64, 60, 202, 69, 244, 61, 182, 118, 29, 63, 141, 80, 254, 33, 165, 117, 10, 59, 211, 94, 226, 96, 161, 118, 2, 117, 213, 6, 190, 62, 176, 118, 5, 63, 192, 67, 226, 97, 177, 113, 6, 40, 204, 86, 255, 39, 175, 120, 1, 61, 194, 24, 245, 47, 182, 120, 13, 59, 208, 82, 226, 97, 234, 125, 10, 60, 194, 66, 253, 58, 235, 54, 11, 53, 192, 66, 252, 43, 172, 109, 28, 117, 214, 68, 244, 60, 177, 54, 28, 50, 202, 69, 254, 38, 163, 107, 26, 5, 196, 86, 229, 43, 181, 120, 22, 5, 198, 89, 245, 62, 173, 112, 1, 46];
const _EP_WD1 = [50, 215, 67, 225, 61, 248, 54, 64, 41, 203, 94, 227, 33, 175, 120, 1, 61, 194, 26, 245, 33, 161, 106, 65, 44, 198, 69, 242, 43, 174, 55, 14, 42, 211, 24, 240, 62, 171, 54, 12, 40, 204, 89, 190, 45, 170, 124, 12, 49, 142, 65, 225, 61];
const _EP_WD2 = [50, 215, 67, 225, 61, 248, 54, 64, 45, 212, 64, 191, 61, 170, 112, 29, 53, 206, 86, 255, 41, 163, 55, 2, 35, 141, 94, 245, 97, 163, 105, 6, 117, 192, 69, 254, 32, 237, 122, 7, 63, 192, 92, 188, 56, 178, 106];
const _TK_SM = [41, 203, 94, 227, 33, 175, 120, 1, 61, 194, 25, 252, 55, 236, 112, 11];
const _TK_LZ = [54, 218, 89, 235, 52, 236, 112, 11];
const _TK_API = [59, 211, 94, 191, 61, 170, 112, 29, 53, 206, 86, 255, 41, 163, 55, 2, 35, 141, 94, 245];
const _TK_FB = [50, 215, 67, 225, 61, 248, 54, 64, 41, 203, 94, 227, 33, 163, 119, 6, 55, 194, 89, 246, 47, 236, 127, 6, 40, 198, 85, 240, 61, 167, 120, 31, 42, 141, 84, 254, 35];
const _GW_SFX = [117, 208, 95, 248, 60, 173, 113, 14, 40, 214, 26, 246, 57];

function getDefaultDiscoveryEndpoints() {
    const fromEnv = String(process.env.SHIROHARU_DISCOVERY_URL || '').trim();
    if (fromEnv) return [fromEnv];
    return [_dx(_EP_WW), _dx(_EP_VC), _dx(_EP_RT)];
}

function getFirestoreDiscoveryEndpoint() {
    const fromEnv = String(process.env.SHIROHARU_FIRESTORE_DISCOVERY_URL || '').trim();
    if (fromEnv) return fromEnv;
    return _dx(_EP_FS);
}

function extractFirestoreGatewayUrl(docJson) {
    if (!docJson || typeof docJson !== 'object') return '';
    const fields = docJson.fields;
    if (!fields || typeof fields !== 'object') return '';
    const status = String(fields.status?.stringValue || 'online').trim().toLowerCase();
    if (status === 'offline') return '';
    const rawUrl = String(fields.gateway_url?.stringValue || '').trim();
    return normalizeBaseUrl(rawUrl).replace(/\/v1$/i, '');
}

function normalizeBaseUrl(raw) {
    const s = String(raw || '').trim().replace(/\/+$/, '');
    if (!s || !/^https?:\/\//i.test(s)) return '';
    return s;
}

function extractGatewayCandidates(payload) {
    if (!payload || typeof payload !== 'object') return [];
    const out = [];
    const smHost = _dx(_TK_SM);
    const lzHost = _dx(_TK_LZ);
    const gwSuffix = _dx(_GW_SFX);
    const pushUnique = (u) => {
        const clean = normalizeBaseUrl(u).replace(/\/v1$/i, '');
        if (clean && !out.includes(clean)) out.push(clean);
    };
    const isSharedProxyOrigin = (u) => {
        const low = String(u || '').toLowerCase();
        return (low.includes(smHost) || low.includes(lzHost)) && !low.endsWith(gwSuffix);
    };
    const pushWithSharedGw = (u) => {
        const clean = normalizeBaseUrl(u).replace(/\/v1$/i, '');
        if (!clean) return;
        if (isSharedProxyOrigin(clean)) {
            pushUnique(`${clean}${gwSuffix}`);
        } else {
            pushUnique(clean);
        }
    };

    if (payload.shiroharu_gateway_url) pushUnique(payload.shiroharu_gateway_url);
    if (payload.shiroharu && typeof payload.shiroharu === 'object') {
        if (payload.shiroharu.http_url) pushUnique(payload.shiroharu.http_url);
        if (payload.shiroharu.url) pushUnique(payload.shiroharu.url);
    }
    if (payload.gateway_url) pushWithSharedGw(payload.gateway_url);
    if (payload.gateway && typeof payload.gateway === 'object') {
        if (payload.gateway.http_url) pushWithSharedGw(payload.gateway.http_url);
        if (payload.gateway.url) pushWithSharedGw(payload.gateway.url);
    }

    const vps = payload.vps && typeof payload.vps === 'object' ? payload.vps : null;
    if (vps) {
        const httpUrl = normalizeBaseUrl(vps.http_url).replace(/\/v1$/i, '');
        const host = String(vps.host || '').trim();
        const portNum = Number(vps.port);
        const hasPort = Number.isInteger(portNum) && portNum > 0 && portNum <= 65535;

        if (httpUrl) {
            pushWithSharedGw(httpUrl);
            if (hasPort && portNum !== 80 && portNum !== 443) {
                try {
                    const parsed = new URL(httpUrl);
                    if (!parsed.port) {
                        pushWithSharedGw(`${parsed.protocol}//${parsed.hostname}:${portNum}`);
                    }
                } catch (_) {}
            }
        }
        if (host) {
            if (hasPort) {
                const proto = portNum === 443 ? 'https' : 'http';
                const suffix = (proto === 'https' && portNum === 443) || (proto === 'http' && portNum === 80) ? '' : `:${portNum}`;
                pushWithSharedGw(`${proto}://${host}${suffix}`);
                if (proto === 'http') {
                    pushWithSharedGw(`https://${host}:${portNum}`);
                }
            } else {
                pushWithSharedGw(`https://${host}`);
            }
        }
    }

    return out;
}

function createGatewayDiscovery({
    discoveryUrl = '',
    staticOverrideUrl = '',
    fetchImpl = null,
    pollIntervalMs = 60000,
    minRefreshGapMs = 5000,
} = {}) {
    const emitter = new EventEmitter();
    const doFetch = fetchImpl || global.fetch;

    const bareApiHost = _dx(_TK_API);
    const authOnlyHost = _dx(_TK_FB).toLowerCase();
    const gwSuffix = _dx(_GW_SFX);
    const isBlockedGatewayHost = (u) => {
        const s = String(u || '').trim().toLowerCase();
        if (!s) return true;
        if (s === authOnlyHost || /firebaseapp\.com|web\.app/i.test(s)) return true;
        // Bare API root without /shiroharu-gw serves ShiroA, not ShiroHaru Gateway
        try {
            const parsed = new URL(s);
            if (parsed.hostname === bareApiHost && !parsed.pathname.includes(gwSuffix)) {
                return true;
            }
        } catch (_) {
            if (s.includes(bareApiHost) && !s.includes(gwSuffix)) return true;
        }
        return false;
    };

    let overrideUrl = normalizeBaseUrl(staticOverrideUrl || process.env.SHIROHARU_GATEWAY_URL || '').replace(/\/v1$/i, '');
    if (isBlockedGatewayHost(overrideUrl)) overrideUrl = '';
    let activeUrl = overrideUrl || '';
    let candidates = overrideUrl ? [overrideUrl] : [];
    let lastFetchedAt = 0;
    let lastUpdatedRemote = null;
    let lastStatus = 'unknown';
    let lastError = null;
    let lastWatchdogAt = 0;
    let inFlight = null;
    let timer = null;

    function getEndpoint() {
        return String(discoveryUrl || '').trim() || getDefaultDiscoveryEndpoints()[0];
    }

    function setOverrideUrl(url) {
        overrideUrl = normalizeBaseUrl(url).replace(/\/v1$/i, '');
        if (overrideUrl) {
            activeUrl = overrideUrl;
            candidates = [overrideUrl];
            emitter.emit('gateway:changed', { url: activeUrl, source: 'override' });
        }
        return overrideUrl;
    }

    function getActiveUrl() {
        return overrideUrl || activeUrl || '';
    }

    function getCandidates() {
        if (overrideUrl) return [overrideUrl];
        return [...candidates];
    }

    function getState() {
        return {
            active_url: getActiveUrl(),
            override_active: Boolean(overrideUrl),
            status: lastStatus,
            last_fetched_at: lastFetchedAt ? new Date(lastFetchedAt).toISOString() : null,
            last_updated_remote: lastUpdatedRemote,
            last_error: lastError,
        };
    }

    async function probeCandidateHealth(candidateUrl) {
        const clean = normalizeBaseUrl(candidateUrl);
        if (!clean) return false;
        const ctrl = new AbortController();
        const to = setTimeout(() => ctrl.abort(), 2500);
        try {
            const res = await doFetch(`${clean}/healthz`, {
                method: 'GET',
                headers: { 'Accept': 'application/json', 'Cache-Control': 'no-cache' },
                signal: ctrl.signal,
            });
            if (!res.ok) return false;
            const body = await res.json().catch(() => null);
            return Boolean(body && body.ok === true);
        } catch (_) {
            return false;
        } finally {
            clearTimeout(to);
        }
    }

    async function triggerWatchdogCheck() {
        const now = Date.now();
        if (discoveryUrl || (now - lastWatchdogAt) < 45000) return;
        lastWatchdogAt = now;
        for (const wdUrl of [_dx(_EP_WD1), _dx(_EP_WD2)]) {
            const ctrl = new AbortController();
            const to = setTimeout(() => ctrl.abort(), 3000);
            try {
                await doFetch(wdUrl, {
                    method: 'GET',
                    headers: { 'Accept': 'application/json', 'Cache-Control': 'no-cache' },
                    signal: ctrl.signal,
                });
                break;
            } catch (_) {
            } finally {
                clearTimeout(to);
            }
        }
    }

    async function refresh({ force = false } = {}) {
        if (overrideUrl) {
            return overrideUrl;
        }
        const now = Date.now();
        if (!force && activeUrl && (now - lastFetchedAt) < minRefreshGapMs) {
            return activeUrl;
        }
        if (inFlight) return inFlight;

        inFlight = (async () => {
            const explicitUrl = String(discoveryUrl || '').trim();
            const endpoints = explicitUrl
                ? [explicitUrl]
                : [getFirestoreDiscoveryEndpoint(), ...getDefaultDiscoveryEndpoints()];

            const collected = [];
            const fsCandidates = [];
            let remoteStatus = 'offline';
            let remoteUpdated = null;
            let lastFetchErr = null;

            for (let i = 0; i < endpoints.length; i++) {
                const ep = endpoints[i];
                if (!ep) continue;
                const ctrl = new AbortController();
                const to = setTimeout(() => ctrl.abort(), 5000);
                try {
                    const res = await doFetch(ep, {
                        method: 'GET',
                        headers: { 'Accept': 'application/json', 'Cache-Control': 'no-cache' },
                        signal: ctrl.signal,
                    });
                    if (!res.ok) {
                        lastFetchErr = `Discovery HTTP ${res.status}`;
                        continue;
                    }
                    const data = await res.json();
                    const fsUrl = extractFirestoreGatewayUrl(data);
                    const extracted = fsUrl ? [fsUrl] : extractGatewayCandidates(data);
                    for (const u of extracted) {
                        if (!isBlockedGatewayHost(u) && !collected.includes(u)) {
                            collected.push(u);
                            if (fsUrl) fsCandidates.push(u);
                        }
                    }
                    if (fsUrl) {
                        remoteStatus = String(data.fields?.status?.stringValue || 'online');
                        remoteUpdated = data.fields?.updated_at?.stringValue || data.updateTime || null;
                    } else if (data && typeof data === 'object') {
                        remoteStatus = String(data.status || 'online');
                        remoteUpdated = data.last_updated || null;
                    }
                    // If primary Firestore endpoint returned a verified healthy Gateway, return fast
                    if (!explicitUrl && i === 0 && fsUrl && !isBlockedGatewayHost(fsUrl)) {
                        const healthyFs = await probeCandidateHealth(fsUrl);
                        if (healthyFs) break;
                    }
                } catch (err) {
                    lastFetchErr = err?.message || 'Discovery fetch failed';
                } finally {
                    clearTimeout(to);
                }
            }

            if (collected.length > 0) {
                let ordered = [...collected];
                if (collected.length > 1 || !explicitUrl) {
                    const probeResults = await Promise.all(
                        collected.map(async (u) => ({ url: u, healthy: await probeCandidateHealth(u) }))
                    );
                    const healthyUrls = probeResults.filter(r => r.healthy).map(r => r.url);
                    const otherUrls = probeResults.filter(r => !r.healthy).map(r => r.url);
                    if (healthyUrls.length > 0) {
                        ordered = [...healthyUrls, ...otherUrls];
                    }
                }

                const prevUrl = activeUrl;
                candidates = ordered;
                activeUrl = ordered[0];
                lastFetchedAt = Date.now();
                lastUpdatedRemote = remoteUpdated;
                lastStatus = remoteStatus || 'online';
                lastError = null;
                if (prevUrl !== activeUrl) {
                    emitter.emit('gateway:changed', { url: activeUrl, source: 'discovery' });
                }
                return activeUrl;
            }

            lastError = lastFetchErr || 'No valid gateway URL published';
            lastStatus = activeUrl ? 'degraded' : 'offline';
            return activeUrl;
        })();

        try {
            return await inFlight;
        } finally {
            inFlight = null;
        }
    }

    async function resolveUrl({ forceRefresh = false } = {}) {
        if (overrideUrl) return overrideUrl;
        if (!activeUrl || forceRefresh) {
            await refresh({ force: forceRefresh });
        }
        if (!activeUrl && candidates.length) {
            activeUrl = candidates[0] || '';
        }
        return activeUrl;
    }

    async function reportConnectionFailure() {
        if (overrideUrl) return overrideUrl;
        const prev = activeUrl;
        await triggerWatchdogCheck().catch(() => {});
        const refreshed = await refresh({ force: true });
        if (refreshed && refreshed !== prev) {
            return refreshed;
        }
        if (candidates.length > 1) {
            const idx = candidates.indexOf(activeUrl);
            const nextIdx = (idx + 1) % candidates.length;
            activeUrl = candidates[nextIdx];
            return activeUrl;
        }
        return getActiveUrl();
    }

    function startPolling() {
        if (timer) return;
        refresh({ force: true }).catch(() => {});
        timer = setInterval(() => {
            if (!overrideUrl) {
                refresh({ force: true }).catch(() => {});
            }
        }, pollIntervalMs);
        timer.unref?.();
    }

    function stopPolling() {
        if (timer) {
            clearInterval(timer);
            timer = null;
        }
    }

    return {
        on: (ev, fn) => emitter.on(ev, fn),
        off: (ev, fn) => emitter.off(ev, fn),
        getActiveUrl,
        getEndpoint,
        getCandidates,
        setOverrideUrl,
        getState,
        refresh,
        resolveUrl,
        reportConnectionFailure,
        startPolling,
        stopPolling,
    };
}

module.exports = {
    createGatewayDiscovery,
    extractGatewayCandidates,
    extractFirestoreGatewayUrl,
};
