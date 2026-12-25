const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { resolveSafePath, isSystemProtectedDir } = require('./guardrails');
const { detectMimeFromBuffer, DANGEROUS_EXTS } = require('./storageManager');

const EXPECTED_TYPE_MAP = {
    mp3: ['audio/mpeg'],
    wav: ['audio/wav'],
    m4a: ['audio/mp4'],
    ogg: ['audio/ogg'],
    flac: ['audio/flac'],
    audio: ['audio/mpeg', 'audio/wav', 'audio/mp4', 'audio/ogg', 'audio/flac'],
    mp4: ['video/mp4'],
    webm: ['video/webm'],
    mkv: ['video/x-matroska'],
    video: ['video/mp4', 'video/webm', 'video/x-matroska'],
    png: ['image/png'],
    jpg: ['image/jpeg'],
    jpeg: ['image/jpeg'],
    webp: ['image/webp'],
    gif: ['image/gif'],
    image: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'],
    pdf: ['application/pdf'],
    zip: ['application/zip'],
    docx: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    xlsx: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
    pptx: ['application/vnd.openxmlformats-officedocument.presentationml.presentation'],
};

function sanitizeFilename(raw, fallback = 'download.bin') {
    const base = path.basename(String(raw || '').split('?')[0].split('#')[0] || '');
    const cleaned = base.replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').trim();
    return cleaned || fallback;
}

function uniqueNonOverwritingPath(dir, filename) {
    const ext = path.extname(filename);
    const stem = path.basename(filename, ext) || 'file';
    let candidate = path.join(dir, filename);
    let n = 1;
    while (fs.existsSync(candidate)) {
        candidate = path.join(dir, `${stem} (${n})${ext}`);
        n++;
    }
    return candidate;
}

function isDangerousDownloadName(filename) {
    const ext = path.extname(String(filename || '')).toLowerCase();
    return DANGEROUS_EXTS.has(ext);
}

function runWindowsDefenderScan(filePath) {
    return new Promise((resolve) => {
        if (process.platform !== 'win32') return resolve({ scanned: false, clean: true });
        const mpCmd = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Windows Defender', 'MpCmdRun.exe');
        if (!fs.existsSync(mpCmd)) return resolve({ scanned: false, clean: true });
        execFile(mpCmd, ['-Scan', '-ScanType', '3', '-File', filePath], { windowsHide: true, timeout: 20000 }, (err) => {
            if (!err) return resolve({ scanned: true, clean: true });
            if (err.code === 2) return resolve({ scanned: true, clean: false, threat: true });
            resolve({ scanned: false, clean: true });
        });
    });
}

function verifyDownloadedFile(filePath, expectedType = '') {
    if (!filePath || !fs.existsSync(filePath)) {
        return { ok: false, error: 'Downloaded file does not exist.' };
    }
    const st = fs.statSync(filePath);
    if (st.size < 16) {
        return { ok: false, error: `Downloaded file is too small (${st.size} bytes).` };
    }
    const fd = fs.openSync(filePath, 'r');
    const head = Buffer.alloc(Math.min(st.size, 65536));
    fs.readSync(fd, head, 0, head.length, 0);
    fs.closeSync(fd);

    const detected = detectMimeFromBuffer(head, path.basename(filePath));
    if (detected.kind === 'executable' || isDangerousDownloadName(path.basename(filePath))) {
        return {
            ok: false,
            blocked_executable: true,
            detected,
            error: `Blocked unsafe executable/script download (${detected.mime}).`,
        };
    }

    const expKey = String(expectedType || '').toLowerCase().replace(/^\./, '').trim();
    if (expKey && EXPECTED_TYPE_MAP[expKey]) {
        const allowedMimes = EXPECTED_TYPE_MAP[expKey];
        if (!allowedMimes.includes(detected.mime)) {
            return {
                ok: false,
                type_mismatch: true,
                detected,
                error: `Downloaded file type mismatch: expected ${expKey} (${allowedMimes.join('/')}), got ${detected.mime}.`,
            };
        }
    }

    return { ok: true, size: st.size, detected };
}

function createDownloadManager({ storageManager }) {
    const activeDownloads = new Map(); // id -> { id, sessionId, url, filename, received, total, status, path, expectedType }
    const pendingTaskDownloadDirs = new Map(); // sessionId -> { destDir, directToUserDir, expectedType, setAt }

    function setTaskDownloadTarget(sessionId, { destDir = '', expectedType = '', directToUserDir = false } = {}) {
        const sid = String(sessionId || 'default');
        let resolvedDir = '';
        if (destDir) {
            const safe = resolveSafePath(destDir, { allowFullFilesystem: true });
            if (!safe.ok) return { ok: false, error: safe.error };
            if (isSystemProtectedDir(safe.resolved)) {
                return { ok: false, error: `System directory "${safe.resolved}" requires explicit approval.` };
            }
            fs.mkdirSync(safe.resolved, { recursive: true });
            resolvedDir = safe.resolved;
        } else {
            resolvedDir = path.join(storageManager.roots.temp, sid.replace(/[^a-zA-Z0-9._-]/g, '_'), 'downloads');
            fs.mkdirSync(resolvedDir, { recursive: true });
        }
        const entry = {
            destDir: resolvedDir,
            directToUserDir: Boolean(directToUserDir && destDir),
            expectedType: String(expectedType || '').trim(),
            setAt: Date.now(),
        };
        pendingTaskDownloadDirs.set(sid, entry);
        return { ok: true, ...entry };
    }

    function getTaskDownloadTarget(sessionId) {
        const sid = String(sessionId || 'default');
        const existing = pendingTaskDownloadDirs.get(sid);
        if (existing) return existing;
        return setTaskDownloadTarget(sid, {});
    }

    function listDownloads(sessionId = null) {
        const all = Array.from(activeDownloads.values());
        return sessionId ? all.filter(d => d.sessionId === sessionId) : all;
    }

    function recordWebviewDownloadEvent(evt = {}) {
        const id = String(evt.id || `dl_${crypto.randomBytes(4).toString('hex')}`);
        const cur = activeDownloads.get(id) || { id, startedAt: Date.now() };
        const updated = { ...cur, ...evt, id, updatedAt: Date.now() };
        activeDownloads.set(id, updated);
        if (activeDownloads.size > 100) {
            const firstKey = activeDownloads.keys().next().value;
            activeDownloads.delete(firstKey);
        }
        return updated;
    }

    /**
     * Direct HTTP(S) download with routing, verification, and cleanup on abort (Phase 9.2, 9.6, 9.8).
     */
    async function downloadFile({
        url,
        destDir = '',
        expectedType = '',
        sessionId = 'default',
        taskId = '',
        signal = null,
        onProgress = null,
        scanWithDefender = false,
    } = {}) {
        const rawUrl = String(url || '').trim();
        let parsedUrl;
        try {
            parsedUrl = new URL(rawUrl);
            if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
                return { ok: false, error: 'Only http:// and https:// URLs are supported for download_file.' };
            }
        } catch (_) {
            return { ok: false, error: `Invalid URL: ${rawUrl}` };
        }

        const directToUserDir = Boolean(String(destDir || '').trim());
        const targetInfo = setTaskDownloadTarget(sessionId, { destDir, expectedType, directToUserDir });
        if (!targetInfo.ok) return { ok: false, error: targetInfo.error };

        const dlId = `dl_${crypto.randomBytes(5).toString('hex')}`;
        const ctrl = new AbortController();
        const timeoutTimer = setTimeout(() => ctrl.abort(new Error('Download timed out (300s)')), 300000);
        const onOuterAbort = () => ctrl.abort(new Error('Download cancelled by user'));
        if (signal) {
            if (signal.aborted) {
                clearTimeout(timeoutTimer);
                return { ok: false, cancelled: true, error: 'Download cancelled by user.' };
            }
            signal.addEventListener('abort', onOuterAbort, { once: true });
        }

        let partPath = '';
        let finalPath = '';
        try {
            const resp = await fetch(rawUrl, {
                redirect: 'follow',
                signal: ctrl.signal,
                headers: {
                    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36',
                },
            });
            if (!resp.ok) {
                return { ok: false, error: `HTTP ${resp.status} while downloading ${rawUrl}` };
            }

            let filename = '';
            const cd = resp.headers.get('content-disposition') || '';
            const cdMatch = cd.match(/filename\*?=(?:UTF-8''|")?([^";\r\n]+)/i);
            if (cdMatch && cdMatch[1]) {
                try { filename = decodeURIComponent(cdMatch[1].replace(/["']/g, '').trim()); } catch (_) { filename = cdMatch[1].trim(); }
            }
            if (!filename) {
                filename = sanitizeFilename(path.basename(parsedUrl.pathname) || '', '');
            }
            if (!filename) {
                const extGuess = expectedType ? `.${String(expectedType).replace(/^\./, '')}` : '.bin';
                filename = `download_${Date.now()}${extGuess}`;
            } else {
                filename = sanitizeFilename(filename);
            }

            if (isDangerousDownloadName(filename)) {
                return { ok: false, error: `Blocked unsafe file extension: "${filename}".` };
            }

            finalPath = uniqueNonOverwritingPath(targetInfo.destDir, filename);
            partPath = `${finalPath}.part`;

            const totalBytes = parseInt(resp.headers.get('content-length') || '0', 10) || 0;
            let receivedBytes = 0;

            recordWebviewDownloadEvent({
                id: dlId,
                sessionId,
                url: rawUrl,
                filename: path.basename(finalPath),
                received: 0,
                total: totalBytes,
                status: 'downloading',
                path: finalPath,
                expectedType,
            });

            const ws = fs.createWriteStream(partPath);
            const reader = resp.body?.getReader ? resp.body.getReader() : null;
            if (!reader) {
                const ab = await resp.arrayBuffer();
                const buf = Buffer.from(ab);
                receivedBytes = buf.length;
                fs.writeFileSync(partPath, buf);
                ws.close();
            } else {
                try {
                    while (true) {
                        const { done, value } = await reader.read();
                        if (done) break;
                        const chunk = Buffer.from(value);
                        receivedBytes += chunk.length;
                        ws.write(chunk);
                        recordWebviewDownloadEvent({ id: dlId, received: receivedBytes, total: totalBytes });
                        if (typeof onProgress === 'function') {
                            onProgress({ id: dlId, received: receivedBytes, total: totalBytes, filename: path.basename(finalPath) });
                        }
                    }
                } finally {
                    await new Promise(r => ws.end(r));
                }
            }

            fs.renameSync(partPath, finalPath);
            partPath = '';

            const verify = verifyDownloadedFile(finalPath, expectedType);
            if (!verify.ok) {
                try { fs.unlinkSync(finalPath); } catch (_) {}
                recordWebviewDownloadEvent({ id: dlId, status: 'blocked', error: verify.error });
                return { ok: false, error: verify.error };
            }

            if (scanWithDefender) {
                const scan = await runWindowsDefenderScan(finalPath);
                if (scan.scanned && !scan.clean) {
                    try { fs.unlinkSync(finalPath); } catch (_) {}
                    recordWebviewDownloadEvent({ id: dlId, status: 'blocked', error: 'Blocked by Windows Defender scan.' });
                    return { ok: false, error: 'Downloaded file was flagged by Windows Defender and deleted.' };
                }
            }

            // Phase 9.2 destination routing:
            // - User gave a directory -> keep direct file as project/reference (NO copy in Shiro storage)
            // - No directory given -> register temp download and create chat attachment via storageManager
            const attRes = storageManager.createAttachment({
                sessionId,
                taskId,
                sourcePath: finalPath,
                filename: path.basename(finalPath),
                referenceOnly: directToUserDir,
                retention: directToUserDir ? 'pinned' : 'session',
            });

            if (!directToUserDir && storageManager.isInsideManagedRoots(finalPath)) {
                storageManager.registerExisting(finalPath, 'ephemeral', sessionId, taskId, { bucket: 'temp' });
            }

            recordWebviewDownloadEvent({
                id: dlId,
                status: 'completed',
                received: verify.size,
                total: verify.size,
                path: finalPath,
            });

            return {
                ok: true,
                path: finalPath,
                direct_to_user_dir: directToUserDir,
                size: verify.size,
                mime: verify.detected.mime,
                kind: verify.detected.kind,
                attachments: attRes.ok ? [attRes.attachment] : [],
                output: directToUserDir
                    ? `Downloaded & verified "${path.basename(finalPath)}" (${verify.size} bytes, ${verify.detected.mime}) directly to ${finalPath} (no local copy created).`
                    : `Downloaded & verified "${path.basename(finalPath)}" (${verify.size} bytes, ${verify.detected.mime}) and attached to chat.`,
            };
        } catch (err) {
            if (partPath && fs.existsSync(partPath)) {
                try { fs.unlinkSync(partPath); } catch (_) {}
            }
            const isCancelled = Boolean(signal?.aborted || /cancelled|abort/i.test(String(err?.message || '')));
            recordWebviewDownloadEvent({ id: dlId, status: isCancelled ? 'cancelled' : 'failed', error: err.message });
            return {
                ok: false,
                cancelled: isCancelled,
                error: isCancelled ? 'Download cancelled and partial file removed.' : `Download failed: ${err.message}`,
            };
        } finally {
            clearTimeout(timeoutTimer);
            if (signal) {
                try { signal.removeEventListener('abort', onOuterAbort); } catch (_) {}
            }
        }
    }

    return {
        setTaskDownloadTarget,
        getTaskDownloadTarget,
        listDownloads,
        recordWebviewDownloadEvent,
        verifyDownloadedFile,
        isDangerousDownloadName,
        downloadFile,
    };
}

module.exports = {
    createDownloadManager,
    verifyDownloadedFile,
    isDangerousDownloadName,
};
