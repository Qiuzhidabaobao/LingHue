// Pack versions can have two or three components, independently of the game version.

export const DEFAULT_PACK_VERSION = 'v1.0';

const PACK_VERSION_RE = /^v?\s*(\d+(?:\.\d+){1,2})$/i;

/** Returns a canonical v-prefixed version, or null when unrecognisable. */
export function normalizePackVersion(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const match = PACK_VERSION_RE.exec(value.trim());
  if (!match) return null;
  const parts = match[1].split('.').map(Number);
  if (!parts.every(Number.isSafeInteger)) return null;
  return `v${parts.join('.')}`;
}

// Authors commonly join the marker directly to the title, e.g. CartoonBlocksv2.5.2.
const NAME_VERSION = /v\s*\d+(?:\.\d+){1,2}(?!\d|\.\d|[a-z])/i;

export function packVersionFromName(name: string): string | null {
  return normalizePackVersion(NAME_VERSION.exec(name)?.[0]);
}

/** Read only visible Minecraft text, including versions split across styled components. */
export function packVersionFromText(value: unknown): string | null {
  function text(part: unknown, depth: number): string {
    if (depth > 32) return '';
    if (typeof part === 'string') return part;
    if (Array.isArray(part)) return part.map(child => text(child, depth + 1)).join('');
    if (!part || typeof part !== 'object') return '';
    const component = part as { text?: unknown; extra?: unknown };
    return text(component.text, depth + 1) + text(component.extra, depth + 1);
  }
  return packVersionFromName(text(value, 0).replace(/§[0-9a-fk-orx]/gi, ''));
}

/** Reuse the version's position in the title, even when re-exporting an old archive. */
export function versionedPackName(name: string, version: string): string {
  const match = NAME_VERSION.exec(name);
  if (!match) return `${name}-${version}`;
  const marker = normalizePackVersion(match[0]) === version ? match[0] : version;
  const rest = name.slice(match.index + match[0].length)
    .replace(/-(?:java|bedrock)-\d+(?:\.\d+)+(?:-\d+)?$/i, '')
    .replace(/(?:-v\d+(?:\.\d+){1,2})+$/i, '');
  return name.slice(0, match.index) + marker + rest;
}

/** Never returns null: missing/invalid versions fall back to v1.0. */
export function resolvePackVersion(value: unknown): string {
  return normalizePackVersion(value) ?? DEFAULT_PACK_VERSION;
}

/** An intentional version bump increments the last component. */
export function nextPackVersion(value: unknown): string {
  const normalized = resolvePackVersion(value);
  const parts = normalized.slice(1).split('.').map(Number);
  parts[parts.length - 1] += 1;
  return `v${parts.join('.')}`;
}
