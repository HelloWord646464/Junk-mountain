const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('desktop', {
  isApp: true,
  quit: () => ipcRenderer.send('quit'),
  setFullscreen: on => ipcRenderer.send('fullscreen', on),
  info: () => ipcRenderer.invoke('app-info'),
  onUpdate: cb => ipcRenderer.on('update-status', (_e, s) => cb(s)),
  installUpdate: () => ipcRenderer.send('install-update'),
});
