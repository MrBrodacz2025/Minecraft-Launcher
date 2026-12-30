import { app, BrowserWindow, ipcMain, session, shell } from 'electron';
import * as path from 'path';
import { pathToFileURL } from 'url';
import log from 'electron-log';
import { autoUpdater } from 'electron-updater';

import { setupIpcHandlers } from './ipc';
import { UpdaterService } from '../updater/UpdaterService';
import { LoaderManager } from '../loader-manager/LoaderManager';
import { getLauncherDirectory } from '../shared/constants';
import { discordRPC } from '../services/DiscordRPCService';
import { isAllowedExternalUrl } from '../services/UrlPolicy';

// Configure logging
log.transports.file.level = 'debug';
log.transports.console.level = 'debug';
log.errorHandler.startCatching();

let mainWindow: BrowserWindow | null = null;
let loaderManager: LoaderManager | null = null;
let updaterService: UpdaterService | null = null;

const isDev = process.env.NODE_ENV === 'development' || !app.isPackaged;

async function createWindow(): Promise<void> {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 1024,
    minHeight: 600,
    frame: false,
    transparent: false,
    backgroundColor: '#0F0F0F',
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: '#0F0F0F',
      symbolColor: '#FFFFFF',
      height: 40,
    },
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      preload: path.join(__dirname, 'preload.js'),
    },
    // Packaged builds ship assets as extraResources, not next to the asar.
    icon: app.isPackaged
      ? path.join(process.resourcesPath, 'assets', 'icon.png')
      : path.join(__dirname, '../../../assets/icon.png'),
  });

  // The renderer never needs camera, microphone, notifications or device access.
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => {
    callback(false);
  });
  session.defaultSession.setPermissionCheckHandler(() => false);

  setupIpcHandlers(mainWindow);

  // Load the app
  const devAppUrl = 'http://localhost:3000';
  const rendererHtmlPath = path.join(__dirname, '../../renderer/index.html');
  const appUrl = isDev ? devAppUrl : pathToFileURL(rendererHtmlPath).toString();

  if (isDev) {
    await mainWindow.loadURL(devAppUrl);
  } else {
    log.info('Loading HTML from:', rendererHtmlPath);
    await mainWindow.loadFile(rendererHtmlPath);
  }

  // Log any renderer errors
  mainWindow.webContents.on('did-fail-load', (event, errorCode, errorDescription) => {
    log.error('Failed to load:', errorCode, errorDescription);
  });

  mainWindow.webContents.on('console-message', (event, level, message, line, sourceId) => {
    log.info('Renderer console:', message);
  });

  // The window must stay on the packaged app (or dev server in development).
  // Anything else is cancelled and, when it is a web link, opened externally.
  mainWindow.webContents.on('will-navigate', (event, url) => {
    const isAppUrl = url === appUrl || (isDev && url.startsWith(`${devAppUrl}/`));
    if (isAppUrl) return;

    event.preventDefault();
    log.warn(`Blocked in-window navigation to ${url}`);
    if (isAllowedExternalUrl(url)) {
      void shell.openExternal(url);
    }
  });

  // Handle external links
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternalUrl(url)) {
      void shell.openExternal(url);
    } else {
      log.warn(`Blocked window.open with disallowed URL: ${url}`);
    }
    return { action: 'deny' };
  });

  // Initialize services
  await initializeServices();

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  log.info('Main window created successfully');
}

async function initializeServices(): Promise<void> {
  try {
    // Initialize LoaderManager for periodic updates
    loaderManager = new LoaderManager();
    
    // Start periodic loader checks
    loaderManager.startPeriodicCheck((notification) => {
      if (mainWindow) {
        mainWindow.webContents.send('notification', notification);
      }
    });

    // Initialize UpdaterService
    updaterService = new UpdaterService(autoUpdater);
    
    if (!isDev) {
      await updaterService.checkForUpdates();
    }

    // Initialize Discord RPC
    try {
      await discordRPC.connect();
      log.info('Discord RPC initialized');
    } catch (error) {
      log.warn('Discord RPC failed to connect (Discord may not be running):', error);
    }

    log.info('Services initialized successfully');
  } catch (error) {
    log.error('Failed to initialize services:', error);
  }
}

// Ensure single instance
const gotTheLock = app.requestSingleInstanceLock();

if (!gotTheLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) {
        mainWindow.restore();
      }
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    // Ensure launcher directory exists
    const fs = await import('fs');
    const launcherDir = getLauncherDirectory();
    if (!fs.existsSync(launcherDir)) {
      fs.mkdirSync(launcherDir, { recursive: true });
    }

    await createWindow();

    app.on('activate', async () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        await createWindow();
      }
    });
  });

  app.on('window-all-closed', async () => {
    if (loaderManager) {
      loaderManager.stopPeriodicCheck();
    }
    // Disconnect Discord RPC
    try {
      await discordRPC.disconnect();
    } catch (error) {
      log.warn('Error disconnecting Discord RPC:', error);
    }
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });

  // Handle uncaught exceptions
  process.on('uncaughtException', (error) => {
    log.error('Uncaught exception:', error);
  });

  process.on('unhandledRejection', (reason) => {
    log.error('Unhandled rejection:', reason);
  });
}

export { mainWindow };
