import { existsSync, mkdirSync, appendFileSync, promises as fs } from 'node:fs';
import path from 'node:path';
import type { LogFileInfo, LogLevel, LogReadResult, LogWriteRequest } from '@shared/types';

/** Per-day file name in the log folder. */
export const LOG_FILE_PREFIX = 'linghue-';

/** Log files older than this many days are pruned on startup. */
export const LOG_RETENTION_DAYS = 14;

/** Newest lines returned to the settings log viewer by default. */
export const LOG_READ_LIMIT = 800;

const LEVEL_TAG: Record<LogLevel, string> = {
  debug: 'DBG',
  info: 'INF',
  warn: 'WRN',
  error: 'ERR',
};

function stamp(date = new Date()): string {
  return date.toISOString();
}

function dayKey(date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

function fileNameFor(date = new Date()): string {
  return `${LOG_FILE_PREFIX}${dayKey(date)}.log`;
}

function isLogFile(name: string): boolean {
  return /^linghue-\d{4}-\d{2}-\d{2}\.log$/.test(name);
}

function formatValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value instanceof Error) return value.stack || value.message;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function formatArgs(args: unknown[]): string {
  return args.map(formatValue).join(' ');
}

/**
 * File-backed diagnostics log used by Settings → Logs.
 *
 * The service is deliberately dependency-free and synchronous on writes: log
 * volume is low (a few lines per user action) and a crash must not lose the
 * lines leading up to it. Files roll daily and old files are pruned, so the
 * folder can never grow without bound.
 */
export class LogService {
  private readonly dirPath: string;
  private attached = false;
  private readonly originals: Partial<Record<'log' | 'info' | 'warn' | 'error' | 'debug', (...args: unknown[]) => void>> =
    {};

  constructor(userDataDir: string) {
    this.dirPath = path.join(userDataDir, 'logs');
  }

  get directory(): string {
    return this.dirPath;
  }

  /** Creates the folder, prunes old files and captures `console.*` output. */
  async init(): Promise<void> {
    try {
      mkdirSync(this.dirPath, { recursive: true });
    } catch {
      /* logging must never prevent the app from starting */
    }
    await this.prune();
    this.attachConsole();
  }

  private attachConsole(): void {
    if (this.attached) return;
    this.attached = true;
    // Keep the original functions so writing a log line never recurses and the
    // developer console (and --probe-ui parsing) still receives everything.
    this.originals.log = console.log.bind(console);
    this.originals.info = console.info.bind(console);
    this.originals.warn = console.warn.bind(console);
    this.originals.error = console.error.bind(console);
    this.originals.debug = console.debug.bind(console);

    const wrap =
      (level: LogLevel, original: (...args: unknown[]) => void) =>
      (...args: unknown[]): void => {
        original(...args);
        this.log(level, 'console', formatArgs(args));
      };

    console.log = wrap('info', this.originals.log!);
    console.info = wrap('info', this.originals.info!);
    console.warn = wrap('warn', this.originals.warn!);
    console.error = wrap('error', this.originals.error!);
    console.debug = wrap('debug', this.originals.debug!);
  }

  /** Detaches console capture (used by tests / shutdown). */
  detachConsole(): void {
    if (!this.attached) return;
    this.attached = false;
    if (this.originals.log) console.log = this.originals.log as typeof console.log;
    if (this.originals.info) console.info = this.originals.info as typeof console.info;
    if (this.originals.warn) console.warn = this.originals.warn as typeof console.warn;
    if (this.originals.error) console.error = this.originals.error as typeof console.error;
    if (this.originals.debug) console.debug = this.originals.debug as typeof console.debug;
  }

  /** Appends one line immediately. Failures are swallowed by design. */
  log(level: LogLevel, scope: string, message: string, detail?: string): void {
    const text = message.replace(/\r?\n/g, ' ⏎ ');
    let line = `${stamp()} [${LEVEL_TAG[level]}] [${scope}] ${text}`;
    if (detail && detail.trim().length > 0) {
      const extra = detail
        .replace(/\r\n/g, '\n')
        .split('\n')
        .slice(0, 40)
        .map((part) => `    ${part}`)
        .join('\n');
      line += `\n${extra}`;
    }
    try {
      mkdirSync(this.dirPath, { recursive: true });
      appendFileSync(path.join(this.dirPath, fileNameFor()), `${line}\n`, 'utf8');
    } catch {
      /* disk full / permissions: keep running */
    }
  }

  info(scope: string, message: string, detail?: string): void {
    this.log('info', scope, message, detail);
  }

  warn(scope: string, message: string, detail?: string): void {
    this.log('warn', scope, message, detail);
  }

  error(scope: string, message: string, detail?: string): void {
    this.log('error', scope, message, detail);
  }

  /** Writes a renderer log line (scope prefixed with `renderer:` by callers). */
  write(request: LogWriteRequest): void {
    if (!request || typeof request.message !== 'string') return;
    const level: LogLevel =
      request.level === 'debug' ||
      request.level === 'info' ||
      request.level === 'warn' ||
      request.level === 'error'
        ? request.level
        : 'info';
    const scope = `renderer:${String(request.scope || 'console').slice(0, 60)}`;
    this.log(level, scope, request.message.slice(0, 8000), request.detail?.slice(0, 12000));
  }

  /** Newest first. */
  async list(): Promise<LogFileInfo[]> {
    try {
      const names = await fs.readdir(this.dirPath);
      const files: LogFileInfo[] = [];
      for (const name of names) {
        if (!isLogFile(name)) continue;
        const info = await fs.stat(path.join(this.dirPath, name));
        files.push({ name, size: info.size, modifiedAt: info.mtime.toISOString() });
      }
      files.sort((a, b) => b.name.localeCompare(a.name));
      return files;
    } catch {
      return [];
    }
  }

  private resolve(name: string): string {
    const base = path.basename(name);
    if (base !== name || !isLogFile(base)) throw new Error(`日志文件名非法：${name}`);
    return path.join(this.dirPath, base);
  }

  /** Returns the newest `maxLines` lines of one log file. */
  async read(name: string, maxLines = LOG_READ_LIMIT): Promise<LogReadResult> {
    const target = this.resolve(name);
    const content = await fs.readFile(target, 'utf8');
    const lines = content.split(/\r?\n/);
    // A trailing newline produces a final empty element; do not count it.
    if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
    const limit = Math.max(1, Math.min(10000, Math.trunc(maxLines) || LOG_READ_LIMIT));
    const truncated = lines.length > limit;
    return {
      name,
      content: (truncated ? lines.slice(-limit) : lines).join('\n'),
      totalLines: lines.length,
      truncated,
    };
  }

  /** Deletes every log file. Returns the number removed. */
  async clear(): Promise<number> {
    let removed = 0;
    try {
      const names = await fs.readdir(this.dirPath);
      for (const name of names) {
        if (!isLogFile(name)) continue;
        await fs.rm(path.join(this.dirPath, name), { force: true });
        removed += 1;
      }
    } catch {
      /* keep whatever was removed */
    }
    return removed;
  }

  /** Removes files older than the retention window (by file-name date). */
  async prune(now = new Date()): Promise<number> {
    if (!existsSync(this.dirPath)) return 0;
    const cutoff = new Date(now.getTime() - LOG_RETENTION_DAYS * 24 * 60 * 60 * 1000);
    const cutoffKey = dayKey(cutoff);
    let removed = 0;
    try {
      const names = await fs.readdir(this.dirPath);
      for (const name of names) {
        if (!isLogFile(name)) continue;
        const key = name.slice(LOG_FILE_PREFIX.length, LOG_FILE_PREFIX.length + 10);
        if (key < cutoffKey) {
          await fs.rm(path.join(this.dirPath, name), { force: true });
          removed += 1;
        }
      }
    } catch {
      /* ignore */
    }
    return removed;
  }
}
