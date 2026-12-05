'use strict';

const { contextBridge, ipcRenderer } = require('electron');

try {
  const { injectBrowserAction } = require('electron-chrome-extensions/browser-action');
  injectBrowserAction();
} catch (err) {
  console.warn('[Diecko] No se pudo inyectar browser-action:', err && err.message ? err.message : err);
}

const INVOKE_CHANNELS = new Set([
  'wipe-now',
  'select-extension',
  'confirm-external-open',
  'extensions-list',
  'extensions-toggle',
  'extensions-remove',
  'extensions-install-cws',
  'open-extension-manager',
  'tab-selected',
  'tab-removed',
  'get-app-info'
]);

const SEND_CHANNELS = new Set([
  'toggle-main-devtools',
  'extension-tab-created',
  'window-fullscreen-toggle'
]);

const LISTEN_CHANNELS = new Set([
  'external-open-request',
  'mouse-nav',
  'shortcut-action',
  'extension-create-tab',
  'extension-select-tab',
  'extension-remove-tab',
  'extension-toast',
  'download-progress'
]);

contextBridge.exposeInMainWorld('diecko', {
  invoke(channel, ...args) {
    if (!INVOKE_CHANNELS.has(channel)) {
      return Promise.reject(new Error(`Canal IPC no permitido: ${channel}`));
    }
    return ipcRenderer.invoke(channel, ...args);
  },

  send(channel, ...args) {
    if (!SEND_CHANNELS.has(channel)) {
      throw new Error(`Canal IPC no permitido: ${channel}`);
    }
    ipcRenderer.send(channel, ...args);
  },

  on(channel, callback) {
    if (!LISTEN_CHANNELS.has(channel) || typeof callback !== 'function') {
      throw new Error(`Suscripción IPC no permitida: ${channel}`);
    }
    const wrapped = (_event, ...args) => callback(...args);
    ipcRenderer.on(channel, wrapped);
    return () => ipcRenderer.removeListener(channel, wrapped);
  }
});
