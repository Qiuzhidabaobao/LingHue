// Custom data-directory support.
//
// The bootstrap pointer lives in Electron's *default* userData folder (a path
// that never changes), while the actual LingHue data (recent projects, logs,
// version cache, Minecraft jar cache, …) lives in the configured folder. The
// pointer is read before `app.whenReady()` so every service is initialised
// against the final userData path.

import { app } from 'electron';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { promises as fsp } from 'node:fs';
import path from 'node:path';

export const DATA_LOCATION_FILE = 'data-location.json';
/** Captured before setPath(). An install in the default profile also endangers the pointer. */
const originalDefault = app.getPath('userData');
const alternateDefault = originalDefault + '-Profile';
export let DEFAULT_USER_DATA_DIR = !hasExplicitUserDataDir() &&
  fs.existsSync(path.join(alternateDefault, DATA_LOCATION_FILE)) ? alternateDefault : originalDefault;

/** Resolve existing junctions even when the chosen child directory does not exist yet. */
function physicalPath(value: string): string {
  let dir = path.resolve(value);
  while (!fs.existsSync(dir)) {
    const parent = path.dirname(dir);
    if (parent === dir) return path.resolve(value);
    dir = parent;
  }
  return path.resolve(fs.realpathSync.native(dir), path.relative(dir, value));
}

export function overlapsInstallation(data: string, install = path.dirname(process.execPath)): boolean {
  const overlaps = (a: string, b: string) => isSameDataPath(a, b) || isInside(a, b) || isInside(b, a);
  return overlaps(data, install) || overlaps(physicalPath(data), physicalPath(install));
}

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

/**
 * Chromium's own profile storage. These LevelDB/SQLite files are held open by
 * the running browser process, so a copy during migration is expected to fail;
 * Electron recreates them in the target folder on the next start. They are
 * therefore reported as "skipped" instead of "failed" — a failed migration must
 * mean real user data (logs / recent projects / caches) could not be copied.
 */
const RUNTIME_ENTRIES = new Set([
  'network',
  'local storage',
  'session storage',
  'indexeddb',
  'databases',
  'webstorage',
  'service worker',
  'shared dictionary',
  'extensions',
  'extension state',
  'sync extension settings',
  'local extension settings',
  'managed extension settings',
  'file system',
  'cachestorage',
  'gpu cache',
  'preferences',
  'secure preferences',
]);

function isRuntimeEntry(entry: string): boolean {
  return RUNTIME_ENTRIES.has(entry.toLowerCase());
}

export interface DataDirChangeResult {
  dataDir: string;
  defaultDataDir: string;
  copied: string[];
  failed: string[];
  /** False when locked files stopped the switch; the old location stays active. */
  applied: boolean;
}

/**
 * A bootstrap-time fallback happens before the log service exists (it needs the
 * userData path itself). Remember it so `initServices()` can persist the reason
 * into the normal diagnostic log once logging is available.
 */
let bootstrapWarning: string | null = null;

function noteBootstrapWarning(message: string, detail?: unknown): void {
  console.warn(message, detail ?? '');
  const suffix = detail === undefined ? '' : ` | ${detail instanceof Error ? detail.message : String(detail)}`;
  bootstrapWarning = `${message}${suffix}`;
}

/** Returns and clears the latest bootstrap fallback warning (if any). */
export function consumeDataDirWarning(): string | null {
  const warning = bootstrapWarning;
  bootstrapWarning = null;
  return warning;
}

/**
 * Electron's own `--user-data-dir` switch (used by scripts/smoke.mjs for an
 * isolated profile) must win over our bootstrap pointer: applying a custom
 * folder on top would leak the real profile into a smoke run.
 */
export function hasExplicitUserDataDir(argv: readonly string[] = process.argv): boolean {
  return argv.some((arg) => arg === '--user-data-dir' || arg.startsWith('--user-data-dir='));
}

function locationFilePath(): string {
  return path.join(DEFAULT_USER_DATA_DIR, DATA_LOCATION_FILE);
}

/** Windows path comparison is case-insensitive; never treat the same folder as a move. */
export function isSameDataPath(a: string, b: string): boolean {
  const left = path.resolve(a);
  const right = path.resolve(b);
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
}

/** Reads the bootstrap pointer; missing/invalid files yield `null` (default). */
function readConfiguredDir(): string | null {
  let raw: string;
  try {
    raw = fs.readFileSync(locationFilePath(), 'utf8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT') noteBootstrapWarning('[dataDir] 无法读取数据位置配置，回退默认路径', err);
    return null;
  }
  let parsed: unknown;
  try {
    // Editors / PowerShell may store the pointer with a UTF-8 BOM; JSON.parse
    // rejects it, which would silently fall back to the default folder.
    parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
  } catch (err) {
    noteBootstrapWarning('[dataDir] 数据位置配置不是合法 JSON，回退默认路径', err);
    return null;
  }
  if (!parsed || typeof parsed !== 'object') {
    noteBootstrapWarning('[dataDir] 数据位置配置格式无效，回退默认路径');
    return null;
  }
  const value = (parsed as { dataDir?: unknown }).dataDir;
  if (typeof value !== 'string' || !value.trim()) {
    noteBootstrapWarning('[dataDir] 数据位置配置缺少路径，回退默认路径');
    return null;
  }
  if (!path.isAbsolute(value.trim())) {
    noteBootstrapWarning('[dataDir] 数据位置配置不是绝对路径，回退默认路径', value);
    return null;
  }
  return path.resolve(value.trim());
}

/** Creates a probe file so a read-only / offline drive is detected up front. */
function assertWritableDirectory(dir: string): void {
  const probe = path.join(dir, `.linghue-write-test-${process.pid}-${Date.now()}.tmp`);
  fs.writeFileSync(probe, '');
  fs.rmSync(probe, { force: true });
}

/**
 * Applies the persisted custom data directory (must run before the single
 * instance lock / app ready / service construction). Falls back to Electron's
 * default userData folder when the pointer is missing, invalid or unreadable.
 *
 * `DEFAULT_USER_DATA_DIR` is captured while this module loads, i.e. before any
 * `app.setPath()` call, so it stays the real default.
 */
export function applyConfiguredDataDir(): string {
  if (hasExplicitUserDataDir()) {
    console.log(
      '[dataDir] 检测到 --user-data-dir 启动参数，保持隔离数据目录',
      DEFAULT_USER_DATA_DIR,
    );
    return DEFAULT_USER_DATA_DIR;
  }

  let configured = readConfiguredDir() ?? DEFAULT_USER_DATA_DIR;
  if (app.isPackaged && process.platform === 'win32' &&
      (overlapsInstallation(configured) || overlapsInstallation(DEFAULT_USER_DATA_DIR))) {
    // Covers a manually moved installation or a legacy pointer restored after installation.
    // Never start services or a pending update against an unsafe, half-copied profile.
    const powershell = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned',
      '-File', path.join(process.resourcesPath, 'protect-profile.ps1'),
      '-Profile', originalDefault, '-Install', path.dirname(process.execPath)],
    { windowsHide: true });
    if (fs.existsSync(path.join(alternateDefault, DATA_LOCATION_FILE))) DEFAULT_USER_DATA_DIR = alternateDefault;
    const migrated = readConfiguredDir();
    if (!migrated || overlapsInstallation(migrated) || overlapsInstallation(DEFAULT_USER_DATA_DIR)) {
      throw new Error('数据目录与安装目录仍有重叠');
    }
    configured = migrated;
  }
  if (isSameDataPath(configured, originalDefault)) return originalDefault;

  try {
    fs.mkdirSync(configured, { recursive: true });
    assertWritableDirectory(configured);
    app.setPath('userData', configured);
  } catch (err) {
    if (DEFAULT_USER_DATA_DIR !== originalDefault) throw err;
    noteBootstrapWarning('[dataDir] 自定义数据目录不可用，回退默认路径', `${configured}：${err instanceof Error ? err.message : String(err)}`);
    return DEFAULT_USER_DATA_DIR;
  }

  // Chromium's localStorage/IndexedDB follow userData, but sessionData is a
  // separate path on some platforms; keep them together inside the custom dir.
  try {
    app.setPath('sessionData', configured);
  } catch (err) {
    noteBootstrapWarning('[dataDir] 无法把会话数据放入自定义目录，继续使用自定义用户数据目录', `${configured}：${err instanceof Error ? err.message : String(err)}`);
  }

  console.log('[dataDir] 已启用自定义数据目录', configured);
  return configured;
}

function isInside(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return Boolean(relative) && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

/**
 * Copies the current data directory to `target` and writes/removes the
 * bootstrap pointer. The caller is responsible for relaunching the app.
 *
 * Existing files in the target are overwritten by the current data; read-only
 * or locked Chromium runtime storage entries are skipped (Electron recreates
 * them), while genuinely locked user data is reported in `failed` instead of
 * making the whole migration fail. Callers must surface a non-empty `failed`.
 */
export async function changeDataDirectory(target: string | null): Promise<DataDirChangeResult> {
  const current = path.resolve(app.getPath('userData'));
  const trimmed = typeof target === 'string' ? target.trim() : '';
  const next = trimmed ? path.resolve(trimmed) : DEFAULT_USER_DATA_DIR;
  if (overlapsInstallation(next)) {
    throw new Error('数据位置不能与软件安装目录相同，也不能互相包含。请选择独立的文件夹，以免更新时丢失数据。');
  }
  const result: DataDirChangeResult = {
    dataDir: next,
    defaultDataDir: DEFAULT_USER_DATA_DIR,
    copied: [],
    failed: [],
    applied: false,
  };
  const skippedRuntime: string[] = [];
  if (isSameDataPath(next, current)) {
    console.log('[dataDir] 数据位置未变化', current);
    return result;
  }
  if (isInside(current, next) || isInside(next, current)) {
    throw new Error('新位置不能与当前数据目录互相嵌套');
  }

  console.log('[dataDir] 开始迁移数据目录', { from: current, to: next });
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
      if (isRuntimeEntry(entry)) {
        // Chromium holds these open; it will recreate them in the new profile.
        skippedRuntime.push(entry);
        console.log(`[dataDir] 跳过运行中的 Chromium 存储 ${entry}`);
        continue;
      }
      result.failed.push(entry);
      console.warn(`[dataDir] 复制 ${entry} 失败（文件可能被占用）`, err);
    }
  }

  // Locked user data means the copy is incomplete: keep the old location
  // active instead of switching the app to a half-migrated folder. The target
  // keeps what was copied so a retry only refreshes it.
  if (result.failed.length > 0) {
    console.warn('[dataDir] 迁移未完成，保留原数据位置', result.failed);
    return result;
  }

  const locationFile = locationFilePath();
  if (isSameDataPath(next, originalDefault)) {
    await fsp.rm(locationFile, { force: true });
  } else {
    await fsp.mkdir(DEFAULT_USER_DATA_DIR, { recursive: true });
    await fsp.writeFile(
      locationFile,
      `${JSON.stringify({ dataDir: next, updatedAt: new Date().toISOString() }, null, 2)}\n`,
      'utf8',
    );
  }
  result.applied = true;
  console.log('[dataDir] 数据目录迁移完成', {
    to: next,
    copied: result.copied.length,
    failed: result.failed.length,
    skippedRuntime: skippedRuntime.length,
  });
  return result;
}
