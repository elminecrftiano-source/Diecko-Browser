'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('extensionManager', {
  listExtensions: () => ipcRenderer.invoke('extensions-list'),
  toggleExtension: (id, enable) => ipcRenderer.invoke('extensions-toggle', { id, enable }),
  removeExtension: (id) => ipcRenderer.invoke('extensions-remove', id),
  installFromWebStore: (idOrUrl) => ipcRenderer.invoke('extensions-install-cws', idOrUrl),
  installUnpacked: () => ipcRenderer.invoke('select-extension'),
  openOptionsPage: (id) => ipcRenderer.invoke('extensions-open-options', id),
  openChromeWebStore: () => ipcRenderer.invoke('extensions-open-cws'),
  onExtensionsUpdated: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const wrapped = () => callback();
    ipcRenderer.on('extensions-updated', wrapped);
    return () => ipcRenderer.removeListener('extensions-updated', wrapped);
  }
});
