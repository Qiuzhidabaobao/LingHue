import { existsSync, promises as fs } from 'node:fs';
import path from 'node:path';
import { hasInterruptedRestore } from './snapshotSwap';
import type {
  HomePreferences,
  HomeState,
  RecentProjectEntry,
  RecentView,
  SoftwareModeState,
  SoftwareWorkMode,
} from '@shared/types';
import { writeFileAtomic } from '../utils/fsx';

/** File name inside `<userData>`. */
export const RECENT_PROJECTS_FILE = 'recent-projects.json';

/** Bumped only when the on-disk shape changes incompatibly. */
const FILE_VERSION = 1;

/** Maximum number of recently opened projects kept on disk. */
export const MAX_RECENT_PROJECTS = 24;

export const DEFAULT_HOME_PREFERENCES: HomePreferences = {
  defaultJavaVersion: '1.21.4',
  defaultBedrockVersion: '1.21.0',
  recentView: 'table',
  vanillaSource: 'auto',
};

/** Accepted by `record`; versions/format/size/thumbnail default when omitted. */
export interface RecentProjectInput {
  path: string;
  name: string;
  javaVersion?: string;
  bedrockVersion?: string;
  packFormat?: number | null;
  fileCount?: number;
  thumbnail?: string | null;
}

interface HomeFile {
  version: number;
  preferences: HomePreferences;
  recents: RecentProjectEntry[];
  softwareMode?: SoftwareWorkMode;
  softwareModeChosen?: boolean;
}

/** Windows paths are case-insensitive, so dedupe/lookup keys are lowercased there. */
function pathKey(target: string): string {
  const resolved = path.resolve(target);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function asVersion(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : fallback;
}

function normalizePreferences(raw: unknown): HomePreferences {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const recentView: RecentView =
    source.recentView === 'table' || source.recentView === 'thumbnails'
      ? source.recentView
      : DEFAULT_HOME_PREFERENCES.recentView;
  const vanillaSource =
    source.vanillaSource === 'local' || source.vanillaSource === 'online' || source.vanillaSource === 'auto'
      ? source.vanillaSource
      : DEFAULT_HOME_PREFERENCES.vanillaSource;
  return {
    defaultJavaVersion: asVersion(source.defaultJavaVersion, DEFAULT_HOME_PREFERENCES.defaultJavaVersion),
    defaultBedrockVersion: asVersion(source.defaultBedrockVersion, DEFAULT_HOME_PREFERENCES.defaultBedrockVersion),
    recentView,
    vanillaSource,
  };
}

function normalizeEntry(raw: unknown): RecentProjectEntry | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const source = raw as Record<string, unknown>;
  if (typeof source.path !== 'string' || source.path.trim().length === 0) return null;
  const resolved = path.resolve(source.path);
  const lastOpenedAt =
    typeof source.lastOpenedAt === 'string' && Number.isFinite(Date.parse(source.lastOpenedAt))
      ? source.lastOpenedAt
      : new Date(0).toISOString();
  return {
    path: resolved,
    name: asVersion(source.name, path.basename(resolved) || resolved),
    lastOpenedAt,
    javaVersion: asVersion(source.javaVersion, DEFAULT_HOME_PREFERENCES.defaultJavaVersion),
    bedrockVersion: asVersion(source.bedrockVersion, DEFAULT_HOME_PREFERENCES.defaultBedrockVersion),
    packFormat:
      typeof source.packFormat === 'number' && Number.isFinite(source.packFormat)
        ? source.packFormat
        : null,
    fileCount:
      typeof source.fileCount === 'number' && Number.isFinite(source.fileCount) && source.fileCount >= 0
        ? Math.trunc(source.fileCount)
        : 0,
    thumbnail: typeof source.thumbnail === 'string' && source.thumbnail.length > 0 ? source.thumbnail : null,
    // Recomputed against the filesystem by `state()`; the stored value is advisory.
    available: true,
  };
}

function timestamp(entry: RecentProjectEntry): number {
  const value = Date.parse(entry.lastOpenedAt);
  return Number.isFinite(value) ? value : 0;
}

/**
 * Persists the launch-page state (recent projects + preferences) in
 * `<userData>/recent-projects.json`. Pure Node on purpose: this module is unit
 * tested with vitest and must never import `electron`.
 *
 * All mutations are serialized through a promise chain so concurrent IPC calls
 * cannot overwrite each other's changes.
 */
export class HomeService {
  private readonly filePath: string;
  private readonly legacyFilePaths: string[];
  private preferences: HomePreferences = { ...DEFAULT_HOME_PREFERENCES };
  private recents: RecentProjectEntry[] = [];
  private softwareMode: SoftwareWorkMode = 'creator';
  private softwareModeChosen = false;
  private loaded = false;
  private loadPromise: Promise<void> | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(userDataDir: string, legacyDataDirs: readonly string[] = []) {
    this.filePath = path.join(userDataDir, RECENT_PROJECTS_FILE);
    this.legacyFilePaths = legacyDataDirs
      .map((dir) => path.join(dir, RECENT_PROJECTS_FILE))
      .filter((file) => pathKey(file) !== pathKey(this.filePath));
  }

  /** Absolute path of the JSON file (also used by tests/diagnostics). */
  get statePath(): string {
    return this.filePath;
  }

  /** Runs tasks one after another so read-modify-write cycles never interleave. */
  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async readHomeFile(filePath: string): Promise<'loaded' | 'missing' | 'corrupt'> {
    try {
      const raw = await fs.readFile(filePath, 'utf8');
      const parsed: unknown = JSON.parse(raw.replace(/^﻿/, ''));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('recent-projects.json 根节点不是对象');
      }
      const file = parsed as Partial<HomeFile>;
      this.preferences = normalizePreferences(file.preferences);
      if (typeof file.softwareModeChosen === 'boolean') {
        this.softwareModeChosen = file.softwareModeChosen;
        this.softwareMode = file.softwareMode === 'player' ? 'player' : 'creator';
      } else if (file.softwareMode === 'player' || file.softwareMode === 'creator') {
        this.softwareModeChosen = true;
        this.softwareMode = file.softwareMode;
      } else {
        // Pre-existing home file from before this feature existed: never prompt on upgrade.
        this.softwareModeChosen = true;
        this.softwareMode = 'creator';
      }
      const seen = new Set<string>();
      const entries: RecentProjectEntry[] = [];
      for (const item of Array.isArray(file.recents) ? file.recents : []) {
        const entry = normalizeEntry(item);
        if (!entry) continue;
        const key = pathKey(entry.path);
        if (seen.has(key)) continue;
        seen.add(key);
        entries.push(entry);
        if (entries.length >= MAX_RECENT_PROJECTS) break;
      }
      this.recents = entries;
      return 'loaded';
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') return 'missing';
      console.warn('[HomeService] recent-projects.json 读取失败，回退默认值：', err);
      return 'corrupt';
    }
  }

  private async readFromDisk(): Promise<void> {
    if (this.loaded) return;
    let parsed = false;
    let existed = false;
    const mainStatus = await this.readHomeFile(this.filePath);
    if (mainStatus === 'loaded') {
      parsed = true;
      existed = true;
    } else {
      if (mainStatus === 'corrupt') existed = true;
      for (const legacyFile of this.legacyFilePaths) {
        const legacyStatus = await this.readHomeFile(legacyFile);
        if (legacyStatus === 'corrupt') {
          existed = true;
          continue;
        }
        if (legacyStatus === 'missing') continue;
        parsed = true;
        existed = true;
        try {
          await this.persist();
        } catch (error) {
          console.warn('[HomeService] 旧版项目已读取，保存迁移记录失败：', error);
        }
        break;
      }
    }
    if (!parsed && existed) {
      // An unreadable/corrupt home file still means this is a prior installation,
      // so the first-run software mode chooser must not be shown again.
      this.softwareMode = 'creator';
      this.softwareModeChosen = true;
    }
    this.loaded = true;
  }

  /** Reads the JSON file once. Missing or corrupt files fall back to defaults. */
  async load(): Promise<void> {
    if (this.loaded) return;
    if (!this.loadPromise) {
      this.loadPromise = this.enqueue(() => this.readFromDisk());
    }
    await this.loadPromise;
  }

  /** Current software work mode plus whether the first-run chooser is still required. */
  getSoftwareMode(): SoftwareModeState {
    return { mode: this.softwareMode, onboardingRequired: !this.softwareModeChosen };
  }

  /** Persists the user's choice forever, clearing the first-run onboarding requirement. */
  async setSoftwareMode(mode: SoftwareWorkMode): Promise<SoftwareModeState> {
    await this.load();
    return this.enqueue(async () => {
      if (mode !== 'player' && mode !== 'creator') {
        throw new Error('无效的软件工作模式，仅支持 player 或 creator');
      }
      this.softwareMode = mode;
      this.softwareModeChosen = true;
      await this.persist();
      return this.getSoftwareMode();
    });
  }

  /** Snapshot for the renderer: `available` recomputed from disk, newest first. */
  state(): HomeState {
    const recents = this.recents
      .map((entry) => ({ ...entry, available: this.isAvailable(entry.path) }))
      .sort((a, b) => timestamp(b) - timestamp(a));
    return { recents, preferences: { ...this.preferences } };
  }

  private isAvailable(target: string): boolean {
    try {
      return existsSync(target) || hasInterruptedRestore(target);
    } catch {
      return false;
    }
  }

  private async persist(): Promise<void> {
    const payload: HomeFile = {
      version: FILE_VERSION,
      preferences: this.preferences,
      recents: this.recents,
      softwareMode: this.softwareMode,
      softwareModeChosen: this.softwareModeChosen,
    };
    await writeFileAtomic(this.filePath, JSON.stringify(payload, null, 2));
  }

  /** Moves the project to the top, deduped by resolved path, capped at 24. */
  async record(input: RecentProjectInput): Promise<HomeState> {
    await this.load();
    return this.enqueue(async () => {
      const resolved = path.resolve(input.path);
      const key = pathKey(resolved);
      const entry: RecentProjectEntry = {
        path: resolved,
        name: asVersion(input.name, path.basename(resolved) || resolved),
        lastOpenedAt: new Date().toISOString(),
        javaVersion: asVersion(input.javaVersion, this.preferences.defaultJavaVersion),
        bedrockVersion: asVersion(input.bedrockVersion, this.preferences.defaultBedrockVersion),
        packFormat:
          typeof input.packFormat === 'number' && Number.isFinite(input.packFormat)
            ? input.packFormat
            : null,
        fileCount:
          typeof input.fileCount === 'number' && Number.isFinite(input.fileCount) && input.fileCount >= 0
            ? Math.trunc(input.fileCount)
            : 0,
        thumbnail: typeof input.thumbnail === 'string' && input.thumbnail.length > 0 ? input.thumbnail : null,
        available: true,
      };
      this.recents = [entry, ...this.recents.filter((item) => pathKey(item.path) !== key)].slice(
        0,
        MAX_RECENT_PROJECTS,
      );
      await this.persist();
      return this.state();
    });
  }

  async removeRecent(target: string): Promise<HomeState> {
    await this.load();
    return this.enqueue(async () => {
      const key = pathKey(target);
      const next = this.recents.filter((item) => pathKey(item.path) !== key);
      if (next.length !== this.recents.length) {
        this.recents = next;
        await this.persist();
      }
      return this.state();
    });
  }

  async clearRecents(): Promise<HomeState> {
    await this.load();
    return this.enqueue(async () => {
      this.recents = [];
      await this.persist();
      return this.state();
    });
  }

  /**
   * Patches preferences. Unknown fields are ignored; `recentView` only accepts
   * `'table' | 'thumbnails'` and empty version strings keep the old value.
   */
  async setPreferences(patch: Partial<HomePreferences>): Promise<HomeState> {
    await this.load();
    return this.enqueue(async () => {
      const source =
        patch && typeof patch === 'object' && !Array.isArray(patch)
          ? (patch as Record<string, unknown>)
          : {};
      const next: HomePreferences = { ...this.preferences };
      if (typeof source.defaultJavaVersion === 'string' && source.defaultJavaVersion.trim().length > 0) {
        next.defaultJavaVersion = source.defaultJavaVersion.trim();
      }
      if (
        typeof source.defaultBedrockVersion === 'string' &&
        source.defaultBedrockVersion.trim().length > 0
      ) {
        next.defaultBedrockVersion = source.defaultBedrockVersion.trim();
      }
      if (source.recentView === 'table' || source.recentView === 'thumbnails') {
        next.recentView = source.recentView;
      }
      if (source.vanillaSource === 'auto' || source.vanillaSource === 'local' || source.vanillaSource === 'online') {
        next.vanillaSource = source.vanillaSource;
      }
      this.preferences = next;
      await this.persist();
      return this.state();
    });
  }
}