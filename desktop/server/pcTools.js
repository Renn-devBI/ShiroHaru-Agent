const fs = require('fs');
const path = require('path');
const os = require('os');
const { execSync, spawnSync } = require('child_process');

const IGNORE_DIRS = new Set([
    '.git', 'node_modules', '__pycache__', '.venv', 'venv', 'dist', 'build',
    '.next', '.nuxt', '.cache', '.pytest_cache', '.mypy_cache', 'target', 'bin', 'obj',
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

function checkIsOsAdmin() {
    if (process.platform !== 'win32') return process.getuid ? process.getuid() === 0 : false;
    try {
        execSync('net session', { stdio: 'ignore' });
        return true;
    } catch (_) {
        return false;
    }
}

function resolveWorkspacePath(workspaceRoot, targetPath) {
    const root = path.resolve(workspaceRoot || os.homedir());
    if (!targetPath || targetPath === '.' || targetPath === './') return root;
    if (path.isAbsolute(targetPath)) return path.resolve(targetPath);
    return path.resolve(root, targetPath);
}

// --- Universal Project Indexer (@ mentions) ---
function walkProject(rootDir, maxFiles = 5000) {
    const root = path.resolve(rootDir);
    const items = [];
    const stack = [root];

    while (stack.length > 0 && items.length < maxFiles) {
        const cur = stack.pop();
        let entries;
        try {
            entries = fs.readdirSync(cur, { withFileTypes: true });
        } catch (_) {
            continue;
        }
        entries.sort((a, b) => a.name.localeCompare(b.name));
        for (const ent of entries) {
            if (items.length >= maxFiles) break;
            if (IGNORE_DIRS.has(ent.name)) continue;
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
                stack.push(full);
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
    return items;
}

function indexProjectItems(workspaceRoot, query = '', limit = 40) {
    const q = String(query || '').trim().toLowerCase();
    const special = [
        { type: 'special', tag: 'project', label: 'Seluruh Project Workspace', path: workspaceRoot, size: 0, description: 'Struktur & file utama seluruh project aktif' },
        { type: 'special', tag: 'terminal', label: 'Konteks Terminal / Shell', path: workspaceRoot, size: 0, description: 'Informasi environment Windows & PowerShell' },
    ];
    const walked = walkProject(workspaceRoot, 5000);
    const combined = [...special, ...walked];
    const filtered = q
        ? combined.filter(it => it.tag.toLowerCase().includes(q) || it.label.toLowerCase().includes(q))
        : combined;
    return filtered.slice(0, limit);
}

function buildProjectOverview(workspaceRoot, maxChars = 14000) {
    const items = walkProject(workspaceRoot, 5000);
    const lines = items.slice(0, 260).map(it => (it.type === 'folder' ? `[DIR] ${it.path}` : it.path));
    let out = `Workspace Root: ${workspaceRoot}\nTotal Indexed Entries: ${items.length}\n\nStruktur File:\n${lines.join('\n')}`;

    const keyFiles = ['package.json', 'requirements.txt', 'pyproject.toml', 'Cargo.toml', 'README.md', 'AGENTS.md'];
    for (const kf of keyFiles) {
        const full = path.join(workspaceRoot, kf);
        if (fs.existsSync(full) && out.length < maxChars) {
            try {
                const txt = fs.readFileSync(full, 'utf8').slice(0, 2500);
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
            chunks.push(`### @project Context\n${buildProjectOverview(workspaceRoot, 14000)}`);
            continue;
        }
        if (tag.toLowerCase() === 'terminal') {
            chunks.push(`### @terminal Context\nOS: ${os.platform()} ${os.release()}\nCWD: ${workspaceRoot}\nPowerShell Ready: Yes`);
            continue;
        }
        const resolved = resolveWorkspacePath(workspaceRoot, tag.replace(/\/+$/, ''));
        if (!fs.existsSync(resolved)) continue;
        const st = fs.statSync(resolved);
        if (st.isDirectory()) {
            const sub = walkProject(resolved, 250).slice(0, 120).map(x => x.path).join('\n');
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
        { name: 'plan', scope: 'builtin', description: 'Buat rencana langkah kerja & verifikasi sebelum mengubah kode', path: 'builtin:plan', instructions: 'Rancang rencana berurutan lengkap, verifikasi dependensi, lalu eksekusi bertahap.' },
        { name: 'turbo', scope: 'builtin', description: 'Aktifkan mode otonom Turbo tanpa konfirmasi jeda', path: 'builtin:turbo', instructions: 'Mode eksekusi otonom Turbo diaktifkan.' },
        { name: 'default', scope: 'builtin', description: 'Aktifkan mode keamanan Default dengan konfirmasi aksi penting', path: 'builtin:default', instructions: 'Mode keamanan Default diaktifkan.' },
        { name: 'admin', scope: 'builtin', description: 'Gunakan PowerShell Elevated Administrator jika dibutuhkan', path: 'builtin:admin', instructions: 'Gunakan run_admin_command untuk perintah yang membutuhkan hak Administrator Windows.' },
        { name: 'project', scope: 'builtin', description: 'Pindai dan pahami seluruh struktur project aktif', path: 'builtin:project', instructions: 'Gunakan list_dir, search_files, dan read_file untuk memetakan seluruh project terlebih dahulu.' },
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

// --- Local PC & PowerShell Tool Execution ---
function classifyToolRisk(tool, args = {}) {
    if (tool === 'run_admin_command') return { risk: 'admin', reason: 'Perintah PowerShell Administrator (UAC)' };
    if (tool === 'run_command') return { risk: 'exec', reason: `Eksekusi perintah: ${(args.command || '').slice(0, 100)}` };
    if (tool === 'write_file' || tool === 'edit_file') return { risk: 'write', reason: `Modifikasi berkas: ${args.path || ''}` };
    if (tool === 'delete_file') return { risk: 'delete', reason: `Hapus berkas: ${args.path || ''}` };
    return { risk: 'read', reason: 'Baca project' };
}

function runPowerShell(command, cwd, timeoutMs = 120000) {
    if (DANGEROUS_COMMAND_PATTERNS.some(rx => rx.test(command))) {
        return { ok: false, returncode: -1, output: 'Ditolak oleh security guard: perintah berpotensi merusak sistem/partisi.' };
    }
    const workdir = fs.existsSync(cwd) ? cwd : os.homedir();
    if (process.platform === 'win32') {
        const res = spawnSync(
            'powershell.exe',
            ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
                `[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; $OutputEncoding=[System.Text.Encoding]::UTF8; ${command}`],
            { cwd: workdir, timeout: timeoutMs, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 }
        );
        const combined = ((res.stdout || '') + (res.stderr ? '\n' + res.stderr : '')).trim();
        return {
            ok: res.status === 0,
            returncode: res.status ?? -1,
            output: combined.slice(0, 12000) || (res.error ? String(res.error.message) : '(selesai tanpa output)'),
        };
    }
    const res = spawnSync('sh', ['-c', command], { cwd: workdir, timeout: timeoutMs, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
    return {
        ok: res.status === 0,
        returncode: res.status ?? -1,
        output: (((res.stdout || '') + (res.stderr ? '\n' + res.stderr : '')).trim()).slice(0, 12000) || '(selesai)',
    };
}

function runAdminPowerShell(command, cwd) {
    if (DANGEROUS_COMMAND_PATTERNS.some(rx => rx.test(command))) {
        return { ok: false, returncode: -1, output: 'Ditolak oleh security guard: perintah berpotensi merusak sistem/partisi.' };
    }
    if (process.platform !== 'win32') {
        return { ok: false, returncode: -1, output: 'UAC Administrator hanya didukung di Windows.' };
    }
    const workdir = fs.existsSync(cwd) ? cwd : os.homedir();
    const stamp = `${Date.now()}_${Math.random().toString(16).slice(2, 8)}`;
    const tmpDir = os.tmpdir();
    const ps1 = path.join(tmpDir, `sh_admin_${stamp}.ps1`);
    const out = path.join(tmpDir, `sh_admin_${stamp}.out`);
    const code = path.join(tmpDir, `sh_admin_${stamp}.code`);

    const scriptBody = [
        '$ErrorActionPreference = "Continue"',
        `Set-Location -LiteralPath '${workdir.replace(/'/g, "''")}'`,
        'try {',
        `    $res = (& { ${command} } *>&1 | Out-String)`,
        `    [System.IO.File]::WriteAllText('${out.replace(/'/g, "''")}', $res, [System.Text.Encoding]::UTF8)`,
        '    $ec = if ($LASTEXITCODE -ne $null) { $LASTEXITCODE } else { 0 }',
        `    [System.IO.File]::WriteAllText('${code.replace(/'/g, "''")}', "$ec")`,
        '} catch {',
        `    [System.IO.File]::WriteAllText('${out.replace(/'/g, "''")}', ($_ | Out-String), [System.Text.Encoding]::UTF8)`,
        `    [System.IO.File]::WriteAllText('${code.replace(/'/g, "''")}', "1")`,
        '}',
    ].join('\r\n');

    fs.writeFileSync(ps1, scriptBody, 'utf8');
    try {
        const launch = `Start-Process powershell.exe -Verb RunAs -Wait -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File','${ps1.replace(/'/g, "''")}'`;
        const res = spawnSync('powershell.exe', ['-NoProfile', '-Command', launch], { timeout: 180000, encoding: 'utf8' });
        if (res.status !== 0 && !fs.existsSync(code)) {
            return { ok: false, returncode: -1, output: 'Permintaan UAC Administrator dibatalkan atau ditolak oleh pengguna.' };
        }
        const output = fs.existsSync(out) ? fs.readFileSync(out, 'utf8').trim() : '(selesai tanpa output)';
        const rc = fs.existsSync(code) ? parseInt(fs.readFileSync(code, 'utf8').trim(), 10) : 0;
        return { ok: rc === 0, returncode: Number.isNaN(rc) ? 1 : rc, output: output.slice(0, 12000) };
    } finally {
        [ps1, out, code].forEach(f => { try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch (_) {} });
    }
}

function executeLocalTool(tool, args = {}, workspaceRoot) {
    try {
        if (tool === 'list_dir') {
            const target = resolveWorkspacePath(workspaceRoot, args.path || '.');
            if (!fs.existsSync(target)) return { ok: false, output: `Folder tidak ada: ${target}` };
            const entries = fs.readdirSync(target, { withFileTypes: true }).filter(e => !IGNORE_DIRS.has(e.name));
            const lines = entries.slice(0, 300).map(e => (e.isDirectory() ? `[DIR]  ${e.name}/` : `[FILE] ${e.name}`));
            return { ok: true, output: `Isi ${target} (${lines.length} entri):\n` + lines.join('\n') };
        }
        if (tool === 'search_files') {
            const pattern = String(args.pattern || '').toLowerCase();
            const target = resolveWorkspacePath(workspaceRoot, args.path || '.');
            const items = walkProject(target, 4000).filter(it => !pattern || it.path.toLowerCase().includes(pattern));
            return { ok: true, output: items.slice(0, 150).map(i => i.path).join('\n') || 'Tidak ditemukan file yang cocok.' };
        }
        if (tool === 'read_file') {
            const target = resolveWorkspacePath(workspaceRoot, args.path);
            if (!fs.existsSync(target)) return { ok: false, output: `Berkas tidak ditemukan: ${target}` };
            const content = fs.readFileSync(target, 'utf8');
            const lines = content.split(/\r?\n/);
            const start = Math.max(1, parseInt(args.start_line || 1, 10));
            const end = Math.min(lines.length, parseInt(args.end_line || Math.min(lines.length, start + 299), 10));
            const slice = lines.slice(start - 1, end).map((ln, idx) => `${start + idx}: ${ln}`).join('\n');
            return { ok: true, output: `File: ${target} (baris ${start}-${end} dari ${lines.length})\n${slice}`.slice(0, 16000) };
        }
        if (tool === 'write_file') {
            const target = resolveWorkspacePath(workspaceRoot, args.path);
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.writeFileSync(target, String(args.content ?? ''), 'utf8');
            return { ok: true, output: `Berhasil menulis berkas: ${target}` };
        }
        if (tool === 'edit_file') {
            const target = resolveWorkspacePath(workspaceRoot, args.path);
            if (!fs.existsSync(target)) return { ok: false, output: `Berkas tidak ditemukan: ${target}` };
            const oldTxt = fs.readFileSync(target, 'utf8');
            const findStr = String(args.target || '');
            if (!findStr || !oldTxt.includes(findStr)) {
                return { ok: false, output: `Target teks tidak ditemukan persis dalam ${target}` };
            }
            const nextTxt = oldTxt.replace(findStr, String(args.replacement ?? ''));
            fs.writeFileSync(target, nextTxt, 'utf8');
            return { ok: true, output: `Berhasil memperbarui berkas: ${target}` };
        }
        if (tool === 'delete_file') {
            const target = resolveWorkspacePath(workspaceRoot, args.path);
            if (!fs.existsSync(target)) return { ok: false, output: `Berkas tidak ada: ${target}` };
            fs.unlinkSync(target);
            return { ok: true, output: `Berhasil menghapus berkas: ${target}` };
        }
        if (tool === 'run_command') {
            return runPowerShell(String(args.command || ''), args.cwd ? resolveWorkspacePath(workspaceRoot, args.cwd) : workspaceRoot);
        }
        if (tool === 'run_admin_command') {
            return runAdminPowerShell(String(args.command || ''), args.cwd ? resolveWorkspacePath(workspaceRoot, args.cwd) : workspaceRoot);
        }
        return { ok: false, output: `Tool tidak dikenal: ${tool}` };
    } catch (err) {
        return { ok: false, output: `Error ${tool}: ${err.message}` };
    }
}

module.exports = {
    checkIsOsAdmin,
    indexProjectItems,
    buildProjectOverview,
    resolveAtMentionsContext,
    listAllSkills,
    resolveSkillsContext,
    classifyToolRisk,
    executeLocalTool,
};
