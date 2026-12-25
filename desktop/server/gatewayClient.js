const crypto = require('crypto');
const { LLMError } = require('./llmError');

async function* parseSseStream(readableBody, signal, { idleMs = 75000, modelId = null } = {}) {
    const reader = readableBody.getReader();
    const decoder = new TextDecoder('utf8');
    let buf = '';
    let curEvent = 'message';
    let curDataLines = [];

    function flushBlock() {
        if (!curDataLines.length) {
            curEvent = 'message';
            return null;
        }
        const raw = curDataLines.join('\n').trim();
        const ev = curEvent || 'message';
        curEvent = 'message';
        curDataLines = [];
        if (!raw) return null;
        let data = raw;
        try { data = JSON.parse(raw); } catch (_) {}
        return { event: ev, data };
    }

    try {
        while (true) {
            if (signal && signal.aborted) {
                throw signal.reason || new Error('ABORTED');
            }
            let idleTimer;
            let onAbort;
            const timeoutPromise = new Promise((_, reject) => {
                idleTimer = setTimeout(() => {
                    reject(new LLMError({
                        code: 'UPSTREAM_TIMEOUT',
                        status: 504,
                        message: 'Stream dari Gateway tidak mengirim data melebihi batas waktu idle.',
                        action: 'retry',
                        model: modelId,
                    }));
                }, idleMs);
            });
            const abortPromise = signal
                ? new Promise((_, reject) => {
                    onAbort = () => reject(signal.reason || new Error('ABORTED'));
                    signal.addEventListener('abort', onAbort, { once: true });
                })
                : new Promise(() => {});

            const readPromise = reader.read();
            let res;
            try {
                res = await Promise.race([readPromise, timeoutPromise, abortPromise]);
            } catch (err) {
                readPromise.catch(() => {});
                try { await reader.cancel(err); } catch (_) {}
                throw err;
            } finally {
                clearTimeout(idleTimer);
                if (signal && onAbort) signal.removeEventListener('abort', onAbort);
            }

            if (res.done) break;
            buf += decoder.decode(res.value, { stream: true });
            const lines = buf.split(/\r?\n/);
            buf = lines.pop() ?? '';
            for (const rawLine of lines) {
                const line = rawLine.replace(/\r$/, '');
                if (line === '') {
                    const out = flushBlock();
                    if (out) yield out;
                    continue;
                }
                if (line.startsWith(':')) continue;
                if (line.startsWith('event:')) {
                    curEvent = line.slice(6).trim();
                } else if (line.startsWith('data:')) {
                    curDataLines.push(line.slice(5).trimStart());
                }
            }
        }
        const rem = (buf + decoder.decode()).split(/\r?\n/);
        for (const rawLine of rem) {
            const line = rawLine.replace(/\r$/, '');
            if (line === '') {
                const out = flushBlock();
                if (out) yield out;
                continue;
            }
            if (line.startsWith(':')) continue;
            if (line.startsWith('event:')) curEvent = line.slice(6).trim();
            else if (line.startsWith('data:')) curDataLines.push(line.slice(5).trimStart());
        }
        const tail = flushBlock();
        if (tail) yield tail;
    } finally {
        try { await reader.cancel().catch(() => {}); } catch (_) {}
        try { reader.releaseLock(); } catch (_) {}
    }
}

function sleepWithAbort(ms, signal) {
    if (!ms || ms <= 0) return Promise.resolve();
    return new Promise((resolve, reject) => {
        if (signal && signal.aborted) return reject(signal.reason || new Error('ABORTED'));
        const t = setTimeout(() => {
            if (signal) signal.removeEventListener('abort', onA);
            resolve();
        }, ms);
        const onA = () => {
            clearTimeout(t);
            reject(signal.reason || new Error('ABORTED'));
        };
        if (signal) signal.addEventListener('abort', onA, { once: true });
    });
}

function createGatewayClient({ authManager, entitlementStore = null, fetchImpl = null, idleMs = 75000 }) {
    const doFetch = fetchImpl || global.fetch;

    async function fetchServerModels() {
        let gw = typeof authManager?.resolveGatewayUrl === 'function'
            ? await authManager.resolveGatewayUrl()
            : (authManager?.getGatewayUrl ? authManager.getGatewayUrl() : '');
        if (!gw) return null;
        const accessToken = await authManager.getAccessToken();
        for (const ep of ['/ai/models', '/api/v1/models']) {
            try {
                const res = await doFetch(`${gw}${ep}`, {
                    method: 'GET',
                    headers: { 'Authorization': `Bearer ${accessToken}`, 'Accept': 'application/json' },
                    signal: AbortSignal.timeout(15000),
                });
                if (res.status === 404) continue;
                if (!res.ok) return null;
                return await res.json();
            } catch (_) {
                return null;
            }
        }
        return null;
    }

    async function* streamChat(req, { signal = null } = {}) {
        let gw = typeof authManager?.resolveGatewayUrl === 'function'
            ? await authManager.resolveGatewayUrl()
            : (authManager?.getGatewayUrl ? authManager.getGatewayUrl() : '');
        if (!gw) {
            throw new LLMError({
                code: 'UPSTREAM_UNAVAILABLE',
                status: 503,
                message: 'Tidak dapat terhubung ke layanan ShiroHaru. Periksa koneksi internet Anda.',
                action: 'retry',
                model: req?.model || null,
            });
        }

        const requestId = req?.request_id || crypto.randomUUID();
        const payload = {
            request_id: requestId,
            model: req.model,
            variant_id: req.variant_id || undefined,
            tier: req.tier === 'orchestrator' ? 'medium' : (req.tier || undefined),
            messages: req.messages,
            tools: Array.isArray(req.tools) ? req.tools : [],
            temperature: req.temperature !== undefined ? Number(req.temperature) : 0.7,
            max_tokens: Number(req.max_tokens) || 8192,
            stream: true,
        };

        let receivedAnyContent = false;
        let retriedToken = false;
        let retriedDiscovery = false;
        let transientRetries = 0;
        let endpointPath = '/ai/chat';

        while (true) {
            if (signal && signal.aborted) {
                throw signal.reason || new Error('ABORTED');
            }
            const accessToken = await authManager.getAccessToken({ forceRefresh: retriedToken });
            let res;
            try {
                res = await doFetch(`${gw}${endpointPath}`, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'Accept': 'text/event-stream',
                        'Authorization': `Bearer ${accessToken}`,
                        'X-Request-Id': requestId,
                    },
                    body: JSON.stringify(payload),
                    signal: signal || undefined,
                });
            } catch (err) {
                if (signal && signal.aborted) throw err;
                if (err?.name === 'AbortError') throw err;
                if (!receivedAnyContent && transientRetries < 2) {
                    if (!retriedDiscovery && typeof authManager?.reportGatewayFailure === 'function') {
                        retriedDiscovery = true;
                        const nextGw = await authManager.reportGatewayFailure();
                        if (nextGw && nextGw !== gw) gw = nextGw;
                    }
                    transientRetries += 1;
                    await sleepWithAbort(600 * transientRetries, signal);
                    continue;
                }
                throw new LLMError({
                    code: 'UPSTREAM_UNAVAILABLE',
                    status: 503,
                    message: 'Koneksi ke server AI terputus. Anda dapat melanjutkan atau mencoba lagi.',
                    action: 'retry',
                    model: req.model,
                    requestId,
                });
            }

            if (res.status === 404 && endpointPath === '/ai/chat') {
                endpointPath = '/api/v1/chat/stream';
                continue;
            }

            if (!res.ok) {
                const errJson = await res.json().catch(() => ({}));
                const mapped = LLMError.fromGatewayEnvelope(errJson, res.status);
                if (mapped.code === 'ACCOUNT_BANNED') {
                    if (entitlementStore?.markBanned) {
                        entitlementStore.markBanned(mapped.banReason || mapped.message);
                    }
                    throw mapped;
                }
                if (mapped.code === 'TOKEN_EXPIRED' && !retriedToken && !receivedAnyContent) {
                    retriedToken = true;
                    continue;
                }
                if (!receivedAnyContent && (res.status >= 500 || res.status === 429) && mapped.code !== 'UPSTREAM_AUTH_ERROR' && mapped.action !== 'none' && transientRetries < 2) {
                    if (res.status >= 502 && !retriedDiscovery && typeof authManager?.reportGatewayFailure === 'function') {
                        retriedDiscovery = true;
                        const nextGw = await authManager.reportGatewayFailure();
                        if (nextGw && nextGw !== gw) gw = nextGw;
                    }
                    transientRetries += 1;
                    const delayMs = mapped.retryAfter ? Math.min(8000, mapped.retryAfter * 1000) : 700 * transientRetries;
                    await sleepWithAbort(delayMs, signal);
                    continue;
                }
                if ((mapped.code === 'MODEL_LOCKED' || mapped.code === 'ENTITLEMENT_EXPIRED') && entitlementStore?.sync) {
                    entitlementStore.sync({ reason: mapped.code.toLowerCase() }).catch(() => {});
                }
                throw mapped;
            }

            if (!res.body) {
                throw new LLMError({
                    code: 'UPSTREAM_ERROR',
                    status: 502,
                    message: 'Gateway returned empty SSE stream.',
                    action: 'retry',
                    model: req.model,
                    requestId,
                });
            }

            let sawDone = false;
            for await (const ev of parseSseStream(res.body, signal, { idleMs, modelId: req.model })) {
                if (ev.event === 'delta' || ev.event === 'tool_call' || ev.event === 'thought') {
                    receivedAnyContent = true;
                }
                if (ev.event === 'done') sawDone = true;
                if (ev.event === 'error') {
                    const evCode = String(ev.data?.code || '').toUpperCase();
                    const errStatus = Number(ev.data?.status)
                        || (evCode === 'ACCOUNT_BANNED' ? 403 : (ev.data?.action === 'none' && evCode !== 'UPSTREAM_AUTH_ERROR' ? 400 : 502));
                    const mapped = LLMError.fromGatewayEnvelope(ev.data, errStatus);
                    if (mapped.code === 'ACCOUNT_BANNED' && entitlementStore?.markBanned) {
                        entitlementStore.markBanned(mapped.banReason || mapped.message);
                    } else if ((mapped.code === 'MODEL_LOCKED' || mapped.code === 'ENTITLEMENT_EXPIRED') && entitlementStore?.sync) {
                        entitlementStore.sync({ reason: mapped.code.toLowerCase() }).catch(() => {});
                    }
                    throw mapped;
                }
                yield ev;
            }
            if (!sawDone && !(signal && signal.aborted)) {
                throw new LLMError({
                    code: 'STREAM_TRUNCATED',
                    status: 502,
                    message: 'Stream terputus sebelum selesai.',
                    action: 'retry',
                    model: req.model,
                    requestId,
                });
            }
            return;
        }
    }

    return {
        fetchServerModels,
        streamChat,
    };
}

module.exports = {
    createGatewayClient,
    parseSseStream,
};
