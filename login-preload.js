const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('signin', {
  begin: () => ipcRenderer.invoke('sign-in:begin'),
  complete: (code) => ipcRenderer.invoke('sign-in:complete', code),
});
