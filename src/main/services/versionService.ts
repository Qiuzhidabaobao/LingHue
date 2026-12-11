import { promises as fs } from 'node:fs';
import path from 'node:path';
import type {
  BedrockVersionEntry,
  JavaVersionEntry,
  PathReplacement,
  PathTransform,
  VersionAdapter,
  VersionData,
  VersionUpdateResult,
} from '@shared/types';
import { BUILTIN_BEDROCK_VERSIONS, BUILTIN_JAVA_VERSIONS, BUILTIN_PATH_TRANSFORMS, BUILTIN_VERSION_DATA } from '@shared/data/versions';
import {
  BUILTIN_VERSION_ADAPTERS,
  mergeVersionAdapters,
  parseVersionAdapterList,
} from '@shared/data/versionAdapters';
import { compareVersionIds } from '@shared/export/versionOrder';
import { ensureDir, pathExists, writeFileAtomic } from '../utils/fsx';

/** Community data sources evaluated for M8 (§4.2 / R2). */
export const VERSION_DATA_SOURCES = [
  'https://raw.githubusercontent.com/misode/mcmeta/summary/versions/data.json',
  'https://cdn.jsdelivr.net/gh/misode/mcmeta@summary/versions/data.json',
];

/**
 * Online version-adaptation rules (plain JSON only, never executable code).
 * This repository file lets future Mojang format changes ship as data instead
 * of requiring a new LingHue build. The jsDelivr mirror is used when raw
 * GitHub is unreachable.
 */
export const VERSION_ADAPTER_SOURCES = [
  'https://raw.githubusercontent.com/Qiuzhidabaobao/LingHue/main/version-adapters.json',
  'https://cdn.jsdelivr.net/gh/Qiuzhidabaobao/LingHue@main/version-adapters.json',
];

const FETCH_TIMEOUT_MS = 8000;

// Re-exported for callers/tests that used to import the local implementation.
export { compareVersionIds };

function isBedrockEntry(value: unknown): value is BedrockVersionEntry {
  if (!value || typeof value !== 'object') return false;
  const v = value as Partial<BedrockVersionEntry>;
  return typeof v.id === 'string' && Array.isArray(v.version) && typeof v.order === 'number';
}

/**
 * Parses one Java entry from our own remote schema. Only `id` + `packFormat`
 * are required so an online update can announce a future release before the
 * app knows anything else; unknown capability fields are sanitized by
 * `normalizeJavaVersionEntry` and the order is filled in by `mergeVersionData`.
 */
function parseJavaVersionEntry(value: unknown): JavaVersionEntry | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  const id = typeof record.id === 'string' ? record.id.trim() : '';
  if (!id || typeof record.packFormat !== 'number' || !Number.isFinite(record.packFormat)) return null;
  const entry: JavaVersionEntry = {
    id,
    label: typeof record.label === 'string' && record.label ? record.label : id,
    packFormat: record.packFormat,
    langFormat:
      record.langFormat === 'legacy' || record.langFormat === 'json'
        ? record.langFormat
        : compareVersionIds(id, '1.13') >= 0
          ? 'json'
          : 'legacy',
    order: typeof record.order === 'number' && Number.isFinite(record.order) ? record.order : 0,
  };
  if (typeof record.packFormatMinor === 'number' && Number.isSafeInteger(record.packFormatMinor) && record.packFormatMinor >= 0) {
    entry.packFormatMinor = record.packFormatMinor;
  }
  if (typeof record.packMetaSchema === 'string') {
    entry.packMetaSchema = record.packMetaSchema as JavaVersionEntry['packMetaSchema'];
  }
  if (typeof record.itemModelFormat === 'string') {
    entry.itemModelFormat = record.itemModelFormat as JavaVersionEntry['itemModelFormat'];
  }
  if (typeof record.adapterNotes === 'string') entry.adapterNotes = record.adapterNotes;
  return normalizeJavaVersionEntry(entry);
}

/** Drops invalid optional capability fields from an untrusted Java entry. */
export function normalizeJavaVersionEntry(entry: JavaVersionEntry): JavaVersionEntry {
  const next: JavaVersionEntry = { ...entry };
  if (next.packMetaSchema !== 'legacy' && next.packMetaSchema !== 'min_max') delete next.packMetaSchema;
  if (next.itemModelFormat !== 'legacy' && next.itemModelFormat !== 'items') delete next.itemModelFormat;
  if (typeof next.adapterNotes !== 'string' || !next.adapterNotes.trim()) delete next.adapterNotes;
  if (typeof next.label !== 'string' || !next.label) next.label = next.id;
  return next;
}

// ---------------------------------------------------------------------------
// Path transform rules (stable built-in schema + bidirectional/range support)
// ---------------------------------------------------------------------------

const REPLACEMENT_TYPES = new Set<PathReplacement['type']>(['prefix', 'exact', 'suffix']);

function normalizeReplacement(value: unknown): PathReplacement | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const type = record.type;
  if (typeof type !== 'string' || !REPLACEMENT_TYPES.has(type as PathReplacement['type'])) return null;
  if (typeof record.from !== 'string' || typeof record.to !== 'string') return null;
  return { type: type as PathReplacement['type'], from: record.from, to: record.to };
}

/**
 * Validates and normalizes one remote path-transform rule. A rule needs at
 * least one version bound (`maxVersion` for down rules, `minVersion` for up
 * rules) and a non-empty replacement list.
 */
export function normalizePathTransform(value: unknown): PathTransform | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const id = typeof record.id === 'string' ? record.id.trim() : '';
  if (!id) return null;
  const minVersion = typeof record.minVersion === 'string' && record.minVersion.trim() ? record.minVersion.trim() : undefined;
  const maxVersion = typeof record.maxVersion === 'string' && record.maxVersion.trim() ? record.maxVersion.trim() : undefined;
  if (!minVersion && !maxVersion) return null;
  const direction =
    record.direction === 'down' || record.direction === 'up' || record.direction === 'both'
      ? record.direction
      : undefined;
  if (!Array.isArray(record.replacements)) return null;
  const replacements = record.replacements
    .map(normalizeReplacement)
    .filter((replacement): replacement is PathReplacement => replacement !== null);
  if (replacements.length === 0) return null;
  const description =
    typeof record.description === 'string' && record.description.trim() ? record.description : id;
  return {
    id,
    description,
    ...(minVersion ? { minVersion } : {}),
    ...(maxVersion ? { maxVersion } : {}),
    ...(direction ? { direction } : {}),
    replacements,
  };
}

/** Parses a remote `pathTransforms` array, returning null when unusable. */
export function parsePathTransforms(raw: unknown): PathTransform[] | null {
  if (!Array.isArray(raw)) return null;
  // An explicitly empty list means "no remote transforms"; it is not an error.
  if (raw.length === 0) return [];
  const transforms = raw
    .map(normalizePathTransform)
    .filter((transform): transform is PathTransform => transform !== null);
  return transforms.length > 0 ? transforms : null;
}

/** Merges transforms by id (later rules win field-by-field, replacements included). */
export function mergePathTransforms(base: PathTransform[], extra: PathTransform[] | undefined): PathTransform[] {
  const byId = new Map<string, PathTransform>();
  for (const transform of base) byId.set(transform.id, transform);
  for (const transform of extra ?? []) {
    const normalized = normalizePathTransform(transform);
    if (!normalized) continue;
    const existing = byId.get(normalized.id);
    byId.set(normalized.id, existing ? { ...existing, ...normalized } : normalized);
  }
  return [...byId.values()];
}

// ---------------------------------------------------------------------------
// Remote version / adapter payloads
// ---------------------------------------------------------------------------

export interface RemoteVersionAdapterPayload {
  javaAdapters: VersionAdapter[];
  pathTransforms: PathTransform[] | null;
  source?: string;
}

/** Parses the standalone `version-adapters.json` rule file. */
export function parseVersionAdapterPayload(raw: unknown): RemoteVersionAdapterPayload | null {
  const javaAdapters = parseVersionAdapterList(raw);
  let pathTransforms: PathTransform[] | null = null;
  let source: string | undefined;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const record = raw as Record<string, unknown>;
    pathTransforms = parsePathTransforms(record.pathTransforms);
    if (typeof record.source === 'string' && record.source.trim()) source = record.source.trim();
  }
  if ((!javaAdapters || javaAdapters.length === 0) && (!pathTransforms || pathTransforms.length === 0)) {
    return null;
  }
  return {
    javaAdapters: javaAdapters ?? [],
    pathTransforms,
    ...(source ? { source } : {}),
  };
}

/** Accepts either our own schema or misode/mcmeta's version summary. */
export function parseRemoteVersionData(raw: unknown): Partial<VersionData> | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (Array.isArray(obj.java) && Array.isArray(obj.bedrock)) {
    const adapters = parseVersionAdapterList(obj.javaAdapters ?? obj.adapters);
    const java = (obj.java as unknown[])
      .map(parseJavaVersionEntry)
      .filter((entry): entry is JavaVersionEntry => entry !== null);
    java.forEach((entry, index) => {
      if (!entry.order) entry.order = index + 1;
    });
    return {
      formatVersion: typeof obj.formatVersion === 'number' ? obj.formatVersion : 1,
      updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : new Date().toISOString(),
      source: typeof obj.source === 'string' ? obj.source : 'remote',
      java,
      bedrock: (obj.bedrock as unknown[]).filter(isBedrockEntry),
      pathTransforms: parsePathTransforms(obj.pathTransforms) ?? BUILTIN_PATH_TRANSFORMS,
      ...(adapters ? { javaAdapters: adapters } : {}),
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
    const packVersion = rec.pack_version as { resource?: number; resource_minor?: number } | undefined;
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
    const minor = packVersion?.resource_minor ?? rec.resource_pack_version_minor;
    java.push({
      id, label: id, packFormat, langFormat: compareVersionIds(id, '1.13') >= 0 ? 'json' : 'legacy', order: 0,
      ...(typeof minor === 'number' && Number.isSafeInteger(minor) && minor >= 0 ? { packFormatMinor: minor } : {}),
    });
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
  for (const entry of remote.java ?? []) {
    const existing = javaById.get(entry.id);
    javaById.set(entry.id, normalizeJavaVersionEntry({ ...existing, ...entry } as JavaVersionEntry));
  }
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

  // Capability switches come from the built-in adapter table plus any online
  // overrides; path transforms keep working in both directions.
  const baseAdapters = base.javaAdapters?.length ? base.javaAdapters : BUILTIN_VERSION_ADAPTERS;
  const javaAdapters = mergeVersionAdapters(baseAdapters, remote.javaAdapters);

  return {
    formatVersion: Math.max(base.formatVersion, remote.formatVersion ?? 1),
    updatedAt: new Date().toISOString(),
    source,
    java,
    bedrock,
    pathTransforms: mergePathTransforms(base.pathTransforms, remote.pathTransforms),
    javaAdapters,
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
            java: raw.java.map(normalizeJavaVersionEntry),
            // Cached files written by older builds have no adapters; the
            // built-in table keeps capability resolution working.
            javaAdapters: mergeVersionAdapters(BUILTIN_VERSION_ADAPTERS, raw.javaAdapters),
            pathTransforms: mergePathTransforms(BUILTIN_PATH_TRANSFORMS, raw.pathTransforms),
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

  private async fetchJson(url: string): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const response = await fetch(url, {
        signal: controller.signal,
        headers: { 'user-agent': 'LingHue/0.1 (texture pack authoring tool)' },
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return (await response.json()) as unknown;
    } finally {
      clearTimeout(timer);
    }
  }

  private async fetchSource(url: string): Promise<Partial<VersionData>> {
    const parsed = parseRemoteVersionData(await this.fetchJson(url));
    if (!parsed) throw new Error('远端数据格式无法识别');
    return parsed;
  }

  private async fetchAdapters(url: string): Promise<RemoteVersionAdapterPayload> {
    const parsed = parseVersionAdapterPayload(await this.fetchJson(url));
    if (!parsed) throw new Error('远端适配规则格式无法识别');
    return parsed;
  }

  async update(force = false): Promise<VersionUpdateResult> {
    const errors: string[] = [];

    let remote: Partial<VersionData> | null = null;
    let versionSource = '';
    for (const url of VERSION_DATA_SOURCES) {
      try {
        remote = await this.fetchSource(url);
        versionSource = url;
        break;
      } catch (err) {
        errors.push(`${url}: ${(err as Error).message}`);
        if (!force) break;
      }
    }

    // Adapter rules are fetched independently: a failure here must never stop
    // a version-table update (and vice versa).
    let adapters: RemoteVersionAdapterPayload | null = null;
    let adapterSource = '';
    for (const url of VERSION_ADAPTER_SOURCES) {
      try {
        adapters = await this.fetchAdapters(url);
        adapterSource = url;
        break;
      } catch (err) {
        errors.push(`${url}: ${(err as Error).message}`);
      }
    }

    if (!remote && !adapters) {
      return {
        updated: false,
        source: 'builtin',
        error: errors.join(' | ') || '所有版本数据源均不可用，继续使用内置表',
      };
    }

    const mergedRemote: Partial<VersionData> = {
      ...(remote ?? {}),
      ...(adapters
        ? {
            javaAdapters: [...(remote?.javaAdapters ?? []), ...adapters.javaAdapters],
            pathTransforms: [...(remote?.pathTransforms ?? []), ...(adapters.pathTransforms ?? [])],
          }
        : {}),
    };
    const source = versionSource || adapterSource || 'builtin';
    this.dataValue = mergeVersionData(BUILTIN_VERSION_DATA, mergedRemote, source);
    await ensureDir(path.dirname(this.cachePath));
    await writeFileAtomic(this.cachePath, JSON.stringify(this.dataValue, null, 2));
    for (const listener of this.listeners) listener(this.dataValue);
    return {
      updated: true,
      source,
      versionCount: this.dataValue.java.length,
    };
  }
}

/** Built-in table export used by tests and the export engine fallback. */
export const BUILTIN_VERSIONS = {
  java: BUILTIN_JAVA_VERSIONS,
  bedrock: BUILTIN_BEDROCK_VERSIONS,
  transforms: BUILTIN_PATH_TRANSFORMS,
  adapters: BUILTIN_VERSION_ADAPTERS,
};
