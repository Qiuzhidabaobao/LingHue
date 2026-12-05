// Main-window geometry persistence.
//
// The state file lives in `app.getPath('userData')/window-state.json`, so it
// follows a custom data directory automatically. Saving is debounced for
// resize/move, and flushed synchronously on close so a relaunch (data-directory
// migration / update install) never loses the last position.
//
// All geometry is clamped to the current display layout: a window that was
// maximised on an unplugged monitor must not reappear off-screen.

import { app, screen, type BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

/** File name inside `<userData>`. */
export const WINDOW_STATE_FILE = 'window-state.json';

const STATE_VERSION = 1;
const DEFAULT_WIDTH = 1440;
const DEFAULT_HEIGHT = 900;
const MIN_WIDTH = 1100;
const MIN_HEIGHT = 680;
const SAVE_DEBOUNCE_MS = 350;
/** Minimum pixels of the saved rectangle that must remain on a display. */
const MIN_VISIBLE_WIDTH = 160;
const MIN_VISIBLE_HEIGHT = 90;

export interface PersistedWindowState {
  version: number;
  x: number | null;
  y: number | null;
  width: number;
  height: number;
  maximized: boolean;
  updatedAt: string;
}

export interface RestoredWindowState {
  bounds: { x?: number; y?: number; width: number; height: number };
  maximized: boolean;
}

function statePath(): string {
  return path.join(app.getPath('userData'), WINDOW_STATE_FILE);
}

function readState(): PersistedWindowState {
  const fallback: PersistedWindowState = {
    version: STATE_VERSION,
    x: null,
    y: null,
    width: DEFAULT_WIDTH,
    height: DEFAULT_HEIGHT,
    maximized: false,
    updatedAt: '',
  };
  let raw: string;
  try {
    raw = fs.readFileSync(statePath(), 'utf8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT') console.warn('[windowState] 读取窗口状态失败，使用默认尺寸', err);
    return fallback;
  }
  try {
    const parsed = JSON.parse(raw) as Partial<PersistedWindowState> | null;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return fallback;
    const width = typeof parsed.width === 'number' && Number.isFinite(parsed.width) ? Math.round(parsed.width) : DEFAULT_WIDTH;
    const height =
      typeof parsed.height === 'number' && Number.isFinite(parsed.height) ? Math.round(parsed.height) : DEFAULT_HEIGHT;
    const x =
      typeof parsed.x === 'number' && Number.isFinite(parsed.x) ? Math.round(parsed.x) : null;
    const y =
      typeof parsed.y === 'number' && Number.isFinite(parsed.y) ? Math.round(parsed.y) : null;
    if (width <= 0 || height <= 0) return fallback;
    return {
      version: STATE_VERSION,
      x,
      y,
      width: Math.max(width, MIN_WIDTH),
      height: Math.max(height, MIN_HEIGHT),
      maximized: parsed.maximized === true,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
    };
  } catch (err) {
    console.warn('[windowState] 窗口状态文件损坏，使用默认尺寸', err);
    return fallback;
  }
}

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.min(Math.max(value, min), max);
}

function clampSize(value: number, min: number, max: number): number {
  if (max <= min) return max;
  return Math.min(Math.max(value, min), max);
}

/** True when `bounds` leaves enough pixels visible inside `area`. */
function intersectsEnough(area: Electron.Rectangle, bounds: PersistedWindowState): boolean {
  if (bounds.x === null || bounds.y === null) return false;
  const overlapX = Math.min(area.x + area.width, bounds.x + bounds.width) - Math.max(area.x, bounds.x);
  const overlapY = Math.min(area.y + area.height, bounds.y + bounds.height) - Math.max(area.y, bounds.y);
  return (
    overlapX >= Math.min(MIN_VISIBLE_WIDTH, bounds.width) &&
    overlapY >= Math.min(MIN_VISIBLE_HEIGHT, bounds.height)
  );
}

/**
 * Reads the saved geometry and clamps it to the live display layout. Must run
 * after `app.whenReady()` (Electron's `screen` module is only usable then).
 */
export function getRestoredWindowState(): RestoredWindowState {
  const saved = readState();
  try {
    const primary = screen.getPrimaryDisplay().workArea;
    const displays = screen.getAllDisplays().map((display) => display.workArea);

    if (saved.x === null || saved.y === null) {
      return {
        bounds: {
          width: clampSize(saved.width, MIN_WIDTH, primary.width),
          height: clampSize(saved.height, MIN_HEIGHT, primary.height),
        },
        maximized: saved.maximized,
      };
    }

    // Prefer the display the window was actually on; a removed monitor falls
    // back to the primary one so the window can never restore off-screen.
    const area = displays.find((candidate) => intersectsEnough(candidate, saved)) ?? primary;
    const width = clampSize(saved.width, MIN_WIDTH, area.width);
    const height = clampSize(saved.height, MIN_HEIGHT, area.height);
    return {
      bounds: {
        x: clamp(saved.x, area.x, area.x + area.width - width),
        y: clamp(saved.y, area.y, area.y + area.height - height),
        width,
        height,
      },
      maximized: saved.maximized,
    };
  } catch (err) {
    // Headless / no-display environments must still be able to start.
    console.warn('[windowState] 无法读取显示器信息，使用默认窗口尺寸', err);
    return { bounds: { width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT }, maximized: saved.maximized };
  }
}

function snapshot(win: BrowserWindow): PersistedWindowState {
  // `getNormalBounds()` keeps the pre-maximise rectangle, so restoring a
  // maximised window still has a sane size when the user un-maximises.
  const normal = win.getNormalBounds();
  const width = normal.width > 0 ? normal.width : DEFAULT_WIDTH;
  const height = normal.height > 0 ? normal.height : DEFAULT_HEIGHT;
  return {
    version: STATE_VERSION,
    x: Math.round(normal.x),
    y: Math.round(normal.y),
    width: Math.max(Math.round(width), MIN_WIDTH),
    height: Math.max(Math.round(height), MIN_HEIGHT),
    maximized: win.isMaximized() || win.isFullScreen(),
    updatedAt: new Date().toISOString(),
  };
}

function writeStateSync(win: BrowserWindow): void {
  if (!win || win.isDestroyed()) return;
  const payload = snapshot(win);
  const target = statePath();
  const temp = `${target}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(temp, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    try {
      fs.renameSync(temp, target);
    } catch {
      // Some Windows configurations refuse replacing an existing file.
      fs.rmSync(target, { force: true });
      fs.renameSync(temp, target);
    }
  } catch (err) {
    try {
      fs.rmSync(temp, { force: true });
    } catch {
      /* ignore */
    }
    console.warn('[windowState] 保存窗口状态失败', err);
  }
}

let trackedWindow: BrowserWindow | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;

function cancelPendingSave(): void {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
}

function scheduleSave(win: BrowserWindow): void {
  cancelPendingSave();
  saveTimer = setTimeout(() => {
    saveTimer = null;
    writeStateSync(win);
  }, SAVE_DEBOUNCE_MS);
}

/** Starts persisting geometry changes of the main window. */
export function attachWindowStateTracking(win: BrowserWindow): void {
  trackedWindow = win;
  const onChange = (): void => scheduleSave(win);
  win.on('resize', onChange);
  win.on('move', onChange);
  win.on('maximize', onChange);
  win.on('unmaximize', onChange);
  win.on('enter-full-screen', onChange);
  win.on('leave-full-screen', onChange);
  win.on('close', () => {
    cancelPendingSave();
    writeStateSync(win);
  });
  win.on('closed', () => {
    cancelPendingSave();
    if (trackedWindow === win) trackedWindow = null;
  });
}

/** Flushes a pending debounced save synchronously (quit / relaunch paths). */
export function flushWindowState(): void {
  cancelPendingSave();
  if (trackedWindow && !trackedWindow.isDestroyed()) writeStateSync(trackedWindow);
}
