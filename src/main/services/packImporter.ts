import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { PackImportRequest, PackSourceKind } from '@shared/types';
import { assertPackFile, isIgnoredClientJarEntry, reportUnexpectedPackFiles, type PackSecurityWarning } from './packSecurity';
import { ProjectStore } from './projectStore';
import { ensureDir, pathExists, resolveWithin, writeFileAtomic } from '../utils/fsx';
import { readZipFile } from '../utils/readZipFile';

const ASSET_CATEGORIES = /^assets\/[^/]+\/(textures|lang|models|blockstates)\//i;

export interface PackImportProgress {
  done: number;
  total: number;
  message: string;
}

/**
 * Opens / imports an existing pack:
 *  - folder: opened in place (the folder itself becomes the project, ideal for
 *    packs already sitting in `.minecraft/resourcepacks`),
 *  - zip: extracted into `<destination>/<archive name>`,
 *  - jar: only resource categories are extracted (client jars are huge).
 */
export async function importPack(
  request: PackImportRequest,
  onProgress?: (progress: PackImportProgress) => void,
  onWarning?: PackSecurityWarning,
): Promise<ProjectStore> {
  const sourcePath = path.resolve(request.sourcePath);
  if (!(await pathExists(sourcePath))) throw new Error(`路径不存在：${sourcePath}`);

  if (request.kind === 'folder') {
    return ProjectStore.open(sourcePath, { onPackWarning: onWarning });
  }

  const destinationParent = request.destination
    ? path.resolve(request.destination)
    : path.dirname(sourcePath);
  await ensureDir(destinationParent);
  const base = path.basename(sourcePath).replace(/\.(zip|jar)$/i, '') || '材质包';
  let target = path.join(destinationParent, base);
  if (await pathExists(target)) {
    target = path.join(destinationParent, `${base}-${Date.now().toString(36)}`);
  }

  const staging = await fs.mkdtemp(path.join(destinationParent, '.linghue-import-'));
  const written = new Set<string>();
  try {
    const skip = request.kind === 'jar' ? isIgnoredClientJarEntry : undefined;
    for await (const entry of readZipFile(sourcePath, skip)) {
      assertPackFile(entry.path, entry.data);
      if (isPackEntry(entry.path, request.kind)) {
        const absolute = resolveWithin(staging, entry.path);
        await ensureDir(path.dirname(absolute));
        await writeFileAtomic(absolute, entry.data);
        written.add(entry.path);
      }
      if (entry.position % 25 === 0 || entry.position === entry.total) {
        onProgress?.({ done: entry.position, total: entry.total, message: '正在解包 ' + entry.path });
      }
    }
    if (!written.size || !(await ProjectStore.looksLikePack(staging))) {
      throw new Error('压缩包里没有找到可用的 Java 或基岩材质包内容');
    }
    reportUnexpectedPackFiles(written, onWarning);
    if (await pathExists(target)) throw new Error('目标项目文件夹已存在');
    await fs.rename(staging, target);
  } finally {
    await fs.rm(staging, { recursive: true, force: true }).catch(() => undefined);
  }

  return ProjectStore.open(target);
}

function isPackEntry(entryPath: string, kind: PackSourceKind): boolean {
  if (entryPath === 'pack.mcmeta' || entryPath === 'pack.png') return true;
  if (entryPath.startsWith('.') || entryPath.startsWith('__MACOSX/')) return false;
  if (kind === 'jar') return /^pack\.(mcmeta|png)$/i.test(entryPath) || ASSET_CATEGORIES.test(entryPath);
  return !/^META-INF\//i.test(entryPath);
}
