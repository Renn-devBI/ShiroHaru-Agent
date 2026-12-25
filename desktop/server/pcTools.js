const fs = require('fs');
const path = require('path');
const os = require('os');
const zlib = require('zlib');
const { exec, spawn, execFileSync } = require('child_process');
const crypto = require('crypto');
const { isCriticalAction, resolveSafePath } = require('./guardrails');
const { isBrowserLaunchCommand } = require('./browserManager');
const { getFileOutline, grepSearch, hasNulBytes, invalidateOutlineCache } = require('./codeIndex');
const { applyMultiHunkEdits } = require('./editMatcher');
const { verifyEditedFile, runTargetedTest } = require('./verify');
const { extractDocument, isDocumentExt, isTabularExt, extractDocx } = require('./extractors');

const activeProcessTrees = new Map();
const managedServers = new Map();

function killProcessTree(pid, child = null) {
    let killedByTree = false;
    if (process.platform === 'win32' && pid && pid > 0) {
        try {
            execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
                windowsHide: true,
                stdio: 'ignore',
                timeout: 4000,
            });
            killedByTree = true;
        } catch (_) {}
    }
    if (child && !killedByTree) {
        try { child.kill('SIGKILL'); } catch (_) {
            try { child.kill('SIGTERM'); } catch (_) {}
        }
    }
}

function cancelTrackedProcess(taskId) {
    if (!taskId) return false;
    const entry = activeProcessTrees.get(String(taskId));
    if (!entry) return false;
    try { entry.cancelled = true; } catch (_) {}
    killProcessTree(entry.pid, entry.child);
    activeProcessTrees.delete(String(taskId));
    return true;
}

const IGNORE_DIRS = new Set([
    '.git', 'node_modules', '__pycache__', '.venv', 'venv', 'dist', 'build',
    '.next', '.nuxt', '.cache', '.pytest_cache', '.mypy_cache', 'target', 'bin', 'obj',
]);

const HOME_PRUNE_DIRS = new Set([
    'AppData', 'OneDrive', 'Videos', 'Music', 'Pictures', 'Saved Games',
    'Contacts', 'Favorites', 'Links', 'Searches', '3D Objects', 'IntelGraphicsProfiles',
    '.cache', '.gradle', '.m2', '.cargo', '.rustup', '.npm', '.nuget',
]);

const SKIP_BINARY_EXT = new Set([
    '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.pdf', '.exe', '.dll',
    '.so', '.zip', '.7z', '.tar', '.gz', '.mp4', '.mp3', '.wav', '.woff2', '.woff',
]);

const DANGEROUS_COMMAND_PATTERNS = [
    /\bformat\s+[a-z]:/i,
    /\bdel\s+\/[a-z]*\s+[a-z]:\\windows/i,
    /\brm\s+-rf\s+\/($|\s)/i,
    /\bRemove-Item\b[^\n]*-Recurse[^\n]*([a-z]:\\windows|c:\\$)/i,
    /\bbcdedit\b/i,
    /\bdiskpart\b/i,
    /\breg\s+delete\s+hklm\\system/i,
];

let cachedIsOsAdmin = false;
if (process.platform === 'win32') {
    exec('net session', { windowsHide: true }, (err) => {
        cachedIsOsAdmin = !err;
    });
} else if (process.getuid) {
    cachedIsOsAdmin = process.getuid() === 0;
}

function checkIsOsAdmin() {
    return cachedIsOsAdmin;
}

function dirHasEntries(dirPath) {
    try {
        if (!dirPath || !fs.existsSync(dirPath)) return false;
        const st = fs.statSync(dirPath);
        if (!st.isDirectory()) return false;
        const entries = fs.readdirSync(dirPath);
        return entries.length > 0;
    } catch (_) {
        return false;
    }
}

function getSmartUserFolders() {
    const home = os.homedir();
    const oneDriveRoots = Array.from(new Set([
        process.env.OneDrive,
        process.env.OneDriveConsumer,
        process.env.OneDriveCommercial,
        path.join(home, 'OneDrive'),
    ].filter(Boolean)));

    const pickBest = (names) => {
        const candidates = [];
        for (const n of names) {
            candidates.push(path.join(home, n));
        }
        for (const od of oneDriveRoots) {
            for (const n of names) {
                candidates.push(path.join(od, n));
            }
        }
        const unique = Array.from(new Set(candidates.map(c => path.resolve(c))));
        // Prefer existing non-empty directory first
        for (const c of unique) {
            if (dirHasEntries(c)) return c;
        }
        // Fallback to any existing directory
        for (const c of unique) {
            try {
                if (fs.existsSync(c) && fs.statSync(c).isDirectory()) return c;
            } catch (_) {}
        }
        return unique[0] || path.join(home, names[0]);
    };

    return {
        home,
        desktop: pickBest(['Desktop']),
        downloads: pickBest(['Downloads', 'Unduhan']),
        pictures: pickBest(['Pictures', 'Gambar', 'Photos']),
        documents: pickBest(['Documents', 'Dokumen']),
        videos: pickBest(['Videos', 'Video']),
        music: pickBest(['Music', 'Musik']),
    };
}

const USER_FOLDER_ALIAS_MAP = Object.freeze({
    desktop: 'desktop',
    destkop: 'desktop',
    deskop: 'desktop',
    downloads: 'downloads',
    download: 'downloads',
    downlods: 'downloads',
    downlaods: 'downloads',
    donwloads: 'downloads',
    unduhan: 'downloads',
    unduh: 'downloads',
    pictures: 'pictures',
    picture: 'pictures',
    pic: 'pictures',
    pics: 'pictures',
    pict: 'pictures',
    gambar: 'pictures',
    foto: 'pictures',
    photo: 'pictures',
    photos: 'pictures',
    documents: 'documents',
    document: 'documents',
    docs: 'documents',
    dokumen: 'documents',
    videos: 'videos',
    video: 'videos',
    music: 'music',
    musik: 'music',
});

function expandUserVariables(rawPath) {
    let p = String(rawPath || '').trim();
    if (!p) return '';
    const folders = getSmartUserFolders();
    const { home, desktop, docs, downloads, pictures, videos, music } = {
        home: folders.home,
        desktop: folders.desktop,
        docs: folders.documents,
        downloads: folders.downloads,
        pictures: folders.pictures,
        videos: folders.videos,
        music: folders.music,
    };

    p = p.replace(/^%USERPROFILE%/i, home);
    p = p.replace(/^\$env:USERPROFILE/i, home);
    p = p.replace(/^\$\{?USER\}?(?=[\\/]|$)/, home);
    p = p.replace(/^\$\{?HOME\}?(?=[\\/]|$)/, home);
    p = p.replace(/^USER(?=[\\/]|$)/, home);
    p = p.replace(/^~(?=[\\/]|$)/, home);
    p = p.replace(/^(?:%DESKTOP%|\$DESKTOP\b)/i, desktop);
    p = p.replace(/^(?:%DOCUMENTS%|\$DOCUMENTS\b)/i, docs);
    p = p.replace(/^(?:%DOWNLOADS%|\$DOWNLOADS\b)/i, downloads);
    p = p.replace(/^(?:%PICTURES%|\$PICTURES\b)/i, pictures);
    p = p.replace(/^(?:%VIDEOS%|\$VIDEOS\b)/i, videos);
    p = p.replace(/^(?:%MUSIC%|\$MUSIC\b)/i, music);

    // If path points to home/<KnownFolder>[/rest] and that folder is missing/empty while OneDrive equivalent has files, remap cleanly
    const homeNorm = path.resolve(home);
    const pNorm = path.isAbsolute(p) ? path.resolve(p) : '';
    if (pNorm && pNorm.toLowerCase().startsWith(homeNorm.toLowerCase() + path.sep.toLowerCase())) {
        const rel = pNorm.slice(homeNorm.length + 1);
        const sepIdx = rel.search(/[\\/]/);
        const firstSeg = (sepIdx === -1 ? rel : rel.slice(0, sepIdx)).toLowerCase();
        const restSeg = sepIdx === -1 ? '' : rel.slice(sepIdx + 1);
        const mappedKey = USER_FOLDER_ALIAS_MAP[firstSeg];
        if (mappedKey && folders[mappedKey]) {
            const directPath = path.join(homeNorm, sepIdx === -1 ? rel : rel.slice(0, sepIdx));
            const smartPath = folders[mappedKey];
            if (smartPath.toLowerCase() !== directPath.toLowerCase() && !dirHasEntries(directPath) && dirHasEntries(smartPath)) {
                p = restSeg ? path.join(smartPath, restSeg) : smartPath;
            }
        }
        return path.resolve(p);
    }
    return p;
}

function editDistanceLeq1Or2(a, b) {
    if (a === b) return 0;
    const m = a.length;
    const n = b.length;
    if (Math.abs(m - n) > 2) return 99;
    const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
    for (let i = 0; i <= m; i++) dp[i][0] = i;
    for (let j = 0; j <= n; j++) dp[0][j] = j;
    for (let i = 1; i <= m; i++) {
        for (let j = 1; j <= n; j++) {
            const cost = a[i - 1] === b[j - 1] ? 0 : 1;
            dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
        }
    }
    return dp[m][n];
}

function resolveWorkspacePath(workspaceRoot, targetPath, registeredProjects = []) {
    const root = path.resolve(workspaceRoot || os.homedir());
    const rawStr = String(targetPath || '').trim();
    if (rawStr.startsWith('@') && Array.isArray(registeredProjects) && registeredProjects.length > 0) {
        const cleaned = rawStr.slice(1).replace(/\\/g, '/');
        const slashIdx = cleaned.indexOf('/');
        const projName = (slashIdx === -1 ? cleaned : cleaned.slice(0, slashIdx)).trim().toLowerCase();
        const subPart = slashIdx === -1 ? '' : cleaned.slice(slashIdx + 1).replace(/^\/+/, '');
        const matchedProj = registeredProjects.find((p) => {
            if (!p || !p.path) return false;
            const n = String(p.name || '').trim().toLowerCase();
            const b = path.basename(String(p.path)).trim().toLowerCase();
            return n === projName || b === projName;
        });
        if (matchedProj) {
            return subPart ? path.resolve(matchedProj.path, subPart) : path.resolve(matchedProj.path);
        }
    }
    const expanded = expandUserVariables(rawStr);
    if (!expanded || expanded === '.' || expanded === './') return root;
    if (path.isAbsolute(expanded)) return path.resolve(expanded);

    const directResolved = path.resolve(root, expanded);
    if (fs.existsSync(directResolved)) return directResolved;

    // Resolve bare user folder aliases/typos (e.g. "downloads", "downlods", "gambar", "pictures/foo.png")
    const slashNorm = expanded.replace(/\\/g, '/').replace(/^\.\//, '');
    const firstSlash = slashNorm.indexOf('/');
    const firstSeg = (firstSlash === -1 ? slashNorm : slashNorm.slice(0, firstSlash)).trim();
    const restSeg = firstSlash === -1 ? '' : slashNorm.slice(firstSlash + 1);
    const aliasKey = USER_FOLDER_ALIAS_MAP[firstSeg.toLowerCase()];
    if (aliasKey) {
        const folders = getSmartUserFolders();
        const baseFolder = folders[aliasKey];
        if (baseFolder) {
            return restSeg ? path.resolve(baseFolder, restSeg) : path.resolve(baseFolder);
        }
    }

    // Check case-insensitive / minor-typo match against registered projects
    if (Array.isArray(registeredProjects) && registeredProjects.length > 0 && !restSeg.includes('..')) {
        const segLow = firstSeg.toLowerCase();
        const projMatch = registeredProjects.find((p) => {
            if (!p || !p.path) return false;
            const pn = String(p.name || '').trim().toLowerCase();
            const pb = path.basename(String(p.path)).trim().toLowerCase();
            return pn === segLow || pb === segLow;
        });
        if (projMatch) {
            return restSeg ? path.resolve(projMatch.path, restSeg) : path.resolve(projMatch.path);
        }
    }

    // Check case-insensitive / minor-typo match inside immediate subdirectories of workspaceRoot
    try {
        if (fs.existsSync(root) && fs.statSync(root).isDirectory()) {
            const entries = fs.readdirSync(root, { withFileTypes: true }).filter(e => !IGNORE_DIRS.has(e.name));
            const segLow = firstSeg.toLowerCase();
            let match = entries.find(e => e.name.toLowerCase() === segLow);
            if (!match && segLow.length >= 4) {
                match = entries.find(e => e.isDirectory() && editDistanceLeq1Or2(e.name.toLowerCase(), segLow) <= 1);
            }
            if (match) {
                return restSeg ? path.resolve(root, match.name, restSeg) : path.resolve(root, match.name);
            }
        }
    } catch (_) {}

    return directResolved;
}

function computeLineDiffStats(oldText, newText) {
    const aRaw = oldText ? String(oldText).replace(/\r\n/g, '\n').split('\n') : [];
    const bRaw = newText ? String(newText).replace(/\r\n/g, '\n').split('\n') : [];
    if (aRaw.length === 0) return { added: bRaw.length, removed: 0 };
    if (bRaw.length === 0) return { added: 0, removed: aRaw.length };
    if (oldText === newText) return { added: 0, removed: 0 };

    // Fast exact DP LCS for reasonable file sizes
    if (aRaw.length <= 450 && bRaw.length <= 450) {
        const m = aRaw.length;
        const n = bRaw.length;
        const dp = new Int32Array((m + 1) * (n + 1));
        for (let i = 1; i <= m; i++) {
            for (let j = 1; j <= n; j++) {
                if (aRaw[i - 1] === bRaw[j - 1]) {
                    dp[i * (n + 1) + j] = dp[(i - 1) * (n + 1) + (j - 1)] + 1;
                } else {
                    const up = dp[(i - 1) * (n + 1) + j];
                    const left = dp[i * (n + 1) + (j - 1)];
                    dp[i * (n + 1) + j] = up > left ? up : left;
                }
            }
        }
        const common = dp[m * (n + 1) + n];
        return { added: Math.max(0, n - common), removed: Math.max(0, m - common) };
    }

    // Frequency multiset fallback for large files
    const counts = new Map();
    for (const ln of aRaw) counts.set(ln, (counts.get(ln) || 0) + 1);
    let common = 0;
    for (const ln of bRaw) {
        const c = counts.get(ln) || 0;
        if (c > 0) {
            common++;
            counts.set(ln, c - 1);
        }
    }
    return { added: Math.max(0, bRaw.length - common), removed: Math.max(0, aRaw.length - common) };
}

function extractDocxPlainText(filePath) {
    const res = extractDocx(filePath);
    if (res && res.ok) return res.text;
    return `[Error extracting DOCX: ${res?.message || 'unknown error'}]`;
}

// --- Cached Universal Project Indexer (@ mentions) & Explorer Tree ---
const walkCache = new Map();
const WALK_CACHE_TTL_MS = 15000;

function walkProject(rootDir, maxFiles = 1500, maxDepth = 5) {
    const root = path.resolve(rootDir || os.homedir());
    const isHome = root.toLowerCase() === path.resolve(os.homedir()).toLowerCase();
    const effMaxFiles = isHome ? Math.min(maxFiles, 500) : maxFiles;
    const effMaxDepth = isHome ? Math.min(maxDepth, 3) : maxDepth;

    const cacheKey = `${root}|${effMaxFiles}|${effMaxDepth}`;
    const hit = walkCache.get(cacheKey);
    if (hit && Date.now() - hit.ts < WALK_CACHE_TTL_MS) {
        return hit.items;
    }

    const items = [];
    const stack = [{ dir: root, depth: 0 }];

    while (stack.length > 0 && items.length < effMaxFiles) {
        const { dir: cur, depth } = stack.pop();
        let entries;
        try {
            entries = fs.readdirSync(cur, { withFileTypes: true });
        } catch (_) {
            continue;
        }
        entries.sort((a, b) => a.name.localeCompare(b.name));
        for (const ent of entries) {
            if (items.length >= effMaxFiles) break;
            if (IGNORE_DIRS.has(ent.name)) continue;
            if (isHome && (HOME_PRUNE_DIRS.has(ent.name) || ent.name.startsWith('.'))) continue;
            const full = path.join(cur, ent.name);
            const rel = path.relative(root, full).replace(/\\/g, '/');
            if (ent.isDirectory()) {
                items.push({
                    type: 'folder',
                    tag: rel + '/',
                    label: ent.name + '/',
                    path: rel + '/',
                    size: 0,
                    description: 'Folder project',
                });
                if (depth < effMaxDepth) {
                    stack.push({ dir: full, depth: depth + 1 });
                }
            } else if (ent.isFile()) {
                let sz = 0;
                try { sz = fs.statSync(full).size; } catch (_) {}
                items.push({
                    type: 'file',
                    tag: rel,
                    label: path.basename(rel),
                    path: rel,
                    size: sz,
                    description: rel,
                });
            }
        }
    }
    walkCache.set(cacheKey, { ts: Date.now(), items });
    return items;
}

function getWorkspaceTree(rootDir, maxDepth = 2, currentDepth = 0) {
    const root = path.resolve(rootDir || os.homedir());
    const isHome = root.toLowerCase() === path.resolve(os.homedir()).toLowerCase();
    const effMaxDepth = isHome ? Math.min(maxDepth, 1) : maxDepth;
    if (!fs.existsSync(root) || currentDepth > effMaxDepth) return [];
    let entries = [];
    try {
        entries = fs.readdirSync(root, { withFileTypes: true });
    } catch (_) {
        return [];
    }
    entries.sort((a, b) => {
        if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
        return a.name.localeCompare(b.name);
    });
    const out = [];
    for (const ent of entries.slice(0, 100)) {
        if (IGNORE_DIRS.has(ent.name)) continue;
        if (isHome && (HOME_PRUNE_DIRS.has(ent.name) || ent.name.startsWith('.'))) continue;
        const full = path.join(root, ent.name);
        if (ent.isDirectory()) {
            out.push({
                name: ent.name,
                path: full,
                type: 'folder',
                children: currentDepth < effMaxDepth ? getWorkspaceTree(full, effMaxDepth, currentDepth + 1) : [],
            });
        } else if (ent.isFile()) {
            let size = 0;
            try { size = fs.statSync(full).size; } catch (_) {}
            out.push({ name: ent.name, path: full, type: 'file', size });
        }
    }
    return out;
}

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.bmp', '.ico']);
const VIDEO_EXT = new Set(['.mp4', '.webm', '.mov', '.mkv', '.avi']);
const AUDIO_EXT = new Set(['.mp3', '.wav', '.ogg', '.m4a', '.flac']);

function readWorkspaceFilePreview(workspaceRoot, filePath, registeredProjects = []) {
    const target = resolveWorkspacePath(workspaceRoot, filePath, registeredProjects);
    if (!fs.existsSync(target)) throw new Error('File or folder not found: ' + target);
    const st = fs.statSync(target);
    const rootResolved = path.resolve(workspaceRoot || os.homedir());
    const relPath = path.relative(rootResolved, target).replace(/\\/g, '/');
    const rawUrl = `/api/workspace/file-raw?path=${encodeURIComponent(target)}`;

    if (st.isDirectory()) {
        let entries = [];
        try {
            entries = fs.readdirSync(target, { withFileTypes: true })
                .filter(e => !IGNORE_DIRS.has(e.name))
                .map((e) => {
                    const full = path.join(target, e.name);
                    let size = 0;
                    let mtime = 0;
                    try {
                        const s = fs.statSync(full);
                        size = s.size;
                        mtime = s.mtimeMs;
                    } catch (_) {}
                    return {
                        name: e.name,
                        path: full,
                        type: e.isDirectory() ? 'folder' : 'file',
                        size,
                        mtime,
                    };
                })
                .sort((a, b) => (a.type !== b.type ? (a.type === 'folder' ? -1 : 1) : a.name.localeCompare(b.name)));
        } catch (_) {}
        return {
            path: target,
            relPath: relPath || '.',
            dirPath: target,
            name: path.basename(target) || target,
            ext: '',
            kind: 'folder',
            binary: false,
            size: 0,
            mtime: st.mtimeMs,
            entries: entries.slice(0, 300),
            content: '',
        };
    }

    const ext = path.extname(target).toLowerCase();
    const baseMeta = {
        path: target,
        relPath,
        dirPath: path.dirname(target),
        name: path.basename(target),
        ext,
        size: st.size,
        mtime: st.mtimeMs,
        rawUrl,
    };

    if (IMAGE_EXT.has(ext)) {
        return { ...baseMeta, kind: 'image', binary: true, content: '' };
    }
    if (VIDEO_EXT.has(ext)) {
        return { ...baseMeta, kind: 'video', binary: true, content: '' };
    }
    if (AUDIO_EXT.has(ext)) {
        return { ...baseMeta, kind: 'audio', binary: true, content: '' };
    }
    if (ext === '.pdf') {
        const pdfRes = extractDocument(target);
        return { ...baseMeta, kind: 'pdf', binary: true, content: pdfRes.ok ? pdfRes.text.slice(0, 80000) : '' };
    }
    if (ext === '.docx' || ext === '.xlsx' || ext === '.pptx') {
        const docRes = extractDocument(target);
        return { ...baseMeta, kind: ext.slice(1), binary: false, content: docRes.ok ? docRes.text.slice(0, 80000) : `[${docRes.message || 'Unable to extract document'}]` };
    }
    if (SKIP_BINARY_EXT.has(ext)) {
        return { ...baseMeta, kind: 'binary', binary: true, content: `[Binary file: ${st.size} bytes]` };
    }

    let kind = 'code';
    if (ext === '.md' || ext === '.markdown') kind = 'markdown';
    else if (ext === '.html' || ext === '.htm') kind = 'html';
    else if (ext === '.csv' || ext === '.tsv') kind = 'csv';

    return {
        ...baseMeta,
        kind,
        binary: false,
        content: fs.readFileSync(target, 'utf8').slice(0, 120000),
    };
}

function indexProjectItems(workspaceRoot, query = '', limit = 40) {
    const q = String(query || '').trim().toLowerCase();
    const special = [
        { type: 'special', tag: 'project', label: 'Entire Project Workspace', path: workspaceRoot, size: 0, description: 'Project structure and key configuration files' },
        { type: 'special', tag: 'terminal', label: 'Terminal / Shell Environment', path: workspaceRoot, size: 0, description: 'Windows & PowerShell runtime context' },
    ];
    const walked = walkProject(workspaceRoot, 1500, 4);
    const combined = [...special, ...walked];
    const filtered = q
        ? combined.filter(it => it.tag.toLowerCase().includes(q) || it.label.toLowerCase().includes(q))
        : combined;
    return filtered.slice(0, limit);
}

function buildProjectOverview(workspaceRoot, maxChars = 10000) {
    const items = walkProject(workspaceRoot, 800, 4);
    const lines = items.slice(0, 200).map(it => (it.type === 'folder' ? `[DIR] ${it.path}` : it.path));
    let out = `Workspace Root: ${workspaceRoot}\nUser Home ($USER / %USERPROFILE%): ${os.homedir()}\nTotal Indexed Entries: ${items.length}\n\nFile Tree:\n${lines.join('\n')}`;

    const keyFiles = ['package.json', 'requirements.txt', 'pyproject.toml', 'Cargo.toml', 'README.md', 'AGENTS.md'];
    for (const kf of keyFiles) {
        const full = path.join(workspaceRoot, kf);
        if (fs.existsSync(full) && out.length < maxChars) {
            try {
                const txt = fs.readFileSync(full, 'utf8').slice(0, 2000);
                out += `\n\n--- ${kf} ---\n${txt}`;
            } catch (_) {}
        }
    }
    return out.slice(0, maxChars);
}

function resolveAtMentionsContext(workspaceRoot, mentions = [], userMessage = '', registeredProjects = []) {
    const rawTags = new Set(Array.isArray(mentions) ? mentions : []);
    const regex = /@([A-Za-z0-9_.\-\/\\]+)/g;
    let m;
    while ((m = regex.exec(userMessage || '')) !== null) {
        rawTags.add(m[1]);
    }
    if (rawTags.size === 0) return '';

    const chunks = [];
    for (const tagRaw of rawTags) {
        const tag = String(tagRaw || '').trim();
        if (!tag) continue;
        if (tag.toLowerCase() === 'project') {
            chunks.push(`### @project Context\n${buildProjectOverview(workspaceRoot, 10000)}`);
            continue;
        }
        if (tag.toLowerCase() === 'terminal') {
            chunks.push(`### @terminal Context\nOS: ${os.platform()} ${os.release()}\nHome: ${os.homedir()}\nCWD: ${workspaceRoot}\nPowerShell Ready: Yes`);
            continue;
        }
        const resolved = resolveWorkspacePath(workspaceRoot, '@' + tag.replace(/\/+$/, ''), registeredProjects);
        const fallbackLocal = fs.existsSync(resolved) ? resolved : resolveWorkspacePath(workspaceRoot, tag.replace(/\/+$/, ''));
        if (!fs.existsSync(fallbackLocal)) continue;
        const st = fs.statSync(fallbackLocal);
        if (st.isDirectory()) {
            const sub = walkProject(fallbackLocal, 250, 3).slice(0, 120).map(x => x.path).join('\n');
            chunks.push(`### @${tag} (Folder)\n${sub}`);
        } else if (st.isFile()) {
            const ext = path.extname(fallbackLocal).toLowerCase();
            if (isDocumentExt(ext)) {
                const docRes = extractDocument(fallbackLocal);
                const docText = docRes.ok ? docRes.text.slice(0, 18000) : `[${docRes.code || 'DOC_ERROR'}: ${docRes.message || 'Extraction failed'}]`;
                chunks.push(`### @${tag}\n\`\`\`\n${docText}\n\`\`\``);
            } else if (SKIP_BINARY_EXT.has(ext) || IMAGE_EXT.has(ext) || VIDEO_EXT.has(ext) || AUDIO_EXT.has(ext)) {
                chunks.push(`### @${tag}\n[Media/Binary file: ${st.size} bytes (${fallbackLocal})]`);
            } else {
                const txt = fs.readFileSync(fallbackLocal, 'utf8').slice(0, 18000);
                chunks.push(`### @${tag}\n\`\`\`\n${txt}\n\`\`\``);
            }
        }
    }
    return chunks.join('\n\n');
}

// --- Global & Workspace SKILL.md Loader (/ skills) ---
function parseSkillMd(filePath, scope) {
    try {
        const raw = fs.readFileSync(filePath, 'utf8');
        let name = path.basename(path.dirname(filePath));
        let description = '';
        let body = raw;
        const fmMatch = raw.match(/^---\s*\r?\n([\s\S]*?)\r?\n---\s*\r?\n([\s\S]*)$/);
        if (fmMatch) {
            const fm = fmMatch[1];
            body = fmMatch[2];
            const nMatch = fm.match(/^name:\s*(.+)$/m);
            const dMatch = fm.match(/^description:\s*(.+)$/m);
            if (nMatch) name = nMatch[1].trim().replace(/^['"]|['"]$/g, '');
            if (dMatch) description = dMatch[1].trim().replace(/^['"]|['"]$/g, '');
        }
        return { name, scope, description, path: filePath, instructions: body.slice(0, 12000) };
    } catch (_) {
        return null;
    }
}

function listAllSkills(workspaceRoot, query = '') {
    const builtins = [
        { name: 'plan', scope: 'builtin', description: 'Create an execution & verification plan before modifying code', path: 'builtin:plan', instructions: 'Create an ordered plan first, verify dependencies, then execute step-by-step.' },
        { name: 'turbo', scope: 'builtin', description: 'Enable Turbo autonomous mode without pauses', path: 'builtin:turbo', instructions: 'Turbo autonomous execution mode enabled.' },
        { name: 'default', scope: 'builtin', description: 'Enable Default safety mode with confirmations', path: 'builtin:default', instructions: 'Default confirmation mode enabled.' },
        { name: 'admin', scope: 'builtin', description: 'Use Elevated Administrator PowerShell when required', path: 'builtin:admin', instructions: 'Use run_admin_command for tasks requiring Windows Administrator rights.' },
        { name: 'project', scope: 'builtin', description: 'Scan and inspect the entire active project structure', path: 'builtin:project', instructions: 'Inspect workspace structure using list_dir, search_files, and read_file.' },
    ];

    const roots = [
        { dir: path.join(workspaceRoot || '', '.agents', 'skills'), scope: 'workspace' },
        { dir: path.join(os.homedir(), '.shiroharu', 'skills'), scope: 'global' },
        { dir: path.join(os.homedir(), '.agents', 'skills'), scope: 'global' },
        { dir: path.join(os.homedir(), '.gemini', 'antigravity', 'builtin', 'skills'), scope: 'builtin-skill' },
    ];

    const seen = new Set(builtins.map(b => b.name.toLowerCase()));
    const all = [...builtins];

    for (const r of roots) {
        if (!r.dir || !fs.existsSync(r.dir)) continue;
        let entries = [];
        try { entries = fs.readdirSync(r.dir, { withFileTypes: true }); } catch (_) { continue; }
        for (const ent of entries) {
            if (!ent.isDirectory()) continue;
            const skillMd = path.join(r.dir, ent.name, 'SKILL.md');
            if (!fs.existsSync(skillMd)) continue;
            const parsed = parseSkillMd(skillMd, r.scope);
            if (parsed && !seen.has(parsed.name.toLowerCase())) {
                seen.add(parsed.name.toLowerCase());
                all.push(parsed);
            }
        }
    }

    const q = String(query || '').trim().toLowerCase();
    if (!q) return all;
    return all.filter(s => s.name.toLowerCase().includes(q) || (s.description || '').toLowerCase().includes(q));
}

function resolveSkillsContext(workspaceRoot, skills = [], userMessage = '') {
    const names = new Set((Array.isArray(skills) ? skills : []).map(s => String(s).toLowerCase()));
    const regex = /(?:^|\s)\/([a-zA-Z0-9_-]+)/g;
    let m;
    while ((m = regex.exec(userMessage || '')) !== null) {
        names.add(m[1].toLowerCase());
    }
    if (names.size === 0) return '';
    const available = listAllSkills(workspaceRoot, '');
    const blocks = [];
    for (const sk of available) {
        if (names.has(sk.name.toLowerCase()) && sk.instructions) {
            blocks.push(`### Active Skill: /${sk.name} (${sk.scope})\n${sk.instructions}`);
        }
    }
    return blocks.join('\n\n');
}

// --- Async Non-Blocking Local PC & PowerShell Tool Execution ---
function classifyToolRisk(tool, args = {}) {
    const crit = isCriticalAction(tool, args || {});
    if (crit.critical) {
        return {
            risk: 'critical',
            critical: true,
            category: crit.category,
            what: crit.what,
            why: crit.why,
            reason: crit.what,
        };
    }
    if (tool === 'ssh_exec') return { risk: 'exec', reason: `SSH command: ${String(args.command || '').slice(0, 100)}` };
    if (tool === 'ssh_write_file') return { risk: 'write', reason: `Write remote file: ${args.path || ''}` };
    if (tool === 'ssh_read_file' || tool === 'ssh_list_dir' || tool === 'vps_inspect') return { risk: 'read', reason: `Inspect VPS: ${args.path || 'status'}` };
    if (tool === 'download_file') return { risk: 'write', reason: `Download file: ${String(args.url || '').slice(0, 90)}` };
    if (tool === 'send_to_chat' || tool === 'attach_file' || tool === 'ask_user' || tool === 'keep_file' || tool === 'release_file' || tool === 'storage_status') {
        return { risk: 'read', reason: `Agent utility: ${tool}` };
    }
    if (tool === 'run_admin_command') return { risk: 'admin', reason: 'Elevated Administrator PowerShell (UAC)' };
    if (tool === 'run_command') return { risk: 'exec', reason: `Run command: ${String(args.command || '').slice(0, 100)}` };
    if (tool === 'open_app') return { risk: 'exec', reason: `Open target: ${String(args.target || '').slice(0, 100)}` };
    if (tool === 'write_file' || tool === 'edit_file' || tool === 'restore_file_backup' || tool === 'undo_last_edit') return { risk: 'write', reason: `Modify file: ${args.path || args.backup_id || ''}` };
    if (tool === 'delete_file') return { risk: 'delete', reason: `Delete file: ${args.path || ''}` };
    if (tool === 'web_search') return { risk: 'read', reason: `Web search: ${String(args.query || '').slice(0, 80)}` };
    if (tool === 'web_fetch_clean') return { risk: 'read', reason: `Fetch web page: ${String(args.url || '').slice(0, 90)}` };
    if (tool === 'get_file_outline') return { risk: 'read', reason: `File outline: ${args.path || ''}` };
    if (tool === 'grep_search') return { risk: 'read', reason: `Code grep: ${String(args.pattern || '').slice(0, 80)}` };
    if (tool === 'run_targeted_test') return { risk: 'exec', reason: `Run tests: ${String(args.file || args.command || 'default').slice(0, 90)}` };
    if (tool.startsWith('browser_')) return { risk: 'read', reason: `Browser ${tool.replace('browser_', '')}: ${String(args.url || args.target || args.text || args.direction || '').slice(0, 80)}` };
    if (tool === 'present_plan') return { risk: 'read', reason: `Present plan: ${String(args.title || '').slice(0, 80)}` };
    if (tool === 'brain_note' || tool === 'brain_scratch') return { risk: 'read', reason: `Save /brain staging file: ${String(args.filename || '')}` };
    if (tool === 'start_server') return { risk: 'exec', reason: `Start server: ${String(args.name || args.command || '').slice(0, 90)}` };
    if (tool === 'stop_server') return { risk: 'exec', reason: `Stop server: ${String(args.server_id || args.port || args.pid || (args.all ? 'all' : '')).slice(0, 80)}` };
    if (tool === 'list_servers' || tool === 'get_server_logs') return { risk: 'read', reason: `Inspect server: ${String(args.server_id || 'all')}` };
    if (tool === 'create_project') return { risk: 'write', reason: `Create project workspace: ${String(args.name || args.path || '')}` };
    return { risk: 'read', reason: `Inspect: ${args.path || args.pattern || 'workspace'}` };
}

function createBackupSnapshot(filePath, backupDir, recordMissing = false) {
    const existed = fs.existsSync(filePath);
    if (!backupDir || (!existed && !recordMissing)) return null;
    try {
        fs.mkdirSync(backupDir, { recursive: true });
        const id = `${Date.now()}_${Math.random().toString(16).slice(2, 7)}_${path.basename(filePath)}`;
        const snapPath = path.join(backupDir, id);
        if (existed) {
            fs.copyFileSync(filePath, snapPath);
        } else {
            fs.writeFileSync(snapPath, '', 'utf8');
        }
        fs.writeFileSync(snapPath + '.meta.json', JSON.stringify({ originalPath: filePath, existed, createdAt: Date.now() }), 'utf8');
        return id;
    } catch (_) {
        return null;
    }
}

function runPowerShellAsync(command, cwd, timeoutMs = 120000, extraDeny = [], taskOpts = {}) {
    return new Promise((resolve) => {
        if (DANGEROUS_COMMAND_PATTERNS.some(rx => rx.test(command))) {
            return resolve({ ok: false, returncode: -1, output: 'Blocked by security guard: potentially destructive OS command.' });
        }
        if (Array.isArray(extraDeny) && extraDeny.some(pat => pat && command.toLowerCase().includes(String(pat).toLowerCase()))) {
            return resolve({ ok: false, returncode: -1, output: 'Blocked by user command denylist.' });
        }
        const workdir = fs.existsSync(cwd) ? cwd : os.homedir();
        const exe = process.platform === 'win32' ? 'powershell.exe' : 'sh';
        const args = process.platform === 'win32'
            ? ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
                `[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; $OutputEncoding=[System.Text.Encoding]::UTF8; $USER = $env:USERPROFILE; ${command}`]
            : ['-c', command];

        const child = spawn(exe, args, { cwd: workdir, windowsHide: true });
        let stdout = '';
        let stderr = '';
        let settled = false;
        const taskKey = taskOpts && taskOpts.taskId ? String(taskOpts.taskId) : '';
        const trackedEntry = taskKey ? { child, pid: child.pid, cancelled: false } : null;
        if (trackedEntry) activeProcessTrees.set(taskKey, trackedEntry);

        const cleanupTrack = () => {
            if (taskKey && activeProcessTrees.get(taskKey) === trackedEntry) {
                activeProcessTrees.delete(taskKey);
            }
            if (taskOpts && taskOpts.signal && onAbort) {
                try { taskOpts.signal.removeEventListener('abort', onAbort); } catch (_) {}
            }
        };

        const onAbort = () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            killProcessTree(child.pid, child);
            cleanupTrack();
            resolve({
                ok: false,
                cancelled: true,
                returncode: -1,
                output: (stdout + '\n' + stderr + '\n[Force stopped by user]').trim().slice(0, 12000),
            });
        };

        if (taskOpts && taskOpts.signal) {
            if (taskOpts.signal.aborted) {
                return onAbort();
            }
            taskOpts.signal.addEventListener('abort', onAbort, { once: true });
        }

        const timer = setTimeout(() => {
            if (!settled) {
                settled = true;
                killProcessTree(child.pid, child);
                cleanupTrack();
                resolve({ ok: false, returncode: -1, output: (stdout + '\n' + stderr + '\n[Command timed out]').trim().slice(0, 12000) });
            }
        }, timeoutMs);

        child.stdout.on('data', (d) => {
            if (stdout.length < 32000) stdout += d.toString('utf8');
        });
        child.stderr.on('data', (d) => {
            if (stderr.length < 16000) stderr += d.toString('utf8');
        });
        child.on('error', (err) => {
            if (!settled) {
                settled = true;
                clearTimeout(timer);
                cleanupTrack();
                resolve({ ok: false, returncode: -1, output: String(err.message) });
            }
        });
        child.on('close', (code) => {
            if (!settled) {
                settled = true;
                clearTimeout(timer);
                const wasCancelled = Boolean(trackedEntry && trackedEntry.cancelled);
                cleanupTrack();
                const combined = (stdout + (stderr ? '\n' + stderr : '')).trim();
                resolve({
                    ok: !wasCancelled && code === 0,
                    cancelled: wasCancelled,
                    returncode: code ?? -1,
                    output: wasCancelled
                        ? (combined ? `${combined}\n[Force stopped by user]` : '[Force stopped by user]').slice(0, 12000)
                        : (combined.slice(0, 12000) || '(completed with empty output)'),
                });
            }
        });
    });
}

function runAdminPowerShellAsync(command, cwd, taskOpts = {}) {
    return new Promise((resolve) => {
        if (DANGEROUS_COMMAND_PATTERNS.some(rx => rx.test(command))) {
            return resolve({ ok: false, returncode: -1, output: 'Blocked by security guard: potentially destructive OS command.' });
        }
        if (process.platform !== 'win32') {
            return resolve({ ok: false, returncode: -1, output: 'UAC Administrator elevation is only supported on Windows.' });
        }
        const workdir = fs.existsSync(cwd) ? cwd : os.homedir();
        const stamp = `${Date.now()}_${Math.random().toString(16).slice(2, 8)}`;
        const tmpDir = os.tmpdir();
        const ps1 = path.join(tmpDir, `sh_admin_${stamp}.ps1`);
        const out = path.join(tmpDir, `sh_admin_${stamp}.out`);
        const codeFile = path.join(tmpDir, `sh_admin_${stamp}.code`);

        const scriptBody = [
            '$ErrorActionPreference = "Continue"',
            '$USER = $env:USERPROFILE',
            `Set-Location -LiteralPath '${workdir.replace(/'/g, "''")}'`,
            'try {',
            `    $res = (& { ${command} } *>&1 | Out-String)`,
            `    [System.IO.File]::WriteAllText('${out.replace(/'/g, "''")}', $res, [System.Text.Encoding]::UTF8)`,
            '    $ec = if ($LASTEXITCODE -ne $null) { $LASTEXITCODE } else { 0 }',
            `    [System.IO.File]::WriteAllText('${codeFile.replace(/'/g, "''")}', "$ec")`,
            '} catch {',
            `    [System.IO.File]::WriteAllText('${out.replace(/'/g, "''")}', ($_ | Out-String), [System.Text.Encoding]::UTF8)`,
            `    [System.IO.File]::WriteAllText('${codeFile.replace(/'/g, "''")}', "1")`,
            '}',
        ].join('\r\n');

        fs.writeFileSync(ps1, scriptBody, 'utf8');
        const launch = `Start-Process powershell.exe -Verb RunAs -Wait -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File','${ps1.replace(/'/g, "''")}'`;
        const child = spawn('powershell.exe', ['-NoProfile', '-Command', launch], { windowsHide: true });
        let settled = false;
        const taskKey = taskOpts && taskOpts.taskId ? String(taskOpts.taskId) : '';
        const trackedEntry = taskKey ? { child, pid: child.pid, cancelled: false } : null;
        if (trackedEntry) activeProcessTrees.set(taskKey, trackedEntry);

        const cleanup = () => {
            if (taskKey && activeProcessTrees.get(taskKey) === trackedEntry) {
                activeProcessTrees.delete(taskKey);
            }
            if (taskOpts && taskOpts.signal && onAbort) {
                try { taskOpts.signal.removeEventListener('abort', onAbort); } catch (_) {}
            }
            [ps1, out, codeFile].forEach(f => { try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch (_) {} });
        };

        const onAbort = () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            killProcessTree(child.pid, child);
            cleanup();
            resolve({ ok: false, cancelled: true, returncode: -1, output: '[Administrator command force stopped by user]' });
        };

        if (taskOpts && taskOpts.signal) {
            if (taskOpts.signal.aborted) return onAbort();
            taskOpts.signal.addEventListener('abort', onAbort, { once: true });
        }

        const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            killProcessTree(child.pid, child);
            cleanup();
            resolve({ ok: false, returncode: -1, output: 'Administrator command timed out.' });
        }, 180000);

        child.on('close', (status) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            const wasCancelled = Boolean(trackedEntry && trackedEntry.cancelled);
            try {
                if (wasCancelled) {
                    resolve({ ok: false, cancelled: true, returncode: -1, output: '[Administrator command force stopped by user]' });
                    return;
                }
                if (status !== 0 && !fs.existsSync(codeFile)) {
                    resolve({ ok: false, returncode: -1, output: 'Administrator UAC prompt cancelled or denied by user.' });
                    return;
                }
                const output = fs.existsSync(out) ? fs.readFileSync(out, 'utf8').trim() : '(completed with empty output)';
                const rc = fs.existsSync(codeFile) ? parseInt(fs.readFileSync(codeFile, 'utf8').trim(), 10) : 0;
                resolve({ ok: rc === 0, returncode: Number.isNaN(rc) ? 1 : rc, output: output.slice(0, 12000) });
            } finally {
                cleanup();
            }
        });
    });
}

async function executeLocalToolAsync(tool, args = {}, workspaceRoot, options = {}) {
    const backupDir = options.autoSnapshots ? options.backupDir : null;
    const timeoutMs = (options.timeoutSec || 120) * 1000;
    const projects = Array.isArray(options.registeredProjects) ? options.registeredProjects : [];
    try {
        if (options.enforceCriticalGuardrail && !options.approvedCritical) {
            const crit = isCriticalAction(tool, args || {});
            if (crit.critical) {
                return { ok: false, cancelled: true, requires_approval: true, approval: crit, output: `Critical approval required: ${crit.what}` };
            }
        }
        if (tool === 'run_command' || tool === 'run_admin_command') {
            const browserCheck = isBrowserLaunchCommand(args.command);
            if (browserCheck.blocked) {
                return { ok: false, output: browserCheck.message };
            }
        }
        if (tool === 'list_dir') {
            const target = resolveWorkspacePath(workspaceRoot, args.path || '.', projects);
            if (!fs.existsSync(target)) {
                const uf = getSmartUserFolders();
                return {
                    ok: false,
                    output: `Folder not found: ${target}\nAvailable real folders:\n- Workspace: ${workspaceRoot}\n- Desktop: ${uf.desktop}\n- Downloads: ${uf.downloads}\n- Pictures: ${uf.pictures}\n- Documents: ${uf.documents}\n- Home: ${uf.home}`,
                };
            }
            const entries = fs.readdirSync(target, { withFileTypes: true }).filter(e => !IGNORE_DIRS.has(e.name));
            const lines = entries.slice(0, 300).map(e => (e.isDirectory() ? `[DIR]  ${e.name}/` : `[FILE] ${e.name}`));
            return { ok: true, output: `Contents of ${target} (${lines.length} entries):\n` + lines.join('\n') };
        }
        if (tool === 'search_files') {
            const pattern = String(args.pattern || '').toLowerCase();
            const target = resolveWorkspacePath(workspaceRoot, args.path || '.', projects);
            if (!fs.existsSync(target)) {
                const uf = getSmartUserFolders();
                return {
                    ok: false,
                    output: `Folder not found: ${target}\nAvailable real folders:\n- Workspace: ${workspaceRoot}\n- Desktop: ${uf.desktop}\n- Downloads: ${uf.downloads}\n- Pictures: ${uf.pictures}\n- Documents: ${uf.documents}\n- Home: ${uf.home}`,
                };
            }
            const items = walkProject(target, 2000, 5).filter(it => !pattern || it.path.toLowerCase().includes(pattern));
            return { ok: true, output: items.slice(0, 150).map(i => i.path).join('\n') || 'No matching files found.' };
        }
        const v2Flags = (options.agentV2 && typeof options.agentV2 === 'object') ? options.agentV2 : {};
        const checkSandbox = (rawTarget) => {
            if (options.allowFullFilesystem === false && workspaceRoot) {
                const safe = resolveSafePath(rawTarget, { workspaceRoot, allowFullFilesystem: false, sandboxDir: workspaceRoot });
                if (!safe.ok) {
                    return { ok: false, code: 'OUT_OF_WORKSPACE', message: safe.error, hint: 'Keep paths within the active workspace directory.', output: safe.error };
                }
            }
            return null;
        };

        if (tool === 'get_file_outline') {
            const target = resolveWorkspacePath(workspaceRoot, args.path, projects);
            const sbErr = checkSandbox(target);
            if (sbErr) return sbErr;
            const res = getFileOutline(target, { maxSymbols: args.max_symbols || 400, workspaceRoot });
            if (!res.ok) return { ...res, output: `[${res.code || 'ERROR'}] ${res.message}${res.hint ? ' Hint: ' + res.hint : ''}` };
            return { ok: true, lines: res.lines, sha256: res.sha256, output: res.output };
        }
        if (tool === 'grep_search') {
            const target = resolveWorkspacePath(workspaceRoot, args.path || '.', projects);
            const sbErr = checkSandbox(target);
            if (sbErr) return sbErr;
            const res = await grepSearch(target, args || {});
            if (!res.ok) return { ...res, output: `[${res.code || 'ERROR'}] ${res.message}${res.hint ? ' Hint: ' + res.hint : ''}` };
            return { ok: true, totalMatches: res.totalMatches, fileCount: res.fileCount, truncated: res.truncated, output: res.output.slice(0, 18000) };
        }
        if (tool === 'run_targeted_test') {
            const res = await runTargetedTest({ workspaceRoot, file: args.file || '', command: args.command || '' });
            if (!res.ok) return { ...res, output: res.output || `[${res.code || 'ERROR'}] ${res.message}${res.hint ? ' Hint: ' + res.hint : ''}` };
            return res;
        }
        if (tool === 'read_file') {
            const target = resolveWorkspacePath(workspaceRoot, args.path, projects);
            const sbErr = checkSandbox(target);
            if (sbErr) return sbErr;
            if (!fs.existsSync(target)) {
                return { ok: false, code: 'NO_MATCH', message: `File not found: ${target}`, hint: 'Use search_files or list_dir to check the path.', output: `File not found: ${target}` };
            }
            const st = fs.statSync(target);
            if (!st.isFile()) {
                return { ok: false, code: 'NO_MATCH', message: `Path is a directory, not a file: ${target}`, hint: 'Use list_dir on directories.', output: `Path is a directory: ${target}` };
            }
            const ext = path.extname(target).toLowerCase();
            const useDocExt = v2Flags.docExtractors !== false;
            const explicitRange = Boolean(args.start_line || args.end_line || (Array.isArray(args.ranges) && args.ranges.length > 0));

            // 1. Document extractors (.pdf, .docx, .xlsx, .pptx) BEFORE any utf8 read
            if (useDocExt && isDocumentExt(ext)) {
                const docRes = extractDocument(target, { sheet: args.sheet || '', range: args.range || '', pages: args.pages || '' });
                if (!docRes.ok) {
                    const msg = `[${docRes.code || 'BINARY_FILE'}] ${docRes.message}${docRes.hint ? ' Hint: ' + docRes.hint : ''}`;
                    return { ok: false, code: docRes.code || 'BINARY_FILE', message: docRes.message, hint: docRes.hint || '', output: msg };
                }
                const docLines = String(docRes.text || '').split(/\r?\n/);
                const start = Math.max(1, parseInt(args.start_line || 1, 10));
                const end = Math.min(docLines.length, parseInt(args.end_line || Math.min(docLines.length, start + 349), 10));
                const slice = docLines.slice(start - 1, end).map((ln, idx) => `${String(start + idx).padStart(4)}| ${ln}`).join('\n');
                return { ok: true, lineCount: docLines.length, output: `File: ${target}\n${slice}\n[lines ${start}-${end} of ${docLines.length}]`.slice(0, 20000) };
            }

            // 2. Large tabular/JSON smart preview when no explicit range requested
            if (useDocExt && isTabularExt(ext) && !explicitRange && args.mode !== 'full') {
                const tabRes = extractDocument(target);
                if (tabRes && tabRes.ok && tabRes.isPreview) {
                    return { ok: true, output: `File: ${target}\n${tabRes.text}`.slice(0, 20000) };
                }
            }

            // 3. Reject unknown binary files (NUL byte sniff)
            if (SKIP_BINARY_EXT.has(ext) || hasNulBytes(target)) {
                const msg = `[BINARY_FILE] Cannot read binary file as text: ${path.basename(target)} (${st.size} bytes).`;
                return { ok: false, code: 'BINARY_FILE', message: msg, hint: 'Only text files and .pdf/.docx/.xlsx/.pptx documents are readable.', output: msg };
            }

            const rawBuf = fs.readFileSync(target);
            const sha8 = crypto.createHash('sha256').update(rawBuf).digest('hex').slice(0, 8);
            const content = rawBuf.toString('utf8');
            const lines = content.replace(/\r\n/g, '\n').split('\n');
            const totalLines = lines.length;
            const mode = String(args.mode || 'auto').toLowerCase();

            // Outline-only mode
            if (mode === 'outline') {
                const ol = getFileOutline(target, { workspaceRoot });
                return ol.ok ? { ok: true, lineCount: totalLines, sha256: ol.sha256, output: ol.output } : { ...ol, output: ol.message };
            }

            // Multi-range reading: max 6 ranges, merge overlapping/adjacent (gap <= 3), cap 600 lines
            if (Array.isArray(args.ranges) && args.ranges.length > 0) {
                const parsed = args.ranges
                    .slice(0, 6)
                    .map(r => (Array.isArray(r) ? [parseInt(r[0], 10), parseInt(r[1], 10)] : null))
                    .filter(r => r && Number.isFinite(r[0]) && Number.isFinite(r[1]))
                    .map(([a, b]) => [Math.max(1, Math.min(a, b)), Math.min(totalLines, Math.max(a, b))])
                    .sort((a, b) => a[0] - b[0]);

                const merged = [];
                for (const rng of parsed) {
                    if (merged.length > 0 && rng[0] <= merged[merged.length - 1][1] + 3) {
                        merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], rng[1]);
                    } else {
                        merged.push([...rng]);
                    }
                }
                let budget = 600;
                const blocks = [];
                const renderedRanges = [];
                for (const [s, e] of merged) {
                    if (budget <= 0) break;
                    const effEnd = Math.min(e, s + budget - 1);
                    const chunk = lines.slice(s - 1, effEnd).map((ln, idx) => `${String(s + idx).padStart(4)}| ${ln}`).join('\n');
                    blocks.push(`--- lines ${s}-${effEnd} ---\n${chunk}`);
                    renderedRanges.push(`${s}-${effEnd}`);
                    budget -= (effEnd - s + 1);
                }
                return {
                    ok: true,
                    lineCount: totalLines,
                    output: `File: ${target}\n${blocks.join('\n\n')}\n[lines ${renderedRanges.join(', ')} of ${totalLines}, sha=${sha8}]`.slice(0, 24000),
                };
            }

            // Auto-mode for large files (> 600 lines) with no explicit range: first 120 lines + outline
            if (mode === 'auto' && !explicitRange && totalLines > 600 && v2Flags.outline !== false) {
                const headEnd = Math.min(totalLines, 120);
                const headSlice = lines.slice(0, headEnd).map((ln, idx) => `${String(idx + 1).padStart(4)}| ${ln}`).join('\n');
                const ol = getFileOutline(target, { maxSymbols: 200, workspaceRoot });
                const outlineBlock = ol && ol.ok ? `\n\n--- File Outline (remaining ${totalLines - headEnd} lines) ---\n${ol.output}` : '';
                return {
                    ok: true,
                    lineCount: totalLines,
                    autoOutlined: true,
                    output: `File: ${target}\n${headSlice}${outlineBlock}\n[lines 1-${headEnd} of ${totalLines}, sha=${sha8} | use ranges: [[start,end]] to read specific sections]`.slice(0, 18000),
                };
            }

            // Standard range / default 350-line window
            const start = Math.max(1, parseInt(args.start_line || 1, 10));
            const defaultSpan = mode === 'full' ? Math.min(totalLines, start + 599) : Math.min(totalLines, start + 349);
            const end = Math.min(totalLines, parseInt(args.end_line || defaultSpan, 10));
            const slice = lines.slice(start - 1, end).map((ln, idx) => `${String(start + idx).padStart(4)}| ${ln}`).join('\n');
            return {
                ok: true,
                lineCount: totalLines,
                output: `File: ${target}\n${slice}\n[lines ${start}-${end} of ${totalLines}, sha=${sha8}]`.slice(0, 20000),
            };
        }
        if (tool === 'write_file') {
            const target = resolveWorkspacePath(workspaceRoot, args.path, projects);
            const sbErr = checkSandbox(target);
            if (sbErr) return sbErr;
            const existed = fs.existsSync(target);
            const oldContent = existed ? fs.readFileSync(target, 'utf8') : '';
            const newContent = String(args.content ?? '');
            const diffStats = computeLineDiffStats(oldContent, newContent);
            const backupId = createBackupSnapshot(target, backupDir, true);
            fs.mkdirSync(path.dirname(target), { recursive: true });
            const tmpPath = `${target}.tmp-${crypto.randomBytes(4).toString('hex')}`;
            const fd = fs.openSync(tmpPath, 'w');
            try {
                fs.writeFileSync(fd, newContent, 'utf8');
                fs.fsyncSync(fd);
            } finally {
                fs.closeSync(fd);
            }
            fs.renameSync(tmpPath, target);
            if (options.storageManager && options.storageManager.isInsideManagedRoots(target)) {
                options.storageManager.registerExisting(target, 'ephemeral', options.sessionId || 'default', options.taskId || '');
            }
            walkCache.clear();
            invalidateOutlineCache(target);
            const relPath = path.relative(path.resolve(workspaceRoot || os.homedir()), target).replace(/\\/g, '/');
            const newSha = crypto.createHash('sha256').update(newContent, 'utf8').digest('hex');
            let verifySuffix = '';
            if (v2Flags.autoVerify !== false) {
                const vRes = await verifyEditedFile(target, { workspaceRoot });
                if (vRes && vRes.summary) verifySuffix = `\n${vRes.summary}`;
            }
            return {
                ok: true,
                backup_id: backupId,
                newSha256: newSha,
                output: `Successfully wrote file: ${target} (+${diffStats.added} -${diffStats.removed}) [sha=${newSha.slice(0, 8)}]${verifySuffix}`,
                changed_file: {
                    path: target,
                    relPath,
                    action: existed ? 'modified' : 'created',
                    added: diffStats.added,
                    removed: diffStats.removed,
                    oldContent: oldContent.slice(0, 120000),
                    newContent: newContent.slice(0, 120000),
                },
            };
        }
        if (tool === 'edit_file') {
            const target = resolveWorkspacePath(workspaceRoot, args.path, projects);
            const sbErr = checkSandbox(target);
            if (sbErr) return sbErr;
            if (!fs.existsSync(target)) {
                return { ok: false, code: 'NO_MATCH', message: `File not found: ${target}`, hint: 'Use search_files or write_file to create a new file.', output: `File not found: ${target}` };
            }
            const oldTxt = fs.readFileSync(target, 'utf8');
            const relPath = path.relative(path.resolve(workspaceRoot || os.homedir()), target).replace(/\\/g, '/');
            const rawEdits = Array.isArray(args.edits) && args.edits.length > 0
                ? args.edits
                : [{ target: args.target ?? args.find ?? '', replacement: args.replacement ?? args.replace ?? '', occurrence: args.occurrence, replace_all: args.replace_all }];

            let nextTxt = '';
            let compactDiff = '';
            let diffStats = { added: 0, removed: 0 };

            if (v2Flags.tolerantEdit !== false) {
                const applied = applyMultiHunkEdits(oldTxt, rawEdits, relPath || path.basename(target));
                if (!applied.ok) {
                    const outMsg = `[${applied.code || 'NO_MATCH'}] ${applied.message}${applied.hint ? '\nHint: ' + applied.hint : ''}`;
                    return { ok: false, code: applied.code || 'NO_MATCH', message: applied.message, hint: applied.hint || '', output: outMsg };
                }
                nextTxt = applied.newContent;
                compactDiff = applied.diff;
                diffStats = computeLineDiffStats(oldTxt, nextTxt);
            } else {
                const findStr = String(rawEdits[0]?.target || '');
                if (!findStr || !oldTxt.includes(findStr)) {
                    return { ok: false, code: 'NO_MATCH', message: `Exact target snippet not found in ${target}`, output: `Exact target snippet not found in ${target}` };
                }
                nextTxt = oldTxt.replace(findStr, String(rawEdits[0]?.replacement ?? ''));
                diffStats = computeLineDiffStats(oldTxt, nextTxt);
            }

            const backupId = createBackupSnapshot(target, backupDir, true);
            const tmpPath = `${target}.tmp-${crypto.randomBytes(4).toString('hex')}`;
            const fd = fs.openSync(tmpPath, 'w');
            try {
                fs.writeFileSync(fd, nextTxt, 'utf8');
                fs.fsyncSync(fd);
            } finally {
                fs.closeSync(fd);
            }
            fs.renameSync(tmpPath, target);
            walkCache.clear();
            invalidateOutlineCache(target);
            const newSha = crypto.createHash('sha256').update(nextTxt, 'utf8').digest('hex');

            let verifySuffix = '';
            if (v2Flags.autoVerify !== false) {
                const vRes = await verifyEditedFile(target, { workspaceRoot });
                if (vRes && vRes.summary) verifySuffix = `\n${vRes.summary}`;
            }

            const diffBlock = compactDiff ? `\n${compactDiff}` : '';
            return {
                ok: true,
                backup_id: backupId,
                newSha256: newSha,
                output: `Successfully updated file: ${target} (+${diffStats.added} -${diffStats.removed}) [sha=${newSha.slice(0, 8)}]${diffBlock}${verifySuffix}`.slice(0, 12000),
                changed_file: {
                    path: target,
                    relPath,
                    action: 'modified',
                    added: diffStats.added,
                    removed: diffStats.removed,
                    oldContent: oldTxt.slice(0, 120000),
                    newContent: nextTxt.slice(0, 120000),
                },
            };
        }
        if (tool === 'delete_file') {
            const target = resolveWorkspacePath(workspaceRoot, args.path, projects);
            if (!fs.existsSync(target)) return { ok: false, output: `File not found: ${target}` };
            const backupId = createBackupSnapshot(target, backupDir, true);
            fs.unlinkSync(target);
            walkCache.clear();
            return { ok: true, backup_id: backupId, output: `Successfully deleted file: ${target}` };
        }
        if (tool === 'restore_file_backup') {
            if (!options.backupDir || !args.backup_id) return { ok: false, output: 'Missing backup_id' };
            const snapPath = path.join(options.backupDir, path.basename(String(args.backup_id)));
            const metaPath = snapPath + '.meta.json';
            if (!fs.existsSync(snapPath) || !fs.existsSync(metaPath)) {
                return { ok: false, output: `Snapshot not found: ${args.backup_id}` };
            }
            const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
            if (meta.existed === false) {
                if (fs.existsSync(meta.originalPath)) fs.unlinkSync(meta.originalPath);
                walkCache.clear();
                return { ok: true, output: `Removed newly created file ${meta.originalPath} (backup ${args.backup_id})` };
            }
            fs.mkdirSync(path.dirname(meta.originalPath), { recursive: true });
            fs.copyFileSync(snapPath, meta.originalPath);
            walkCache.clear();
            return { ok: true, output: `Restored file ${meta.originalPath} from backup ${args.backup_id}` };
        }
        if (tool === 'undo_last_edit') {
            if (!options.backupDir || !fs.existsSync(options.backupDir)) {
                return { ok: false, output: 'No edit snapshots recorded yet.' };
            }
            const targetFilter = args.path ? path.resolve(resolveWorkspacePath(workspaceRoot, args.path, projects)) : '';
            const metaFiles = fs.readdirSync(options.backupDir)
                .filter(f => f.endsWith('.meta.json'))
                .map(f => {
                    const mp = path.join(options.backupDir, f);
                    try {
                        const meta = JSON.parse(fs.readFileSync(mp, 'utf8'));
                        return { metaFile: f, metaPath: mp, snapPath: mp.slice(0, -'.meta.json'.length), meta };
                    } catch (_) {
                        return null;
                    }
                })
                .filter(Boolean)
                .sort((a, b) => (Number(b.meta.createdAt) || 0) - (Number(a.meta.createdAt) || 0));

            const chosen = targetFilter
                ? metaFiles.find(x => path.resolve(String(x.meta.originalPath || '')) === targetFilter)
                : metaFiles[0];
            if (!chosen || !fs.existsSync(chosen.snapPath)) {
                return { ok: false, output: targetFilter ? `No snapshot found for ${targetFilter}` : 'No snapshot available to undo.' };
            }
            const orig = chosen.meta.originalPath;
            if (chosen.meta.existed === false) {
                if (fs.existsSync(orig)) fs.unlinkSync(orig);
            } else {
                fs.mkdirSync(path.dirname(orig), { recursive: true });
                fs.copyFileSync(chosen.snapPath, orig);
            }
            try { fs.unlinkSync(chosen.metaPath); } catch (_) {}
            try { fs.unlinkSync(chosen.snapPath); } catch (_) {}
            walkCache.clear();
            return {
                ok: true,
                output: chosen.meta.existed === false
                    ? `Undid creation and removed ${orig}`
                    : `Undid last edit and restored ${orig}`,
            };
        }
        if (tool === 'git_status_diff') {
            const wsDir = workspaceRoot && fs.existsSync(workspaceRoot) ? path.resolve(workspaceRoot) : process.cwd();
            const gitEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' };
            const gitOpts = { cwd: wsDir, encoding: 'utf8', windowsHide: true, timeout: 10000, env: gitEnv, maxBuffer: 1024 * 1024 };
            const relArg = args.path ? String(args.path).trim() : '';
            const statusArgs = ['status', '--short', '--branch'];
            if (relArg) statusArgs.push('--', relArg);
            let statusOut = '';
            try {
                statusOut = execFileSync('git', statusArgs, gitOpts).trim();
            } catch (gitErr) {
                const errMsg = String(gitErr?.stderr || gitErr?.message || gitErr);
                return { ok: false, output: `Git error: ${errMsg.slice(0, 600)}` };
            }
            const diffArgs = ['diff'];
            if (args.staged) diffArgs.push('--cached');
            diffArgs.push('--stat');
            if (relArg) diffArgs.push('--', relArg);
            let statOut = '';
            try { statOut = execFileSync('git', diffArgs, gitOpts).trim(); } catch (_) {}
            const patchArgs = ['diff'];
            if (args.staged) patchArgs.push('--cached');
            if (relArg) patchArgs.push('--', relArg);
            let patchOut = '';
            try { patchOut = execFileSync('git', patchArgs, gitOpts).trim(); } catch (_) {}
            const sections = [
                `[Git Status]\n${statusOut || '(clean)'}`,
                statOut ? `[Diff Stat]\n${statOut}` : '',
                patchOut ? `[Unified Diff]\n${patchOut.slice(0, 12000)}` : '',
            ].filter(Boolean);
            return { ok: true, output: sections.join('\n\n').slice(0, 16000) };
        }
        if (tool === 'open_app') {
            const rawTarget = String(args.target || '').trim();
            const isUrl = /^https?:\/\//i.test(rawTarget);
            const target = isUrl ? rawTarget : resolveWorkspacePath(workspaceRoot, rawTarget, projects);
            if (!isUrl && fs.existsSync(target) && typeof options.onOpenLocalPath === 'function') {
                const errStr = await options.onOpenLocalPath(target);
                if (!errStr) {
                    return { ok: true, output: `Opened with Windows default handler: ${target}` };
                }
            }
            const openTaskOpts = { taskId: options.taskId || null, signal: options.signal || null };
            const safeTarget = String(target || rawTarget).replace(/'/g, "''");
            const firstTry = await runPowerShellAsync(`Start-Process -FilePath '${safeTarget}'`, workspaceRoot, timeoutMs, [], openTaskOpts);
            if (firstTry.ok || firstTry.cancelled) return firstTry;
            const fallbackScript = [
                `$t = '${safeTarget}'`,
                `$browsers = @("$env:ProgramFiles\\Google\\Chrome\\Application\\chrome.exe", "\${env:ProgramFiles(x86)}\\Google\\Chrome\\Application\\chrome.exe", "$env:LocalAppData\\Google\\Chrome\\Application\\chrome.exe", "\${env:ProgramFiles(x86)}\\Microsoft\\Edge\\Application\\msedge.exe", "$env:ProgramFiles\\Microsoft\\Edge\\Application\\msedge.exe") | Where-Object { Test-Path $_ }`,
                `if ($browsers -and ($t -match '^https?://' -or $t -match '\\.html?$')) { Start-Process -FilePath $browsers[0] -ArgumentList $t; Write-Output "Opened in browser: $t"; exit 0 }`,
                `cmd /c start "" "$t"`,
            ].join('; ');
            const fbTry = await runPowerShellAsync(fallbackScript, workspaceRoot, timeoutMs, [], openTaskOpts);
            return fbTry.ok ? { ok: true, output: `Opened target via Windows Shell fallback: ${target}` } : firstTry;
        }
        if (tool === 'get_system_info') {
            const uf = getSmartUserFolders();
            const info = {
                platform: os.platform(),
                release: os.release(),
                arch: os.arch(),
                username: os.userInfo().username,
                user_home: uf.home,
                desktop: uf.desktop,
                downloads: uf.downloads,
                pictures: uf.pictures,
                documents: uf.documents,
                videos: uf.videos,
                music: uf.music,
                user_folders: uf,
                workspace_root: workspaceRoot,
                is_admin: checkIsOsAdmin(),
                total_mem_gb: Math.round((os.totalmem() / (1024 ** 3)) * 10) / 10,
                free_mem_gb: Math.round((os.freemem() / (1024 ** 3)) * 10) / 10,
            };
            return { ok: true, output: JSON.stringify(info, null, 2) };
        }
        if (tool === 'run_command') {
            const targetCwd = args.cwd ? resolveWorkspacePath(workspaceRoot, args.cwd, projects) : workspaceRoot;
            const taskOpts = { taskId: options.taskId || null, signal: options.signal || null };
            if (args.background) {
                return await runBackgroundCommandAsync(
                    String(args.command || ''),
                    targetCwd,
                    options.commandDenylist,
                    taskOpts
                );
            }
            return await runPowerShellAsync(
                String(args.command || ''),
                targetCwd,
                timeoutMs,
                options.commandDenylist,
                taskOpts
            );
        }
        if (tool === 'start_server') {
            const targetCwd = args.cwd ? resolveWorkspacePath(workspaceRoot, args.cwd, projects) : workspaceRoot;
            return await startManagedServer({
                command: String(args.command || ''),
                cwd: targetCwd,
                name: String(args.name || '').trim(),
                port: args.port ? parseInt(args.port, 10) : null,
                healthUrl: String(args.health_url || '').trim(),
                extraDeny: options.commandDenylist,
                taskId: options.taskId || null,
            });
        }
        if (tool === 'list_servers') {
            return listManagedServers();
        }
        if (tool === 'get_server_logs') {
            return getManagedServerLogs(args.server_id, args.tail_chars);
        }
        if (tool === 'stop_server') {
            return await stopManagedServer({
                serverId: args.server_id,
                pid: args.pid,
                port: args.port,
                all: Boolean(args.all),
            });
        }
        if (tool === 'run_admin_command') {
            return await runAdminPowerShellAsync(
                String(args.command || ''),
                args.cwd ? resolveWorkspacePath(workspaceRoot, args.cwd, projects) : workspaceRoot,
                { taskId: options.taskId || null, signal: options.signal || null }
            );
        }
        return { ok: false, output: `Unknown tool: ${tool}` };
    } catch (err) {
        return { ok: false, output: `Error ${tool}: ${err.message}` };
    }
}

async function probeServerHealth(url, timeoutMs = 1500) {
    if (!url) return false;
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
        const res = await fetch(url, { signal: ctrl.signal });
        clearTimeout(t);
        return res.status < 500;
    } catch (_) {
        clearTimeout(t);
        return false;
    }
}

function appendRollingLog(entry, chunk) {
    const text = String(chunk || '');
    if (!text) return;
    entry.logs = (entry.logs + text).slice(-20000);
}

function startManagedServer({ command, cwd, name = '', port = null, healthUrl = '', extraDeny = [], taskId = null }) {
    return new Promise((resolve) => {
        const cmd = String(command || '').trim();
        if (!cmd) return resolve({ ok: false, output: 'Server command is empty.' });
        if (DANGEROUS_COMMAND_PATTERNS.some(rx => rx.test(cmd))) {
            return resolve({ ok: false, output: 'Blocked by security guard: potentially destructive OS command.' });
        }
        if (Array.isArray(extraDeny) && extraDeny.some(pat => pat && cmd.toLowerCase().includes(String(pat).toLowerCase()))) {
            return resolve({ ok: false, output: 'Blocked by user command denylist.' });
        }
        const workdir = fs.existsSync(cwd) ? cwd : os.homedir();
        const exe = process.platform === 'win32' ? 'powershell.exe' : 'sh';
        const args = process.platform === 'win32'
            ? ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
                `try { [Console]::OutputEncoding=[System.Text.Encoding]::UTF8 } catch {}; $OutputEncoding=[System.Text.Encoding]::UTF8; $USER = $env:USERPROFILE; ${cmd}`]
            : ['-c', cmd];

        const child = spawn(exe, args, {
            cwd: workdir,
            detached: process.platform !== 'win32',
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        const serverId = `srv_${Date.now().toString(36)}_${Math.random().toString(16).slice(2, 6)}`;
        const entry = {
            id: serverId,
            taskId: taskId ? String(taskId) : serverId,
            name: name || cmd.slice(0, 64),
            command: cmd,
            cwd: workdir,
            port: Number.isFinite(port) && port > 0 ? port : null,
            healthUrl: healthUrl || (Number.isFinite(port) && port > 0 ? `http://127.0.0.1:${port}` : ''),
            pid: child.pid || 0,
            status: 'running',
            startedAt: Date.now(),
            endedAt: null,
            exitCode: null,
            logs: '',
            child,
        };
        managedServers.set(serverId, entry);
        const tracked = { child, pid: child.pid, cancelled: false, serverId };
        activeProcessTrees.set(serverId, tracked);
        if (taskId && String(taskId) !== serverId) {
            activeProcessTrees.set(String(taskId), tracked);
        }

        let settled = false;
        let pollTimer = null;
        let maxTimer = null;

        const finish = (earlyExitCode = null, healthOk = false) => {
            if (settled) return;
            settled = true;
            if (pollTimer) clearInterval(pollTimer);
            if (maxTimer) clearTimeout(maxTimer);
            if (process.platform !== 'win32') { try { child.unref(); } catch (_) {} }
            const logPreview = entry.logs.trim().slice(-6000);
            if (earlyExitCode !== null && earlyExitCode !== 0) {
                entry.status = 'exited';
                entry.exitCode = earlyExitCode;
                entry.endedAt = Date.now();
                activeProcessTrees.delete(serverId);
                if (taskId) activeProcessTrees.delete(String(taskId));
                resolve({
                    ok: false,
                    background: false,
                    server_id: serverId,
                    pid: entry.pid,
                    status: 'exited',
                    output: `Server "${entry.name}" exited early with code ${earlyExitCode}.\n${logPreview || '(no output)'}`.trim(),
                });
                return;
            }
            const statusLine = earlyExitCode === 0 ? 'exited (code 0)' : 'running';
            const healthLine = entry.healthUrl ? `\nHealth Check (${entry.healthUrl}): ${healthOk ? 'READY' : 'starting / not yet responding'}` : '';
            resolve({
                ok: true,
                background: earlyExitCode === null,
                server_id: serverId,
                task_id: entry.taskId,
                pid: entry.pid,
                port: entry.port,
                status: earlyExitCode === null ? 'running' : 'exited',
                health_ok: healthOk,
                output: `Managed server started.\nserver_id: ${serverId}\npid: ${entry.pid}\nstatus: ${statusLine}${entry.port ? `\nport: ${entry.port}` : ''}${healthLine}\n\nStartup Logs:\n${logPreview || '(Running silently in background)'}`.trim(),
            });
        };

        child.stdout.on('data', (d) => appendRollingLog(entry, d.toString('utf8')));
        child.stderr.on('data', (d) => appendRollingLog(entry, d.toString('utf8')));
        child.on('error', (err) => {
            entry.status = 'error';
            entry.endedAt = Date.now();
            activeProcessTrees.delete(serverId);
            if (taskId) activeProcessTrees.delete(String(taskId));
            if (!settled) {
                settled = true;
                if (pollTimer) clearInterval(pollTimer);
                if (maxTimer) clearTimeout(maxTimer);
                resolve({ ok: false, background: false, server_id: serverId, output: `Failed to start server: ${err.message}` });
            }
        });
        child.on('close', (code) => {
            if (entry.status === 'running') {
                entry.status = tracked.cancelled ? 'stopped' : 'exited';
                entry.exitCode = code;
                entry.endedAt = Date.now();
            }
            activeProcessTrees.delete(serverId);
            if (taskId) activeProcessTrees.delete(String(taskId));
            finish(code, false);
        });

        if (entry.healthUrl) {
            pollTimer = setInterval(async () => {
                if (settled) return;
                const ready = await probeServerHealth(entry.healthUrl, 1200);
                if (ready) finish(null, true);
            }, 650);
        }
        maxTimer = setTimeout(async () => {
            const ready = entry.healthUrl ? await probeServerHealth(entry.healthUrl, 1200) : false;
            finish(null, ready);
        }, 3500);
    });
}

function listManagedServers() {
    const items = [];
    for (const s of managedServers.values()) {
        const uptimeSec = Math.max(0, Math.round(((s.endedAt || Date.now()) - s.startedAt) / 1000));
        items.push({
            server_id: s.id,
            name: s.name,
            command: s.command,
            pid: s.pid,
            port: s.port,
            status: s.status,
            exit_code: s.exitCode,
            uptime_sec: uptimeSec,
            log_tail: s.logs.trim().slice(-300),
        });
    }
    if (!items.length) {
        return { ok: true, servers: [], output: 'No managed servers have been started in this session.' };
    }
    const lines = items.map(it =>
        `- ${it.server_id} | status=${it.status} | pid=${it.pid}${it.port ? ` | port=${it.port}` : ''} | uptime=${it.uptime_sec}s | ${it.name}`
    );
    return { ok: true, servers: items, output: `Managed Servers (${items.length}):\n${lines.join('\n')}` };
}

function getManagedServerLogs(serverId, tailChars = 6000) {
    const id = String(serverId || '').trim();
    const s = id ? managedServers.get(id) : Array.from(managedServers.values()).reverse()[0];
    if (!s) {
        return { ok: false, output: `Server not found: ${id || '(none active)'}` };
    }
    const limit = Math.max(200, Math.min(18000, parseInt(tailChars || 6000, 10) || 6000));
    const uptimeSec = Math.max(0, Math.round(((s.endedAt || Date.now()) - s.startedAt) / 1000));
    return {
        ok: true,
        server_id: s.id,
        pid: s.pid,
        status: s.status,
        exit_code: s.exitCode,
        output: `server_id: ${s.id} | status: ${s.status} | pid: ${s.pid} | uptime: ${uptimeSec}s${s.exitCode !== null ? ` | exit_code: ${s.exitCode}` : ''}\n\nLogs:\n${s.logs.trim().slice(-limit) || '(empty log buffer)'}`,
    };
}

async function killProcessByPortWindows(port) {
    const pNum = parseInt(port, 10);
    if (!Number.isFinite(pNum) || pNum <= 0 || process.platform !== 'win32') return [];
    const res = await runPowerShellAsync(
        `$pids = @(Get-NetTCPConnection -LocalPort ${pNum} -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique); foreach ($p in $pids) { if ($p -gt 0) { taskkill /PID $p /T /F 2>$null | Out-Null; Write-Output $p } }`,
        os.homedir(),
        10000
    );
    return String(res.output || '').split(/\r?\n/).map(x => parseInt(x.trim(), 10)).filter(n => Number.isFinite(n) && n > 0);
}

async function stopManagedServer({ serverId = '', pid = null, port = null, all = false } = {}) {
    const stoppedIds = [];
    const stoppedPids = [];

    const stopEntry = (s) => {
        if (!s) return;
        const tracked = activeProcessTrees.get(s.id);
        if (tracked) tracked.cancelled = true;
        killProcessTree(s.pid, s.child);
        s.status = 'stopped';
        s.endedAt = Date.now();
        activeProcessTrees.delete(s.id);
        if (s.taskId) activeProcessTrees.delete(s.taskId);
        stoppedIds.push(s.id);
        if (s.pid) stoppedPids.push(s.pid);
    };

    if (all || String(serverId || '').trim().toLowerCase() === 'all') {
        for (const s of managedServers.values()) {
            if (s.status === 'running') stopEntry(s);
        }
    } else if (serverId) {
        const s = managedServers.get(String(serverId).trim());
        if (s) stopEntry(s);
    }

    const pidNum = pid ? parseInt(pid, 10) : 0;
    if (pidNum > 0 && !stoppedPids.includes(pidNum)) {
        for (const s of managedServers.values()) {
            if (s.pid === pidNum) stopEntry(s);
        }
        if (!stoppedPids.includes(pidNum)) {
            killProcessTree(pidNum, null);
            stoppedPids.push(pidNum);
        }
    }

    const portNum = port ? parseInt(port, 10) : 0;
    if (portNum > 0) {
        for (const s of managedServers.values()) {
            if (s.port === portNum && s.status === 'running') stopEntry(s);
        }
        const killedByPort = await killProcessByPortWindows(portNum);
        for (const kp of killedByPort) {
            if (!stoppedPids.includes(kp)) stoppedPids.push(kp);
        }
    }

    if (!stoppedIds.length && !stoppedPids.length) {
        return { ok: false, stopped_ids: [], stopped_pids: [], output: 'No matching running server or process found to stop.' };
    }
    return {
        ok: true,
        stopped_ids: stoppedIds,
        stopped_pids: stoppedPids,
        output: `Stopped server(s) cleanly. IDs: ${stoppedIds.join(', ') || '-'} | PIDs: ${stoppedPids.join(', ') || '-'}.`,
    };
}

function runBackgroundCommandAsync(command, cwd, extraDeny = [], taskOpts = {}) {
    return startManagedServer({
        command,
        cwd,
        name: String(command || '').slice(0, 64),
        extraDeny,
        taskId: taskOpts && taskOpts.taskId ? String(taskOpts.taskId) : null,
    });
}

function detectLocalChromeGoogleProfiles() {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    const candidates = [
        { browser: 'Google Chrome', userDataDir: path.join(localAppData, 'Google', 'Chrome', 'User Data') },
        { browser: 'Microsoft Edge', userDataDir: path.join(localAppData, 'Microsoft', 'Edge', 'User Data') },
        { browser: 'Brave', userDataDir: path.join(localAppData, 'BraveSoftware', 'Brave-Browser', 'User Data') },
    ];
    const seen = new Set();
    const profiles = [];

    for (const src of candidates) {
        const stateFile = path.join(src.userDataDir, 'Local State');
        if (!fs.existsSync(stateFile)) continue;
        try {
            const parsed = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
            const cache = parsed && parsed.profile && parsed.profile.info_cache;
            if (!cache || typeof cache !== 'object') continue;
            for (const [dirName, info] of Object.entries(cache)) {
                if (!info || typeof info !== 'object') continue;
                const email = String(info.user_name || '').trim();
                const name = String(info.gaia_name || info.name || '').trim();
                const picUrl = String(info.last_downloaded_gaia_picture_url_with_size || '').trim();
                const picFileName = String(info.gaia_picture_file_name || '').trim();
                let localPicturePath = '';
                if (picFileName) {
                    const candidatePic = path.join(src.userDataDir, dirName, picFileName);
                    if (fs.existsSync(candidatePic)) localPicturePath = candidatePic;
                }
                if (!localPicturePath) {
                    for (const fallbackName of ['Google Profile Picture.png', 'Edge Profile Picture.png']) {
                        const candidatePic = path.join(src.userDataDir, dirName, fallbackName);
                        if (fs.existsSync(candidatePic)) {
                            localPicturePath = candidatePic;
                            break;
                        }
                    }
                }
                if (!email || !email.includes('@')) continue;
                const key = email.toLowerCase();
                if (seen.has(key)) continue;
                seen.add(key);
                profiles.push({
                    browser: src.browser,
                    profile_dir: dirName,
                    name: name || email.split('@')[0],
                    email,
                    picture: /^https?:\/\//i.test(picUrl) ? picUrl : '',
                    local_picture_path: localPicturePath,
                });
            }
        } catch (_) {}
    }
    return profiles;
}

function findLocalChromeProfilePicture(email) {
    const target = String(email || '').trim().toLowerCase();
    if (!target) return '';
    const profiles = detectLocalChromeGoogleProfiles();
    const found = profiles.find(p => String(p.email || '').trim().toLowerCase() === target && p.local_picture_path);
    return found && fs.existsSync(found.local_picture_path) ? found.local_picture_path : '';
}

module.exports = {
    checkIsOsAdmin,
    expandUserVariables,
    getSmartUserFolders,
    resolveWorkspacePath,
    computeLineDiffStats,
    extractDocxPlainText,
    indexProjectItems,
    buildProjectOverview,
    getWorkspaceTree,
    readWorkspaceFilePreview,
    resolveAtMentionsContext,
    listAllSkills,
    resolveSkillsContext,
    classifyToolRisk,
    executeLocalToolAsync,
    runBackgroundCommandAsync,
    startManagedServer,
    listManagedServers,
    getManagedServerLogs,
    stopManagedServer,
    killProcessTree,
    cancelTrackedProcess,
    detectLocalChromeGoogleProfiles,
    findLocalChromeProfilePicture,
};
