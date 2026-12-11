import { overlayDirectories, overlayFormatRange, splitOverlayPath, type OverlayEntry, type PackMeta } from './packmeta';

export interface ResourceEdit {
  path: string;
  expectedHash: string | null;
  data: Uint8Array | null;
}

export interface ResourceRenamePreview {
  revision: string;
  to: string;
  moves: Array<{ from: string; to: string }>;
  references: Array<{ path: string; count: number }>;
  warnings: string[];
}

export interface PbrMaterial {
  surface: 'normal' | 'heightmap';
  normal: string;
  height: string;
  roughnessMap: string;
  metalnessMap: string;
  emissionMap: string;
  roughness: number;
  metalness: number;
  emission: number;
  normalY: 'opengl' | 'directx';
}

export const DEFAULT_PBR_MATERIAL: PbrMaterial = {
  surface: 'normal', normal: '', height: '', roughnessMap: '', metalnessMap: '', emissionMap: '',
  roughness: 180, metalness: 0, emission: 0, normalY: 'opengl',
};

export function normalizePbrMaterial(raw: Partial<PbrMaterial> | undefined): PbrMaterial {
  const path = (value: unknown): string => typeof value === 'string' ? value : '';
  const channel = (value: unknown, fallback: number): number => typeof value === 'number' && Number.isFinite(value)
    ? Math.max(0, Math.min(255, Math.round(value))) : fallback;
  return {
    surface: raw?.surface === 'heightmap' ? 'heightmap' : 'normal',
    normalY: raw?.normalY === 'directx' ? 'directx' : 'opengl',
    normal: path(raw?.normal), height: path(raw?.height),
    roughnessMap: path(raw?.roughnessMap), metalnessMap: path(raw?.metalnessMap), emissionMap: path(raw?.emissionMap),
    roughness: channel(raw?.roughness, DEFAULT_PBR_MATERIAL.roughness),
    metalness: channel(raw?.metalness, DEFAULT_PBR_MATERIAL.metalness),
    emission: channel(raw?.emission, DEFAULT_PBR_MATERIAL.emission),
  };
}

export type FormatVersion = readonly [major: number, minor: number];
const MIN_PBR_ENGINE = [1, 21, 120] as const;

function compareNumberParts(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff) return diff;
  }
  return 0;
}

export function bedrockSupportsPbr(version: readonly number[]): boolean {
  return compareNumberParts(version, MIN_PBR_ENGINE) >= 0;
}

export function withVibrantVisuals<T extends { header: { min_engine_version?: unknown }; capabilities?: unknown }>(manifest: T): T {
  const raw = manifest.header.min_engine_version;
  const version = Array.isArray(raw) && raw.length === 3 && raw.every((item) => Number.isInteger(item) && item >= 0)
    ? raw as number[]
    : [];
  const rawCaps = manifest.capabilities;
  const capabilities = Array.isArray(rawCaps) ? rawCaps.filter((cap): cap is string => typeof cap === 'string') : [];
  return {
    ...manifest,
    capabilities: [...new Set([...capabilities, 'pbr'])],
    header: {
      ...manifest.header,
      min_engine_version: bedrockSupportsPbr(version) ? version : [...MIN_PBR_ENGINE],
    },
  };
}

function formatPair(raw: unknown, minorDefault: number): FormatVersion | undefined {
  if (Array.isArray(raw) && (raw.length === 1 || raw.length === 2) && raw.every((part) => Number.isInteger(part) && part >= 0)) {
    return [raw[0], raw[1] ?? minorDefault];
  }
  if ((typeof raw === 'number' || (typeof raw === 'string' && /^\d+$/.test(raw))) &&
      Number.isInteger(Number(raw)) && Number(raw) >= 0) {
    return [Number(raw), minorDefault];
  }
  return undefined;
}

function matchesOverlay(entry: OverlayEntry, format: FormatVersion): boolean {
  if (format[0] < 18) return false; // Java overlays were introduced in 1.20.2.
  const min = formatPair(entry.min_format, 0);
  const max = formatPair(entry.max_format, Number.MAX_SAFE_INTEGER);
  if (format[0] >= 65 && (min || max)) {
    return (!min || compareNumberParts(format, min) >= 0) && (!max || compareNumberParts(format, max) <= 0);
  }
  const legacy = overlayFormatRange({ ...entry, min_format: undefined, max_format: undefined });
  return legacy ? format[0] >= legacy.min && format[0] <= legacy.max : false;
}

export function traceJavaAsset(meta: PackMeta, existing: ReadonlySet<string>, selected: string, format: FormatVersion) {
  const canonical = splitOverlayPath(selected, overlayDirectories(meta)).inner;
  const sameAsset = (directory: string) => directory + '/' + canonical;
  const overlays = (meta.overlays?.entries ?? []).map((entry) => ({
    directory: entry.directory,
    matches: matchesOverlay(entry, format),
    path: sameAsset(entry.directory),
    exists: existing.has(sameAsset(entry.directory)),
  }));
  const winningOverlay = overlays.findLast((overlay) => overlay.matches && overlay.exists);
  const base = existing.has(canonical);
  return { canonical, base, overlays, effective: winningOverlay?.path ?? (base ? canonical : null) };
}

export type JavaAssetKind = 'texture' | 'model' | 'blockstate';
const ASSET = /^assets\/([a-z0-9_.-]+)\/(textures|models|blockstates)\/([a-z0-9_./-]+)\.(png|json)$/;

export function javaAsset(path: string, overlays: string[] = []) {
  const { overlay, inner } = splitOverlayPath(path, overlays);
  if (overlay && !overlays.includes(overlay)) return null;
  const match = ASSET.exec(inner);
  if (!match) return null;
  const [, namespace, folder, asset, extension] = match;
  const kind: JavaAssetKind = folder === 'textures' ? 'texture' : folder === 'models' ? 'model' : 'blockstate';
  if ((kind === 'texture') !== (extension === 'png')) return null;
  return { id: namespace + ':' + asset, kind, asset, overlay, inner, extension };
}

export interface ResourceLogIssue {
  message: string;
  paths: string[];
}

export function findResourceLogIssues(text: string, paths: readonly string[], overlays: string[]): ResourceLogIssue[] {
  const byId = new Map<string, Set<string>>();
  const register = (key: string, path: string): void => {
    let files = byId.get(key);
    if (!files) {
      files = new Set();
      byId.set(key, files);
    }
    files.add(path);
  };
  for (const path of paths) {
    const lower = path.toLowerCase();
    register(lower, path);
    const java = javaAsset(lower, overlays);
    if (java) {
      register(java.id, path);
      register(java.id + '.' + java.extension, path);
      register(java.inner, path);
    }
    if (/\.(png|json|mcmeta)$/i.test(path)) register(lower.replace(/\.(png|json|mcmeta)$/i, ''), path);
  }

  const issues: ResourceLogIssue[] = [];
  for (const message of text.split(/\r?\n/)) {
    if (!/\b(?:error|warn(?:ing)?|failed|missing|unable|could not)\b/i.test(message)) continue;
    const matches = new Set<string>();
    const textNormalized = message.replace(/\\/g, '/').toLowerCase();
    for (const token of textNormalized.match(/[a-z0-9_.-]+:[a-z0-9_./-]+|[a-z0-9_.-]+(?:\/[a-z0-9_.-]+)+/g) ?? []) {
      const key = token.replace(/[/.:]+$/, '');
      const relative = /(?:^|\/)(assets\/.+|textures\/.+)$/.exec(key)?.[1];
      for (const candidate of [key, relative]) {
        if (!candidate) continue;
        for (const file of byId.get(candidate) ?? []) matches.add(file);
      }
    }
    issues.push({ message: message.trim(), paths: [...matches].sort() });
  }
  return issues.reverse();
}
