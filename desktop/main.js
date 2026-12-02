const path = require('path');
const { spawn } = require('child_process');
const { app, BrowserWindow, ipcMain, dialog, shell, safeStorage } = require('electron');

app.setName('ShiroHaru');

const { createAgentBackend } = require('./server/agentBackend');
const { checkIsOsAdmin } = require('./server/pcTools');

let mainWindow = null;
let serverRef = null;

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

async function bootApp() {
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
    });

    const started = await backend.start(0);
    serverRef = started.server;
    const baseUrl = `http://127.0.0.1:${started.port}`;

    ipcMain.handle('shiro:select-folder', async (_event, defaultPath) => {
        const opts = {
            title: 'Pilih Folder Project',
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
        width: 1320,
        height: 860,
        minWidth: 960,
        minHeight: 640,
        backgroundColor: '#0f1012',
        autoHideMenuBar: true,
        title: 'ShiroHaru',
        icon: path.join(__dirname, 'build', 'icon.ico'),
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            contextIsolation: true,
            nodeIntegration: false,
        },
    });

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
