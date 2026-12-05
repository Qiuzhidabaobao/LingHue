// Built-in, data-driven version capabilities.
//
// Mojang changes the resource-pack format from time to time (1.21.4 split item
// models into `items/`, 1.21.9 replaced `pack_format` with `min_format` /
// `max_format`, …). Instead of hard-coding those switches in the export engine,
// every switch is described here as a `VersionAdapter`. The online
// `version-adapters.json` source is merged on top of this list, so future
// format changes can be supported without shipping a new LingHue build.
//
// This module is pure data (no fs / DOM / Electron). Only plain JSON-shaped
// values are consumed, never executable code.

import type { ItemModelFormat, PackMetaFormatStyle, PackMetaSchema, VersionAdapter } from '@shared/types';
import { compareVersionIds } from '@shared/export/versionOrder';

/**
 * Known Mojang capability switches, oldest → newest.
 *
 * Add an entry when a release changes how the exporter must write the pack;
 * `resolvePackMetaSchema` / `resolveItemModelFormat` automatically inherit the
 * newest applicable entry for unknown future versions.
 */
export const BUILTIN_VERSION_ADAPTERS: VersionAdapter[] = [
  {
    version: '1.21.4',
    itemModelFormat: 'items',
    notes:
      '1.21.4 起物品模型拆分为 assets/<命名空间>/items/<id>.json（物品使用哪个模型）与 models/item/<id>.json（模型本体）。',
  },
  {
    version: '1.21.9',
    packMetaSchema: 'min_max',
    notes:
      '1.21.9 起 pack.mcmeta 使用 min_format / max_format（整数或 [major, minor]），不再使用 pack_format / supported_formats。',
  },
];

/** Returns true when `value` looks like a usable adapter rule. */
export function isVersionAdapter(value: unknown): value is VersionAdapter {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return typeof record.version === 'string' && record.version.trim().length > 0;
}

function optionalSchema(value: unknown): PackMetaSchema | undefined {
  return value === 'legacy' || value === 'min_max' ? value : undefined;
}

function optionalItemFormat(value: unknown): ItemModelFormat | undefined {
  return value === 'legacy' || value === 'items' ? value : undefined;
}

function optionalFormatStyle(value: unknown): PackMetaFormatStyle | undefined {
  return value === 'number' || value === 'pair' ? value : undefined;
}

/**
 * Parses a plain-JSON adapter payload. Accepts a bare array, our own
 * `{ javaAdapters: [...] }` / `{ adapters: [...] }` shape. Unknown/invalid
 * fields are dropped instead of throwing so a partially new remote file keeps
 * working.
 */
export function parseVersionAdapterList(raw: unknown): VersionAdapter[] | null {
  if (!raw) return null;
  let list: unknown;
  if (Array.isArray(raw)) {
    list = raw;
  } else if (typeof raw === 'object') {
    const record = raw as Record<string, unknown>;
    list = Array.isArray(record.javaAdapters) ? record.javaAdapters : record.adapters;
  }
  if (!Array.isArray(list)) return null;

  const adapters: VersionAdapter[] = [];
  for (const item of list) {
    if (!isVersionAdapter(item)) continue;
    const record = item as unknown as Record<string, unknown>;
    const adapter: VersionAdapter = { version: item.version.trim() };
    const schema = optionalSchema(record.packMetaSchema);
    if (schema) adapter.packMetaSchema = schema;
    const itemFormat = optionalItemFormat(record.itemModelFormat);
    if (itemFormat) adapter.itemModelFormat = itemFormat;
    const style = optionalFormatStyle(record.packMetaFormatStyle);
    if (style) adapter.packMetaFormatStyle = style;
    const notes = typeof record.notes === 'string' ? record.notes : record.adapterNotes;
    if (typeof notes === 'string' && notes.trim()) adapter.notes = notes.trim();
    if (adapter.packMetaSchema || adapter.itemModelFormat || adapter.packMetaFormatStyle || adapter.notes) {
      adapters.push(adapter);
    }
  }
  return adapters;
}

/**
 * Merges adapter lists by version id (later entries win field-by-field) and
 * keeps them ordered oldest → newest.
 */
export function mergeVersionAdapters(
  base: VersionAdapter[] | undefined,
  extra: VersionAdapter[] | undefined,
): VersionAdapter[] {
  const byVersion = new Map<string, VersionAdapter>();
  for (const adapter of base ?? []) byVersion.set(adapter.version, { ...adapter });
  for (const adapter of extra ?? []) {
    byVersion.set(adapter.version, { ...byVersion.get(adapter.version), ...adapter });
  }
  return [...byVersion.values()].sort((a, b) => compareVersionIds(a.version, b.version));
}
