const crypto = require('crypto');
const { LLMError } = require('./llmError');

const GEMINI_HOST = ['https:', '', 'generativelanguage.googleapis.com'].join('/');
const SANDBASE_DEFAULT_URL = 'https://api.sandbase.ai/v1';

function buildOpenAICompletionsUrl(baseUrl) {
    const base = String(baseUrl || '').trim().replace(/\/+$/, '');
    if (!base) return '';
    if (base.endsWith('/chat/completions')) return base;
    if (/\/v\d+$/i.test(base) || /\/openai$/i.test(base)) return `${base}/chat/completions`;
    return `${base}/v1/chat/completions`;
}

function sanitizeGeminiSchema(schema) {
    if (!schema || typeof schema !== 'object') return { type: 'object', properties: {} };
    if (Array.isArray(schema)) return schema.map(sanitizeGeminiSchema);

    const out = {};
    for (const [k, v] of Object.entries(schema)) {
        if (['additionalProperties', '$schema', 'default', 'examples', '$id', '$defs', 'definitions', 'title', 'const'].includes(k)) {
            continue;
        }
        if (k === 'type') {
            if (Array.isArray(v)) {
                const nonNull = v.find(t => t && t !== 'null') || 'string';
                out.type = String(nonNull).toUpperCase();
                if (v.includes('null')) out.nullable = true;
            } else {
                out.type = String(v || 'object').toUpperCase();
            }
            continue;
        }
        if (k === 'properties' && v && typeof v === 'object') {
            const props = {};
            for (const [pk, pv] of Object.entries(v)) {
                props[pk] = sanitizeGeminiSchema(pv);
            }
            out.properties = props;
            continue;
        }
        if (k === 'items' && v && typeof v === 'object') {
            out.items = sanitizeGeminiSchema(v);
            continue;
        }
        out[k] = v;
    }
    if (!out.type && out.properties) out.type = 'OBJECT';
    return out;
}

function extractDataUriParts(url) {
    const raw = String(url || '').trim();
    const m = raw.match(/^data:([^;]+);base64,(.+)$/i);
    if (m) return { mimeType: m[1], data: m[2] };
    return null;
}

function normalizeToolsList(tools) {
    if (!Array.isArray(tools)) return [];
    const out = [];
    for (const t of tools) {
        if (!t) continue;
        const fn = t.type === 'function' && t.function ? t.function : t;
        const name = String(fn?.name || '').trim();
        if (!name) continue;
        out.push({
            name,
            description: String(fn.description || ''),
            parameters: fn.parameters && typeof fn.parameters === 'object' ? fn.parameters : { type: 'object', properties: {} },
        });
    }
    return out;
}

function coalesceConsecutiveRoles(contents) {
    const merged = [];
    for (const item of contents) {
        if (!item || !Array.isArray(item.parts) || item.parts.length === 0) continue;
        const prev = merged[merged.length - 1];
        if (prev && prev.role === item.role) {
            prev.parts.push(...item.parts);
        } else {
            merged.push({ role: item.role, parts: [...item.parts] });
        }
    }
    return merged;
}

function toGeminiPayload(req) {
    const sysParts = [];
    const rawContents = [];
    const callIdToName = new Map();

    for (const m of (Array.isArray(req.messages) ? req.messages : [])) {
        if (!m) continue;
        if (m.role === 'system') {
            const txt = typeof m.content === 'string'
                ? m.content
                : (Array.isArray(m.content) ? m.content.filter(p => p?.type === 'text').map(p => p.text).join('\n') : JSON.stringify(m.content || ''));
            if (txt) sysParts.push({ text: txt });
            continue;
        }
        if (m.role === 'assistant') {
            const parts = [];
            if (typeof m.content === 'string' && m.content) {
                parts.push({ text: m.content });
            } else if (Array.isArray(m.content)) {
                for (const p of m.content) {
                    if (p && p.type === 'text' && p.text) parts.push({ text: String(p.text) });
                }
            }
            if (Array.isArray(m.tool_calls)) {
                for (const tc of m.tool_calls) {
                    const name = tc?.function?.name || tc?.name;
                    if (!name) continue;
                    if (tc.id) callIdToName.set(tc.id, String(name));
                    let args = tc?.args || {};
                    if (typeof tc?.function?.arguments === 'string') {
                        try { args = JSON.parse(tc.function.arguments || '{}'); } catch (_) { args = {}; }
                    } else if (typeof tc?.arguments === 'string') {
                        try { args = JSON.parse(tc.arguments || '{}'); } catch (_) { args = {}; }
                    } else if (tc?.arguments && typeof tc.arguments === 'object') {
                        args = tc.arguments;
                    }
                    parts.push({
                        functionCall: { name: String(name), args },
                        thoughtSignature: tc.thoughtSignature || 'skip_thought_signature_validator',
                    });
                }
            }
            if (parts.length) rawContents.push({ role: 'model', parts });
            continue;
        }
        if (m.role === 'tool') {
            const resolvedName = m.name || (m.tool_call_id && callIdToName.get(m.tool_call_id)) || 'tool';
            const fnPart = {
                functionResponse: {
                    name: String(resolvedName),
                    response: { result: typeof m.content === 'string' ? m.content : JSON.stringify(m.content || '') },
                },
            };
            rawContents.push({ role: 'user', parts: [fnPart] });
            if (m.imageData && m.imageData.data) {
                rawContents.push({
                    role: 'user',
                    parts: [{
                        inlineData: {
                            mimeType: m.imageData.mimeType || 'image/png',
                            data: String(m.imageData.data),
                        },
                    }],
                });
            }
            continue;
        }
        const parts = [];
        if (typeof m.content === 'string' && m.content) {
            parts.push({ text: m.content });
        } else if (Array.isArray(m.content)) {
            for (const item of m.content) {
                if (!item) continue;
                if (item.type === 'text' && item.text !== undefined) {
                    parts.push({ text: String(item.text) });
                } else if (item.type === 'image' && item.data) {
                    parts.push({
                        inlineData: {
                            mimeType: item.mime_type || item.mimeType || 'image/jpeg',
                            data: String(item.data),
                        },
                    });
                } else if (item.type === 'image_url' && item.image_url?.url) {
                    const parsed = extractDataUriParts(item.image_url.url);
                    if (parsed) parts.push({ inlineData: parsed });
                }
            }
        }
        if (Array.isArray(m.images)) {
            for (const img of m.images) {
                if (!img) continue;
                if (typeof img === 'string') {
                    const parsed = extractDataUriParts(img);
                    if (parsed) parts.push({ inlineData: parsed });
                } else if (img.data) {
                    parts.push({
                        inlineData: {
                            mimeType: img.mime_type || img.mimeType || 'image/jpeg',
                            data: String(img.data),
                        },
                    });
                }
            }
        }
        if (parts.length) rawContents.push({ role: 'user', parts });
    }

    const contents = coalesceConsecutiveRoles(rawContents);
    const body = {
        contents,
        generationConfig: {
            temperature: req.temperature !== undefined ? Number(req.temperature) : 0.7,
            maxOutputTokens: Number(req.max_tokens) || 8192,
        },
    };
    if (sysParts.length) body.systemInstruction = { parts: sysParts };
    const cleanTools = normalizeToolsList(req.tools);
    if (cleanTools.length) {
        body.tools = [{
            functionDeclarations: cleanTools.map(t => ({
                name: t.name,
                description: t.description || '',
                parameters: sanitizeGeminiSchema(t.parameters),
            })),
        }];
        body.toolConfig = { functionCallingConfig: { mode: 'AUTO' } };
    }
    return body;
}

function toOpenAIPayload(req, upstreamModelId, { includeTools = true, injectPromptTools = false, stream = true } = {}) {
    const cleanTools = normalizeToolsList(req.tools);
    const mapped = [];
    for (const m of (Array.isArray(req.messages) ? req.messages : [])) {
        if (!m) continue;
        if (m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length) {
            if (!includeTools) {
                const callsTxt = m.tool_calls.map(tc => {
                    const nm = tc?.function?.name || tc?.name || 'tool';
                    const rawArgs = tc?.function?.arguments !== undefined ? tc.function.arguments : (tc?.args || tc?.arguments || {});
                    let parsedArgs = {};
                    if (typeof rawArgs === 'string') {
                        try { parsedArgs = JSON.parse(rawArgs || '{}'); } catch (_) { parsedArgs = {}; }
                    } else if (rawArgs && typeof rawArgs === 'object') {
                        parsedArgs = rawArgs;
                    }
                    return `<tool_call>${JSON.stringify({ name: nm, arguments: parsedArgs })}</tool_call>`;
                }).join('\n');
                mapped.push({ role: 'assistant', content: `${typeof m.content === 'string' ? m.content : ''}\n${callsTxt}`.trim() });
                continue;
            }
            mapped.push({
                role: 'assistant',
                content: typeof m.content === 'string' && m.content ? m.content : null,
                tool_calls: m.tool_calls.map((tc, idx) => {
                    const fnName = tc?.function?.name || tc?.name || 'tool';
                    const rawArgs = tc?.function?.arguments !== undefined ? tc.function.arguments : (tc?.arguments !== undefined ? tc.arguments : tc?.args);
                    const argStr = typeof rawArgs === 'string' ? (rawArgs || '{}') : JSON.stringify(rawArgs || {});
                    return {
                        id: tc.id || `call_${idx}_${fnName}`,
                        type: 'function',
                        function: { name: fnName, arguments: argStr },
                    };
                }),
            });
            continue;
        }
        if (m.role === 'tool') {
            if (!includeTools) {
                mapped.push({
                    role: 'user',
                    content: `[Tool Result: ${m.name || 'tool'}]\n${typeof m.content === 'string' ? m.content : JSON.stringify(m.content || '')}`,
                });
                continue;
            }
            mapped.push({
                role: 'tool',
                tool_call_id: m.tool_call_id || `call_0_${m.name || 'tool'}`,
                name: m.name || 'tool',
                content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content || ''),
            });
            continue;
        }
        if (Array.isArray(m.content)) {
            const text = m.content.filter(p => p && p.type === 'text' && p.text !== undefined).map(p => String(p.text)).join('\n');
            mapped.push({ role: m.role, content: text });
            continue;
        }
        mapped.push({ role: m.role, content: String(m.content ?? '') });
    }

    // Coalesce consecutive user turns so strict models accept history cleanly
    const msgs = [];
    for (const msg of mapped) {
        const prev = msgs[msgs.length - 1];
        if (prev && prev.role === 'user' && msg.role === 'user' && typeof prev.content === 'string' && typeof msg.content === 'string') {
            prev.content = `${prev.content}\n\n${msg.content}`.trim();
        } else {
            msgs.push(msg);
        }
    }

    if (injectPromptTools && cleanTools.length) {
        const toolGuide = cleanTools
            .map(t => `- ${t.name}: ${String(t.description || '').slice(0, 140)}`)
            .join('\n');
        const guideTxt = `\n\n[AVAILABLE TOOLS]\nRespond using <tool_call>{"name":"TOOL_NAME","arguments":{...}}</tool_call> when calling a tool.\n${toolGuide}`;
        const sysIdx = msgs.findIndex(x => x.role === 'system');
        if (sysIdx >= 0) msgs[sysIdx].content = `${msgs[sysIdx].content}${guideTxt}`;
        else msgs.unshift({ role: 'system', content: guideTxt.trim() });
    }

    const body = {
        model: upstreamModelId,
        messages: msgs,
        max_tokens: Number(req.max_tokens) || 8192,
        temperature: req.temperature !== undefined ? Number(req.temperature) : 0.7,
        stream: Boolean(stream),
    };
    if (includeTools && cleanTools.length) {
        body.tools = cleanTools.map(t => ({
            type: 'function',
            function: {
                name: t.name,
                description: t.description || '',
                parameters: t.parameters || { type: 'object', properties: {} },
            },
        }));
        body.tool_choice = 'auto';
    }
    return body;
}

async function* readSseFrames(body, signal, { idleMs = 75000, modelId = null } = {}) {
    const reader = body.getReader();
    const decoder = new TextDecoder('utf8');
    let buf = '';
    let curEvent = 'message';
    let dataLines = [];

    const flushFrame = () => {
        if (!dataLines.length) {
            curEvent = 'message';
            return null;
        }
        const joined = dataLines.join('\n').trim();
        const ev = curEvent;
        curEvent = 'message';
        dataLines = [];
        return joined ? { event: ev, data: joined } : null;
    };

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
                        message: 'Koneksi model terhenti terlalu lama menunggu data berikutnya.',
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
                    const frame = flushFrame();
                    if (frame) yield frame;
                    continue;
                }
                if (line.startsWith(':')) continue;
                if (line.startsWith('event:')) curEvent = line.slice(6).trim();
                else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
            }
        }
        const rem = (buf + decoder.decode()).split(/\r?\n/);
        for (const rawLine of rem) {
            const line = rawLine.replace(/\r$/, '');
            if (line === '') {
                const frame = flushFrame();
                if (frame) yield frame;
                continue;
            }
            if (line.startsWith(':')) continue;
            if (line.startsWith('event:')) curEvent = line.slice(6).trim();
            else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
        }
        const last = flushFrame();
        if (last) yield last;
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

async function* streamPersonalGemini({
    apiKey,
    modelId = 'gemini-2.5-flash',
    registryModelId = 'gemini-flash',
    req,
    signal,
    fetchImpl = null,
}) {
    const doFetch = fetchImpl || global.fetch;
    if (!apiKey) {
        throw new LLMError({
            code: 'PERSONAL_KEY_MISSING',
            status: 400,
            message: 'Personal Key Google AI Studio belum dimasukkan.',
            action: 'personal_key',
            model: registryModelId,
        });
    }

    const bodyObj = toGeminiPayload(req);
    const candidateModels = [String(modelId || 'gemini-2.5-flash').trim()];
    const fallbackModel = registryModelId === 'gemini-high' ? 'gemini-2.5-pro' : 'gemini-2.5-flash';
    if (!candidateModels.includes(fallbackModel)) candidateModels.push(fallbackModel);

    let res = null;
    for (let i = 0; i < candidateModels.length; i++) {
        const targetModel = candidateModels[i];
        const url = `${GEMINI_HOST}/v1beta/models/${encodeURIComponent(targetModel)}:streamGenerateContent?alt=sse`;
        for (let attempt = 0; attempt < 2; attempt++) {
            try {
                res = await doFetch(url, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'x-goog-api-key': apiKey,
                    },
                    body: JSON.stringify(bodyObj),
                    signal: signal || undefined,
                });
            } catch (err) {
                if (signal && signal.aborted) throw err;
                if (err?.name === 'AbortError') throw err;
                if (attempt === 0) {
                    await sleepWithAbort(600, signal);
                    continue;
                }
                throw new LLMError({
                    code: 'UPSTREAM_UNAVAILABLE',
                    status: 503,
                    message: 'Gagal terhubung ke Google AI Studio. Periksa koneksi internet Anda.',
                    action: 'retry',
                    model: registryModelId,
                });
            }

            if (res.ok) break;
            const errTxt = await res.text().catch(() => '');
            if (res.status === 404 && i < candidateModels.length - 1) {
                res = null;
                break;
            }
            if (res.status === 401 || res.status === 403 || (res.status === 400 && /api[_\s]?key|invalid.*key|permission/i.test(errTxt))) {
                throw new LLMError({
                    code: 'PERSONAL_KEY_INVALID',
                    status: 401,
                    message: 'Personal Key Google AI Studio ditolak atau tidak valid. Periksa kunci Anda di Pengaturan.',
                    action: 'personal_key',
                    model: registryModelId,
                });
            }
            if (res.status === 400 && /context|token|length|too large|exceed/i.test(errTxt)) {
                throw new LLMError({
                    code: 'CONTEXT_LENGTH_EXCEEDED',
                    status: 400,
                    message: 'Panjang konteks melebihi batas model Gemini.',
                    action: 'retry',
                    model: registryModelId,
                });
            }
            if (res.status === 429) {
                const ra = Math.min(8, Math.max(1, parseInt(res.headers?.get?.('retry-after') || '2', 10) || 2));
                if (attempt === 0) {
                    await sleepWithAbort(ra * 1000, signal);
                    continue;
                }
                throw new LLMError({
                    code: 'UPSTREAM_RATE_LIMITED',
                    status: 429,
                    message: 'Personal Key Google AI Studio terkena rate limit (kuota habis). Coba beberapa saat lagi.',
                    action: 'retry',
                    retryAfter: ra,
                    model: registryModelId,
                });
            }
            if (res.status >= 500 && attempt === 0) {
                await sleepWithAbort(800, signal);
                continue;
            }
            throw new LLMError({
                code: 'UPSTREAM_ERROR',
                status: res.status,
                message: `Google AI Studio mengembalikan HTTP ${res.status}.`,
                action: res.status >= 500 ? 'retry' : 'none',
                model: registryModelId,
            });
        }
        if (res && res.ok) break;
    }

    if (!res || !res.body) {
        throw new LLMError({
            code: 'UPSTREAM_ERROR',
            status: 502,
            message: 'Google AI Studio tidak mengembalikan stream respons.',
            action: 'retry',
            model: registryModelId,
        });
    }

    let sawToolCall = false;
    let sawFinishReason = false;
    let sawPayload = false;
    let finishReason = 'stop';
    let lastUsage = null;

    for await (const frame of readSseFrames(res.body, signal, { modelId: registryModelId })) {
        const rawData = frame.data;
        if (!rawData || rawData === '[DONE]') continue;
        let obj;
        try { obj = JSON.parse(rawData); } catch (_) { continue; }
        sawPayload = true;
        if (obj.error) {
            throw new LLMError({
                code: 'UPSTREAM_ERROR',
                status: 502,
                message: obj.error.message || 'Google AI Studio stream error.',
                action: 'retry',
                model: registryModelId,
            });
        }
        if (obj.usageMetadata) {
            lastUsage = {
                input_tokens: Number(obj.usageMetadata.promptTokenCount) || 0,
                output_tokens: Number(obj.usageMetadata.candidatesTokenCount) || 0,
            };
        }
        const cand = obj?.candidates?.[0];
        if (cand?.finishReason) {
            sawFinishReason = true;
            const fr = String(cand.finishReason).toUpperCase();
            if (fr === 'MAX_TOKENS') finishReason = 'length';
            else if (fr === 'SAFETY' || fr === 'RECITATION' || fr === 'PROHIBITED_CONTENT' || fr === 'BLOCKLIST' || fr === 'SPII') finishReason = 'content_filter';
            else if (fr === 'MALFORMED_FUNCTION_CALL') finishReason = 'malformed_tool_call';
            else finishReason = sawToolCall ? 'tool_calls' : 'stop';
        }
        for (const p of (cand?.content?.parts || [])) {
            if (!p) continue;
            if (p.thought && typeof p.text === 'string' && p.text.length) {
                yield { event: 'thought', data: { text: p.text } };
            } else if (!p.thought && typeof p.text === 'string' && p.text.length) {
                yield { event: 'delta', data: { text: p.text } };
            }
            if (p.functionCall && p.functionCall.name) {
                sawToolCall = true;
                yield {
                    event: 'tool_call',
                    data: {
                        id: `fc_${crypto.randomBytes(5).toString('hex')}`,
                        name: String(p.functionCall.name),
                        arguments: JSON.stringify(p.functionCall.args || {}),
                        thoughtSignature: p.thoughtSignature || undefined,
                    },
                };
            }
        }
    }

    if (!sawPayload || (!sawFinishReason && !sawToolCall)) {
        throw new LLMError({
            code: 'STREAM_TRUNCATED',
            status: 502,
            message: 'Stream Google AI Studio terputus sebelum selesai.',
            action: 'retry',
            model: registryModelId,
        });
    }
    if (lastUsage) yield { event: 'usage', data: lastUsage };
    yield { event: 'done', data: { finish_reason: sawToolCall && finishReason === 'stop' ? 'tool_calls' : finishReason } };
}

async function* streamPersonalSandbase({
    apiKey,
    baseUrl = SANDBASE_DEFAULT_URL,
    modelId = 'deepseek/deepseek-v4.1-flash:free',
    req,
    signal,
    fetchImpl = null,
}) {
    const doFetch = fetchImpl || global.fetch;
    const url = buildOpenAICompletionsUrl(baseUrl || SANDBASE_DEFAULT_URL);
    if (!apiKey) {
        throw new LLMError({
            code: 'PERSONAL_KEY_MISSING',
            status: 400,
            message: 'Personal Key Sandbase AI belum dimasukkan.',
            action: 'personal_key',
            model: 'sandbase',
        });
    }
    if (!url) {
        throw new LLMError({
            code: 'PERSONAL_KEY_MISSING',
            status: 400,
            message: 'Base URL Sandbase AI tidak valid.',
            action: 'personal_key',
            model: 'sandbase',
        });
    }

    const headers = {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
    };

    const strategies = [
        { includeTools: true, injectPromptTools: false, stream: true },
        { includeTools: false, injectPromptTools: true, stream: true },
        { includeTools: false, injectPromptTools: true, stream: false },
    ];

    let res = null;
    let usedNonStream = false;

    for (let sIdx = 0; sIdx < strategies.length; sIdx++) {
        const strat = strategies[sIdx];
        const bodyObj = toOpenAIPayload(req, modelId, strat);

        let attemptErr = null;
        for (let attempt = 0; attempt < 2; attempt++) {
            try {
                res = await doFetch(url, {
                    method: 'POST',
                    headers,
                    body: JSON.stringify(bodyObj),
                    signal: signal || undefined,
                });
            } catch (err) {
                if (signal && signal.aborted) throw err;
                if (err?.name === 'AbortError') throw err;
                if (attempt === 0) {
                    await sleepWithAbort(700, signal);
                    continue;
                }
                throw new LLMError({
                    code: 'UPSTREAM_UNAVAILABLE',
                    status: 503,
                    message: 'Gagal terhubung ke Sandbase AI. Periksa koneksi internet Anda.',
                    action: 'retry',
                    model: 'sandbase',
                });
            }

            if (res.ok) {
                usedNonStream = !strat.stream;
                break;
            }
            const errTxt = await res.text().catch(() => '');
            if (res.status === 401 || res.status === 403 || res.status === 402) {
                throw new LLMError({
                    code: 'PERSONAL_KEY_INVALID',
                    status: 401,
                    message: res.status === 402
                        ? 'Saldo / kuota Personal Key Sandbase Anda habis (HTTP 402).'
                        : 'Personal Key Sandbase ditolak atau tidak valid.',
                    action: 'personal_key',
                    model: 'sandbase',
                });
            }
            if (res.status === 400 && /context|token|length|too large|exceed/i.test(errTxt)) {
                throw new LLMError({
                    code: 'CONTEXT_LENGTH_EXCEEDED',
                    status: 400,
                    message: 'Panjang konteks melebihi batas model Sandbase.',
                    action: 'retry',
                    model: 'sandbase',
                });
            }
            if (res.status === 429) {
                const ra = Math.min(8, Math.max(1, parseInt(res.headers?.get?.('retry-after') || '2', 10) || 2));
                if (attempt === 0) {
                    await sleepWithAbort(ra * 1000, signal);
                    continue;
                }
                throw new LLMError({
                    code: 'UPSTREAM_RATE_LIMITED',
                    status: 429,
                    message: 'Personal Key Sandbase sedang terkena rate limit. Coba beberapa saat lagi.',
                    action: 'retry',
                    retryAfter: ra,
                    model: 'sandbase',
                });
            }
            if (res.status >= 500 && attempt === 0) {
                await sleepWithAbort(800, signal);
                continue;
            }
            attemptErr = new LLMError({
                code: 'UPSTREAM_ERROR',
                status: res.status,
                message: `Sandbase AI mengembalikan HTTP ${res.status}.`,
                action: 'retry',
                model: 'sandbase',
            });
            res = null;
            break;
        }
        if (res && res.ok) break;
        if (attemptErr && attemptErr.status < 500 && attemptErr.status !== 400 && attemptErr.status !== 422) {
            throw attemptErr;
        }
        if (sIdx === strategies.length - 1 && attemptErr) throw attemptErr;
    }

    const ctype = String(res?.headers?.get ? (res.headers.get('content-type') || '') : '').toLowerCase();
    if (usedNonStream || (ctype.includes('application/json') && !ctype.includes('text/event-stream'))) {
        let obj;
        try {
            obj = await res.json();
        } catch (_) {
            throw new LLMError({
                code: 'UPSTREAM_ERROR',
                status: 502,
                message: 'Respons Sandbase bukan JSON yang valid.',
                action: 'retry',
                model: 'sandbase',
            });
        }
        if (obj?.error) {
            throw new LLMError({
                code: 'UPSTREAM_ERROR',
                status: 502,
                message: obj.error.message || 'Sandbase API error.',
                action: 'retry',
                model: 'sandbase',
            });
        }
        const choice = obj?.choices?.[0];
        const msg = choice?.message || {};
        const rContent = msg.reasoning_content ?? msg.reasoning ?? '';
        if (typeof rContent === 'string' && rContent.length) yield { event: 'thought', data: { text: rContent } };
        if (typeof msg.content === 'string' && msg.content.length) yield { event: 'delta', data: { text: msg.content } };
        for (const tc of (Array.isArray(msg.tool_calls) ? msg.tool_calls : [])) {
            const name = tc?.function?.name || tc?.name;
            if (!name) continue;
            yield {
                event: 'tool_call',
                data: {
                    id: tc.id || `tc_${crypto.randomBytes(5).toString('hex')}`,
                    name: String(name),
                    arguments: typeof tc?.function?.arguments === 'string' ? tc.function.arguments : JSON.stringify(tc?.args || {}),
                },
            };
        }
        if (obj?.usage) {
            yield { event: 'usage', data: { input_tokens: Number(obj.usage.prompt_tokens) || 0, output_tokens: Number(obj.usage.completion_tokens) || 0 } };
        }
        yield { event: 'done', data: { finish_reason: choice?.finish_reason || 'stop' } };
        return;
    }

    const toolAcc = new Map();
    const idToIdx = new Map();
    let nextSyntheticIdx = 0;
    let finishReason = 'stop';
    let sawFinishReason = false;
    let sawDone = false;
    let sawPayload = false;
    let lastUsage = null;

    for await (const frame of readSseFrames(res.body, signal, { modelId: 'sandbase' })) {
        const rawData = frame.data;
        if (!rawData) continue;
        if (rawData === '[DONE]') {
            sawDone = true;
            break;
        }
        let obj;
        try { obj = JSON.parse(rawData); } catch (_) { continue; }
        sawPayload = true;
        if (obj.error) {
            throw new LLMError({
                code: 'UPSTREAM_ERROR',
                status: 502,
                message: obj.error.message || 'Sandbase stream error.',
                action: 'retry',
                model: 'sandbase',
            });
        }
        if (obj.usage) {
            lastUsage = {
                input_tokens: Number(obj.usage.prompt_tokens) || 0,
                output_tokens: Number(obj.usage.completion_tokens) || 0,
            };
        }
        const choice = obj?.choices?.[0];
        if (!choice) continue;
        if (choice.finish_reason) {
            sawFinishReason = true;
            const fr = String(choice.finish_reason).toLowerCase();
            if (fr === 'length') finishReason = 'length';
            else if (fr === 'tool_calls' || fr === 'function_call') finishReason = 'tool_calls';
            else if (fr === 'content_filter') finishReason = 'content_filter';
            else finishReason = 'stop';
        }
        const delta = choice.delta || {};
        const reasoningText = delta.reasoning_content ?? delta.reasoning ?? '';
        if (typeof reasoningText === 'string' && reasoningText.length) {
            yield { event: 'thought', data: { text: reasoningText } };
        }
        if (typeof delta.content === 'string' && delta.content.length) {
            yield { event: 'delta', data: { text: delta.content } };
        }
        if (Array.isArray(delta.tool_calls)) {
            for (const tc of delta.tool_calls) {
                let idx;
                if (Number.isInteger(tc.index)) idx = tc.index;
                else if (tc.id && idToIdx.has(tc.id)) idx = idToIdx.get(tc.id);
                else idx = nextSyntheticIdx++;
                if (tc.id) idToIdx.set(tc.id, idx);

                const entry = toolAcc.get(idx) || {
                    id: tc.id || `tc_${crypto.randomBytes(5).toString('hex')}`,
                    name: '',
                    arguments: '',
                };
                if (tc.id) entry.id = tc.id;
                if (tc.function?.name) {
                    const nm = String(tc.function.name);
                    if (!entry.name) entry.name = nm;
                    else if (nm !== entry.name && !entry.name.endsWith(nm)) entry.name += nm;
                }
                if (typeof tc.function?.arguments === 'string' && tc.function.arguments.length) {
                    entry.arguments += tc.function.arguments;
                }
                toolAcc.set(idx, entry);
            }
        }
    }

    if (!sawPayload || (!sawDone && !sawFinishReason)) {
        throw new LLMError({
            code: 'STREAM_TRUNCATED',
            status: 502,
            message: 'Stream Sandbase AI terputus sebelum selesai.',
            action: 'retry',
            model: 'sandbase',
        });
    }

    if (toolAcc.size > 0) {
        for (const [, tc] of Array.from(toolAcc.entries()).sort((a, b) => a[0] - b[0])) {
            if (!tc.name) continue;
            const rawArgs = String(tc.arguments || '').trim() || '{}';
            try {
                JSON.parse(rawArgs);
            } catch (_) {
                throw new LLMError({
                    code: 'STREAM_TRUNCATED',
                    status: 502,
                    message: 'Argumen tool call terpotong sebelum stream selesai.',
                    action: 'retry',
                    model: 'sandbase',
                });
            }
            yield { event: 'tool_call', data: { id: tc.id, name: tc.name, arguments: rawArgs } };
        }
        if (finishReason === 'stop') finishReason = 'tool_calls';
    }
    if (lastUsage) yield { event: 'usage', data: lastUsage };
    yield { event: 'done', data: { finish_reason: finishReason } };
}

async function fetchPersonalGeminiModels(apiKey, fetchImpl = null) {
    const doFetch = fetchImpl || global.fetch;
    if (!apiKey) return [];
    const res = await doFetch(`${GEMINI_HOST}/v1beta/models`, {
        headers: { 'x-goog-api-key': apiKey },
        signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
        if (res.status === 429) {
            throw new LLMError({ code: 'UPSTREAM_RATE_LIMITED', status: 429, message: 'Rate limit Google AI Studio tercapai.', action: 'retry' });
        }
        throw new LLMError({ code: 'PERSONAL_KEY_INVALID', status: res.status === 400 ? 401 : res.status, message: 'Personal Key Google AI Studio ditolak atau tidak valid.', action: 'personal_key' });
    }
    const data = await res.json();
    const out = [];
    for (const m of (data.models || [])) {
        if (!Array.isArray(m.supportedGenerationMethods) || !m.supportedGenerationMethods.includes('generateContent')) continue;
        const shortId = String(m.name || '').replace(/^models\//, '');
        if (!shortId.startsWith('gemini-')) continue;
        out.push({ id: shortId, displayName: m.displayName || shortId });
    }
    return out;
}

async function validatePersonalKey({ provider, api_key, base_url, model }, fetchImpl = null) {
    const doFetch = fetchImpl || global.fetch;
    const prov = String(provider || '').toLowerCase();
    const key = String(api_key || '').trim();
    if (!key) {
        return { success: false, code: 'PERSONAL_KEY_MISSING', error: 'API key wajib diisi.' };
    }

    if (prov === 'google_studio' || prov === 'gemini') {
        try {
            const res = await doFetch(`${GEMINI_HOST}/v1beta/models`, {
                headers: { 'x-goog-api-key': key },
                signal: AbortSignal.timeout(15000),
            });
            if (res.ok) {
                const j = await res.json().catch(() => ({}));
                return { success: true, code: 'OK', model_count: Array.isArray(j.models) ? j.models.length : 0 };
            }
            if (res.status === 429) {
                return { success: false, code: 'UPSTREAM_RATE_LIMITED', error: 'Personal Key Google AI Studio terkena rate limit (HTTP 429).' };
            }
            return { success: false, code: 'PERSONAL_KEY_INVALID', error: `Personal Key Google AI Studio tidak valid (HTTP ${res.status}).` };
        } catch (err) {
            return { success: false, code: 'UPSTREAM_UNAVAILABLE', error: err.message || 'Gagal menghubungi Google AI Studio.' };
        }
    }

    if (prov === 'sandbase') {
        const targetUrl = buildOpenAICompletionsUrl(base_url || SANDBASE_DEFAULT_URL);
        if (!targetUrl) {
            return { success: false, code: 'PERSONAL_KEY_INVALID', error: 'Base URL Sandbase tidak valid.' };
        }
        try {
            const res = await doFetch(targetUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${key}` },
                body: JSON.stringify({
                    model: model || 'deepseek/deepseek-v4.1-flash:free',
                    messages: [{ role: 'user', content: 'ping' }],
                    max_tokens: 1,
                    stream: false,
                }),
                signal: AbortSignal.timeout(15000),
            });
            if (res.ok) return { success: true, code: 'OK' };
            if (res.status === 429) {
                return { success: false, code: 'UPSTREAM_RATE_LIMITED', error: 'Personal Key Sandbase terkena rate limit (HTTP 429).' };
            }
            if (res.status === 401 || res.status === 403 || res.status === 402) {
                return { success: false, code: 'PERSONAL_KEY_INVALID', error: `Personal Key Sandbase tidak valid atau saldo habis (HTTP ${res.status}).` };
            }
            return { success: false, code: 'UPSTREAM_ERROR', error: `Sandbase menolak verifikasi (HTTP ${res.status}).` };
        } catch (err) {
            return { success: false, code: 'UPSTREAM_UNAVAILABLE', error: err.message || 'Gagal menghubungi Sandbase AI.' };
        }
    }

    return { success: false, code: 'MODEL_UNKNOWN', error: 'Hanya Google AI Studio dan Sandbase yang didukung untuk Personal Key.' };
}

module.exports = {
    GEMINI_HOST,
    SANDBASE_DEFAULT_URL,
    buildOpenAICompletionsUrl,
    toGeminiPayload,
    toOpenAIPayload,
    readSseFrames,
    sleepWithAbort,
    streamPersonalGemini,
    streamPersonalSandbase,
    fetchPersonalGeminiModels,
    validatePersonalKey,
};
