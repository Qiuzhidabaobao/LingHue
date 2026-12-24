import { BrowserWindow, app, shell, dialog, type IpcMainInvokeEvent, type WebContents } from 'electron';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { attachWindowStateTracking, getRestoredWindowState } from './services/windowState';

export interface WindowOptions {
  devServerUrl?: string;
}

const windowEntries = new WeakMap<WebContents, string>();

function isEntryUrl(url: string, entry: string): boolean {
  try {
    const page = new URL(url);
    page.hash = '';
    return page.href === entry;
  } catch {
    return false;
  }
}

export function isTrustedRenderer(event: IpcMainInvokeEvent, window: BrowserWindow | null): boolean {
  if (!window || window.isDestroyed() || event.sender !== window.webContents) return false;
  const frame = event.senderFrame;
  const entry = windowEntries.get(event.sender);
  return Boolean(entry && frame && frame === event.sender.mainFrame && isEntryUrl(frame.url, entry));
}

export function createMainWindow(options: WindowOptions): BrowserWindow {
  const rendererFile = path.join(__dirname, '../renderer/index.html');
  const devServerUrl = app.isPackaged ? undefined : options.devServerUrl;
  const entry = devServerUrl ? new URL(devServerUrl).href : pathToFileURL(rendererFile).href;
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
      sandbox: true,
      webviewTag: false,
      spellcheck: false,
    },
  });

  windowEntries.set(win.webContents, entry);
  win.webContents.on('will-prevent-unload', event => {
    const choice = dialog.showMessageBoxSync(win, {
      type: 'warning', buttons: ['返回编辑', '放弃并关闭'], defaultId: 0, cancelId: 0,
      title: '未保存的修改', message: '还有未保存的模型或文档。关闭后将丢失未保存的修改。',
    });
    if (choice === 1) event.preventDefault();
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

  win.webContents.on('will-frame-navigate', (event) => {
    if (!event.isMainFrame || !isEntryUrl(event.url, entry)) event.preventDefault();
  });
  win.webContents.on('will-redirect', (event) => {
    if (!event.isMainFrame || !isEntryUrl(event.url, entry)) event.preventDefault();
  });

  if (devServerUrl) {
    void win.loadURL(entry);
  } else {
    void win.loadFile(rendererFile);
  }

  return win;
}
