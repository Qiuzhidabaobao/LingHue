import type { BedrockVersionEntry, JavaVersionEntry, PathTransform, VersionData } from '@shared/types';
import { BUILTIN_VERSION_ADAPTERS } from './versionAdapters';

// Built-in offline version table (§4.2). The online update merges newer entries
// on top of this data, so shipping a stale table never blocks new MC versions.
// Format capability switches (1.21.4 items/, 1.21.9 min_format) live in
// `versionAdapters.ts` and are merged into `javaAdapters` below.
//
// Java `pack_format` source: Minecraft Wiki "Pack format" (resource pack column).
// Only release versions are listed; snapshots are intentionally omitted because
// the online updater (misode/mcmeta) supplies them at runtime.
//
// Bedrock `version` / `min_engine_version` follow the values used by vanilla
// resource packs for the matching release.

interface RawJava {
  id: string;
  packFormat: number;
  packFormatMinor?: number;
  langFormat?: 'legacy' | 'json';
}

const JAVA_RAW: RawJava[] = [
  // 1.8.x — pack_format 1
  { id: '1.8', packFormat: 1 },
  { id: '1.8.1', packFormat: 1 },
  { id: '1.8.2', packFormat: 1 },
  { id: '1.8.3', packFormat: 1 },
  { id: '1.8.4', packFormat: 1 },
  { id: '1.8.5', packFormat: 1 },
  { id: '1.8.6', packFormat: 1 },
  { id: '1.8.7', packFormat: 1 },
  { id: '1.8.8', packFormat: 1 },
  { id: '1.8.9', packFormat: 1 },
  // 1.9.x / 1.10.x — pack_format 2
  { id: '1.9', packFormat: 2 },
  { id: '1.9.1', packFormat: 2 },
  { id: '1.9.2', packFormat: 2 },
  { id: '1.9.3', packFormat: 2 },
  { id: '1.9.4', packFormat: 2 },
  { id: '1.10', packFormat: 2 },
  { id: '1.10.1', packFormat: 2 },
  { id: '1.10.2', packFormat: 2 },
  // 1.11.x / 1.12.x — pack_format 3, legacy .lang
  { id: '1.11', packFormat: 3 },
  { id: '1.11.1', packFormat: 3 },
  { id: '1.11.2', packFormat: 3 },
  { id: '1.12', packFormat: 3 },
  { id: '1.12.1', packFormat: 3 },
  { id: '1.12.2', packFormat: 3 },
  // 1.13+ — pack_format 4, JSON language files
  { id: '1.13', packFormat: 4, langFormat: 'json' },
  { id: '1.13.1', packFormat: 4 },
  { id: '1.13.2', packFormat: 4 },
  { id: '1.14', packFormat: 4 },
  { id: '1.14.1', packFormat: 4 },
  { id: '1.14.2', packFormat: 4 },
  { id: '1.14.3', packFormat: 4 },
  { id: '1.14.4', packFormat: 4 },
  { id: '1.15', packFormat: 5 },
  { id: '1.15.1', packFormat: 5 },
  { id: '1.15.2', packFormat: 5 },
  { id: '1.16', packFormat: 5 },
  { id: '1.16.1', packFormat: 5 },
  { id: '1.16.2', packFormat: 6 },
  { id: '1.16.3', packFormat: 6 },
  { id: '1.16.4', packFormat: 6 },
  { id: '1.16.5', packFormat: 6 },
  { id: '1.17', packFormat: 7 },
  { id: '1.17.1', packFormat: 7 },
  { id: '1.18', packFormat: 8 },
  { id: '1.18.1', packFormat: 8 },
  { id: '1.18.2', packFormat: 8 },
  { id: '1.19', packFormat: 9 },
  { id: '1.19.1', packFormat: 9 },
  { id: '1.19.2', packFormat: 9 },
  { id: '1.19.3', packFormat: 12 },
  { id: '1.19.4', packFormat: 13 },
  { id: '1.20', packFormat: 15 },
  { id: '1.20.1', packFormat: 15 },
  { id: '1.20.2', packFormat: 18 },
  { id: '1.20.3', packFormat: 22 },
  { id: '1.20.4', packFormat: 22 },
  { id: '1.20.5', packFormat: 32 },
  { id: '1.20.6', packFormat: 32 },
  { id: '1.21', packFormat: 34 },
  { id: '1.21.1', packFormat: 34 },
  { id: '1.21.2', packFormat: 42 },
  { id: '1.21.3', packFormat: 42 },
  { id: '1.21.4', packFormat: 46 },
  { id: '1.21.5', packFormat: 55 },
  { id: '1.21.6', packFormat: 63 },
  { id: '1.21.7', packFormat: 64 },
  { id: '1.21.8', packFormat: 64 },
  { id: '1.21.9', packFormat: 69 },
  { id: '1.21.10', packFormat: 69 },
  { id: '1.21.11', packFormat: 75 },
  // 2026 年 Mojang 改用 `26.x` 版本号；以下数据来自 misode/mcmeta releases。
  { id: '26.1', packFormat: 84 },
  { id: '26.1.1', packFormat: 84 },
  { id: '26.1.2', packFormat: 84 },
  { id: '26.2', packFormat: 88 },
  { id: '26.3', packFormat: 97, packFormatMinor: 1 },
];

const BEDROCK_RAW: Array<{ id: string; version: [number, number, number]; minEngine: [number, number, number] }> = [
  { id: '1.16.0', version: [1, 16, 0], minEngine: [1, 16, 0] },
  { id: '1.16.100', version: [1, 16, 100], minEngine: [1, 16, 100] },
  { id: '1.16.200', version: [1, 16, 200], minEngine: [1, 16, 200] },
  { id: '1.16.201', version: [1, 16, 201], minEngine: [1, 16, 201] },
  { id: '1.17.0', version: [1, 17, 0], minEngine: [1, 17, 0] },
  { id: '1.17.10', version: [1, 17, 10], minEngine: [1, 17, 10] },
  { id: '1.17.30', version: [1, 17, 30], minEngine: [1, 17, 30] },
  { id: '1.17.40', version: [1, 17, 40], minEngine: [1, 17, 40] },
  { id: '1.18.0', version: [1, 18, 0], minEngine: [1, 18, 0] },
  { id: '1.18.10', version: [1, 18, 10], minEngine: [1, 18, 10] },
  { id: '1.18.30', version: [1, 18, 30], minEngine: [1, 18, 30] },
  { id: '1.19.0', version: [1, 19, 0], minEngine: [1, 19, 0] },
  { id: '1.19.10', version: [1, 19, 10], minEngine: [1, 19, 10] },
  { id: '1.19.20', version: [1, 19, 20], minEngine: [1, 19, 20] },
  { id: '1.19.30', version: [1, 19, 30], minEngine: [1, 19, 30] },
  { id: '1.19.40', version: [1, 19, 40], minEngine: [1, 19, 40] },
  { id: '1.19.50', version: [1, 19, 50], minEngine: [1, 19, 50] },
  { id: '1.19.60', version: [1, 19, 60], minEngine: [1, 19, 60] },
  { id: '1.19.63', version: [1, 19, 63], minEngine: [1, 19, 63] },
  { id: '1.19.70', version: [1, 19, 70], minEngine: [1, 19, 70] },
  { id: '1.19.80', version: [1, 19, 80], minEngine: [1, 19, 80] },
  { id: '1.20.0', version: [1, 20, 0], minEngine: [1, 20, 0] },
  { id: '1.20.10', version: [1, 20, 10], minEngine: [1, 20, 10] },
  { id: '1.20.15', version: [1, 20, 15], minEngine: [1, 20, 15] },
  { id: '1.20.30', version: [1, 20, 30], minEngine: [1, 20, 30] },
  { id: '1.20.40', version: [1, 20, 40], minEngine: [1, 20, 40] },
  { id: '1.20.50', version: [1, 20, 50], minEngine: [1, 20, 50] },
  { id: '1.20.60', version: [1, 20, 60], minEngine: [1, 20, 60] },
  { id: '1.20.70', version: [1, 20, 70], minEngine: [1, 20, 70] },
  { id: '1.20.80', version: [1, 20, 80], minEngine: [1, 20, 80] },
  { id: '1.21.0', version: [1, 21, 0], minEngine: [1, 21, 0] },
  { id: '1.21.20', version: [1, 21, 20], minEngine: [1, 21, 20] },
  { id: '1.21.30', version: [1, 21, 30], minEngine: [1, 21, 30] },
  { id: '1.21.40', version: [1, 21, 40], minEngine: [1, 21, 40] },
  { id: '1.21.50', version: [1, 21, 50], minEngine: [1, 21, 50] },
  { id: '1.21.60', version: [1, 21, 60], minEngine: [1, 21, 60] },
  { id: '1.21.70', version: [1, 21, 70], minEngine: [1, 21, 70] },
  { id: '1.21.80', version: [1, 21, 80], minEngine: [1, 21, 80] },
  { id: '1.21.90', version: [1, 21, 90], minEngine: [1, 21, 90] },
  { id: '1.21.120', version: [1, 21, 120], minEngine: [1, 21, 120] },
];

const JAVA_ORDER = new Map<string, number>(JAVA_RAW.map((v, i) => [v.id, i + 1]));
const FLATTENING_ORDER = JAVA_ORDER.get('1.13') ?? Number.MAX_SAFE_INTEGER;

export const BUILTIN_JAVA_VERSIONS: JavaVersionEntry[] = JAVA_RAW.map((v, index) => ({
  id: v.id,
  label: v.id,
  packFormat: v.packFormat,
  ...(v.packFormatMinor !== undefined ? { packFormatMinor: v.packFormatMinor } : {}),
  langFormat: v.langFormat ?? (JAVA_ORDER.get(v.id)! >= FLATTENING_ORDER ? 'json' : 'legacy'),
  order: index + 1,
}));

export const BUILTIN_BEDROCK_VERSIONS: BedrockVersionEntry[] = BEDROCK_RAW.map((v, index) => ({
  id: v.id,
  label: v.id,
  version: v.version,
  minEngineVersion: v.minEngine,
  order: index + 1,
}));

/**
 * Path renames applied when exporting the canonical (1.13+) source layout to an
 * older target. Each transform lists the newest version it applies to.
 *
 * `transformJavaPath` applies matching transforms from newest to oldest so a
 * file can travel through several rename eras (e.g. 1.21 → 1.12.2).
 *
 * Data source: Minecraft Wiki pages for the Java Edition 1.13 flattening and the
 * 1.17 Grass Path → Dirt Path rename. Only file names that exist in vanilla in
 * both layouts are listed; uncertain/one-off names are deliberately omitted.
 */
export const BUILTIN_PATH_TRANSFORMS: PathTransform[] = [
  {
    id: 'pre-1.17-dirt-path',
    description: '1.17 草径改为土径：dirt_path_* ↔ 1.16.5 及更早的 grass_path_*',
    maxVersion: '1.16.5',
    replacements: [
      {
        type: 'exact',
        from: 'assets/minecraft/textures/block/dirt_path_top.png',
        to: 'assets/minecraft/textures/block/grass_path_top.png',
      },
      {
        type: 'exact',
        from: 'assets/minecraft/textures/block/dirt_path_side.png',
        to: 'assets/minecraft/textures/block/grass_path_side.png',
      },
    ],
  },
  {
    id: 'pre-1.13-flattening',
    description: '1.13 扁平化：block/item 目录与常见方块/物品贴图改名',
    maxVersion: '1.12.2',
    replacements: [
      { type: 'prefix', from: 'assets/minecraft/textures/block/', to: 'assets/minecraft/textures/blocks/' },
      { type: 'prefix', from: 'assets/minecraft/textures/item/', to: 'assets/minecraft/textures/items/' },
      {
        type: 'exact',
        from: 'assets/minecraft/textures/blocks/grass_block_top.png',
        to: 'assets/minecraft/textures/blocks/grass_top.png',
      },
      {
        type: 'exact',
        from: 'assets/minecraft/textures/blocks/grass_block_side.png',
        to: 'assets/minecraft/textures/blocks/grass_side.png',
      },
      {
        type: 'exact',
        from: 'assets/minecraft/textures/blocks/grass_block_side_overlay.png',
        to: 'assets/minecraft/textures/blocks/grass_side_overlay.png',
      },
      {
        type: 'exact',
        from: 'assets/minecraft/textures/blocks/grass_block_snow.png',
        to: 'assets/minecraft/textures/blocks/grass_side_snowed.png',
      },
      {
        type: 'exact',
        from: 'assets/minecraft/textures/items/filled_map.png',
        to: 'assets/minecraft/textures/items/map.png',
      },
    ],
  },
];

export const BUILTIN_VERSION_DATA: VersionData = {
  formatVersion: 1,
  updatedAt: '2026-12-05T00:00:00.000Z',
  source: 'builtin',
  java: BUILTIN_JAVA_VERSIONS,
  bedrock: BUILTIN_BEDROCK_VERSIONS,
  pathTransforms: BUILTIN_PATH_TRANSFORMS,
  javaAdapters: BUILTIN_VERSION_ADAPTERS,
};
