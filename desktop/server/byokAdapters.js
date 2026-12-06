const crypto = require('crypto');
const { LLMError } = require('./llmError');

const GEMINI_HOST = ['https:', '', 'generativelanguage.googleapis.com'].join('/');

function sleep(ms, signal) {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(signal.reason || new Error('ABORTED'));
        const t = setTimeout(resolve, ms);
        if (signal) {
            signal.addEventListener('abort', () => {
                clearTimeout(t);
                reject(signal.reason || new Error('ABORTED'));
            }, { once: true });
        }
    });
}

function buildOpenAICompletionsUrl(baseUrl) {
    const base = String(baseUrl || '').trim().replace(/\/+$/, '');
    if (!base) return '';
    if (base.endsWith('/chat/completions')) return base;
    if (/\/v\d+$/i.test(base) || /\/openai$/i.test(base)) return `${base}/chat/completions`;
    return `${base}/v1/chat/completions`;
}

async function readErrorSnippet(res) {
    try {
        const raw = await res.text();
        if (!raw) return '';
        try {
            const j = JSON.parse(raw);
            const msg = j?.error?.message || j?.message || j?.detail || (typeof j?.error === 'string' ? j.error : '');
            if (msg) return String(msg).replace(/\s+/g, ' ').trim().slice(0, 220);
        } catch (_) {}
        return String(raw).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 220);
    } catch (_) {
        return '';
    }
}

function toGeminiPayload(req) {
    const sysParts = [];
    const contents = [];
    for (const m of (Array.isArray(req.messages) ? req.messages : [])) {
        if (!m) continue;
        if (m.role === 'system') {
            const text = typeof m.content === 'string' ? m.content : JSON.stringify(m.content || '');
            if (text) sysParts.push({ text });
            continue;
        }
        if (m.role === 'assistant') {
            const parts = [];
            if (typeof m.content === 'string' && m.content) parts.push({ text: m.content });
            if (Array.isArray(m.tool_calls)) {
                for (const tc of m.tool_calls) {
                    const name = tc?.function?.name || tc?.name;
                    if (!name) continue;
                    let args = tc?.args || {};
                    if (typeof tc?.function?.arguments === 'string') {
                        try { args = JSON.parse(tc.function.arguments); } catch (_) { args = {}; }
                    } else if (typeof tc?.arguments === 'string') {
                        try { args = JSON.parse(tc.arguments); } catch (_) { args = {}; }
                    }
                    parts.push({
                        functionCall: { name, args },
                        thoughtSignature: tc.thoughtSignature || 'skip_thought_signature_validator',
                    });
                }
            }
            if (parts.length) contents.push({ role: 'model', parts });
            continue;
        }
        if (m.role === 'tool') {
            const fnPart = {
                functionResponse: {
                    name: m.name || m.tool_call_id || 'tool',
                    response: { result: typeof m.content === 'string' ? m.content : JSON.stringify(m.content || '') },
                },
            };
            const prev = contents[contents.length - 1];
            if (prev && prev.role === 'user' && Array.isArray(prev.parts) && prev.parts.some(p => p.functionResponse)) {
                prev.parts.push(fnPart);
            } else {
                contents.push({ role: 'user', parts: [fnPart] });
            }
            continue;
        }
        const parts = [];
        if (typeof m.content === 'string') {
            parts.push({ text: m.content });
        } else if (Array.isArray(m.content)) {
            for (const item of m.content) {
                if (!item) continue;
                if (item.type === 'text' && item.text !== undefined) parts.push({ text: String(item.text) });
                else if (item.type === 'image' && item.data) {
                    parts.push({ inlineData: { mimeType: item.mime_type || item.mimeType || 'image/jpeg', data: String(item.data) } });
                }
            }
        }
        if (parts.length) contents.push({ role: 'user', parts });
    }

    const body = {
        contents,
        generationConfig: {
            temperature: req.temperature !== undefined ? Number(req.temperature) : 0.7,
            maxOutputTokens: Number(req.max_tokens) || 4096,
        },
    };
    if (sysParts.length) body.systemInstruction = { parts: sysParts };
    if (Array.isArray(req.tools) && req.tools.length) {
        body.tools = [{
            functionDeclarations: req.tools.map(t => ({
                name: t.name,
                description: t.description || '',
                parameters: t.parameters || { type: 'object', properties: {} },
            })),
        }];
        body.toolConfig = { functionCallingConfig: { mode: 'AUTO' } };
    }
    return body;
}

function buildCompactPromptToolGuide(tools) {
    if (!Array.isArray(tools) || !tools.length) return '';
    const list = tools.map(t => {
        const props = t?.parameters?.properties ? Object.keys(t.parameters.properties).join(', ') : '';
        const desc = String(t.description || '').replace(/\s+/g, ' ').trim().slice(0, 90);
        return `- ${t.name}(${props}): ${desc}`;
    }).join('\n');
    return `\n\n[AVAILABLE TOOLS - XML PROTOCOL]\nWhen you need to invoke a tool, output:\n<tool_call>{"name":"tool_name","arguments":{...}}</tool_call>\n[CRITICAL AGENT RULES FOR FILES & CHAT]:\n- You CAN send any local file (MP3, MP4, image, PDF, ZIP, etc.) directly into the chat UI using send_to_chat ({"attachments":[{"path":"..."}],"text":"..."}) or attach_file ({"path":"..."}). NEVER tell the user you cannot attach or send files to chat.\n- When a user asks to download media/music and send the result here, use browser_* / download_file / run_command to obtain the file, verify it exists, and call send_to_chat / attach_file.\nAvailable tools:\n${list}`;
}

function toOpenAIPayload(req, modelId, { includeTools = true, stream = true, injectPromptTools = false } = {}) {
    const rawMsgs = Array.isArray(req.messages) ? req.messages : [];
    const messages = rawMsgs.map(m => {
        if (m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length) {
            if (!includeTools) {
                const tcText = m.tool_calls.map(tc => {
                    const name = tc?.function?.name || tc?.name || 'tool';
                    const args = typeof tc?.function?.arguments === 'string'
                        ? tc.function.arguments
                        : JSON.stringify(tc?.args || tc?.arguments || {});
                    return `<tool_call>{"name":"${name}","arguments":${args}}</tool_call>`;
                }).join('\n');
                return {
                    role: 'assistant',
                    content: [typeof m.content === 'string' ? m.content : '', tcText].filter(Boolean).join('\n'),
                };
            }
            return {
                role: 'assistant',
                content: typeof m.content === 'string' ? m.content : null,
                tool_calls: m.tool_calls.map((tc, idx) => ({
                    id: tc.id || `call_${idx}_${tc.name || 'tool'}`,
                    type: 'function',
                    function: {
                        name: tc?.function?.name || tc?.name || 'tool',
                        arguments: typeof tc?.function?.arguments === 'string'
                            ? tc.function.arguments
                            : JSON.stringify(tc?.args || tc?.arguments || {}),
                    },
                })),
            };
        }
        if (m.role === 'tool') {
            if (!includeTools) {
                const contentStr = typeof m.content === 'string' ? m.content : JSON.stringify(m.content || '');
                return {
                    role: 'user',
                    content: `[Tool Result: ${m.name || m.tool_call_id || 'tool'}]\n${contentStr}`,
                };
            }
            return {
                role: 'tool',
                tool_call_id: m.tool_call_id || `call_${m.name || 'tool'}`,
                name: m.name || 'tool',
                content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content || ''),
            };
        }
        if (Array.isArray(m.content)) {
            return {
                role: m.role,
                content: m.content.filter(p => p?.type === 'text').map(p => String(p.text || '')).join('\n'),
            };
        }
        return { role: m.role, content: String(m.content ?? '') };
    });

    if (injectPromptTools && Array.isArray(req.tools) && req.tools.length) {
        const guide = buildCompactPromptToolGuide(req.tools);
        const sysIdx = messages.findIndex(m => m.role === 'system');
        if (sysIdx >= 0) {
            messages[sysIdx] = { ...messages[sysIdx], content: String(messages[sysIdx].content || '') + guide };
        } else {
            messages.unshift({ role: 'system', content: guide.trim() });
        }
    }

    const body = {
        model: modelId,
        messages,
        max_tokens: Number(req.max_tokens) || 4096,
        temperature: req.temperature !== undefined ? Number(req.temperature) : 0.7,
        stream: Boolean(stream),
    };
    if (includeTools && Array.isArray(req.tools) && req.tools.length) {
        body.tools = req.tools.map(t => ({
            type: 'function',
            function: {
                name: t.name,
                description: String(t.description || '').slice(0, 260),
                parameters: t.parameters || { type: 'object', properties: {} },
            },
        }));
        body.tool_choice = 'auto';
    }
    return body;
}

async function* readSseDataLines(readableBody, signal) {
    const reader = readableBody.getReader();
    const decoder = new TextDecoder('utf8');
    let buf = '';
    try {
        while (true) {
            if (signal && signal.aborted) throw signal.reason || new Error('ABORTED');
            const { done, value } = await reader.read();
            if (done) break;
            buf += decoder.decode(value, { stream: true });
            const lines = buf.split(/\r?\n/);
            buf = lines.pop();
            for (const line of lines) {
                const t = line.trim();
                if (!t || t.startsWith(':')) continue;
                if (t.startsWith('data:')) yield t.slice(5).trim();
            }
        }
        const tail = (buf + decoder.decode()).trim();
        if (tail.startsWith('data:')) yield tail.slice(5).trim();
    } finally {
        try { reader.releaseLock(); } catch (_) {}
    }
}

async function* streamByokGemini({ apiKey, modelId, registryModelId, req, signal = null, fetchImpl = null }) {
    const doFetch = fetchImpl || global.fetch;
    if (!apiKey) {
        throw new LLMError({
            code: 'BYOK_KEY_MISSING',
            status: 400,
            message: 'Google AI Studio API Key (BYOK) belum diisi.',
            action: 'byok',
            model: registryModelId || modelId,
        });
    }
    let targetModel = String(modelId || (registryModelId === 'gemini-high' ? 'gemini-2.5-pro' : 'gemini-2.5-flash')).replace(/^models\//, '');
    const requestId = req?.request_id || crypto.randomUUID();
    const payloadStr = JSON.stringify(toGeminiPayload(req));
    const fallbackPool = registryModelId === 'gemini-high'
        ? ['gemini-2.5-pro', 'gemini-pro-latest', 'gemini-2.5-flash']
        : ['gemini-2.5-flash', 'gemini-flash-latest', 'gemini-3.5-flash'];
    const geminiCandidates = [...new Set([targetModel, ...fallbackPool])];

    let res = null;
    for (let mIdx = 0; mIdx < geminiCandidates.length; mIdx++) {
        targetModel = geminiCandidates[mIdx];
        const url = `${GEMINI_HOST}/v1beta/models/${encodeURIComponent(targetModel)}:streamGenerateContent?alt=sse`;
        for (let attempt = 0; attempt < 2; attempt++) {
            res = await doFetch(url, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-goog-api-key': apiKey,
                },
                body: payloadStr,
                signal: signal || undefined,
            });
            if (res.ok || (res.status < 500 && res.status !== 429) || attempt === 1) break;
            try { await res.text(); } catch (_) {}
            await sleep(700 * (attempt + 1), signal);
        }
        if (res.ok) break;
        // If HTTP 404 (deprecated/unavailable model ID), try next active model candidate
        if (res.status === 404 && mIdx < geminiCandidates.length - 1) {
            try { await res.text(); } catch (_) {}
            continue;
        }
        break;
    }

    if (!res.ok) {
        const detail = await readErrorSnippet(res);
        const suffix = detail ? ` — ${detail}` : '';
        if (res.status === 401 || res.status === 403 || res.status === 400) {
            throw new LLMError({
                code: 'BYOK_KEY_INVALID',
                status: 401,
                message: `Google AI Studio API Key (BYOK) ditolak (HTTP ${res.status})${suffix}`,
                action: 'byok',
                model: registryModelId || targetModel,
                requestId,
            });
        }
        if (res.status === 429) {
            throw new LLMError({
                code: 'RATE_LIMITED',
                status: 429,
                message: `Kuota / rate limit Google AI Studio BYOK tercapai${suffix}`,
                action: 'retry',
                retryAfter: 15,
                model: registryModelId || targetModel,
                requestId,
            });
        }
        throw new LLMError({
            code: 'UPSTREAM_ERROR',
            status: res.status >= 500 ? 502 : res.status,
            message: `Google AI Studio BYOK gagal (HTTP ${res.status})${suffix}`,
            action: 'retry',
            model: registryModelId || targetModel,
            requestId,
        });
    }

    yield { event: 'meta', data: { request_id: requestId, model: registryModelId || targetModel, route: 'byok' } };

    let finishReason = 'stop';
    let lastUsage = null;
    let sawTool = false;
    for await (const raw of readSseDataLines(res.body, signal)) {
        if (!raw || raw === '[DONE]') continue;
        let obj;
        try { obj = JSON.parse(raw); } catch (_) { continue; }
        if (obj.usageMetadata) {
            lastUsage = {
                input_tokens: Number(obj.usageMetadata.promptTokenCount) || 0,
                output_tokens: Number(obj.usageMetadata.candidatesTokenCount) || 0,
            };
        }
        const cand = obj?.candidates?.[0];
        if (cand?.finishReason === 'MAX_TOKENS') finishReason = 'length';
        for (const p of (cand?.content?.parts || [])) {
            if (!p) continue;
            if (!p.thought && typeof p.text === 'string' && p.text.length) {
                yield { event: 'delta', data: { text: p.text } };
            }
            if (p.functionCall?.name) {
                sawTool = true;
                yield {
                    event: 'tool_call',
                    data: {
                        id: `fc_${crypto.randomBytes(6).toString('hex')}`,
                        name: String(p.functionCall.name),
                        arguments: JSON.stringify(p.functionCall.args || {}),
                    },
                };
            }
        }
    }
    if (lastUsage) yield { event: 'usage', data: lastUsage };
    yield { event: 'done', data: { finish_reason: sawTool && finishReason === 'stop' ? 'tool_calls' : finishReason } };
}

function* yieldOpenAiJsonResponse(obj) {
    const choice = obj?.choices?.[0];
    const msg = choice?.message || {};
    let finishReason = choice?.finish_reason || 'stop';
    if (typeof msg.content === 'string' && msg.content.length) {
        yield { event: 'delta', data: { text: msg.content } };
    }
    if (Array.isArray(msg.tool_calls) && msg.tool_calls.length) {
        for (const tc of msg.tool_calls) {
            const name = tc?.function?.name || tc?.name;
            if (!name) continue;
            const args = typeof tc?.function?.arguments === 'string'
                ? tc.function.arguments
                : JSON.stringify(tc?.function?.arguments || tc?.args || {});
            yield {
                event: 'tool_call',
                data: {
                    id: tc.id || `tc_${crypto.randomBytes(6).toString('hex')}`,
                    name: String(name),
                    arguments: args || '{}',
                },
            };
        }
        if (finishReason === 'stop') finishReason = 'tool_calls';
    }
    if (obj?.usage) {
        yield {
            event: 'usage',
            data: {
                input_tokens: Number(obj.usage.prompt_tokens) || 0,
                output_tokens: Number(obj.usage.completion_tokens) || 0,
            },
        };
    }
    yield { event: 'done', data: { finish_reason: finishReason } };
}

async function* streamByokSandbase({ apiKey, baseUrl, modelId, req, signal = null, fetchImpl = null }) {
    const doFetch = fetchImpl || global.fetch;
    if (!apiKey || !baseUrl) {
        throw new LLMError({
            code: 'BYOK_KEY_MISSING',
            status: 400,
            message: 'API Key dan Base URL Sandbase AI (BYOK) belum lengkap.',
            action: 'byok',
            model: 'sandbase',
        });
    }
    const requestId = req?.request_id || crypto.randomUUID();
    const url = buildOpenAICompletionsUrl(baseUrl);
    const hasTools = Array.isArray(req?.tools) && req.tools.length > 0;
    const effectiveModel = modelId || 'sandbase-default';

    // Progressive fallback strategy for OpenAI-compatible upstreams (e.g. Sandbase free/deepseek models):
    // 1. Native tools + stream:true
    // 2. If 400/422/5xx -> XML <tool_call> prompt protocol + stream:true
    // 3. If still 5xx -> XML <tool_call> prompt protocol + stream:false
    const strategies = hasTools
        ? [
            { includeTools: true, stream: true, injectPromptTools: false },
            { includeTools: false, stream: true, injectPromptTools: true },
            { includeTools: false, stream: false, injectPromptTools: true },
        ]
        : [
            { includeTools: false, stream: true, injectPromptTools: false },
            { includeTools: false, stream: false, injectPromptTools: false },
        ];

    let res = null;
    let usedStrategy = strategies[0];
    let lastDetail = '';

    for (let i = 0; i < strategies.length; i++) {
        const strat = strategies[i];
        usedStrategy = strat;
        const payload = toOpenAIPayload(req, effectiveModel, strat);
        res = await doFetch(url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${apiKey}`,
            },
            body: JSON.stringify(payload),
            signal: signal || undefined,
        });

        if (res.ok) break;

        lastDetail = await readErrorSnippet(res);
        if (res.status === 401 || res.status === 403 || res.status === 429) {
            break;
        }
        if (![400, 422].includes(res.status) && res.status < 500) {
            break;
        }
        if (i < strategies.length - 1) {
            await sleep(450 * (i + 1), signal);
        }
    }

    if (!res.ok) {
        const suffix = lastDetail ? ` — ${lastDetail}` : '';
        if (res.status === 401 || res.status === 403) {
            throw new LLMError({
                code: 'BYOK_KEY_INVALID',
                status: 401,
                message: `Sandbase AI API Key (BYOK) ditolak (HTTP ${res.status})${suffix}`,
                action: 'byok',
                model: 'sandbase',
                requestId,
            });
        }
        if (res.status === 429) {
            throw new LLMError({
                code: 'RATE_LIMITED',
                status: 429,
                message: `Rate limit Sandbase AI BYOK tercapai${suffix}`,
                action: 'retry',
                retryAfter: 15,
                model: 'sandbase',
                requestId,
            });
        }
        throw new LLMError({
            code: 'UPSTREAM_ERROR',
            status: res.status >= 500 ? 502 : res.status,
            message: `Sandbase AI BYOK gagal (HTTP ${res.status})${suffix}`,
            action: 'retry',
            model: 'sandbase',
            requestId,
        });
    }

    yield { event: 'meta', data: { request_id: requestId, model: 'sandbase', route: 'byok' } };

    const ctype = String(res.headers?.get ? (res.headers.get('content-type') || '') : '').toLowerCase();
    if (!usedStrategy.stream || (ctype.includes('application/json') && !ctype.includes('text/event-stream'))) {
        const obj = await res.json();
        yield* yieldOpenAiJsonResponse(obj);
        return;
    }

    let finishReason = 'stop';
    let lastUsage = null;
    const toolAcc = new Map();
    for await (const raw of readSseDataLines(res.body, signal)) {
        if (!raw || raw === '[DONE]') continue;
        let obj;
        try { obj = JSON.parse(raw); } catch (_) { continue; }
        if (obj.usage) {
            lastUsage = {
                input_tokens: Number(obj.usage.prompt_tokens) || 0,
                output_tokens: Number(obj.usage.completion_tokens) || 0,
            };
        }
        const choice = obj?.choices?.[0];
        if (!choice) continue;
        if (choice.finish_reason) finishReason = choice.finish_reason;
        const delta = choice.delta || {};
        if (typeof delta.content === 'string' && delta.content.length) {
            yield { event: 'delta', data: { text: delta.content } };
        }
        if (Array.isArray(delta.tool_calls)) {
            for (const tc of delta.tool_calls) {
                const idx = Number.isInteger(tc.index) ? tc.index : 0;
                const entry = toolAcc.get(idx) || {
                    id: tc.id || `tc_${crypto.randomBytes(6).toString('hex')}`,
                    name: '',
                    arguments: '',
                };
                if (tc.id) entry.id = tc.id;
                if (tc.function?.name) entry.name += tc.function.name;
                if (tc.function?.arguments) entry.arguments += tc.function.arguments;
                toolAcc.set(idx, entry);
            }
        }
    }
    if (toolAcc.size > 0) {
        for (const [, tc] of Array.from(toolAcc.entries()).sort((a, b) => a[0] - b[0])) {
            if (!tc.name) continue;
            yield { event: 'tool_call', data: { id: tc.id, name: tc.name, arguments: tc.arguments || '{}' } };
        }
        if (finishReason === 'stop') finishReason = 'tool_calls';
    }
    if (lastUsage) yield { event: 'usage', data: lastUsage };
    yield { event: 'done', data: { finish_reason: finishReason } };
}

async function fetchByokGeminiModels(apiKey, fetchImpl = null) {
    const doFetch = fetchImpl || global.fetch;
    if (!apiKey) return [];
    const res = await doFetch(`${GEMINI_HOST}/v1beta/models`, {
        method: 'GET',
        headers: { 'x-goog-api-key': apiKey },
    });
    if (!res.ok) {
        throw new LLMError({
            code: 'BYOK_KEY_INVALID',
            status: res.status === 401 || res.status === 403 ? 401 : res.status,
            message: `Gagal memuat daftar model Google AI Studio (HTTP ${res.status}).`,
            action: 'byok',
        });
    }
    const data = await res.json();
    const list = Array.isArray(data.models) ? data.models : [];
    return list
        .filter(m => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
        .map(m => ({
            id: String(m.name || '').replace(/^models\//, ''),
            displayName: m.displayName || String(m.name || '').replace(/^models\//, ''),
            inputTokenLimit: m.inputTokenLimit || 0,
            outputTokenLimit: m.outputTokenLimit || 0,
        }));
}

async function testByokConnection({ provider, config, fetchImpl = null }) {
    const doFetch = fetchImpl || global.fetch;
    if (provider === 'google_studio' || provider === 'gemini') {
        const key = String(config?.api_key || '').trim();
        if (!key) return { success: false, code: 'BYOK_KEY_MISSING', error: 'API Key Google AI Studio belum diisi.' };
        try {
            const models = await fetchByokGeminiModels(key, doFetch);
            return { success: true, message: `Terhubung ke Google AI Studio (${models.length} model tersedia).`, models_count: models.length };
        } catch (err) {
            return { success: false, code: err.code || 'BYOK_KEY_INVALID', error: err.message };
        }
    }
    if (provider === 'sandbase') {
        const key = String(config?.api_key || '').trim();
        const baseUrl = String(config?.base_url || '').trim();
        const model = String(config?.model || 'sandbase-default').trim();
        if (!key || !baseUrl) {
            return { success: false, code: 'BYOK_KEY_MISSING', error: 'API Key dan Base URL Sandbase AI wajib diisi.' };
        }
        try {
            const url = buildOpenAICompletionsUrl(baseUrl);
            const res = await doFetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${key}` },
                body: JSON.stringify({ model, messages: [{ role: 'user', content: 'ping' }], max_tokens: 8, stream: false }),
            });
            if (!res.ok) {
                const detail = await readErrorSnippet(res);
                return {
                    success: false,
                    code: res.status === 401 || res.status === 403 ? 'BYOK_KEY_INVALID' : 'UPSTREAM_ERROR',
                    error: `Sandbase AI HTTP ${res.status}${detail ? ' — ' + detail : ''}`,
                };
            }
            return { success: true, message: `Sandbase AI (${model}) terhubung.` };
        } catch (err) {
            return { success: false, code: 'UPSTREAM_UNAVAILABLE', error: err.message };
        }
    }
    return { success: false, code: 'MODEL_UNKNOWN', error: 'Provider BYOK tidak didukung (ShiroHaru hanya lewat Gateway).' };
}

module.exports = {
    GEMINI_HOST,
    buildOpenAICompletionsUrl,
    streamByokGemini,
    streamByokSandbase,
    fetchByokGeminiModels,
    testByokConnection,
};
