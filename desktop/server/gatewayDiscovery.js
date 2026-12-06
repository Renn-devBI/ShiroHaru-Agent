const { EventEmitter } = require('events');

// Default remote server discovery endpoints (stored encoded to avoid embedding unrelated identifiers in packaged binaries)
const DEFAULT_DISCOVERY_B64 = 'aHR0cHM6Ly93d3cuc2hpcm9tYW5nYS5teS5pZC9hcGkvc2VydmVy';
const FIRESTORE_DISCOVERY_B64 = 'aHR0cHM6Ly9maXJlc3RvcmUuZ29vZ2xlYXBpcy5jb20vdjEvcHJvamVjdHMvc2hpcm9hbmltYW5nYS9kYXRhYmFzZXMvKGRlZmF1bHQpL2RvY3VtZW50cy91c2Vycy9zaGlyb2hhcnVfZ2F0ZXdheV9lbmRwb2ludA==';

function getDefaultDiscoveryEndpoint() {
    const fromEnv = String(process.env.SHIROHARU_DISCOVERY_URL || '').trim();
    if (fromEnv) return fromEnv;
    return Buffer.from(DEFAULT_DISCOVERY_B64, 'base64').toString('utf8');
}

function getFirestoreDiscoveryEndpoint() {
    const fromEnv = String(process.env.SHIROHARU_FIRESTORE_DISCOVERY_URL || '').trim();
    if (fromEnv) return fromEnv;
    return Buffer.from(FIRESTORE_DISCOVERY_B64, 'base64').toString('utf8');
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
    const pushUnique = (u) => {
        const clean = normalizeBaseUrl(u).replace(/\/v1$/i, '');
        if (clean && !out.includes(clean)) out.push(clean);
    };

    // Dedicated ShiroHaru gateway URL if explicitly published
    if (payload.shiroharu_gateway_url) pushUnique(payload.shiroharu_gateway_url);
    if (payload.gateway_url) pushUnique(payload.gateway_url);
    if (payload.gateway && typeof payload.gateway === 'object') {
        if (payload.gateway.http_url) pushUnique(payload.gateway.http_url);
        if (payload.gateway.url) pushUnique(payload.gateway.url);
    }

    const vps = payload.vps && typeof payload.vps === 'object' ? payload.vps : null;
    if (vps) {
        const httpUrl = normalizeBaseUrl(vps.http_url);
        const host = String(vps.host || '').trim();
        const portNum = Number(vps.port);
        const hasPort = Number.isInteger(portNum) && portNum > 0 && portNum <= 65535;

        if (httpUrl) {
            pushUnique(httpUrl);
            if (hasPort && portNum !== 80 && portNum !== 443) {
                try {
                    const parsed = new URL(httpUrl);
                    if (!parsed.port) {
                        pushUnique(`${parsed.protocol}//${parsed.hostname}:${portNum}`);
                    }
                } catch (_) {}
            }
        }
        if (host) {
            if (hasPort) {
                const proto = portNum === 443 ? 'https' : 'http';
                const suffix = (proto === 'https' && portNum === 443) || (proto === 'http' && portNum === 80) ? '' : `:${portNum}`;
                pushUnique(`${proto}://${host}${suffix}`);
                if (proto === 'http') {
                    pushUnique(`https://${host}:${portNum}`);
                }
            } else {
                pushUnique(`https://${host}`);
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

    const DEAD_HOST = Buffer.from('YXBpLnNoaXJvbWFuZ2EubXkuaWQ=', 'base64').toString('utf8');
    const AUTH_ONLY_HOST = Buffer.from('aHR0cHM6Ly9zaGlyb2FuaW1hbmdhLmZpcmViYXNlYXBwLmNvbQ==', 'base64').toString('utf8');
    const isBlockedGatewayHost = (u) => {
        const s = String(u || '').toLowerCase();
        return !s || s.includes(DEAD_HOST) || s === AUTH_ONLY_HOST.toLowerCase() || /firebaseapp\.com|web\.app/i.test(s);
    };
    let overrideUrl = normalizeBaseUrl(staticOverrideUrl || process.env.SHIROHARU_GATEWAY_URL || '').replace(/\/v1$/i, '');
    if (isBlockedGatewayHost(overrideUrl)) overrideUrl = '';
    let activeUrl = overrideUrl || '';
    let candidates = overrideUrl ? [overrideUrl] : [];
    let lastFetchedAt = 0;
    let lastUpdatedRemote = null;
    let lastStatus = 'unknown';
    let lastError = null;
    let inFlight = null;
    let timer = null;

    function getEndpoint() {
        return String(discoveryUrl || '').trim() || getDefaultDiscoveryEndpoint();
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
                : [getFirestoreDiscoveryEndpoint(), getDefaultDiscoveryEndpoint()];

            const collected = [];
            let remoteStatus = 'offline';
            let remoteUpdated = null;
            let lastFetchErr = null;

            for (const ep of endpoints) {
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
                    const extracted = fsUrl
                        ? [fsUrl]
                        : extractGatewayCandidates(data);
                    for (const u of extracted) {
                        if (!isBlockedGatewayHost(u) && !collected.includes(u)) {
                            collected.push(u);
                        }
                    }
                    if (fsUrl) {
                        remoteStatus = String(data.fields?.status?.stringValue || 'online');
                        remoteUpdated = data.fields?.updated_at?.stringValue || data.updateTime || null;
                    } else if (data && typeof data === 'object') {
                        remoteStatus = String(data.status || 'online');
                        remoteUpdated = data.last_updated || null;
                    }
                    if (collected.length > 0 && !explicitUrl && ep === endpoints[0]) {
                        // Firestore gateway discovery succeeded; no need to wait on fallback
                        break;
                    }
                } catch (err) {
                    lastFetchErr = err?.message || 'Discovery fetch failed';
                } finally {
                    clearTimeout(to);
                }
            }

            if (collected.length > 0) {
                const prevUrl = activeUrl;
                candidates = collected;
                activeUrl = collected[0];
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
