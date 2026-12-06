const crypto = require('crypto');
const { LLMError } = require('./llmError');
const {
    streamByokGemini,
    streamByokSandbase,
    fetchByokGeminiModels,
    testByokConnection,
} = require('./byokAdapters');

const DEFAULT_GEMINI_MODELS = [
    { id: 'gemini-2.5-pro', displayName: 'Gemini 2.5 Pro' },
    { id: 'gemini-2.5-flash', displayName: 'Gemini 2.5 Flash' },
    { id: 'gemini-3.5-flash', displayName: 'Gemini 3.5 Flash' },
    { id: 'gemini-3.1-flash-lite', displayName: 'Gemini 3.1 Flash-Lite' },
];

function extractByokKeys(rawProviders) {
    const byok = rawProviders?.byok || {};
    return {
        gemini: {
            api_key: String(byok.google_studio?.api_key || '').trim(),
            model: String(byok.google_studio?.custom_model_id || byok.google_studio?.model || '').trim(),
        },
        sandbase: {
            api_key: String(byok.sandbase?.api_key || '').trim(),
            base_url: String(byok.sandbase?.base_url || '').trim(),
            model: String(byok.sandbase?.model || '').trim(),
        },
    };
}

function hasValidByokForProvider(provider, byokKeys) {
    if (provider === 'gemini') {
        return Boolean(byokKeys?.gemini?.api_key);
    }
    if (provider === 'sandbase') {
        return Boolean(byokKeys?.sandbase?.api_key && byokKeys?.sandbase?.base_url);
    }
    // ShiroHaru never has a BYOK code path (Invariant I4)
    return false;
}

/**
 * Pure deterministic route resolver (Section 8.2).
 * Never falls back across routes once a route is chosen (Invariant I3).
 * ShiroHaru is strictly server-only (Invariant I4).
 */
function resolveRoute(modelId, prefs = {}, entitlements = {}, byokKeys = {}) {
    if (entitlements?.banned || entitlements?.user?.banned) {
        const reason = String(entitlements?.ban_reason || entitlements?.user?.ban_reason || 'Akun Anda diblokir karena melanggar Terms of Service ShiroHaru.');
        throw new LLMError({
            code: 'ACCOUNT_BANNED',
            status: 403,
            message: reason,
            banReason: reason,
            model: modelId || null,
            action: 'banned',
        });
    }
    const modelsArr = Array.isArray(entitlements?.models) ? entitlements.models : [];
    const modelMap = {};
    for (const m of modelsArr) {
        if (m && m.id) modelMap[m.id] = m;
    }

    const m = modelId ? modelMap[String(modelId)] : null;
    if (!m) {
        throw new LLMError({
            code: 'MODEL_UNKNOWN',
            status: 400,
            message: modelId
                ? `Model "${modelId}" tidak ditemukan di registry server.`
                : 'Belum ada model AI yang dipilih. Silakan pilih model di dropdown chat.',
            model: modelId || null,
            action: 'none',
        });
    }
    if (m.access === 'disabled' || m.enabled === false) {
        throw new LLMError({
            code: 'MODEL_DISABLED',
            status: 503,
            message: m.disabled_reason || `Model ${m.label} sedang dinonaktifkan sementara oleh server.`,
            model: m.id,
            action: 'none',
        });
    }

    const routePrefs = prefs?.route_pref || prefs || {};
    const pref = String(routePrefs[m.provider] || 'auto').toLowerCase();
    const serverOk = m.access === 'server';
    const byokAllowed = m.provider !== 'shiroharu' && Boolean(m.byok_allowed);
    const byokOk = byokAllowed && hasValidByokForProvider(m.provider, byokKeys);

    if (pref === 'server') {
        if (serverOk) {
            return { route: 'server', model: m };
        }
        throw new LLMError({
            code: 'MODEL_LOCKED',
            status: 403,
            message: `Model ${m.label} terkunci pada mode Server (membutuhkan paket Paid aktif).`,
            model: m.id,
            action: byokAllowed ? 'byok' : 'subscribe',
        });
    }

    if (pref === 'byok') {
        if (byokOk) {
            return { route: 'byok', model: m, byokConfig: byokKeys[m.provider] };
        }
        if (byokAllowed) {
            throw new LLMError({
                code: 'BYOK_KEY_MISSING',
                status: 400,
                message: `API Key pribadi (BYOK) untuk ${m.label} belum dikonfigurasi.`,
                model: m.id,
                action: 'byok',
            });
        }
        throw new LLMError({
            code: 'MODEL_LOCKED',
            status: 403,
            message: `Model ${m.label} hanya tersedia lewat ShiroHaru Server (tidak mendukung BYOK).`,
            model: m.id,
            action: 'subscribe',
        });
    }

    // auto
    if (serverOk) {
        return { route: 'server', model: m };
    }
    if (byokOk) {
        return { route: 'byok', model: m, byokConfig: byokKeys[m.provider] };
    }
    throw new LLMError({
        code: 'MODEL_LOCKED',
        status: 403,
        message: byokAllowed
            ? `Model ${m.label} terkunci. Berlangganan paket Paid atau masukkan API Key pribadi (BYOK).`
            : `Model ${m.label} terkunci dan membutuhkan langganan Paid ShiroHaru.`,
        model: m.id,
        action: byokAllowed ? 'byok' : 'subscribe',
    });
}

function getActiveProviderConfig(store, entitlementStore = null, { throwOnError = false } = {}) {
    const raw = store.getProvidersRaw();
    const entState = entitlementStore ? entitlementStore.getState() : { models: [] };
    const byokKeys = extractByokKeys(raw);
    try {
        const resolved = resolveRoute(raw.active_model_id, { route_pref: raw.route_pref }, entState, byokKeys);
        return {
            id: resolved.model.id,
            provider: resolved.model.provider,
            label: resolved.model.label,
            route: resolved.route,
            model: resolved.model,
            byokConfig: resolved.byokConfig || null,
        };
    } catch (err) {
        if (throwOnError) throw err;
        return null;
    }
}

function parsePromptToolCalls(text, allowedNames = new Set()) {
    const src = String(text || '');
    const calls = [];
    const allowName = (name) => {
        const clean = String(name || '').trim();
        return Boolean(clean && (allowedNames.size === 0 || allowedNames.has(clean)));
    };
    const pushToolEntry = (entry) => {
        if (!entry || typeof entry !== 'object') return false;
        const rawName = entry?.function?.name || entry?.name || entry?.tool;
        if (!allowName(rawName)) return false;
        let args = entry?.function?.arguments !== undefined
            ? entry.function.arguments
            : (entry?.arguments !== undefined ? entry.arguments : (entry?.args || {}));
        if (typeof args === 'string') {
            try { args = JSON.parse(args); } catch (_) { args = {}; }
        }
        calls.push({
            id: entry.id || `ptc_${crypto.randomBytes(4).toString('hex')}`,
            name: String(rawName).trim(),
            args: args && typeof args === 'object' ? args : {},
        });
        return true;
    };
    const tryConsumeParsedJson = (parsed) => {
        if (!parsed || typeof parsed !== 'object') return false;
        if (Array.isArray(parsed.tool_calls) && parsed.tool_calls.length > 0) {
            let added = 0;
            for (const tc of parsed.tool_calls) {
                if (pushToolEntry(tc)) added++;
            }
            return added > 0;
        }
        if (Array.isArray(parsed)) {
            let added = 0;
            for (const tc of parsed) {
                if (pushToolEntry(tc)) added++;
            }
            return added > 0;
        }
        return pushToolEntry(parsed);
    };

    // 1. Parse <tool_call>...</tool_call> tags
    let cleaned = src.replace(/<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/gi, (full, inner) => {
        try {
            const parsed = JSON.parse(inner);
            if (tryConsumeParsedJson(parsed)) return '';
        } catch (_) {}
        return full;
    });

    // 2. Parse fenced JSON blocks ```json ... ``` containing {"tool_calls": ...} or {"name": ...}
    cleaned = cleaned.replace(/```(?:json)?\s*([\s\S]*?)\s*```/gi, (full, inner) => {
        const trimmedInner = String(inner || '').trim();
        if (!trimmedInner.startsWith('{') && !trimmedInner.startsWith('[')) return full;
        try {
            const parsed = JSON.parse(trimmedInner);
            if (tryConsumeParsedJson(parsed)) return '';
        } catch (_) {}
        return full;
    });

    // 3. Parse bare JSON object in text containing "tool_calls" or single allowed tool {"name":..., "arguments":...}
    if (calls.length === 0 && (cleaned.includes('"tool_calls"') || (allowedNames.size > 0 && cleaned.includes('"name"')))) {
        const trimmed = cleaned.trim();
        if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
            try {
                const parsed = JSON.parse(trimmed);
                if (tryConsumeParsedJson(parsed)) {
                    cleaned = '';
                }
            } catch (_) {}
        } else {
            const firstIdx = cleaned.indexOf('{"tool_calls"');
            if (firstIdx >= 0) {
                const candidate = cleaned.slice(firstIdx).trim();
                try {
                    const parsed = JSON.parse(candidate);
                    if (tryConsumeParsedJson(parsed)) {
                        cleaned = cleaned.slice(0, firstIdx);
                    }
                } catch (_) {}
            }
        }
    }

    return { calls, text: cleaned.trim() };
}

function createProviderStream({ resolved, req, gatewayClient, signal, fetchImpl = null }) {
    if (resolved.route === 'server') {
        if (!gatewayClient || typeof gatewayClient.streamChat !== 'function') {
            throw new LLMError({
                code: 'UPSTREAM_UNAVAILABLE',
                status: 503,
                message: 'Gateway client belum siap.',
                model: resolved.model.id,
                action: 'retry',
            });
        }
        return gatewayClient.streamChat({ ...req, model: resolved.model.id }, { signal });
    }

    if (resolved.route === 'byok') {
        if (resolved.model.provider === 'gemini') {
            const preferredModel = resolved.byokConfig?.model
                || (resolved.model.id === 'gemini-high' ? 'gemini-2.5-pro' : 'gemini-2.5-flash');
            return streamByokGemini({
                apiKey: resolved.byokConfig?.api_key,
                modelId: preferredModel,
                registryModelId: resolved.model.id,
                req,
                signal,
                fetchImpl,
            });
        }
        if (resolved.model.provider === 'sandbase') {
            return streamByokSandbase({
                apiKey: resolved.byokConfig?.api_key,
                baseUrl: resolved.byokConfig?.base_url,
                modelId: resolved.byokConfig?.model || 'sandbase-default',
                req,
                signal,
                fetchImpl,
            });
        }
    }

    throw new LLMError({
        code: 'MODEL_LOCKED',
        status: 403,
        message: `Rute tidak valid untuk model ${resolved?.model?.id || 'unknown'}.`,
        model: resolved?.model?.id || null,
        action: 'subscribe',
    });
}

async function callLLMAgentTurn({
    store,
    entitlementStore,
    gatewayClient,
    modelId = null,
    messages,
    tools = [],
    maxTokens = 4096,
    temperature = 0.2,
    signal = null,
    timeoutMs = 120000,
    onToken = null,
    fetchImpl = null,
}) {
    const raw = store.getProvidersRaw();
    const targetModelId = modelId || raw.active_model_id;
    const entState = entitlementStore ? entitlementStore.getState() : { models: [] };
    const byokKeys = extractByokKeys(raw);

    // Strictly resolve route once; errors NEVER trigger another route (Invariant I3)
    const resolved = resolveRoute(targetModelId, { route_pref: raw.route_pref }, entState, byokKeys);

    const reqCtrl = new AbortController();
    const onOuterAbort = () => reqCtrl.abort(signal.reason || new Error('ABORTED'));
    if (signal) {
        if (signal.aborted) onOuterAbort();
        else signal.addEventListener('abort', onOuterAbort, { once: true });
    }
    const timer = timeoutMs > 0 ? setTimeout(() => {
        reqCtrl.abort(new LLMError({
            code: 'UPSTREAM_TIMEOUT',
            status: 504,
            message: 'Permintaan model melebihi batas waktu.',
            model: resolved.model.id,
            action: 'retry',
        }));
    }, timeoutMs) : null;

    const req = {
        request_id: crypto.randomUUID(),
        model: resolved.model.id,
        messages,
        tools,
        temperature,
        max_tokens: maxTokens,
        stream: true,
    };

    let textOut = '';
    const toolCalls = [];
    let usage = null;
    let finishReason = 'stop';

    try {
        const stream = createProviderStream({ resolved, req, gatewayClient, signal: reqCtrl.signal, fetchImpl });
        for await (const ev of stream) {
            if (!ev) continue;
            if (ev.event === 'delta' && typeof ev.data?.text === 'string') {
                textOut += ev.data.text;
                if (typeof onToken === 'function') onToken(ev.data.text);
            } else if (ev.event === 'tool_call' && ev.data?.name) {
                let parsedArgs = {};
                if (typeof ev.data.arguments === 'string') {
                    try { parsedArgs = JSON.parse(ev.data.arguments); } catch (_) { parsedArgs = {}; }
                } else if (ev.data.arguments && typeof ev.data.arguments === 'object') {
                    parsedArgs = ev.data.arguments;
                }
                toolCalls.push({
                    id: ev.data.id || `tc_${crypto.randomBytes(5).toString('hex')}`,
                    name: String(ev.data.name),
                    args: parsedArgs,
                });
            } else if (ev.event === 'usage' && ev.data) {
                usage = ev.data;
            } else if (ev.event === 'done' && ev.data?.finish_reason) {
                finishReason = ev.data.finish_reason;
            }
        }
    } finally {
        if (timer) clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onOuterAbort);
    }

    const allowedToolNames = new Set((tools || []).map(t => t.name).filter(Boolean));
    if (!toolCalls.length && textOut && allowedToolNames.size > 0) {
        const parsed = parsePromptToolCalls(textOut, allowedToolNames);
        if (parsed.calls.length) {
            toolCalls.push(...parsed.calls);
            textOut = parsed.text;
        }
    }

    return {
        text: textOut,
        thoughtText: '',
        toolCalls,
        modelUsed: resolved.model.id,
        providerId: resolved.model.provider,
        route: resolved.route,
        usage,
        finishReason,
    };
}

async function callLLMChat({
    store,
    entitlementStore,
    gatewayClient,
    modelId = null,
    messages,
    maxTokens = 4096,
    temperature = 0.2,
    onToken = null,
    signal = null,
    timeoutMs = 90000,
    fetchImpl = null,
}) {
    const turn = await callLLMAgentTurn({
        store,
        entitlementStore,
        gatewayClient,
        modelId,
        messages,
        tools: [],
        maxTokens,
        temperature,
        onToken,
        signal,
        timeoutMs,
        fetchImpl,
    });
    return turn.text;
}

async function fetchGeminiModels(apiKey, fetchImpl = null) {
    if (!apiKey) return DEFAULT_GEMINI_MODELS;
    try {
        const list = await fetchByokGeminiModels(apiKey, fetchImpl);
        return list.length ? list : DEFAULT_GEMINI_MODELS;
    } catch (_) {
        return DEFAULT_GEMINI_MODELS;
    }
}

async function testProviderConnection(store, provider, overrideConfig = null, fetchImpl = null) {
    const raw = store.getProvidersRaw();
    if (provider === 'google_studio' || provider === 'gemini') {
        const key = String(overrideConfig?.api_key || '').trim();
        const effectiveKey = (!key || key.includes('...') || /^\*+$/.test(key))
            ? raw.byok.google_studio.api_key
            : key;
        return await testByokConnection({
            provider: 'google_studio',
            config: { api_key: effectiveKey },
            fetchImpl,
        });
    }
    if (provider === 'sandbase') {
        const key = String(overrideConfig?.api_key || '').trim();
        const effectiveKey = (!key || key.includes('...') || /^\*+$/.test(key))
            ? raw.byok.sandbase.api_key
            : key;
        return await testByokConnection({
            provider: 'sandbase',
            config: {
                api_key: effectiveKey,
                base_url: overrideConfig?.base_url || raw.byok.sandbase.base_url,
                model: overrideConfig?.model || raw.byok.sandbase.model,
            },
            fetchImpl,
        });
    }
    return {
        success: false,
        code: 'MODEL_UNKNOWN',
        error: 'Hanya Google AI Studio (BYOK) dan Sandbase AI (BYOK) yang dapat dites secara lokal.',
    };
}

module.exports = {
    LLMError,
    DEFAULT_GEMINI_MODELS,
    extractByokKeys,
    resolveRoute,
    getActiveProviderConfig,
    parsePromptToolCalls,
    callLLMAgentTurn,
    callLLMChat,
    fetchGeminiModels,
    testProviderConnection,
};
