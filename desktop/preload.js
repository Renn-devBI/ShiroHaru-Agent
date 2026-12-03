const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('shiroDesktop', {
    selectFolder: (defaultPath) => ipcRenderer.invoke('shiro:select-folder', defaultPath || ''),
    openExternal: (url) => ipcRenderer.invoke('shiro:open-external', String(url || '')),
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
    windowReload: () => ipcRenderer.invoke('shiro:win-reload'),
    windowFullscreen: () => ipcRenderer.invoke('shiro:win-fullscreen'),
    onMaximizeChange: (cb) => {
        if (typeof cb !== 'function') return;
        ipcRenderer.on('shiro:maximize-changed', (_ev, isMax) => cb(Boolean(isMax)));
    },
});
