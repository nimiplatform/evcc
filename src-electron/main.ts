import { configureNimiElectronAppHostProfile } from '@nimiplatform/kit/shell/electron/host-profile';
import {
  app,
  BrowserWindow,
  ipcMain,
  Menu,
  net,
  protocol,
  safeStorage,
  session,
  webContents,
} from 'electron';
import { existsSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  DEFAULT_EVCC_URL,
  encodeEvccProxyBaseUrl,
  EvccConnectionStore,
  EvccOriginAllowlist,
  handleEvccProxyRequest,
  isEvccProxyPathname,
  loginEvccAdminPassword,
  testEvccConnection,
  toPublicConnectionProfile,
  type EvccAuthMode,
  type EvccSecretCipher,
} from './evcc-proxy.js';
import {
  createEvccSessionLifecycleHandlers,
  type EvccSessionLifecycleController,
} from './evcc-session-lifecycle.js';

declare const __NIMI_ELECTRON_PRODUCTION__: boolean;

try {
  configureNimiElectronAppHostProfile(app);
} catch (error) {
  process.stderr.write(
    `[nimi-app-host-profile] ${error instanceof Error ? error.message : String(error)}\n`,
  );
  app.exit(78);
  throw error;
}

const {
  createNimiElectronAppChromeHost,
  isAllowedElectronRendererUrl,
  NIMI_ELECTRON_APP_ASSET_PROTOCOL_REGISTRATION,
  registerNimiElectronAppBridge,
} = await import('@nimiplatform/kit/shell/electron/main');

const APP_ID = 'io.github.nimiplatform.evcc';
const NATIVE_BUNDLE_IDENTIFIER = 'ai.nimi.apps.io.github.nimiplatform.evcc';
const COMPANION_STORAGE_DIR = 'evcc-companion';
const ALLOWLIST_FILENAME = 'proxy-allowlist.json';
const CONNECTION_FILENAME = 'connection.json';
const IS_PRODUCTION_BUNDLE =
  typeof __NIMI_ELECTRON_PRODUCTION__ !== 'undefined' && __NIMI_ELECTRON_PRODUCTION__;

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(currentDir, '..');
const appIconPath = path.join(
  currentDir,
  process.platform === 'win32'
    ? 'app-icon.ico'
    : process.platform === 'darwin'
      ? 'app-icon-macos.png'
      : 'app-icon.png',
);
if (IS_PRODUCTION_BUNDLE && !existsSync(appIconPath)) {
  throw new Error('Packaged App icon is missing.');
}
const windowIcon = existsSync(appIconPath) ? appIconPath : undefined;
const preloadPath = path.join(currentDir, 'preload.cjs');
const productionRendererUrl = 'https://evcc.invalid/';
const developmentRendererUrl = readDevelopmentRendererUrl();
const rendererUrl = developmentRendererUrl || productionRendererUrl;
const allowedRendererUrls = [rendererUrl];

let resettingRenderer = false;
let quitting = false;
let hardwareControlUnlocked = false;
let allowlist: EvccOriginAllowlist | undefined;
let connectionStore: EvccConnectionStore | undefined;
let sessionLifecycle: EvccSessionLifecycleController | undefined;

app.setName('evcc');
if (process.platform === 'win32') {
  app.setAppUserModelId(
    IS_PRODUCTION_BUNDLE ? NATIVE_BUNDLE_IDENTIFIER : `ai.nimi.dev.apps.${APP_ID}`,
  );
}

const chromeHost = createNimiElectronAppChromeHost({
  allowedRendererUrls,
  app,
  menu: {
    buildFromTemplate: (template) =>
      Menu.buildFromTemplate(template as Electron.MenuItemConstructorOptions[]),
    setApplicationMenu: (menu) => Menu.setApplicationMenu(menu as Electron.Menu | null),
  },
  metadata: { name: 'evcc', version: '0.214.0' },
  titleBarStyle: 'native',
});

protocol.registerSchemesAsPrivileged([NIMI_ELECTRON_APP_ASSET_PROTOCOL_REGISTRATION]);

function assertAllowedIpcSender(event: Electron.IpcMainInvokeEvent): void {
  const senderUrl = event.senderFrame?.url || event.sender.getURL();
  if (!isAllowedElectronRendererUrl(senderUrl, allowedRendererUrls)) {
    throw new Error('Unauthorized renderer origin.');
  }
}

const electronSafeStorageCipher: EvccSecretCipher = {
  isAvailable: () => {
    try {
      return safeStorage.isEncryptionAvailable();
    } catch {
      return false;
    }
  },
  encrypt: (plaintext) => safeStorage.encryptString(plaintext).toString('base64'),
  decrypt: (ciphertext) => safeStorage.decryptString(Buffer.from(ciphertext, 'base64')),
};

void app.whenReady().then(async () => {
  if (process.platform === 'darwin' && !IS_PRODUCTION_BUNDLE && windowIcon) {
    app.dock?.setIcon(windowIcon);
  }

  const companionDir = path.join(app.getPath('userData'), COMPANION_STORAGE_DIR);
  allowlist = new EvccOriginAllowlist(path.join(companionDir, ALLOWLIST_FILENAME));
  await allowlist.load();
  connectionStore = new EvccConnectionStore(
    path.join(companionDir, CONNECTION_FILENAME),
    allowlist,
    electronSafeStorageCipher,
  );
  const loaded = await connectionStore.load();
  await allowlist.syncOrigins(loaded ? [loaded.serverOrigin] : []);

  sessionLifecycle = createEvccSessionLifecycleHandlers({
    onRelockHardware: () => {
      hardwareControlUnlocked = false;
    },
    onClearCredentials: async () => {
      await connectionStore?.clear();
    },
    resetRenderer: resetAccountScopedRenderer,
  });

  registerNimiElectronAppBridge({
    allowedRendererUrls,
    appId: APP_ID,
    assetMediaPlatform: {
      protocol,
      webContents,
      webRequest: session.defaultSession.webRequest,
    },
    chromeHost,
    ipcMain,
    onSessionReady: () => undefined,
    onSessionInvalidated: () => {
      sessionLifecycle?.onSessionInvalidated();
    },
  });

  const renderer = new URL(rendererUrl);

  ipcMain.handle('evcc:get-connection', async (event) => {
    assertAllowedIpcSender(event);
    const pub = connectionStore?.getPublicProfile();
    if (!pub) return null;
    return {
      ...pub,
      proxyBaseUrl: encodeEvccProxyBaseUrl(pub.serverUrl, renderer.origin),
    };
  });

  ipcMain.handle('evcc:get-reconnect-hint', async (event) => {
    assertAllowedIpcSender(event);
    return connectionStore?.getReconnectHint() ?? null;
  });

  ipcMain.handle('evcc:get-hardware-safety-state', async (event) => {
    assertAllowedIpcSender(event);
    return { hardwareControlUnlocked };
  });

  ipcMain.handle(
    'evcc:set-hardware-control-unlocked',
    async (event, payload: { unlocked?: unknown }) => {
      assertAllowedIpcSender(event);
      hardwareControlUnlocked = payload?.unlocked === true;
      return { hardwareControlUnlocked };
    },
  );

  ipcMain.handle(
    'evcc:test-connection',
    async (event, payload: { serverUrl?: unknown; authMode?: unknown; secret?: unknown }) => {
      assertAllowedIpcSender(event);
      const authMode: EvccAuthMode =
        payload?.authMode === 'api-key' || payload?.authMode === 'cookie' ? payload.authMode : 'none';
      return testEvccConnection({
        serverUrl:
          typeof payload?.serverUrl === 'string' && payload.serverUrl.trim()
            ? payload.serverUrl
            : DEFAULT_EVCC_URL,
        authMode,
        secret: typeof payload?.secret === 'string' ? payload.secret : undefined,
      });
    },
  );

  ipcMain.handle(
    'evcc:login-admin-and-save',
    async (event, payload: { serverUrl?: unknown; password?: unknown; label?: unknown }) => {
      assertAllowedIpcSender(event);
      if (!connectionStore) throw new Error('evcc connection store is not initialized.');
      hardwareControlUnlocked = false;
      const login = await loginEvccAdminPassword({
        serverUrl:
          typeof payload?.serverUrl === 'string' && payload.serverUrl.trim()
            ? payload.serverUrl
            : DEFAULT_EVCC_URL,
        password: typeof payload?.password === 'string' ? payload.password : '',
      });
      if (!login.ok) return { ok: false, error: login.error };
      const saved = await connectionStore.save({
        serverUrl: login.serverUrl,
        authMode: 'cookie',
        secret: login.authCookieValue,
        label: typeof payload?.label === 'string' ? payload.label : undefined,
      });
      const pub = toPublicConnectionProfile(saved);
      return {
        ok: true,
        connection: {
          ...pub,
          proxyBaseUrl: encodeEvccProxyBaseUrl(pub.serverUrl, renderer.origin),
        },
      };
    },
  );

  ipcMain.handle(
    'evcc:save-connection',
    async (
      event,
      payload: { serverUrl?: unknown; authMode?: unknown; secret?: unknown; label?: unknown },
    ) => {
      assertAllowedIpcSender(event);
      if (!connectionStore) throw new Error('evcc connection store is not initialized.');
      hardwareControlUnlocked = false;
      const authMode: EvccAuthMode =
        payload?.authMode === 'api-key' || payload?.authMode === 'cookie' ? payload.authMode : 'none';
      const saved = await connectionStore.save({
        serverUrl:
          typeof payload?.serverUrl === 'string' && payload.serverUrl.trim()
            ? payload.serverUrl
            : DEFAULT_EVCC_URL,
        authMode,
        secret: typeof payload?.secret === 'string' ? payload.secret : undefined,
        label: typeof payload?.label === 'string' ? payload.label : undefined,
      });
      const pub = toPublicConnectionProfile(saved);
      return {
        ...pub,
        proxyBaseUrl: encodeEvccProxyBaseUrl(pub.serverUrl, renderer.origin),
      };
    },
  );

  ipcMain.handle('evcc:disconnect', async (event) => {
    assertAllowedIpcSender(event);
    hardwareControlUnlocked = false;
    await connectionStore?.clear();
    return { ok: true };
  });

  protocol.handle(renderer.protocol.slice(0, -1), async (request) => {
    const url = new URL(request.url);
    if (url.host !== renderer.host) return new Response(null, { status: 403 });

    if (isEvccProxyPathname(url.pathname)) {
      if (!allowlist) {
        return Response.json({ error: 'evcc proxy is not ready.' }, { status: 503 });
      }
      return handleEvccProxyRequest(request, {
        allowlist,
        activeServerUrl: connectionStore?.get()?.serverUrl ?? null,
        getActiveAuthHeaders: (origin) => connectionStore?.getAuthHeadersForOrigin(origin) ?? null,
        getActiveServerBasePath: (origin) => connectionStore?.getBasePathnameForOrigin(origin) ?? null,
        isHardwareControlUnlocked: () => hardwareControlUnlocked,
        rendererOrigin: renderer.origin,
      });
    }

    if (developmentRendererUrl) {
      return net.fetch(request, { bypassCustomProtocolHandlers: true });
    }

    const baseDir = path.join(appRoot, 'dist', 'renderer');
    if (url.pathname === '/' || url.pathname === '/index.html') {
      const indexFile = path.join(baseDir, 'index.html');
      if (!existsSync(indexFile)) return new Response(null, { status: 404 });
      const rawHtml = await readFile(indexFile, 'utf8');
      return new Response(rawHtml, {
        headers: { 'cache-control': 'no-store', 'content-type': 'text/html; charset=utf-8' },
        status: 200,
      });
    }

    let requestedPath: string;
    try {
      requestedPath = decodeURIComponent(url.pathname);
    } catch {
      return new Response(null, { status: 400 });
    }
    if (requestedPath.includes('\0')) return new Response(null, { status: 400 });
    const resolvedFile = path.resolve(baseDir, `.${requestedPath}`);
    const normalizedBase = path.resolve(baseDir);
    const within =
      process.platform === 'win32'
        ? resolvedFile.toLowerCase().startsWith(`${normalizedBase.toLowerCase()}${path.sep}`)
        : resolvedFile.startsWith(`${normalizedBase}${path.sep}`);
    if (within && existsSync(resolvedFile) && statSync(resolvedFile).isFile()) {
      return net.fetch(pathToFileURL(resolvedFile).href);
    }
    return new Response(null, { status: 404 });
  });

  await createMainWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) void createMainWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && !resettingRenderer && BrowserWindow.getAllWindows().length === 0) {
    app.quit();
  }
});

app.on('before-quit', () => {
  quitting = true;
});

async function createMainWindow(): Promise<void> {
  const win = new BrowserWindow({
    autoHideMenuBar: true,
    height: 860,
    icon: windowIcon,
    minHeight: 600,
    minWidth: 520,
    title: 'evcc',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: preloadPath,
      sandbox: true,
    },
    width: 1320,
  });
  chromeHost.bindWindow(win);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event, targetUrl) => {
    try {
      if (
        !isAllowedElectronRendererUrl(targetUrl, allowedRendererUrls) ||
        isEvccProxyPathname(new URL(targetUrl).pathname)
      ) {
        event.preventDefault();
      }
    } catch {
      event.preventDefault();
    }
  });
  try {
    await win.loadURL(rendererUrl);
  } catch (error) {
    if (!win.isDestroyed()) throw error;
  }
}

function readDevelopmentRendererUrl(): string {
  const flag = '--nimi-dev-renderer-url';
  const prefix = '--nimi-dev-renderer-url=';
  if (IS_PRODUCTION_BUNDLE && process.argv.some((v) => v === flag || v.startsWith(prefix))) {
    throw new Error('The production Electron bundle rejects --nimi-dev-renderer-url.');
  }
  if (process.argv.includes(flag)) throw new Error('Nimi development renderer URL is missing.');
  const values = process.argv.filter((v) => v.startsWith(prefix));
  if (values.length === 0) return '';
  if (values.length !== 1) throw new Error('Nimi development renderer URL must be singular.');
  const parsed = new URL(values[0]!.slice(prefix.length));
  if (
    parsed.protocol !== 'http:' ||
    !['127.0.0.1', '::1', '[::1]', 'localhost'].includes(parsed.hostname.toLowerCase()) ||
    !parsed.port ||
    parsed.username ||
    parsed.password ||
    (parsed.pathname !== '/' && parsed.pathname !== '') ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error('Nimi development renderer URL must be exact loopback.');
  }
  return parsed.origin;
}

function resetAccountScopedRenderer(): void {
  const windows = BrowserWindow.getAllWindows();
  if (quitting || windows.length === 0) return;
  resettingRenderer = true;
  try {
    for (const win of windows) win.destroy();
    void createMainWindow().catch((error: unknown) => {
      process.stderr.write(
        `[nimi-app-session-reset] ${error instanceof Error ? error.message : String(error)}\n`,
      );
    });
  } finally {
    resettingRenderer = false;
  }
}
