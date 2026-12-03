import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { PackImportRequest, PackSourceKind } from '@shared/types';
import { ProjectStore } from './projectStore';
import { assertSafeRelativePath, ensureDir, pathExists, resolveWithin, writeFileAtomic } from '../utils/fsx';
import { unpackZip } from '../utils/zip';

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
): Promise<ProjectStore> {
  const sourcePath = path.resolve(request.sourcePath);
  if (!(await pathExists(sourcePath))) throw new Error(`路径不存在：${sourcePath}`);

  if (request.kind === 'folder') {
    return ProjectStore.open(sourcePath);
  }

  const stat = await fs.stat(sourcePath);
  if (!stat.isFile()) throw new Error('请选择 zip 或 jar 文件');

  const destinationParent = request.destination
    ? path.resolve(request.destination)
    : path.dirname(sourcePath);
  await ensureDir(destinationParent);
  const base = path.basename(sourcePath).replace(/\.(zip|jar)$/i, '') || '材质包';
  let target = path.join(destinationParent, base);
  if (await pathExists(target)) {
    target = path.join(destinationParent, `${base}-${Date.now().toString(36)}`);
  }
  await ensureDir(target);

  let entries: Map<string, Uint8Array>;
  try {
    entries = unpackZip(await fs.readFile(sourcePath));
  } catch (err) {
    throw new Error(`无法解包（不是有效的 zip/jar）：${(err as Error).message}`);
  }

  const wanted: Array<[string, Uint8Array]> = [];
  for (const [entryPath, data] of entries) {
    const normalized = entryPath.replace(/\\/g, '/');
    if (!normalized || normalized.endsWith('/')) continue;
    if (!isPackEntry(normalized, request.kind)) continue;
    wanted.push([normalized, data]);
  }
  if (wanted.length === 0) {
    throw new Error('压缩包里没有找到材质包内容（pack.mcmeta / assets/…）');
  }

  let done = 0;
  for (const [entryPath, data] of wanted) {
    assertSafeRelativePath(entryPath);
    const absolute = resolveWithin(target, entryPath);
    await ensureDir(path.dirname(absolute));
    await writeFileAtomic(absolute, data);
    done += 1;
    if (onProgress && (done % 25 === 0 || done === wanted.length)) {
      onProgress({ done, total: wanted.length, message: `正在解包 ${entryPath}` });
    }
  }

  return ProjectStore.open(target);
}

function isPackEntry(entryPath: string, kind: PackSourceKind): boolean {
  if (entryPath === 'pack.mcmeta' || entryPath === 'pack.png') return true;
  if (entryPath.startsWith('.') || entryPath.startsWith('__MACOSX/')) return false;
  if (kind === 'jar') {
    // Vanilla client jars also contain sounds, shaders, etc.; a texture-pack
    // project only needs the resource categories LingHue can edit.
    return /^pack\.(mcmeta|png)$/i.test(entryPath) || ASSET_CATEGORIES.test(entryPath);
  }
  // Resource pack zips are kept intact so nothing the author added is lost.
  return !/^META-INF\//i.test(entryPath) && !/^\.DS_Store$/i.test(entryPath);
}
