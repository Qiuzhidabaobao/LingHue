import type { Edition, VersionData } from '@shared/types';

// Canonical source layout is the modern Java layout (1.13+):
//   assets/<namespace>/textures/block/stone.png
// Export mapping rewrites that layout for the selected target edition/version.

function numericParts(versionId: string): number[] {
  return versionId
    .split(/[^0-9]+/)
    .filter((part) => part.length > 0)
    .map(Number);
}

/** Numeric comparison that tolerates ids such as `1.21.11` and `1.20.50`. */
function compareVersionIds(a: string, b: string): number {
  const pa = numericParts(a);
  const pb = numericParts(b);
  const length = Math.max(pa.length, pb.length);
  for (let i = 0; i < length; i++) {
    const va = pa[i] ?? -1;
    const vb = pb[i] ?? -1;
    if (va !== vb) return va - vb;
  }
  return 0;
}

function versionOrder(versions: VersionData, versionId: string): number | null {
  const entry = versions.java.find((v) => v.id === versionId);
  if (entry) return entry.order;
  // Unknown ids can still arrive from an online table update; approximate the
  // position so path transforms keep working instead of silently doing nothing.
  const lower = versions.java.filter((v) => compareVersionIds(v.id, versionId) <= 0);
  if (lower.length === 0) return null;
  return Math.max(...lower.map((v) => v.order));
}

function appliesTo(versions: VersionData, transformMaxVersion: string, targetVersionId: string): boolean {
  const maxOrder = versionOrder(versions, transformMaxVersion);
  if (maxOrder === null) return false;
  const targetOrder = versionOrder(versions, targetVersionId);
  return targetOrder !== null && targetOrder <= maxOrder;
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

/** Applies every path transform whose maxVersion is at or below the target. */
export function transformJavaPath(canonical: string, targetVersionId: string, versions: VersionData): string {
  const targetOrder = versionOrder(versions, targetVersionId);
  if (targetOrder === null) return canonical;

  // Newest transform first: a modern file may travel through several rename
  // eras (1.21 → 1.16 → 1.12) before reaching an old target.
  const applicable = versions.pathTransforms
    .filter((transform) => appliesTo(versions, transform.maxVersion, targetVersionId))
    .map((transform) => ({ transform, order: versionOrder(versions, transform.maxVersion) ?? 0 }))
    .sort((a, b) => b.order - a.order);

  let result = canonical;
  for (const { transform } of applicable) {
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
      return { path: `${prefix}${mapped.path}`, dropped: false };
    }
  }
  if (context.edition === 'java') return mapJavaPath(normalized, context);
  return mapBedrockPath(normalized, context);
}

function mapJavaPath(canonical: string, context: PathMapContext): MappedPath {
  let path = transformJavaPath(canonical, context.versionId, context.versions);
  const langMatch = JAVA_LANG_PATH.exec(path);
  if (langMatch) {
    // Java < 1.13 uses `en_us.lang`, 1.13+ uses `en_us.json`. The source may be
    // either form, so normalise to the target format (content conversion is
    // handled by the export engine).
    const desired = javaLangFormat(context.versions, context.versionId) === 'legacy' ? 'lang' : 'json';
    path = `${langMatch[1]}${langMatch[2]}.${desired}`;
  }
  return { path, dropped: false };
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
  if (canonical.endsWith('.mcmeta')) {
    return { path: canonical, dropped: true, reason: '动画元数据将转换为 flipbook_textures.json' };
  }
  const match = /^assets\/([^/]+)\/(.+)$/.exec(canonical);
  if (!match) return { path: canonical, dropped: false };
  const [, namespace, rest] = match;
  const prefix = namespace === 'minecraft' ? '' : `${namespace}/`;

  if (rest.startsWith('textures/')) {
    const texturePath = rest.slice('textures/'.length);
    const [category, ...remainder] = texturePath.split('/');
    const bedrockCategory = category === 'block' ? 'blocks' : category === 'item' ? 'items' : category;
    return { path: `textures/${prefix}${[bedrockCategory, ...remainder].join('/')}`, dropped: false };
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
