const crypto = require('crypto');
const { LLMError } = require('./llmError');

async function* parseSseStream(readableBody, signal) {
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
            const { done, value } = await reader.read();
            if (done) break;
            buf += decoder.decode(value, { stream: true });
            const lines = buf.split(/\r?\n/);
            buf = lines.pop();
            for (const line of lines) {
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
        const tail = decoder.decode();
        if (tail) buf += tail;
        if (buf.trim()) {
            for (const line of buf.split(/\r?\n/)) {
                if (line.startsWith('event:')) curEvent = line.slice(6).trim();
                else if (line.startsWith('data:')) curDataLines.push(line.slice(5).trimStart());
            }
            const out = flushBlock();
            if (out) yield out;
        }
    } finally {
        try { reader.releaseLock(); } catch (_) {}
    }
}

function createGatewayClient({ authManager, entitlementStore = null, fetchImpl = null }) {
    const doFetch = fetchImpl || global.fetch;

    async function* streamChat(req, { signal = null } = {}) {
        let gw = typeof authManager?.resolveGatewayUrl === 'function'
            ? await authManager.resolveGatewayUrl()
            : (authManager?.getGatewayUrl ? authManager.getGatewayUrl() : '');
        if (!gw) {
            throw new LLMError({
                code: 'UPSTREAM_UNAVAILABLE',
                status: 503,
                message: 'Server ShiroHaru sedang tidak dapat dijangkau. Periksa koneksi internet Anda.',
                action: 'retry',
                model: req?.model || null,
            });
        }

        const requestId = req?.request_id || crypto.randomUUID();
        const payload = {
            request_id: requestId,
            model: req.model,
            messages: req.messages,
            tools: Array.isArray(req.tools) ? req.tools : [],
            temperature: req.temperature !== undefined ? Number(req.temperature) : 0.7,
            max_tokens: Number(req.max_tokens) || 4096,
            stream: true,
        };

        let receivedAnyEvent = false;
        let retriedToken = false;
        let retriedDiscovery = false;

        while (true) {
            const accessToken = await authManager.getAccessToken({ forceRefresh: retriedToken });
            let res;
            try {
                res = await doFetch(`${gw}/api/v1/chat/stream`, {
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
                // Re-fetch active port from discovery API once before first byte if VPS port rotated
                if (!retriedDiscovery && !receivedAnyEvent && typeof authManager?.reportGatewayFailure === 'function') {
                    retriedDiscovery = true;
                    const nextGw = await authManager.reportGatewayFailure();
                    if (nextGw && nextGw !== gw) {
                        gw = nextGw;
                        continue;
                    }
                }
                throw new LLMError({
                    code: 'UPSTREAM_UNAVAILABLE',
                    status: 503,
                    message: 'Tidak dapat terhubung ke ShiroHaru Server (offline atau timeout).',
                    action: 'retry',
                    model: req.model,
                    requestId,
                });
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
                if (mapped.code === 'TOKEN_EXPIRED' && !retriedToken && !receivedAnyEvent) {
                    retriedToken = true;
                    continue;
                }
                if (res.status >= 502 && !retriedDiscovery && !receivedAnyEvent && typeof authManager?.reportGatewayFailure === 'function') {
                    retriedDiscovery = true;
                    const nextGw = await authManager.reportGatewayFailure();
                    if (nextGw && nextGw !== gw) {
                        gw = nextGw;
                        continue;
                    }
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

            for await (const ev of parseSseStream(res.body, signal)) {
                receivedAnyEvent = true;
                if (ev.event === 'error') {
                    const mapped = LLMError.fromGatewayEnvelope(ev.data, ev.data?.code === 'ACCOUNT_BANNED' ? 403 : 502);
                    if (mapped.code === 'ACCOUNT_BANNED' && entitlementStore?.markBanned) {
                        entitlementStore.markBanned(mapped.banReason || mapped.message);
                    } else if ((mapped.code === 'MODEL_LOCKED' || mapped.code === 'ENTITLEMENT_EXPIRED') && entitlementStore?.sync) {
                        entitlementStore.sync({ reason: mapped.code.toLowerCase() }).catch(() => {});
                    }
                    throw mapped;
                }
                yield ev;
            }
            return;
        }
    }

    return {
        streamChat,
    };
}

module.exports = {
    createGatewayClient,
    parseSseStream,
};
