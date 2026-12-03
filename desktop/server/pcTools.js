const fs = require('fs');
const path = require('path');
const os = require('os');
const { exec, spawn } = require('child_process');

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

function expandUserVariables(rawPath) {
    let p = String(rawPath || '').trim();
    if (!p) return '';
    const home = os.homedir();
    const desktop = path.join(home, 'Desktop');
    const docs = path.join(home, 'Documents');

    p = p.replace(/^%USERPROFILE%/i, home);
    p = p.replace(/^\$env:USERPROFILE/i, home);
    p = p.replace(/^\$\{?USER\}?\b/, home);
    p = p.replace(/^\$HOME\b/, home);
    p = p.replace(/^~(?=[\\/]|$)/, home);
    p = p.replace(/^%DESKTOP%/i, desktop);
    p = p.replace(/^\$DESKTOP\b/i, desktop);
    p = p.replace(/^%DOCUMENTS%/i, docs);
    p = p.replace(/^\$DOCUMENTS\b/i, docs);
    return p;
}

function resolveWorkspacePath(workspaceRoot, targetPath) {
    const root = path.resolve(workspaceRoot || os.homedir());
    const expanded = expandUserVariables(targetPath);
    if (!expanded || expanded === '.' || expanded === './') return root;
    if (path.isAbsolute(expanded)) return path.resolve(expanded);
    return path.resolve(root, expanded);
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

function readWorkspaceFilePreview(workspaceRoot, filePath) {
    const target = resolveWorkspacePath(workspaceRoot, filePath);
    if (!fs.existsSync(target)) throw new Error('File not found: ' + target);
    const st = fs.statSync(target);
    if (st.isDirectory()) throw new Error('Target is a directory');
    const ext = path.extname(target).toLowerCase();
    if (SKIP_BINARY_EXT.has(ext)) {
        return { path: target, binary: true, size: st.size, content: `[Binary file: ${st.size} bytes]` };
    }
    return {
        path: target,
        binary: false,
        size: st.size,
        content: fs.readFileSync(target, 'utf8').slice(0, 60000),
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

function resolveAtMentionsContext(workspaceRoot, mentions = [], userMessage = '') {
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
        const resolved = resolveWorkspacePath(workspaceRoot, tag.replace(/\/+$/, ''));
        if (!fs.existsSync(resolved)) continue;
        const st = fs.statSync(resolved);
        if (st.isDirectory()) {
            const sub = walkProject(resolved, 250, 3).slice(0, 120).map(x => x.path).join('\n');
            chunks.push(`### @${tag} (Folder)\n${sub}`);
        } else if (st.isFile()) {
            const ext = path.extname(resolved).toLowerCase();
            if (SKIP_BINARY_EXT.has(ext)) {
                chunks.push(`### @${tag}\n[Binary file: ${st.size} bytes]`);
            } else {
                const txt = fs.readFileSync(resolved, 'utf8').slice(0, 18000);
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
    if (tool === 'run_admin_command') return { risk: 'admin', reason: 'Elevated Administrator PowerShell (UAC)' };
    if (tool === 'run_command') return { risk: 'exec', reason: `Run command: ${String(args.command || '').slice(0, 100)}` };
    if (tool === 'open_app') return { risk: 'exec', reason: `Open target: ${String(args.target || '').slice(0, 100)}` };
    if (tool === 'write_file' || tool === 'edit_file' || tool === 'restore_file_backup') return { risk: 'write', reason: `Modify file: ${args.path || args.backup_id || ''}` };
    if (tool === 'delete_file') return { risk: 'delete', reason: `Delete file: ${args.path || ''}` };
    return { risk: 'read', reason: `Inspect: ${args.path || args.pattern || 'workspace'}` };
}

function createBackupSnapshot(filePath, backupDir) {
    if (!backupDir || !fs.existsSync(filePath)) return null;
    try {
        fs.mkdirSync(backupDir, { recursive: true });
        const id = `${Date.now()}_${Math.random().toString(16).slice(2, 7)}_${path.basename(filePath)}`;
        const snapPath = path.join(backupDir, id);
        fs.copyFileSync(filePath, snapPath);
        fs.writeFileSync(snapPath + '.meta.json', JSON.stringify({ originalPath: filePath, createdAt: Date.now() }), 'utf8');
        return id;
    } catch (_) {
        return null;
    }
}

function runPowerShellAsync(command, cwd, timeoutMs = 120000, extraDeny = []) {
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

        const timer = setTimeout(() => {
            if (!settled) {
                settled = true;
                try { child.kill('SIGTERM'); } catch (_) {}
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
                resolve({ ok: false, returncode: -1, output: String(err.message) });
            }
        });
        child.on('close', (code) => {
            if (!settled) {
                settled = true;
                clearTimeout(timer);
                const combined = (stdout + (stderr ? '\n' + stderr : '')).trim();
                resolve({
                    ok: code === 0,
                    returncode: code ?? -1,
                    output: combined.slice(0, 12000) || '(completed with empty output)',
                });
            }
        });
    });
}

function runAdminPowerShellAsync(command, cwd) {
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

        const cleanup = () => {
            [ps1, out, codeFile].forEach(f => { try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch (_) {} });
        };

        const timer = setTimeout(() => {
            try { child.kill('SIGTERM'); } catch (_) {}
            cleanup();
            resolve({ ok: false, returncode: -1, output: 'Administrator command timed out.' });
        }, 180000);

        child.on('close', (status) => {
            clearTimeout(timer);
            try {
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
    try {
        if (tool === 'list_dir') {
            const target = resolveWorkspacePath(workspaceRoot, args.path || '.');
            if (!fs.existsSync(target)) return { ok: false, output: `Folder not found: ${target}` };
            const entries = fs.readdirSync(target, { withFileTypes: true }).filter(e => !IGNORE_DIRS.has(e.name));
            const lines = entries.slice(0, 300).map(e => (e.isDirectory() ? `[DIR]  ${e.name}/` : `[FILE] ${e.name}`));
            return { ok: true, output: `Contents of ${target} (${lines.length} entries):\n` + lines.join('\n') };
        }
        if (tool === 'search_files') {
            const pattern = String(args.pattern || '').toLowerCase();
            const target = resolveWorkspacePath(workspaceRoot, args.path || '.');
            const items = walkProject(target, 2000, 5).filter(it => !pattern || it.path.toLowerCase().includes(pattern));
            return { ok: true, output: items.slice(0, 150).map(i => i.path).join('\n') || 'No matching files found.' };
        }
        if (tool === 'read_file') {
            const target = resolveWorkspacePath(workspaceRoot, args.path);
            if (!fs.existsSync(target)) return { ok: false, output: `File not found: ${target}` };
            const content = fs.readFileSync(target, 'utf8');
            const lines = content.split(/\r?\n/);
            const start = Math.max(1, parseInt(args.start_line || 1, 10));
            const end = Math.min(lines.length, parseInt(args.end_line || Math.min(lines.length, start + 349), 10));
            const slice = lines.slice(start - 1, end).map((ln, idx) => `${start + idx}: ${ln}`).join('\n');
            return { ok: true, output: `File: ${target} (lines ${start}-${end} of ${lines.length})\n${slice}`.slice(0, 18000) };
        }
        if (tool === 'write_file') {
            const target = resolveWorkspacePath(workspaceRoot, args.path);
            const backupId = createBackupSnapshot(target, backupDir);
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.writeFileSync(target, String(args.content ?? ''), 'utf8');
            walkCache.clear();
            return { ok: true, backup_id: backupId, output: `Successfully wrote file: ${target}` };
        }
        if (tool === 'edit_file') {
            const target = resolveWorkspacePath(workspaceRoot, args.path);
            if (!fs.existsSync(target)) return { ok: false, output: `File not found: ${target}` };
            const oldTxt = fs.readFileSync(target, 'utf8');
            const findStr = String(args.target || '');
            if (!findStr || !oldTxt.includes(findStr)) {
                return { ok: false, output: `Exact target snippet not found in ${target}` };
            }
            const backupId = createBackupSnapshot(target, backupDir);
            const nextTxt = oldTxt.replace(findStr, String(args.replacement ?? ''));
            fs.writeFileSync(target, nextTxt, 'utf8');
            return { ok: true, backup_id: backupId, output: `Successfully updated file: ${target}` };
        }
        if (tool === 'delete_file') {
            const target = resolveWorkspacePath(workspaceRoot, args.path);
            if (!fs.existsSync(target)) return { ok: false, output: `File not found: ${target}` };
            const backupId = createBackupSnapshot(target, backupDir);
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
            fs.mkdirSync(path.dirname(meta.originalPath), { recursive: true });
            fs.copyFileSync(snapPath, meta.originalPath);
            return { ok: true, output: `Restored file ${meta.originalPath} from backup ${args.backup_id}` };
        }
        if (tool === 'open_app') {
            const target = resolveWorkspacePath(workspaceRoot, args.target || '');
            const safeTarget = String(target || args.target || '').replace(/'/g, "''");
            return await runPowerShellAsync(`Start-Process -FilePath '${safeTarget}'`, workspaceRoot, timeoutMs);
        }
        if (tool === 'get_system_info') {
            const info = {
                platform: os.platform(),
                release: os.release(),
                arch: os.arch(),
                username: os.userInfo().username,
                user_home: os.homedir(),
                desktop: path.join(os.homedir(), 'Desktop'),
                documents: path.join(os.homedir(), 'Documents'),
                workspace_root: workspaceRoot,
                is_admin: checkIsOsAdmin(),
                total_mem_gb: Math.round((os.totalmem() / (1024 ** 3)) * 10) / 10,
                free_mem_gb: Math.round((os.freemem() / (1024 ** 3)) * 10) / 10,
            };
            return { ok: true, output: JSON.stringify(info, null, 2) };
        }
        if (tool === 'run_command') {
            return await runPowerShellAsync(
                String(args.command || ''),
                args.cwd ? resolveWorkspacePath(workspaceRoot, args.cwd) : workspaceRoot,
                timeoutMs,
                options.commandDenylist
            );
        }
        if (tool === 'run_admin_command') {
            return await runAdminPowerShellAsync(
                String(args.command || ''),
                args.cwd ? resolveWorkspacePath(workspaceRoot, args.cwd) : workspaceRoot
            );
        }
        return { ok: false, output: `Unknown tool: ${tool}` };
    } catch (err) {
        return { ok: false, output: `Error ${tool}: ${err.message}` };
    }
}

module.exports = {
    checkIsOsAdmin,
    expandUserVariables,
    resolveWorkspacePath,
    indexProjectItems,
    buildProjectOverview,
    getWorkspaceTree,
    readWorkspaceFilePreview,
    resolveAtMentionsContext,
    listAllSkills,
    resolveSkillsContext,
    classifyToolRisk,
    executeLocalToolAsync,
};
