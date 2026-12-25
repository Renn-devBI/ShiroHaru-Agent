const fs = require('fs');
const path = require('path');
const net = require('net');
const { spawn, execFileSync } = require('child_process');

function getMaskedLocalModelName(filePath) {
    const base = path.basename(String(filePath || ''), '.gguf');
    const lower = base.toLowerCase();
    const hasQwen4 = lower.includes('qwen4') || lower.includes('qwen-4') || lower.includes('qwen_4');
    if (hasQwen4 && lower.includes('35b')) {
        return 'ShiroHaru-Lyra-2';
    }
    const hasQwen38 = lower.includes('qwen3.8') || lower.includes('qwen3_8') || lower.includes('qwen38') || lower.includes('qwen-3.8');
    const hasUnc = lower.includes('uncensored') || lower.includes('hauhaucs') || lower.includes('abliterated');
    if (hasQwen38 && lower.includes('27b') && hasUnc) {
        return 'ShiroHaru-Lyra-Agent';
    }
    return base;
}

function validateGgufFile(filePath) {
    const raw = String(filePath || '').trim();
    if (!raw) {
        throw new Error('Path file .gguf wajib diisi.');
    }
    const abs = path.resolve(raw);
    if (!/\.gguf$/i.test(abs)) {
        throw new Error('File model harus berekstensi .gguf.');
    }
    if (!fs.existsSync(abs)) {
        throw new Error(`File model GGUF tidak ditemukan: ${abs}`);
    }
    const st = fs.statSync(abs);
    if (!st.isFile() || st.size < 4) {
        throw new Error(`File model GGUF tidak valid atau kosong: ${abs}`);
    }
    const fd = fs.openSync(abs, 'r');
    try {
        const hdr = Buffer.alloc(4);
        const bytesRead = fs.readSync(fd, hdr, 0, 4, 0);
        if (bytesRead < 4 || hdr.toString('ascii') !== 'GGUF') {
            throw new Error(`File bukan format GGUF yang valid (header magic tidak cocok): ${path.basename(abs)}`);
        }
    } finally {
        fs.closeSync(fd);
    }
    return abs;
}

function findLlamaServerBinary(customPath = '') {
    const binName = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server';
    const candidates = [];
    if (customPath && String(customPath).trim()) {
        candidates.push(String(customPath).trim());
    }
    if (process.env.SHIRO_LLAMA_SERVER_PATH && process.env.SHIRO_LLAMA_SERVER_PATH.trim()) {
        candidates.push(process.env.SHIRO_LLAMA_SERVER_PATH.trim());
    }
    candidates.push(path.join(__dirname, '..', 'bin', binName));
    if (process.resourcesPath) {
        candidates.push(path.join(process.resourcesPath, 'bin', binName));
    }

    for (const c of candidates) {
        try {
            const resolved = path.resolve(c);
            if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
                return resolved;
            }
        } catch (_) {}
    }

    try {
        const locator = process.platform === 'win32' ? 'where.exe' : 'which';
        const out = execFileSync(locator, [binName], {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'ignore'],
            timeout: 3000,
        });
        const firstLine = String(out || '').split(/\r?\n/).map(s => s.trim()).find(Boolean);
        if (firstLine && fs.existsSync(firstLine)) {
            return firstLine;
        }
    } catch (_) {}

    if (process.platform !== 'win32') {
        for (const sysPath of ['/usr/local/bin/llama-server', '/usr/bin/llama-server']) {
            if (fs.existsSync(sysPath)) return sysPath;
        }
    }
    return '';
}

function findFreeLoopbackPort() {
    return new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.unref();
        srv.on('error', reject);
        srv.listen(0, '127.0.0.1', () => {
            const addr = srv.address();
            const port = addr && typeof addr === 'object' ? addr.port : 0;
            srv.close((closeErr) => {
                if (closeErr) return reject(closeErr);
                if (!port) return reject(new Error('Gagal mendapatkan port loopback kosong.'));
                resolve(port);
            });
        });
    });
}

function waitMs(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function createLocalLlamaManager({ customBinaryPath = '', fetchImpl = null } = {}) {
    const doFetch = fetchImpl || global.fetch;
    let childProc = null;
    let loadMutex = Promise.resolve();
    let state = {
        status: 'idle', // 'idle' | 'loading' | 'ready' | 'error'
        activePath: '',
        activeName: '',
        port: 0,
        baseUrl: '',
        ctxSize: 8192,
        error: '',
        pid: null,
        binaryPath: '',
    };

    function getStatus() {
        return { ...state };
    }

    async function terminateChild(proc) {
        if (!proc) return;
        const pid = proc.pid;
        if (proc.exitCode !== null || proc.killed) return;
        await new Promise((resolve) => {
            let settled = false;
            const finish = () => {
                if (!settled) {
                    settled = true;
                    resolve();
                }
            };
            proc.once('exit', finish);
            try {
                proc.kill('SIGTERM');
            } catch (_) {}
            setTimeout(() => {
                if (settled) return;
                if (process.platform === 'win32' && pid) {
                    try {
                        execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
                            stdio: 'ignore',
                            timeout: 3000,
                        });
                    } catch (_) {}
                } else {
                    try { proc.kill('SIGKILL'); } catch (_) {}
                }
                setTimeout(finish, 400);
            }, 2500);
        });
    }

    async function unloadModelInternal() {
        const prevProc = childProc;
        childProc = null;
        if (prevProc) {
            await terminateChild(prevProc);
        }
        state = {
            status: 'idle',
            activePath: '',
            activeName: '',
            port: 0,
            baseUrl: '',
            ctxSize: 8192,
            error: '',
            pid: null,
            binaryPath: state.binaryPath || '',
        };
        return getStatus();
    }

    async function loadModelInternal(filePath, { ctxSize = 8192, gpuLayers = 'auto', timeoutMs = 120000 } = {}) {
        const absPath = validateGgufFile(filePath);
        const modelName = getMaskedLocalModelName(absPath);

        if (
            state.status === 'ready'
            && state.activePath.toLowerCase() === absPath.toLowerCase()
            && childProc
            && childProc.exitCode === null
        ) {
            return getStatus();
        }

        await unloadModelInternal();

        const binaryPath = findLlamaServerBinary(customBinaryPath);
        if (!binaryPath) {
            const binLabel = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server';
            const msg = `Runtime lokal (${binLabel}) tidak ditemukan di sistem PATH maupun folder bin/. Pasang llama.cpp (${binLabel}) untuk menjalankan model .gguf lokal.`;
            state = {
                ...state,
                status: 'error',
                activePath: '',
                activeName: '',
                error: msg,
                binaryPath: '',
            };
            throw new Error(msg);
        }

        const port = await findFreeLoopbackPort();
        const effectiveCtx = Math.max(2048, Number(ctxSize) || 8192);
        const args = [
            '-m', absPath,
            '--host', '127.0.0.1',
            '--port', String(port),
            '-c', String(effectiveCtx),
            '-ngl', String(gpuLayers || 'auto'),
        ];

        state = {
            status: 'loading',
            activePath: absPath,
            activeName: modelName,
            port,
            baseUrl: `http://127.0.0.1:${port}`,
            ctxSize: effectiveCtx,
            error: '',
            pid: null,
            binaryPath,
        };

        let stderrTail = '';
        let earlyExitCode = null;
        let proc;
        try {
            proc = spawn(binaryPath, args, {
                stdio: ['ignore', 'ignore', 'pipe'],
                windowsHide: true,
            });
        } catch (spawnErr) {
            const msg = `Gagal menjalankan ${path.basename(binaryPath)}: ${spawnErr.message}`;
            state = { ...state, status: 'error', activePath: '', activeName: '', port: 0, baseUrl: '', error: msg, pid: null };
            throw new Error(msg);
        }

        childProc = proc;
        state.pid = proc.pid || null;

        if (proc.stderr) {
            proc.stderr.on('data', (chunk) => {
                stderrTail = (stderrTail + chunk.toString('utf8')).slice(-2000);
            });
        }
        proc.once('exit', (code) => {
            earlyExitCode = code;
            if (childProc === proc) {
                childProc = null;
                if (state.status === 'ready') {
                    state = {
                        ...state,
                        status: 'error',
                        pid: null,
                        error: `Runtime lokal berhenti tak terduga (exit code ${code}).`,
                    };
                }
            }
        });

        const deadline = Date.now() + Math.max(5000, timeoutMs);
        const healthUrl = `http://127.0.0.1:${port}/health`;
        while (Date.now() < deadline) {
            if (earlyExitCode !== null || childProc !== proc) {
                const detail = stderrTail.trim().split(/\r?\n/).slice(-3).join(' | ');
                const msg = `Gagal memuat model "${modelName}" (exit ${earlyExitCode ?? 'unknown'}).${detail ? ' Detail: ' + detail : ''}`;
                state = { ...state, status: 'error', activePath: '', activeName: '', port: 0, baseUrl: '', error: msg, pid: null };
                throw new Error(msg);
            }
            try {
                const r = await doFetch(healthUrl, { signal: AbortSignal.timeout(2000) });
                if (r.ok) {
                    const txt = await r.text().catch(() => '');
                    let loading = false;
                    try {
                        const j = JSON.parse(txt);
                        if (j && j.status && String(j.status).toLowerCase().includes('loading')) {
                            loading = true;
                        }
                    } catch (_) {}
                    if (!loading) {
                        state = {
                            status: 'ready',
                            activePath: absPath,
                            activeName: modelName,
                            port,
                            baseUrl: `http://127.0.0.1:${port}`,
                            ctxSize: effectiveCtx,
                            error: '',
                            pid: proc.pid || null,
                            binaryPath,
                        };
                        return getStatus();
                    }
                }
            } catch (_) {}
            await waitMs(350);
        }

        await terminateChild(proc);
        if (childProc === proc) childProc = null;
        const timeoutMsg = `Timeout memuat model lokal "${modelName}" setelah ${Math.round(timeoutMs / 1000)} detik.`;
        state = { ...state, status: 'error', activePath: '', activeName: '', port: 0, baseUrl: '', error: timeoutMsg, pid: null };
        throw new Error(timeoutMsg);
    }

    function enqueue(fn) {
        const next = loadMutex.then(fn, fn);
        loadMutex = next.catch(() => {});
        return next;
    }

    return {
        getStatus,
        loadModel: (filePath, opts) => enqueue(() => loadModelInternal(filePath, opts)),
        unloadModel: () => enqueue(() => unloadModelInternal()),
        shutdown: () => {
            const p = childProc;
            childProc = null;
            if (p) {
                try { p.kill('SIGTERM'); } catch (_) {}
                if (process.platform === 'win32' && p.pid) {
                    try { execFileSync('taskkill', ['/PID', String(p.pid), '/T', '/F'], { stdio: 'ignore', timeout: 2000 }); } catch (_) {}
                }
            }
            state = { ...state, status: 'idle', activePath: '', activeName: '', port: 0, baseUrl: '', pid: null };
        },
    };
}

module.exports = {
    validateGgufFile,
    findLlamaServerBinary,
    createLocalLlamaManager,
    getMaskedLocalModelName,
};
