const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('overlay', {
  onData: (cb) => ipcRenderer.on('usage-data', (_e, data) => cb(data)),
  onError: (cb) => ipcRenderer.on('usage-error', (_e, message) => cb(message)),
  onNeedsAuth: (cb) => ipcRenderer.on('usage-needs-auth', (_e, info) => cb(info)),
  onVisibility: (cb) => ipcRenderer.on('panel-visibility', (_e, visible) => cb(visible)),
  requestUsage: () => ipcRenderer.send('usage-request'),
  openSignIn: () => ipcRenderer.send('open-sign-in'),
  checkForUpdates: () => ipcRenderer.send('check-for-updates'),
  reportHeight: (h) => ipcRenderer.send('content-size', h),
});
