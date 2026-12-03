import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { BedrockVersionEntry, JavaVersionEntry, VersionData, VersionUpdateResult } from '@shared/types';
import { BUILTIN_BEDROCK_VERSIONS, BUILTIN_JAVA_VERSIONS, BUILTIN_PATH_TRANSFORMS, BUILTIN_VERSION_DATA } from '@shared/data/versions';
import { ensureDir, pathExists, writeFileAtomic } from '../utils/fsx';

/** Community data sources evaluated for M8 (§4.2 / R2). */
export const VERSION_DATA_SOURCES = [
  'https://raw.githubusercontent.com/misode/mcmeta/summary/versions/data.json',
  'https://cdn.jsdelivr.net/gh/misode/mcmeta@summary/versions/data.json',
];

const FETCH_TIMEOUT_MS = 8000;

export function compareVersionIds(a: string, b: string): number {
  const pa = a.split(/[^0-9]+/).filter(Boolean).map(Number);
  const pb = b.split(/[^0-9]+/).filter(Boolean).map(Number);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const va = pa[i] ?? -1;
    const vb = pb[i] ?? -1;
    if (va !== vb) return va - vb;
  }
  return 0;
}

function isJavaEntry(value: unknown): value is JavaVersionEntry {
  if (!value || typeof value !== 'object') return false;
  const v = value as Partial<JavaVersionEntry>;
  return typeof v.id === 'string' && typeof v.packFormat === 'number' && typeof v.order === 'number';
}

function isBedrockEntry(value: unknown): value is BedrockVersionEntry {
  if (!value || typeof value !== 'object') return false;
  const v = value as Partial<BedrockVersionEntry>;
  return typeof v.id === 'string' && Array.isArray(v.version) && typeof v.order === 'number';
}

/** Accepts either our own schema or misode/mcmeta's version summary. */
export function parseRemoteVersionData(raw: unknown): Partial<VersionData> | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (Array.isArray(obj.java) && Array.isArray(obj.bedrock)) {
    return {
      formatVersion: typeof obj.formatVersion === 'number' ? obj.formatVersion : 1,
      updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : new Date().toISOString(),
      source: typeof obj.source === 'string' ? obj.source : 'remote',
      java: (obj.java as unknown[]).filter(isJavaEntry),
      bedrock: (obj.bedrock as unknown[]).filter(isBedrockEntry),
      pathTransforms: Array.isArray(obj.pathTransforms)
        ? (obj.pathTransforms as VersionData['pathTransforms'])
        : BUILTIN_PATH_TRANSFORMS,
    };
  }
  // mcmeta shape: { data: [{ id, pack_version: { resource, data }, ... }] } or a bare array.
  const list = Array.isArray(obj.data) ? (obj.data as unknown[]) : Array.isArray(raw) ? (raw as unknown[]) : null;
  if (!list) return null;
  const java: JavaVersionEntry[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === 'string' ? rec.id : null;
    const packVersion = rec.pack_version as { resource?: number } | undefined;
    // mcmeta exposes `resource_pack_version`; our own schema may use
    // `pack_version.resource`.
    const packFormat =
      typeof packVersion?.resource === 'number'
        ? packVersion.resource
        : typeof rec.resource_pack_version === 'number'
          ? rec.resource_pack_version
          : null;
    if (!id || packFormat === null) continue;
    if (typeof rec.type === 'string' && rec.type !== 'release') continue;
    if (!/^\d+\.\d+(\.\d+)?$/.test(id)) continue;
    java.push({ id, label: id, packFormat, langFormat: compareVersionIds(id, '1.13') >= 0 ? 'json' : 'legacy', order: 0 });
  }
  if (java.length === 0) return null;
  java.sort((a, b) => compareVersionIds(a.id, b.id));
  java.forEach((entry, index) => {
    entry.order = index + 1;
  });
  return { java };
}

export function mergeVersionData(base: VersionData, remote: Partial<VersionData>, source: string): VersionData {
  const javaById = new Map(base.java.map((v) => [v.id, v]));
  for (const entry of remote.java ?? []) javaById.set(entry.id, { ...javaById.get(entry.id), ...entry });
  const java = [...javaById.values()].sort((a, b) => compareVersionIds(a.id, b.id));
  java.forEach((entry, index) => {
    entry.order = index + 1;
  });

  const bedrockById = new Map(base.bedrock.map((v) => [v.id, v]));
  for (const entry of remote.bedrock ?? []) bedrockById.set(entry.id, { ...bedrockById.get(entry.id), ...entry });
  const bedrock = [...bedrockById.values()].sort((a, b) => compareVersionIds(a.id, b.id));
  bedrock.forEach((entry, index) => {
    entry.order = index + 1;
  });

  return {
    formatVersion: Math.max(base.formatVersion, remote.formatVersion ?? 1),
    updatedAt: new Date().toISOString(),
    source,
    java,
    bedrock,
    pathTransforms: remote.pathTransforms?.length ? remote.pathTransforms : base.pathTransforms,
  };
}

/**
 * Holds the merged version table. Failure of any online source silently falls
 * back to the built-in table and a previously cached update (R2).
 */
export class VersionService {
  private dataValue: VersionData = BUILTIN_VERSION_DATA;
  private readonly cachePath: string;
  private listeners = new Set<(data: VersionData) => void>();

  constructor(cacheDir: string) {
    this.cachePath = path.join(cacheDir, 'version-data.json');
  }

  get data(): VersionData {
    return this.dataValue;
  }

  onUpdate(listener: (data: VersionData) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async load(): Promise<VersionData> {
    try {
      if (await pathExists(this.cachePath)) {
        const raw = JSON.parse(await fs.readFile(this.cachePath, 'utf8')) as VersionData;
        if (Array.isArray(raw.java) && Array.isArray(raw.bedrock) && raw.java.length > 0) {
          this.dataValue = {
            ...BUILTIN_VERSION_DATA,
            ...raw,
            pathTransforms: raw.pathTransforms?.length ? raw.pathTransforms : BUILTIN_PATH_TRANSFORMS,
          };
        }
      }
    } catch (err) {
      console.warn('[VersionService] cached version data unreadable, using builtin:', err);
    }
    return this.dataValue;
  }

  findJava(versionId: string): JavaVersionEntry | undefined {
    return this.dataValue.java.find((v) => v.id === versionId);
  }

  findBedrock(versionId: string): BedrockVersionEntry | undefined {
    return this.dataValue.bedrock.find((v) => v.id === versionId);
  }

  private async fetchSource(url: string): Promise<Partial<VersionData>> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const response = await fetch(url, {
        signal: controller.signal,
        headers: { 'user-agent': 'LingHue/0.1 (texture pack authoring tool)' },
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const json: unknown = await response.json();
      const parsed = parseRemoteVersionData(json);
      if (!parsed) throw new Error('远端数据格式无法识别');
      return parsed;
    } finally {
      clearTimeout(timer);
    }
  }

  async update(force = false): Promise<VersionUpdateResult> {
    const errors: string[] = [];
    for (const url of VERSION_DATA_SOURCES) {
      try {
        const remote = await this.fetchSource(url);
        this.dataValue = mergeVersionData(BUILTIN_VERSION_DATA, remote, url);
        await ensureDir(path.dirname(this.cachePath));
        await writeFileAtomic(this.cachePath, JSON.stringify(this.dataValue, null, 2));
        for (const listener of this.listeners) listener(this.dataValue);
        return {
          updated: true,
          source: url,
          versionCount: this.dataValue.java.length,
        };
      } catch (err) {
        errors.push(`${url}: ${(err as Error).message}`);
        if (!force) break;
      }
    }
    return {
      updated: false,
      source: 'builtin',
      error: errors.join(' | ') || '所有版本数据源均不可用，继续使用内置表',
    };
  }
}

/** Built-in table export used by tests and the export engine fallback. */
export const BUILTIN_VERSIONS = {
  java: BUILTIN_JAVA_VERSIONS,
  bedrock: BUILTIN_BEDROCK_VERSIONS,
  transforms: BUILTIN_PATH_TRANSFORMS,
};
