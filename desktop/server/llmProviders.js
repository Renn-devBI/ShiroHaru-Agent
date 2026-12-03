const DEFAULT_GEMINI_MODELS = [
    'gemini-3.8-flash',
    'gemini-2.5-flash',
    'gemini-2.5-flash-lite',
    'gemini-2.5-pro',
];

function buildOpenAICompletionsUrl(baseUrl) {
    let base = String(baseUrl || '').trim().replace(/\/+$/, '');
    if (!base) return '';
    if (base.endsWith('/chat/completions')) return base;
    if (base.endsWith('/v1') || base.endsWith('/v2') || base.endsWith('/v3')) return `${base}/chat/completions`;
    return `${base}/v1/chat/completions`;
}

function isGeminiModelUnavailableError(status, bodyText) {
    if (status === 404 || status === 429 || status === 503) return true;
    if (status === 400 && /no longer available|not found|not supported for generateContent|quota|rate limit/i.test(bodyText || '')) {
        return true;
    }
    return false;
}

function scoreGeminiModelName(name) {
    const m = name.match(/gemini-(\d+)(?:\.(\d+))?/i);
    const maj = m ? parseInt(m[1], 10) : 0;
    const min = m && m[2] ? parseInt(m[2], 10) : 0;
    let bonus = 0;
    if (name.includes('flash') && !name.includes('lite')) bonus = 30;
    else if (name.includes('lite')) bonus = 25;
    else if (name.includes('pro')) bonus = 20;
    if (name.includes('exp') || name.includes('preview')) bonus -= 5;
    return maj * 1000 + min * 100 + bonus;
}

async function fetchGeminiModels(apiKey) {
    if (!apiKey) return [...DEFAULT_GEMINI_MODELS];
    try {
        const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`);
        if (!res.ok) return [...DEFAULT_GEMINI_MODELS];
        const data = await res.json();
        const fetched = (data.models || [])
            .filter(m => (m.supportedGenerationMethods || []).includes('generateContent'))
            .map(m => String(m.name || '').replace(/^models\//, ''))
            .filter(name => name && /^gemini-/i.test(name) && !/embedding|imagen|veo|tts|audio|live/i.test(name));
        if (!fetched.length) return [...DEFAULT_GEMINI_MODELS];
        fetched.sort((a, b) => scoreGeminiModelName(b) - scoreGeminiModelName(a));
        return Array.from(new Set(fetched));
    } catch (_) {
        return [...DEFAULT_GEMINI_MODELS];
    }
}

async function getGeminiFallbackChain(apiKey, selectedModel) {
    const live = await fetchGeminiModels(apiKey);
    const highQuotaPreferred = [
        selectedModel,
        'gemini-2.5-flash-lite',
        'gemini-2.5-flash',
        'gemini-3.8-flash',
        'gemini-2.5-pro',
        ...live,
    ].filter(Boolean);
    return Array.from(new Set(highQuotaPreferred));
}

async function testProviderConnection(store, providerId, overrideCfg) {
    const current = store.getProvidersRaw();
    const cfg = { ...(current[providerId] || {}) };
    if (overrideCfg && typeof overrideCfg === 'object') {
        for (const [k, v] of Object.entries(overrideCfg)) {
            if (typeof v === 'string' && v.trim() && !v.includes('...') && !/^\*+$/.test(v)) {
                cfg[k] = v.replace(/[\r\n]/g, '').trim();
            }
        }
    }

    if (providerId === 'google_studio') {
        if (!cfg.api_key) return { success: false, error: 'Google AI Studio API key belum diisi.' };
        try {
            const url = `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(cfg.api_key)}`;
            const res = await fetch(url);
            if (!res.ok) {
                const txt = await res.text();
                return { success: false, error: `HTTP ${res.status}: ${txt.slice(0, 180)}` };
            }
            const data = await res.json();
            const count = Array.isArray(data.models) ? data.models.length : 0;
            return { success: true, message: `Terhubung ke Google AI Studio (${count} model Gemini tersedia).` };
        } catch (err) {
            return { success: false, error: err.message };
        }
    }

    if (providerId === 'sandbase') {
        if (!cfg.api_key) return { success: false, error: 'Sandbase AI API key belum diisi.' };
        const endpoint = buildOpenAICompletionsUrl(cfg.base_url || 'https://api.sandbase.ai/v1');
        try {
            const res = await fetch(endpoint, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${cfg.api_key}`,
                },
                body: JSON.stringify({
                    model: cfg.model || 'sandbase-pro',
                    messages: [{ role: 'user', content: 'ping' }],
                    max_tokens: 8,
                }),
            });
            if (!res.ok) {
                const txt = await res.text();
                return { success: false, error: `HTTP ${res.status}: ${txt.slice(0, 180)}` };
            }
            return { success: true, message: `Terhubung ke Sandbase AI (${cfg.model || 'sandbase-pro'}).` };
        } catch (err) {
            return { success: false, error: err.message };
        }
    }

    if (providerId === 'shiroharu_key') {
        if (!cfg.api_key) return { success: false, error: 'ShiroHaru-KEY belum diisi.' };
        if (!cfg.endpoint_url) return { success: false, error: 'Endpoint URL ShiroHaru Cloud Engine belum diisi.' };
        const base = String(cfg.endpoint_url).trim().replace(/\/+$/, '');
        try {
            const res = await fetch(`${base}/api/models`, {
                headers: { 'Authorization': `Bearer ${cfg.api_key}`, 'X-API-Key': cfg.api_key },
            });
            if (res.ok) {
                return { success: true, message: 'Terhubung ke ShiroHaru Cloud Engine.' };
            }
            const oai = await fetch(buildOpenAICompletionsUrl(base), {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${cfg.api_key}`,
                    'X-API-Key': cfg.api_key,
                },
                body: JSON.stringify({
                    model: cfg.model || 'ShiroHaru-Lyra-Agent',
                    messages: [{ role: 'user', content: 'ping' }],
                    max_tokens: 8,
                }),
            });
            if (!oai.ok) {
                const txt = await oai.text();
                return { success: false, error: `HTTP ${oai.status}: ${txt.slice(0, 180)}` };
            }
            return { success: true, message: 'Terhubung ke ShiroHaru Cloud Engine (API Connected).' };
        } catch (err) {
            return { success: false, error: err.message };
        }
    }

    return { success: false, error: 'Provider tidak dikenal.' };
}

function getActiveProviderConfig(store) {
    const all = store.getProvidersRaw();
    const order = [all.active_provider, 'google_studio', 'shiroharu_key', 'sandbase'];
    for (const id of order) {
        const cfg = all[id];
        if (!cfg) continue;
        if (id === 'google_studio' && cfg.api_key) return { id, ...cfg };
        if (id === 'sandbase' && cfg.api_key) return { id, ...cfg };
        if (id === 'shiroharu_key' && cfg.api_key && cfg.endpoint_url) return { id, ...cfg };
    }
    return null;
}

function toGeminiContents(messages) {
    const sysParts = [];
    const contents = [];
    for (const m of messages) {
        if (m.role === 'system') {
            sysParts.push({ text: String(m.content || '') });
            continue;
        }
        if (m.role === 'assistant') {
            // Preserve exact Gemini model parts (including thoughtSignature / thought tokens!)
            if (Array.isArray(m.rawGeminiParts) && m.rawGeminiParts.length) {
                contents.push({ role: 'model', parts: m.rawGeminiParts });
                continue;
            }
            const parts = [];
            if (m.content) parts.push({ text: String(m.content) });
            if (Array.isArray(m.tool_calls)) {
                for (const tc of m.tool_calls) {
                    const fcPart = { functionCall: { name: tc.name, args: tc.args || {} } };
                    if (tc.thoughtSignature) {
                        fcPart.thoughtSignature = tc.thoughtSignature;
                    } else {
                        fcPart.thoughtSignature = 'skip_thought_signature_validator';
                    }
                    parts.push(fcPart);
                }
            }
            if (parts.length) contents.push({ role: 'model', parts });
            continue;
        }
        if (m.role === 'tool') {
            contents.push({
                role: 'user',
                parts: [{
                    functionResponse: {
                        name: m.name || 'tool',
                        response: { result: String(m.content || '') },
                    },
                }],
            });
            continue;
        }
        contents.push({ role: 'user', parts: [{ text: String(m.content || '') }] });
    }
    return { sysParts, contents };
}

function toOpenAIMessages(messages) {
    return messages.map(m => {
        if (m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length) {
            return {
                role: 'assistant',
                content: m.content || null,
                tool_calls: m.tool_calls.map(tc => ({
                    id: tc.id || ('call_' + tc.name),
                    type: 'function',
                    function: { name: tc.name, arguments: JSON.stringify(tc.args || {}) },
                })),
            };
        }
        if (m.role === 'tool') {
            return {
                role: 'tool',
                tool_call_id: m.tool_call_id || ('call_' + (m.name || 'tool')),
                name: m.name || 'tool',
                content: String(m.content || ''),
            };
        }
        return { role: m.role, content: String(m.content || '') };
    });
}

function parsePromptToolCalls(text) {
    const calls = [];
    let cleaned = String(text || '');
    const rx = /<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/gi;
    let m;
    while ((m = rx.exec(cleaned)) !== null) {
        try {
            const obj = JSON.parse(m[1]);
            const name = obj.tool || obj.name;
            if (name) {
                calls.push({
                    id: 'tc_' + Date.now() + '_' + calls.length,
                    name,
                    args: obj.args || obj.arguments || {},
                });
            }
        } catch (_) {}
    }
    cleaned = cleaned.replace(rx, '').trim();
    return { calls, text: cleaned };
}

async function callLLMAgentTurn({ store, messages, tools = [], maxTokens = 4096, temperature = 0.2, onModelSwitch = null }) {
    const active = getActiveProviderConfig(store);
    if (!active) {
        throw new Error('Belum ada API Key aktif. Buka Settings -> Models & API Keys untuk mengisi API Key Anda.');
    }

    if (active.id === 'google_studio') {
        const primaryModel = active.custom_model || active.model || 'gemini-3.8-flash';
        const allowAuto = active.auto_switch_model !== false;
        const candidates = allowAuto
            ? (await getGeminiFallbackChain(active.api_key, primaryModel)).slice(0, 4)
            : [primaryModel];
        const { sysParts, contents } = toGeminiContents(messages);

        const buildBody = () => {
            const body = {
                contents,
                generationConfig: { temperature, maxOutputTokens: maxTokens },
            };
            if (sysParts.length) body.systemInstruction = { parts: sysParts };
            if (Array.isArray(tools) && tools.length) {
                body.tools = [{
                    functionDeclarations: tools.map(t => ({
                        name: t.name,
                        description: t.description,
                        parameters: t.parameters,
                    })),
                }];
                body.toolConfig = { functionCallingConfig: { mode: 'AUTO' } };
            }
            return body;
        };

        let lastErr = '';
        for (let idx = 0; idx < candidates.length; idx++) {
            const model = candidates[idx];
            if (idx > 0 && typeof onModelSwitch === 'function') {
                onModelSwitch({ from: candidates[idx - 1], to: model, reason: lastErr.slice(0, 120) });
            }
            const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(active.api_key)}`;
            const res = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(buildBody()),
            });
            if (!res.ok) {
                const errTxt = await res.text();
                lastErr = `HTTP ${res.status}: ${errTxt.slice(0, 260)}`;
                if (allowAuto && idx + 1 < candidates.length && isGeminiModelUnavailableError(res.status, errTxt)) {
                    store.saveProviders({ google_studio: { model: candidates[idx + 1], custom_model: '' } });
                    continue;
                }
                throw new Error(`Google AI Studio (${model}) ${lastErr}`);
            }
            const data = await res.json();
            const parts = data?.candidates?.[0]?.content?.parts || [];
            let textOut = '';
            let thoughtOut = '';
            const toolCalls = [];
            for (const p of parts) {
                if (p.thought && p.text) {
                    thoughtOut += p.text;
                } else if (p.text) {
                    textOut += p.text;
                }
                if (p.functionCall && p.functionCall.name) {
                    toolCalls.push({
                        id: 'fc_' + Date.now() + '_' + toolCalls.length,
                        name: p.functionCall.name,
                        args: p.functionCall.args || {},
                        thoughtSignature: p.thoughtSignature || p.thought_signature || null,
                    });
                }
            }
            return {
                text: textOut,
                thoughtText: thoughtOut,
                toolCalls,
                rawGeminiParts: parts,
                modelUsed: model,
                providerId: 'google_studio',
            };
        }
    }

    // OpenAI-compatible (Sandbase AI or ShiroHaru-KEY) with prompt-tool fallback
    const endpoint = active.id === 'sandbase'
        ? buildOpenAICompletionsUrl(active.base_url || 'https://api.sandbase.ai/v1')
        : buildOpenAICompletionsUrl(active.endpoint_url);
    const model = active.model || (active.id === 'sandbase' ? 'sandbase-pro' : 'ShiroHaru-Lyra-Agent');
    const headers = {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${active.api_key}`,
        'X-API-Key': active.api_key,
    };

    const oaiMsgs = toOpenAIMessages(messages);
    const payload = {
        model,
        messages: oaiMsgs,
        max_tokens: maxTokens,
        temperature,
        stream: false,
    };
    if (Array.isArray(tools) && tools.length) {
        payload.tools = tools.map(t => ({
            type: 'function',
            function: { name: t.name, description: t.description, parameters: t.parameters },
        }));
        payload.tool_choice = 'auto';
    }

    let res = await fetch(endpoint, { method: 'POST', headers, body: JSON.stringify(payload) });
    if (!res.ok && payload.tools && (res.status === 400 || res.status === 422)) {
        const toolSpecText = tools.map(t => `- ${t.name}(${JSON.stringify(t.parameters)}): ${t.description}`).join('\n');
        const fallbackMsgs = [
            {
                role: 'system',
                content: `Jika kamu perlu menjalankan aksi pada PC atau workspace, keluarkan tag:\n<tool_call>{"tool":"NAMA_TOOL","args":{...}}</tool_call>\nTool yang tersedia:\n${toolSpecText}`,
            },
            ...messages.map(m => ({
                role: m.role === 'tool' ? 'user' : m.role,
                content: m.role === 'tool' ? `[Hasil ${m.name}]: ${m.content}` : (m.content || JSON.stringify(m.tool_calls || '')),
            })),
        ];
        res = await fetch(endpoint, {
            method: 'POST',
            headers,
            body: JSON.stringify({ model, messages: fallbackMsgs, max_tokens: maxTokens, temperature, stream: false }),
        });
        if (!res.ok) {
            const errTxt = await res.text();
            throw new Error(`Provider ${active.id} HTTP ${res.status}: ${errTxt.slice(0, 260)}`);
        }
        const fbData = await res.json();
        const rawText = fbData?.choices?.[0]?.message?.content || '';
        const parsed = parsePromptToolCalls(rawText);
        return { text: parsed.text, thoughtText: '', toolCalls: parsed.calls, modelUsed: model, providerId: active.id };
    }

    if (!res.ok) {
        const errTxt = await res.text();
        throw new Error(`Provider ${active.id} HTTP ${res.status}: ${errTxt.slice(0, 260)}`);
    }

    const data = await res.json();
    const msg = data?.choices?.[0]?.message || {};
    const toolCalls = [];
    if (Array.isArray(msg.tool_calls)) {
        for (const tc of msg.tool_calls) {
            let parsedArgs = {};
            try {
                parsedArgs = typeof tc.function?.arguments === 'string'
                    ? JSON.parse(tc.function.arguments || '{}')
                    : (tc.function?.arguments || {});
            } catch (_) {}
            if (tc.function?.name) {
                toolCalls.push({
                    id: tc.id || ('tc_' + Date.now()),
                    name: tc.function.name,
                    args: parsedArgs,
                });
            }
        }
    }
    const rawContent = msg.content || '';
    if (!toolCalls.length && rawContent.includes('<tool_call>')) {
        const parsed = parsePromptToolCalls(rawContent);
        return { text: parsed.text, thoughtText: '', toolCalls: parsed.calls, modelUsed: model, providerId: active.id };
    }
    return { text: rawContent, thoughtText: '', toolCalls, modelUsed: model, providerId: active.id };
}

async function callLLMChat({ store, messages, maxTokens = 4096, temperature = 0.2, onToken = null }) {
    const active = getActiveProviderConfig(store);
    if (!active) {
        throw new Error('Belum ada API Key aktif. Buka Settings -> Models & API Keys untuk mengisi API Key Anda.');
    }

    if (active.id === 'google_studio') {
        const primaryModel = active.custom_model || active.model || 'gemini-3.8-flash';
        const allowAuto = active.auto_switch_model !== false;
        const candidates = allowAuto
            ? (await getGeminiFallbackChain(active.api_key, primaryModel)).slice(0, 4)
            : [primaryModel];
        const { sysParts, contents } = toGeminiContents(messages);
        const body = { contents, generationConfig: { temperature, maxOutputTokens: maxTokens } };
        if (sysParts.length) body.systemInstruction = { parts: sysParts };

        for (let idx = 0; idx < candidates.length; idx++) {
            const model = candidates[idx];
            if (typeof onToken === 'function') {
                const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse&key=${encodeURIComponent(active.api_key)}`;
                const res = await fetch(url, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(body),
                });
                if (!res.ok) {
                    const errText = await res.text();
                    if (allowAuto && idx + 1 < candidates.length && isGeminiModelUnavailableError(res.status, errText)) {
                        store.saveProviders({ google_studio: { model: candidates[idx + 1], custom_model: '' } });
                        continue;
                    }
                    throw new Error(`Google AI Studio (${model}) HTTP ${res.status}: ${errText.slice(0, 260)}`);
                }
                const reader = res.body.getReader();
                const decoder = new TextDecoder('utf8');
                let buf = '';
                let fullText = '';
                while (true) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    buf += decoder.decode(value, { stream: true });
                    const lines = buf.split('\n');
                    buf = lines.pop();
                    for (const line of lines) {
                        const trimmed = line.trim();
                        if (!trimmed.startsWith('data:')) continue;
                        const rawJson = trimmed.slice(5).trim();
                        if (!rawJson || rawJson === '[DONE]') continue;
                        try {
                            const obj = JSON.parse(rawJson);
                            const parts = obj?.candidates?.[0]?.content?.parts || [];
                            for (const p of parts) {
                                if (!p.thought && p.text) {
                                    fullText += p.text;
                                    onToken(p.text);
                                }
                            }
                        } catch (_) {}
                    }
                }
                return fullText;
            }

            const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(active.api_key)}`;
            const res = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            });
            if (!res.ok) {
                const errText = await res.text();
                if (allowAuto && idx + 1 < candidates.length && isGeminiModelUnavailableError(res.status, errText)) {
                    store.saveProviders({ google_studio: { model: candidates[idx + 1], custom_model: '' } });
                    continue;
                }
                throw new Error(`Google AI Studio (${model}) HTTP ${res.status}: ${errText.slice(0, 260)}`);
            }
            const data = await res.json();
            const parts = data?.candidates?.[0]?.content?.parts || [];
            return parts.filter(p => !p.thought).map(p => p.text || '').join('');
        }
    }

    const endpoint = active.id === 'sandbase'
        ? buildOpenAICompletionsUrl(active.base_url || 'https://api.sandbase.ai/v1')
        : buildOpenAICompletionsUrl(active.endpoint_url);
    const model = active.model || (active.id === 'sandbase' ? 'sandbase-pro' : 'ShiroHaru-Lyra-Agent');
    const headers = {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${active.api_key}`,
        'X-API-Key': active.api_key,
    };
    const streaming = typeof onToken === 'function';
    const res = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({ model, messages, max_tokens: maxTokens, temperature, stream: streaming }),
    });
    if (!res.ok) {
        const errText = await res.text();
        throw new Error(`Provider ${active.id} HTTP ${res.status}: ${errText.slice(0, 260)}`);
    }
    if (!streaming) {
        const data = await res.json();
        return data?.choices?.[0]?.message?.content || '';
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf8');
    let buf = '';
    let fullText = '';
    while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop();
        for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed.startsWith('data:')) continue;
            const payload = trimmed.slice(5).trim();
            if (!payload || payload === '[DONE]') continue;
            try {
                const parsed = JSON.parse(payload);
                const delta = parsed?.choices?.[0]?.delta?.content;
                if (delta) {
                    fullText += delta;
                    onToken(delta);
                }
            } catch (_) {}
        }
    }
    return fullText;
}

module.exports = {
    DEFAULT_GEMINI_MODELS,
    fetchGeminiModels,
    getGeminiFallbackChain,
    toGeminiContents,
    testProviderConnection,
    getActiveProviderConfig,
    callLLMAgentTurn,
    callLLMChat,
};
