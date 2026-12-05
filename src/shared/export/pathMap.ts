import type { Edition, PathTransform, VersionData } from '@shared/types';
import { legacyJavaAssetPath } from './legacyNames';
import { compareVersionIds, versionOrder } from './versionOrder';

// Canonical source layout is the modern Java layout (1.13+):
//   assets/<namespace>/textures/block/stone.png
// Export mapping rewrites that layout for the selected target edition/version.

type TransformDirection = 'down' | 'up' | 'both';

function transformDirection(transform: PathTransform): TransformDirection {
  if (transform.direction) return transform.direction;
  // Backwards compatibility: every legacy table entry has only `maxVersion`
  // and means "apply when the target is this old or older".
  if (transform.maxVersion) return 'down';
  if (transform.minVersion) return 'up';
  return 'down';
}

/**
 * Whether a path transform applies to the target.
 *
 * `down` rules rewrite modern → old and are gated by `maxVersion`; `up` rules
 * rewrite old → new and are gated by `minVersion`; `both` keeps the rule active
 * inside `[minVersion, maxVersion]`. Comparing `order` (instead of raw strings)
 * lets unknown/future version ids use the nearest known release position.
 */
function appliesTo(versions: VersionData, transform: PathTransform, targetVersionId: string): boolean {
  const targetOrder = versionOrder(versions, targetVersionId);
  if (targetOrder === null) return false;
  const minOrder = transform.minVersion ? versionOrder(versions, transform.minVersion) : null;
  const maxOrder = transform.maxVersion ? versionOrder(versions, transform.maxVersion) : null;
  const direction = transformDirection(transform);

  if (direction === 'down' && maxOrder === null) return false;
  if (direction === 'up' && minOrder === null) return false;
  if (minOrder !== null && targetOrder < minOrder) return false;
  if (maxOrder !== null && targetOrder > maxOrder) return false;

  // `versionOrder` approximates ids that are missing from the table. Two
  // unknown versions can therefore share the highest order; the numeric guard
  // stops a future `minVersion` (e.g. 99.0) leaking onto a known release.
  if (
    transform.minVersion &&
    !versions.java.some((entry) => entry.id === transform.minVersion) &&
    compareVersionIds(targetVersionId, transform.minVersion) < 0
  ) {
    return false;
  }
  if (
    transform.maxVersion &&
    !versions.java.some((entry) => entry.id === transform.maxVersion) &&
    compareVersionIds(targetVersionId, transform.maxVersion) > 0
  ) {
    return false;
  }
  return true;
}

/**
 * True for Java 1.12.2 and older, i.e. before the 1.13 flattening. Those targets
 * additionally need the data-driven asset renames from `legacyNames.ts`.
 */
export function isLegacyJavaVersion(versions: VersionData, versionId: string): boolean {
  const maxOrder = versionOrder(versions, '1.12.2');
  const targetOrder = versionOrder(versions, versionId);
  return maxOrder !== null && targetOrder !== null && targetOrder <= maxOrder;
}

function applyReplacement(path: string, from: string, to: string, type: 'prefix' | 'exact' | 'suffix'): string {
  if (type === 'exact') {
    if (path === from) return to;
    // Animation metadata travels with its texture and must follow file renames.
    if (path === `${from}.mcmeta`) return `${to}.mcmeta`;
    return path;
  }
  if (type === 'prefix') return path.startsWith(from) ? `${to}${path.slice(from.length)}` : path;
  return path.endsWith(from) ? `${path.slice(0, path.length - from.length)}${to}` : path;
}

/**
 * Applies the version-appropriate path transforms.
 *
 * Down rules (modern → old) run newest-first so a modern file can travel
 * through several rename eras (1.21 → 1.16 → 1.12). Up rules (old → new, e.g. a
 * folder renamed in 26.x) run oldest-first. Because up rules are gated by
 * `minVersion` they never touch a low-version target, and down rules are gated
 * by `maxVersion` so they never rewrite a high-version export.
 */
export function transformJavaPath(canonical: string, targetVersionId: string, versions: VersionData): string {
  const targetOrder = versionOrder(versions, targetVersionId);
  if (targetOrder === null) return canonical;

  const down = versions.pathTransforms
    .filter((transform) => transformDirection(transform) === 'down' && appliesTo(versions, transform, targetVersionId))
    .map((transform) => ({
      transform,
      order: versionOrder(versions, transform.maxVersion ?? '') ?? 0,
    }))
    .sort((a, b) => b.order - a.order);

  const up = versions.pathTransforms
    .filter((transform) => transformDirection(transform) !== 'down' && appliesTo(versions, transform, targetVersionId))
    .map((transform) => ({
      transform,
      order: versionOrder(versions, transform.minVersion ?? transform.maxVersion ?? '') ?? 0,
    }))
    .sort((a, b) => a.order - b.order);

  let result = canonical;
  for (const { transform } of [...down, ...up]) {
    for (const replacement of transform.replacements) {
      result = applyReplacement(result, replacement.from, replacement.to, replacement.type);
    }
  }
  return result;
}

export interface PathMapContext {
  edition: Edition;
  versionId: string;
  versions: VersionData;
}

export interface MappedPath {
  path: string;
  /** True when the file is intentionally not part of this target. */
  dropped: boolean;
  reason?: string;
  /**
   * Modern name that has no known 1.12.2 counterpart. The file is still
   * exported under its original name; the validation layer turns this into a
   * `legacy.unmapped-name` warning.
   */
  legacyUnmappedName?: string;
  legacyUnmappedReason?: string;
}

const JAVA_LANG_PATH = /^(assets\/[^/]+\/lang\/)([^/]+)\.(json|lang)$/i;

function javaLangFormat(versions: VersionData, versionId: string): 'legacy' | 'json' {
  const entry = versions.java.find((v) => v.id === versionId);
  if (entry) return entry.langFormat;
  return compareVersionIds(versionId, '1.13') >= 0 ? 'json' : 'legacy';
}

/**
 * Maps one canonical source path to its export path for the target edition.
 * Version overlay trees (`1.21.2/assets/...`) keep their overlay prefix for
 * Java and are reported as dropped for Bedrock (Java-only feature).
 */
export function mapExportPath(canonical: string, context: PathMapContext): MappedPath {
  const normalized = canonical.replace(/\\/g, '/');
  if (!normalized.startsWith('assets/')) {
    const index = normalized.indexOf('/assets/');
    if (index > 0) {
      if (context.edition === 'bedrock') {
        return {
          path: normalized,
          dropped: true,
          reason: '基岩版不支持 Java 版的多版本 overlay 目录（pack.mcmeta overlays）',
        };
      }
      const prefix = normalized.slice(0, index + 1);
      const inner = normalized.slice(index + 1);
      const mapped = mapExportPath(inner, context);
      if (mapped.dropped) return mapped;
      return { ...mapped, path: `${prefix}${mapped.path}` };
    }
  }
  if (context.edition === 'java') return mapJavaPath(normalized, context);
  return mapBedrockPath(normalized, context);
}

function mapJavaPath(canonical: string, context: PathMapContext): MappedPath {
  let path = canonical;
  let legacyUnmappedName: string | undefined;
  let legacyUnmappedReason: string | undefined;

  // 1.12.2 and older need both the version path transforms (folder renames,
  // 1.17 dirt path, …) and the data-driven flattening renames (`planks_oak`,
  // `wool_colored_white`, `grass` blockstate, …). Rename the stems first so the
  // rename table always sees a modern name; the folder transforms afterwards
  // move `textures/block` → `textures/blocks`.
  if (isLegacyJavaVersion(context.versions, context.versionId)) {
    const legacy = legacyJavaAssetPath(path);
    path = legacy.path;
    legacyUnmappedName = legacy.unmappedName;
    legacyUnmappedReason = legacy.reason;
  }

  path = transformJavaPath(path, context.versionId, context.versions);
  const langMatch = JAVA_LANG_PATH.exec(path);
  if (langMatch) {
    // Java < 1.13 uses `en_us.lang`, 1.13+ uses `en_us.json`. The source may be
    // either form, so normalise to the target format (content conversion is
    // handled by the export engine).
    const desired = javaLangFormat(context.versions, context.versionId) === 'legacy' ? 'lang' : 'json';
    path = `${langMatch[1]}${langMatch[2]}.${desired}`;
  }
  const mapped: MappedPath = { path, dropped: false };
  if (legacyUnmappedName) {
    mapped.legacyUnmappedName = legacyUnmappedName;
    if (legacyUnmappedReason) mapped.legacyUnmappedReason = legacyUnmappedReason;
  }
  return mapped;
}

const BEDROCK_LEGACY_TEXTURE_PATH =
  /^assets\/minecraft\/textures\/(block|blocks|item|items)\/.+\.png(?:\.mcmeta)?$/i;

/**
 * Renames vanilla block/item textures to the names Bedrock still uses.
 *
 * Bedrock kept the pre-1.13 (Java 1.12.2) texture stems even though it uses the
 * plural `textures/blocks` folder: `grass_block_top` → `grass_top`,
 * `oak_planks` → `planks_oak`, `oak_door` (item) → `door_wood`. Only the
 * `minecraft` namespace is rewritten; custom namespace stems are returned
 * unchanged by `legacyJavaAssetPath`.
 */
function applyBedrockLegacyTextureNames(canonical: string): string {
  const normalized = canonical.replace(/\\/g, '/');
  if (!BEDROCK_LEGACY_TEXTURE_PATH.test(normalized)) return normalized;
  return legacyJavaAssetPath(normalized).path;
}

/** Bedrock path layout: `textures/<ns?>/<blocks|items|…>/<name>.png`. */
function mapBedrockTextureFolders(canonical: string): string {
  const match = /^assets\/([^/]+)\/textures\/(.+)$/i.exec(canonical);
  if (!match) return canonical;
  const [, namespace, rest] = match;
  const prefix = namespace === 'minecraft' ? '' : `${namespace}/`;
  const [category, ...remainder] = rest.split('/');
  const bedrockCategory = category === 'block' ? 'blocks' : category === 'item' ? 'items' : category;
  return `textures/${prefix}${[bedrockCategory, ...remainder].join('/')}`;
}

/**
 * Canonical Java texture path → Bedrock resource-pack path.
 *
 * Applies the Bedrock-era vanilla texture names first (see
 * `applyBedrockLegacyTextureNames`) and then the folder rename
 * (`textures/block` → `textures/blocks`). Animation metadata (`.png.mcmeta`)
 * survives the rename here; `mapExportPath` drops it afterwards because the
 * export engine converts it into `flipbook_textures.json`.
 */
export function bedrockTexturePath(canonical: string): string {
  return mapBedrockTextureFolders(applyBedrockLegacyTextureNames(canonical));
}

function mapBedrockPath(canonical: string, _context: PathMapContext): MappedPath {
  if (/^assets\/[^/]+\/models\//.test(canonical) || /^assets\/[^/]+\/blockstates\//.test(canonical)) {
    return {
      path: canonical,
      dropped: true,
      reason: '基岩版没有 Java 方块模型/blockstate 对应能力（D9）',
    };
  }
  if (canonical === 'pack.png') {
    // Java pack icon → Bedrock pack icon name.
    return { path: 'pack_icon.png', dropped: false };
  }
  // Rename the stem before dropping animation metadata: `legacyJavaAssetPath`
  // keeps the `.png.mcmeta` suffix, so the rename must travel with the file.
  const legacyPath = applyBedrockLegacyTextureNames(canonical);
  if (legacyPath.endsWith('.mcmeta')) {
    return { path: legacyPath, dropped: true, reason: '动画元数据将转换为 flipbook_textures.json' };
  }
  const match = /^assets\/([^/]+)\/(.+)$/.exec(legacyPath);
  if (!match) return { path: legacyPath, dropped: false };
  const [, namespace, rest] = match;
  const prefix = namespace === 'minecraft' ? '' : `${namespace}/`;

  if (rest.startsWith('textures/')) {
    return { path: mapBedrockTextureFolders(legacyPath), dropped: false };
  }
  if (rest.startsWith('lang/')) {
    const langFile = rest.slice('lang/'.length).replace(/\.(json|lang)$/i, '.lang');
    return { path: `texts/${prefix}${normalizeBedrockLangName(langFile)}`, dropped: false };
  }
  return { path: canonical, dropped: false };
}

/** Bedrock language files use `en_US` style names. */
export function normalizeBedrockLangName(fileName: string): string {
  const match = /^([a-z]{2,3})_([a-z0-9]{2,4})\.lang$/i.exec(fileName);
  if (!match) return fileName;
  return `${match[1]}_${match[2].toUpperCase()}.lang`;
}

export function editionLabel(edition: Edition): string {
  return edition === 'java' ? 'Java 版' : '基岩版';
}
