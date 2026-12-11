// `pack.mcmeta` model, including Minecraft's built-in multi-version
// compatibility: `supported_formats` (1.20.2+) and `overlays.entries`
// (version-specific resource sub-folders, selected by the game at runtime).

export interface PackFormatRange {
  min: number;
  max: number;
}

export const MODERN_RESOURCE_PACK_FORMAT = 65;
export type FormatBound = number | number[];

export interface OverlayEntry {
  directory: string;
  /** `formats` accepts a number, `[min, max]`, a list, or {min_inclusive,max_inclusive}. */
  formats?: number | number[] | { min_inclusive?: number; max_inclusive?: number };
  /** Newer schema (1.21.9+): plain numeric bounds. */
  min_format?: FormatBound | string;
  max_format?: FormatBound | string;
  description?: unknown;
  [key: string]: unknown;
}

export interface PackMetaPack {
  pack_format?: number;
  supported_formats?: OverlayEntry['formats'];
  min_format?: FormatBound | string;
  max_format?: FormatBound | string;
  description?: unknown;
  /** LingHue resource-pack version (`v1.0`), kept in sync with project.json. */
  version?: string;
  /** Minecraft target version used when the pack.mcmeta was last written. */
  game_version?: string;
  [key: string]: unknown;
}

export interface PackMeta {
  pack: PackMetaPack;
  overlays?: { entries?: OverlayEntry[]; [key: string]: unknown };
  [key: string]: unknown;
}

function toNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) return Number(value.trim());
  return null;
}

/**
 * Reads a 1.21.9+ format version: either a plain integer or a
 * `[major, minor]` pair. Our pack_format table is integer-based, so the major
 * number is the effective format.
 */
export function toFormatVersion(value: unknown): number | null {
  if (Array.isArray(value)) return toNumber(value[0]);
  return toNumber(value);
}

export function writeCompatibility(
  meta: PackMeta,
  min: FormatBound,
  max: FormatBound,
  overlays: Array<{ entry: OverlayEntry; min: FormatBound; max: FormatBound }>,
): PackMeta {
  const low = toFormatVersion(min)!;
  const high = toFormatVersion(max)!;
  const legacy = low < MODERN_RESOURCE_PACK_FORMAT;
  const modern = high >= MODERN_RESOURCE_PACK_FORMAT;
  const pack = { ...meta.pack };
  const previousFormat = pack.pack_format;
  delete pack.pack_format;
  delete pack.supported_formats;
  delete pack.min_format;
  delete pack.max_format;
  if (legacy) {
    pack.pack_format = previousFormat !== undefined && previousFormat >= low
      && previousFormat <= high && previousFormat < MODERN_RESOURCE_PACK_FORMAT ? previousFormat : low;
    if (low !== high) pack.supported_formats = [low, high];
  }
  if (modern) {
    pack.min_format = min;
    pack.max_format = max;
  }
  const legacyOverlays = overlays.some((row) => toFormatVersion(row.min)! < MODERN_RESOURCE_PACK_FORMAT);
  const modernOverlays = modern || overlays.some((row) => toFormatVersion(row.max)! >= MODERN_RESOURCE_PACK_FORMAT);
  const entries = overlays.map(({ entry, min: entryMin, max: entryMax }) => {
    const next = { ...entry };
    delete next.formats;
    delete next.min_format;
    delete next.max_format;
    if (legacyOverlays) next.formats = [toFormatVersion(entryMin)!, toFormatVersion(entryMax)!];
    if (modernOverlays) {
      next.min_format = entryMin;
      next.max_format = entryMax;
    }
    return next;
  });
  const next = { ...meta, pack };
  if (entries.length || meta.overlays) next.overlays = { ...meta.overlays, entries };
  return next;
}

/** Normalizes any of the `formats` shapes into an inclusive numeric range. */
export function normalizeFormatRange(value: unknown): PackFormatRange | null {
  if (typeof value === 'number' && Number.isFinite(value)) return { min: value, max: value };
  if (Array.isArray(value)) {
    const numbers = value.map(toNumber).filter((n): n is number => n !== null);
    if (numbers.length === 0) return null;
    return { min: Math.min(...numbers), max: Math.max(...numbers) };
  }
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const min = toNumber(record.min_inclusive) ?? toNumber(record.min_format);
    const max = toNumber(record.max_inclusive) ?? toNumber(record.max_format);
    if (min !== null || max !== null) {
      const low = min ?? max ?? 0;
      const high = max ?? min ?? low;
      return { min: Math.min(low, high), max: Math.max(low, high) };
    }
  }
  return null;
}

export function overlayFormatRange(entry: OverlayEntry): PackFormatRange | null {
  const fromFormats = normalizeFormatRange(entry.formats);
  if (fromFormats) return fromFormats;
  const min = toFormatVersion(entry.min_format);
  const max = toFormatVersion(entry.max_format);
  if (min !== null || max !== null) {
    const low = min ?? max ?? 0;
    const high = max ?? min ?? low;
    return { min: Math.min(low, high), max: Math.max(low, high) };
  }
  return null;
}

export function packSupportedRange(meta: PackMeta): PackFormatRange | null {
  const fromSupported = normalizeFormatRange(meta.pack?.supported_formats);
  if (fromSupported) return fromSupported;
  const min = toFormatVersion(meta.pack?.min_format);
  const max = toFormatVersion(meta.pack?.max_format);
  if (min !== null || max !== null) {
    const low = min ?? max ?? 0;
    const high = max ?? min ?? low;
    return { min: Math.min(low, high), max: Math.max(low, high) };
  }
  return null;
}

/** Includes the test/export target while keeping a declared cross-generation range. */
export function packMetaForTarget(meta: PackMeta, target: number, style: 'number' | 'pair' = 'number', targetMinor = 0): PackMeta {
  const bounds = packSupportedRange(meta);
  const min = Math.min(bounds?.min ?? target, target);
  const max = Math.max(bounds?.max ?? target, target);
  const asBound = (value: number, original: unknown): FormatBound => {
    if (Array.isArray(original) && toFormatVersion(original) === value && original.every(Number.isSafeInteger)) {
      return original as number[];
    }
    return style === 'pair' ? [value, 0] : value;
  };
  const overlays = (meta.overlays?.entries ?? []).map((entry) => {
    const range = overlayFormatRange(entry) ?? { min, max };
    return { entry, min: asBound(range.min, entry.min_format), max: asBound(range.max, entry.max_format) };
  });
  const withTarget = target < MODERN_RESOURCE_PACK_FORMAT ? { ...meta, pack: { ...meta.pack, pack_format: target } } : meta;
  const minBound = asBound(min, meta.pack.min_format);
  const maxBound = asBound(max, meta.pack.max_format);
  const low = min === target && Array.isArray(minBound) && minBound.length === 2 && minBound[1] > targetMinor
    ? [target, targetMinor] : minBound;
  const high = max === target && Array.isArray(maxBound) && maxBound.length === 2 && maxBound[1] < targetMinor
    ? [target, targetMinor] : maxBound;
  return writeCompatibility(withTarget, low, high, overlays);
}

/** Directory names declared as version overlays, in pack.mcmeta order. */
export function overlayDirectories(meta: PackMeta | null): string[] {
  if (!meta?.overlays?.entries) return [];
  return meta.overlays.entries
    .map((entry) => entry.directory)
    .filter((dir): dir is string => typeof dir === 'string' && dir.length > 0);
}

/**
 * Splits `<overlay>/assets/...` into its overlay directory and canonical
 * `assets/...` path. Base pack files return overlay = null.
 */
export function splitOverlayPath(
  filePath: string,
  overlays: string[],
): { overlay: string | null; inner: string } {
  const normalized = filePath.replace(/\\/g, '/');
  if (normalized.startsWith('assets/')) return { overlay: null, inner: normalized };
  const first = normalized.split('/')[0];
  if (overlays.includes(first)) {
    return { overlay: first, inner: normalized.slice(first.length + 1) };
  }
  // Fallback for any `<dir>/assets/...` layout (older packs, renamed folders).
  const index = normalized.indexOf('/assets/');
  if (index > 0) {
    return { overlay: normalized.slice(0, index), inner: normalized.slice(index + 1) };
  }
  return { overlay: null, inner: normalized };
}

/** Canonical resource path for parsing helpers (`assets/<ns>/...`). */
export function canonicalAssetPath(filePath: string, overlays: string[] = []): string {
  return splitOverlayPath(filePath, overlays).inner;
}

export function parsePackMeta(raw: unknown): PackMeta {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { pack: {} };
  }
  const record = raw as Record<string, unknown>;
  const pack = (record.pack && typeof record.pack === 'object' ? record.pack : {}) as PackMetaPack;
  const meta: PackMeta = { ...record, pack };
  if (record.overlays && typeof record.overlays === 'object') {
    const overlays = record.overlays as { entries?: unknown };
    const entries = Array.isArray(overlays.entries)
      ? (overlays.entries.filter(
          (entry): entry is OverlayEntry =>
            Boolean(entry) && typeof entry === 'object' && typeof (entry as OverlayEntry).directory === 'string',
        ) as OverlayEntry[])
      : [];
    meta.overlays = { ...(record.overlays as object), entries };
  }
  return meta;
}

export function serializePackMeta(meta: PackMeta): string {
  return `${JSON.stringify(meta, null, 2)}\n`;
}

/** Writes a supported_formats range while keeping the rest of pack.mcmeta intact. */
export function withSupportedFormats(meta: PackMeta, range: PackFormatRange | null): PackMeta {
  const next: PackMeta = { ...meta, pack: { ...meta.pack } };
  if (!range) {
    delete next.pack.supported_formats;
    delete next.pack.min_format;
    delete next.pack.max_format;
    return next;
  }
  next.pack.supported_formats = [range.min, range.max];
  if (next.pack.min_format !== undefined) next.pack.min_format = range.min;
  if (next.pack.max_format !== undefined) next.pack.max_format = range.max;
  return next;
}

/** Replaces overlay entries, creating the `overlays` block when needed. */
export function withOverlays(meta: PackMeta, entries: OverlayEntry[]): PackMeta {
  const next: PackMeta = { ...meta, pack: { ...meta.pack } };
  if (entries.length === 0) {
    delete next.overlays;
    return next;
  }
  next.overlays = { ...(next.overlays ?? {}), entries };
  return next;
}

export function createOverlayEntry(directory: string, range: PackFormatRange): OverlayEntry {
  return {
    directory,
    formats: [range.min, range.max],
    min_format: range.min,
    max_format: range.max,
  };
}
