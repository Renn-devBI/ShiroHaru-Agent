const DEFAULT_GEMINI_MODELS = [
    'gemini-2.5-pro',
    'gemini-2.5-flash',
    'gemini-2.5-flash-lite',
    'gemini-2.0-flash',
    'gemini-2.0-flash-thinking-exp',
    'gemini-1.5-pro',
    'gemini-1.5-flash',
];

function buildOpenAICompletionsUrl(baseUrl) {
    let base = String(baseUrl || '').trim().replace(/\/+$/, '');
    if (!base) return '';
    if (base.endsWith('/chat/completions')) return base;
    if (base.endsWith('/v1')) return `${base}/chat/completions`;
    return `${base}/v1/chat/completions`;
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
            .filter(Boolean);
        const merged = Array.from(new Set([...fetched, ...DEFAULT_GEMINI_MODELS]));
        return merged;
    } catch (_) {
        return [...DEFAULT_GEMINI_MODELS];
    }
}

async function testProviderConnection(store, providerId, overrideCfg) {
    const current = store.getProvidersRaw();
    const cfg = { ...(current[providerId] || {}) };
    if (overrideCfg && typeof overrideCfg === 'object') {
        for (const [k, v] of Object.entries(overrideCfg)) {
            if (typeof v === 'string' && v.trim() && !v.includes('...') && !/^\*+$/.test(v)) {
                cfg[k] = v.trim();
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
            return { success: true, message: 'Terhubung ke ShiroHaru Cloud Engine (OpenAI API).' };
        } catch (err) {
            return { success: false, error: err.message };
        }
    }

    return { success: false, error: 'Provider tidak dikenal.' };
}

function getActiveProviderConfig(store) {
    const all = store.getProvidersRaw();
    const order = [all.active_provider, 'shiroharu_key', 'google_studio', 'sandbase'];
    for (const id of order) {
        const cfg = all[id];
        if (!cfg) continue;
        if (id === 'google_studio' && cfg.api_key) return { id, ...cfg };
        if (id === 'sandbase' && cfg.api_key) return { id, ...cfg };
        if (id === 'shiroharu_key' && cfg.api_key && cfg.endpoint_url) return { id, ...cfg };
    }
    return null;
}

async function callLLMChat({ store, messages, maxTokens = 4096, temperature = 0.2, onToken = null }) {
    const active = getActiveProviderConfig(store);
    if (!active) {
        throw new Error(
            'Belum ada API Key aktif. Buka Pengaturan -> Models & API Keys, lalu isi Sandbase AI, Google AI Studio, atau ShiroHaru-KEY.'
        );
    }

    if (active.id === 'google_studio') {
        const model = active.custom_model || active.model || 'gemini-2.5-flash';
        const sysParts = [];
        const contents = [];
        for (const m of messages) {
            const text = typeof m.content === 'string' ? m.content : JSON.stringify(m.content || '');
            if (m.role === 'system') {
                sysParts.push({ text });
            } else {
                contents.push({
                    role: m.role === 'assistant' ? 'model' : 'user',
                    parts: [{ text }],
                });
            }
        }
        const body = {
            contents,
            generationConfig: {
                temperature,
                maxOutputTokens: maxTokens,
            },
        };
        if (sysParts.length > 0) {
            body.systemInstruction = { parts: sysParts };
        }

        if (typeof onToken === 'function') {
            const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse&key=${encodeURIComponent(active.api_key)}`;
            const res = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            });
            if (!res.ok) {
                const errText = await res.text();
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
                            if (p.text) {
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
            throw new Error(`Google AI Studio (${model}) HTTP ${res.status}: ${errText.slice(0, 260)}`);
        }
        const data = await res.json();
        const parts = data?.candidates?.[0]?.content?.parts || [];
        return parts.map(p => p.text || '').join('');
    }

    // Sandbase AI or ShiroHaru-KEY (OpenAI-compatible /v1/chat/completions)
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
        body: JSON.stringify({
            model,
            messages,
            max_tokens: maxTokens,
            temperature,
            stream: streaming,
        }),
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
    testProviderConnection,
    getActiveProviderConfig,
    callLLMChat,
};
