import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { Edition, PackImportRequest, PackSourceKind } from '@shared/types';
import { ProjectStore } from './projectStore';
import { assertSafeRelativePath, ensureDir, pathExists, resolveWithin, writeFileAtomic } from '../utils/fsx';
import { unpackZip } from '../utils/zip';

const ASSET_CATEGORIES = /^assets\/[^/]+\/(textures|lang|models|blockstates)\//i;
/** 基岩资源包的资源目录（zip 导入必须完整保留）。 */
const BEDROCK_ASSET_CATEGORIES = /^(textures|texts|models|sounds)\//i;
/** 基岩资源包根部的 manifest 与包图标。 */
const BEDROCK_ROOT_FILES = /^(manifest\.json|pack_icon\.png)$/i;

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

  // jar 仍然只当作 Java 资源来源；zip 由内容判断是 Java 还是基岩材质包。
  const archiveEdition: Edition = request.kind === 'jar' ? 'java' : detectArchiveEdition(entries);
  const wanted: Array<[string, Uint8Array]> = [];
  for (const [entryPath, data] of entries) {
    const normalized = entryPath.replace(/\\/g, '/');
    if (!normalized || normalized.endsWith('/')) continue;
    if (!isPackEntry(normalized, request.kind, archiveEdition)) continue;
    wanted.push([normalized, data]);
  }
  if (wanted.length === 0) {
    throw new Error(
      '压缩包里没有找到材质包内容（Java：pack.mcmeta / assets/…；基岩：manifest.json + textures / texts / models / sounds）',
    );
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

/** 基岩包条目：根 manifest / 包图标 + textures / texts / models / sounds。 */
function isBedrockPackEntry(entryPath: string): boolean {
  if (BEDROCK_ROOT_FILES.test(entryPath)) return true;
  return BEDROCK_ASSET_CATEGORIES.test(entryPath);
}

/**
 * 判断压缩包是 Java 还是基岩材质包：根 manifest.json 且没有 Java 标志时视为基岩。
 * 混合包按 Java 处理（保留全部 zip 内容，不会丢文件）。
 */
function detectArchiveEdition(entries: Map<string, Uint8Array>): Edition {
  let hasJava = entries.has('pack.mcmeta');
  let hasBedrock = false;
  for (const entryPath of entries.keys()) {
    if (entryPath === 'manifest.json') hasBedrock = true;
    if (!hasJava && /^assets\//i.test(entryPath)) hasJava = true;
  }
  return hasBedrock && !hasJava ? 'bedrock' : 'java';
}

function isPackEntry(entryPath: string, kind: PackSourceKind, edition: Edition): boolean {
  if (entryPath === 'pack.mcmeta' || entryPath === 'pack.png') return true;
  if (entryPath.startsWith('.') || entryPath.startsWith('__MACOSX/')) return false;
  if (kind === 'jar') {
    // Vanilla client jars also contain sounds, shaders, etc.; a texture-pack
    // project only needs the resource categories LingHue can edit.
    return /^pack\.(mcmeta|png)$/i.test(entryPath) || ASSET_CATEGORIES.test(entryPath);
  }
  // 基岩 zip：manifest.json / pack_icon.png / textures / texts / models / sounds
  // 必须完整保留，否则导入后的包在游戏里会缺内容。
  if (edition === 'bedrock' && isBedrockPackEntry(entryPath)) return true;
  // Resource pack zips are kept intact so nothing the author added is lost.
  return !/^META-INF\//i.test(entryPath) && !/^\.DS_Store$/i.test(entryPath);
}
