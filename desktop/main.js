const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const { app, BrowserWindow, ipcMain, dialog, shell, safeStorage, Notification, nativeImage } = require('electron');

app.setName('ShiroHaru');
if (process.platform === 'win32') {
    app.setAppUserModelId('com.shiroharu.agent');
}

const { createAgentBackend } = require('./server/agentBackend');
const { checkIsOsAdmin } = require('./server/pcTools');

let mainWindow = null;
let serverRef = null;
let activeIconPath = path.join(__dirname, 'build', 'icon-light.png');

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
    app.quit();
} else {
    app.on('second-instance', () => {
        if (mainWindow) {
            if (mainWindow.isMinimized()) mainWindow.restore();
            mainWindow.focus();
        }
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

    const backend = createAgentBackend({
        templatesDir: resolveResourceDir('templates'),
        staticDir: resolveResourceDir('static'),
        profileDir: resolveResourceDir('profile'),
        userDataDir: app.getPath('userData'),
        safeStorage,
        onOpenExternal: (url) => {
            if (/^https?:\/\//i.test(String(url || ''))) {
                shell.openExternal(String(url));
            }
        },
        onNotify: ({ title, body }) => {
            showNativeNotification(title, body);
        },
    });

    const started = await backend.start(0);
    serverRef = started.server;
    const baseUrl = `http://127.0.0.1:${started.port}`;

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

    ipcMain.handle('shiro:open-external', async (_event, url) => {
        if (/^https?:\/\//i.test(String(url || ''))) {
            await shell.openExternal(String(url));
            return true;
        }
        return false;
    });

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
        if (mainWindow) mainWindow.webContents.toggleDevTools();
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

    mainWindow = new BrowserWindow({
        width: 1360,
        height: 880,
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
        },
    });

    mainWindow.on('maximize', () => mainWindow?.webContents?.send('shiro:maximize-changed', true));
    mainWindow.on('unmaximize', () => mainWindow?.webContents?.send('shiro:maximize-changed', false));

    mainWindow.webContents.setWindowOpenHandler(({ url }) => {
        if (/^https?:\/\//i.test(url)) {
            shell.openExternal(url);
        }
        return { action: 'deny' };
    });

    await mainWindow.loadURL(baseUrl);
}

app.whenReady().then(bootApp);

app.on('window-all-closed', () => {
    if (serverRef) {
        try { serverRef.close(); } catch (_) {}
    }
    if (process.platform !== 'darwin') {
        app.quit();
    }
});
