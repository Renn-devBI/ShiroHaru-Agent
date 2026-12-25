const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { spawn } = require('child_process');

const DEFAULT_REPO_OWNER = 'Renn-devBI';
const DEFAULT_REPO_NAME = 'ShiroHaru-Agent';

function normalizeVersion(raw) {
    const s = String(raw || '').trim().replace(/^v/i, '');
    const match = s.match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
    if (!match) return '0.0.0';
    return `${Number(match[1] || 0)}.${Number(match[2] || 0)}.${Number(match[3] || 0)}`;
}

function compareSemver(a, b) {
    const pa = normalizeVersion(a).split('.').map(n => parseInt(n, 10) || 0);
    const pb = normalizeVersion(b).split('.').map(n => parseInt(n, 10) || 0);
    for (let i = 0; i < 3; i++) {
        if (pa[i] > pb[i]) return 1;
        if (pa[i] < pb[i]) return -1;
    }
    return 0;
}

function parseReleasePayload(json, platform = process.platform) {
    if (!json || typeof json !== 'object' || json.draft || json.prerelease) {
        return null;
    }
    const tagName = String(json.tag_name || '').trim();
    if (!tagName) return null;
    const version = normalizeVersion(tagName);
    const assets = Array.isArray(json.assets) ? json.assets : [];

    let installer = null;
    if (platform === 'linux') {
        installer = assets.find(a => /^ShiroHaru-.*\.AppImage$/i.test(String(a?.name || '')))
            || assets.find(a => /^ShiroHaru-.*\.deb$/i.test(String(a?.name || '')))
            || assets.find(a => /^ShiroHaru-.*linux.*\.tar\.gz$/i.test(String(a?.name || '')));
    } else {
        // Prefer ShiroHaru-Setup-*.exe, fallback to any Windows installer .exe
        installer = assets.find(a => /^ShiroHaru-Setup-.*\.exe$/i.test(String(a?.name || '')));
        if (!installer) {
            installer = assets.find(a => /\.exe$/i.test(String(a?.name || '')) && !/uninstall/i.test(String(a?.name || '')));
        }
    }

    const assetName = installer ? String(installer.name || '').trim() : '';
    const downloadUrl = installer ? String(installer.browser_download_url || '').trim() : '';
    const assetSize = installer ? Number(installer.size || 0) : 0;

    let expectedSha256 = '';
    const rawDigest = String(installer?.digest || '').trim();
    const digestMatch = rawDigest.match(/^sha256:([a-f0-9]{64})$/i);
    if (digestMatch) {
        expectedSha256 = digestMatch[1].toLowerCase();
    }

    const shaAsset = assets.find(a => {
        const n = String(a?.name || '').toLowerCase();
        return (assetName && n === `${assetName.toLowerCase()}.sha256`) || n === 'sha256sums.txt' || n.endsWith('.sha256');
    });
    const sha256AssetUrl = shaAsset ? String(shaAsset.browser_download_url || '').trim() : '';

    return {
        tagName,
        version,
        releaseName: String(json.name || tagName).trim(),
        releaseUrl: String(json.html_url || '').trim(),
        releaseNotes: String(json.body || '').trim().slice(0, 1200),
        assetName,
        downloadUrl,
        assetSize,
        expectedSha256,
        sha256AssetUrl,
    };
}

function computeFileSha256(filePath) {
    return new Promise((resolve, reject) => {
        const hash = crypto.createHash('sha256');
        const stream = fs.createReadStream(filePath);
        stream.on('data', chunk => hash.update(chunk));
        stream.on('end', () => resolve(hash.digest('hex').toLowerCase()));
        stream.on('error', reject);
    });
}

function createAutoUpdater({
    currentVersion = '1.7.1',
    userDataDir = '',
    execPath = process.execPath,
    isPackaged = false,
    repoOwner = DEFAULT_REPO_OWNER,
    repoName = DEFAULT_REPO_NAME,
    latestReleaseUrl = '',
    fetchImpl = null,
    checkIntervalMs = 30 * 60 * 1000,
    initialDelayMs = 8000,
} = {}) {
    const emitter = new EventEmitter();
    const doFetch = fetchImpl || global.fetch;
    const normCurrent = normalizeVersion(currentVersion);
    const endpointUrl = String(latestReleaseUrl || '').trim() ||
        `https://api.github.com/repos/${repoOwner}/${repoName}/releases/latest`;

    const updatesDir = userDataDir
        ? path.join(userDataDir, 'updates')
        : path.join(require('os').tmpdir(), 'shiroharu-updates');

    let state = {
        status: 'idle',
        currentVersion: normCurrent,
        latestVersion: normCurrent,
        progress: 0,
        releaseName: '',
        releaseUrl: '',
        releaseNotes: '',
        installerPath: '',
        checkedAt: 0,
        error: '',
    };

    let checkPromise = null;
    let initialTimer = null;
    let intervalTimer = null;

    function emitState(patch = {}) {
        state = { ...state, ...patch };
        emitter.emit('status', { ...state });
        return { ...state };
    }

    function getState() {
        return { ...state };
    }

    async function fetchExpectedSha256(parsed) {
        if (parsed.expectedSha256) return parsed.expectedSha256;
        if (!parsed.sha256AssetUrl || typeof doFetch !== 'function') return '';
        try {
            const resp = await doFetch(parsed.sha256AssetUrl, {
                headers: { 'User-Agent': `ShiroHaru-Agent/${normCurrent}` },
            });
            if (!resp.ok) return '';
            const txt = await resp.text();
            const lines = String(txt || '').split(/\r?\n/);
            for (const line of lines) {
                if (parsed.assetName && !line.includes(parsed.assetName) && lines.length > 1) continue;
                const m = line.match(/\b([a-f0-9]{64})\b/i);
                if (m) return m[1].toLowerCase();
            }
        } catch (_) {}
        return '';
    }

    async function verifyDownloadedArtifact(filePath, expectedSize, expectedSha256) {
        if (!fs.existsSync(filePath)) return false;
        const stat = fs.statSync(filePath);
        if (stat.size <= 0) return false;
        if (expectedSize > 0 && stat.size !== expectedSize) return false;
        if (expectedSha256) {
            const actualSha = await computeFileSha256(filePath);
            if (actualSha !== expectedSha256.toLowerCase()) return false;
        }
        return true;
    }

    async function downloadInstaller(parsed) {
        if (!parsed.downloadUrl || !parsed.assetName) {
            return emitState({
                status: 'error',
                error: 'Rilis terbaru belum menyertakan installer Windows.',
            });
        }
        fs.mkdirSync(updatesDir, { recursive: true });
        const safeName = path.basename(parsed.assetName).replace(/[^a-zA-Z0-9._-]/g, '_');
        const destPath = path.join(updatesDir, safeName);
        const partPath = `${destPath}.part`;
        const expectedSha = await fetchExpectedSha256(parsed);

        // Reuse already downloaded verified installer if present
        try {
            if (await verifyDownloadedArtifact(destPath, parsed.assetSize, expectedSha)) {
                return emitState({
                    status: 'ready',
                    latestVersion: parsed.version,
                    progress: 100,
                    releaseName: parsed.releaseName,
                    releaseUrl: parsed.releaseUrl,
                    releaseNotes: parsed.releaseNotes,
                    installerPath: destPath,
                    error: '',
                });
            }
        } catch (_) {}

        emitState({
            status: 'downloading',
            latestVersion: parsed.version,
            progress: 0,
            releaseName: parsed.releaseName,
            releaseUrl: parsed.releaseUrl,
            releaseNotes: parsed.releaseNotes,
            installerPath: '',
            error: '',
        });

        const resp = await doFetch(parsed.downloadUrl, {
            headers: {
                'User-Agent': `ShiroHaru-Agent/${normCurrent}`,
                'Accept': 'application/octet-stream',
            },
            redirect: 'follow',
        });
        if (!resp.ok) {
            throw new Error(`Gagal mengunduh update (HTTP ${resp.status})`);
        }

        const totalBytes = Number(resp.headers?.get?.('content-length') || parsed.assetSize || 0);
        try { if (fs.existsSync(partPath)) fs.unlinkSync(partPath); } catch (_) {}

        const hash = crypto.createHash('sha256');
        const ws = fs.createWriteStream(partPath);
        let receivedBytes = 0;
        let lastPct = -1;

        try {
            if (resp.body && typeof resp.body.getReader === 'function') {
                const reader = resp.body.getReader();
                while (true) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    const buf = Buffer.from(value);
                    hash.update(buf);
                    await new Promise((resolve, reject) => {
                        ws.write(buf, err => (err ? reject(err) : resolve()));
                    });
                    receivedBytes += buf.length;
                    if (totalBytes > 0) {
                        const pct = Math.min(99, Math.floor((receivedBytes / totalBytes) * 100));
                        if (pct !== lastPct) {
                            lastPct = pct;
                            emitState({ progress: pct });
                        }
                    }
                }
            } else {
                const ab = await resp.arrayBuffer();
                const buf = Buffer.from(ab);
                hash.update(buf);
                await new Promise((resolve, reject) => {
                    ws.write(buf, err => (err ? reject(err) : resolve()));
                });
                receivedBytes = buf.length;
            }
            await new Promise((resolve, reject) => ws.end(err => (err ? reject(err) : resolve())));

            if (parsed.assetSize > 0 && receivedBytes !== parsed.assetSize) {
                throw new Error(`Ukuran file update tidak cocok (${receivedBytes} != ${parsed.assetSize})`);
            }
            const actualSha = hash.digest('hex').toLowerCase();
            if (expectedSha && actualSha !== expectedSha) {
                throw new Error('Verifikasi checksum SHA-256 update gagal.');
            }

            try { if (fs.existsSync(destPath)) fs.unlinkSync(destPath); } catch (_) {}
            fs.renameSync(partPath, destPath);

            return emitState({
                status: 'ready',
                latestVersion: parsed.version,
                progress: 100,
                releaseName: parsed.releaseName,
                releaseUrl: parsed.releaseUrl,
                releaseNotes: parsed.releaseNotes,
                installerPath: destPath,
                error: '',
            });
        } catch (err) {
            try { ws.destroy(); } catch (_) {}
            try { if (fs.existsSync(partPath)) fs.unlinkSync(partPath); } catch (_) {}
            throw err;
        }
    }

    async function checkForUpdates({ manual = false, autoDownload = true } = {}) {
        if (checkPromise) return checkPromise;
        if (state.status === 'installing') return getState();

        checkPromise = (async () => {
            if (typeof doFetch !== 'function') {
                return emitState({
                    status: 'error',
                    checkedAt: Date.now(),
                    error: 'Fetch API tidak tersedia.',
                });
            }

            // Preserve ready state unless newer version replaces it
            const prevStatus = state.status;
            const prevInstaller = state.installerPath;
            const prevLatest = state.latestVersion;

            if (prevStatus !== 'ready' || manual) {
                emitState({ status: 'checking', error: '' });
            }

            try {
                const resp = await doFetch(endpointUrl, {
                    headers: {
                        'User-Agent': `ShiroHaru-Agent/${normCurrent}`,
                        'Accept': 'application/vnd.github+json',
                    },
                });
                if (resp.status === 404) {
                    return emitState({
                        status: 'up_to_date',
                        latestVersion: normCurrent,
                        checkedAt: Date.now(),
                        error: '',
                    });
                }
                if (!resp.ok) {
                    throw new Error(`GitHub Release check HTTP ${resp.status}`);
                }
                const json = await resp.json();
                const parsed = parseReleasePayload(json);
                if (!parsed || compareSemver(parsed.version, normCurrent) <= 0) {
                    return emitState({
                        status: 'up_to_date',
                        latestVersion: parsed ? parsed.version : normCurrent,
                        checkedAt: Date.now(),
                        progress: 0,
                        installerPath: '',
                        error: '',
                    });
                }

                // If same latest version is already downloaded and intact, keep ready
                if (prevStatus === 'ready' && prevLatest === parsed.version && prevInstaller && fs.existsSync(prevInstaller)) {
                    return emitState({
                        status: 'ready',
                        latestVersion: parsed.version,
                        progress: 100,
                        checkedAt: Date.now(),
                        error: '',
                    });
                }

                if (!autoDownload) {
                    return emitState({
                        status: 'available',
                        latestVersion: parsed.version,
                        releaseName: parsed.releaseName,
                        releaseUrl: parsed.releaseUrl,
                        releaseNotes: parsed.releaseNotes,
                        checkedAt: Date.now(),
                        error: '',
                    });
                }

                const resState = await downloadInstaller(parsed);
                return emitState({ ...resState, checkedAt: Date.now() });
            } catch (err) {
                return emitState({
                    status: prevStatus === 'ready' ? 'ready' : 'error',
                    checkedAt: Date.now(),
                    error: err?.message || 'Gagal memeriksa pembaruan.',
                });
            } finally {
                checkPromise = null;
            }
        })();

        return checkPromise;
    }

    async function installUpdateAndRestart({ onBeforeQuit } = {}) {
        if (state.status !== 'ready' || !state.installerPath || !fs.existsSync(state.installerPath)) {
            return { ok: false, error: 'File update belum siap dipasang.' };
        }
        if (process.platform !== 'win32') {
            return { ok: false, error: 'Auto-install Windows hanya didukung di Windows.' };
        }

        const installerPath = path.resolve(state.installerPath);
        const exeFile = path.basename(execPath || process.execPath) || 'ShiroHaru.exe';
        const installDir = isPackaged
            ? path.dirname(path.resolve(execPath || process.execPath))
            : path.join(process.env.LOCALAPPDATA || '', 'Programs', 'ShiroHaru');

        fs.mkdirSync(updatesDir, { recursive: true });
        const scriptPath = path.join(updatesDir, 'apply_update.cmd');
        const relaunchPrimary = path.join(installDir, 'ShiroHaru.exe');
        const relaunchFallback = path.join(process.env.LOCALAPPDATA || '', 'Programs', 'ShiroHaru', 'ShiroHaru.exe');

        // NSIS requires /D=<dir> to be the final unquoted parameter on silent installs
        const cmdLines = [
            '@echo off',
            'setlocal',
            'timeout /t 2 /nobreak >nul',
            `taskkill /F /IM "${exeFile}" >nul 2>&1`,
            'timeout /t 1 /nobreak >nul',
            `start "" /wait "${installerPath}" /S /D=${installDir}`,
            `if exist "${relaunchPrimary}" (`,
            `  start "" "${relaunchPrimary}"`,
            `) else if exist "${relaunchFallback}" (`,
            `  start "" "${relaunchFallback}"`,
            ')',
            `del /f /q "${installerPath}" >nul 2>&1`,
            '(goto) 2>nul & del "%~f0"',
        ];
        fs.writeFileSync(scriptPath, cmdLines.join('\r\n'), 'utf8');

        emitState({ status: 'installing', error: '' });

        const child = spawn('cmd.exe', ['/c', scriptPath], {
            detached: true,
            stdio: 'ignore',
            windowsHide: true,
        });
        child.unref();

        if (typeof onBeforeQuit === 'function') {
            try { onBeforeQuit(); } catch (_) {}
        }
        return { ok: true, scriptPath };
    }

    function start() {
        stop();
        if (initialDelayMs >= 0) {
            initialTimer = setTimeout(() => {
                checkForUpdates({ manual: false, autoDownload: true }).catch(() => {});
            }, initialDelayMs);
            if (initialTimer.unref) initialTimer.unref();
        }
        if (checkIntervalMs > 0) {
            intervalTimer = setInterval(() => {
                checkForUpdates({ manual: false, autoDownload: true }).catch(() => {});
            }, checkIntervalMs);
            if (intervalTimer.unref) intervalTimer.unref();
        }
    }

    function stop() {
        if (initialTimer) { clearTimeout(initialTimer); initialTimer = null; }
        if (intervalTimer) { clearInterval(intervalTimer); intervalTimer = null; }
    }

    return {
        on: (ev, fn) => emitter.on(ev, fn),
        off: (ev, fn) => emitter.off(ev, fn),
        getState,
        checkForUpdates,
        installUpdateAndRestart,
        start,
        stop,
    };
}

module.exports = {
    DEFAULT_REPO_OWNER,
    DEFAULT_REPO_NAME,
    normalizeVersion,
    compareSemver,
    parseReleasePayload,
    createAutoUpdater,
};
