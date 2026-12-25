const fs = require('fs');
const path = require('path');
const os = require('os');

const SENSITIVE_FILE_PATTERNS = [
    /(?:^|[\\/])\.env(?:\.[^\\/\s]+)?$/i,
    /(?:^|[\\/])[^\\/]*(?:secret|credential|apikey|api_key|private[_-]?key|service[_-]?account|keystore)[^\\/]*$/i,
    /\.(?:pem|key|p12|pfx|jks|kdbx|ppk)$/i,
    /(?:^|[\\/])id_(?:rsa|ed25519|ecdsa|dsa)(?:\.pub)?$/i,
    /(?:^|[\\/])(?:secrets|tokens|credentials|passwords)\.(?:json|ya?ml|toml|ini|txt)$/i,
    /(?:^|[\\/])(?:config|settings|application)[._-](?:prod|production)\.(?:json|ya?ml|toml|ini|js|ts|env)$/i,
    /(?:^|[\\/])\.npmrc$/i,
    /(?:^|[\\/])\.pypirc$/i,
    /(?:^|[\\/])\.netrc$/i,
];

const MASS_DESTRUCTION_PATTERNS = [
    /\brm\s+-[a-z]*r[a-z]*f|\brm\s+-[a-z]*f[a-z]*r|\brm\s+-r\b/i,
    /\bRemove-Item\b[^\n]*-Recurse/i,
    /\b(?:del|erase)\b[^\n]*\/[sq]/i,
    /\b(?:rmdir|rd)\b[^\n]*\/s/i,
    /\bshred\b|\bwipe\b|\bformat\s+[a-z]:/i,
    /\bClear-Content\b[^\n]*\.env/i,
];

const DATA_HISTORY_RESET_PATTERNS = [
    /\bgit\s+reset\s+--hard\b/i,
    /\bgit\s+push\s+(?:--force|-f|--force-with-lease)\b/i,
    /\bgit\s+(?:filter-branch|filter-repo)\b/i,
    /\bgit\s+clean\s+-[a-z]*f[a-z]*d/i,
    /\b(?:drop\s+database|drop\s+table|truncate\s+table|drop\s+schema)\b/i,
    /\b(?:prisma\s+migrate\s+reset|artisan\s+migrate:fresh|artisan\s+db:wipe|rails\s+db:drop)\b/i,
    /\b(?:flushall|flushdb)\b/i,
];

const SYSTEM_VPS_IMPACT_PATTERNS = [
    /\b(?:shutdown|reboot|poweroff|halt|init\s+[06]|Restart-Computer|Stop-Computer)\b/i,
    /\bsystemctl\s+(?:stop|disable|mask|kill)\b/i,
    /\bservice\s+\S+\s+stop\b/i,
    /\b(?:ufw\s+(?:disable|reset|delete|deny)|iptables\s+-[FXD]|firewall-cmd|netsh\s+advfirewall|New-NetFirewallRule|Remove-NetFirewallRule)\b/i,
    /\bdocker\s+(?:system|volume|image|container)\s+prune\b/i,
    /\bdocker\s+(?:rm|rmi|volume\s+rm|stack\s+rm|compose\s+down\b[^\n]*(?:-v|--volumes))\b/i,
    /\bwings\b[^\n]*(?:stop|delete|remove|uninstall)/i,
    /\bpterodactyl\b[^\n]*(?:delete|uninstall|wipe|drop)/i,
    /\b(?:Stop-Service|Set-Service\b[^\n]*Disabled|sc\.exe\s+(?:stop|delete))\b/i,
];

const SYSTEM_DIR_PATTERNS = [
    /^[a-z]:\\windows(?:\\|$)/i,
    /^[a-z]:\\program files(?: \(x86\))?(?:\\|$)/i,
    /^[a-z]:\\programdata(?:\\|$)/i,
    /^\/(?:etc|usr|bin|sbin|boot|lib|sys|proc|var\/lib)(?:\/|$)/i,
];

function isSensitiveFilePath(filePath) {
    const p = String(filePath || '').trim();
    if (!p) return false;
    return SENSITIVE_FILE_PATTERNS.some(rx => rx.test(p));
}

function isSystemProtectedDir(dirPath) {
    const p = String(dirPath || '').trim();
    if (!p) return false;
    return SYSTEM_DIR_PATTERNS.some(rx => rx.test(p));
}

function expandPathTokens(rawPath) {
    let p = String(rawPath || '').trim();
    if (!p) return '';
    const home = os.homedir();
    p = p.replace(/^~(?=[\\/]|$)/, home);
    p = p.replace(/^%USERPROFILE%/i, home);
    p = p.replace(/^\$HOME\b/, home);
    return p;
}

function realpathNearest(targetPath) {
    const resolved = path.resolve(targetPath);
    try {
        return fs.realpathSync(resolved);
    } catch (_) {
        let cur = resolved;
        const tail = [];
        while (true) {
            const parent = path.dirname(cur);
            if (parent === cur) return resolved;
            tail.unshift(path.basename(cur));
            cur = parent;
            try {
                const realParent = fs.realpathSync(cur);
                return path.join(realParent, ...tail);
            } catch (__) {}
        }
    }
}

function isSubPath(parentDir, childPath) {
    const rel = path.relative(parentDir, childPath);
    if (!rel) return true;
    return !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * Symlink- and traversal-safe path resolver (Phase 5.1 & Phase 7.6).
 */
function resolveSafePath(rawPath, { workspaceRoot = '', allowFullFilesystem = true, sandboxDir = '' } = {}) {
    const expanded = expandPathTokens(rawPath);
    if (!expanded) {
        return { ok: false, error: 'Path is empty.', resolved: '' };
    }
    const baseDir = !allowFullFilesystem && sandboxDir
        ? path.resolve(sandboxDir)
        : path.resolve(workspaceRoot || process.cwd());

    const candidate = path.isAbsolute(expanded)
        ? path.normalize(expanded)
        : path.resolve(baseDir, expanded);

    const canonical = realpathNearest(candidate);

    if (!allowFullFilesystem && sandboxDir) {
        const canonicalSandbox = realpathNearest(path.resolve(sandboxDir));
        if (!isSubPath(canonicalSandbox, canonical)) {
            return {
                ok: false,
                error: `Access denied: path "${rawPath}" escapes sandbox directory "${canonicalSandbox}".`,
                resolved: canonical,
            };
        }
    }

    return { ok: true, resolved: canonical, rawResolved: candidate };
}

/**
 * Central critical action classifier (Phase 2.2).
 * Enforced even in Turbo mode across pcTools, sshManager, and agentBackend.
 */
function isCriticalAction(tool, args = {}) {
    const t = String(tool || '').trim().toLowerCase();
    const a = args && typeof args === 'object' ? args : {};

    // 1. Project deletion
    if (t === 'delete_project' || t === 'remove_project') {
        const projLabel = String(a.name || a.project_id || a.path || 'active project');
        return {
            critical: true,
            category: 'project_deletion',
            what: `Hapus project "${projLabel}" dari ShiroHaru`,
            why: 'Menghapus project akan memutus akses workspace dan riwayat konfigurasi project tersebut sehingga membutuhkan konfirmasi eksplisit Anda.',
        };
    }

    // 2. Sending sensitive files to chat (Phase 6.5)
    if (t === 'send_to_chat' || t === 'attach_file') {
        const paths = [];
        if (a.path) paths.push(String(a.path));
        if (Array.isArray(a.attachments)) {
            for (const att of a.attachments) {
                if (typeof att === 'string') paths.push(att);
                else if (att && att.path) paths.push(String(att.path));
            }
        }
        const sensitiveHit = paths.find(p => isSensitiveFilePath(p));
        if (sensitiveHit) {
            return {
                critical: true,
                category: 'sensitive_chat_attachment',
                what: `Mengirim file sensitif "${path.basename(sensitiveHit)}" (${sensitiveHit}) ke sesi chat`,
                why: 'File ini berpotensi memuat kredensial, API key, atau secret produksi yang tidak boleh dikirim tanpa persetujuan ulang Anda (termasuk pada mode Turbo).',
            };
        }
    }

    // 3. Real browser profile access (Phase 8.6)
    if (t === 'browser_open' || t === 'browser_set_target') {
        const mode = String(a.profile_mode || '').toLowerCase();
        if (mode === 'real' || a.use_real_profile === true) {
            const browserName = String(a.browser || a.target || 'system browser');
            const profName = String(a.profile || 'Default');
            return {
                critical: true,
                category: 'real_browser_profile',
                what: `Membuka profil asli "${profName}" pada ${browserName}`,
                why: 'Profil asli browser menyimpan cookies, sesi login aktif, dan ekstensi pribadi Anda sehingga membutuhkan persetujuan eksplisit sebelum diakses agent.',
            };
        }
    }

    // 4. Secrets / sensitive config file create, modify, or delete
    if (t === 'write_file' || t === 'edit_file' || t === 'ssh_write_file' || t === 'delete_file') {
        const targetPath = String(a.path || '').trim();
        if (isSensitiveFilePath(targetPath)) {
            const verb = t === 'delete_file' ? 'Menghapus' : 'Membuat/mengubah';
            return {
                critical: true,
                category: 'secrets_config',
                what: `${verb} file sensitif "${targetPath}"`,
                why: 'Perubahan pada file .env, kredensial, kunci privat, atau konfigurasi produksi dapat memengaruhi keamanan dan jalannya project sehingga wajib disetujui ulang meski di mode Turbo.',
            };
        }
        if (isSystemProtectedDir(targetPath)) {
            return {
                critical: true,
                category: 'system_directory',
                what: `Menulis/menghapus di direktori sistem "${targetPath}"`,
                why: 'Direktori sistem operasi bersifat kritikal dan perubahan di dalamnya dapat memengaruhi stabilitas PC.',
            };
        }
    }

    // 5. Download into system directory or overwrite existing file
    if (t === 'download_file') {
        const dest = String(a.dest_dir || a.save_path || '').trim();
        if (dest && isSystemProtectedDir(dest)) {
            return {
                critical: true,
                category: 'system_directory',
                what: `Mengunduh file ke direktori sistem "${dest}"`,
                why: 'Menyimpan file ke folder sistem operasi membutuhkan persetujuan eksplisit untuk melindungi stabilitas PC.',
            };
        }
        if (a.overwrite === true) {
            return {
                critical: true,
                category: 'overwrite_file',
                what: `Menimpa file yang sudah ada di "${dest || a.url}"`,
                why: 'Penimpaan file tidak dapat dibatalkan sehingga membutuhkan konfirmasi Anda.',
            };
        }
    }

    // 6. Commands (local PowerShell / admin / remote SSH VPS)
    if (t === 'run_command' || t === 'run_admin_command' || t === 'ssh_exec') {
        const cmd = String(a.command || '').trim();
        const envWriteRx = /(?:>|>>|Set-Content|Out-File|Add-Content|tee|mv|cp|rm|del|sed\s+-i|perl\s+-pi)[^\n]*\.env(?:\b|\.)/i;
        if (envWriteRx.test(cmd)) {
            return {
                critical: true,
                category: 'secrets_config',
                what: `Menjalankan perintah yang memodifikasi file .env: \`${cmd.slice(0, 140)}\``,
                why: 'Perintah ini menyentuh file konfigurasi rahasia (.env) yang berdampak langsung pada kredensial dan konfigurasi project.',
            };
        }
        if (MASS_DESTRUCTION_PATTERNS.some(rx => rx.test(cmd))) {
            return {
                critical: true,
                category: 'mass_destruction',
                what: `Menjalankan perintah penghapusan rekursif/massal: \`${cmd.slice(0, 140)}\``,
                why: 'Penghapusan rekursif dapat menghapus banyak file atau direktori penting secara permanen sehingga memerlukan persetujuan ulang.',
            };
        }
        if (DATA_HISTORY_RESET_PATTERNS.some(rx => rx.test(cmd))) {
            return {
                critical: true,
                category: 'data_history_reset',
                what: `Menjalankan perintah reset data/riwayat Git: \`${cmd.slice(0, 140)}\``,
                why: 'Operasi ini dapat menghapus data database atau menulis ulang riwayat Git secara permanen.',
            };
        }
        if (SYSTEM_VPS_IMPACT_PATTERNS.some(rx => rx.test(cmd))) {
            return {
                critical: true,
                category: 'system_vps_impact',
                what: `Menjalankan perintah berdampak sistem/VPS: \`${cmd.slice(0, 140)}\``,
                why: 'Perintah ini memengaruhi layanan sistem, firewall, container Docker, atau server Pterodactyl yang sedang berjalan.',
            };
        }
    }

    return { critical: false, category: null, what: '', why: '' };
}

module.exports = {
    isCriticalAction,
    isSensitiveFilePath,
    isSystemProtectedDir,
    resolveSafePath,
    realpathNearest,
    isSubPath,
};
