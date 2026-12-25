const crypto = require('crypto');
const { LLMError } = require('./llmError');
const {
    toOpenAIPayload,
    readSseFrames,
    sleepWithAbort,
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
function resolveRoute(modelId, prefs = {}, entitlements = {}, personalKeys = {}, localContext = null) {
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
    if (String(modelId || '').trim() === 'local-gguf') {
        const activePath = String(localContext?.activePath || '').trim();
        const baseUrl = String(localContext?.baseUrl || '').trim();
        if (!activePath || !baseUrl || (localContext?.status && localContext.status !== 'ready')) {
            throw new LLMError({
                code: 'LOCAL_MODEL_NOT_LOADED',
                status: 400,
                message: localContext?.error || 'Model .gguf lokal belum dimuat. Buka Settings → Local Models (.gguf) untuk memuat model.',
                model: 'local-gguf',
                action: 'none',
            });
        }
        const activeName = String(localContext?.activeName || 'Model').trim();
        return {
            route: 'local_gguf',
            model: {
                id: 'local-gguf',
                label: `${activeName} - Local`,
                provider: 'local',
                max_output_tokens: Number(localContext?.maxOutputTokens) || 8192,
                context_window: Number(localContext?.ctxSize) || 8192,
            },
            localConfig: {
                activePath,
                activeName,
                baseUrl,
                ctxSize: Number(localContext?.ctxSize) || 8192,
            },
        };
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

function getActiveProviderConfig(store, entitlementStore = null, { throwOnError = false, localLlamaManager = null } = {}) {
    const raw = store.getProvidersRaw();
    const entState = entitlementStore ? entitlementStore.getState() : { models: [] };
    const personalKeys = extractPersonalKeys(raw);
    const localContext = localLlamaManager && typeof localLlamaManager.getStatus === 'function'
        ? localLlamaManager.getStatus()
        : null;
    try {
        const resolved = resolveRoute(raw.active_model_id, { route_pref: raw.route_pref }, entState, personalKeys, localContext);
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

function tryParseLooseJson(raw) {
    const s = String(raw || '').trim();
    if (!s) return null;
    try {
        return JSON.parse(s);
    } catch (_) {}
    // Strip trailing commas before } or ]
    const noTrailing = s.replace(/,\s*([}\]])/g, '$1');
    try {
        return JSON.parse(noTrailing);
    } catch (_) {}
    // Escape unescaped Windows backslashes inside JSON string literals (e.g. C:\Users\name\Pictures)
    const fixedSlashes = noTrailing.replace(/\\(?!["\\/bfnrtu]|u[0-9a-fA-F]{4})/g, '\\\\');
    try {
        return JSON.parse(fixedSlashes);
    } catch (_) {}
    return null;
}

function extractBalancedJsonObjects(src) {
    const s = String(src || '');
    const results = [];
    let idx = 0;
    while (idx < s.length) {
        const startObj = s.indexOf('{', idx);
        const startArr = s.indexOf('[', idx);
        let start = -1;
        let openCh = '{';
        let closeCh = '}';
        if (startObj >= 0 && (startArr < 0 || startObj < startArr)) {
            start = startObj;
            openCh = '{';
            closeCh = '}';
        } else if (startArr >= 0) {
            start = startArr;
            openCh = '[';
            closeCh = ']';
        }
        if (start < 0) break;
        let depth = 0;
        let inStr = false;
        let esc = false;
        let end = -1;
        for (let pos = start; pos < s.length; pos++) {
            const ch = s[pos];
            if (inStr) {
                if (esc) esc = false;
                else if (ch === '\\') esc = true;
                else if (ch === '"') inStr = false;
            } else {
                if (ch === '"') inStr = true;
                else if (ch === openCh) depth++;
                else if (ch === closeCh) {
                    depth--;
                    if (depth === 0) {
                        end = pos;
                        break;
                    }
                }
            }
        }
        if (end < 0) {
            idx = start + 1;
            continue;
        }
        const snippet = s.slice(start, end + 1);
        const parsed = tryParseLooseJson(snippet);
        if (parsed !== null) {
            results.push({ start, end: end + 1, parsed });
            idx = end + 1;
        } else {
            idx = start + 1;
        }
    }
    return results;
}

function parseXmlParameterValue(rawVal) {
    const t = String(rawVal ?? '').trim();
    if (!t) return '';
    if (t === 'true') return true;
    if (t === 'false') return false;
    if (t === 'null') return null;
    if (/^-?\d+(?:\.\d+)?$/.test(t)) return Number(t);
    if ((t.startsWith('{') && t.endsWith('}')) || (t.startsWith('[') && t.endsWith(']'))) {
        const parsed = tryParseLooseJson(t);
        if (parsed !== null) return parsed;
    }
    return t;
}

const _UI_NOISE_LINE_RE = /^[ \t]*(?:kode|salin|copy|code)[ \t]*$/i;
const _COMMAND_TOOL_NAMES = new Set(['run_command', 'run_admin_command', 'ssh_exec', 'execute_command', 'shell', 'bash', 'powershell']);
const _READ_FILE_TOOL_NAMES = new Set(['read_file', 'ssh_read_file', 'view_file']);
const _LIST_DIR_TOOL_NAMES = new Set(['list_dir', 'ssh_list_dir']);
const _BROWSER_OPEN_TOOL_NAMES = new Set(['browser_open']);
const _KNOWN_AGENT_TOOL_NAMES = new Set([
    'run_command', 'run_admin_command', 'read_file', 'list_dir', 'write_file',
    'edit_file', 'delete_file', 'rename_file', 'move_file', 'grep_search',
    'search_files', 'browser_open', 'browser_click', 'browser_type',
    'browser_screenshot', 'browser_inspect', 'browser_eval', 'ssh_exec',
    'ssh_read_file', 'ssh_write_file', 'ssh_list_dir', 'vps_inspect',
    'create_project', 'ask_user',
]);
const _INTERNAL_MONOLOGUE_LEAK_RE = /\b(?:now i understand the structure|actually,\s*i need to be careful|the conversation shows my previous turn|tool results aren'?t shown|the file cache says|the cache listing shows|available on demand|let me actually run|i need to actually execute|let me invoke (?:the )?(?:real )?tools|let me call the real tools|i'?ll do parallel calls|let me run parallel tool calls|let me start by inspecting|let me inspect the (?:actual )?files|let me check the rest of|implementation detail:|plan for the unified launcher|actually a nicer approach:|wait\s*[—–-]\s*the file cache|the user says\s+["']|the user wants me to)\b/i;

function stripUiNoiseLines(text) {
    return String(text || '')
        .split(/\r?\n/)
        .filter(ln => !_UI_NOISE_LINE_RE.test(ln))
        .join('\n')
        .trim();
}

function escapeRegExp(str) {
    return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function parseReadFileTarget(rawLine) {
    let s = stripUiNoiseLines(rawLine).trim().replace(/^`+|`+$/g, '').trim();
    if (!s || s.includes('\n')) return null;
    s = s.replace(/^(?:path|file)\s*:\s*/i, '').trim();
    let startLine = null;
    let endLine = null;
    const mRange = s.match(/^(.+?)\s*\[\s*(\d+)\s*[-,]\s*(\d+)\s*\]\s*$/);
    if (mRange) {
        s = mRange[1].trim().replace(/^[`"']+|[`"']+$/g, '');
        startLine = Number(mRange[2]);
        endLine = Number(mRange[3]);
    } else {
        const mColon = s.match(/^((?:[A-Za-z]:[\\/])?[^:\s]+):(\d+)\s*-\s*(\d+)$/);
        if (mColon) {
            s = mColon[1].trim().replace(/^[`"']+|[`"']+$/g, '');
            startLine = Number(mColon[2]);
            endLine = Number(mColon[3]);
        }
    }
    s = s.replace(/^["']+|["']+$/g, '').trim();
    if (!s || s.length > 260) return null;
    const isDotfile = /^\.[A-Za-z0-9._-]+$/.test(s);
    const hasExt = /\.[A-Za-z0-9]{1,12}$/.test(s);
    const hasSep = s.includes('\\') || s.includes('/');
    if (!isDotfile && !hasExt && !hasSep) return null;
    if (s.split(/\s+/).length > 4 && !/^[A-Za-z]:[\\/]/.test(s)) return null;
    const out = { path: s };
    if (startLine !== null && Number.isFinite(startLine)) out.start_line = startLine;
    if (endLine !== null && Number.isFinite(endLine)) out.end_line = endLine;
    return out;
}

function coerceBareToolArgs(toolName, rawBody, fromFence = false) {
    const nm = String(toolName || '').trim().toLowerCase();
    const body = stripUiNoiseLines(rawBody);
    if (!body) return null;
    if (body.startsWith('{') && body.endsWith('}')) {
        const parsed = tryParseLooseJson(body);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    }
    const lines = body.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    const allowedKvKeys = new Set([
        'command', 'cmd', 'path', 'file', 'url', 'query', 'cwd',
        'start_line', 'end_line', 'content', 'target', 'background',
        'new_tab', 'pattern', 'search',
    ]);
    if (lines.length > 0) {
        const kv = {};
        let allKv = true;
        for (const ln of lines) {
            const km = ln.match(/^([a-zA-Z_][a-zA-Z0-9_]*)\s*:\s*(.*)$/);
            if (km && allowedKvKeys.has(km[1].toLowerCase())) {
                let k = km[1].toLowerCase();
                if (k === 'cmd') k = 'command';
                else if (k === 'file') k = 'path';
                kv[k] = parseXmlParameterValue(km[2]);
            } else {
                allKv = false;
                break;
            }
        }
        if (allKv && Object.keys(kv).length > 0) {
            if (_READ_FILE_TOOL_NAMES.has(nm) && typeof kv.path === 'string') {
                const parsedRf = parseReadFileTarget(kv.path);
                if (parsedRf) {
                    kv.path = parsedRf.path;
                    if (kv.start_line === undefined && parsedRf.start_line !== undefined) kv.start_line = parsedRf.start_line;
                    if (kv.end_line === undefined && parsedRf.end_line !== undefined) kv.end_line = parsedRf.end_line;
                }
            }
            return kv;
        }
    }
    if (_COMMAND_TOOL_NAMES.has(nm)) {
        const cmd = body.replace(/^(?:command|cmd)\s*:\s*/i, '').trim();
        if (!cmd) return null;
        if (!fromFence && !cmd.includes('\n')) {
            const explicitPrefix = /^(?:command|cmd)\s*:/i.test(body);
            const looksLikeCmd = explicitPrefix || /^(?:where\.exe|python3?|py\b|node|npm|npx|pip|git|dir|ls|cd|cat|type|echo|mkdir|rm|del|cp|copy|mv|move|powershell|pwsh|cmd|curl|wget|cloudflared|Get-[A-Za-z]+|Set-[A-Za-z]+|Select-[A-Za-z]+|Test-[A-Za-z]+|Start-[A-Za-z]+|Stop-[A-Za-z]+)\b/i.test(cmd);
            if (!looksLikeCmd) return null;
        }
        return { command: cmd };
    }
    if (_READ_FILE_TOOL_NAMES.has(nm)) {
        return parseReadFileTarget(body);
    }
    if (_LIST_DIR_TOOL_NAMES.has(nm)) {
        const p = body.replace(/^path\s*:\s*/i, '').trim().replace(/^[`"']+|[`"']+$/g, '');
        if (!p || p.includes('\n') || p.length > 260) return null;
        const looksDir = /^(?:[A-Za-z]:[\\/]|\/|~|\$USER|%USERPROFILE%|\.\.?$|\.\.?[\\/])/i.test(p)
            || (fromFence && p.split(/\s+/).length <= 3);
        return looksDir ? { path: p } : null;
    }
    if (_BROWSER_OPEN_TOOL_NAMES.has(nm)) {
        const u = body.replace(/^url\s*:\s*/i, '').trim().replace(/^[`"']+|[`"']+$/g, '');
        return /^(?:https?:\/\/|localhost(?::\d+)?|127\.0\.0\.1(?::\d+)?)/i.test(u) ? { url: u } : null;
    }
    return null;
}

function stripRawToolCallMarkup(text, allowedNames = null) {
    let out = String(text || '');
    if (!out) return '';
    // Remove complete or unclosed <tool_call>...</tool_call> blocks
    out = out.replace(/<tool_call>\s*[\s\S]*?(?:<\/tool_call>|$)/gi, '');
    out = out.replace(/<\/tool_call>/gi, '');
    // Remove XML-style <function_calls>...</function_calls> and <invoke name="...">...</invoke> blocks
    out = out.replace(/<(?:antml:)?function_calls>\s*[\s\S]*?(?:<\/(?:antml:)?function_calls>|$)/gi, '');
    out = out.replace(/<\/(?:antml:)?function_calls>/gi, '');
    out = out.replace(/<(?:antml:)?invoke\b[^>]*>[\s\S]*?(?:<\/(?:antml:)?invoke>|$)/gi, '');
    out = out.replace(/<\/(?:antml:)?invoke>/gi, '');
    // Remove Qwen XML-style <function=...>...</function>, <function ...>...</function>, and <parameter...>...</parameter> blocks
    out = out.replace(/<function\s*=[^>]*>[\s\S]*?(?:<\/function>|$)/gi, '');
    out = out.replace(/<function\b[^>]*>[\s\S]*?(?:<\/function>|$)/gi, '');
    out = out.replace(/<\/function>/gi, '');
    out = out.replace(/<parameter\s*=[^>]*>[\s\S]*?(?:<\/parameter>|$)/gi, '');
    out = out.replace(/<parameter\b[^>]*>[\s\S]*?(?:<\/parameter>|$)/gi, '');
    out = out.replace(/<\/parameter>/gi, '');
    // Remove pseudo-tool blocks like "[tool: list_dir]\npath: ..."
    out = out.replace(/\[tool\s*:\s*[a-zA-Z0-9_]+\][\s\S]*?(?=\n\n|$)/gi, '');
    // Remove markdown pseudo-tool blocks like "Tool call: browser_open\n```json\n{...}\n```" or non-JSON fenced
    out = out.replace(/Tool\s+call\s*:\s*[a-zA-Z0-9_]+\s*\n+```(?:[a-zA-Z0-9_-]+)?\s*[\s\S]*?(?:```|$)/gi, '');
    out = out.replace(/Tool\s+call\s*:\s*[a-zA-Z0-9_]+\s*\n+\s*\{[\s\S]*?\}/gi, '');
    // Remove bare pseudo-tool blocks (e.g. run_command\nkode\nSalin\n..., read_file\nfile.py [10-20], list_dir\nC:\...)
    const bareSet = (allowedNames && allowedNames.size > 0) ? allowedNames : _KNOWN_AGENT_TOOL_NAMES;
    if (bareSet && bareSet.size > 0) {
        const namesAlt = Array.from(bareSet).filter(Boolean).sort((a, b) => b.length - a.length).map(escapeRegExp).join('|');
        if (namesAlt) {
            const bareFenceRe = new RegExp(
                `(?:^|\\n)[ \\t]*(?:\`|\\*\\*)?(?:${namesAlt})(?:\`|\\*\\*)?[ \\t]*:?[ \\t]*\\n(?:[ \\t]*(?:kode|salin|copy|code)[ \\t]*\\n)*[ \\t]*\`\`\`[a-zA-Z0-9_-]*[ \\t]*\\n[\\s\\S]*?(?:\`\`\`|$)`,
                'gi'
            );
            out = out.replace(bareFenceRe, '\n');
            const bareInlineRe = new RegExp(
                `(?:^|\\n)[ \\t]*(?:\`|\\*\\*)?(${namesAlt})(?:\`|\\*\\*)?[ \\t]*:?[ \\t]*\\n(?:[ \\t]*\\n|[ \\t]*(?:kode|salin|copy|code)[ \\t]*\\n){0,3}[ \\t]*([^\\n]+)`,
                'gi'
            );
            let prev;
            while (prev !== out) {
                prev = out;
                out = out.replace(bareInlineRe, (full, nm, argLine) => {
                    const coerced = coerceBareToolArgs(nm, argLine, false);
                    return coerced ? '\n' : full;
                });
            }
        }
    }
    // Remove stray </think> reasoning prefix (when opening <think> is omitted), unclosed <think>, and residual </?think> tags
    if (/<\/think>/i.test(out) && !/<think>/i.test(out)) {
        const idx = out.toLowerCase().indexOf('</think>');
        if (idx !== -1) out = out.slice(idx + 8);
    }
    out = out.replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, '');
    out = out.replace(/<\/?think>/gi, '');
    // Remove leaked untagged English internal monologue prefix when joined to Indonesian reply or standalone
    if (_INTERNAL_MONOLOGUE_LEAK_RE.test(out)) {
        const idMatch = out.match(/(?:^|[.!?:]\s*|\n\s*)((?:Sekarang saya|Baik, saya|Oke, saya|Saya (?:cek|periksa|lanjutkan|mulai|jalankan))\b[\s\S]*)$/);
        if (idMatch && idMatch.index > 0) {
            const leakPrefix = out.slice(0, idMatch.index).trim();
            if (_INTERNAL_MONOLOGUE_LEAK_RE.test(leakPrefix)) {
                out = idMatch[1].trim();
            }
        } else {
            out = '';
        }
    }
    // Remove fenced JSON blocks containing tool_calls or {"function": ..., "parameters": ...}
    out = out.replace(/```(?:json|jsonc)?\s*([\s\S]*?)\s*```/gi, (full, inner) => {
        const t = String(inner || '').trim();
        if (/"tool_calls"\s*:/.test(t) || (/"function"\s*:\s*"[^"]+"/.test(t) && /"(?:parameters|arguments|args)"\s*:/.test(t))) {
            return '';
        }
        return full;
    });
    // Remove standalone balanced JSON objects containing "tool_calls" or {"function":"...","parameters":{...}}
    const objs = extractBalancedJsonObjects(out);
    if (objs.length > 0) {
        const toRemove = objs.filter(({ parsed }) => {
            if (!parsed || typeof parsed !== 'object') return false;
            if (Array.isArray(parsed.tool_calls) && parsed.tool_calls.length > 0) return true;
            if (typeof parsed.function === 'string' && (parsed.parameters || parsed.arguments || parsed.args)) return true;
            if (parsed.function && typeof parsed.function === 'object' && parsed.function.name && (parsed.function.arguments || parsed.function.parameters)) return true;
            return false;
        });
        for (let i = toRemove.length - 1; i >= 0; i--) {
            const { start, end } = toRemove[i];
            out = out.slice(0, start) + out.slice(end);
        }
    }
    return stripUiNoiseLines(out).replace(/\n{3,}/g, '\n\n').trim();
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
        const fnObj = (entry.function && typeof entry.function === 'object') ? entry.function : null;
        const rawName = (typeof entry.function === 'string' ? entry.function : fnObj?.name)
            || entry.name
            || entry.tool
            || entry.tool_name;
        if (!allowName(rawName)) return false;
        let args = fnObj?.arguments !== undefined
            ? fnObj.arguments
            : (fnObj?.parameters !== undefined
                ? fnObj.parameters
                : (entry.arguments !== undefined
                    ? entry.arguments
                    : (entry.parameters !== undefined
                        ? entry.parameters
                        : (entry.args !== undefined
                            ? entry.args
                            : (entry.input !== undefined ? entry.input : {})))));
        if (typeof args === 'string') {
            const parsedArgs = tryParseLooseJson(args);
            args = (parsedArgs && typeof parsedArgs === 'object') ? parsedArgs : {};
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
        const parsed = tryParseLooseJson(inner);
        if (parsed !== null && tryConsumeParsedJson(parsed)) return '';
        // Support multiple concatenated JSON objects inside a single <tool_call>...</tool_call>
        const objs = extractBalancedJsonObjects(inner);
        let anyConsumed = false;
        for (const o of objs) {
            if (tryConsumeParsedJson(o.parsed)) anyConsumed = true;
        }
        if (anyConsumed) return '';
        return full;
    });

    // Support XML-style <function_calls><invoke name="..."><parameter name="...">...</parameter></invoke></function_calls>
    // and Qwen XML-style <function=NAME><parameter=KEY>VALUE</parameter></function> (bare or inside <tool_call>...</tool_call>)
    const extractXmlParams = (body) => {
        const args = {};
        const s = String(body || '');
        const eqParamRe = /<(?:antml:)?parameter\s*=\s*["']?([^"'>\s]+)["']?\s*>([\s\S]*?)<\/(?:antml:)?parameter>/gi;
        let pm;
        while ((pm = eqParamRe.exec(s)) !== null) {
            const pKey = pm[1].trim();
            if (!pKey) continue;
            args[pKey] = parseXmlParameterValue(pm[2]);
        }
        const attrParamRe = /<(?:antml:)?parameter\b([^>]*)>([\s\S]*?)<\/(?:antml:)?parameter>/gi;
        while ((pm = attrParamRe.exec(s)) !== null) {
            const pNameMatch = String(pm[1] || '').match(/\bname\s*=\s*["']([^"']+)["']/i);
            if (!pNameMatch) continue;
            const pKey = pNameMatch[1].trim();
            if (!pKey) continue;
            args[pKey] = parseXmlParameterValue(pm[2]);
        }
        return args;
    };

    cleaned = cleaned.replace(/<(?:antml:)?invoke\b([^>]*)>([\s\S]*?)<\/(?:antml:)?invoke>/gi, (full, attrs, inner) => {
        const nameMatch = String(attrs || '').match(/\bname\s*=\s*["']([^"']+)["']/i);
        const toolName = nameMatch ? nameMatch[1].trim() : '';
        if (!allowName(toolName)) return full;
        if (pushToolEntry({ name: toolName, arguments: extractXmlParams(inner) })) {
            return '';
        }
        return full;
    });
    cleaned = cleaned.replace(/<function\s*=\s*["']?([^"'>\s]+)["']?\s*>([\s\S]*?)<\/function>/gi, (full, rawName, inner) => {
        const toolName = String(rawName || '').trim();
        if (!allowName(toolName)) return full;
        if (pushToolEntry({ name: toolName, arguments: extractXmlParams(inner) })) {
            return '';
        }
        return full;
    });
    cleaned = cleaned.replace(/<function\b([^>]*)>([\s\S]*?)<\/function>/gi, (full, attrs, inner) => {
        const nameMatch = String(attrs || '').match(/\bname\s*=\s*["']([^"']+)["']/i);
        const toolName = nameMatch ? nameMatch[1].trim() : '';
        if (!allowName(toolName)) return full;
        if (pushToolEntry({ name: toolName, arguments: extractXmlParams(inner) })) {
            return '';
        }
        return full;
    });
    cleaned = cleaned.replace(/<\/?(?:antml:)?function_calls>/gi, '');
    cleaned = cleaned.replace(/<tool_call>\s*<\/tool_call>/gi, '');

    // Support pseudo-tool format: [tool: NAME]\nkey: value\n...
    cleaned = cleaned.replace(/\[tool\s*:\s*([a-zA-Z0-9_]+)\]\s*\n((?:[a-zA-Z0-9_]+\s*:\s*[^\n]*(?:\n|$))+)/gi, (full, rawName, body) => {
        const toolName = String(rawName || '').trim();
        if (!allowName(toolName)) return full;
        const args = {};
        const lines = String(body || '').split(/\r?\n/);
        for (const line of lines) {
            const m = line.match(/^\s*([a-zA-Z0-9_]+)\s*:\s*(.*)$/);
            if (!m) continue;
            args[m[1].trim()] = parseXmlParameterValue(m[2]);
        }
        if (pushToolEntry({ name: toolName, arguments: args })) {
            return '';
        }
        return full;
    });

    // Support markdown pseudo-tool format: "Tool call: NAME\n```[lang]\n{...} or raw args\n```"
    cleaned = cleaned.replace(/Tool\s+call\s*:\s*([a-zA-Z0-9_]+)\s*\n+```(?:[a-zA-Z0-9_-]+)?\s*([\s\S]*?)\s*```/gi, (full, rawName, body) => {
        const toolName = String(rawName || '').trim();
        if (!allowName(toolName)) return full;
        const parsed = tryParseLooseJson(body);
        const args = (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed))
            ? parsed
            : coerceBareToolArgs(toolName, body, true);
        if (args && typeof args === 'object' && pushToolEntry({ name: toolName, arguments: args })) {
            return '';
        }
        return full;
    });

    // Support bare JSON pseudo-tool format: "Tool call: NAME\n{...}"
    cleaned = cleaned.replace(/Tool\s+call\s*:\s*([a-zA-Z0-9_]+)\s*\n+\s*(\{[\s\S]*?\})/gi, (full, rawName, jsonBody) => {
        const toolName = String(rawName || '').trim();
        if (!allowName(toolName)) return full;
        const parsed = tryParseLooseJson(jsonBody);
        if (parsed !== null && typeof parsed === 'object' && pushToolEntry({ name: toolName, arguments: parsed })) {
            return '';
        }
        return full;
    });

    // Support bare named pseudo-tools (e.g. run_command\nkode\nSalin\n..., read_file\noauth_provider.py [350-550], list_dir\nC:\...)
    if (allowedNames.size > 0) {
        const nameMap = new Map();
        for (const n of allowedNames) {
            if (n) nameMap.set(String(n).toLowerCase(), String(n));
        }
        const namesAlt = Array.from(nameMap.keys()).sort((a, b) => b.length - a.length).map(escapeRegExp).join('|');
        if (namesAlt) {
            const bareFenceRe = new RegExp(
                `(^|\\n)[ \\t]*(?:\`|\\*\\*)?(?:Tool\\s+call\\s*:\\s*)?(${namesAlt})(?:\`|\\*\\*)?[ \\t]*:?[ \\t]*\\n(?:[ \\t]*(?:kode|salin|copy|code)[ \\t]*\\n)*[ \\t]*\`\`\`[a-zA-Z0-9_-]*[ \\t]*\\n([\\s\\S]*?)\\n?[ \\t]*\`\`\``,
                'gi'
            );
            cleaned = cleaned.replace(bareFenceRe, (full, lead, rawName, body) => {
                const canon = nameMap.get(String(rawName || '').toLowerCase());
                if (!canon) return full;
                const args = coerceBareToolArgs(canon, body, true);
                if (args && pushToolEntry({ name: canon, arguments: args })) return lead || '';
                return full;
            });

            const bareInlineRe = new RegExp(
                `(^|\\n)[ \\t]*(?:\`|\\*\\*)?(${namesAlt})(?:\`|\\*\\*)?[ \\t]*:?[ \\t]*\\n(?:[ \\t]*\\n|[ \\t]*(?:kode|salin|copy|code)[ \\t]*\\n){0,3}[ \\t]*([^\\n]+)`,
                'gi'
            );
            let prevClean;
            while (prevClean !== cleaned) {
                prevClean = cleaned;
                cleaned = cleaned.replace(bareInlineRe, (full, lead, rawName, argLine) => {
                    const canon = nameMap.get(String(rawName || '').toLowerCase());
                    if (!canon) return full;
                    const trimmedArg = String(argLine || '').trim();
                    if (!trimmedArg || trimmedArg.startsWith('```') || nameMap.has(trimmedArg.toLowerCase())) return full;
                    const args = coerceBareToolArgs(canon, trimmedArg, false);
                    if (args && pushToolEntry({ name: canon, arguments: args })) return lead || '';
                    return full;
                });
            }
        }
    }

    cleaned = cleaned.replace(/```(?:json|jsonc)?\s*([\s\S]*?)\s*```/gi, (full, inner) => {
        const trimmedInner = String(inner || '').trim();
        if (!trimmedInner.startsWith('{') && !trimmedInner.startsWith('[')) return full;
        const parsed = tryParseLooseJson(trimmedInner);
        if (parsed !== null && tryConsumeParsedJson(parsed)) return '';
        return full;
    });

    if (calls.length === 0 && (
        cleaned.includes('"tool_calls"')
        || cleaned.includes('"function"')
        || (allowedNames.size > 0 && cleaned.includes('"name"'))
    )) {
        const trimmed = cleaned.trim();
        if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
            const parsed = tryParseLooseJson(trimmed);
            if (parsed !== null && tryConsumeParsedJson(parsed)) {
                cleaned = '';
            }
        }
        if (calls.length === 0) {
            const objs = extractBalancedJsonObjects(cleaned);
            const matchedRanges = [];
            for (const o of objs) {
                const p = o.parsed;
                const looksLikeToolObj = Boolean(
                    p && typeof p === 'object' && (
                        Array.isArray(p.tool_calls)
                        || typeof p.function === 'string'
                        || (p.function && typeof p.function === 'object' && p.function.name)
                        || (p.name && (p.parameters !== undefined || p.arguments !== undefined || p.args !== undefined))
                    )
                );
                if (looksLikeToolObj && tryConsumeParsedJson(p)) {
                    matchedRanges.push({ start: o.start, end: o.end });
                }
            }
            for (let i = matchedRanges.length - 1; i >= 0; i--) {
                cleaned = cleaned.slice(0, matchedRanges[i].start) + cleaned.slice(matchedRanges[i].end);
            }
        }
    }

    return { calls, text: cleaned.trim() };
}

async function* streamLocalGguf({
    baseUrl,
    modelName = 'local-gguf',
    req,
    signal,
    fetchImpl = null,
}) {
    const doFetch = fetchImpl || global.fetch;
    const cleanBase = String(baseUrl || '').trim().replace(/\/+$/, '');
    if (!cleanBase) {
        throw new LLMError({
            code: 'LOCAL_MODEL_NOT_LOADED',
            status: 400,
            message: 'Runtime lokal GGUF belum aktif.',
            model: 'local-gguf',
            action: 'none',
        });
    }
    const url = `${cleanBase}/v1/chat/completions`;
    const headers = { 'Content-Type': 'application/json' };
    const strategies = [
        { includeTools: true, injectPromptTools: false, stream: true },
        { includeTools: false, injectPromptTools: true, stream: true },
        { includeTools: false, injectPromptTools: true, stream: false },
    ];

    let res = null;
    let usedNonStream = false;
    let lastErr = null;
    for (let sIdx = 0; sIdx < strategies.length; sIdx++) {
        const strat = strategies[sIdx];
        const bodyObj = toOpenAIPayload(req, modelName, strat);
        try {
            res = await doFetch(url, {
                method: 'POST',
                headers,
                body: JSON.stringify(bodyObj),
                signal: signal || undefined,
            });
        } catch (err) {
            if ((signal && signal.aborted) || err?.name === 'AbortError') throw err;
            await sleepWithAbort(300, signal);
            throw new LLMError({
                code: 'UPSTREAM_UNAVAILABLE',
                status: 503,
                message: `Gagal terhubung ke runtime lokal GGUF: ${err.message}`,
                model: 'local-gguf',
                action: 'retry',
            });
        }
        if (res.ok) {
            usedNonStream = !strat.stream;
            break;
        }
        const errTxt = await res.text().catch(() => '');
        lastErr = new LLMError({
            code: 'UPSTREAM_ERROR',
            status: res.status,
            message: `Runtime lokal mengembalikan HTTP ${res.status}${errTxt ? ': ' + errTxt.slice(0, 180) : ''}.`,
            model: 'local-gguf',
            action: 'retry',
        });
        const retryableWithPromptTools = (res.status === 400 || res.status === 422 || res.status === 501);
        res = null;
        if (!retryableWithPromptTools || sIdx === strategies.length - 1) {
            throw lastErr;
        }
    }

    const ctype = String(res?.headers?.get ? (res.headers.get('content-type') || '') : '').toLowerCase();
    if (usedNonStream || (ctype.includes('application/json') && !ctype.includes('text/event-stream'))) {
        const obj = await res.json().catch(() => null);
        if (!obj || obj.error) {
            throw new LLMError({
                code: 'UPSTREAM_ERROR',
                status: 502,
                message: obj?.error?.message || 'Respons runtime lokal tidak valid.',
                model: 'local-gguf',
                action: 'retry',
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
    let inThinkTag = false;
    let tagBuf = '';

    for await (const frame of readSseFrames(res.body, signal, { idleMs: 120000, modelId: 'local-gguf' })) {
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
                message: obj.error.message || 'Runtime lokal stream error.',
                model: 'local-gguf',
                action: 'retry',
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
            finishReason = fr === 'length' ? 'length' : ((fr === 'tool_calls' || fr === 'function_call') ? 'tool_calls' : 'stop');
        }
        const delta = choice.delta || {};
        const reasoningText = delta.reasoning_content ?? delta.reasoning ?? '';
        if (typeof reasoningText === 'string' && reasoningText.length) {
            yield { event: 'thought', data: { text: reasoningText } };
        }
        if (typeof delta.content === 'string' && delta.content.length) {
            tagBuf += delta.content;
            while (tagBuf.length > 0) {
                const lowerBuf = tagBuf.toLowerCase();
                if (!inThinkTag) {
                    const openIdx = lowerBuf.indexOf('<think>');
                    const strayCloseIdx = lowerBuf.indexOf('</think>');
                    if (strayCloseIdx !== -1 && (openIdx === -1 || strayCloseIdx < openIdx)) {
                        // Model omitted opening <think>; treat preceding text as thought instead of leaking it
                        if (strayCloseIdx > 0) {
                            yield { event: 'thought', data: { text: tagBuf.slice(0, strayCloseIdx) } };
                        }
                        tagBuf = tagBuf.slice(strayCloseIdx + 8);
                        continue;
                    }
                    if (openIdx === -1) {
                        const safeLen = (/<(?:t(?:h(?:i(?:n(?:k)?)?)?)?|\/(?:t(?:h(?:i(?:n(?:k)?)?)?)?)?)?$/i.test(tagBuf))
                            ? tagBuf.lastIndexOf('<')
                            : tagBuf.length;
                        if (safeLen > 0) {
                            yield { event: 'delta', data: { text: tagBuf.slice(0, safeLen) } };
                            tagBuf = tagBuf.slice(safeLen);
                        }
                        break;
                    }
                    if (openIdx > 0) {
                        yield { event: 'delta', data: { text: tagBuf.slice(0, openIdx) } };
                    }
                    tagBuf = tagBuf.slice(openIdx + 7);
                    inThinkTag = true;
                } else {
                    const closeIdx = lowerBuf.indexOf('</think>');
                    if (closeIdx === -1) {
                        const partialIdx = tagBuf.lastIndexOf('</');
                        const safeLen = partialIdx >= 0 && partialIdx >= tagBuf.length - 8 ? partialIdx : tagBuf.length;
                        if (safeLen > 0) {
                            yield { event: 'thought', data: { text: tagBuf.slice(0, safeLen) } };
                            tagBuf = tagBuf.slice(safeLen);
                        }
                        break;
                    }
                    if (closeIdx > 0) {
                        yield { event: 'thought', data: { text: tagBuf.slice(0, closeIdx) } };
                    }
                    tagBuf = tagBuf.slice(closeIdx + 8);
                    inThinkTag = false;
                }
            }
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
    if (tagBuf.length > 0) {
        yield { event: inThinkTag ? 'thought' : 'delta', data: { text: tagBuf } };
    }
    if (!sawPayload || (!sawDone && !sawFinishReason)) {
        throw new LLMError({
            code: 'STREAM_TRUNCATED',
            status: 502,
            message: 'Stream runtime lokal GGUF terputus sebelum selesai.',
            model: 'local-gguf',
            action: 'retry',
        });
    }
    if (toolAcc.size > 0) {
        for (const [, tc] of Array.from(toolAcc.entries()).sort((a, b) => a[0] - b[0])) {
            if (!tc.name) continue;
            const rawArgs = String(tc.arguments || '').trim() || '{}';
            yield { event: 'tool_call', data: { id: tc.id, name: tc.name, arguments: rawArgs } };
        }
        if (finishReason === 'stop') finishReason = 'tool_calls';
    }
    if (lastUsage) yield { event: 'usage', data: lastUsage };
    yield { event: 'done', data: { finish_reason: finishReason } };
}

function createProviderStream({ resolved, req, gatewayClient, signal, fetchImpl = null }) {
    if (resolved.route === 'local_gguf') {
        return streamLocalGguf({
            baseUrl: resolved.localConfig?.baseUrl,
            modelName: resolved.localConfig?.activeName || 'local-gguf',
            req,
            signal,
            fetchImpl,
        });
    }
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
    localLlamaManager = null,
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
    fallbackAllowedToolNames = null,
}) {
    const raw = store.getProvidersRaw();
    const targetModelId = modelId || raw.active_model_id;
    const targetTier = tier || raw.active_tier || 'high';
    const targetVariant = variantId || (targetModelId ? raw.model_variants?.[targetModelId] : '') || '';
    const entState = entitlementStore ? entitlementStore.getState() : { models: [], tiers: {} };
    const personalKeys = extractPersonalKeys(raw);

    let localContext = localLlamaManager && typeof localLlamaManager.getStatus === 'function'
        ? localLlamaManager.getStatus()
        : null;
    if (targetModelId === 'local-gguf' && localLlamaManager && (!localContext || localContext.status !== 'ready')) {
        const localState = typeof store.getLocalGgufState === 'function' ? store.getLocalGgufState() : null;
        if (localState?.active_path && typeof localLlamaManager.loadModel === 'function') {
            localContext = await localLlamaManager.loadModel(localState.active_path);
        }
    }

    const resolved = resolveRoute(targetModelId, { route_pref: raw.route_pref }, entState, personalKeys, localContext);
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

function resolveGatewayTier(targetTier, messages = [], tools = []) {
    const clean = String(targetTier || 'ultra_high').trim().toLowerCase();
    if (clean !== 'orchestrator') return clean;
    const totalChars = (Array.isArray(messages) ? messages : []).reduce((acc, m) => {
        const c = m?.content;
        if (typeof c === 'string') return acc + c.length;
        if (Array.isArray(c)) return acc + JSON.stringify(c).length;
        return acc;
    }, 0);
    const hasTools = Array.isArray(tools) && tools.length > 0;
    const lastUser = [...(Array.isArray(messages) ? messages : [])].reverse().find(m => m?.role === 'user');
    const lastTxt = typeof lastUser?.content === 'string' ? lastUser.content.trim() : '';
    const hasCode = /```|[{};<>]/.test(lastTxt);
    if (totalChars > 350000) return 'extra_high';
    if (totalChars > 80000 || (hasTools && messages.length > 6)) return 'high';
    if (!hasCode && totalChars < 1200 && lastTxt.length < 160 && messages.length <= 4) return 'low';
    return 'medium';
}

    const req = {
        request_id: crypto.randomUUID(),
        model: resolved.model.id,
        variant_id: targetVariant || undefined,
        tier: resolveGatewayTier(targetTier, messages, tools),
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

    if (textOut && /<\/think>/i.test(textOut) && !/<think>/i.test(textOut)) {
        const strayIdx = textOut.toLowerCase().indexOf('</think>');
        if (strayIdx !== -1) {
            const prefix = textOut.slice(0, strayIdx).trim();
            if (prefix) thoughtOut += (thoughtOut ? '\n' : '') + prefix;
            textOut = textOut.slice(strayIdx + 8).trim();
        }
    }
    if (textOut) {
        textOut = textOut.replace(/<\/?think>/gi, '').trim();
    }

    const allowedToolNames = new Set((tools || []).map(t => t.name).filter(Boolean));
    const effectiveFallbackNames = fallbackAllowedToolNames && fallbackAllowedToolNames.size > 0
        ? new Set([...allowedToolNames, ...fallbackAllowedToolNames])
        : allowedToolNames;
    if (!toolCalls.length && textOut && allowedToolNames.size > 0) {
        let parsed = parsePromptToolCalls(textOut, allowedToolNames);
        if (!parsed.calls.length && fallbackAllowedToolNames && fallbackAllowedToolNames.size > 0) {
            parsed = parsePromptToolCalls(textOut, fallbackAllowedToolNames);
        }
        if (parsed.calls.length) {
            toolCalls.push(...parsed.calls);
            textOut = parsed.text;
        }
    }
    if (textOut && allowedToolNames.size > 0 && /<tool_call|<function=|<invoke|\[tool\s*:|Tool\s+call\s*:|^\s*(?:kode|salin)\s*$/im.test(textOut)) {
        textOut = stripRawToolCallMarkup(textOut, effectiveFallbackNames);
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
    localLlamaManager = null,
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
        localLlamaManager,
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
    stripRawToolCallMarkup,
    streamLocalGguf,
    createProviderStream,
    callLLMAgentTurn,
    callLLMChat,
    fetchGeminiModels,
    testProviderConnection,
    validatePersonalKey,
};
