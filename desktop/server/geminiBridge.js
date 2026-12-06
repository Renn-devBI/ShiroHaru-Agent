const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { isCriticalAction, resolveSafePath } = require('./guardrails');

const LOOPBACK = ['127', '0', '0', '1'].join('.');
const HTTP_SCHEME = 'http' + '://';

const ALLOWED_REDIRECT_PREFIXES = [
    'https://oauth-redirect.googleusercontent.com/r/',
    'https://oauth-redirect-sandbox.googleusercontent.com/r/',
    'https://oauth-redirect-test.googleusercontent.com/r/',
    'https://oauth-redirect.googleusercontent.com/a/',
    'https://oauth-redirect-sandbox.googleusercontent.com/a/',
    'https://oauth-redirect-test.googleusercontent.com/a/',
    'https://vertexaisearch.cloud.google.com/oauth-redirect',
    HTTP_SCHEME + LOOPBACK,
    HTTP_SCHEME + 'localhost',
];

const MCP_TOOL_DEFINITIONS = [
    {
        name: 'system_info',
        description: 'Basic info about this PC running ShiroHaru (OS, hostname, workspace, MCP status).',
        inputSchema: { type: 'object', properties: {} },
    },
    {
        name: 'list_dir',
        description: 'List files and directories at the given path on the user PC.',
        inputSchema: { type: 'object', properties: { path: { type: 'string', default: '.' } } },
    },
    {
        name: 'read_file',
        description: 'Read a UTF-8 text file from the given path on the user PC.',
        inputSchema: { type: 'object', properties: { path: { type: 'string' }, max_bytes: { type: 'integer', default: 50000 } }, required: ['path'] },
    },
    {
        name: 'write_file',
        description: 'Write a UTF-8 text file to the given path on the user PC.',
        inputSchema: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] },
    },
    {
        name: 'edit_file',
        description: 'Replace a specific text snippet inside an existing file on the user PC.',
        inputSchema: { type: 'object', properties: { path: { type: 'string' }, old_str: { type: 'string' }, new_str: { type: 'string' } }, required: ['path', 'old_str', 'new_str'] },
    },
    {
        name: 'run_command',
        description: 'Run a PowerShell/shell command on the user PC (respecting ShiroHaru guardrails).',
        inputSchema: { type: 'object', properties: { command: { type: 'string' }, cwd: { type: 'string', default: '.' } }, required: ['command'] },
    },
    {
        name: 'ssh_exec',
        description: 'Execute a command on the active SSH VPS connected in ShiroHaru.',
        inputSchema: { type: 'object', properties: { command: { type: 'string' }, cwd: { type: 'string' } }, required: ['command'] },
    },
    {
        name: 'vps_inspect',
        description: 'Inspect the connected SSH VPS (OS, CPU/RAM/Disk, Docker, Pterodactyl).',
        inputSchema: { type: 'object', properties: {} },
    },
    {
        name: 'browser_list',
        description: 'List ShiroHaru built-in browser and detected PC browsers.',
        inputSchema: { type: 'object', properties: {} },
    },
    {
        name: 'browser_open',
        description: 'Open a URL in ShiroHaru built-in browser (default) or an explicitly requested PC browser.',
        inputSchema: { type: 'object', properties: { url: { type: 'string' }, target: { type: 'string' }, browser: { type: 'string' } }, required: ['url'] },
    },
    {
        name: 'browser_snapshot',
        description: 'Read text and interactive DOM elements from the active browser tab.',
        inputSchema: { type: 'object', properties: {} },
    },
    {
        name: 'browser_screenshot',
        description: 'Capture screenshot of active browser tab and attach it inline in ShiroHaru chat.',
        inputSchema: { type: 'object', properties: { caption: { type: 'string' }, save_path: { type: 'string' } } },
    },
    {
        name: 'download_file',
        description: 'Download and verify a file over HTTP(S) into managed temp or user directory.',
        inputSchema: { type: 'object', properties: { url: { type: 'string' }, dest_dir: { type: 'string' }, expected_type: { type: 'string' } }, required: ['url'] },
    },
    {
        name: 'send_to_chat',
        description: 'Send text and/or file attachments directly into the active ShiroHaru chat session.',
        inputSchema: { type: 'object', properties: { text: { type: 'string' }, attachments: { type: 'array', items: { type: 'object' } } } },
    },
    {
        name: 'attach_file',
        description: 'Attach an existing local file directly into the ShiroHaru chat.',
        inputSchema: { type: 'object', properties: { path: { type: 'string' }, caption: { type: 'string' } }, required: ['path'] },
    },
    {
        name: 'storage_status',
        description: 'Inspect ShiroHaru managed storage usage and free disk space.',
        inputSchema: { type: 'object', properties: {} },
    },
    {
        name: 'keep_file',
        description: 'Pin a managed file so auto-cleanup keeps it.',
        inputSchema: { type: 'object', properties: { id: { type: 'string' }, reason: { type: 'string' } }, required: ['id'] },
    },
    {
        name: 'release_file',
        description: 'Release and purge a temporary managed file immediately.',
        inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    },
];

function isAllowedRedirectUri(uri) {
    const s = String(uri || '').trim();
    if (!s) return false;
    return ALLOWED_REDIRECT_PREFIXES.some(p => s.startsWith(p));
}

function verifyPkceS256(codeVerifier, codeChallenge) {
    if (!codeVerifier || !codeChallenge) return false;
    const digest = crypto.createHash('sha256').update(String(codeVerifier), 'ascii').digest();
    const computed = digest.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const a = Buffer.from(computed);
    const b = Buffer.from(String(codeChallenge));
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
}

function escapeHtml(str) {
    return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function findBundledCloudflaredPath() {
    const candidates = [
        process.resourcesPath ? path.join(process.resourcesPath, 'bin', 'cloudflared.exe') : '',
        path.resolve(__dirname, '..', 'bin', 'cloudflared.exe'),
        'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe',
        'C:\\Program Files\\cloudflared\\cloudflared.exe',
        path.join(process.env.LOCALAPPDATA || '', 'cloudflared', 'cloudflared.exe'),
    ].filter(Boolean);
    for (const c of candidates) {
        try {
            if (fs.existsSync(c)) return c;
        } catch (_) {}
    }
    return 'cloudflared';
}

function loadEnvMap(envPath) {
    const out = {};
    try {
        if (!envPath || !fs.existsSync(envPath)) return out;
        const raw = fs.readFileSync(envPath, 'utf8');
        for (const line of raw.split(/\r?\n/)) {
            const trimmed = line.trim();
            if (!trimmed || trimmed.startsWith('#')) continue;
            const eq = trimmed.indexOf('=');
            if (eq <= 0) continue;
            const k = trimmed.slice(0, eq).trim();
            const v = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
            out[k] = v;
        }
    } catch (_) {}
    return out;
}

function getClientIp(req) {
    const xff = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    const remote = String(req.socket?.remoteAddress || '').replace(/^::ffff:/, '');
    return (xff || remote || LOOPBACK).trim();
}

function readRequestBody(req, maxBytes = 2 * 1024 * 1024) {
    return new Promise((resolve, reject) => {
        let total = 0;
        const chunks = [];
        req.on('data', (c) => {
            total += c.length;
            if (total > maxBytes) {
                reject(new Error('Body too large'));
                req.destroy();
                return;
            }
            chunks.push(c);
        });
        req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        req.on('error', reject);
    });
}

function buildGeminiToolInstructions(toolNames = []) {
    const list = toolNames.length ? toolNames.join(', ') : MCP_TOOL_DEFINITIONS.map(t => t.name).join(', ');
    return [
        '[SHIROHARU TOOL BRIDGE PROTOCOL]',
        `Available tools: ${list}`,
        'To execute a tool on the user PC/VPS/browser, emit a SINGLE fenced JSON block:',
        '```json',
        '{"request_id":"req_1","session_id":"current","tool":"run_command","arguments":{"command":"whoami"}}',
        '```',
        'Rules:',
        '- Wait for the JSON tool result before continuing.',
        '- Attachments return metadata only (id, kind, name, mime, size, width, height).',
        '- Do not emit an action block when giving your final answer.',
        '- Files you create for your own work are temporary. Call release_file when done. Use keep_file only when the user asks to keep something.',
        '- Default to the built-in browser. Use a system browser only when the user names it or says "my PC browser". Never launch browsers through run_command.',
    ].join('\n');
}

function parseGeminiActionBlocks(responseText) {
    const text = String(responseText || '');
    const blocks = [];
    const fenceRx = /```(?:json|shiro-tool)?\s*([\s\S]*?)```/gi;
    let m;
    while ((m = fenceRx.exec(text)) !== null) {
        const candidate = m[1].trim();
        if (!candidate.startsWith('{')) continue;
        try {
            const parsed = JSON.parse(candidate);
            if (parsed && typeof parsed.tool === 'string' && parsed.tool.trim()) {
                blocks.push({
                    request_id: String(parsed.request_id || `req_${crypto.randomBytes(4).toString('hex')}`),
                    session_id: String(parsed.session_id || ''),
                    tool: parsed.tool.trim(),
                    arguments: (parsed.arguments && typeof parsed.arguments === 'object') ? parsed.arguments : {},
                });
            }
        } catch (_) {}
    }
    return blocks;
}

function createGeminiBridge({ userDataDir, envPaths = [], executeBridgeTool = null } = {}) {
    const baseDir = path.resolve(userDataDir || process.cwd());
    const configPath = path.join(baseDir, 'gemini_bridge_config.json');

    let server = null;
    let listening = false;
    let actualPort = 0;
    let tunnelProc = null;
    let tunnelUrl = '';
    let tunnelStatus = 'stopped'; // stopped | starting | running | error
    let tunnelError = '';
    let publicIpCache = { ip: '', detectedAt: 0 };
    let geminiWebState = {
        active: false,
        url: 'https://gemini.google.com/app',
        accountHint: '',
        lastCheckedAt: 0,
    };
    const seenRequestIds = new Set();

    function ensureGeneratedSecrets(saved) {
        let dirty = false;
        const out = { ...(saved || {}) };
        if (!out.MCP_TOKEN) {
            out.MCP_TOKEN = 'shm_' + crypto.randomBytes(20).toString('hex');
            dirty = true;
        }
        if (!out.OAUTH_ADMIN_PASSWORD) {
            // Easy-to-type 8-char alphanumeric PIN shown in ShiroHaru UI
            out.OAUTH_ADMIN_PASSWORD = 'SH-' + crypto.randomBytes(3).toString('hex').toUpperCase();
            dirty = true;
        }
        if (dirty) {
            try {
                fs.mkdirSync(path.dirname(configPath), { recursive: true });
                fs.writeFileSync(configPath, JSON.stringify(out, null, 2), 'utf8');
            } catch (_) {}
        }
        return out;
    }

    function getBridgeConfig() {
        let envMerged = {};
        for (const p of envPaths) {
            envMerged = { ...envMerged, ...loadEnvMap(p) };
        }
        let saved = {};
        try {
            if (fs.existsSync(configPath)) saved = JSON.parse(fs.readFileSync(configPath, 'utf8'));
        } catch (_) {}
        saved = ensureGeneratedSecrets(saved);

        const pick = (k, def) => {
            if (saved[k] !== undefined && saved[k] !== '') return saved[k];
            if (process.env[k] !== undefined && process.env[k] !== '') return process.env[k];
            if (envMerged[k] !== undefined && envMerged[k] !== '') return envMerged[k];
            return def;
        };

        const toBool = (v, def) => {
            if (typeof v === 'boolean') return v;
            if (typeof v === 'string') return v.toLowerCase() === 'true' || v === '1';
            return def;
        };

        return {
            // OFF by default until user enables Gemini MCP in Settings -> Application!
            enabled: toBool(saved.enabled !== undefined ? saved.enabled : pick('GEMINI_BRIDGE_ENABLED', false), false),
            OAUTH_ADMIN_PASSWORD: String(pick('OAUTH_ADMIN_PASSWORD', saved.OAUTH_ADMIN_PASSWORD)),
            MCP_TOKEN: String(pick('MCP_TOKEN', saved.MCP_TOKEN)),
            OAUTH_STATE_FILE: String(pick('OAUTH_STATE_FILE', path.join(baseDir, '.oauth_state.json'))),
            OAUTH_ACCESS_TOKEN_TTL: parseInt(pick('OAUTH_ACCESS_TOKEN_TTL', 3600), 10) || 3600,
            OAUTH_REFRESH_TOKEN_TTL: parseInt(pick('OAUTH_REFRESH_TOKEN_TTL', 2592000), 10) || 2592000,
            MCP_HOST: String(pick('MCP_HOST', LOOPBACK)),
            // 0 = random OS-assigned ephemeral port so it never collides with user's PC ports!
            MCP_PORT: saved.MCP_PORT !== undefined ? (parseInt(saved.MCP_PORT, 10) || 0) : 0,
            ENFORCE_IP_ALLOWLIST: toBool(pick('ENFORCE_IP_ALLOWLIST', false), false),
            ALLOWED_IPS: String(pick('ALLOWED_IPS', `${LOOPBACK},::1`)),
            ALLOW_FULL_FILESYSTEM: toBool(pick('ALLOW_FULL_FILESYSTEM', true), true),
            SANDBOX_DIR: String(pick('SANDBOX_DIR', path.join(baseDir, 'sandbox'))),
            ALLOW_ALL_COMMANDS: toBool(pick('ALLOW_ALL_COMMANDS', true), true),
            ALLOWED_COMMANDS: String(pick('ALLOWED_COMMANDS', 'whoami,hostname,ipconfig,dir,ls,pwd,date,python --version,node --version')),
            COMMAND_TIMEOUT: parseInt(pick('COMMAND_TIMEOUT', 60), 10) || 60,
        };
    }

    function saveBridgeConfig(patch = {}) {
        let cur = {};
        try {
            if (fs.existsSync(configPath)) cur = JSON.parse(fs.readFileSync(configPath, 'utf8'));
        } catch (_) {}
        const next = { ...cur, ...patch };
        fs.mkdirSync(path.dirname(configPath), { recursive: true });
        fs.writeFileSync(configPath, JSON.stringify(next, null, 2), 'utf8');
        return getBridgeConfig();
    }

    function loadOAuthState(cfg) {
        try {
            if (cfg.OAUTH_STATE_FILE && fs.existsSync(cfg.OAUTH_STATE_FILE)) {
                const parsed = JSON.parse(fs.readFileSync(cfg.OAUTH_STATE_FILE, 'utf8'));
                return {
                    clients: parsed.clients || {},
                    codes: parsed.codes || {},
                    access_tokens: parsed.access_tokens || {},
                    refresh_tokens: parsed.refresh_tokens || {},
                };
            }
        } catch (_) {}
        return { clients: {}, codes: {}, access_tokens: {}, refresh_tokens: {} };
    }

    function saveOAuthState(cfg, state) {
        try {
            if (!cfg.OAUTH_STATE_FILE) return;
            fs.mkdirSync(path.dirname(path.resolve(cfg.OAUTH_STATE_FILE)), { recursive: true });
            fs.writeFileSync(cfg.OAUTH_STATE_FILE, JSON.stringify(state, null, 2), 'utf8');
        } catch (_) {}
    }

    function resolvePublicBase(req) {
        const fwdHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
        if (fwdHost && fwdHost.endsWith('.trycloudflare.com')) {
            return `https://${fwdHost}`.replace(/\/+$/, '');
        }
        if (tunnelUrl) return tunnelUrl.replace(/\/+$/, '');
        const proto = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
        const host = fwdHost || `${LOOPBACK}:${actualPort || 0}`;
        return `${proto}://${host}`.replace(/\/+$/, '');
    }

    function verifyBearerToken(req, cfg) {
        const auth = String(req.headers.authorization || '').trim();
        const headerTok = String(req.headers['x-mcp-token'] || '').trim();
        const token = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : headerTok;
        if (!token) return false;
        if (cfg.MCP_TOKEN && token === cfg.MCP_TOKEN) return true;
        const st = loadOAuthState(cfg);
        const rec = st.access_tokens && st.access_tokens[token];
        if (rec && rec.expires_at && Date.now() < rec.expires_at) return true;
        return false;
    }

    function isIpAllowed(ip, cfg) {
        if (!cfg.ENFORCE_IP_ALLOWLIST) return true;
        const allowed = new Set(
            String(cfg.ALLOWED_IPS || '')
                .split(',')
                .map(s => s.trim().replace(/^::ffff:/, ''))
                .filter(Boolean)
        );
        if (publicIpCache.ip) allowed.add(publicIpCache.ip);
        return allowed.has(String(ip || '').replace(/^::ffff:/, ''));
    }

    function isCommandAllowedByPolicy(command, cfg) {
        if (cfg.ALLOW_ALL_COMMANDS) return true;
        const norm = String(command || '').trim().toLowerCase();
        const allowed = String(cfg.ALLOWED_COMMANDS || '')
            .split(',')
            .map(s => s.trim().toLowerCase())
            .filter(Boolean);
        return allowed.some(prefix => norm === prefix || norm.startsWith(prefix + ' '));
    }

    async function detectUserPublicIp(force = false) {
        if (!force && publicIpCache.ip && (Date.now() - publicIpCache.detectedAt < 5 * 60 * 1000)) {
            return publicIpCache.ip;
        }
        const endpoints = [
            'https://api.ipify.org?format=json',
            'https://api64.ipify.org?format=json',
            'https://ifconfig.me/ip',
        ];
        for (const ep of endpoints) {
            try {
                const ctrl = new AbortController();
                const timer = setTimeout(() => ctrl.abort(), 4500);
                const resp = await fetch(ep, { signal: ctrl.signal });
                clearTimeout(timer);
                if (!resp.ok) continue;
                const txt = (await resp.text()).trim();
                let ip = txt;
                if (txt.startsWith('{')) {
                    try { ip = JSON.parse(txt).ip || ''; } catch (_) {}
                }
                if (/^[0-9a-fA-F:.]{7,45}$/.test(ip)) {
                    publicIpCache = { ip, detectedAt: Date.now() };
                    return ip;
                }
            } catch (_) {}
        }
        return publicIpCache.ip || '';
    }

    function setGeminiWebStatus(patch = {}) {
        geminiWebState = { ...geminiWebState, ...patch, lastCheckedAt: Date.now() };
        return geminiWebState;
    }

    async function handleBridgeToolCall(payload, cfg) {
        const reqId = String(payload.request_id || `req_${crypto.randomBytes(4).toString('hex')}`);
        if (seenRequestIds.has(reqId)) {
            return { request_id: reqId, ok: false, cancelled: false, exit_code: -1, output: '', error: `Duplicate request_id "${reqId}" rejected.` };
        }
        seenRequestIds.add(reqId);
        if (seenRequestIds.size > 500) {
            const first = seenRequestIds.values().next().value;
            seenRequestIds.delete(first);
        }

        const tool = String(payload.tool || '').trim();
        const args = (payload.arguments && typeof payload.arguments === 'object') ? payload.arguments : {};
        if (!tool) {
            return { request_id: reqId, ok: false, cancelled: false, exit_code: -1, output: '', error: 'Missing tool name.' };
        }

        if (tool === 'system_info') {
            return {
                request_id: reqId,
                ok: true,
                cancelled: false,
                exit_code: 0,
                output: JSON.stringify({
                    app: 'ShiroHaru',
                    version: '1.7.0',
                    os: `${os.platform()} ${os.release()}`,
                    host: os.hostname(),
                    home: os.homedir(),
                    mcp_port: actualPort,
                    public_mcp_url: tunnelUrl ? `${tunnelUrl}/mcp` : '',
                    allow_full_filesystem: cfg.ALLOW_FULL_FILESYSTEM,
                    allow_all_commands: cfg.ALLOW_ALL_COMMANDS,
                }, null, 2),
                error: null,
                attachments: [],
            };
        }

        if (args.path && !cfg.ALLOW_FULL_FILESYSTEM) {
            const checked = resolveSafePath(args.path, { allowFullFilesystem: false, sandboxDir: cfg.SANDBOX_DIR });
            if (!checked.ok) {
                return { request_id: reqId, ok: false, cancelled: false, exit_code: -1, output: '', error: checked.error };
            }
            args.path = checked.resolved;
        }

        if ((tool === 'run_command' || tool === 'run_admin_command') && !isCommandAllowedByPolicy(args.command, cfg)) {
            return { request_id: reqId, ok: false, cancelled: false, exit_code: -1, output: '', error: 'Command blocked by ALLOWED_COMMANDS policy.' };
        }

        const crit = isCriticalAction(tool, args);
        if (crit.critical && !payload.approved_critical) {
            return {
                request_id: reqId,
                ok: false,
                cancelled: true,
                requires_approval: true,
                approval: crit,
                exit_code: -1,
                output: '',
                error: `Approval required (${crit.category}): ${crit.what} — ${crit.why}`,
            };
        }

        if (typeof executeBridgeTool !== 'function') {
            return { request_id: reqId, ok: false, cancelled: false, exit_code: -1, output: '', error: 'Bridge tool executor not wired.' };
        }

        const res = await executeBridgeTool(tool, args, {
            sessionId: payload.session_id || 'default',
            timeoutSec: cfg.COMMAND_TIMEOUT,
        });

        const attachmentsMeta = Array.isArray(res?.attachments)
            ? res.attachments.map(a => ({
                id: a.id, kind: a.kind, name: a.name, mime: a.mime, size: a.size, width: a.width || 0, height: a.height || 0,
            }))
            : [];

        return {
            request_id: reqId,
            ok: Boolean(res?.ok),
            cancelled: Boolean(res?.cancelled),
            exit_code: Number(res?.exitCode ?? (res?.ok ? 0 : 1)),
            output: String(res?.output || '').slice(0, 14000),
            error: res?.ok ? null : String(res?.error || res?.output || 'Tool execution failed'),
            attachments: attachmentsMeta,
        };
    }

    function stopCloudflaredTunnel() {
        if (tunnelProc) {
            try { tunnelProc.kill(); } catch (_) {}
            tunnelProc = null;
        }
        tunnelUrl = '';
        tunnelStatus = 'stopped';
        tunnelError = '';
    }

    function startCloudflaredTunnel(port) {
        stopCloudflaredTunnel();
        if (!port || port <= 0) return;
        const binPath = findBundledCloudflaredPath();
        tunnelStatus = 'starting';
        tunnelError = '';
        const localUrl = `${HTTP_SCHEME}${LOOPBACK}:${port}`;
        try {
            const proc = spawn(binPath, ['tunnel', '--url', localUrl, '--no-autoupdate'], {
                windowsHide: true,
                stdio: ['ignore', 'pipe', 'pipe'],
                shell: false,
            });
            tunnelProc = proc;

            const handleChunk = (chunk) => {
                const txt = String(chunk || '');
                const m = txt.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
                if (m && m[0]) {
                    tunnelUrl = m[0].replace(/\/+$/, '');
                    tunnelStatus = 'running';
                    tunnelError = '';
                }
            };
            proc.stdout?.on('data', handleChunk);
            proc.stderr?.on('data', handleChunk);
            proc.on('error', (err) => {
                if (tunnelProc === proc) {
                    tunnelStatus = 'error';
                    tunnelError = `cloudflared failed: ${err.message}`;
                    tunnelProc = null;
                }
            });
            proc.on('exit', (code) => {
                if (tunnelProc === proc) {
                    tunnelProc = null;
                    if (tunnelStatus !== 'stopped') {
                        tunnelStatus = 'error';
                        tunnelError = tunnelError || `cloudflared exited (code ${code})`;
                    }
                }
            });
        } catch (err) {
            tunnelStatus = 'error';
            tunnelError = err.message;
        }
    }

    function renderConsentHtml(params, errorMsg = '') {
        const errBox = errorMsg
            ? `<div style="background:rgba(239,68,68,.18);border:1px solid rgba(239,68,68,.45);color:#fca5a5;padding:10px 12px;border-radius:8px;margin-bottom:14px;font-size:13px;">${escapeHtml(errorMsg)}</div>`
            : '';
        const hidden = Object.entries(params)
            .map(([k, v]) => `<input type="hidden" name="${escapeHtml(k)}" value="${escapeHtml(v)}" />`)
            .join('\n');
        return `<!doctype html>
<html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Authorize ShiroHaru MCP</title>
<style>
  body{font-family:system-ui,-apple-system,sans-serif;background:#0f1117;color:#f1f5f9;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;}
  .card{background:#181b23;border:1px solid rgba(255,255,255,.12);border-radius:14px;padding:28px;width:100%;max-width:420px;box-shadow:0 20px 50px rgba(0,0,0,.45);}
  h1{margin:0 0 8px;font-size:1.2rem;} p{color:#94a3b8;font-size:.9rem;line-height:1.5;}
  code{background:#0f1117;padding:2px 6px;border-radius:5px;color:#60a5fa;}
  label{display:block;margin:16px 0 6px;font-weight:600;font-size:.88rem;}
  input[type=password],input[type=text]{width:100%;box-sizing:border-box;padding:10px 12px;border-radius:8px;border:1px solid rgba(255,255,255,.16);background:#0f1117;color:#fff;font-size:1rem;}
  button{margin-top:16px;width:100%;padding:11px;border:0;border-radius:8px;background:#3b82f6;color:#fff;font-weight:600;font-size:.98rem;cursor:pointer;}
  button:hover{background:#2563eb;}
</style></head>
<body><div class="card">
  <h1>Hubungkan ShiroHaru ke Gemini Web</h1>
  <p>Client <code>${escapeHtml(params.client_id || 'Gemini Web')}</code> meminta akses MCP scope <code>${escapeHtml(params.scope || 'mcp')}</code> ke komputer ShiroHaru Anda.</p>
  ${errBox}
  <form method="POST" action="/oauth/authorize">
    ${hidden}
    <label for="passphrase">Masukkan PIN / Passphrase MCP (tampil di Pengaturan Aplikasi ShiroHaru):</label>
    <input id="passphrase" name="passphrase" type="password" required autofocus placeholder="SH-XXXXXX" />
    <button type="submit">Izinkan &amp; Hubungkan</button>
  </form>
</div></body></html>`;
    }

    async function handleMcpJsonRpc(req, res, curCfg) {
        let body;
        try {
            const raw = await readRequestBody(req);
            body = JSON.parse(raw || '{}');
        } catch (err) {
            res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }));
            return;
        }

        const handleSingle = async (msg) => {
            if (!msg || typeof msg !== 'object') return null;
            const id = msg.id !== undefined ? msg.id : null;
            const method = String(msg.method || '');
            const params = msg.params || {};

            // Notifications (no id)
            if (method === 'notifications/initialized' || method.startsWith('notifications/')) {
                return null;
            }

            if (method === 'initialize') {
                return {
                    jsonrpc: '2.0',
                    id,
                    result: {
                        protocolVersion: String(params.protocolVersion || '2025-03-26'),
                        capabilities: { tools: { listChanged: false } },
                        serverInfo: { name: 'ShiroHaru', version: '1.7.0' },
                    },
                };
            }
            if (method === 'ping') {
                return { jsonrpc: '2.0', id, result: {} };
            }
            if (method === 'tools/list') {
                return {
                    jsonrpc: '2.0',
                    id,
                    result: { tools: MCP_TOOL_DEFINITIONS },
                };
            }
            if (method === 'tools/call') {
                const toolName = String(params.name || '').trim();
                const toolArgs = (params.arguments && typeof params.arguments === 'object') ? params.arguments : {};
                const r = await handleBridgeToolCall({
                    request_id: `mcp_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
                    session_id: String(req.headers['mcp-session-id'] || 'default'),
                    tool: toolName,
                    arguments: toolArgs,
                }, curCfg);
                return {
                    jsonrpc: '2.0',
                    id,
                    result: {
                        content: [{ type: 'text', text: r.ok ? (r.output || 'OK') : (r.error || r.output || 'Tool error') }],
                        isError: !r.ok,
                    },
                };
            }
            return {
                jsonrpc: '2.0',
                id,
                error: { code: -32601, message: `Method not found: ${method}` },
            };
        };

        if (Array.isArray(body)) {
            const replies = [];
            for (const item of body) {
                const rep = await handleSingle(item);
                if (rep) replies.push(rep);
            }
            if (replies.length === 0) {
                res.writeHead(202);
                res.end();
                return;
            }
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify(replies));
            return;
        }

        const reply = await handleSingle(body);
        const sessionHdr = String(req.headers['mcp-session-id'] || '').trim() || ('sh_' + crypto.randomBytes(12).toString('hex'));
        if (!reply) {
            res.writeHead(202, { 'Mcp-Session-Id': sessionHdr });
            res.end();
            return;
        }
        const acceptHdr = String(req.headers.accept || '').toLowerCase();
        if (acceptHdr.includes('text/event-stream') && !acceptHdr.includes('application/json')) {
            res.writeHead(200, {
                'Content-Type': 'text/event-stream; charset=utf-8',
                'Cache-Control': 'no-cache',
                'Mcp-Session-Id': sessionHdr,
            });
            res.end(`event: message\ndata: ${JSON.stringify(reply)}\n\n`);
            return;
        }
        res.writeHead(200, {
            'Content-Type': 'application/json; charset=utf-8',
            'Mcp-Session-Id': sessionHdr,
        });
        res.end(JSON.stringify(reply));
    }

    function startLocalBridgeServer() {
        const cfg = getBridgeConfig();
        if (!cfg.enabled) return Promise.resolve({ listening: false, port: 0 });
        if (server && listening) {
            if (!tunnelProc && tunnelStatus !== 'running') startCloudflaredTunnel(actualPort);
            return Promise.resolve({ listening: true, port: actualPort });
        }

        return new Promise((resolve) => {
            const srv = http.createServer(async (req, res) => {
                const curCfg = getBridgeConfig();
                const ip = getClientIp(req);

                // CORS preflight
                res.setHeader('Access-Control-Allow-Origin', '*');
                res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
                res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, Accept, X-MCP-Token, Mcp-Session-Id, MCP-Protocol-Version');
                res.setHeader('Access-Control-Expose-Headers', 'Mcp-Session-Id');
                if (req.method === 'OPTIONS') {
                    res.writeHead(204);
                    res.end();
                    return;
                }

                const urlObj = new URL(req.url || '/', `${HTTP_SCHEME}${req.headers.host || LOOPBACK}`);
                const pathname = urlObj.pathname;
                const pubBase = resolvePublicBase(req);

                // 1. Public Discovery & OAuth 2.1 Routes
                if (req.method === 'GET' && pathname === '/health') {
                    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
                    res.end(JSON.stringify({
                        status: 'ok',
                        bridge_active: true,
                        port: actualPort,
                        mcp_url: `${pubBase}/mcp`,
                        oauth_discovery: `${pubBase}/.well-known/oauth-authorization-server`,
                        tools: MCP_TOOL_DEFINITIONS.length,
                        public_ip: publicIpCache.ip || '',
                    }));
                    return;
                }

                if (req.method === 'GET' && (pathname === '/.well-known/oauth-protected-resource' || pathname === '/.well-known/oauth-protected-resource/mcp')) {
                    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
                    res.end(JSON.stringify({
                        resource: `${pubBase}/mcp`,
                        authorization_servers: [pubBase],
                        bearer_methods_supported: ['header'],
                        scopes_supported: ['mcp'],
                    }));
                    return;
                }

                if (req.method === 'GET' && (pathname === '/.well-known/oauth-authorization-server' || pathname === '/.well-known/openid-configuration')) {
                    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
                    res.end(JSON.stringify({
                        issuer: pubBase,
                        authorization_endpoint: `${pubBase}/oauth/authorize`,
                        token_endpoint: `${pubBase}/oauth/token`,
                        registration_endpoint: `${pubBase}/oauth/register`,
                        revocation_endpoint: `${pubBase}/oauth/revoke`,
                        response_types_supported: ['code'],
                        grant_types_supported: ['authorization_code', 'refresh_token'],
                        code_challenge_methods_supported: ['S256'],
                        scopes_supported: ['mcp'],
                        token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
                    }));
                    return;
                }

                if (req.method === 'POST' && pathname === '/oauth/register') {
                    try {
                        const raw = await readRequestBody(req);
                        const body = JSON.parse(raw || '{}');
                        const redirectUris = Array.isArray(body.redirect_uris) ? body.redirect_uris : [];
                        if (!redirectUris.length || !redirectUris.every(isAllowedRedirectUri)) {
                            res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
                            res.end(JSON.stringify({ error: 'invalid_redirect_uri', error_description: 'redirect_uris not in Google/localhost allowlist' }));
                            return;
                        }
                        const authMethod = String(body.token_endpoint_auth_method || 'none');
                        const clientId = 'mcp_' + crypto.randomBytes(14).toString('base64url');
                        const clientSecret = authMethod !== 'none' ? crypto.randomBytes(24).toString('base64url') : '';
                        const rec = {
                            client_id: clientId,
                            client_secret: clientSecret,
                            client_name: String(body.client_name || 'Gemini Web MCP Client'),
                            redirect_uris: redirectUris,
                            grant_types: ['authorization_code', 'refresh_token'],
                            response_types: ['code'],
                            token_endpoint_auth_method: authMethod,
                            client_id_issued_at: Math.floor(Date.now() / 1000),
                        };
                        const st = loadOAuthState(curCfg);
                        st.clients[clientId] = rec;
                        saveOAuthState(curCfg, st);
                        const out = { ...rec };
                        if (!out.client_secret) delete out.client_secret;
                        res.writeHead(201, { 'Content-Type': 'application/json; charset=utf-8' });
                        res.end(JSON.stringify(out));
                    } catch (err) {
                        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
                        res.end(JSON.stringify({ error: 'invalid_client_metadata', error_description: err.message }));
                    }
                    return;
                }

                if ((req.method === 'GET' || req.method === 'POST') && pathname === '/oauth/authorize') {
                    try {
                        let params;
                        let passphrase = '';
                        if (req.method === 'GET') {
                            params = {
                                client_id: urlObj.searchParams.get('client_id') || '',
                                redirect_uri: urlObj.searchParams.get('redirect_uri') || '',
                                response_type: urlObj.searchParams.get('response_type') || 'code',
                                state: urlObj.searchParams.get('state') || '',
                                code_challenge: urlObj.searchParams.get('code_challenge') || '',
                                code_challenge_method: urlObj.searchParams.get('code_challenge_method') || 'S256',
                                scope: urlObj.searchParams.get('scope') || 'mcp',
                            };
                        } else {
                            const raw = await readRequestBody(req);
                            const form = new URLSearchParams(raw);
                            params = {
                                client_id: form.get('client_id') || '',
                                redirect_uri: form.get('redirect_uri') || '',
                                response_type: form.get('response_type') || 'code',
                                state: form.get('state') || '',
                                code_challenge: form.get('code_challenge') || '',
                                code_challenge_method: form.get('code_challenge_method') || 'S256',
                                scope: form.get('scope') || 'mcp',
                            };
                            passphrase = String(form.get('passphrase') || '').trim();
                        }
                        if (params.response_type !== 'code' || !isAllowedRedirectUri(params.redirect_uri)) {
                            res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
                            res.end(JSON.stringify({ error: 'invalid_request' }));
                            return;
                        }
                        if (req.method === 'GET') {
                            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
                            res.end(renderConsentHtml(params));
                            return;
                        }
                        if (passphrase.toUpperCase() !== String(curCfg.OAUTH_ADMIN_PASSWORD || '').trim().toUpperCase()) {
                            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
                            res.end(renderConsentHtml(params, 'PIN / Passphrase salah. Salin PIN dari menu Pengaturan Aplikasi ShiroHaru.'));
                            return;
                        }
                        const code = crypto.randomBytes(24).toString('base64url');
                        const st = loadOAuthState(curCfg);
                        st.codes[code] = {
                            client_id: params.client_id,
                            redirect_uri: params.redirect_uri,
                            code_challenge: params.code_challenge,
                            code_challenge_method: params.code_challenge_method,
                            scope: params.scope || 'mcp',
                            expires_at: Date.now() + 300000,
                        };
                        saveOAuthState(curCfg, st);
                        const qs = new URLSearchParams({ code });
                        if (params.state) qs.set('state', params.state);
                        const sep = params.redirect_uri.includes('?') ? '&' : '?';
                        res.writeHead(302, { Location: `${params.redirect_uri}${sep}${qs.toString()}` });
                        res.end();
                    } catch (err) {
                        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
                        res.end(JSON.stringify({ error: err.message }));
                    }
                    return;
                }

                if (req.method === 'POST' && pathname === '/oauth/token') {
                    try {
                        const raw = await readRequestBody(req);
                        const ctype = String(req.headers['content-type'] || '').toLowerCase();
                        let data = {};
                        if (ctype.includes('application/json')) {
                            data = JSON.parse(raw || '{}');
                        } else {
                            const form = new URLSearchParams(raw);
                            for (const [k, v] of form.entries()) data[k] = v;
                        }
                        let basicCid = '';
                        let basicSec = '';
                        const authH = String(req.headers.authorization || '');
                        if (authH.toLowerCase().startsWith('basic ')) {
                            try {
                                const dec = Buffer.from(authH.slice(6).trim(), 'base64').toString('utf8');
                                const idx = dec.indexOf(':');
                                if (idx >= 0) {
                                    basicCid = decodeURIComponent(dec.slice(0, idx));
                                    basicSec = decodeURIComponent(dec.slice(idx + 1));
                                }
                            } catch (_) {}
                        }
                        const grantType = String(data.grant_type || '');
                        const clientId = String(data.client_id || basicCid || '');
                        const clientSecret = String(data.client_secret || basicSec || '');
                        const st = loadOAuthState(curCfg);
                        const client = st.clients[clientId];
                        if (client && client.client_secret && client.client_secret !== clientSecret) {
                            res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
                            res.end(JSON.stringify({ error: 'invalid_client' }));
                            return;
                        }

                        if (grantType === 'authorization_code') {
                            const entry = st.codes[data.code];
                            delete st.codes[data.code];
                            if (!entry || Date.now() > entry.expires_at || entry.client_id !== clientId || entry.redirect_uri !== data.redirect_uri) {
                                saveOAuthState(curCfg, st);
                                res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
                                res.end(JSON.stringify({ error: 'invalid_grant' }));
                                return;
                            }
                            if (entry.code_challenge && !verifyPkceS256(data.code_verifier || '', entry.code_challenge)) {
                                saveOAuthState(curCfg, st);
                                res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
                                res.end(JSON.stringify({ error: 'invalid_grant', error_description: 'PKCE failed' }));
                                return;
                            }
                            const now = Date.now();
                            const at = 'at_' + crypto.randomBytes(28).toString('base64url');
                            const rt = 'rt_' + crypto.randomBytes(28).toString('base64url');
                            st.access_tokens[at] = { client_id: clientId, scope: entry.scope, expires_at: now + curCfg.OAUTH_ACCESS_TOKEN_TTL * 1000 };
                            st.refresh_tokens[rt] = { client_id: clientId, scope: entry.scope, expires_at: now + curCfg.OAUTH_REFRESH_TOKEN_TTL * 1000 };
                            saveOAuthState(curCfg, st);
                            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Pragma': 'no-cache' });
                            res.end(JSON.stringify({ access_token: at, token_type: 'Bearer', expires_in: curCfg.OAUTH_ACCESS_TOKEN_TTL, refresh_token: rt, scope: entry.scope }));
                            return;
                        }

                        if (grantType === 'refresh_token') {
                            const rt = String(data.refresh_token || '');
                            const entry = st.refresh_tokens[rt];
                            if (!entry || Date.now() > entry.expires_at || (clientId && entry.client_id !== clientId)) {
                                res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
                                res.end(JSON.stringify({ error: 'invalid_grant' }));
                                return;
                            }
                            const now = Date.now();
                            entry.expires_at = now + curCfg.OAUTH_REFRESH_TOKEN_TTL * 1000;
                            const at = 'at_' + crypto.randomBytes(28).toString('base64url');
                            st.access_tokens[at] = { client_id: entry.client_id, scope: entry.scope, expires_at: now + curCfg.OAUTH_ACCESS_TOKEN_TTL * 1000 };
                            saveOAuthState(curCfg, st);
                            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Pragma': 'no-cache' });
                            res.end(JSON.stringify({ access_token: at, token_type: 'Bearer', expires_in: curCfg.OAUTH_ACCESS_TOKEN_TTL, refresh_token: rt, scope: entry.scope }));
                            return;
                        }

                        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
                        res.end(JSON.stringify({ error: 'unsupported_grant_type' }));
                    } catch (err) {
                        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
                        res.end(JSON.stringify({ error: 'invalid_request', error_description: err.message }));
                    }
                    return;
                }

                if (req.method === 'POST' && pathname === '/oauth/revoke') {
                    try {
                        const raw = await readRequestBody(req);
                        const form = new URLSearchParams(raw);
                        const tok = form.get('token') || '';
                        if (tok) {
                            const st = loadOAuthState(curCfg);
                            delete st.access_tokens[tok];
                            delete st.refresh_tokens[tok];
                            saveOAuthState(curCfg, st);
                        }
                    } catch (_) {}
                    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
                    res.end(JSON.stringify({ revoked: true }));
                    return;
                }

                // 2. Protected MCP & Bridge Routes
                if (!isIpAllowed(ip, curCfg)) {
                    res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
                    res.end(JSON.stringify({ error: 'forbidden_ip', ip }));
                    return;
                }

                if (!verifyBearerToken(req, curCfg)) {
                    res.writeHead(401, {
                        'Content-Type': 'application/json; charset=utf-8',
                        'WWW-Authenticate': `Bearer resource_metadata="${pubBase}/.well-known/oauth-protected-resource"`,
                    });
                    res.end(JSON.stringify({ error: 'unauthorized' }));
                    return;
                }

                if (pathname === '/mcp') {
                    if (req.method === 'POST') {
                        await handleMcpJsonRpc(req, res, curCfg);
                        return;
                    }
                    if (req.method === 'DELETE') {
                        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
                        res.end(JSON.stringify({ ok: true }));
                        return;
                    }
                    if (req.method === 'GET' && String(req.headers.accept || '').toLowerCase().includes('text/event-stream')) {
                        res.writeHead(200, {
                            'Content-Type': 'text/event-stream; charset=utf-8',
                            'Cache-Control': 'no-cache',
                            'Connection': 'keep-alive',
                        });
                        res.write(': connected\n\n');
                        const ka = setInterval(() => { try { res.write(': ping\n\n'); } catch (_) {} }, 25000);
                        req.on('close', () => clearInterval(ka));
                        return;
                    }
                    res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8' });
                    res.end(JSON.stringify({ error: 'Use POST for Streamable HTTP MCP JSON-RPC' }));
                    return;
                }

                if (req.method === 'GET' && pathname === '/tools') {
                    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
                    res.end(JSON.stringify({ ok: true, tools: MCP_TOOL_DEFINITIONS, instructions: buildGeminiToolInstructions() }));
                    return;
                }

                if (req.method === 'POST' && pathname === '/call') {
                    try {
                        const raw = await readRequestBody(req);
                        const body = JSON.parse(raw || '{}');
                        const result = await handleBridgeToolCall(body, curCfg);
                        res.writeHead(result.ok ? 200 : 400, { 'Content-Type': 'application/json; charset=utf-8' });
                        res.end(JSON.stringify(result));
                    } catch (e) {
                        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
                        res.end(JSON.stringify({ ok: false, error: e.message }));
                    }
                    return;
                }

                res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({ ok: false, error: 'Not found' }));
            });

            srv.on('error', () => {
                listening = false;
                actualPort = 0;
                server = null;
                resolve({ listening: false, port: 0 });
            });

            try {
                // Random port (0) unless explicitly pinned
                srv.listen(cfg.MCP_PORT || 0, cfg.MCP_HOST || LOOPBACK, () => {
                    server = srv;
                    listening = true;
                    actualPort = srv.address().port;
                    startCloudflaredTunnel(actualPort);
                    resolve({ listening: true, port: actualPort });
                });
            } catch (_) {
                listening = false;
                resolve({ listening: false, port: 0 });
            }
        });
    }

    function stopLocalBridgeServer() {
        stopCloudflaredTunnel();
        if (server) {
            try { server.close(); } catch (_) {}
            server = null;
            listening = false;
            actualPort = 0;
        }
    }

    async function setEnabled(enabled) {
        const flag = Boolean(enabled);
        saveBridgeConfig({ enabled: flag });
        if (flag) {
            await startLocalBridgeServer();
            detectUserPublicIp(false).catch(() => {});
            // Wait up to 6s for trycloudflare URL to appear immediately for great UX
            const deadline = Date.now() + 6000;
            while (!tunnelUrl && tunnelStatus === 'starting' && Date.now() < deadline) {
                await new Promise(r => setTimeout(r, 250));
            }
        } else {
            stopLocalBridgeServer();
        }
        return await getStatus(false);
    }

    async function restartTunnel() {
        const cfg = getBridgeConfig();
        if (!cfg.enabled) return await getStatus(false);
        if (!listening || !actualPort) {
            await startLocalBridgeServer();
        } else {
            startCloudflaredTunnel(actualPort);
        }
        const deadline = Date.now() + 6000;
        while (!tunnelUrl && tunnelStatus === 'starting' && Date.now() < deadline) {
            await new Promise(r => setTimeout(r, 250));
        }
        return await getStatus(false);
    }

    async function getStatus(refreshIp = false) {
        const cfg = getBridgeConfig();
        const ip = cfg.enabled ? await detectUserPublicIp(refreshIp) : (publicIpCache.ip || '');
        const cfBin = findBundledCloudflaredPath();
        return {
            enabled: Boolean(cfg.enabled),
            gemini_web_active: Boolean(cfg.enabled && geminiWebState.active),
            gemini_web_url: geminiWebState.url || 'https://gemini.google.com/app',
            gemini_account_hint: geminiWebState.accountHint || '',
            public_ip: ip || (cfg.enabled ? 'Detecting...' : ''),
            bridge_active: Boolean(cfg.enabled && listening),
            bridge_host: cfg.MCP_HOST,
            bridge_port: actualPort || 0,
            tunnel_status: cfg.enabled ? tunnelStatus : 'stopped',
            tunnel_error: tunnelError || '',
            public_base_url: cfg.enabled ? tunnelUrl : '',
            public_mcp_url: cfg.enabled && tunnelUrl ? `${tunnelUrl}/mcp` : '',
            oauth_pin: cfg.OAUTH_ADMIN_PASSWORD,
            mcp_token: cfg.MCP_TOKEN,
            cloudflared_bundled: fs.existsSync(cfBin),
            enforce_ip_allowlist: cfg.ENFORCE_IP_ALLOWLIST,
            allow_full_filesystem: cfg.ALLOW_FULL_FILESYSTEM,
            allow_all_commands: cfg.ALLOW_ALL_COMMANDS,
            command_timeout: cfg.COMMAND_TIMEOUT,
            tool_count: MCP_TOOL_DEFINITIONS.length,
        };
    }

    return {
        getBridgeConfig,
        saveBridgeConfig,
        detectUserPublicIp,
        setGeminiWebStatus,
        startLocalBridgeServer,
        stopLocalBridgeServer,
        setEnabled,
        restartTunnel,
        handleBridgeToolCall,
        parseGeminiActionBlocks,
        buildGeminiToolInstructions,
        getStatus,
    };
}

module.exports = {
    createGeminiBridge,
    buildGeminiToolInstructions,
    parseGeminiActionBlocks,
    MCP_TOOL_DEFINITIONS,
};
