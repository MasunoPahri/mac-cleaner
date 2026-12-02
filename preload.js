'use strict';
// The only bridge between the window and the system. The page can ask for a scan,
// and send back item IDs to clean. It can never pass a command or a path.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('cleaner', {
  system: () => ipcRenderer.invoke('system'),
  scan: () => ipcRenderer.invoke('scan'),
  clean: (ids) => ipcRenderer.invoke('clean', Array.isArray(ids) ? ids.map(String) : []),
  openFullDiskAccess: () => ipcRenderer.invoke('open-full-disk-access'),
  onProgress: (fn) => {
    const handler = (_e, data) => fn(data);
    ipcRenderer.on('progress', handler);
    return () => ipcRenderer.removeListener('progress', handler);
  }
});
