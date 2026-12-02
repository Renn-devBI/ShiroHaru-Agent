const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('shiroDesktop', {
    selectFolder: (defaultPath) => ipcRenderer.invoke('shiro:select-folder', defaultPath || ''),
    openExternal: (url) => ipcRenderer.invoke('shiro:open-external', String(url || '')),
    getAppInfo: () => ipcRenderer.invoke('shiro:get-app-info'),
    relaunchAsAdmin: () => ipcRenderer.invoke('shiro:relaunch-admin'),
});
