// Shared version ordering helpers.
//
// Minecraft version ids are compared numerically (`1.21.9` < `1.21.10` <
// `26.1`) and the version table also carries a monotonic `order` field so the
// exporter can work with versions that are not in the local table yet.
//
// This module is pure data/function code (no fs / DOM / Electron) so the main
// process, the renderer and the tests can share it.

import type { JavaVersionEntry, VersionData } from '@shared/types';

export function numericParts(versionId: string): number[] {
  return versionId
    .split(/[^0-9]+/)
    .filter((part) => part.length > 0)
    .map(Number);
}

/** Numeric comparison that tolerates ids such as `1.21.11` and `1.20.50`. */
export function compareVersionIds(a: string, b: string): number {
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

/**
 * Monotonic order of a version id.
 *
 * Exact entries use their `order`. Unknown ids (a newer release pulled from the
 * online table, a snapshot, a typo) approximate their position with the newest
 * known release that compares <= the requested id. Ids newer than every known
 * release therefore inherit the highest order, which makes "unknown future
 * version" resolution fall back to the newest known rules instead of failing.
 */
export function versionOrder(versions: VersionData, versionId: string): number | null {
  const list = versions.java;
  const exact = list.find((entry) => entry.id === versionId);
  if (exact) return exact.order;
  const lower = list.filter((entry) => compareVersionIds(entry.id, versionId) <= 0);
  if (lower.length === 0) return null;
  return Math.max(...lower.map((entry) => entry.order));
}

/** The newest known entry at or below `versionId` (falls back to the oldest). */
export function nearestJavaEntry(versions: VersionData, versionId: string): JavaVersionEntry | undefined {
  const sorted = [...versions.java].sort((a, b) => a.order - b.order);
  const lower = sorted.filter((entry) => compareVersionIds(entry.id, versionId) <= 0);
  return lower[lower.length - 1] ?? sorted[0];
}

/**
 * True when `versionId` is newer than every release in the table. Used as the
 * "inherit the newest known format" signal for future Mojang versions.
 */
export function isNewerThanKnownVersions(versions: VersionData, versionId: string): boolean {
  if (versions.java.length === 0) return false;
  const newest = versions.java.reduce((best, entry) => (entry.order > best.order ? entry : best));
  return compareVersionIds(versionId, newest.id) > 0;
}
