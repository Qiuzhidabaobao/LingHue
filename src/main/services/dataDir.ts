// Custom data-directory support.
//
// The bootstrap pointer lives in Electron's *default* userData folder (a path
// that never changes), while the actual LingHue data (recent projects, logs,
// version cache, Minecraft jar cache, …) lives in the configured folder. The
// pointer is read before `app.whenReady()` so every service is initialised
// against the final userData path.

import { app } from 'electron';
import fs from 'node:fs';
import { promises as fsp } from 'node:fs';
import path from 'node:path';

/** Electron's default userData dir; intentionally captured before setPath(). */
export const DEFAULT_USER_DATA_DIR = app.getPath('userData');

export const DATA_LOCATION_FILE = 'data-location.json';

/** Chromium caches / locks that must not be copied while the app is running. */
const SKIPPED_ENTRIES = new Set([
  'cache',
  'code cache',
  'gpucache',
  'dawncache',
  'grshadercache',
  'shadercache',
  'crashpad',
  'blob_storage',
  'lockfile',
  'singletonlock',
  'singletoncookie',
  'singletonsocket',
  'devtoolsactiveport',
  'data-location.json',
]);

export interface DataDirChangeResult {
  dataDir: string;
  defaultDataDir: string;
  copied: string[];
  failed: string[];
}

function readConfiguredDir(): string | null {
  try {
    const raw = fs.readFileSync(path.join(DEFAULT_USER_DATA_DIR, DATA_LOCATION_FILE), 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const value = (parsed as { dataDir?: unknown }).dataDir;
    if (typeof value !== 'string' || !value.trim() || !path.isAbsolute(value)) return null;
    return path.resolve(value);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT') console.warn('[dataDir] 无法读取数据位置配置，回退默认路径', err);
    return null;
  }
}

/**
 * Applies the persisted custom data directory (must run before the single
 * instance lock / app ready / service construction). Falls back to Electron's
 * default userData folder when the pointer is missing, invalid or unreadable.
 */
export function applyConfiguredDataDir(): string {
  const configured = readConfiguredDir();
  if (!configured || path.resolve(configured) === path.resolve(DEFAULT_USER_DATA_DIR)) {
    return DEFAULT_USER_DATA_DIR;
  }
  try {
    fs.mkdirSync(configured, { recursive: true });
    app.setPath('userData', configured);
    // Keep Chromium's localStorage/IndexedDB in the same custom folder.
    app.setPath('sessionData', configured);
    return configured;
  } catch (err) {
    console.warn('[dataDir] 自定义数据目录不可用，回退默认路径', err);
    return DEFAULT_USER_DATA_DIR;
  }
}

function isInside(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return Boolean(relative) && !relative.startsWith('..') && !path.isAbsolute(relative);
}

/**
 * Copies the current data directory to `target` and writes/removes the
 * bootstrap pointer. The caller is responsible for relaunching the app.
 *
 * Existing files in the target are overwritten by the current data; read-only
 * or locked Chromium storage entries are reported in `failed` instead of making
 * the whole migration fail.
 */
export async function changeDataDirectory(target: string | null): Promise<DataDirChangeResult> {
  const current = path.resolve(app.getPath('userData'));
  const next = target?.trim() ? path.resolve(target.trim()) : DEFAULT_USER_DATA_DIR;
  const result: DataDirChangeResult = {
    dataDir: next,
    defaultDataDir: DEFAULT_USER_DATA_DIR,
    copied: [],
    failed: [],
  };
  if (next === current) return result;
  if (isInside(current, next) || isInside(next, current)) {
    throw new Error('新位置不能与当前数据目录互相嵌套');
  }

  await fsp.mkdir(next, { recursive: true });
  let entries: string[] = [];
  try {
    entries = await fsp.readdir(current);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  for (const entry of entries) {
    if (SKIPPED_ENTRIES.has(entry.toLowerCase())) continue;
    try {
      await fsp.cp(path.join(current, entry), path.join(next, entry), {
        recursive: true,
        force: true,
      });
      result.copied.push(entry);
    } catch (err) {
      result.failed.push(entry);
      console.warn(`[dataDir] 复制 ${entry} 失败`, err);
    }
  }

  const locationFile = path.join(DEFAULT_USER_DATA_DIR, DATA_LOCATION_FILE);
  if (next === DEFAULT_USER_DATA_DIR) {
    await fsp.rm(locationFile, { force: true });
  } else {
    await fsp.mkdir(DEFAULT_USER_DATA_DIR, { recursive: true });
    await fsp.writeFile(
      locationFile,
      `${JSON.stringify({ dataDir: next, updatedAt: new Date().toISOString() }, null, 2)}\n`,
      'utf8',
    );
  }
  return result;
}
