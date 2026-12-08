import { EventEmitter } from 'node:events';
import { pathToFileURL } from 'node:url';
import type { BrowserWindowConstructorOptions, IpcMainInvokeEvent } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { createMainWindow, isTrustedRenderer } from '../src/main/window';

const settings = vi.hoisted(() => ({ isPackaged: false }));

vi.mock('electron', () => ({
  app: settings,
  shell: { openExternal: vi.fn() },
  BrowserWindow: class extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), {
      mainFrame: { url: '' },
      setWindowOpenHandler: vi.fn(),
    });

    constructor(readonly options: BrowserWindowConstructorOptions) { super(); }
    isDestroyed() { return false; }
    loadURL(url: string) { this.webContents.mainFrame.url = url; }
    loadFile(file: string) { this.loadURL(pathToFileURL(file).href); }
  },
}));

vi.mock('../src/main/services/windowState', () => ({
  getRestoredWindowState: () => ({ bounds: {}, maximized: false }),
  attachWindowStateTracking: () => undefined,
}));

describe('main window security', () => {
  it('allows IPC only from the expected main frame and packaged entry', () => {
    settings.isPackaged = true;
    const window = createMainWindow({ devServerUrl: 'http://localhost:5173/' });
    const { webContents } = window;
    const frame = webContents.mainFrame;
    const sender = { sender: webContents, senderFrame: frame } as IpcMainInvokeEvent;
    const entry = frame.url;
    const options = (window as unknown as { options: BrowserWindowConstructorOptions }).options;
    const navigate = (url: string, isMainFrame = true) => {
      const event = { url, isMainFrame, preventDefault: vi.fn() };
      webContents.emit('will-frame-navigate', event);
      return event.preventDefault;
    };

    expect(options.webPreferences?.sandbox).toBe(true);
    expect(options.webPreferences?.contextIsolation).toBe(true);
    expect(options.webPreferences?.nodeIntegration).toBe(false);
    expect(entry).toMatch(/^file:/);
    expect(isTrustedRenderer(sender, window)).toBe(true);
    expect(isTrustedRenderer({ ...sender, senderFrame: { url: entry } } as IpcMainInvokeEvent, window)).toBe(false);
    expect(isTrustedRenderer({ ...sender, sender: {} } as IpcMainInvokeEvent, window)).toBe(false);
    expect(navigate(entry)).not.toHaveBeenCalled();
    expect(navigate(entry, false)).toHaveBeenCalledOnce();
    expect(navigate('file:///unrelated.html')).toHaveBeenCalledOnce();

    Object.assign(frame, { url: 'file:///unrelated.html' });
    expect(isTrustedRenderer(sender, window)).toBe(false);
  });

  it('rejects lookalike development pages and redirects outside the renderer entry', () => {
    settings.isPackaged = false;
    const window = createMainWindow({ devServerUrl: 'http://localhost:5173/' });
    const frame = window.webContents.mainFrame;
    const sender = { sender: window.webContents, senderFrame: frame } as IpcMainInvokeEvent;
    expect(isTrustedRenderer(sender, window)).toBe(true);

    const event = { url: 'http://localhost:5173/other', isMainFrame: true, preventDefault: vi.fn() };
    window.webContents.emit('will-redirect', event);
    expect(event.preventDefault).toHaveBeenCalledOnce();

    Object.assign(frame, { url: 'http://localhost:5173/other' });
    expect(isTrustedRenderer(sender, window)).toBe(false);
    Object.assign(frame, { url: 'http://localhost:5173/#home' });
    expect(isTrustedRenderer(sender, window)).toBe(true);
  });
});
