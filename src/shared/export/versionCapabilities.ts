// Resolves the resource-pack capabilities of a Java export target.
//
// Rules are intentionally data-driven:
//   1. an explicit field on the matching `JavaVersionEntry` wins;
//   2. otherwise the newest known `VersionAdapter` at or below the target wins
//      (built-in rules + online `javaAdapters` overrides);
//   3. otherwise the version order is compared against the known Mojang switch
//      (1.21.4 item models, 1.21.9 pack.mcmeta) — and unknown *future* versions
//      inherit the newest known format instead of falling back to the old one.

import type {
  ItemModelFormat,
  JavaVersionEntry,
  PackMetaFormatStyle,
  PackMetaSchema,
  VersionAdapter,
  VersionData,
} from '@shared/types';
import { BUILTIN_VERSION_ADAPTERS, mergeVersionAdapters } from '@shared/data/versionAdapters';
import { compareVersionIds, isNewerThanKnownVersions, versionOrder } from './versionOrder';

/** First Java release using `min_format` / `max_format` instead of `pack_format`. */
export const MIN_MAX_PACK_META_SINCE = '1.21.9';
/** First Java release using `assets/<ns>/items/*.json` item model definitions. */
export const ITEM_MODEL_FORMAT_SINCE = '1.21.4';

type CapabilityKey = 'packMetaSchema' | 'itemModelFormat' | 'packMetaFormatStyle';

interface CapabilityCandidate {
  version: string;
  order: number;
  value: string;
  /** JavaVersionEntry wins over an adapter declared for the same version. */
  priority: number;
}

export interface ResolvedVersionCapabilities {
  packMetaSchema: PackMetaSchema;
  itemModelFormat: ItemModelFormat;
  packMetaFormatStyle: PackMetaFormatStyle;
  /** Notes of the adapter that supplied the nearest capability switch. */
  adapterNotes?: string;
}

function adaptersFor(versions: VersionData): VersionAdapter[] {
  return mergeVersionAdapters(BUILTIN_VERSION_ADAPTERS, versions.javaAdapters ?? []);
}

function capabilityValue(value: JavaVersionEntry | VersionAdapter, key: CapabilityKey): string | undefined {
  const raw = (value as unknown as Record<string, unknown>)[key];
  return typeof raw === 'string' ? raw : undefined;
}

function asPackMetaSchema(value: string | undefined): PackMetaSchema | undefined {
  return value === 'legacy' || value === 'min_max' ? value : undefined;
}

function asItemModelFormat(value: string | undefined): ItemModelFormat | undefined {
  return value === 'legacy' || value === 'items' ? value : undefined;
}

function asFormatStyle(value: string | undefined): PackMetaFormatStyle | undefined {
  return value === 'number' || value === 'pair' ? value : undefined;
}

/**
 * Every explicit capability declaration (version entries + adapters), in
 * ascending version order. Duplicated versions keep both sources; the caller
 * prefers the JavaVersionEntry when they are equally applicable.
 */
function capabilityCandidates(versions: VersionData, key: CapabilityKey): CapabilityCandidate[] {
  const candidates: CapabilityCandidate[] = [];
  for (const entry of versions.java) {
    const value = capabilityValue(entry, key);
    if (value) candidates.push({ version: entry.id, order: entry.order, value, priority: 1 });
  }
  for (const adapter of adaptersFor(versions)) {
    const value = capabilityValue(adapter, key);
    if (!value) continue;
    const order = versionOrder(versions, adapter.version);
    if (order === null) continue;
    candidates.push({ version: adapter.version, order, value, priority: 0 });
  }
  return candidates;
}

/**
 * Newest explicit declaration that applies to `versionId`.
 *
 * Applicability requires both the numeric version id and the table order to be
 * at or below the target, so an unknown future rule cannot leak backwards and a
 * future target still inherits the newest known rule.
 */
function resolveExplicitCapability(versions: VersionData, versionId: string, key: CapabilityKey): string | undefined {
  const exactEntry = versions.java.find((entry) => entry.id === versionId);
  if (exactEntry) {
    const value = capabilityValue(exactEntry, key);
    if (value) return value;
  }
  const exactAdapter = adaptersFor(versions).find((adapter) => adapter.version === versionId);
  if (exactAdapter) {
    const value = capabilityValue(exactAdapter, key);
    if (value) return value;
  }

  const targetOrder = versionOrder(versions, versionId);
  const applicable = capabilityCandidates(versions, key).filter((candidate) => {
    if (compareVersionIds(candidate.version, versionId) > 0) return false;
    if (targetOrder !== null && candidate.order > targetOrder) return false;
    return true;
  });
  if (applicable.length === 0) return undefined;
  applicable.sort((a, b) => a.order - b.order || compareVersionIds(a.version, b.version) || a.priority - b.priority);
  return applicable[applicable.length - 1]?.value;
}

/**
 * Conservative fallback when no explicit rule is available: compare the target
 * with the release that introduced the capability. Unknown versions newer than
 * the whole table inherit the modern format.
 */
function thresholdCapability(
  versions: VersionData,
  versionId: string,
  since: string,
  modernValue: string,
  legacyValue: string,
): string {
  const targetOrder = versionOrder(versions, versionId);
  const sinceOrder = versionOrder(versions, since);
  if (targetOrder !== null && sinceOrder !== null) {
    // When the switch release itself is missing from the table, both ids may
    // collapse onto the same approximated order; fall back to the numeric id.
    if (versions.java.some((entry) => entry.id === since)) {
      return targetOrder >= sinceOrder ? modernValue : legacyValue;
    }
    return compareVersionIds(versionId, since) >= 0 ? modernValue : legacyValue;
  }
  if (isNewerThanKnownVersions(versions, versionId)) return modernValue;
  return compareVersionIds(versionId, since) >= 0 ? modernValue : legacyValue;
}

/** `min_max` for 1.21.9+ (and newer unknown releases), `legacy` otherwise. */
export function resolvePackMetaSchema(versions: VersionData, versionId: string): PackMetaSchema {
  const explicit = asPackMetaSchema(resolveExplicitCapability(versions, versionId, 'packMetaSchema'));
  if (explicit) return explicit;
  return thresholdCapability(versions, versionId, MIN_MAX_PACK_META_SINCE, 'min_max', 'legacy') as PackMetaSchema;
}

/** `items` for 1.21.4+ (and newer unknown releases), `legacy` otherwise. */
export function resolveItemModelFormat(versions: VersionData, versionId: string): ItemModelFormat {
  const explicit = asItemModelFormat(resolveExplicitCapability(versions, versionId, 'itemModelFormat'));
  if (explicit) return explicit;
  return thresholdCapability(versions, versionId, ITEM_MODEL_FORMAT_SINCE, 'items', 'legacy') as ItemModelFormat;
}

/** Serialized shape of min_format/max_format; defaults to plain integers. */
export function resolvePackMetaFormatStyle(versions: VersionData, versionId: string): PackMetaFormatStyle {
  const explicit = asFormatStyle(resolveExplicitCapability(versions, versionId, 'packMetaFormatStyle'));
  return explicit ?? 'number';
}

/** Notes of the newest applicable adapter (falls back to the exact entry note). */
export function resolveAdapterNotes(versions: VersionData, versionId: string): string | undefined {
  const exactEntry = versions.java.find((entry) => entry.id === versionId);
  if (exactEntry?.adapterNotes) return exactEntry.adapterNotes;
  const targetOrder = versionOrder(versions, versionId);
  const applicable = adaptersFor(versions)
    .filter((adapter) => typeof adapter.notes === 'string' && adapter.notes.length > 0)
    .filter((adapter) => {
      if (compareVersionIds(adapter.version, versionId) > 0) return false;
      if (targetOrder === null) return true;
      const order = versionOrder(versions, adapter.version);
      return order !== null && order <= targetOrder;
    })
    .sort((a, b) => compareVersionIds(a.version, b.version));
  return applicable[applicable.length - 1]?.notes;
}

/** All resolved capabilities for one target (used by the export engine). */
export function resolveVersionCapabilities(versions: VersionData, versionId: string): ResolvedVersionCapabilities {
  const notes = resolveAdapterNotes(versions, versionId);
  return {
    packMetaSchema: resolvePackMetaSchema(versions, versionId),
    itemModelFormat: resolveItemModelFormat(versions, versionId),
    packMetaFormatStyle: resolvePackMetaFormatStyle(versions, versionId),
    ...(notes ? { adapterNotes: notes } : {}),
  };
}
