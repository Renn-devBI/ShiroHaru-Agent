const fs = require('fs');
const path = require('path');
const os = require('os');
const { Client } = require('ssh2');
const { isCriticalAction } = require('./guardrails');

function expandHome(p) {
    const s = String(p || '').trim().replace(/^["']|["']$/g, '');
    if (!s) return '';
    if (s === '~') return os.homedir();
    if (s.startsWith('~/') || s.startsWith('~\\')) {
        return path.join(os.homedir(), s.slice(2));
    }
    return s;
}

function getDefaultSshConfigPath() {
    return path.join(os.homedir(), '.ssh', 'config');
}

function parseSshConfigFile(configPath) {
    const targetPath = expandHome(configPath || getDefaultSshConfigPath());
    if (!targetPath || !fs.existsSync(targetPath)) return [];
    let raw = '';
    try {
        raw = fs.readFileSync(targetPath, 'utf8');
    } catch (_) {
        return [];
    }

    const hosts = [];
    let current = null;
    const lines = raw.split(/\r?\n/);

    for (const rawLine of lines) {
        const line = rawLine.replace(/#.*$/, '').trim();
        if (!line) continue;
        const m = line.match(/^([A-Za-z0-9_-]+)\s*(?:=|\s+)\s*(.+)$/);
        if (!m) continue;
        const key = m[1].toLowerCase();
        const val = m[2].trim();

        if (key === 'host') {
            const aliases = val.split(/\s+/).filter(a => a && !a.includes('*') && !a.includes('?'));
            if (aliases.length === 0) {
                current = null;
                continue;
            }
            current = {
                id: `cfg_${aliases[0].replace(/[^a-zA-Z0-9._-]/g, '_')}`,
                alias: aliases[0],
                host: aliases[0],
                username: os.userInfo().username || 'root',
                port: 22,
                privateKeyPath: '',
                source: 'ssh_config',
            };
            hosts.push(current);
        } else if (current) {
            if (key === 'hostname') current.host = val;
            else if (key === 'user') current.username = val;
            else if (key === 'port') current.port = parseInt(val, 10) || 22;
            else if (key === 'identityfile' && !current.privateKeyPath) current.privateKeyPath = expandHome(val);
        }
    }

    return hosts;
}

function parseSshTarget(input) {
    const raw = String(input || '').trim().replace(/^ssh\s+/i, '').trim();
    if (!raw) return null;
    let username = 'root';
    let rest = raw;
    const atIdx = rest.lastIndexOf('@');
    if (atIdx > 0) {
        username = rest.slice(0, atIdx).trim() || 'root';
        rest = rest.slice(atIdx + 1).trim();
    }
    let host = rest;
    let port = 22;
    const colonIdx = rest.lastIndexOf(':');
    if (colonIdx > 0 && !rest.includes(']')) {
        const maybePort = parseInt(rest.slice(colonIdx + 1), 10);
        if (Number.isFinite(maybePort) && maybePort > 0 && maybePort <= 65535) {
            host = rest.slice(0, colonIdx).trim();
            port = maybePort;
        }
    }
    if (!host) return null;
    return { username, host, port };
}

function resolvePrivateKeyBuffer(privateKeyPath) {
    const candidates = [];
    if (privateKeyPath) candidates.push(expandHome(privateKeyPath));
    const sshDir = path.join(os.homedir(), '.ssh');
    for (const defKey of ['id_ed25519', 'id_rsa', 'id_ecdsa']) {
        candidates.push(path.join(sshDir, defKey));
    }
    for (const c of candidates) {
        try {
            if (c && fs.existsSync(c) && fs.statSync(c).isFile()) {
                return { buffer: fs.readFileSync(c), path: c };
            }
        } catch (_) {}
    }
    return null;
}

function createSshManager() {
    const pool = new Map(); // hostId -> { client, config, connectedAt, meta }

    function buildConnectOptions(cfg) {
        const opts = {
            host: String(cfg.host || '').trim(),
            port: parseInt(cfg.port, 10) || 22,
            username: String(cfg.username || 'root').trim(),
            readyTimeout: 15000,
            keepaliveInterval: 20000,
            keepaliveCountMax: 3,
        };
        if (cfg.password) {
            opts.password = String(cfg.password);
        }
        if (cfg.privateKeyPath || !cfg.password) {
            const keyInfo = resolvePrivateKeyBuffer(cfg.privateKeyPath);
            if (keyInfo) {
                opts.privateKey = keyInfo.buffer;
                if (cfg.passphrase) opts.passphrase = String(cfg.passphrase);
            }
        }
        if (process.env.SSH_AUTH_SOCK) {
            opts.agent = process.env.SSH_AUTH_SOCK;
        }
        return opts;
    }

    function openRawConnection(cfg) {
        return new Promise((resolve, reject) => {
            const client = new Client();
            let settled = false;
            const done = (err) => {
                if (settled) return;
                settled = true;
                if (err) {
                    try { client.end(); } catch (_) {}
                    reject(err);
                } else {
                    resolve(client);
                }
            };
            client.on('ready', () => done(null));
            client.on('error', (err) => done(err));
            client.on('close', () => {
                if (cfg.id && pool.get(cfg.id)?.client === client) {
                    pool.delete(cfg.id);
                }
            });
            try {
                client.connect(buildConnectOptions(cfg));
            } catch (err) {
                done(err);
            }
        });
    }

    async function ensureClient(cfg) {
        if (!cfg || !cfg.host) throw new Error('SSH host configuration is incomplete.');
        const key = cfg.id || `${cfg.username || 'root'}@${cfg.host}:${cfg.port || 22}`;
        const existing = pool.get(key);
        if (existing && existing.client && existing.client._sock && !existing.client._sock.destroyed) {
            return existing.client;
        }
        const client = await openRawConnection({ ...cfg, id: key });
        pool.set(key, { client, config: { ...cfg, id: key }, connectedAt: Date.now(), meta: existing?.meta || {} });
        return client;
    }

    async function execOnClient(client, command, { cwd = '', timeoutMs = 45000, signal = null } = {}) {
        const finalCmd = cwd
            ? `cd ${JSON.stringify(cwd)} && ${command}`
            : String(command || '');

        return new Promise((resolve) => {
            let stdout = '';
            let stderr = '';
            let finished = false;
            let activeStream = null;

            const finish = (resObj) => {
                if (finished) return;
                finished = true;
                clearTimeout(timer);
                if (signal && onAbort) {
                    try { signal.removeEventListener('abort', onAbort); } catch (_) {}
                }
                resolve(resObj);
            };

            const onAbort = () => {
                if (activeStream) {
                    try { activeStream.signal('KILL'); } catch (_) {}
                    try { activeStream.close(); } catch (_) {}
                }
                finish({ ok: false, cancelled: true, exitCode: -1, stdout, stderr, output: 'SSH command cancelled by user.' });
            };

            const timer = setTimeout(() => {
                if (activeStream) {
                    try { activeStream.close(); } catch (_) {}
                }
                finish({
                    ok: false,
                    exitCode: -1,
                    stdout,
                    stderr,
                    output: `SSH command timed out after ${Math.round(timeoutMs / 1000)}s.\n${(stdout + '\n' + stderr).trim()}`,
                });
            }, timeoutMs);

            if (signal) {
                if (signal.aborted) return onAbort();
                signal.addEventListener('abort', onAbort, { once: true });
            }

            client.exec(finalCmd, (err, stream) => {
                if (err) {
                    return finish({ ok: false, exitCode: -1, stdout: '', stderr: err.message, output: `SSH exec error: ${err.message}` });
                }
                activeStream = stream;
                stream.on('data', (chunk) => {
                    if (stdout.length < 180000) stdout += chunk.toString('utf8');
                });
                stream.stderr.on('data', (chunk) => {
                    if (stderr.length < 100000) stderr += chunk.toString('utf8');
                });
                stream.on('close', (code) => {
                    const combined = [stdout.trim(), stderr.trim() ? `[stderr]\n${stderr.trim()}` : ''].filter(Boolean).join('\n');
                    finish({
                        ok: code === 0,
                        exitCode: code ?? 0,
                        stdout: stdout.trim(),
                        stderr: stderr.trim(),
                        output: combined || `(Command exited with code ${code ?? 0})`,
                    });
                });
            });
        });
    }

    async function connectHost(cfg) {
        const key = cfg.id || `${cfg.username || 'root'}@${cfg.host}:${cfg.port || 22}`;
        const prev = pool.get(key);
        if (prev && prev.client) {
            try { prev.client.end(); } catch (_) {}
            pool.delete(key);
        }
        const client = await ensureClient({ ...cfg, id: key });
        const probeCmd = [
            'echo "HOST=$(hostname 2>/dev/null)"',
            'echo "OS=$(uname -srm 2>/dev/null)"',
            'echo "PWD=$(pwd 2>/dev/null)"',
            'echo "DOCKER=$(command -v docker >/dev/null 2>&1 && docker --version 2>/dev/null || echo none)"',
            'echo "WINGS=$(command -v wings >/dev/null 2>&1 && wings --version 2>/dev/null | head -n 1 || echo none)"',
            'echo "PTERO_PANEL=$([ -d /var/www/pterodactyl ] && echo yes || echo no)"',
        ].join('; ');
        const probe = await execOnClient(client, probeCmd, { timeoutMs: 12000 });
        const kv = {};
        for (const ln of String(probe.stdout || '').split(/\r?\n/)) {
            const idx = ln.indexOf('=');
            if (idx > 0) kv[ln.slice(0, idx).trim()] = ln.slice(idx + 1).trim();
        }
        const meta = {
            hostname: kv.HOST || cfg.host,
            os: kv.OS || 'Linux',
            cwd: kv.PWD || '/root',
            docker: kv.DOCKER && kv.DOCKER !== 'none' ? kv.DOCKER : '',
            wings: kv.WINGS && kv.WINGS !== 'none' ? kv.WINGS : '',
            hasPterodactylPanel: kv.PTERO_PANEL === 'yes',
        };
        const entry = pool.get(key);
        if (entry) entry.meta = meta;
        return { ok: true, id: key, meta };
    }

    function disconnectHost(hostId) {
        const entry = pool.get(hostId);
        if (entry && entry.client) {
            try { entry.client.end(); } catch (_) {}
        }
        pool.delete(hostId);
        return true;
    }

    function getConnectedIds() {
        const out = [];
        for (const [id, entry] of pool.entries()) {
            if (entry && entry.client && entry.client._sock && !entry.client._sock.destroyed) {
                out.push(id);
            } else {
                pool.delete(id);
            }
        }
        return out;
    }

    function getHostMeta(hostId) {
        return pool.get(hostId)?.meta || null;
    }

    async function execCommand(cfg, command, opts = {}) {
        if (opts && opts.enforceCriticalGuardrail && !opts.approvedCritical) {
            const crit = isCriticalAction('ssh_exec', { command });
            if (crit.critical) {
                return { ok: false, cancelled: true, requires_approval: true, approval: crit, output: `Critical approval required: ${crit.what}` };
            }
        }
        const client = await ensureClient(cfg);
        return await execOnClient(client, command, opts);
    }

    async function inspectVps(cfg) {
        const script = [
            'echo "=== SYSTEM ==="',
            'hostname; uname -a; uptime',
            'echo "=== MEMORY & DISK ==="',
            'free -h 2>/dev/null || true; df -h / 2>/dev/null || true',
            'echo "=== DOCKER ==="',
            'if command -v docker >/dev/null 2>&1; then docker --version; docker ps -a --format "table {{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Ports}}" 2>/dev/null | head -n 30; else echo "Docker not installed"; fi',
            'echo "=== PTERODACTYL ==="',
            'if command -v wings >/dev/null 2>&1; then wings --version 2>/dev/null | head -n 1; systemctl is-active wings 2>/dev/null || true; else echo "Wings not installed"; fi',
            'if [ -d /var/www/pterodactyl ]; then echo "Panel dir: /var/www/pterodactyl (present)"; else echo "Panel dir: not found"; fi',
            'echo "=== SERVICES ==="',
            'for svc in docker wings nginx apache2 mariadb mysql redis-server pteroq; do st=$(systemctl is-active "$svc" 2>/dev/null); [ -n "$st" ] && [ "$st" != "inactive" ] && echo "$svc: $st"; done',
        ].join('\n');
        return await execCommand(cfg, script, { timeoutMs: 20000 });
    }

    function getSftp(client) {
        return new Promise((resolve, reject) => {
            client.sftp((err, sftp) => (err ? reject(err) : resolve(sftp)));
        });
    }

    async function sftpListDir(cfg, remotePath = '.') {
        const client = await ensureClient(cfg);
        const sftp = await getSftp(client);
        return new Promise((resolve) => {
            sftp.readdir(remotePath || '.', (err, list) => {
                try { sftp.end(); } catch (_) {}
                if (err) return resolve({ ok: false, output: `SFTP list error: ${err.message}` });
                const sorted = (list || [])
                    .sort((a, b) => {
                        const ad = a.longname?.startsWith('d') ? 0 : 1;
                        const bd = b.longname?.startsWith('d') ? 0 : 1;
                        return ad - bd || a.filename.localeCompare(b.filename);
                    })
                    .slice(0, 120)
                    .map(item => `${item.longname?.startsWith('d') ? '[DIR] ' : '      '}${item.filename} (${item.attrs?.size ?? 0} B)`);
                resolve({ ok: true, output: `Remote directory ${remotePath}:\n${sorted.join('\n') || '(empty)'}` });
            });
        });
    }

    async function sftpReadFile(cfg, remotePath) {
        const client = await ensureClient(cfg);
        const sftp = await getSftp(client);
        return new Promise((resolve) => {
            sftp.readFile(remotePath, 'utf8', (err, data) => {
                try { sftp.end(); } catch (_) {}
                if (err) return resolve({ ok: false, output: `SFTP read error: ${err.message}` });
                const text = String(data || '');
                resolve({ ok: true, output: text.slice(0, 48000) });
            });
        });
    }

    async function sftpWriteFile(cfg, remotePath, content, opts = {}) {
        if (opts && opts.enforceCriticalGuardrail && !opts.approvedCritical) {
            const crit = isCriticalAction('ssh_write_file', { path: remotePath });
            if (crit.critical) {
                return { ok: false, cancelled: true, requires_approval: true, approval: crit, output: `Critical approval required: ${crit.what}` };
            }
        }
        const client = await ensureClient(cfg);
        const sftp = await getSftp(client);
        return new Promise((resolve) => {
            sftp.writeFile(remotePath, String(content ?? ''), 'utf8', (err) => {
                try { sftp.end(); } catch (_) {}
                if (err) return resolve({ ok: false, output: `SFTP write error: ${err.message}` });
                resolve({ ok: true, output: `Wrote ${Buffer.byteLength(String(content ?? ''), 'utf8')} bytes to ${remotePath}` });
            });
        });
    }

    return {
        getDefaultSshConfigPath,
        parseSshConfigFile,
        parseSshTarget,
        connectHost,
        disconnectHost,
        getConnectedIds,
        getHostMeta,
        execCommand,
        inspectVps,
        sftpListDir,
        sftpReadFile,
        sftpWriteFile,
    };
}

module.exports = {
    createSshManager,
    getDefaultSshConfigPath,
    parseSshConfigFile,
    parseSshTarget,
};
