// Resource-pack semantic version (`v1.0`, `v1.1`, …).
//
// Snapshots bump the minor component: v1.0 → v1.1. Projects created before this
// feature have no version and start at v1.0.

export const DEFAULT_PACK_VERSION = 'v1.0';

const PACK_VERSION_RE = /^v?\s*(\d+)\.(\d+)$/i;

/** Returns the canonical `v<major>.<minor>` form, or null when unrecognisable. */
export function normalizePackVersion(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const match = PACK_VERSION_RE.exec(value.trim());
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor)) return null;
  return `v${major}.${minor}`;
}

/** Never returns null: missing/invalid versions fall back to v1.0. */
export function resolvePackVersion(value: unknown): string {
  return normalizePackVersion(value) ?? DEFAULT_PACK_VERSION;
}

/** Snapshot version bump: increment the minor component. */
export function nextPackVersion(value: unknown): string {
  const normalized = resolvePackVersion(value);
  const match = /^v(\d+)\.(\d+)$/.exec(normalized)!;
  return `v${match[1]}.${Number(match[2]) + 1}`;
}
