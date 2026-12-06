import { BrowserWindow, shell } from 'electron';
import path from 'node:path';
import { attachWindowStateTracking, getRestoredWindowState } from './services/windowState';

export interface WindowOptions {
  devServerUrl?: string;
}

export function createMainWindow(options: WindowOptions): BrowserWindow {
  // Restore the last size/position (clamped to the current displays) before the
  // window is constructed so it never flashes at the wrong geometry.
  const restored = getRestoredWindowState();
  const win = new BrowserWindow({
    ...restored.bounds,
    minWidth: 1100,
    minHeight: 680,
    show: false,
    backgroundColor: '#12141a',
    title: '灵织绘梦 · 材质工坊 — LingHue',
    // Windows/Linux draw their own menu UI and no application menu is
    // registered (see buildMenu in index.ts). Keeping this false means Alt can
    // never toggle a native menu bar into view; macOS uses its global menu.
    autoHideMenuBar: false,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webviewTag: false,
      spellcheck: false,
    },
  });

  win.once('ready-to-show', () => {
    if (restored.maximized) win.maximize();
    win.show();
  });

  attachWindowStateTracking(win);

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (event, url) => {
    const allowed = options.devServerUrl ? url.startsWith(options.devServerUrl) : url.startsWith('file://');
    if (!allowed) event.preventDefault();
  });

  if (options.devServerUrl) {
    void win.loadURL(options.devServerUrl);
  } else {
    void win.loadFile(path.join(__dirname, '../renderer/index.html'));
  }

  return win;
}
