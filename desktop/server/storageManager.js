const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { isSubPath, realpathNearest, isSensitiveFilePath } = require('./guardrails');

const DEFAULT_SETTINGS = {
    auto_clean: true,
    grace_period_hours: 24,
    idle_timeout_min: 30,
    unreferenced_turns: 10,
    temp_quota_mb: 500,
    brain_quota_mb_per_session: 50,
    attachments_quota_mb: 2048,
    low_disk_threshold_gb: 5,
    sensitive_ttl_min: 10,
    max_size_audio_mb: 100,
    max_size_video_mb: 500,
    max_size_other_mb: 25,
};

const SAFE_INLINE_IMAGE_MIMES = new Set([
    'image/png',
    'image/jpeg',
    'image/webp',
    'image/gif',
]);

const DANGEROUS_EXTS = new Set([
    '.exe', '.msi', '.apk', '.scr', '.bat', '.cmd', '.ps1', '.vbs', '.js', '.jse', '.lnk', '.com', '.pif', '.hta', '.dll',
]);

function sanitizeSegment(raw, fallback = 'default') {
    const cleaned = String(raw || '').replace(/[^a-zA-Z0-9._-]/g, '_').replace(/_{2,}/g, '_').replace(/^[._]+|[._]+$/g, '');
    return cleaned || fallback;
}

/**
 * Magic-byte MIME detection (Phase 6.5 & 9.1). Never trusts extension blindly.
 */
function detectMimeFromBuffer(buf, fallbackFilename = '') {
    const ext = path.extname(String(fallbackFilename || '')).toLowerCase();
    if (Buffer.isBuffer(buf) && buf.length >= 4) {
        // PNG
        if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47) {
            return { mime: 'image/png', kind: 'image', safeInline: true };
        }
        // JPEG
        if (buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) {
            return { mime: 'image/jpeg', kind: 'image', safeInline: true };
        }
        // GIF
        if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) {
            return { mime: 'image/gif', kind: 'image', safeInline: true };
        }
        // WEBP (RIFF....WEBP)
        if (buf.length >= 12 && buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP') {
            return { mime: 'image/webp', kind: 'image', safeInline: true };
        }
        // WAV (RIFF....WAVE)
        if (buf.length >= 12 && buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WAVE') {
            return { mime: 'audio/wav', kind: 'audio', safeInline: true };
        }
        // PDF (%PDF)
        if (buf.slice(0, 4).toString('ascii') === '%PDF') {
            return { mime: 'application/pdf', kind: 'document', safeInline: false };
        }
        // MP3 (ID3 or MPEG frame sync)
        if (buf.slice(0, 3).toString('ascii') === 'ID3' || (buf[0] === 0xFF && (buf[1] & 0xE0) === 0xE0)) {
            return { mime: 'audio/mpeg', kind: 'audio', safeInline: true };
        }
        // FLAC (fLaC)
        if (buf.slice(0, 4).toString('ascii') === 'fLaC') {
            return { mime: 'audio/flac', kind: 'audio', safeInline: true };
        }
        // OGG (OggS)
        if (buf.slice(0, 4).toString('ascii') === 'OggS') {
            return { mime: 'audio/ogg', kind: 'audio', safeInline: true };
        }
        // MP4 / M4A (....ftyp)
        if (buf.length >= 12 && buf.slice(4, 8).toString('ascii') === 'ftyp') {
            const brand = buf.slice(8, 12).toString('ascii');
            if (brand.startsWith('M4A') || ext === '.m4a') {
                return { mime: 'audio/mp4', kind: 'audio', safeInline: true };
            }
            return { mime: 'video/mp4', kind: 'video', safeInline: true };
        }
        // WebM / MKV (EBML 0x1A45DFA3)
        if (buf[0] === 0x1A && buf[1] === 0x45 && buf[2] === 0xDF && buf[3] === 0xA3) {
            const isWebm = ext === '.webm' || buf.slice(0, 64).includes(Buffer.from('webm'));
            return { mime: isWebm ? 'video/webm' : 'video/x-matroska', kind: 'video', safeInline: isWebm };
        }
        // Windows PE Executable (MZ)
        if (buf[0] === 0x4D && buf[1] === 0x5A) {
            return { mime: 'application/x-msdownload', kind: 'executable', safeInline: false, warning: true };
        }
        // ZIP / DOCX / XLSX / PPTX / APK (PK\x03\x04)
        if (buf[0] === 0x50 && buf[1] === 0x4B && (buf[2] === 0x03 || buf[2] === 0x05)) {
            if (ext === '.apk') return { mime: 'application/vnd.android.package-archive', kind: 'executable', safeInline: false, warning: true };
            if (ext === '.docx') return { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', kind: 'document', safeInline: false };
            if (ext === '.xlsx') return { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', kind: 'document', safeInline: false };
            if (ext === '.pptx') return { mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', kind: 'document', safeInline: false };
            return { mime: 'application/zip', kind: 'archive', safeInline: false };
        }
        // 7z
        if (buf.length >= 6 && buf[0] === 0x37 && buf[1] === 0x7A && buf[2] === 0xBC && buf[3] === 0xAF) {
            return { mime: 'application/x-7z-compressed', kind: 'archive', safeInline: false };
        }
        // RAR
        if (buf.slice(0, 4).toString('ascii') === 'Rar!') {
            return { mime: 'application/vnd.rar', kind: 'archive', safeInline: false };
        }
        // SVG / HTML (never inline render!)
        const headTxt = buf.slice(0, 256).toString('utf8').trimStart().toLowerCase();
        if (headTxt.startsWith('<svg') || headTxt.includes('<svg ')) {
            return { mime: 'image/svg+xml', kind: 'file', safeInline: false };
        }
        if (headTxt.startsWith('<!doctype html') || headTxt.startsWith('<html')) {
            return { mime: 'text/html', kind: 'file', safeInline: false };
        }
    }

    if (DANGEROUS_EXTS.has(ext)) {
        return { mime: 'application/octet-stream', kind: 'executable', safeInline: false, warning: true };
    }
    const textExtMap = {
        '.txt': 'text/plain',
        '.md': 'text/markdown',
        '.csv': 'text/csv',
        '.json': 'application/json',
        '.xml': 'application/xml',
        '.yaml': 'text/yaml',
        '.yml': 'text/yaml',
        '.log': 'text/plain',
    };
    if (textExtMap[ext]) {
        return { mime: textExtMap[ext], kind: 'text', safeInline: false };
    }
    return { mime: 'application/octet-stream', kind: 'file', safeInline: false };
}

function readImageDimensions(buf, mime) {
    try {
        if (!Buffer.isBuffer(buf) || buf.length < 24) return { width: 0, height: 0 };
        if (mime === 'image/png' && buf.length >= 24) {
            return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
        }
        if (mime === 'image/gif' && buf.length >= 10) {
            return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
        }
        if (mime === 'image/jpeg') {
            let offset = 2;
            while (offset < buf.length - 9) {
                if (buf[offset] !== 0xFF) break;
                const marker = buf[offset + 1];
                const len = buf.readUInt16BE(offset + 2);
                if (marker >= 0xC0 && marker <= 0xC3) {
                    return { height: buf.readUInt16BE(offset + 5), width: buf.readUInt16BE(offset + 7) };
                }
                if (len < 2) break;
                offset += 2 + len;
            }
        }
    } catch (_) {}
    return { width: 0, height: 0 };
}

function readMp3Id3Summary(buf) {
    try {
        if (!Buffer.isBuffer(buf) || buf.length < 10 || buf.slice(0, 3).toString('ascii') !== 'ID3') return {};
        const tagSize = ((buf[6] & 0x7f) << 21) | ((buf[7] & 0x7f) << 14) | ((buf[8] & 0x7f) << 7) | (buf[9] & 0x7f);
        const end = Math.min(buf.length, 10 + tagSize);
        let pos = 10;
        const meta = {};
        while (pos + 10 < end) {
            const frameId = buf.slice(pos, pos + 4).toString('ascii');
            if (!/^[A-Z0-9]{4}$/.test(frameId)) break;
            const frameSize = buf.readUInt32BE(pos + 4);
            if (frameSize <= 0 || pos + 10 + frameSize > end) break;
            if (frameId === 'TIT2' || frameId === 'TPE1' || frameId === 'TALB') {
                const enc = buf[pos + 10];
                const raw = buf.slice(pos + 11, pos + 10 + frameSize);
                const text = (enc === 1 ? raw.toString('utf16le') : raw.toString('utf8')).replace(/\u0000/g, '').trim();
                if (frameId === 'TIT2') meta.title = text;
                if (frameId === 'TPE1') meta.artist = text;
                if (frameId === 'TALB') meta.album = text;
            }
            pos += 10 + frameSize;
        }
        return meta;
    } catch (_) {
        return {};
    }
}

function getSystemFreeDiskBytes(targetPath) {
    try {
        if (typeof fs.statfsSync === 'function') {
            const st = fs.statfsSync(targetPath);
            return Number(st.bavail || 0) * Number(st.bsize || 0);
        }
    } catch (_) {}
    if (process.platform === 'win32') {
        try {
            const drive = path.parse(path.resolve(targetPath)).root.slice(0, 2);
            const out = execFileSync('powershell.exe', [
                '-NoProfile', '-Command',
                `(Get-PSDrive -Name '${drive[0]}').Free`,
            ], { windowsHide: true, timeout: 3000 }).toString('utf8').trim();
            const n = parseInt(out, 10);
            if (Number.isFinite(n)) return n;
        } catch (_) {}
    }
    return 50 * 1024 * 1024 * 1024;
}

function createStorageManager({ userDataDir, nativeImage = null, onLargeCleanup = null } = {}) {
    const rootDir = path.resolve(userDataDir || path.join(os.homedir(), '.shiroharu'));
    const roots = {
        temp: path.join(rootDir, 'temp'),
        brain: path.join(rootDir, 'brain'),
        attachments: path.join(rootDir, 'attachments'),
        trash: path.join(rootDir, 'trash'),
        browserProfiles: path.join(rootDir, 'browser-profiles'),
    };
    const indexPath = path.join(rootDir, 'storage-index.json');
    const settingsPath = path.join(rootDir, 'storage-settings.json');
    const auditPath = path.join(rootDir, 'storage-audit.json');
    const sessionAttachmentRates = new Map(); // sessionId -> [timestamps]

    for (const d of Object.values(roots)) {
        fs.mkdirSync(d, { recursive: true });
    }

    function readJson(p, fallback) {
        try {
            if (!fs.existsSync(p)) return fallback;
            return JSON.parse(fs.readFileSync(p, 'utf8'));
        } catch (_) {
            return fallback;
        }
    }

    function writeJson(p, data) {
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fs.writeFileSync(p, JSON.stringify(data, null, 2), 'utf8');
    }

    function getSettings() {
        return { ...DEFAULT_SETTINGS, ...readJson(settingsPath, {}) };
    }

    function saveSettings(patch = {}) {
        const cur = getSettings();
        const next = { ...cur };
        if (typeof patch.auto_clean === 'boolean') next.auto_clean = patch.auto_clean;
        const numFields = [
            'grace_period_hours', 'idle_timeout_min', 'unreferenced_turns',
            'temp_quota_mb', 'brain_quota_mb_per_session', 'attachments_quota_mb',
            'low_disk_threshold_gb', 'sensitive_ttl_min',
            'max_size_audio_mb', 'max_size_video_mb', 'max_size_other_mb',
        ];
        for (const k of numFields) {
            if (patch[k] !== undefined && Number.isFinite(Number(patch[k])) && Number(patch[k]) >= 0) {
                next[k] = Number(patch[k]);
            }
        }
        writeJson(settingsPath, next);
        return next;
    }

    function loadIndex() {
        const data = readJson(indexPath, { entries: {} });
        if (!data || typeof data.entries !== 'object') return { entries: {} };
        return data;
    }

    function saveIndex(data) {
        writeJson(indexPath, data);
    }

    function appendAudit(entry) {
        const list = readJson(auditPath, []);
        list.unshift({ ts: Date.now(), ...entry });
        writeJson(auditPath, list.slice(0, 500));
    }

    function getAuditLog() {
        return readJson(auditPath, []);
    }

    function isInsideManagedRoots(targetPath) {
        if (!targetPath) return false;
        const normalized = path.resolve(targetPath);
        const managedList = [roots.temp, roots.brain, roots.attachments, roots.trash, roots.browserProfiles];
        for (const mr of managedList) {
            const realMr = realpathNearest(mr);
            if (!isSubPath(realMr, normalized)) continue;
            // Never follow symlinks/junctions when verifying deletion target
            try {
                const lst = fs.lstatSync(normalized);
                if (lst.isSymbolicLink()) {
                    return true; // allowed to unlink the symlink itself, never follow target
                }
            } catch (_) {}
            const realTarget = realpathNearest(normalized);
            if (isSubPath(realMr, realTarget)) return true;
        }
        return false;
    }

    function safeUnlinkManaged(targetPath, { overwriteFirst = false } = {}) {
        if (!isInsideManagedRoots(targetPath)) {
            appendAudit({ action: 'skip_unsafe_path', path: String(targetPath || ''), reason: 'Outside managed root or symlink escape', bytes: 0 });
            return { ok: false, skipped: true, bytes: 0 };
        }
        try {
            const lst = fs.lstatSync(targetPath);
            if (lst.isSymbolicLink()) {
                fs.unlinkSync(targetPath);
                return { ok: true, bytes: 0 };
            }
            if (lst.isDirectory()) {
                fs.rmSync(targetPath, { recursive: true, force: true });
                return { ok: true, bytes: 0 };
            }
            const sz = lst.size || 0;
            if (overwriteFirst && sz > 0 && sz <= 10 * 1024 * 1024) {
                try {
                    const zeros = Buffer.alloc(Math.min(sz, 65536), 0);
                    const fd = fs.openSync(targetPath, 'r+');
                    let written = 0;
                    while (written < sz) {
                        const chunk = Math.min(zeros.length, sz - written);
                        fs.writeSync(fd, zeros, 0, chunk, written);
                        written += chunk;
                    }
                    fs.closeSync(fd);
                } catch (_) {}
            }
            fs.unlinkSync(targetPath);
            return { ok: true, bytes: sz };
        } catch (err) {
            if (err && (err.code === 'ENOENT')) return { ok: true, bytes: 0 };
            if (err && (err.code === 'EBUSY' || err.code === 'EPERM')) {
                return { ok: false, locked: true, error: err.message, bytes: 0 };
            }
            return { ok: false, error: err.message, bytes: 0 };
        }
    }

    function getManagedDirFor(fileClass, sessionId = 'default', subFolder = '') {
        const sSeg = sanitizeSegment(sessionId, 'default');
        let base = roots.temp;
        if (fileClass === 'brain') base = roots.brain;
        else if (fileClass === 'attachments' || fileClass === 'attachment') base = roots.attachments;
        else if (fileClass === 'trash') base = roots.trash;
        else if (fileClass === 'browser-profile') base = roots.browserProfiles;
        const full = subFolder ? path.join(base, sSeg, sanitizeSegment(subFolder, 'sub')) : path.join(base, sSeg);
        fs.mkdirSync(full, { recursive: true });
        return full;
    }

    /**
     * Central creation helper: storage.create(class, session_id, task_id, opts) (Phase 7.2)
     */
    function create(fileClass = 'ephemeral', sessionId = 'default', taskId = '', opts = {}) {
        const id = opts.id || `att_${crypto.randomBytes(6).toString('hex')}`;
        const ext = opts.ext ? (opts.ext.startsWith('.') ? opts.ext : `.${opts.ext}`) : (opts.filename ? path.extname(opts.filename) : '.tmp');
        const categoryBucket = opts.bucket || (fileClass === 'brain' ? 'brain' : (opts.isAttachment ? 'attachments' : 'temp'));
        const dir = getManagedDirFor(categoryBucket, sessionId, opts.subFolder || '');
        const safeName = opts.preserveFilename && opts.filename
            ? `${id}_${sanitizeSegment(path.basename(opts.filename), 'file')}`
            : `${id}${ext}`;
        const targetPath = path.join(dir, safeName);

        let size = 0;
        let sha256 = '';
        if (opts.buffer !== undefined) {
            const buf = Buffer.isBuffer(opts.buffer) ? opts.buffer : Buffer.from(String(opts.buffer), 'utf8');
            fs.writeFileSync(targetPath, buf);
            size = buf.length;
            sha256 = crypto.createHash('sha256').update(buf).digest('hex');
        }

        const now = Date.now();
        const cfg = getSettings();
        const sensitive = Boolean(opts.sensitive);
        const entry = {
            id,
            path: targetPath,
            bucket: categoryBucket,
            class: sensitive ? 'ephemeral' : (fileClass || 'ephemeral'),
            session_id: String(sessionId || 'default'),
            task_id: String(taskId || ''),
            name: String(opts.name || opts.filename || path.basename(targetPath)),
            mime: String(opts.mime || 'application/octet-stream'),
            kind: String(opts.kind || 'file'),
            size,
            sha256,
            width: Number(opts.width || 0),
            height: Number(opts.height || 0),
            caption: String(opts.caption || ''),
            source_path: String(opts.source_path || ''),
            thumbnail_data_url: String(opts.thumbnail_data_url || ''),
            metadata: opts.metadata || {},
            created_at: now,
            last_used_at: now,
            last_referenced_turn: Number(opts.turn || 0),
            pinned: Boolean(fileClass === 'pinned' || opts.pinned),
            sensitive,
            expires_at: sensitive ? (now + (cfg.sensitive_ttl_min || 10) * 60000) : null,
            stale: false,
            trashed_at: null,
            purged: false,
        };

        const idx = loadIndex();
        idx.entries[id] = entry;
        saveIndex(idx);
        return entry;
    }

    function registerExisting(filePath, fileClass = 'ephemeral', sessionId = 'default', taskId = '', opts = {}) {
        const resolved = path.resolve(filePath);
        if (!isInsideManagedRoots(resolved)) {
            return null; // Never register project/user paths for managed cleanup (Phase 7.1)
        }
        let size = 0;
        let sha256 = '';
        try {
            const st = fs.statSync(resolved);
            size = st.size;
            if (size <= 25 * 1024 * 1024) {
                sha256 = crypto.createHash('sha256').update(fs.readFileSync(resolved)).digest('hex');
            }
        } catch (_) {}
        const idx = loadIndex();
        const existing = Object.values(idx.entries).find(e => e.path && path.resolve(e.path).toLowerCase() === resolved.toLowerCase());
        const id = existing ? existing.id : `stg_${crypto.randomBytes(6).toString('hex')}`;
        const now = Date.now();
        const entry = {
            ...(existing || {}),
            id,
            path: resolved,
            bucket: opts.bucket || (isSubPath(roots.brain, resolved) ? 'brain' : (isSubPath(roots.attachments, resolved) ? 'attachments' : 'temp')),
            class: existing?.pinned ? 'pinned' : (fileClass || 'ephemeral'),
            session_id: String(sessionId || existing?.session_id || 'default'),
            task_id: String(taskId || existing?.task_id || ''),
            name: opts.name || path.basename(resolved),
            size,
            sha256,
            created_at: existing?.created_at || now,
            last_used_at: now,
            last_referenced_turn: Number(opts.turn || existing?.last_referenced_turn || 0),
            pinned: Boolean(existing?.pinned || fileClass === 'pinned' || opts.pinned),
            stale: false,
            purged: false,
        };
        idx.entries[id] = entry;
        saveIndex(idx);
        return entry;
    }

    function makeThumbnailDataUrl(buf, mime) {
        if (!SAFE_INLINE_IMAGE_MIMES.has(mime) || !Buffer.isBuffer(buf)) return '';
        try {
            if (nativeImage && typeof nativeImage.createFromBuffer === 'function') {
                const img = nativeImage.createFromBuffer(buf);
                if (!img.isEmpty()) {
                    const sz = img.getSize();
                    const scale = Math.min(1, 256 / Math.max(sz.width || 1, sz.height || 1));
                    const resized = scale < 1
                        ? img.resize({ width: Math.max(1, Math.round(sz.width * scale)), quality: 'good' })
                        : img;
                    const jpegBuf = resized.toJPEG(68);
                    return `data:image/jpeg;base64,${jpegBuf.toString('base64')}`;
                }
            }
        } catch (_) {}
        if (buf.length <= 24000) {
            return `data:${mime};base64,${buf.toString('base64')}`;
        }
        return '';
    }

    /**
     * Ingest a file or buffer as a chat attachment (Phase 6.2 & Phase 9.1).
     */
    function createAttachment({
        sessionId = 'default',
        taskId = '',
        sourcePath = '',
        buffer = null,
        filename = '',
        caption = '',
        referenceOnly = false,
        retention = 'temp',
        sensitive = false,
    } = {}) {
        const sid = String(sessionId || 'default');
        // Rate limit per session: max 20 attachments per minute (Phase 6.6)
        const now = Date.now();
        const stamps = (sessionAttachmentRates.get(sid) || []).filter(t => now - t < 60000);
        if (stamps.length >= 20) {
            return { ok: false, error: 'Attachment rate limit exceeded for this session (max 20/min).' };
        }
        stamps.push(now);
        sessionAttachmentRates.set(sid, stamps);

        let fileBuf = buffer;
        let origName = filename;
        let fileSize = 0;

        if (!fileBuf) {
            if (!sourcePath || !fs.existsSync(sourcePath)) {
                return { ok: false, error: `Source file not found: ${sourcePath}` };
            }
            const st = fs.statSync(sourcePath);
            fileSize = st.size;
            origName = origName || path.basename(sourcePath);
            // Read header for magic bytes even if large
            const headerLen = Math.min(fileSize, 65536);
            const fd = fs.openSync(sourcePath, 'r');
            const headBuf = Buffer.alloc(headerLen);
            fs.readSync(fd, headBuf, 0, headerLen, 0);
            fs.closeSync(fd);
            fileBuf = headBuf;
        } else {
            fileBuf = Buffer.isBuffer(fileBuf) ? fileBuf : Buffer.from(fileBuf);
            fileSize = fileBuf.length;
            origName = origName || 'attachment.bin';
        }

        const detected = detectMimeFromBuffer(fileBuf, origName);
        const cfg = getSettings();
        const limitMb = detected.kind === 'video'
            ? cfg.max_size_video_mb
            : (detected.kind === 'audio' ? cfg.max_size_audio_mb : cfg.max_size_other_mb);
        const overLimit = fileSize > (limitMb * 1024 * 1024);

        const dims = detected.kind === 'image' ? readImageDimensions(fileBuf, detected.mime) : { width: 0, height: 0 };
        const id3 = detected.mime === 'audio/mpeg' ? readMp3Id3Summary(fileBuf) : {};
        const isSensitive = Boolean(sensitive || isSensitiveFilePath(sourcePath || origName));

        // Reference-only mode (Phase 9.2: user specified directory -> NO copy into Shiro storage)
        if (referenceOnly && sourcePath) {
            const id = `ref_${crypto.randomBytes(6).toString('hex')}`;
            const att = {
                id,
                kind: detected.kind,
                name: origName,
                mime: detected.mime,
                safe_inline: detected.safeInline && !overLimit,
                warning: Boolean(detected.warning),
                size: fileSize,
                sha256: '',
                width: dims.width,
                height: dims.height,
                caption: String(caption || ''),
                source_path: path.resolve(sourcePath),
                store_path: path.resolve(sourcePath),
                reference: true,
                over_limit: overLimit,
                session_id: sid,
                created_at: new Date(now).toISOString(),
                retention: 'project',
                pinned: true,
                metadata: id3,
                thumbnail_data_url: detected.kind === 'image' && fileSize <= 15 * 1024 * 1024
                    ? makeThumbnailDataUrl(fs.readFileSync(sourcePath), detected.mime)
                    : '',
            };
            const idx = loadIndex();
            idx.entries[id] = {
                id,
                path: path.resolve(sourcePath),
                bucket: 'reference',
                class: 'project',
                reference: true,
                session_id: sid,
                task_id: String(taskId || ''),
                name: origName,
                mime: detected.mime,
                kind: detected.kind,
                size: fileSize,
                pinned: true,
                created_at: now,
                last_used_at: now,
                metadata: id3,
            };
            saveIndex(idx);
            return { ok: true, attachment: att };
        }

        const ext = path.extname(origName) || (detected.mime === 'image/png' ? '.png' : detected.mime === 'image/jpeg' ? '.jpg' : '.bin');
        const id = `att_${crypto.randomBytes(6).toString('hex')}`;
        const destDir = getManagedDirFor('attachments', sid);
        const destPath = path.join(destDir, `${id}${ext}`);

        let sha256 = '';
        let thumbUrl = '';
        if (buffer) {
            fs.writeFileSync(destPath, fileBuf);
            sha256 = crypto.createHash('sha256').update(fileBuf).digest('hex');
            if (detected.kind === 'image') thumbUrl = makeThumbnailDataUrl(fileBuf, detected.mime);
        } else {
            fs.copyFileSync(sourcePath, destPath);
            if (fileSize <= 50 * 1024 * 1024) {
                const fullBuf = fs.readFileSync(destPath);
                sha256 = crypto.createHash('sha256').update(fullBuf).digest('hex');
                if (detected.kind === 'image') thumbUrl = makeThumbnailDataUrl(fullBuf, detected.mime);
            }
        }

        const entry = {
            id,
            path: destPath,
            bucket: 'attachments',
            class: isSensitive ? 'ephemeral' : (retention === 'pinned' ? 'pinned' : 'session'),
            session_id: sid,
            task_id: String(taskId || ''),
            name: origName,
            mime: detected.mime,
            kind: detected.kind,
            safe_inline: detected.safeInline && !overLimit,
            warning: Boolean(detected.warning),
            size: fileSize,
            sha256,
            width: dims.width,
            height: dims.height,
            caption: String(caption || ''),
            source_path: sourcePath ? path.resolve(sourcePath) : '',
            store_path: destPath,
            thumbnail_data_url: thumbUrl,
            metadata: id3,
            created_at: now,
            last_used_at: now,
            last_referenced_turn: 0,
            pinned: retention === 'pinned',
            sensitive: isSensitive,
            expires_at: isSensitive ? (now + (cfg.sensitive_ttl_min || 10) * 60000) : null,
            stale: false,
            trashed_at: null,
            purged: false,
        };

        const idx = loadIndex();
        idx.entries[id] = entry;
        saveIndex(idx);

        return {
            ok: true,
            attachment: {
                id: entry.id,
                kind: entry.kind,
                name: entry.name,
                mime: entry.mime,
                safe_inline: entry.safe_inline,
                warning: entry.warning,
                size: entry.size,
                sha256: entry.sha256,
                width: entry.width,
                height: entry.height,
                caption: entry.caption,
                source_path: entry.source_path,
                store_path: entry.store_path,
                session_id: entry.session_id,
                created_at: new Date(now).toISOString(),
                retention: entry.pinned ? 'pinned' : (entry.sensitive ? 'temp' : 'session'),
                expires_at: entry.expires_at ? new Date(entry.expires_at).toISOString() : '',
                pinned: entry.pinned,
                over_limit: overLimit,
                metadata: entry.metadata,
                thumbnail_data_url: entry.thumbnail_data_url,
            },
        };
    }

    function getEntry(id) {
        const idx = loadIndex();
        return idx.entries[id] || null;
    }

    function keepFile(idOrPath, reason = '') {
        const idx = loadIndex();
        let entry = idx.entries[idOrPath];
        if (!entry) {
            const norm = path.resolve(String(idOrPath || '')).toLowerCase();
            entry = Object.values(idx.entries).find(e => e.path && path.resolve(e.path).toLowerCase() === norm);
        }
        if (!entry) return { ok: false, error: `Managed file not found in registry: ${idOrPath}` };
        entry.pinned = true;
        entry.class = 'pinned';
        entry.stale = false;
        entry.expires_at = null;
        entry.keep_reason = String(reason || '');
        entry.last_used_at = Date.now();
        saveIndex(idx);
        appendAudit({ action: 'keep_file', id: entry.id, path: entry.path, reason: entry.keep_reason, bytes: 0 });
        return { ok: true, entry };
    }

    function releaseFile(id) {
        const idx = loadIndex();
        const entry = idx.entries[id];
        if (!entry) return { ok: false, error: `Managed file not found: ${id}` };
        if (entry.reference || entry.class === 'project') {
            return { ok: false, error: 'Project/reference files are not eligible for managed purge.' };
        }
        entry.pinned = false;
        entry.class = 'ephemeral';
        entry.stale = true;
        saveIndex(idx);
        const res = softDeleteOrPurgeEntry(idx, entry, { reason: 'release_file', immediate: true });
        saveIndex(idx);
        return { ok: true, freed_bytes: res.bytes || 0 };
    }

    function softDeleteOrPurgeEntry(idx, entry, { reason = 'cleanup', immediate = false } = {}) {
        if (!entry || entry.pinned || entry.reference || entry.class === 'project') {
            return { ok: false, bytes: 0 };
        }
        const target = entry.path;
        if (!target || !isInsideManagedRoots(target)) {
            appendAudit({ action: 'skip_non_managed', id: entry.id, path: target || '', reason, bytes: 0 });
            return { ok: false, bytes: 0 };
        }
        if (immediate || entry.sensitive || entry.trashed_at) {
            const u = safeUnlinkManaged(target, { overwriteFirst: Boolean(entry.sensitive) });
            if (u.locked) return { ok: false, locked: true, bytes: 0 };
            entry.purged = true;
            entry.trashed_at = null;
            if (entry.bucket !== 'attachments') {
                delete idx.entries[entry.id];
            }
            appendAudit({ action: 'purge', id: entry.id, path: target, reason, bytes: u.bytes || entry.size || 0 });
            return { ok: true, bytes: u.bytes || entry.size || 0 };
        }
        // Soft delete: move to trash\
        try {
            if (fs.existsSync(target)) {
                const trashName = `${Date.now()}_${entry.id}_${path.basename(target)}`;
                const trashDest = path.join(roots.trash, trashName);
                fs.mkdirSync(roots.trash, { recursive: true });
                fs.renameSync(target, trashDest);
                entry.path = trashDest;
                entry.trashed_at = Date.now();
                entry.stale = true;
                appendAudit({ action: 'soft_delete', id: entry.id, path: trashDest, reason, bytes: entry.size || 0 });
                return { ok: true, bytes: 0 };
            } else {
                entry.purged = true;
                if (entry.bucket !== 'attachments') delete idx.entries[entry.id];
                return { ok: true, bytes: 0 };
            }
        } catch (err) {
            if (err && (err.code === 'EBUSY' || err.code === 'EPERM')) {
                return { ok: false, locked: true, bytes: 0 };
            }
            return { ok: false, bytes: 0 };
        }
    }

    /**
     * Brain compaction: condense brain files into summary.md (~2 KB) before purging raw files (Phase 7.3).
     */
    function compactSessionBrain(sessionId, accountDir) {
        if (!sessionId || !accountDir) return null;
        const bDir = path.join(accountDir, 'brain', sanitizeSegment(sessionId, 'default'));
        if (!fs.existsSync(bDir)) return null;
        const cpPath = path.join(bDir, 'checkpoint.json');
        let cp = null;
        try { cp = fs.existsSync(cpPath) ? JSON.parse(fs.readFileSync(cpPath, 'utf8')) : null; } catch (_) {}
        const lines = [
            `# Session Summary (${sessionId})`,
            `- **Goal:** ${cp?.goal || 'General session'}`,
            `- **Status:** ${cp?.status || 'completed'}`,
            `- **Workspace:** ${cp?.workspace_root || ''}`,
            `- **Compacted:** ${new Date().toISOString()}`,
        ];
        if (Array.isArray(cp?.key_findings) && cp.key_findings.length) {
            lines.push('## Key Findings');
            for (const f of cp.key_findings.slice(-10)) lines.push(`- ${String(f).slice(0, 140)}`);
        }
        if (Array.isArray(cp?.completed_steps) && cp.completed_steps.length) {
            lines.push('## Completed Actions');
            for (const s of cp.completed_steps.slice(-8)) lines.push(`- ${s.tool}: ${String(s.summary || '').slice(0, 100)}`);
        }
        const summaryText = lines.join('\n').slice(0, 2048);
        const summaryPath = path.join(bDir, 'summary.md');
        try {
            fs.writeFileSync(summaryPath, summaryText, 'utf8');
            // Clean scratch dir inside brain
            const scratchDir = path.join(bDir, 'scratch');
            if (fs.existsSync(scratchDir)) {
                fs.rmSync(scratchDir, { recursive: true, force: true });
            }
        } catch (_) {}
        return summaryPath;
    }

    function measureDirBytes(dir) {
        let total = 0;
        let count = 0;
        const walk = (d) => {
            try {
                for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
                    const full = path.join(d, ent.name);
                    if (ent.isSymbolicLink()) continue;
                    if (ent.isDirectory()) walk(full);
                    else if (ent.isFile()) {
                        try { total += fs.statSync(full).size; count++; } catch (_) {}
                    }
                }
            } catch (_) {}
        };
        if (fs.existsSync(dir)) walk(dir);
        return { bytes: total, count };
    }

    function getStatus() {
        const cfg = getSettings();
        const tempStats = measureDirBytes(roots.temp);
        const brainStats = measureDirBytes(roots.brain);
        const attStats = measureDirBytes(roots.attachments);
        const trashStats = measureDirBytes(roots.trash);
        const freeDisk = getSystemFreeDiskBytes(rootDir);
        const totalManaged = tempStats.bytes + brainStats.bytes + attStats.bytes + trashStats.bytes;
        const totalQuota = (cfg.temp_quota_mb + cfg.attachments_quota_mb + cfg.brain_quota_mb_per_session * 5) * 1024 * 1024;
        return {
            root_dir: rootDir,
            free_disk_bytes: freeDisk,
            free_disk_gb: Number((freeDisk / (1024 ** 3)).toFixed(2)),
            low_disk: freeDisk < cfg.low_disk_threshold_gb * (1024 ** 3),
            total_managed_bytes: totalManaged,
            quota_percent: totalQuota > 0 ? Math.min(100, Math.round((totalManaged / totalQuota) * 100)) : 0,
            categories: {
                temp: { bytes: tempStats.bytes, count: tempStats.count, quota_bytes: cfg.temp_quota_mb * 1024 * 1024 },
                brain: { bytes: brainStats.bytes, count: brainStats.count, quota_bytes: cfg.brain_quota_mb_per_session * 1024 * 1024 },
                attachments: { bytes: attStats.bytes, count: attStats.count, quota_bytes: cfg.attachments_quota_mb * 1024 * 1024 },
                trash: { bytes: trashStats.bytes, count: trashStats.count, quota_bytes: 0 },
            },
            settings: cfg,
            recent_audit: getAuditLog().slice(0, 30),
        };
    }

    /**
     * Sweep & lifecycle cleanup (Phase 7.4 & 7.5).
     */
    function runCleanup({
        trigger = 'periodic',
        sessionId = null,
        taskId = null,
        activeTaskId = null,
        activeSessionId = null,
        referencedIds = new Set(),
        aggressive = false,
        sweepOrphans = false,
    } = {}) {
        const cfg = getSettings();
        if (!cfg.auto_clean && trigger === 'periodic') {
            return { freed_bytes: 0, purged_count: 0 };
        }
        const freeDisk = getSystemFreeDiskBytes(rootDir);
        const isLowDisk = aggressive || (freeDisk < cfg.low_disk_threshold_gb * (1024 ** 3));
        const graceMs = isLowDisk ? 0 : (cfg.grace_period_hours * 3600000);
        const idleMs = cfg.idle_timeout_min * 60000;
        const now = Date.now();

        const idx = loadIndex();
        let freedBytes = 0;
        let purgedCount = 0;

        // 1. Evaluate registered entries
        for (const entry of Object.values(idx.entries)) {
            if (!entry || entry.pinned || entry.reference || entry.class === 'project' || entry.purged) continue;
            if (activeTaskId && entry.task_id && entry.task_id === activeTaskId) continue;
            if (referencedIds && referencedIds.has(entry.id)) {
                entry.last_used_at = now;
                continue;
            }

            // Sensitive TTL expiry (Phase 7.6)
            if (entry.sensitive && entry.expires_at && now >= entry.expires_at) {
                const r = softDeleteOrPurgeEntry(idx, entry, { reason: 'sensitive_ttl_expired', immediate: true });
                if (r.ok) { freedBytes += r.bytes; purgedCount++; }
                continue;
            }

            // Ephemeral purge on task/step completion
            if (entry.class === 'ephemeral' && (trigger === 'task_complete' || trigger === 'startup' || trigger === 'shutdown' || trigger === 'clear_temp')) {
                if (!taskId || entry.task_id === taskId || trigger !== 'task_complete') {
                    const r = softDeleteOrPurgeEntry(idx, entry, { reason: `ephemeral_${trigger}`, immediate: true });
                    if (r.ok) { freedBytes += r.bytes; purgedCount++; }
                    continue;
                }
            }

            // Trash grace period expiry
            if (entry.trashed_at && (now - entry.trashed_at >= graceMs || trigger === 'empty_trash')) {
                const r = softDeleteOrPurgeEntry(idx, entry, { reason: 'trash_grace_expired', immediate: true });
                if (r.ok) { freedBytes += r.bytes; purgedCount++; }
                continue;
            }

            // Session stale detection
            const isDifferentSession = activeSessionId && entry.session_id !== activeSessionId;
            const isIdle = (now - (entry.last_used_at || entry.created_at || 0)) >= idleMs;
            if (entry.class === 'session' && ((sessionId && entry.session_id === sessionId && trigger === 'session_close') || (isDifferentSession && isIdle))) {
                const r = softDeleteOrPurgeEntry(idx, entry, { reason: 'session_stale', immediate: isLowDisk });
                if (r.ok) { freedBytes += r.bytes; purgedCount++; }
            }
        }

        // 2. Enforce quotas (LRU oldest-stale-first)
        const enforceBucketQuota = (bucket, maxBytes) => {
            if (!maxBytes) return;
            const candidates = Object.values(idx.entries)
                .filter(e => e && !e.purged && !e.pinned && !e.reference && e.bucket === bucket && (!activeTaskId || e.task_id !== activeTaskId))
                .sort((a, b) => (a.last_used_at || a.created_at || 0) - (b.last_used_at || b.created_at || 0));
            let total = candidates.reduce((s, e) => s + (e.size || 0), 0);
            for (const c of candidates) {
                if (total <= maxBytes) break;
                const r = softDeleteOrPurgeEntry(idx, c, { reason: `quota_${bucket}`, immediate: true });
                if (r.ok) {
                    total -= (c.size || 0);
                    freedBytes += r.bytes;
                    purgedCount++;
                }
            }
        };
        enforceBucketQuota('temp', cfg.temp_quota_mb * 1024 * 1024);
        enforceBucketQuota('attachments', cfg.attachments_quota_mb * 1024 * 1024);

        // 3. Sweep orphans on startup/shutdown
        if (sweepOrphans || trigger === 'startup' || trigger === 'shutdown') {
            const knownPaths = new Set(
                Object.values(idx.entries)
                    .filter(e => e && e.path && !e.purged)
                    .map(e => path.resolve(e.path).toLowerCase())
            );
            // Remove dead index entries whose files are gone
            for (const [id, e] of Object.entries(idx.entries)) {
                if (!e || e.reference) continue;
                if (e.path && !fs.existsSync(e.path)) {
                    if (e.bucket === 'attachments') e.purged = true;
                    else delete idx.entries[id];
                }
            }
            // Remove orphan files in temp/ and expired files in trash/
            const walkOrphans = (dir) => {
                if (!fs.existsSync(dir)) return;
                try {
                    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
                        const full = path.join(dir, ent.name);
                        if (ent.isSymbolicLink()) {
                            safeUnlinkManaged(full);
                            continue;
                        }
                        if (ent.isDirectory()) {
                            walkOrphans(full);
                            try {
                                if (fs.readdirSync(full).length === 0) fs.rmdirSync(full);
                            } catch (_) {}
                        } else if (ent.isFile() && !knownPaths.has(path.resolve(full).toLowerCase())) {
                            const r = safeUnlinkManaged(full);
                            if (r.ok) { freedBytes += r.bytes; purgedCount++; }
                        }
                    }
                } catch (_) {}
            };
            walkOrphans(roots.temp);
            if (isLowDisk || trigger === 'empty_trash') walkOrphans(roots.trash);
        }

        saveIndex(idx);

        if (freedBytes >= 5 * 1024 * 1024 && typeof onLargeCleanup === 'function') {
            try { onLargeCleanup({ freed_bytes: freedBytes, purged_count: purgedCount }); } catch (_) {}
        }
        return { freed_bytes: freedBytes, purged_count: purgedCount };
    }

    function purgeSessionData(sessionId) {
        if (!sessionId) return { freed_bytes: 0 };
        const idx = loadIndex();
        let freed = 0;
        for (const [id, entry] of Object.entries(idx.entries)) {
            if (!entry || entry.session_id !== sessionId || entry.reference || entry.class === 'project') continue;
            if (entry.path && isInsideManagedRoots(entry.path)) {
                const u = safeUnlinkManaged(entry.path, { overwriteFirst: Boolean(entry.sensitive) });
                freed += u.bytes || 0;
            }
            delete idx.entries[id];
        }
        saveIndex(idx);
        const sSeg = sanitizeSegment(sessionId, 'default');
        for (const d of [path.join(roots.temp, sSeg), path.join(roots.attachments, sSeg), path.join(roots.brain, sSeg)]) {
            if (fs.existsSync(d) && isInsideManagedRoots(d)) {
                try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) {}
            }
        }
        appendAudit({ action: 'purge_session', session_id: sessionId, bytes: freed });
        return { freed_bytes: freed };
    }

    function clearTempNow() {
        return runCleanup({ trigger: 'clear_temp', aggressive: true, sweepOrphans: true });
    }

    function emptyTrashNow() {
        const idx = loadIndex();
        let freed = 0;
        for (const entry of Object.values(idx.entries)) {
            if (entry && entry.trashed_at) {
                const r = softDeleteOrPurgeEntry(idx, entry, { reason: 'empty_trash', immediate: true });
                if (r.ok) freed += r.bytes;
            }
        }
        saveIndex(idx);
        if (fs.existsSync(roots.trash)) {
            try {
                for (const ent of fs.readdirSync(roots.trash)) {
                    const full = path.join(roots.trash, ent);
                    const r = safeUnlinkManaged(full);
                    if (r.ok) freed += r.bytes;
                }
            } catch (_) {}
        }
        return { freed_bytes: freed };
    }

    function clearAllAgentData() {
        const idx = loadIndex();
        let freed = 0;
        for (const [id, entry] of Object.entries(idx.entries)) {
            if (!entry || entry.reference || entry.class === 'project') continue;
            if (entry.path && isInsideManagedRoots(entry.path)) {
                const r = safeUnlinkManaged(entry.path, { overwriteFirst: Boolean(entry.sensitive) });
                if (r.ok) freed += r.bytes;
            }
            delete idx.entries[id];
        }
        saveIndex(idx);
        for (const dir of [roots.temp, roots.brain, roots.attachments, roots.trash]) {
            if (fs.existsSync(dir)) {
                try {
                    for (const ent of fs.readdirSync(dir)) {
                        safeUnlinkManaged(path.join(dir, ent));
                    }
                } catch (_) {}
            }
        }
        appendAudit({ action: 'clear_all_agent_data', bytes: freed });
        return { freed_bytes: freed };
    }

    // Periodic low-priority sweep every 15 minutes (Phase 7.4)
    const sweepTimer = setInterval(() => {
        setImmediate(() => {
            try { runCleanup({ trigger: 'periodic' }); } catch (_) {}
        });
    }, 15 * 60 * 1000);
    if (typeof sweepTimer.unref === 'function') sweepTimer.unref();

    // Startup orphan sweep (deferred so boot stays snappy)
    setImmediate(() => {
        try { runCleanup({ trigger: 'startup', sweepOrphans: true }); } catch (_) {}
    });

    return {
        roots,
        getSettings,
        saveSettings,
        getStatus,
        getAuditLog,
        create,
        registerExisting,
        createAttachment,
        getEntry,
        keepFile,
        releaseFile,
        compactSessionBrain,
        runCleanup,
        purgeSessionData,
        clearTempNow,
        emptyTrashNow,
        clearAllAgentData,
        isInsideManagedRoots,
        safeUnlinkManaged,
        detectMimeFromBuffer,
    };
}

module.exports = {
    createStorageManager,
    detectMimeFromBuffer,
    SAFE_INLINE_IMAGE_MIMES,
    DANGEROUS_EXTS,
};
