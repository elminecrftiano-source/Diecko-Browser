'use strict';

const {
  app,
  BrowserWindow,
  Menu,
  clipboard,
  dialog,
  ipcMain,
  session,
  shell,
  webContents
} = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

// Debe importarse antes de app.whenReady() para registrar el protocolo privilegiado crx://
let ElectronChromeExtensions = null;
try {
  ({ ElectronChromeExtensions } = require('electron-chrome-extensions'));
} catch (err) {
  console.warn('[Diecko] electron-chrome-extensions no disponible:', err.message);
}

let chromeWebStore = null;
try {
  chromeWebStore = require('electron-chrome-web-store');
} catch (err) {
  console.warn('[Diecko] electron-chrome-web-store no disponible:', err.message);
}

let mainWindow = null;
let extensionManagerWindow = null;
let browserSession = null;
let chromeExtensions = null;
let cleanUserAgent = '';

const knownExtensions = new Map(); // id -> metadata
const pendingTabRequests = new Map(); // requestId -> { resolve, reject, timer }
const APP_ICON_PATH = path.join(__dirname, 'assets', 'diecko.ico');
const ALLOWED_WEB_PROTOCOLS = new Set(['http:', 'https:']);

function getAppIcon() {
  return fs.existsSync(APP_ICON_PATH) ? APP_ICON_PATH : undefined;
}
const ALLOWED_GUEST_PROTOCOLS = new Set(['http:', 'https:', 'about:', 'chrome-extension:', 'data:', 'blob:', 'devtools:']);

let lastShortcut = { action: '', ts: 0 };

function getCwsExtensionsPath() {
  return path.join(app.getPath('userData'), 'Extensions');
}

function getExtensionsConfigPath() {
  return path.join(app.getPath('userData'), 'diecko-extensions.json');
}

function readExtensionsConfig() {
  const cfgPath = getExtensionsConfigPath();
  try {
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      return {
        disabledIds: Array.isArray(parsed.disabledIds) ? parsed.disabledIds : [],
        unpackedExtensions: Array.isArray(parsed.unpackedExtensions) ? parsed.unpackedExtensions : []
      };
    }
  } catch (err) {
    console.warn('[Diecko] Error leyendo configuración de extensiones:', err.message);
  }
  return { disabledIds: [], unpackedExtensions: [] };
}

function writeExtensionsConfig(cfg) {
  const cfgPath = getExtensionsConfigPath();
  try {
    fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
    fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), 'utf8');
  } catch (err) {
    console.warn('[Diecko] Error guardando configuración de extensiones:', err.message);
  }
}

function isTrustedMainRenderer(sender) {
  return !!mainWindow && !mainWindow.isDestroyed() && sender === mainWindow.webContents;
}

function isTrustedExtensionUI(sender) {
  if (isTrustedMainRenderer(sender)) return true;
  return !!extensionManagerWindow && !extensionManagerWindow.isDestroyed() &&
    sender === extensionManagerWindow.webContents;
}

function isSafeWebUrl(value) {
  try {
    const url = new URL(value);
    return ALLOWED_WEB_PROTOCOLS.has(url.protocol);
  } catch {
    return false;
  }
}

function isAllowedGuestUrl(value) {
  if (!value) return false;
  try {
    const url = new URL(value);
    return ALLOWED_GUEST_PROTOCOLS.has(url.protocol);
  } catch {
    return false;
  }
}

function sendToRenderer(channel, ...args) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, ...args);
  }
}

function notifyExtensionManagerUpdated() {
  if (extensionManagerWindow && !extensionManagerWindow.isDestroyed()) {
    extensionManagerWindow.webContents.send('extensions-updated');
  }
}

// --- Limpieza segura de rastros de actividad en Windows ---
async function clearDirectoryContents(dirPath, filterFn = null) {
  let removed = 0;
  try {
    const entries = await fs.promises.readdir(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      if (filterFn && !filterFn(entry)) continue;
      const fullPath = path.join(dirPath, entry.name);
      try {
        await fs.promises.rm(fullPath, { recursive: true, force: true });
        removed++;
      } catch {
        // Algunos archivos pueden estar bloqueados por el sistema; continuar con el resto
      }
    }
  } catch {
    // La carpeta puede no existir
  }
  return removed;
}

async function clearWindowsActivityHistory() {
  if (process.platform !== 'win32') {
    return { success: true, message: 'Limpieza de rastros Windows omitida en este SO.' };
  }

  const localAppData = process.env.LOCALAPPDATA || path.join(process.env.USERPROFILE || '', 'AppData', 'Local');
  const appData = process.env.APPDATA || path.join(process.env.USERPROFILE || '', 'AppData', 'Roaming');

  let cleanedCount = 0;

  // 1. ActivitiesCache.db* (Timeline de Windows)
  const cdpDir = path.join(localAppData, 'ConnectedDevicesPlatform');
  try {
    const subdirs = await fs.promises.readdir(cdpDir, { withFileTypes: true });
    for (const dir of subdirs) {
      if (!dir.isDirectory()) continue;
      const targetDir = path.join(cdpDir, dir.name);
      cleanedCount += await clearDirectoryContents(
        targetDir,
        (e) => e.isFile() && e.name.startsWith('ActivitiesCache.db')
      );
    }
  } catch {
    // Ignorar si no existe
  }

  // 2. AutomaticDestinations & CustomDestinations (Archivos recientes / Jump Lists)
  cleanedCount += await clearDirectoryContents(
    path.join(appData, 'Microsoft', 'Windows', 'Recent', 'AutomaticDestinations')
  );
  cleanedCount += await clearDirectoryContents(
    path.join(appData, 'Microsoft', 'Windows', 'Recent', 'CustomDestinations')
  );

  return {
    success: true,
    message: cleanedCount > 0
      ? `Se eliminaron ${cleanedCount} archivo(s) de actividad reciente de Windows.`
      : 'Rastros de Windows limpios.'
  };
}

// --- Gestión de Extensiones ---
function getExtensionOptionsUrl(ext) {
  const manifest = ext?.manifest;
  if (!manifest) return '';
  const opt = manifest.options_ui?.page || manifest.options_page;
  if (!opt) return '';
  return `chrome-extension://${ext.id}/${opt.replace(/^\/+/, '')}`;
}

function recordLoadedExtension(extension, source = 'unknown') {
  if (!extension) return;
  const existing = knownExtensions.get(extension.id);
  knownExtensions.set(extension.id, {
    id: extension.id,
    name: extension.name || extension.manifest?.name || extension.id,
    version: extension.version || extension.manifest?.version || '0.0.0',
    description: extension.manifest?.description || existing?.description || '',
    path: extension.path || existing?.path || '',
    manifestVersion: extension.manifest?.manifest_version || 3,
    optionsUrl: getExtensionOptionsUrl(extension),
    source: existing?.source || source,
    enabled: true
  });
}

async function startExtensionServiceWorkerIfMV3(extension) {
  if (
    extension &&
    extension.manifest?.manifest_version === 3 &&
    extension.manifest?.background?.service_worker &&
    browserSession?.serviceWorkers
  ) {
    const scope = `chrome-extension://${extension.id}`;
    await browserSession.serviceWorkers.startWorkerForScope(scope).catch((err) => {
      console.warn(`[Diecko] No se pudo iniciar service worker de ${extension.id}:`, err.message);
    });
  }
}

function compareVersions(v1, v2) {
  const a = String(v1 || '0').split('.').map(Number);
  const b = String(v2 || '0').split('.').map(Number);
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const x = a[i] || 0;
    const y = b[i] || 0;
    if (x > y) return 1;
    if (x < y) return -1;
  }
  return 0;
}

async function discoverCwsExtensionDirectories(extensionsRoot) {
  const found = [];
  if (!fs.existsSync(extensionsRoot)) return found;

  let idDirs = [];
  try {
    idDirs = await fs.promises.readdir(extensionsRoot, { withFileTypes: true });
  } catch {
    return found;
  }

  for (const idEntry of idDirs) {
    if (!idEntry.isDirectory()) continue;
    const extBase = path.join(extensionsRoot, idEntry.name);
    const directManifest = path.join(extBase, 'manifest.json');

    if (fs.existsSync(directManifest)) {
      try {
        const manifest = JSON.parse(await fs.promises.readFile(directManifest, 'utf8'));
        found.push({ id: idEntry.name, path: extBase, manifest, source: 'store' });
      } catch {
        // Ignorar manifest inválido
      }
      continue;
    }

    let versionDirs = [];
    try {
      versionDirs = await fs.promises.readdir(extBase, { withFileTypes: true });
    } catch {
      continue;
    }

    let best = null;
    for (const verEntry of versionDirs) {
      if (!verEntry.isDirectory()) continue;
      const verPath = path.join(extBase, verEntry.name);
      const manifestPath = path.join(verPath, 'manifest.json');
      if (!fs.existsSync(manifestPath)) continue;
      try {
        const manifest = JSON.parse(await fs.promises.readFile(manifestPath, 'utf8'));
        if (!best || compareVersions(best.manifest.version, manifest.version) < 0) {
          best = { id: idEntry.name, path: verPath, manifest, source: 'store' };
        }
      } catch {
        // Ignorar manifest inválido
      }
    }
    if (best) found.push(best);
  }
  return found;
}

async function loadExtensionFromPath(extPath, source, disabledSet) {
  if (!fs.existsSync(path.join(extPath, 'manifest.json'))) return null;

  let manifest = {};
  try {
    manifest = JSON.parse(await fs.promises.readFile(path.join(extPath, 'manifest.json'), 'utf8'));
  } catch {
    return null;
  }

  const ext = await browserSession.extensions.loadExtension(extPath, { allowFileAccess: false });
  recordLoadedExtension(ext, source);

  if (disabledSet.has(ext.id)) {
    // Mantener metadatos para que el usuario pueda habilitarla después, pero descargarla ahora
    const meta = knownExtensions.get(ext.id);
    if (meta) meta.enabled = false;
    browserSession.extensions.removeExtension(ext.id);
    return null;
  }

  await startExtensionServiceWorkerIfMV3(ext);
  return ext;
}

async function loadAllConfiguredExtensions() {
  const cfg = readExtensionsConfig();
  const disabledSet = new Set(cfg.disabledIds);

  // 1. Extensiones de Chrome Web Store
  const cwsRoot = getCwsExtensionsPath();
  const cwsExtensions = await discoverCwsExtensionDirectories(cwsRoot);
  for (const item of cwsExtensions) {
    if (disabledSet.has(item.id)) {
      knownExtensions.set(item.id, {
        id: item.id,
        name: item.manifest?.name || item.id,
        version: item.manifest?.version || '0.0.0',
        description: item.manifest?.description || '',
        path: item.path,
        manifestVersion: item.manifest?.manifest_version || 3,
        optionsUrl: item.manifest?.options_ui?.page || item.manifest?.options_page
          ? `chrome-extension://${item.id}/${(item.manifest.options_ui?.page || item.manifest.options_page).replace(/^\/+/, '')}`
          : '',
        source: 'store',
        enabled: false
      });
      continue;
    }

    try {
      const ext = await browserSession.extensions.loadExtension(item.path, { allowFileAccess: false });
      recordLoadedExtension(ext, 'store');
      await startExtensionServiceWorkerIfMV3(ext);
      console.log(`[Diecko] Extensión CWS cargada: ${ext.name} (${ext.id})`);
    } catch (err) {
      console.warn(`[Diecko] Error cargando extensión CWS ${item.id}:`, err.message);
    }
  }

  // 2. Extensiones de fábrica en ./extensions o userData/extensions
  const factoryRoots = [
    path.join(app.getAppPath(), 'extensions'),
    path.join(app.getPath('userData'), 'extensions')
  ];
  for (const root of factoryRoots) {
    if (!fs.existsSync(root)) continue;
    let entries = [];
    try {
      entries = await fs.promises.readdir(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const extPath = path.join(root, entry.name);
      try {
        await loadExtensionFromPath(extPath, 'factory', disabledSet);
      } catch (err) {
        console.warn(`[Diecko] No se pudo cargar extensión de fábrica ${entry.name}:`, err.message);
      }
    }
  }

  // 3. Extensiones locales desempaquetadas guardadas por el usuario
  const validUnpacked = [];
  for (const entry of cfg.unpackedExtensions) {
    const extPath = typeof entry === 'string' ? entry : entry?.path;
    if (!extPath || !fs.existsSync(path.join(extPath, 'manifest.json'))) continue;

    if (entry?.id && disabledSet.has(entry.id)) {
      try {
        const manifest = JSON.parse(await fs.promises.readFile(path.join(extPath, 'manifest.json'), 'utf8'));
        knownExtensions.set(entry.id, {
          id: entry.id,
          name: manifest.name || path.basename(extPath),
          version: manifest.version || '0.0.0',
          description: manifest.description || '',
          path: extPath,
          manifestVersion: manifest.manifest_version || 3,
          optionsUrl: '',
          source: 'local',
          enabled: false
        });
        validUnpacked.push({ id: entry.id, path: extPath });
        continue;
      } catch {
        // Fallback al flujo normal
      }
    }

    try {
      const ext = await loadExtensionFromPath(extPath, 'local', disabledSet);
      const id = ext?.id || entry?.id;
      if (id) validUnpacked.push({ id, path: extPath });
    } catch (err) {
      console.warn(`[Diecko] No se pudo cargar extensión local ${extPath}:`, err.message);
    }
  }

  if (validUnpacked.length !== cfg.unpackedExtensions.length) {
    cfg.unpackedExtensions = validUnpacked;
    writeExtensionsConfig(cfg);
  }
}

async function listExtensions() {
  if (!browserSession) return [];
  const loaded = browserSession.extensions.getAllExtensions();
  const loadedIds = new Set();

  for (const ext of loaded) {
    loadedIds.add(ext.id);
    recordLoadedExtension(ext, knownExtensions.get(ext.id)?.source || 'store');
  }

  const list = [];
  for (const [id, meta] of knownExtensions.entries()) {
    list.push({
      ...meta,
      enabled: loadedIds.has(id)
    });
  }

  return list.sort((a, b) => a.name.localeCompare(b.name));
}

async function toggleExtension(extensionId, enable) {
  if (!browserSession) return { success: false, error: 'Sesión no disponible' };

  const cfg = readExtensionsConfig();
  const disabledSet = new Set(cfg.disabledIds);
  const loadedExt = browserSession.extensions.getExtension(extensionId);
  const meta = knownExtensions.get(extensionId);

  try {
    if (enable) {
      disabledSet.delete(extensionId);
      cfg.disabledIds = Array.from(disabledSet);
      writeExtensionsConfig(cfg);

      if (!loadedExt) {
        const extPath = meta?.path;
        if (!extPath || !fs.existsSync(path.join(extPath, 'manifest.json'))) {
          return { success: false, error: 'No se encontró la carpeta de la extensión para habilitarla.' };
        }
        const reloaded = await browserSession.extensions.loadExtension(extPath, { allowFileAccess: false });
        recordLoadedExtension(reloaded, meta?.source || 'store');
        await startExtensionServiceWorkerIfMV3(reloaded);
      }

      notifyExtensionManagerUpdated();
      return { success: true, message: `Extensión "${meta?.name || extensionId}" habilitada.` };
    } else {
      if (loadedExt) {
        recordLoadedExtension(loadedExt, meta?.source || 'store');
        const stored = knownExtensions.get(extensionId);
        if (stored) stored.enabled = false;
        browserSession.extensions.removeExtension(extensionId);
      }
      disabledSet.add(extensionId);
      cfg.disabledIds = Array.from(disabledSet);
      writeExtensionsConfig(cfg);

      notifyExtensionManagerUpdated();
      return { success: true, message: `Extensión "${meta?.name || extensionId}" deshabilitada.` };
    }
  } catch (error) {
    console.error('[Diecko] Error al cambiar el estado de la extensión:', error);
    return { success: false, error: error.message };
  }
}

async function removeExtensionById(extensionId) {
  if (!browserSession) return { success: false, error: 'Sesión no disponible' };

  const meta = knownExtensions.get(extensionId);
  const loadedExt = browserSession.extensions.getExtension(extensionId);
  const name = loadedExt?.name || meta?.name || extensionId;

  try {
    if (meta?.source === 'store' && chromeWebStore?.uninstallExtension) {
      await chromeWebStore.uninstallExtension(extensionId, {
        session: browserSession,
        extensionsPath: getCwsExtensionsPath()
      });
    } else {
      if (loadedExt) {
        browserSession.extensions.removeExtension(extensionId);
      }
    }

    knownExtensions.delete(extensionId);
    const cfg = readExtensionsConfig();
    cfg.disabledIds = cfg.disabledIds.filter((id) => id !== extensionId);
    cfg.unpackedExtensions = cfg.unpackedExtensions.filter((e) => (typeof e === 'string' ? true : e.id !== extensionId));
    writeExtensionsConfig(cfg);

    notifyExtensionManagerUpdated();
    return { success: true, message: `Extensión "${name}" eliminada.` };
  } catch (error) {
    console.error('[Diecko] Error al eliminar la extensión:', error);
    return { success: false, error: error.message };
  }
}

function parseExtensionId(input) {
  const raw = String(input || '').trim();
  if (/^[a-p]{32}$/.test(raw)) return raw;
  const match = raw.match(/([a-p]{32})(?:[/?#]|$)/);
  return match ? match[1] : null;
}

async function installFromChromeWebStoreIdOrUrl(idOrUrl) {
  if (!chromeWebStore?.installExtension) {
    return { success: false, error: 'Soporte de Chrome Web Store no disponible.' };
  }
  const extensionId = parseExtensionId(idOrUrl);
  if (!extensionId) {
    return { success: false, error: 'ID o URL de Chrome Web Store inválido.' };
  }

  try {
    const cfg = readExtensionsConfig();
    cfg.disabledIds = cfg.disabledIds.filter((id) => id !== extensionId);
    writeExtensionsConfig(cfg);

    const ext = await chromeWebStore.installExtension(extensionId, {
      session: browserSession,
      extensionsPath: getCwsExtensionsPath(),
      loadExtensionOptions: { allowFileAccess: false }
    });
    recordLoadedExtension(ext, 'store');
    await startExtensionServiceWorkerIfMV3(ext);
    notifyExtensionManagerUpdated();
    return { success: true, id: ext.id, name: ext.name };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

// --- Atajos de teclado estándar de navegador ---
function dispatchShortcutAction(action, payload) {
  const now = Date.now();
  const sig = payload !== undefined ? `${action}:${payload}` : action;
  if (lastShortcut.action === sig && now - lastShortcut.ts < 35) {
    return;
  }
  lastShortcut = { action: sig, ts: now };
  sendToRenderer('shortcut-action', action, payload);
}

function installKeyboardShortcuts(contents) {
  contents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;

    const key = String(input.key || '').toLowerCase();
    const code = String(input.code || '');
    const ctrl = Boolean(input.control || input.meta);
    const shift = Boolean(input.shift);
    const alt = Boolean(input.alt);

    // Fullscreen (F11)
    if (!ctrl && !alt && !shift && key === 'f11') {
      event.preventDefault();
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.setFullScreen(!mainWindow.isFullScreen());
      }
      return;
    }

    // DevTools (F12 o Ctrl+Shift+I)
    if ((!ctrl && !alt && !shift && key === 'f12') || (ctrl && shift && !alt && key === 'i')) {
      event.preventDefault();
      dispatchShortcutAction('devtools');
      return;
    }

    // DevTools de la interfaz principal (Ctrl+Shift+Alt+I)
    if (ctrl && shift && alt && key === 'i') {
      event.preventDefault();
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (mainWindow.webContents.isDevToolsOpened()) mainWindow.webContents.closeDevTools();
        else mainWindow.webContents.openDevTools({ mode: 'detach' });
      }
      return;
    }

    // Reabrir pestaña cerrada (Ctrl+Shift+T) - ANTES de Ctrl+T
    if (ctrl && shift && !alt && key === 't') {
      event.preventDefault();
      dispatchShortcutAction('reopen-tab');
      return;
    }

    // Nueva pestaña (Ctrl+T)
    if (ctrl && !shift && !alt && key === 't') {
      event.preventDefault();
      dispatchShortcutAction('new-tab');
      return;
    }

    // Cerrar pestaña (Ctrl+W o Ctrl+F4)
    if ((ctrl && !shift && !alt && key === 'w') || (ctrl && !shift && !alt && key === 'f4')) {
      event.preventDefault();
      dispatchShortcutAction('close-tab');
      return;
    }

    // Cambiar pestañas (Ctrl+Tab / Ctrl+Shift+Tab / Ctrl+PageUp / Ctrl+PageDown)
    if (ctrl && !alt && (key === 'tab' || code === 'Tab')) {
      event.preventDefault();
      dispatchShortcutAction(shift ? 'prev-tab' : 'next-tab');
      return;
    }
    if (ctrl && !shift && !alt && (key === 'pagedown' || code === 'PageDown')) {
      event.preventDefault();
      dispatchShortcutAction('next-tab');
      return;
    }
    if (ctrl && !shift && !alt && (key === 'pageup' || code === 'PageUp')) {
      event.preventDefault();
      dispatchShortcutAction('prev-tab');
      return;
    }

    // Ir a pestaña 1..8 y última (Ctrl+1..9)
    if (ctrl && !shift && !alt) {
      const digitMatch = code.match(/^Digit([1-9])$/) || code.match(/^Numpad([1-9])$/);
      const numStr = digitMatch ? digitMatch[1] : (/^[1-9]$/.test(key) ? key : null);
      if (numStr) {
        event.preventDefault();
        const n = Number(numStr);
        if (n === 9) dispatchShortcutAction('select-last-tab');
        else dispatchShortcutAction('select-tab-index', n - 1);
        return;
      }
    }

    // Enfocar barra de direcciones (Ctrl+L, Alt+D, F6)
    if ((ctrl && !shift && !alt && key === 'l') ||
        (!ctrl && !shift && alt && key === 'd') ||
        (!ctrl && !shift && !alt && key === 'f6')) {
      event.preventDefault();
      dispatchShortcutAction('focus-url');
      return;
    }

    // Buscar en página (Ctrl+F)
    if (ctrl && !shift && !alt && key === 'f') {
      event.preventDefault();
      dispatchShortcutAction('find-in-page');
      return;
    }

    // Recarga forzada (Ctrl+Shift+R / Ctrl+F5 / Shift+F5) - ANTES de Ctrl+R / F5
    if ((ctrl && shift && !alt && key === 'r') ||
        (ctrl && !shift && !alt && key === 'f5') ||
        (!ctrl && shift && !alt && key === 'f5')) {
      event.preventDefault();
      dispatchShortcutAction('hard-reload');
      return;
    }

    // Recargar (Ctrl+R / F5)
    if ((ctrl && !shift && !alt && key === 'r') || (!ctrl && !shift && !alt && key === 'f5')) {
      event.preventDefault();
      dispatchShortcutAction('reload');
      return;
    }

    // Zoom (Ctrl++, Ctrl+-, Ctrl+0)
    if (ctrl && !alt && (key === '+' || key === '=' || code === 'Equal' || code === 'NumpadAdd')) {
      event.preventDefault();
      dispatchShortcutAction('zoom-in');
      return;
    }
    if (ctrl && !alt && !shift && (key === '-' || key === '_' || code === 'Minus' || code === 'NumpadSubtract')) {
      event.preventDefault();
      dispatchShortcutAction('zoom-out');
      return;
    }
    if (ctrl && !alt && !shift && (key === '0' || code === 'Digit0' || code === 'Numpad0')) {
      event.preventDefault();
      dispatchShortcutAction('zoom-reset');
      return;
    }

    // Navegación atrás/adelante/inicio (Alt+Left, Alt+Right, Alt+Home, BrowserBack, BrowserForward)
    if ((!ctrl && !shift && alt && (key === 'arrowleft' || code === 'ArrowLeft')) || key === 'browserback') {
      event.preventDefault();
      dispatchShortcutAction('go-back');
      return;
    }
    if ((!ctrl && !shift && alt && (key === 'arrowright' || code === 'ArrowRight')) || key === 'browserforward') {
      event.preventDefault();
      dispatchShortcutAction('go-forward');
      return;
    }
    if (!ctrl && !shift && alt && (key === 'home' || code === 'Home')) {
      event.preventDefault();
      dispatchShortcutAction('go-home');
      return;
    }

    // Gestor de extensiones (Ctrl+Shift+E)
    if (ctrl && shift && !alt && key === 'e') {
      event.preventDefault();
      createExtensionManagerWindow();
      return;
    }

    // Destruir rastro (Ctrl+Shift+Delete)
    if (ctrl && shift && !alt && (key === 'delete' || code === 'Delete')) {
      event.preventDefault();
      dispatchShortcutAction('wipe-now');
      return;
    }

    // Ajustes (Ctrl+,)
    if (ctrl && !shift && !alt && key === ',') {
      event.preventDefault();
      dispatchShortcutAction('toggle-settings');
      return;
    }

    // Escape: no prevenimos por defecto para no romper modales web, solo notificamos a la UI
    if (!ctrl && !shift && !alt && key === 'escape') {
      dispatchShortcutAction('escape');
    }
  });
}

function buildGuestContextMenu(guestContents, params) {
  const template = [];

  if (params.linkURL) {
    template.push(
      {
        label: 'Abrir enlace en una nueva pestaña',
        click: () => sendToRenderer('extension-create-tab', { url: params.linkURL, active: true })
      },
      {
        label: 'Abrir enlace en pestaña en segundo plano',
        click: () => sendToRenderer('extension-create-tab', { url: params.linkURL, active: false })
      },
      {
        label: 'Copiar dirección del enlace',
        click: () => clipboard.writeText(params.linkURL)
      },
      { type: 'separator' }
    );
  }

  if (params.mediaType === 'image' && params.srcURL) {
    template.push(
      {
        label: 'Abrir imagen en nueva pestaña',
        click: () => sendToRenderer('extension-create-tab', { url: params.srcURL, active: true })
      },
      {
        label: 'Guardar imagen como...',
        click: () => guestContents.downloadURL(params.srcURL)
      },
      {
        label: 'Copiar dirección de la imagen',
        click: () => clipboard.writeText(params.srcURL)
      },
      { type: 'separator' }
    );
  }

  if (params.isEditable) {
    template.push(
      { role: 'undo', label: 'Deshacer' },
      { role: 'redo', label: 'Rehacer' },
      { type: 'separator' },
      { role: 'cut', label: 'Cortar' },
      { role: 'copy', label: 'Copiar' },
      { role: 'paste', label: 'Pegar' },
      { role: 'selectAll', label: 'Seleccionar todo' },
      { type: 'separator' }
    );
  } else if (params.selectionText) {
    const trimmed = params.selectionText.trim();
    const preview = trimmed.length > 28 ? `${trimmed.slice(0, 28)}…` : trimmed;
    template.push(
      { role: 'copy', label: 'Copiar' },
      {
        label: `Buscar "${preview}" en nueva pestaña`,
        click: () => {
          const searchUrl = `https://duckduckgo.com/?q=${encodeURIComponent(trimmed)}`;
          sendToRenderer('extension-create-tab', { url: searchUrl, active: true });
        }
      },
      { type: 'separator' }
    );
  }

  template.push(
    {
      label: 'Atrás',
      enabled: guestContents.navigationHistory.canGoBack(),
      click: () => guestContents.navigationHistory.goBack()
    },
    {
      label: 'Adelante',
      enabled: guestContents.navigationHistory.canGoForward(),
      click: () => guestContents.navigationHistory.goForward()
    },
    {
      label: 'Recargar',
      click: () => guestContents.reload()
    }
  );

  if (chromeExtensions) {
    try {
      const extItems = chromeExtensions.getContextMenuItems(guestContents, params);
      if (extItems && extItems.length > 0) {
        template.push({ type: 'separator' }, ...extItems);
      }
    } catch (err) {
      console.warn('[Diecko] Error obteniendo menú contextual de extensiones:', err.message);
    }
  }

  template.push(
    { type: 'separator' },
    {
      label: 'Inspeccionar elemento',
      click: () => {
        guestContents.inspectElement(params.x, params.y);
      }
    }
  );

  const menu = Menu.buildFromTemplate(template);
  menu.popup({ window: mainWindow });
}

function installGuestHandlers(guestContents) {
  if (cleanUserAgent) {
    guestContents.setUserAgent(cleanUserAgent);
  }

  guestContents.setWindowOpenHandler(({ url, disposition }) => {
    if (isSafeWebUrl(url) || url.startsWith('chrome-extension://')) {
      const active = disposition !== 'background-tab';
      sendToRenderer('extension-create-tab', { url, active });
    }
    return { action: 'deny' };
  });

  guestContents.on('will-navigate', (event, url) => {
    if (!isAllowedGuestUrl(url)) {
      event.preventDefault();
    }
  });

  guestContents.on('context-menu', (_event, params) => {
    buildGuestContextMenu(guestContents, params);
  });

  installKeyboardShortcuts(guestContents);

  if (chromeExtensions && mainWindow && !mainWindow.isDestroyed()) {
    try {
      chromeExtensions.addTab(guestContents, mainWindow);
    } catch (err) {
      console.warn('[Diecko] Error registrando pestaña en sistema de extensiones:', err.message);
    }
  }
}

function installDownloadManager() {
  browserSession.on('will-download', async (_event, item, wc) => {
    item.pause();
    const owner = BrowserWindow.fromWebContents(wc) || mainWindow;
    const suggestedName = path.basename(item.getFilename() || 'download');

    try {
      const result = await dialog.showSaveDialog(owner, {
        title: 'Guardar descarga - Diecko',
        defaultPath: path.join(app.getPath('downloads'), suggestedName),
        buttonLabel: 'Guardar',
        properties: ['showOverwriteConfirmation', 'createDirectory']
      });

      if (result.canceled || !result.filePath) {
        item.cancel();
        return;
      }

      item.setSavePath(result.filePath);
      const fileName = path.basename(result.filePath);

      item.on('updated', (_ev, state) => {
        if (state === 'progressing' && !item.isPaused()) {
          const total = item.getTotalBytes();
          const received = item.getReceivedBytes();
          const percent = total > 0 ? Math.round((received / total) * 100) : null;
          sendToRenderer('download-progress', { fileName, state: 'progressing', percent });
        }
      });

      item.once('done', (_ev, state) => {
        sendToRenderer('download-progress', {
          fileName,
          state,
          filePath: result.filePath
        });
      });

      item.resume();
    } catch (error) {
      console.error('[Diecko] Error al preparar la descarga:', error);
      item.cancel();
      if (owner && !owner.isDestroyed()) {
        dialog.showErrorBox('Error de descarga', error.message);
      }
    }
  });
}

function setupExtensionEngine() {
  if (!ElectronChromeExtensions) return;

  ElectronChromeExtensions.handleCRXProtocol(browserSession);

  chromeExtensions = new ElectronChromeExtensions({
    session: browserSession,
    createTab(details) {
      return new Promise((resolve, reject) => {
        if (!mainWindow || mainWindow.isDestroyed()) {
          reject(new Error('Ventana principal no disponible'));
          return;
        }
        const requestId = crypto.randomUUID();
        const timer = setTimeout(() => {
          pendingTabRequests.delete(requestId);
          reject(new Error('Tiempo de espera agotado al crear pestaña'));
        }, 6000);

        pendingTabRequests.set(requestId, { resolve, reject, timer });
        sendToRenderer('extension-create-tab', {
          requestId,
          url: details.url || 'about:blank',
          active: details.active !== false
        });
      });
    },
    selectTab(tab) {
      if (tab && !tab.isDestroyed()) {
        sendToRenderer('extension-select-tab', tab.id);
      }
    },
    removeTab(tab) {
      if (tab && !tab.isDestroyed()) {
        sendToRenderer('extension-remove-tab', tab.id);
      }
    },
    createWindow(details) {
      const urls = details?.url
        ? (Array.isArray(details.url) ? details.url : [details.url])
        : [];

      if (details?.type === 'popup' && urls[0]) {
        const popupWin = new BrowserWindow({
          width: details.width || 460,
          height: details.height || 620,
          parent: mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined,
          icon: getAppIcon(),
          autoHideMenuBar: true,
          backgroundColor: '#121214',
          webPreferences: {
            session: browserSession,
            sandbox: true,
            nodeIntegration: false,
            contextIsolation: true
          }
        });
        popupWin.loadURL(urls[0]);
        return popupWin;
      }

      if (urls.length > 0) {
        urls.forEach((url, idx) => {
          sendToRenderer('extension-create-tab', { url, active: idx === 0 });
        });
      }
      return mainWindow;
    },
    removeWindow(win) {
      if (win && win !== mainWindow && !win.isDestroyed()) {
        win.close();
      }
    }
  });

  browserSession.extensions.on('extension-loaded', (_event, extension) => {
    recordLoadedExtension(extension, knownExtensions.get(extension.id)?.source || 'store');
    notifyExtensionManagerUpdated();
  });

  browserSession.extensions.on('extension-unloaded', (_event, extension) => {
    const meta = knownExtensions.get(extension.id);
    if (meta) meta.enabled = false;
    notifyExtensionManagerUpdated();
  });
}

function registerIpcHandlers() {
  ipcMain.on('toggle-main-devtools', (event) => {
    if (!isTrustedMainRenderer(event.sender)) return;
    if (mainWindow.webContents.isDevToolsOpened()) mainWindow.webContents.closeDevTools();
    else mainWindow.webContents.openDevTools({ mode: 'detach' });
  });

  ipcMain.on('window-fullscreen-toggle', (event) => {
    if (!isTrustedMainRenderer(event.sender)) return;
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setFullScreen(!mainWindow.isFullScreen());
    }
  });

  ipcMain.on('extension-tab-created', (event, { requestId, webContentsId, error }) => {
    if (!isTrustedMainRenderer(event.sender)) return;
    const pending = pendingTabRequests.get(requestId);
    if (!pending) return;
    clearTimeout(pending.timer);
    pendingTabRequests.delete(requestId);

    if (error) {
      pending.reject(new Error(error));
      return;
    }

    const wc = webContents.fromId(webContentsId);
    if (!wc || wc.isDestroyed()) {
      pending.reject(new Error('WebContents de pestaña no encontrado'));
      return;
    }
    pending.resolve([wc, mainWindow]);
  });

  ipcMain.handle('tab-selected', (event, webContentsId) => {
    if (!isTrustedMainRenderer(event.sender)) return;
    if (!chromeExtensions || typeof webContentsId !== 'number') return;
    const wc = webContents.fromId(webContentsId);
    if (wc && !wc.isDestroyed()) {
      try {
        chromeExtensions.selectTab(wc);
      } catch {
        // Ignorar si la pestaña aún se está inicializando
      }
    }
  });

  ipcMain.handle('tab-removed', (event, webContentsId) => {
    if (!isTrustedMainRenderer(event.sender)) return;
    if (!chromeExtensions || typeof webContentsId !== 'number') return;
    const wc = webContents.fromId(webContentsId);
    if (wc && !wc.isDestroyed()) {
      try {
        chromeExtensions.removeTab(wc);
      } catch {
        // Ignorar si ya fue removida
      }
    }
  });

  ipcMain.handle('get-app-info', (event) => {
    if (!isTrustedMainRenderer(event.sender)) throw new Error('IPC no autorizado.');
    return {
      version: app.getVersion(),
      chromeVersion: process.versions.chrome,
      electronVersion: process.versions.electron
    };
  });

  ipcMain.handle('wipe-now', async (event) => {
    if (!isTrustedMainRenderer(event.sender)) throw new Error('IPC no autorizado.');

    await browserSession.clearStorageData({
      storages: [
        'cookies', 'filesystem', 'indexdb', 'localstorage',
        'shadercache', 'websql', 'cachestorage'
      ]
    });
    await browserSession.clearCache();
    await browserSession.clearAuthCache();

    const historyResult = await clearWindowsActivityHistory();

    return {
      success: true,
      message: `Datos de navegación eliminados. ${historyResult.message}`
    };
  });

  ipcMain.handle('select-extension', async (event) => {
    if (!isTrustedExtensionUI(event.sender)) throw new Error('IPC no autorizado.');

    const owner = BrowserWindow.fromWebContents(event.sender) || mainWindow;
    const result = await dialog.showOpenDialog(owner, {
      title: 'Seleccionar carpeta de extensión Chromium (con manifest.json)',
      properties: ['openDirectory']
    });

    if (result.canceled || !result.filePaths[0]) {
      return { success: false, cancelled: true };
    }

    const extensionPath = result.filePaths[0];
    if (!fs.existsSync(path.join(extensionPath, 'manifest.json'))) {
      return { success: false, error: 'La carpeta seleccionada no contiene manifest.json.' };
    }

    try {
      const extension = await browserSession.extensions.loadExtension(extensionPath, {
        allowFileAccess: false
      });
      recordLoadedExtension(extension, 'local');
      await startExtensionServiceWorkerIfMV3(extension);

      const cfg = readExtensionsConfig();
      cfg.disabledIds = cfg.disabledIds.filter((id) => id !== extension.id);
      if (!cfg.unpackedExtensions.some((e) => (typeof e === 'string' ? e === extensionPath : e.id === extension.id))) {
        cfg.unpackedExtensions.push({ id: extension.id, path: extensionPath });
      }
      writeExtensionsConfig(cfg);
      notifyExtensionManagerUpdated();

      return { success: true, id: extension.id, name: extension.name || path.basename(extensionPath) };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle('confirm-external-open', async (event, targetUrl) => {
    if (!isTrustedMainRenderer(event.sender)) throw new Error('IPC no autorizado.');
    if (!isSafeWebUrl(targetUrl)) return false;

    const result = await dialog.showMessageBox(mainWindow, {
      type: 'question',
      title: 'Abrir enlace externo',
      message: 'Esta página quiere abrir un enlace en una nueva pestaña.',
      detail: targetUrl,
      buttons: ['Abrir nueva pestaña', 'Bloquear'],
      defaultId: 0,
      cancelId: 1,
      noLink: true
    });
    return result.response === 0;
  });

  // --- Gestión de Extensiones ---
  ipcMain.handle('extensions-list', async (event) => {
    if (!isTrustedExtensionUI(event.sender)) throw new Error('IPC no autorizado.');
    return await listExtensions();
  });

  ipcMain.handle('extensions-toggle', async (event, { id, enable }) => {
    if (!isTrustedExtensionUI(event.sender)) throw new Error('IPC no autorizado.');
    return await toggleExtension(id, enable);
  });

  ipcMain.handle('extensions-remove', async (event, id) => {
    if (!isTrustedExtensionUI(event.sender)) throw new Error('IPC no autorizado.');
    return await removeExtensionById(id);
  });

  ipcMain.handle('extensions-install-cws', async (event, idOrUrl) => {
    if (!isTrustedExtensionUI(event.sender)) throw new Error('IPC no autorizado.');
    return await installFromChromeWebStoreIdOrUrl(idOrUrl);
  });

  ipcMain.handle('extensions-open-options', async (event, id) => {
    if (!isTrustedExtensionUI(event.sender)) throw new Error('IPC no autorizado.');
    const ext = browserSession.extensions.getExtension(id);
    const meta = knownExtensions.get(id);
    const optionsUrl = ext ? getExtensionOptionsUrl(ext) : meta?.optionsUrl;
    if (!optionsUrl) {
      return { success: false, error: 'Esta extensión no tiene página de opciones.' };
    }
    sendToRenderer('extension-create-tab', { url: optionsUrl, active: true });
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.focus();
    return { success: true };
  });

  ipcMain.handle('extensions-open-cws', async (event) => {
    if (!isTrustedExtensionUI(event.sender)) throw new Error('IPC no autorizado.');
    sendToRenderer('extension-create-tab', { url: 'https://chromewebstore.google.com/', active: true });
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.focus();
    return { success: true };
  });

  ipcMain.handle('open-extension-manager', async (event) => {
    if (!isTrustedMainRenderer(event.sender)) throw new Error('IPC no autorizado.');
    createExtensionManagerWindow();
    return { success: true };
  });
}

function createExtensionManagerWindow() {
  if (extensionManagerWindow && !extensionManagerWindow.isDestroyed()) {
    extensionManagerWindow.focus();
    return;
  }

  extensionManagerWindow = new BrowserWindow({
    width: 860,
    height: 640,
    minWidth: 620,
    minHeight: 460,
    title: 'Gestor de Extensiones - Diecko',
    parent: mainWindow || undefined,
    icon: getAppIcon(),
    modal: false,
    autoHideMenuBar: true,
    backgroundColor: '#121214',
    webPreferences: {
      preload: path.join(__dirname, 'preload-extension-manager.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true
    }
  });

  extensionManagerWindow.loadFile(path.join(__dirname, 'extension-manager.html'));

  extensionManagerWindow.on('closed', () => {
    extensionManagerWindow = null;
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 840,
    minWidth: 850,
    minHeight: 560,
    title: 'Diecko',
    icon: getAppIcon(),
    autoHideMenuBar: true,
    backgroundColor: '#121214',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      webviewTag: true,
      // Necesario en el shell local para cargar electron-chrome-extensions/browser-action;
      // las pestañas web (<webview>) se ejecutan con sandbox activado de forma independiente.
      sandbox: false
    }
  });

  if (cleanUserAgent) {
    mainWindow.webContents.setUserAgent(cleanUserAgent);
  }

  installKeyboardShortcuts(mainWindow.webContents);

  mainWindow.on('app-command', (_event, cmd) => {
    if (cmd === 'browser-backward') sendToRenderer('mouse-nav', 'back');
    else if (cmd === 'browser-forward') sendToRenderer('mouse-nav', 'forward');
  });

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  mainWindow.webContents.on('did-attach-webview', (_event, guestContents) => {
    installGuestHandlers(guestContents);
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file://')) event.preventDefault();
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.loadFile(path.join(__dirname, 'index.html'));
}

if (process.platform === 'win32') {
  app.setAppUserModelId('com.diecko.browser');
}

app.whenReady().then(async () => {
  browserSession = session.defaultSession;

  const chromeVer = process.versions.chrome || '134.0.0.0';
  cleanUserAgent = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeVer} Safari/537.36`;
  browserSession.setUserAgent(cleanUserAgent);

  setupExtensionEngine();

  if (chromeWebStore?.installChromeWebStore) {
    try {
      await chromeWebStore.installChromeWebStore({
        session: browserSession,
        extensionsPath: getCwsExtensionsPath(),
        loadExtensions: false,
        minimumManifestVersion: 2,
        autoUpdate: true,
        async beforeInstall({ id, localizedName, manifest, icon, browserWindow }) {
          const parent = (browserWindow && !browserWindow.isDestroyed()) ? browserWindow : mainWindow;
          const res = await dialog.showMessageBox(parent, {
            type: 'question',
            title: 'Instalar extensión - Diecko',
            message: `¿Quieres instalar "${localizedName || manifest?.name || id}"?`,
            detail: `ID: ${id}\nVersión: ${manifest?.version || 'N/A'}\nOrigen: Chrome Web Store`,
            icon: icon && !icon.isEmpty() ? icon.resize({ width: 48, height: 48 }) : undefined,
            buttons: ['Instalar extensión', 'Cancelar'],
            defaultId: 0,
            cancelId: 1,
            noLink: true
          });
          return { action: res.response === 0 ? 'allow' : 'deny' };
        }
      });
      console.log('[Diecko] Soporte para Chrome Web Store inicializado.');
    } catch (error) {
      console.warn('[Diecko] No se pudo inicializar Chrome Web Store:', error.message);
    }
  }

  registerIpcHandlers();
  installDownloadManager();
  await loadAllConfiguredExtensions();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
