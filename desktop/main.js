const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { app, BrowserWindow, ipcMain, dialog, shell, safeStorage, Notification, nativeImage, session, protocol, clipboard } = require('electron');

// Anti-inspect & anti-tamper guard in packaged builds
if (app.isPackaged) {
    try {
        delete process.env.NODE_OPTIONS;
        delete process.env.ELECTRON_RUN_AS_NODE;
        delete process.env.SSLKEYLOGFILE;
        delete process.env.NODE_DEBUG;
    } catch (_) {}
    const inspectRx = /^--(inspect|inspect-brk|inspect-port|remote-debugging-port|remote-debugging-pipe|js-flags|debug)(?:=|$)/i;
    const allArgs = [...(process.argv || []), ...(process.execArgv || [])];
    if (allArgs.some(arg => inspectRx.test(String(arg || '').trim()))) {
        app.exit(0);
    }
}

app.setName('ShiroHaru');
protocol.registerSchemesAsPrivileged([
    { scheme: 'shiro-att', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);
try {
    if (process.defaultApp && process.argv.length >= 2) {
        app.setAsDefaultProtocolClient('shiroharu', process.execPath, [path.resolve(process.argv[1])]);
    } else {
        app.setAsDefaultProtocolClient('shiroharu');
    }
} catch (_) {}
if (process.platform === 'win32') {
    app.setAppUserModelId('com.shiroharu.agent');
}

const { createAgentBackend } = require('./server/agentBackend');
const { createAutoUpdater } = require('./server/autoUpdater');
const { checkIsOsAdmin } = require('./server/pcTools');

let mainWindow = null;
let serverRef = null;
let backendRef = null;
let autoUpdaterRef = null;
let pendingProtocolUrl = null;
let activeIconPath = path.join(__dirname, 'build', 'icon-light.png');

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
    app.quit();
} else {
    function focusAndRestoreMainWindow() {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        if (!mainWindow.isVisible()) mainWindow.show();
        if (mainWindow.isMinimized()) mainWindow.restore();
        if (process.platform === 'win32') {
            mainWindow.setAlwaysOnTop(true);
            mainWindow.focus();
            setTimeout(() => {
                if (mainWindow && !mainWindow.isDestroyed()) {
                    mainWindow.setAlwaysOnTop(false);
                }
            }, 250);
        } else {
            mainWindow.focus();
        }
    }

    async function handleProtocolUrl(rawUrl) {
        const uStr = String(rawUrl || '').trim();
        if (!uStr.toLowerCase().startsWith('shiroharu://')) return;
        focusAndRestoreMainWindow();
        if (!backendRef || !backendRef.authManager) {
            pendingProtocolUrl = uStr;
            return;
        }
        try {
            const data = await backendRef.authManager.handleCallbackUrl(uStr);
            showNativeNotification('ShiroHaru', `Signed in: ${data?.user?.email || 'Google Account'}`);
            focusAndRestoreMainWindow();
            mainWindow?.webContents?.send('shiro:auth-callback', {
                ok: true,
                user: data?.user || null,
                entitlements_state: backendRef.entitlementStore?.getState?.() || null,
            });
        } catch (err) {
            mainWindow?.webContents?.send('shiro:auth-callback', {
                ok: false,
                error: err?.message || 'Login callback gagal.',
                code: err?.code || 'AUTH_CALLBACK_FAILED',
                action: err?.action || 'relogin',
            });
        }
    }
    global.__shiroHandleProtocolUrl = handleProtocolUrl;
    global.__shiroFocusMainWindow = focusAndRestoreMainWindow;

    app.on('second-instance', (_event, argv) => {
        focusAndRestoreMainWindow();
        const protoArg = Array.isArray(argv) ? argv.find(a => String(a || '').toLowerCase().startsWith('shiroharu://')) : '';
        if (protoArg) handleProtocolUrl(protoArg);
    });
}

function resolveResourceDir(folderName) {
    if (app.isPackaged) {
        return path.join(process.resourcesPath, folderName);
    }
    return path.resolve(__dirname, '..', folderName);
}

function showNativeNotification(title, body) {
    try {
        if (!Notification.isSupported()) return false;
        const notif = new Notification({
            title: String(title || 'ShiroHaru'),
            body: String(body || ''),
            icon: fs.existsSync(activeIconPath) ? activeIconPath : undefined,
            silent: false,
        });
        notif.on('click', () => {
            if (mainWindow) {
                if (mainWindow.isMinimized()) mainWindow.restore();
                mainWindow.focus();
            }
        });
        notif.show();
        return true;
    } catch (_) {
        return false;
    }
}

async function bootApp() {
    if (!fs.existsSync(activeIconPath)) {
        activeIconPath = path.join(__dirname, 'build', 'icon.ico');
    }

    const localApiToken = crypto.randomBytes(32).toString('hex');
    const backend = createAgentBackend({
        templatesDir: resolveResourceDir('templates'),
        staticDir: resolveResourceDir('static'),
        profileDir: resolveResourceDir('profile'),
        userDataDir: app.getPath('userData'),
        safeStorage,
        appVersion: app.getVersion(),
        localApiToken,
        onOpenExternal: (url) => {
            if (/^https?:\/\//i.test(String(url || ''))) {
                shell.openExternal(String(url));
            }
        },
        onOpenLocalPath: (targetPath) => shell.openPath(String(targetPath || '')),
        onNotify: (titleOrObj, bodyMaybe) => {
            if (typeof titleOrObj === 'object' && titleOrObj !== null) {
                showNativeNotification(titleOrObj.title, titleOrObj.body);
            } else {
                showNativeNotification(titleOrObj, bodyMaybe);
            }
        },
        onFocusWindow: () => {
            if (typeof global.__shiroFocusMainWindow === 'function') global.__shiroFocusMainWindow();
        },
        onEntitlementsChanged: (st) => {
            if (mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.webContents.send('entitlements:changed', st || {});
            }
        },
        onAuthComplete: (payload) => {
            showNativeNotification('ShiroHaru', `Signed in: ${payload?.user?.email || 'Google Account'}`);
            if (typeof global.__shiroFocusMainWindow === 'function') global.__shiroFocusMainWindow();
            if (mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.webContents.send('shiro:auth-callback', {
                    ok: true,
                    user: payload?.user || null,
                    entitlements_state: payload?.entitlements_state || null,
                });
            }
        },
    });
    backendRef = backend;

    const started = await backend.start(0);
    serverRef = started.server;
    const baseUrl = `http://127.0.0.1:${started.port}`;

    // Inject ephemeral per-boot local API token on renderer requests without exposing it in static JS
    session.defaultSession.webRequest.onBeforeSendHeaders(
        { urls: [`http://127.0.0.1:${started.port}/api/*`, `http://localhost:${started.port}/api/*`] },
        (details, callback) => {
            details.requestHeaders['X-Shiro-Local-Token'] = localApiToken;
            callback({ requestHeaders: details.requestHeaders });
        }
    );

    const autoUpdater = createAutoUpdater({
        currentVersion: app.getVersion(),
        userDataDir: app.getPath('userData'),
        execPath: process.execPath,
        isPackaged: app.isPackaged,
    });
    autoUpdaterRef = autoUpdater;
    autoUpdater.on('status', (st) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('updater:status', st || {});
        }
    });

    ipcMain.handle('updater:status', () => autoUpdater.getState());
    ipcMain.handle('updater:check', () => autoUpdater.checkForUpdates({ manual: true, autoDownload: true }));
    ipcMain.handle('updater:install', () => autoUpdater.installUpdateAndRestart({
        onBeforeQuit: () => {
            setTimeout(() => app.quit(), 250);
        },
    }));

    ipcMain.handle('shiro:select-folder', async (_event, defaultPath) => {
        const opts = {
            title: 'Select Project Folder',
            properties: ['openDirectory', 'createDirectory'],
        };
        if (defaultPath && typeof defaultPath === 'string') {
            opts.defaultPath = defaultPath;
        }
        const res = await dialog.showOpenDialog(mainWindow, opts);
        if (res.canceled || !res.filePaths || res.filePaths.length === 0) return '';
        return res.filePaths[0];
    });

    ipcMain.handle('shiro:select-file', async (_event, opts = {}) => {
        const dlgOpts = {
            title: String(opts?.title || 'Select File'),
            properties: ['openFile', 'showHiddenFiles'],
        };
        if (opts?.defaultPath && typeof opts.defaultPath === 'string') {
            dlgOpts.defaultPath = opts.defaultPath;
        }
        if (Array.isArray(opts?.filters) && opts.filters.length > 0) {
            dlgOpts.filters = opts.filters
                .filter(f => f && f.name && Array.isArray(f.extensions))
                .map(f => ({ name: String(f.name), extensions: f.extensions.map(e => String(e)) }));
        }
        const res = await dialog.showOpenDialog(mainWindow, dlgOpts);
        if (res.canceled || !res.filePaths || res.filePaths.length === 0) return '';
        return res.filePaths[0];
    });

    ipcMain.handle('shiro:open-external', async (_event, url) => {
        if (/^https?:\/\//i.test(String(url || ''))) {
            await shell.openExternal(String(url));
            return true;
        }
        return false;
    });

    ipcMain.handle('shiro:open-path', async (_event, targetPath) => {
        const p = String(targetPath || '').trim();
        if (!p) return 'Empty path';
        return await shell.openPath(p);
    });

    ipcMain.handle('shiro:reveal-in-explorer', async (_event, targetPath) => {
        const p = String(targetPath || '').trim();
        if (!p) return false;
        shell.showItemInFolder(p);
        return true;
    });

    ipcMain.handle('shiro:google-native-login', async () => {
        return {
            success: false,
            unsupported_embedded: true,
            message: 'Google blocks embedded desktop webviews (RFC 8252). Use Chrome Profile Sync or Firebase Gateway OAuth v2.',
        };
    });

    ipcMain.handle('shiro:google-native-logout', async () => true);

    ipcMain.handle('shiro:get-app-info', async () => ({
        version: app.getVersion(),
        platform: process.platform,
        isAdmin: checkIsOsAdmin(),
        userData: app.getPath('userData'),
    }));

    ipcMain.handle('shiro:notify', async (_event, { title, body }) => showNativeNotification(title, body));

    ipcMain.handle('shiro:set-theme', async (_event, mode) => {
        const iconName = mode === 'dark' ? 'icon-dark.png' : 'icon-light.png';
        const candidate = path.join(__dirname, 'build', iconName);
        if (fs.existsSync(candidate)) {
            activeIconPath = candidate;
            if (mainWindow && typeof mainWindow.setIcon === 'function') {
                mainWindow.setIcon(nativeImage.createFromPath(candidate));
            }
        }
        return true;
    });

    ipcMain.handle('shiro:win-minimize', () => { if (mainWindow) mainWindow.minimize(); });
    ipcMain.handle('shiro:win-maximize', () => {
        if (!mainWindow) return false;
        if (mainWindow.isMaximized()) mainWindow.unmaximize();
        else mainWindow.maximize();
        return mainWindow.isMaximized();
    });
    ipcMain.handle('shiro:win-close', () => { if (mainWindow) mainWindow.close(); });
    ipcMain.handle('shiro:win-is-maximized', () => Boolean(mainWindow && mainWindow.isMaximized()));
    ipcMain.handle('shiro:win-always-on-top', (_ev, flag) => {
        if (mainWindow) mainWindow.setAlwaysOnTop(Boolean(flag));
        return Boolean(flag);
    });
    ipcMain.handle('shiro:win-zoom', (_ev, action) => {
        if (!mainWindow) return 0;
        const wc = mainWindow.webContents;
        const cur = wc.getZoomLevel();
        if (action === 'in') wc.setZoomLevel(Math.min(4, cur + 0.5));
        else if (action === 'out') wc.setZoomLevel(Math.max(-3, cur - 0.5));
        else wc.setZoomLevel(0);
        return wc.getZoomLevel();
    });
    ipcMain.handle('shiro:win-devtools', () => {
        return { custom_diagnostics: true };
    });

    ipcMain.handle('shiro:get-diagnostics', () => {
        const prov = backendRef?.store?.getPublicProviders ? backendRef.store.getPublicProviders() : null;
        return {
            version: app.getVersion(),
            platform: `${process.platform} (${process.arch})`,
            electronVersion: process.versions.electron || '-',
            nodeVersion: process.versions.node || '-',
            uptimeSec: Math.round(process.uptime()),
            memoryMB: Math.round((process.memoryUsage().rss || 0) / (1024 * 1024)),
            isAdmin: checkIsOsAdmin(),
            activeWorkspace: backendRef?.store?.getActiveProjectRoot ? backendRef.store.getActiveProjectRoot() : '',
            activeModelId: prov ? prov.active_model_id : null,
        };
    });
    ipcMain.handle('shiro:win-reload', () => {
        if (mainWindow) mainWindow.webContents.reload();
    });
    ipcMain.handle('shiro:win-fullscreen', () => {
        if (!mainWindow) return false;
        mainWindow.setFullScreen(!mainWindow.isFullScreen());
        return mainWindow.isFullScreen();
    });

    ipcMain.handle('shiro:relaunch-admin', async () => {
        if (process.platform !== 'win32') return false;
        const exePath = process.execPath;
        const argsList = app.isPackaged ? '' : `,'${__dirname.replace(/'/g, "''")}'`;
        const psCmd = `Start-Process -FilePath '${exePath.replace(/'/g, "''")}' -Verb RunAs` + (argsList ? ` -ArgumentList ${argsList}` : '');
        spawn('powershell.exe', ['-NoProfile', '-Command', psCmd], { detached: true, stdio: 'ignore' }).unref();
        app.quit();
        return true;
    });

    const windowStatePath = path.join(app.getPath('userData'), 'window_state.json');
    function loadWindowState() {
        try {
            if (fs.existsSync(windowStatePath)) {
                const parsed = JSON.parse(fs.readFileSync(windowStatePath, 'utf8'));
                if (parsed && typeof parsed === 'object') {
                    const width = Math.max(960, Math.min(3840, parseInt(parsed.width, 10) || 1360));
                    const height = Math.max(640, Math.min(2160, parseInt(parsed.height, 10) || 880));
                    const x = Number.isFinite(Number(parsed.x)) ? Number(parsed.x) : undefined;
                    const y = Number.isFinite(Number(parsed.y)) ? Number(parsed.y) : undefined;
                    return { width, height, x, y, isMaximized: Boolean(parsed.isMaximized) };
                }
            }
        } catch (_) {}
        return { width: 1360, height: 880, x: undefined, y: undefined, isMaximized: false };
    }
    let saveWinTimer = null;
    function saveWindowStateImmediate() {
        try {
            if (!mainWindow || mainWindow.isDestroyed()) return;
            const isMax = mainWindow.isMaximized();
            const bounds = isMax && typeof mainWindow.getNormalBounds === 'function'
                ? mainWindow.getNormalBounds()
                : mainWindow.getBounds();
            const prev = loadWindowState();
            const payload = {
                width: Math.max(960, bounds.width || prev.width),
                height: Math.max(640, bounds.height || prev.height),
                x: Number.isFinite(bounds.x) ? bounds.x : prev.x,
                y: Number.isFinite(bounds.y) ? bounds.y : prev.y,
                isMaximized: isMax,
            };
            fs.mkdirSync(path.dirname(windowStatePath), { recursive: true });
            fs.writeFileSync(windowStatePath, JSON.stringify(payload, null, 2), 'utf8');
        } catch (_) {}
    }
    function scheduleSaveWindowState() {
        if (saveWinTimer) clearTimeout(saveWinTimer);
        saveWinTimer = setTimeout(saveWindowStateImmediate, 250);
    }

    const initialWinState = loadWindowState();
    mainWindow = new BrowserWindow({
        width: initialWinState.width,
        height: initialWinState.height,
        ...(initialWinState.x !== undefined && initialWinState.y !== undefined ? { x: initialWinState.x, y: initialWinState.y } : {}),
        minWidth: 960,
        minHeight: 640,
        frame: false,
        backgroundColor: '#121315',
        autoHideMenuBar: true,
        title: 'ShiroHaru',
        icon: activeIconPath,
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            contextIsolation: true,
            nodeIntegration: false,
            webviewTag: true,
            devTools: false,
        },
    });
    if (initialWinState.isMaximized) {
        mainWindow.maximize();
    }
    mainWindow.on('resize', scheduleSaveWindowState);
    mainWindow.on('move', scheduleSaveWindowState);
    mainWindow.on('close', saveWindowStateImmediate);

    mainWindow.webContents.on('before-input-event', (event, input) => {
        if (input.type !== 'keyDown') return;
        const k = String(input.key || '').toLowerCase();
        const mod = Boolean(input.control || input.meta);
        if (k === 'f12' || (mod && input.shift && (k === 'i' || k === 'j' || k === 'c')) || (mod && k === 'u')) {
            event.preventDefault();
        }
    });

    mainWindow.webContents.on('devtools-opened', () => {
        try { mainWindow.webContents.closeDevTools(); } catch (_) {}
    });

    if (app.isPackaged) {
        mainWindow.webContents.on('context-menu', (event) => {
            event.preventDefault();
        });
    }

    mainWindow.on('maximize', () => mainWindow?.webContents?.send('shiro:maximize-changed', true));
    mainWindow.on('unmaximize', () => mainWindow?.webContents?.send('shiro:maximize-changed', false));
    mainWindow.on('focus', () => {
        if (backendRef?.authManager?.isAuthenticated?.()) {
            backendRef.entitlementStore?.sync?.({ reason: 'focus' }).catch(() => {});
        }
    });

    mainWindow.webContents.setWindowOpenHandler(({ url }) => {
        if (/^https?:\/\//i.test(url)) {
            shell.openExternal(url);
        }
        return { action: 'deny' };
    });

    // Phase 6.3 & 9.1: shiro-att:// custom protocol with HTTP Range support (never file:// in renderer)
    try {
        protocol.handle('shiro-att', async (request) => {
            try {
                const u = new URL(request.url);
                const attId = decodeURIComponent((u.hostname || u.pathname || '').replace(/^\/+|\/+$/g, ''));
                const entry = backendRef?.storageManager?.getEntry(attId);
                if (!entry || entry.purged || !entry.path || !fs.existsSync(entry.path)) {
                    return new Response('Attachment removed or not found', { status: 404 });
                }
                const stat = fs.statSync(entry.path);
                const total = stat.size;
                const mime = entry.mime || 'application/octet-stream';
                const rangeHeader = request.headers.get('range');
                if (rangeHeader && rangeHeader.startsWith('bytes=')) {
                    const [sStr, eStr] = rangeHeader.replace(/^bytes=/, '').split('-');
                    const start = Math.max(0, parseInt(sStr, 10) || 0);
                    const end = Math.min(total - 1, eStr ? parseInt(eStr, 10) : total - 1);
                    const chunkLen = Math.max(0, end - start + 1);
                    const fd = fs.openSync(entry.path, 'r');
                    const buf = Buffer.alloc(chunkLen);
                    fs.readSync(fd, buf, 0, chunkLen, start);
                    fs.closeSync(fd);
                    return new Response(buf, {
                        status: 206,
                        headers: {
                            'Content-Type': mime,
                            'Content-Range': `bytes ${start}-${end}/${total}`,
                            'Accept-Ranges': 'bytes',
                            'Content-Length': String(chunkLen),
                        },
                    });
                }
                const data = fs.readFileSync(entry.path);
                return new Response(data, {
                    status: 200,
                    headers: {
                        'Content-Type': mime,
                        'Accept-Ranges': 'bytes',
                        'Content-Length': String(total),
                    },
                });
            } catch (err) {
                return new Response(String(err?.message || 'Error'), { status: 500 });
            }
        });
    } catch (_) {}

    // Phase 9.2 & 9.5: Embedded browser download routing & ad/tracker network blocker
    try {
        const bSess = session.fromPartition('persist:shiroharu-browser');
        const AD_HOST_RX = /(?:^|\.)(doubleclick\.net|googlesyndication\.com|googleadservices\.com|popads\.net|popcash\.net|propellerads\.com|adsterra\.com|exoclick\.com|clickadu\.com|hilltopads\.net|monetag\.com|taboola\.com|outbrain\.com|mgid\.com|adnxs\.com|acscdn\.com|juicyads\.com|trafficjunky\.net|onclickalgo\.com)$/i;
        bSess.webRequest.onBeforeRequest({ urls: ['*://*/*'] }, (details, callback) => {
            try {
                const enabled = backendRef?.browserManager?.getPrefs?.().adblock_enabled !== false;
                if (enabled) {
                    const host = new URL(details.url).hostname;
                    if (AD_HOST_RX.test(host)) {
                        return callback({ cancel: true });
                    }
                }
            } catch (_) {}
            callback({ cancel: false });
        });

        bSess.setPermissionRequestHandler((_wc, permission, callback) => {
            if (permission === 'notifications' || permission === 'geolocation' || permission === 'midiSysex') {
                return callback(false);
            }
            callback(true);
        });

        bSess.on('will-download', (_ev, item) => {
            const rawName = item.getFilename() || 'download.bin';
            const dlMgr = backendRef?.downloadManager;
            if (dlMgr && dlMgr.isDangerousDownloadName(rawName)) {
                item.cancel();
                dlMgr.recordWebviewDownloadEvent({ filename: rawName, status: 'blocked', error: 'Blocked unsafe executable download.' });
                mainWindow?.webContents?.send('shiro:webview-download', { status: 'blocked', filename: rawName, error: 'Blocked unsafe file type' });
                return;
            }
            const activeSid = backendRef?.store?.getGlobalActiveSessionId?.() || 'default';
            const target = dlMgr ? dlMgr.getTaskDownloadTarget(activeSid) : null;
            let saveDest = '';
            if (target && target.destDir) {
                fs.mkdirSync(target.destDir, { recursive: true });
                const ext = path.extname(rawName);
                const stem = path.basename(rawName, ext) || 'download';
                saveDest = path.join(target.destDir, rawName);
                let n = 1;
                while (fs.existsSync(saveDest)) {
                    saveDest = path.join(target.destDir, `${stem} (${n})${ext}`);
                    n++;
                }
                item.setSavePath(saveDest);
            }
            const dlId = 'wvdl_' + crypto.randomBytes(4).toString('hex');
            item.on('updated', () => {
                const rec = { id: dlId, sessionId: activeSid, filename: rawName, received: item.getReceivedBytes(), total: item.getTotalBytes(), status: 'downloading', path: saveDest || item.getSavePath() };
                if (dlMgr) dlMgr.recordWebviewDownloadEvent(rec);
                mainWindow?.webContents?.send('shiro:webview-download', rec);
            });
            item.once('done', (_e, state) => {
                const finalP = saveDest || item.getSavePath();
                if (state === 'completed' && dlMgr && finalP) {
                    const ver = dlMgr.verifyDownloadedFile(finalP, target?.expectedType || '');
                    if (!ver.ok) {
                        try { fs.unlinkSync(finalP); } catch (_) {}
                        const blocked = { id: dlId, sessionId: activeSid, filename: rawName, status: 'blocked', error: ver.error };
                        dlMgr.recordWebviewDownloadEvent(blocked);
                        mainWindow?.webContents?.send('shiro:webview-download', blocked);
                        return;
                    }
                    const att = backendRef?.storageManager?.createAttachment({
                        sessionId: activeSid,
                        sourcePath: finalP,
                        filename: path.basename(finalP),
                        referenceOnly: Boolean(target?.directToUserDir),
                        retention: target?.directToUserDir ? 'pinned' : 'session',
                    });
                    const doneRec = { id: dlId, sessionId: activeSid, filename: path.basename(finalP), status: 'completed', path: finalP, attachment: att?.ok ? att.attachment : null };
                    dlMgr.recordWebviewDownloadEvent(doneRec);
                    mainWindow?.webContents?.send('shiro:webview-download', doneRec);
                } else {
                    const failRec = { id: dlId, sessionId: activeSid, filename: rawName, status: state };
                    if (dlMgr) dlMgr.recordWebviewDownloadEvent(failRec);
                    mainWindow?.webContents?.send('shiro:webview-download', failRec);
                }
            });
        });
    } catch (_) {}

    ipcMain.handle('shiro:save-file-as', async (_ev, opts = {}) => {
        try {
            const attId = String(opts?.attachment_id || '').trim();
            const entry = attId ? backendRef?.storageManager?.getEntry(attId) : null;
            const srcPath = entry?.path || String(opts?.path || '');
            if (!srcPath || !fs.existsSync(srcPath)) return { ok: false, error: 'File no longer exists on disk.' };
            const dlg = await dialog.showSaveDialog(mainWindow, {
                title: 'Save Attachment As',
                defaultPath: entry?.name || path.basename(srcPath),
            });
            if (dlg.canceled || !dlg.filePath) return { ok: false, cancelled: true };
            fs.copyFileSync(srcPath, dlg.filePath);
            return { ok: true, path: dlg.filePath };
        } catch (err) {
            return { ok: false, error: err.message };
        }
    });

    ipcMain.handle('shiro:copy-image', async (_ev, opts = {}) => {
        try {
            const attId = String(opts?.attachment_id || '').trim();
            const entry = attId ? backendRef?.storageManager?.getEntry(attId) : null;
            const srcPath = entry?.path || String(opts?.path || '');
            if (!srcPath || !fs.existsSync(srcPath)) return { ok: false, error: 'Image file not found.' };
            const img = nativeImage.createFromPath(srcPath);
            if (img.isEmpty()) return { ok: false, error: 'Could not decode image.' };
            clipboard.writeImage(img);
            return { ok: true };
        } catch (err) {
            return { ok: false, error: err.message };
        }
    });

    ipcMain.handle('shiro:focus-main-window', () => {
        if (typeof focusAndRestoreMainWindow === 'function') focusAndRestoreMainWindow();
        return true;
    });

    ipcMain.handle('shiro:open-gemini-web', async () => {
        try {
            await shell.openExternal('https://gemini.google.com/app');
            return { ok: true };
        } catch (err) {
            return { ok: false, error: err.message };
        }
    });

    try {
        await mainWindow.loadURL(baseUrl);
    } catch (loadErr) {
        console.error('[ShiroHaru] loadURL error:', loadErr?.message || loadErr);
    }
    autoUpdater.start();
    const startupProto = pendingProtocolUrl || (Array.isArray(process.argv) ? process.argv.find(a => String(a || '').toLowerCase().startsWith('shiroharu://')) : null);
    if (startupProto && typeof global.__shiroHandleProtocolUrl === 'function') {
        pendingProtocolUrl = null;
        global.__shiroHandleProtocolUrl(startupProto);
    }
}

app.on('web-contents-created', (_event, contents) => {
    try {
        if (contents.getType() === 'webview') {
            contents.setWindowOpenHandler(({ url }) => {
                const targetUrl = String(url || '').trim();
                let sourceUrl = '';
                try { sourceUrl = String(contents.getURL() || ''); } catch (_) {}
                if (/^https?:\/\//i.test(targetUrl) && mainWindow && !mainWindow.isDestroyed()) {
                    mainWindow.webContents.send('shiro:webview-open-url', { url: targetUrl, sourceUrl });
                }
                return { action: 'deny' };
            });
        }
    } catch (_) {}
});

app.whenReady().then(async () => {
    try {
        await bootApp();
    } catch (err) {
        console.error('[ShiroHaru] bootApp error:', err?.message || err);
        if (mainWindow && !mainWindow.isDestroyed()) {
            const safeMsg = String(err?.message || 'Gagal memulai aplikasi ShiroHaru').replace(/[<>&]/g, '');
            mainWindow.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(`<!doctype html><html><body style="background:#121315;color:#f3f4f6;font-family:sans-serif;padding:32px;"><h3>ShiroHaru Startup Error</h3><pre style="white-space:pre-wrap;color:#fca5a5;">${safeMsg}</pre><button onclick="location.reload()" style="padding:8px 14px;cursor:pointer;">Reload</button></body></html>`)).catch(() => {});
        }
    }
});

app.on('before-quit', () => {
    try { autoUpdaterRef?.stop?.(); } catch (_) {}
    try { backendRef?.localLlamaManager?.shutdown?.(); } catch (_) {}
    try { backendRef?.storageManager?.runCleanup?.({ trigger: 'shutdown', sweepOrphans: true }); } catch (_) {}
    try { backendRef?.browserManager?.stopAllCdpSessions?.(); } catch (_) {}
    try { backendRef?.entitlementStore?.stopPolling?.(); } catch (_) {}
    try { backendRef?.gatewayDiscovery?.stopPolling?.(); } catch (_) {}
    try { backendRef?.geminiBridge?.stopLocalBridgeServer?.(); } catch (_) {}
});

app.on('window-all-closed', () => {
    if (serverRef) {
        try { serverRef.close(); } catch (_) {}
    }
    if (process.platform !== 'darwin') {
        app.quit();
    }
});
