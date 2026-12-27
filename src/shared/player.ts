// Player-mode resource pack workspace: pure shared types and helpers.
//
// This module must stay free of Node.js, Electron and DOM imports so the main
// process, preload typings and renderer can share the same behaviour.

import { atlasCategories, atlasIndex, atlasName } from './atlas';
import type { AtlasEntry } from './atlas';
import { isPlayerItemDomainPath } from './playerBlocks';
import type { PlayerBlockAnalysis } from './playerBlocks';
import { compareVersionIds } from '@shared/export/versionOrder';
import { normalizeFormatRange, toFormatVersion, writeCompatibility } from './packmeta';
import type { PackMeta } from './packmeta';
import type { FileEntry, ISODate, JavaVersionEntry } from './types';

export const PLAYER_PACK_NAME_SEPARATOR = '+';
export const MAX_PLAYER_PACK_NAME_LENGTH = 200;

export type PlayerPackSourceKind = 'folder' | 'archive';

export type PlayerPackFile = FileEntry;

export interface PlayerPackInfo {
  id: string;
  name: string;
  description: string;
  sourcePath: string;
  sourceName: string;
  sourceKind: PlayerPackSourceKind;
  importedAt: ISODate;
  fileCount: number;
  bytes: number;
  declaredFormats: number[];
}

export interface PlayerWorkspaceState {
  workspacePath: string;
  packs: PlayerPackInfo[];
  selections: Record<string, string>;
  /** Additional selected pack versions beyond the primary source, awaiting duplicate resolution. */
  duplicateSelections?: Record<string, string[]>;
  mixedPackIds: string[];
  mixedPackNames: string[];
  defaultPackName: string;
  selectedFileCount: number;
}

export interface PlayerImportRequest {
  sourcePaths: string[];
}

export interface PlayerImportProgress {
  sourcePath: string;
  /** Display name of the pack derived from the source file/folder name, e.g. '红石工坊'. */
  sourceName: string;
  /** 0-based index of the pack within this import batch. */
  index: number;
  total: number;
  /** Overall batch completion 0..100, monotonically advancing except when a new source starts. */
  percent: number;
  /** User-facing description, e.g. '正在解析 红石工坊 材质包'. */
  message: string;
}

export interface PlayerImportFailure {
  sourcePath: string;
  message: string;
}

export interface PlayerImportResult {
  state: PlayerWorkspaceState;
  imported: PlayerPackInfo[];
  failures: PlayerImportFailure[];
}

export type PlayerCatalogFileKind = 'texture' | 'model' | 'blockstate' | 'item' | 'other';

export interface PlayerCatalogFile {
  path: string;
  size: number;
  hash: string;
  label: string;
  search: string;
  id: string;
  group: string;
  category: string;
  display: boolean;
  kind: PlayerCatalogFileKind;
}

export interface PlayerCatalogCandidate {
  packId: string;
  packName: string;
  files: PlayerCatalogFile[];
  coverPath: string | null;
}

export interface PlayerCatalogGroup {
  group: string;
  id: string;
  label: string;
  category: string;
  candidates: PlayerCatalogCandidate[];
  selectedPackId: string | null;
  /** All selected versions (primary first); more than one means an unresolved duplicate conflict. */
  selectedPackIds?: string[];
  /** `block` for block groups, `entity` for entity groups with models; flat groups leave this unset. */
  kind?: 'block' | 'entity' | 'flat';
}

export interface PlayerCatalog {
  groups: PlayerCatalogGroup[];
  totalFiles: number;
  selectedGroupCount: number;
  selectedFileCount: number;
  /** Selected groups with more than one selected pack version awaiting resolution. */
  duplicateGroupCount?: number;
}

export interface PlayerCatalogPackInput {
  info: Pick<PlayerPackInfo, 'id' | 'name'>;
  files: readonly PlayerPackFile[];
}

export interface PlayerExportDefaults {
  packName: string;
  versions: string[];
  availableVersions: JavaVersionEntry[];
  contributingPackIds: string[];
  contributingPackNames: string[];
  canExport: boolean;
  reason?: string;
}

/** All selected pack versions for a catalog group, primary first. */
export function selectedPackIdsOf(group: PlayerCatalogGroup): string[] {
  if (Array.isArray(group.selectedPackIds)) {
    const ids: string[] = [];
    for (const id of group.selectedPackIds) {
      if (typeof id === 'string' && id.length > 0 && !ids.includes(id)) ids.push(id);
    }
    return ids;
  }
  return typeof group.selectedPackId === 'string' && group.selectedPackId.length > 0
    ? [group.selectedPackId]
    : [];
}

/** True when the player has selected two or more versions of the same content. */
export function hasDuplicateSelection(group: PlayerCatalogGroup): boolean {
  return selectedPackIdsOf(group).length > 1;
}

export interface PlayerExportRequest {
  name?: string;
  versions: string[];
  outputDir?: string;
}

export interface PlayerExportPlanFile {
  path: string;
  packId: string;
  packName: string;
  /** Catalog group whose related-file closure contributed this file. */
  group: string;
}

export interface PlayerExportPlanItem {
  group: string;
  label: string;
  packId: string;
  packName: string;
  /** Files attributed to this item in the export plan (shared files count once). */
  fileCount: number;
}

export interface PlayerExportPlan {
  defaultPackName: string;
  contributingPacks: PlayerPackInfo[];
  files: PlayerExportPlanFile[];
  items: PlayerExportPlanItem[];
}

export type PlayerExportPhase = 'preparing' | 'reading' | 'packing' | 'writing' | 'done' | 'canceled';

export interface PlayerExportProgress {
  phase: PlayerExportPhase;
  message: string;
  completed: number;
  total: number;
  percent: number;
  /** Present once the file plan is ready; later events omit it. */
  items?: PlayerExportPlanItem[];
  /** Group key of the file currently being processed. */
  currentGroup?: string;
  /** Pack-relative path of the file currently being processed. */
  currentPath?: string;
  zipFileName?: string;
  outputPath?: string;
}

export interface PlayerExportPackSummary {
  packId: string;
  packName: string;
  fileCount: number;
}

export interface PlayerExportResult {
  packName: string;
  zipFileName: string;
  outputPath: string;
  versions: string[];
  packMeta: PackMeta;
  fileCount: number;
  bytes: number;
  packs: PlayerExportPackSummary[];
}

// ---------------------------------------------------------------------------
// Pack naming
// ---------------------------------------------------------------------------

const ILLEGAL_NAME_CHARACTERS = /[<>":\/\\|?*\u0000-\u001f\u007f]/;
const RESERVED_DEVICE_BASENAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

function comparePlainStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * Cleans a user-supplied pack name. The result is used both as the
 * `pack.mcmeta` description and as the zip file basename, so it must be a
 * legal Windows file name and must not keep a `.zip` suffix.
 */
export function normalizePlayerPackName(value: unknown): string {
  if (typeof value !== 'string') throw new Error('材质包名称必须是字符串');
  let name = value.trim();
  name = name.replace(/\.zip$/i, '');
  name = name.trimEnd();
  if (name.length === 0) throw new Error('材质包名称不能为空');
  if (name.length > MAX_PLAYER_PACK_NAME_LENGTH) {
    throw new Error(`材质包名称不能超过 ${MAX_PLAYER_PACK_NAME_LENGTH} 个字符`);
  }
  if (ILLEGAL_NAME_CHARACTERS.test(name)) {
    throw new Error('材质包名称不能包含 < > : " / \\ | ? * 或控制字符');
  }
  if (name.endsWith('.') || name.endsWith(' ')) throw new Error('材质包名称不能以句点或空格结尾');
  if (name === '.' || name === '..') throw new Error('材质包名称不能是 "." 或 ".."');
  const basename = name.slice(name.lastIndexOf('/') + 1);
  const deviceName = basename.split('.')[0] ?? '';
  if (RESERVED_DEVICE_BASENAME.test(deviceName)) {
    throw new Error('材质包名称不能使用 Windows 保留设备名');
  }
  return name;
}

export function playerZipFileName(value: string): string {
  return `${normalizePlayerPackName(value)}.zip`;
}

export function joinPlayerPackNames(names: readonly string[]): string {
  return names
    .map((name) => name.trim())
    .filter((name) => name.length > 0)
    .join(PLAYER_PACK_NAME_SEPARATOR);
}

// ---------------------------------------------------------------------------
// pack.mcmeta compatibility
// ---------------------------------------------------------------------------

function positiveIntegerFormat(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value) || value <= 0) return null;
  return value;
}

/** Format versions a source pack declares in its `pack.mcmeta`, ascending and unique. */
export function playerPackMetaFormats(meta: PackMeta | null | undefined): number[] {
  const formats = new Set<number>();
  const add = (value: unknown): void => {
    const format = positiveIntegerFormat(value);
    if (format !== null) formats.add(format);
  };
  const pack = meta?.pack;
  if (pack) {
    add(pack.pack_format);
    const supported = normalizeFormatRange(pack.supported_formats);
    if (supported) {
      add(supported.min);
      add(supported.max);
    }
    add(toFormatVersion(pack.min_format));
    add(toFormatVersion(pack.max_format));
  }
  return [...formats].sort((a, b) => a - b);
}

function isBetterMatchingVersion(candidate: JavaVersionEntry, current: JavaVersionEntry): boolean {
  if (candidate.order !== current.order) return candidate.order > current.order;
  return compareVersionIds(candidate.id, current.id) > 0;
}

/**
 * Default target versions for a player pack: one per declared format (the
 * newest version carrying that format), or the newest known version when no
 * declared format matches. Sorted ascending by `order`.
 */
export function defaultPlayerCompatibleVersionIds(
  declaredFormats: Iterable<number>,
  allVersions: readonly JavaVersionEntry[],
): string[] {
  if (allVersions.length === 0) return [];
  const formats = new Set<number>();
  for (const format of declaredFormats) {
    if (typeof format === 'number' && Number.isFinite(format) && format > 0) formats.add(format);
  }
  const chosen: JavaVersionEntry[] = [];
  for (const format of formats) {
    let best: JavaVersionEntry | null = null;
    for (const version of allVersions) {
      if (version.packFormat !== format) continue;
      if (best === null || isBetterMatchingVersion(version, best)) best = version;
    }
    if (best !== null) chosen.push(best);
  }
  if (chosen.length === 0) {
    let best = allVersions[0];
    for (const version of allVersions) {
      if (isBetterMatchingVersion(version, best)) best = version;
    }
    chosen.push(best);
  }
  chosen.sort((a, b) => a.order - b.order || compareVersionIds(a.id, b.id));
  return chosen.map((version) => version.id);
}

/**
 * Builds the `pack.mcmeta` written by a player-mode export: description plus
 * the compatibility range covering every selected version. No LingHue
 * `version` / `game_version` metadata and no overlays.
 */
export function buildPlayerPackMeta(
  packName: string,
  selectedVersions: readonly JavaVersionEntry[],
): PackMeta {
  const name = normalizePlayerPackName(packName);
  if (selectedVersions.length === 0) throw new Error('至少需要选择一个目标版本');
  const formats: number[] = [];
  for (const version of selectedVersions) {
    const format = version?.packFormat;
    if (typeof format === 'number' && Number.isFinite(format)) formats.push(format);
  }
  if (formats.length === 0) throw new Error('所选版本缺少有效的 pack_format');
  const low = Math.min(...formats);
  const high = Math.max(...formats);
  const base: PackMeta = { pack: { description: name } };
  const meta = writeCompatibility(base, low, high, []);
  delete meta.pack.version;
  delete meta.pack.game_version;
  return meta;
}

// ---------------------------------------------------------------------------
// Catalog
// ---------------------------------------------------------------------------

function playerCatalogFileKind(filePath: string): PlayerCatalogFileKind {
  if (/^.+\.png$/i.test(filePath)) return 'texture';
  if (/\/models\//i.test(filePath)) return 'model';
  if (/\/blockstates\//i.test(filePath)) return 'blockstate';
  if (/\/items\//i.test(filePath)) return 'item';
  return 'other';
}

function toPlayerCatalogFile(
  entry: AtlasEntry,
  override?: { group: string; id: string },
): PlayerCatalogFile {
  const kind = playerCatalogFileKind(entry.path);
  return {
    path: entry.path,
    size: entry.size,
    hash: entry.hash,
    label: entry.label,
    search: entry.search,
    id: override ? override.id : entry.id,
    group: override ? override.group : entry.group,
    category: entry.category,
    display: kind !== 'other',
    kind,
  };
}

function comparePlayerCatalogFiles(a: PlayerCatalogFile, b: PlayerCatalogFile): number {
  if (a.display !== b.display) return a.display ? -1 : 1;
  const aPng = a.kind === 'texture';
  const bPng = b.kind === 'texture';
  if (aPng !== bPng) return aPng ? -1 : 1;
  return comparePlainStrings(a.path, b.path);
}

function isPreferredBlockCover(filePath: string, blockId: string): boolean {
  const name = atlasName(filePath);
  return name === blockId || name.startsWith(`${blockId}_`) || name.replace(/\d+$/, '') === blockId;
}

/**
 * Indexes every imported pack and merges their files into group candidates.
 *
 * When a block analysis is supplied, files consumed by real block groups are
 * removed from the flat atlas index. Item models/textures stay flat and visible
 * even when a block uses them, so item groups never disappear. Candidate files
 * keep all files of the group, while only groups containing at least one
 * displayable file are shown.
 */
export function buildPlayerCatalog(
  packs: readonly PlayerCatalogPackInput[],
  selections: Readonly<Record<string, string>>,
  analysis?: PlayerBlockAnalysis | null,
  duplicateSelections: Readonly<Record<string, readonly string[]>> = {},
): PlayerCatalog {
  type BlockDraft = PlayerBlockAnalysis['groups'][number];
  const flatCandidatesByGroup = new Map<string, PlayerCatalogCandidate[]>();
  const blockCandidatesByGroup = new Map<string, PlayerCatalogCandidate[]>();
  const draftsByGroup = new Map<string, BlockDraft>();
  const blockPathsByPack = new Map<string, Map<string, readonly string[]>>();
  if (analysis) {
    for (const draft of analysis.groups) {
      draftsByGroup.set(draft.group, draft);
      for (const packDraft of draft.packs) {
        let pathsByGroup = blockPathsByPack.get(packDraft.packId);
        if (!pathsByGroup) {
          pathsByGroup = new Map<string, readonly string[]>();
          blockPathsByPack.set(packDraft.packId, pathsByGroup);
        }
        pathsByGroup.set(draft.group, packDraft.files);
      }
    }
  }

  const addCandidate = (
    map: Map<string, PlayerCatalogCandidate[]>,
    group: string,
    candidate: PlayerCatalogCandidate,
  ): void => {
    const list = map.get(group);
    if (list) list.push(candidate);
    else map.set(group, [candidate]);
  };

  let totalFiles = 0;
  for (const pack of packs) {
    totalFiles += pack.files.length;
    const index = atlasIndex([...pack.files], [], {});
    const blockPaths = blockPathsByPack.get(pack.info.id);
    const consumedByBlocks = new Set<string>();
    if (blockPaths) {
      for (const paths of blockPaths.values()) {
        for (const filePath of paths) {
          if (!isPlayerItemDomainPath(filePath)) consumedByBlocks.add(filePath);
        }
      }
      for (const [group, paths] of blockPaths) {
        const draft = draftsByGroup.get(group);
        if (!draft) continue;
        const draftId = draft.id ?? `${draft.namespace}:${draft.blockId}`;
        const files: PlayerCatalogFile[] = [];
        const seen = new Set<string>();
        for (const filePath of paths) {
          if (seen.has(filePath)) continue;
          seen.add(filePath);
          const entry = index.get(filePath);
          if (!entry) continue;
          files.push(
            toPlayerCatalogFile(entry, { group, id: draftId }),
          );
        }
        if (files.length === 0) continue;
        files.sort(comparePlayerCatalogFiles);
        const cover =
          files.find(
            (file) => /\.png$/i.test(file.path) && isPreferredBlockCover(file.path, draft.blockId),
          ) ?? files.find((file) => /\.png$/i.test(file.path));
        addCandidate(blockCandidatesByGroup, group, {
          packId: pack.info.id,
          packName: pack.info.name,
          files,
          coverPath: cover ? cover.path : null,
        });
      }
    }

    const remaining = pack.files.filter((file) => !consumedByBlocks.has(file.path));
    const flatIndex = atlasIndex([...remaining], [], {});
    const filesByGroup = new Map<string, PlayerCatalogFile[]>();
    for (const entry of flatIndex.values()) {
      const file = toPlayerCatalogFile(entry);
      const list = filesByGroup.get(file.group);
      if (list) list.push(file);
      else filesByGroup.set(file.group, [file]);
    }
    for (const [group, files] of filesByGroup) {
      files.sort(comparePlayerCatalogFiles);
      const cover = files.find((file) => /\.png$/i.test(file.path));
      addCandidate(flatCandidatesByGroup, group, {
        packId: pack.info.id,
        packName: pack.info.name,
        files,
        coverPath: cover ? cover.path : null,
      });
    }
  }

  const categoryOrder = (category: string): number => {
    const position = atlasCategories.indexOf(category);
    return position === -1 ? atlasCategories.length : position;
  };
  const selectedPackIdFor = (
    group: string,
    candidates: PlayerCatalogCandidate[],
  ): string | null => {
    const requested = Object.prototype.hasOwnProperty.call(selections, group)
      ? selections[group]
      : undefined;
    return requested !== undefined && candidates.some((candidate) => candidate.packId === requested)
      ? requested
      : null;
  };
  const selectedPackIdsFor = (
    group: string,
    candidates: PlayerCatalogCandidate[],
  ): string[] => {
    const primary = selectedPackIdFor(group, candidates);
    if (primary === null) return [];
    const extras = duplicateSelections[group];
    if (!Array.isArray(extras) || extras.length === 0) return [primary];
    const available = new Set(candidates.map((candidate) => candidate.packId));
    const ids: string[] = [primary];
    for (const id of extras) {
      if (typeof id !== 'string' || id.length === 0 || id === primary) continue;
      if (!available.has(id) || ids.includes(id)) continue;
      ids.push(id);
    }
    return ids;
  };
  const firstDisplayFile = (candidates: PlayerCatalogCandidate[]): PlayerCatalogFile | null => {
    for (const candidate of candidates) {
      const displayFile = candidate.files.find((file) => file.display);
      if (displayFile) return displayFile;
    }
    return null;
  };

  const groups: PlayerCatalogGroup[] = [];
  for (const [group, candidates] of flatCandidatesByGroup) {
    const anchor = firstDisplayFile(candidates);
    if (anchor === null) continue;
    groups.push({
      group,
      id: anchor.id,
      label: anchor.label,
      category: anchor.category,
      candidates,
      selectedPackId: selectedPackIdFor(group, candidates),
      selectedPackIds: selectedPackIdsFor(group, candidates),
    });
  }
  for (const [group, candidates] of blockCandidatesByGroup) {
    if (firstDisplayFile(candidates) === null) continue;
    const draft = draftsByGroup.get(group);
    if (!draft) continue;
    const draftId = draft.id ?? `${draft.namespace}:${draft.blockId}`;
    groups.push({
      group,
      id: draftId,
      label: draft.label,
      category: draft.category,
      candidates,
      selectedPackId: selectedPackIdFor(group, candidates),
      selectedPackIds: selectedPackIdsFor(group, candidates),
      kind: draft.kind ?? 'block',
    });
  }

  groups.sort((a, b) => {
    const byCategory = categoryOrder(a.category) - categoryOrder(b.category);
    if (byCategory !== 0) return byCategory;
    return comparePlainStrings(a.group, b.group);
  });

  let selectedGroupCount = 0;
  let selectedFileCount = 0;
  let duplicateGroupCount = 0;
  for (const group of groups) {
    if (selectedPackIdsOf(group).length > 1) duplicateGroupCount += 1;
    if (group.selectedPackId === null) continue;
    const candidate = group.candidates.find((item) => item.packId === group.selectedPackId);
    if (!candidate) continue;
    selectedGroupCount += 1;
    selectedFileCount += candidate.files.length;
  }

  return { groups, totalFiles, selectedGroupCount, selectedFileCount, duplicateGroupCount };
}
