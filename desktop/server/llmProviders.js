const crypto = require('crypto');
const { LLMError } = require('./llmError');
const {
    streamPersonalGemini,
    streamPersonalSandbase,
    fetchPersonalGeminiModels,
    validatePersonalKey,
} = require('./personalKeyAdapters');

const DEFAULT_GEMINI_MODELS = [
    { id: 'gemini-4-carbon', displayName: 'Gemini 4 Carbon' },
    { id: 'gemini-4-neon', displayName: 'Gemini 4 Neon' },
    { id: 'gemini-4-argon', displayName: 'Gemini 4 Argon' },
    { id: 'gemini-4-hydrogen', displayName: 'Gemini 4 Hydrogen' },
    { id: 'gemini-3.8-flash', displayName: 'Gemini 3.8 Flash' },
    { id: 'gemini-3.6-flash', displayName: 'Gemini 3.6 Flash' },
    { id: 'gemini-3.5-flash-lite', displayName: 'Gemini 3.5 Flash-Lite' },
    { id: 'gemini-3.1-pro-preview', displayName: 'Gemini 3.1 Pro Preview' },
    { id: 'gemini-2.5-pro', displayName: 'Gemini 2.5 Pro' },
    { id: 'gemini-2.5-flash', displayName: 'Gemini 2.5 Flash' },
    { id: 'gemini-2.5-flash-lite', displayName: 'Gemini 2.5 Flash-Lite' },
    { id: 'gemini-2.0-flash', displayName: 'Gemini 2.0 Flash' },
    { id: 'gemini-2.0-flash-lite', displayName: 'Gemini 2.0 Flash-Lite' },
];

function extractPersonalKeys(rawProviders) {
    const pk = rawProviders?.personal_keys || rawProviders?.byok || {};
    return {
        gemini: {
            api_key: String(pk.google_studio?.api_key || '').trim(),
            model: String(pk.google_studio?.custom_model_id || pk.google_studio?.model || '').trim(),
        },
        sandbase: {
            api_key: String(pk.sandbase?.api_key || '').trim(),
            base_url: String(pk.sandbase?.base_url || 'https://api.sandbase.ai/v1').trim(),
            model: String(pk.sandbase?.model || 'deepseek/deepseek-v4.1-flash:free').trim(),
        },
    };
}

function hasValidPersonalKeyForProvider(provider, personalKeys) {
    if (provider === 'gemini') {
        return Boolean(personalKeys?.gemini?.api_key);
    }
    if (provider === 'sandbase') {
        return Boolean(personalKeys?.sandbase?.api_key && personalKeys?.sandbase?.base_url);
    }
    // ShiroHaru never has a Personal Key code path
    return false;
}

/**
 * Pure deterministic route resolver.
 * - Paid/Owner plans and default server-granted models ALWAYS route via Gateway server.
 * - Personal Key is restricted strictly to Free users on Google AI Studio or Sandbase.
 * - Zero silent cross-route fallback once a route is selected.
 */
function resolveRoute(modelId, prefs = {}, entitlements = {}, personalKeys = {}) {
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

    const plan = String(entitlements?.user?.plan || '').toLowerCase();
    const role = String(entitlements?.user?.role || '').toLowerCase();
    const isPaidOrOwner = plan === 'paid' || plan === 'owner' || role === 'owner';

    const routePrefs = prefs?.route_pref || prefs || {};
    let pref = String(routePrefs[m.provider] || 'auto').toLowerCase();
    if (pref === 'byok') pref = 'personal_key';

    const serverOk = m.access === 'server';
    const personalAllowed = !isPaidOrOwner
        && m.provider !== 'shiroharu'
        && Boolean(m.personal_key_allowed ?? m.byok_allowed);
    const personalOk = personalAllowed && hasValidPersonalKeyForProvider(m.provider, personalKeys);

    // Paid / Owner always route through Gateway server
    if (isPaidOrOwner || serverOk) {
        if (pref === 'personal_key' && isPaidOrOwner) {
            // Paid users never use Personal Key
            if (serverOk) return { route: 'server', model: m };
        }
        if (pref === 'personal_key' && !isPaidOrOwner) {
            if (personalOk) return { route: 'personal_key', model: m, personalConfig: personalKeys[m.provider] };
            throw new LLMError({
                code: 'PERSONAL_KEY_MISSING',
                status: 400,
                message: `Personal Key untuk ${m.label} belum dikonfigurasi.`,
                model: m.id,
                action: 'personal_key',
            });
        }
        if (serverOk) {
            return { route: 'server', model: m };
        }
    }

    if (pref === 'server') {
        throw new LLMError({
            code: 'MODEL_LOCKED',
            status: 403,
            message: `Model ${m.label} terkunci pada mode Server (membutuhkan paket Paid aktif).`,
            model: m.id,
            action: personalAllowed ? 'personal_key' : 'subscribe',
        });
    }

    if (pref === 'personal_key') {
        if (personalOk) {
            return { route: 'personal_key', model: m, personalConfig: personalKeys[m.provider] };
        }
        if (personalAllowed) {
            throw new LLMError({
                code: 'PERSONAL_KEY_MISSING',
                status: 400,
                message: `Personal Key untuk ${m.label} belum dikonfigurasi.`,
                model: m.id,
                action: 'personal_key',
            });
        }
        throw new LLMError({
            code: 'MODEL_LOCKED',
            status: 403,
            message: `Model ${m.label} hanya tersedia lewat ShiroHaru Server.`,
            model: m.id,
            action: 'subscribe',
        });
    }

    // auto (for Free plan when serverOk is false)
    if (personalOk) {
        return { route: 'personal_key', model: m, personalConfig: personalKeys[m.provider] };
    }
    throw new LLMError({
        code: 'MODEL_LOCKED',
        status: 403,
        message: personalAllowed
            ? `Model ${m.label} terkunci. Berlangganan paket Paid atau gunakan Personal Key Google AI Studio / Sandbase (Free plan).`
            : `Model ${m.label} terkunci dan membutuhkan langganan Paid ShiroHaru.`,
        model: m.id,
        action: personalAllowed ? 'personal_key' : 'subscribe',
    });
}

function getActiveProviderConfig(store, entitlementStore = null, { throwOnError = false } = {}) {
    const raw = store.getProvidersRaw();
    const entState = entitlementStore ? entitlementStore.getState() : { models: [] };
    const personalKeys = extractPersonalKeys(raw);
    try {
        const resolved = resolveRoute(raw.active_model_id, { route_pref: raw.route_pref }, entState, personalKeys);
        return {
            id: resolved.model.id,
            provider: resolved.model.provider,
            label: resolved.model.label,
            route: resolved.route,
            tier: raw.active_tier || 'high',
            variant_id: raw.model_variants?.[resolved.model.id] || '',
            model: resolved.model,
            personalConfig: resolved.personalConfig || null,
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

    let cleaned = src.replace(/<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/gi, (full, inner) => {
        try {
            const parsed = JSON.parse(inner);
            if (tryConsumeParsedJson(parsed)) return '';
        } catch (_) {}
        return full;
    });

    cleaned = cleaned.replace(/```(?:json)?\s*([\s\S]*?)\s*```/gi, (full, inner) => {
        const trimmedInner = String(inner || '').trim();
        if (!trimmedInner.startsWith('{') && !trimmedInner.startsWith('[')) return full;
        try {
            const parsed = JSON.parse(trimmedInner);
            if (tryConsumeParsedJson(parsed)) return '';
        } catch (_) {}
        return full;
    });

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
        return gatewayClient.streamChat({
            ...req,
            model: resolved.model.id,
            variant_id: req.variant_id || undefined,
            tier: req.tier || undefined,
        }, { signal });
    }

    if (resolved.route === 'personal_key') {
        if (resolved.model.provider === 'gemini') {
            const preferredModel = req.variant_id
                || resolved.personalConfig?.model
                || (resolved.model.id === 'gemini-high' ? 'gemini-4-neon' : 'gemini-2.5-flash');
            return streamPersonalGemini({
                apiKey: resolved.personalConfig?.api_key,
                modelId: preferredModel,
                registryModelId: resolved.model.id,
                req,
                signal,
                fetchImpl,
            });
        }
        if (resolved.model.provider === 'sandbase') {
            return streamPersonalSandbase({
                apiKey: resolved.personalConfig?.api_key,
                baseUrl: resolved.personalConfig?.base_url,
                modelId: req.variant_id || resolved.personalConfig?.model || 'deepseek/deepseek-v4.1-flash:free',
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
    variantId = null,
    tier = null,
    messages,
    tools = [],
    maxTokens = null,
    temperature = 0.2,
    signal = null,
    timeoutMs = 360000,
    onToken = null,
    onThought = null,
    fetchImpl = null,
}) {
    const raw = store.getProvidersRaw();
    const targetModelId = modelId || raw.active_model_id;
    const targetTier = tier || raw.active_tier || 'high';
    const targetVariant = variantId || (targetModelId ? raw.model_variants?.[targetModelId] : '') || '';
    const entState = entitlementStore ? entitlementStore.getState() : { models: [], tiers: {} };
    const personalKeys = extractPersonalKeys(raw);

    const resolved = resolveRoute(targetModelId, { route_pref: raw.route_pref }, entState, personalKeys);
    const tierInfo = entState?.tiers?.[targetTier] || null;
    const modelMaxOut = Number(resolved.model?.max_output_tokens) || 16384;
    const tierMaxOut = Number(tierInfo?.max_output) || modelMaxOut;
    const effectiveMaxTokens = maxTokens ? Math.min(modelMaxOut, Number(maxTokens)) : Math.min(modelMaxOut, tierMaxOut);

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
        variant_id: targetVariant || undefined,
        tier: targetTier,
        messages,
        tools,
        temperature,
        max_tokens: effectiveMaxTokens,
        stream: true,
    };

    let textOut = '';
    let thoughtOut = '';
    const toolCalls = [];
    let usage = null;
    let finishReason = 'stop';

    try {
        const stream = createProviderStream({ resolved, req, gatewayClient, signal: reqCtrl.signal, fetchImpl });
        for await (const ev of stream) {
            if (!ev) continue;
            if (ev.event === 'thought' && typeof ev.data?.text === 'string') {
                thoughtOut += ev.data.text;
                if (typeof onThought === 'function') onThought(ev.data.text);
            } else if (ev.event === 'delta' && typeof ev.data?.text === 'string') {
                textOut += ev.data.text;
                if (typeof onToken === 'function') onToken(ev.data.text);
            } else if (ev.event === 'tool_call' && ev.data?.name) {
                let parsedArgs = {};
                let argsParseError = false;
                if (typeof ev.data.arguments === 'string') {
                    try { parsedArgs = JSON.parse(ev.data.arguments || '{}'); } catch (_) { parsedArgs = {}; argsParseError = true; }
                } else if (ev.data.arguments && typeof ev.data.arguments === 'object') {
                    parsedArgs = ev.data.arguments;
                }
                toolCalls.push({
                    id: ev.data.id || `tc_${crypto.randomBytes(5).toString('hex')}`,
                    name: String(ev.data.name),
                    args: parsedArgs,
                    argsParseError,
                    thoughtSignature: ev.data.thoughtSignature || undefined,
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
        thoughtText: thoughtOut,
        toolCalls,
        modelUsed: resolved.model.id,
        variantUsed: targetVariant || resolved.model.upstream_id || resolved.model.id,
        tierUsed: targetTier,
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
    variantId = null,
    tier = null,
    messages,
    maxTokens = null,
    temperature = 0.2,
    onToken = null,
    onThought = null,
    signal = null,
    timeoutMs = 180000,
    fetchImpl = null,
}) {
    const turn = await callLLMAgentTurn({
        store,
        entitlementStore,
        gatewayClient,
        modelId,
        variantId,
        tier,
        messages,
        tools: [],
        maxTokens,
        temperature,
        onToken,
        onThought,
        signal,
        timeoutMs,
        fetchImpl,
    });
    return turn.text;
}

async function fetchGeminiModels(apiKey, fetchImpl = null) {
    if (!apiKey) return DEFAULT_GEMINI_MODELS;
    try {
        const list = await fetchPersonalGeminiModels(apiKey, fetchImpl);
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
            ? raw.personal_keys.google_studio.api_key
            : key;
        return await validatePersonalKey({ provider: 'google_studio', api_key: effectiveKey }, fetchImpl);
    }
    if (provider === 'sandbase') {
        const key = String(overrideConfig?.api_key || '').trim();
        const effectiveKey = (!key || key.includes('...') || /^\*+$/.test(key))
            ? raw.personal_keys.sandbase.api_key
            : key;
        return await validatePersonalKey({
            provider: 'sandbase',
            api_key: effectiveKey,
            base_url: overrideConfig?.base_url || raw.personal_keys.sandbase.base_url,
            model: overrideConfig?.model || raw.personal_keys.sandbase.model,
        }, fetchImpl);
    }
    return {
        success: false,
        code: 'MODEL_UNKNOWN',
        error: 'Hanya Google AI Studio (Personal Key) dan Sandbase AI (Personal Key) yang dapat dites secara lokal.',
    };
}

module.exports = {
    LLMError,
    DEFAULT_GEMINI_MODELS,
    extractPersonalKeys,
    resolveRoute,
    getActiveProviderConfig,
    parsePromptToolCalls,
    callLLMAgentTurn,
    callLLMChat,
    fetchGeminiModels,
    testProviderConnection,
    validatePersonalKey,
};
