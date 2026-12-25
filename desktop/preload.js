const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('shiroDesktop', {
    selectFolder: (defaultPath) => ipcRenderer.invoke('shiro:select-folder', defaultPath || ''),
    selectFile: (opts) => ipcRenderer.invoke('shiro:select-file', opts || {}),
    openExternal: (url) => ipcRenderer.invoke('shiro:open-external', String(url || '')),
    openPath: (p) => ipcRenderer.invoke('shiro:open-path', String(p || '')),
    revealInExplorer: (p) => ipcRenderer.invoke('shiro:reveal-in-explorer', String(p || '')),
    googleNativeLogin: () => ipcRenderer.invoke('shiro:google-native-login'),
    googleNativeLogout: () => ipcRenderer.invoke('shiro:google-native-logout'),
    getAppInfo: () => ipcRenderer.invoke('shiro:get-app-info'),
    relaunchAsAdmin: () => ipcRenderer.invoke('shiro:relaunch-admin'),
    notify: (title, body) => ipcRenderer.invoke('shiro:notify', { title: String(title || 'ShiroHaru'), body: String(body || '') }),
    setTheme: (mode) => ipcRenderer.invoke('shiro:set-theme', mode === 'light' ? 'light' : 'dark'),
    windowMinimize: () => ipcRenderer.invoke('shiro:win-minimize'),
    windowMaximizeToggle: () => ipcRenderer.invoke('shiro:win-maximize'),
    windowClose: () => ipcRenderer.invoke('shiro:win-close'),
    windowIsMaximized: () => ipcRenderer.invoke('shiro:win-is-maximized'),
    windowAlwaysOnTop: (flag) => ipcRenderer.invoke('shiro:win-always-on-top', Boolean(flag)),
    windowZoom: (action) => ipcRenderer.invoke('shiro:win-zoom', String(action || 'reset')),
    windowDevTools: () => ipcRenderer.invoke('shiro:win-devtools'),
    getDiagnostics: () => ipcRenderer.invoke('shiro:get-diagnostics'),
    windowReload: () => ipcRenderer.invoke('shiro:win-reload'),
    windowFullscreen: () => ipcRenderer.invoke('shiro:win-fullscreen'),
    onMaximizeChange: (cb) => {
        if (typeof cb !== 'function') return;
        ipcRenderer.on('shiro:maximize-changed', (_ev, isMax) => cb(Boolean(isMax)));
    },
    saveFileAs: (opts) => ipcRenderer.invoke('shiro:save-file-as', opts || {}),
    copyImageToClipboard: (opts) => ipcRenderer.invoke('shiro:copy-image', opts || {}),
    openGeminiWebLogin: () => ipcRenderer.invoke('shiro:open-gemini-web'),
    focusMainWindow: () => ipcRenderer.invoke('shiro:focus-main-window'),
    onAuthCallback: (cb) => {
        if (typeof cb !== 'function') return;
        ipcRenderer.on('shiro:auth-callback', (_ev, payload) => cb(payload || {}));
    },
    onEntitlementsChanged: (cb) => {
        if (typeof cb !== 'function') return;
        ipcRenderer.on('entitlements:changed', (_ev, payload) => cb(payload || {}));
    },
    onWebviewDownload: (cb) => {
        if (typeof cb !== 'function') return;
        ipcRenderer.on('shiro:webview-download', (_ev, payload) => cb(payload || {}));
    },
    onWebviewOpenUrl: (cb) => {
        if (typeof cb !== 'function') return;
        ipcRenderer.on('shiro:webview-open-url', (_ev, payload) => cb(payload || {}));
    },
    getUpdateStatus: () => ipcRenderer.invoke('updater:status'),
    checkForUpdates: () => ipcRenderer.invoke('updater:check'),
    installUpdateAndRestart: () => ipcRenderer.invoke('updater:install'),
    onUpdateStatus: (cb) => {
        if (typeof cb !== 'function') return () => {};
        const handler = (_ev, payload) => cb(payload || {});
        ipcRenderer.on('updater:status', handler);
        return () => ipcRenderer.removeListener('updater:status', handler);
    },
});
