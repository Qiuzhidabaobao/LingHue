// Resource-pack semantic version (`v1.0`, `v1.1`, …).
//
// Snapshots bump the minor component: v1.0 → v1.1. Projects created before this
// feature have no version and start at v1.0.

export const DEFAULT_PACK_VERSION = 'v1.0';

const PACK_VERSION_RE = /^v?\s*(\d+(?:\.\d+){1,2})$/i;

/** Returns the canonical `v<major>.<minor>` form, or null when unrecognisable. */
export function normalizePackVersion(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const match = PACK_VERSION_RE.exec(value.trim());
  if (!match) return null;
  const parts = match[1].split('.').map(Number);
  if (!parts.every(Number.isSafeInteger)) return null;
  return `v${parts.join('.')}`;
}

export function packVersionFromName(name: string): string | null {
  return normalizePackVersion(/(?:^|[^a-z0-9])v\s*(\d+(?:\.\d+){1,2})(?!\d|\.\d|[a-z])/i.exec(name)?.[1]);
}

/** Never returns null: missing/invalid versions fall back to v1.0. */
export function resolvePackVersion(value: unknown): string {
  return normalizePackVersion(value) ?? DEFAULT_PACK_VERSION;
}

/** Snapshot version bump: increment the minor component. */
export function nextPackVersion(value: unknown): string {
  const normalized = resolvePackVersion(value);
  const parts = normalized.slice(1).split('.').map(Number);
  parts[parts.length - 1] += 1;
  return `v${parts.join('.')}`;
}
