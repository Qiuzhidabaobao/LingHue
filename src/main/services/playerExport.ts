// Player-mode export: packs the player's current mix into one Java resource
// pack. `pack.mcmeta` carries only the pack name and the compatibility info of
// the selected Java versions; the archive name is the pack name plus `.zip`.

import { promises as fs, type Stats } from 'node:fs';
import path from 'node:path';
import { compareVersionIds } from '@shared/export/versionOrder';
import { serializePackMeta } from '@shared/packmeta';
import {
  buildPlayerPackMeta,
  normalizePlayerPackName,
  playerZipFileName,
} from '@shared/player';
import type {
  PlayerExportPackSummary,
  PlayerExportPlan,
  PlayerExportProgress,
  PlayerExportRequest,
  PlayerExportResult,
} from '@shared/player';
import type { JavaVersionEntry, VersionData } from '@shared/types';
import { pathExists, writeFileAtomic } from '../utils/fsx';
import { packZip } from '../utils/zip';
import type { ZipEntry } from '../utils/zip';
import type { PlayerWorkspaceService } from './playerWorkspace';

const ZIP_EXTENSION = '.zip';
const PACK_META_PATH = 'pack.mcmeta';
/** `<name>.zip`, then `<name> (2).zip` … up to `<name> (1000).zip`. */
const MAX_ZIP_NAME_ATTEMPTS = 1000;

export type PlayerExportProgressListener = (progress: PlayerExportProgress) => void;

function requestedPackName(request: PlayerExportRequest, fallback: string): string {
  const value = request.name;
  return typeof value === 'string' && value.trim().length > 0 ? value : fallback;
}

/**
 * Resolves the requested game versions against `versionData.java`, rejecting
 * empty or unknown ids, and returns them sorted ascending by `order`.
 */
function resolveSelectedVersions(
  request: PlayerExportRequest,
  versionData: VersionData,
): JavaVersionEntry[] {
  const requested = request.versions;
  if (!Array.isArray(requested) || requested.length === 0) {
    throw new Error('请至少选择一个兼容版本');
  }
  const seen = new Set<string>();
  const selected: JavaVersionEntry[] = [];
  for (const raw of requested) {
    if (typeof raw !== 'string' || raw.trim().length === 0) {
      throw new Error(`未知的游戏版本：${String(raw)}`);
    }
    const id = raw.trim();
    if (seen.has(id)) continue;
    seen.add(id);
    const entry = versionData.java.find((version) => version.id === id);
    if (!entry) throw new Error(`未知的游戏版本：${id}`);
    selected.push(entry);
  }
  selected.sort((a, b) => a.order - b.order || compareVersionIds(a.id, b.id));
  return selected;
}

/** Resolves a non-empty output folder that already exists on disk. */
async function resolveOutputDir(value: string | undefined): Promise<string> {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error('未指定导出文件夹');
  }
  const resolved = path.resolve(value);
  let stat: Stats;
  try {
    stat = await fs.stat(resolved);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') throw new Error(`导出文件夹不存在：${resolved}`);
    throw new Error(`无法访问导出文件夹：${resolved}`);
  }
  if (!stat.isDirectory()) throw new Error(`导出路径不是文件夹：${resolved}`);
  return resolved;
}

/**
 * Chooses the archive path inside `outputDir`: `<packName>.zip` when free,
 * then `<packName> (2).zip`, `<packName> (3).zip` … so an existing export is
 * never overwritten. The archive always stays a direct child of `outputDir`.
 */
async function chooseOutput(
  outputDir: string,
  packName: string,
): Promise<{ zipFileName: string; outputPath: string }> {
  const zipBase = playerZipFileName(packName);
  const stem = zipBase.slice(0, zipBase.length - ZIP_EXTENSION.length);
  for (let attempt = 1; attempt <= MAX_ZIP_NAME_ATTEMPTS; attempt += 1) {
    const zipFileName = attempt === 1 ? zipBase : `${stem} (${attempt})${ZIP_EXTENSION}`;
    const outputPath = path.join(outputDir, zipFileName);
    if (path.dirname(outputPath) !== outputDir || path.basename(outputPath) !== zipFileName) {
      throw new Error(`导出文件名不合法：${zipFileName}`);
    }
    if (await pathExists(outputPath)) continue;
    return { zipFileName, outputPath };
  }
  throw new Error(`导出文件夹中同名文件过多，无法写入：${zipBase}`);
}

/** Counts plan files per contributing pack (`pack.mcmeta` is not counted). */
function summarizePacks(plan: PlayerExportPlan): PlayerExportPackSummary[] {
  const counts = new Map<string, number>();
  for (const file of plan.files) {
    counts.set(file.packId, (counts.get(file.packId) ?? 0) + 1);
  }
  return plan.contributingPacks.map((pack) => ({
    packId: pack.id,
    packName: pack.name,
    fileCount: counts.get(pack.id) ?? 0,
  }));
}

export async function exportPlayerPack(
  workspace: PlayerWorkspaceService,
  request: PlayerExportRequest,
  versionData: VersionData,
  onProgress?: PlayerExportProgressListener,
): Promise<PlayerExportResult> {
  const report = (progress: PlayerExportProgress): void => {
    onProgress?.(progress);
  };
  const percentOf = (completed: number, total: number): number =>
    total > 0 ? Math.min(100, Math.floor((completed / total) * 100)) : 0;

  report({
    phase: 'preparing',
    message: '正在整理所选内容的全部相关文件…',
    completed: 0,
    total: 0,
    percent: 0,
  });
  await workspace.load();
  const defaults = await workspace.exportDefaults(versionData);
  if (!defaults.canExport) throw new Error(defaults.reason || '当前没有可导出的混搭内容');

  const packName = normalizePlayerPackName(requestedPackName(request, defaults.packName));
  const selectedVersions = resolveSelectedVersions(request, versionData);

  const plan = await workspace.exportSelectionPlan();
  if (plan.files.length === 0) throw new Error('当前没有可导出的内容');

  const total = plan.files.length;
  report({
    phase: 'preparing',
    message: `已整理 ${total} 个相关文件，准备读取…`,
    completed: 0,
    total,
    percent: 0,
    items: plan.items,
  });

  const packMeta = buildPlayerPackMeta(packName, selectedVersions);
  const entries: ZipEntry[] = [
    { path: PACK_META_PATH, data: new TextEncoder().encode(serializePackMeta(packMeta)) },
  ];
  for (let index = 0; index < plan.files.length; index += 1) {
    const file = plan.files[index]!;
    report({
      phase: 'reading',
      message: `正在读取文件 ${index + 1} / ${total}`,
      completed: index,
      total,
      percent: percentOf(index, total),
      currentGroup: file.group,
      currentPath: file.path,
    });
    entries.push({ path: file.path, data: await workspace.readFile(file.packId, file.path) });
  }
  report({
    phase: 'packing',
    message: `正在压缩 ${total} 个文件…`,
    completed: total,
    total,
    percent: 100,
  });
  const archive = packZip(entries);

  const outputDir = await resolveOutputDir(request.outputDir);
  const { zipFileName, outputPath } = await chooseOutput(outputDir, packName);
  report({
    phase: 'writing',
    message: `正在写入 ${zipFileName}…`,
    completed: total,
    total,
    percent: 100,
    zipFileName,
    outputPath,
  });
  await writeFileAtomic(outputPath, archive);
  report({
    phase: 'done',
    message: `导出完成：${zipFileName}`,
    completed: total,
    total,
    percent: 100,
    zipFileName,
    outputPath,
  });

  return {
    packName,
    zipFileName,
    outputPath,
    versions: selectedVersions.map((version) => version.id),
    packMeta,
    fileCount: entries.length,
    bytes: archive.byteLength,
    packs: summarizePacks(plan),
  };
}
