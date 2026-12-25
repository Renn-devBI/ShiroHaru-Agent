const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync, spawnSync } = require('child_process');
const JavaScriptObfuscator = require('javascript-obfuscator');

const DESKTOP_DIR = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(DESKTOP_DIR, '..');
const STAGE_DIR = path.join(DESKTOP_DIR, '.hardened-stage');
const DIST_DIR = path.join(DESKTOP_DIR, 'dist');

const OBF_SERVER_OPTIONS = {
    compact: true,
    controlFlowFlattening: true,
    controlFlowFlatteningThreshold: 0.4,
    deadCodeInjection: true,
    deadCodeInjectionThreshold: 0.15,
    debugProtection: false,
    identifierNamesGenerator: 'hexadecimal',
    numbersToExpressions: true,
    renameGlobals: false,
    selfDefending: false,
    simplify: true,
    splitStrings: true,
    splitStringsChunkLength: 6,
    stringArray: true,
    stringArrayCallsTransform: true,
    stringArrayEncoding: ['rc4'],
    stringArrayIndexShift: true,
    stringArrayRotate: true,
    stringArrayShuffle: true,
    stringArrayThreshold: 0.9,
    transformObjectKeys: true,
    unicodeEscapeSequence: false,
};

const OBF_UI_OPTIONS = {
    compact: true,
    controlFlowFlattening: false,
    deadCodeInjection: false,
    debugProtection: false,
    identifierNamesGenerator: 'hexadecimal',
    numbersToExpressions: true,
    renameGlobals: false,
    selfDefending: false,
    simplify: true,
    splitStrings: true,
    splitStringsChunkLength: 6,
    stringArray: true,
    stringArrayCallsTransform: true,
    stringArrayEncoding: ['rc4'],
    stringArrayIndexShift: true,
    stringArrayRotate: true,
    stringArrayShuffle: true,
    stringArrayThreshold: 0.85,
    transformObjectKeys: false,
    unicodeEscapeSequence: false,
};

function copyDirRecursive(src, dst) {
    if (!fs.existsSync(src)) return;
    fs.mkdirSync(dst, { recursive: true });
    for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
        const s = path.join(src, entry.name);
        const d = path.join(dst, entry.name);
        if (entry.isDirectory()) {
            copyDirRecursive(s, d);
        } else if (entry.isFile()) {
            fs.copyFileSync(s, d);
        }
    }
}

function obfuscateJsFile(filePath, targetLabel, opts = OBF_SERVER_OPTIONS) {
    const raw = fs.readFileSync(filePath, 'utf8');
    const result = JavaScriptObfuscator.obfuscate(raw, {
        ...opts,
        target: targetLabel,
    });
    const code = result.getObfuscatedCode();
    fs.writeFileSync(filePath, code, 'utf8');
    execFileSync(process.execPath, ['--check', filePath], { stdio: 'pipe' });
}

function cleanupStage() {
    const stagedNodeModules = path.join(STAGE_DIR, 'node_modules');
    try {
        if (fs.existsSync(stagedNodeModules)) {
            const st = fs.lstatSync(stagedNodeModules);
            if (st.isSymbolicLink()) {
                fs.unlinkSync(stagedNodeModules);
            } else {
                fs.rmSync(stagedNodeModules, { recursive: true, force: true });
            }
        }
    } catch (err) {
        console.warn('[buildHardened] cleanup junction warning:', err.message);
    }
    try {
        if (fs.existsSync(STAGE_DIR)) {
            fs.rmSync(STAGE_DIR, { recursive: true, force: true });
        }
    } catch (err) {
        console.warn('[buildHardened] cleanup stage warning:', err.message);
    }
}

function computeFileSha256Sync(filePath) {
    const hash = crypto.createHash('sha256');
    const fd = fs.openSync(filePath, 'r');
    try {
        const buf = Buffer.alloc(1024 * 1024);
        let bytesRead = 0;
        while ((bytesRead = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
            hash.update(buf.subarray(0, bytesRead));
        }
    } finally {
        fs.closeSync(fd);
    }
    return hash.digest('hex').toLowerCase();
}

function parseTargetArg() {
    const arg = process.argv.find(a => a.startsWith('--target='));
    const val = (arg ? arg.split('=')[1] : 'win').trim().toLowerCase();
    if (val === 'linux' || val === 'all' || val === 'win') return val;
    throw new Error(`Unsupported --target=${val}. Use win, linux, or all.`);
}

function main() {
    const targetMode = parseTargetArg();
    const buildWin = targetMode === 'win' || targetMode === 'all';
    const buildLinux = targetMode === 'linux' || targetMode === 'all';

    cleanupStage();
    fs.mkdirSync(STAGE_DIR, { recursive: true });

    try {
        console.log(`[buildHardened] Staging files (target=${targetMode})...`);
        fs.copyFileSync(path.join(DESKTOP_DIR, 'main.js'), path.join(STAGE_DIR, 'main.js'));
        fs.copyFileSync(path.join(DESKTOP_DIR, 'preload.js'), path.join(STAGE_DIR, 'preload.js'));
        copyDirRecursive(path.join(DESKTOP_DIR, 'server'), path.join(STAGE_DIR, 'server'));
        copyDirRecursive(path.join(DESKTOP_DIR, 'build'), path.join(STAGE_DIR, 'build'));
        copyDirRecursive(path.join(DESKTOP_DIR, 'config'), path.join(STAGE_DIR, 'config'));
        copyDirRecursive(path.join(DESKTOP_DIR, 'bin'), path.join(STAGE_DIR, 'bin'));
        copyDirRecursive(path.join(REPO_ROOT, 'templates'), path.join(STAGE_DIR, '_resources', 'templates'));
        copyDirRecursive(path.join(REPO_ROOT, 'static'), path.join(STAGE_DIR, '_resources', 'static'));
        copyDirRecursive(path.join(REPO_ROOT, 'profile'), path.join(STAGE_DIR, '_resources', 'profile'));

        const srcNodeModules = path.join(DESKTOP_DIR, 'node_modules');
        const dstNodeModules = path.join(STAGE_DIR, 'node_modules');
        fs.symlinkSync(srcNodeModules, dstNodeModules, process.platform === 'win32' ? 'junction' : 'dir');

        // Prepare hardened package.json pointing extraResources to staged _resources & output to desktop/dist
        const pkg = JSON.parse(fs.readFileSync(path.join(DESKTOP_DIR, 'package.json'), 'utf8'));
        pkg.build = pkg.build || {};
        pkg.build.asar = true;
        const STAGE_OUT_DIR = path.join(STAGE_DIR, '_out');
        fs.mkdirSync(STAGE_OUT_DIR, { recursive: true });
        pkg.build.directories = {
            ...(pkg.build.directories || {}),
            output: STAGE_OUT_DIR,
            buildResources: 'build',
        };
        pkg.build.extraResources = [
            { from: '_resources/templates', to: 'templates' },
            { from: '_resources/static', to: 'static' },
            { from: '_resources/profile', to: 'profile' },
            { from: 'bin', to: 'bin' },
        ];
        fs.writeFileSync(path.join(STAGE_DIR, 'package.json'), JSON.stringify(pkg, null, 2), 'utf8');

        console.log('[buildHardened] Obfuscating main, preload, server modules, and frontend script...');
        obfuscateJsFile(path.join(STAGE_DIR, 'main.js'), 'node');
        obfuscateJsFile(path.join(STAGE_DIR, 'preload.js'), 'node');

        const serverDir = path.join(STAGE_DIR, 'server');
        const HEAVY_OBF_FILES = new Set([
            'authManager.js',
            'entitlementStore.js',
            'gatewayDiscovery.js',
            'gatewayClient.js',
            'geminiBridge.js',
        ]);
        const obfuscateDirRecursive = (dir) => {
            for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
                const full = path.join(dir, entry.name);
                if (entry.isDirectory()) {
                    obfuscateDirRecursive(full);
                } else if (entry.isFile() && entry.name.endsWith('.js')) {
                    const opts = HEAVY_OBF_FILES.has(entry.name) ? OBF_SERVER_OPTIONS : OBF_UI_OPTIONS;
                    obfuscateJsFile(full, 'node', opts);
                }
            }
        };
        obfuscateDirRecursive(serverDir);

        const stagedScript = path.join(STAGE_DIR, '_resources', 'static', 'script.js');
        if (fs.existsSync(stagedScript)) {
            obfuscateJsFile(stagedScript, 'browser', OBF_UI_OPTIONS);
        }
        const stagedTheme = path.join(STAGE_DIR, '_resources', 'static', 'theme.js');
        if (fs.existsSync(stagedTheme)) {
            obfuscateJsFile(stagedTheme, 'browser', OBF_UI_OPTIONS);
        }

        const ebCmd = process.platform === 'win32'
            ? path.join(DESKTOP_DIR, 'node_modules', '.bin', 'electron-builder.cmd')
            : path.join(DESKTOP_DIR, 'node_modules', '.bin', 'electron-builder');

        const runElectronBuilder = (ebArgs) => {
            const finalArgs = ebArgs.includes('--publish') || ebArgs.includes('-p')
                ? ebArgs
                : [...ebArgs, '--publish', 'never'];
            const res = spawnSync(ebCmd, finalArgs, {
                cwd: STAGE_DIR,
                stdio: 'inherit',
                shell: process.platform === 'win32',
                env: {
                    ...process.env,
                    CSC_IDENTITY_AUTO_DISCOVERY: 'false',
                },
            });
            if (res.status !== 0) {
                throw new Error(`electron-builder (${ebArgs.join(' ')}) exited with code ${res.status}`);
            }
        };

        fs.mkdirSync(DIST_DIR, { recursive: true });

        if (buildWin) {
            console.log('[buildHardened] Running electron-builder --win nsis...');
            runElectronBuilder(['--win', 'nsis']);
            const installerName = `ShiroHaru-Setup-${pkg.version}.exe`;
            const stagedInstallerPath = path.join(STAGE_OUT_DIR, installerName);
            if (!fs.existsSync(stagedInstallerPath)) {
                throw new Error(`Expected installer not found at ${stagedInstallerPath}`);
            }
            const installerPath = path.join(DIST_DIR, installerName);
            fs.copyFileSync(stagedInstallerPath, installerPath);
            for (const extraName of [`${installerName}.blockmap`, 'latest.yml']) {
                const srcExtra = path.join(STAGE_OUT_DIR, extraName);
                if (fs.existsSync(srcExtra)) {
                    fs.copyFileSync(srcExtra, path.join(DIST_DIR, extraName));
                }
            }
            const stagedWinUnpacked = path.join(STAGE_OUT_DIR, 'win-unpacked');
            if (fs.existsSync(stagedWinUnpacked)) {
                const dstWinUnpacked = path.join(DIST_DIR, 'win-unpacked');
                fs.rmSync(dstWinUnpacked, { recursive: true, force: true });
                copyDirRecursive(stagedWinUnpacked, dstWinUnpacked);
                console.log(`[buildHardened] Synced win-unpacked: ${dstWinUnpacked}`);
            }
            const shaHex = computeFileSha256Sync(installerPath);
            fs.writeFileSync(path.join(DIST_DIR, `${installerName}.sha256`), `${shaHex} *${installerName}\n`, 'utf8');
            console.log(`[buildHardened] Success (win): ${installerName} (sha256: ${shaHex})`);
        }

        if (buildLinux) {
            const stageBinDir = path.join(STAGE_DIR, 'bin');
            fs.mkdirSync(stageBinDir, { recursive: true });
            for (const f of fs.readdirSync(stageBinDir)) {
                if (/\.(exe|dll)$/i.test(f)) {
                    fs.rmSync(path.join(stageBinDir, f), { force: true });
                }
            }
            const linuxTargets = process.platform === 'linux' ? ['AppImage', 'deb', 'tar.gz'] : ['tar.gz'];
            console.log(`[buildHardened] Running electron-builder --linux ${linuxTargets.join(' ')}...`);
            runElectronBuilder(['--linux', ...linuxTargets]);

            const linuxArtifacts = fs.readdirSync(STAGE_OUT_DIR).filter(f => /\.(AppImage|deb|tar\.gz)$/i.test(f));
            if (linuxArtifacts.length === 0) {
                throw new Error(`No Linux artifacts found in ${STAGE_OUT_DIR}`);
            }
            for (const artName of linuxArtifacts) {
                const srcArt = path.join(STAGE_OUT_DIR, artName);
                const dstArt = path.join(DIST_DIR, artName);
                fs.copyFileSync(srcArt, dstArt);
                const shaHex = computeFileSha256Sync(dstArt);
                fs.writeFileSync(path.join(DIST_DIR, `${artName}.sha256`), `${shaHex} *${artName}\n`, 'utf8');
                console.log(`[buildHardened] Success (linux): ${artName} (sha256: ${shaHex})`);
            }
        }
    } finally {
        cleanupStage();
    }
}

main();
