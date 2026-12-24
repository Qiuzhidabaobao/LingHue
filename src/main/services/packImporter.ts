import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { PackImportRequest, PackSourceKind } from '@shared/types';
import { assertPackFile, isIgnoredClientJarEntry, auditPackDirectory, type PackSecurityWarning } from './packSecurity';
import { ProjectStore } from './projectStore';
import { ensureDir, pathExists, resolveWithin, writeFileAtomic } from '../utils/fsx';
import { MAX_ARCHIVE_BYTES } from '../utils/zip';
import { readZipFile } from '../utils/readZipFile';

const ASSET_CATEGORIES = /^assets\/[^/]+\/(textures|lang|models|blockstates)\//i;

export interface PackImportProgress {
  done: number;
  total: number;
  message: string;
}

/**
 * Opens / imports an existing pack:
 *  - drop: copy a folder or extract a ZIP as an independent project,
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
  if (!request.sourcePath) throw new Error('请从文件管理器拖入材质包文件夹、ZIP 或 MCPACK 文件');
  const sourcePath = path.resolve(request.sourcePath);
  if (!(await pathExists(sourcePath))) throw new Error(`路径不存在：${sourcePath}`);

  if (request.kind === 'folder') {
    return ProjectStore.open(sourcePath, { onPackWarning: onWarning });
  }

  const drop = request.kind === 'drop';
  const stat = await fs.lstat(sourcePath);
  const folder = drop && stat.isDirectory();
  if (drop && !folder && (!stat.isFile() || !/\.(?:zip|mcpack)$/i.test(sourcePath))) {
    throw new Error('请拖入材质包文件夹、ZIP 或 MCPACK 文件，不支持快捷方式或目录联接');
  }
  const destinationParent = request.destination ? path.resolve(request.destination) : path.dirname(sourcePath);
  if (folder && !(await ProjectStore.looksLikePack(sourcePath))) throw new Error('文件夹中没有找到 Java 或基岩版材质包');
  await ensureDir(destinationParent);
  if (folder) {
    const relative = path.relative(await fs.realpath(sourcePath), await fs.realpath(destinationParent));
    if (!relative || (!path.isAbsolute(relative) && relative.split(path.sep)[0] !== '..')) {
      throw new Error('默认项目目录位于拖入的文件夹内，无法复制到自身');
    }
  }

  const base = (folder ? path.basename(sourcePath) : path.parse(sourcePath).name).trim().replace(/\.+$/, '') || '材质包';
  let target = resolveWithin(destinationParent, base);
  for (let n = 2; await pathExists(target); n++) {
    target = resolveWithin(destinationParent, base + '-' + n);
  }
  const staging = await fs.mkdtemp(path.join(destinationParent, '.linghue-import-'));
  try {
    let root = staging;
    if (folder) {
      await copyFolder(sourcePath, staging, onProgress);
    } else {
      const kind = request.kind === 'jar' ? 'jar' : 'zip';
      const skip = kind === 'jar' ? isIgnoredClientJarEntry : undefined;
      for await (const entry of readZipFile(sourcePath, skip)) {
        assertPackFile(entry.path, entry.data);
        if (isPackEntry(entry.path, kind) && !/(^|\/)\.linghue\//i.test(entry.path)) {
          const absolute = resolveWithin(staging, entry.path);
          await ensureDir(path.dirname(absolute));
          await writeFileAtomic(absolute, entry.data);
        }
        if (entry.position % 25 === 0 || entry.position === entry.total) {
          onProgress?.({ done: entry.position, total: entry.total, message: '正在解包 ' + entry.path });
        }
      }
      // Some ZIP tools include the enclosing directory. Only unwrap an unambiguous pack.
      if (kind === 'zip' && !(await ProjectStore.looksLikePack(staging))) {
        const dirs = (await fs.readdir(staging, { withFileTypes: true })).filter(d => d.isDirectory());
        if (dirs.length === 1) root = path.join(staging, dirs[0].name);
      }
    }
    if (!(await ProjectStore.looksLikePack(root))) throw new Error('没有找到可用的 Java 或基岩材质包内容');
    // Recheck the actual root (including wrapped manifests) before publishing any files.
    await auditPackDirectory(root, onWarning);
    if (await pathExists(target)) throw new Error('目标项目文件夹已存在');
    await fs.rename(root, target);
  } finally {
    await fs.rm(staging, { recursive: true, force: true }).catch(() => undefined);
  }
  return ProjectStore.open(target);
}

async function copyFolder(source: string, staging: string, progress?: (p: PackImportProgress) => void) {
  let bytes = 0;
  let done = 0;
  async function visit(relative: string) {
    for (const entry of await fs.readdir(path.join(source, relative), { withFileTypes: true })) {
      if (!relative && /^(?:\.linghue|\.git|\.svn|__MACOSX)$/i.test(entry.name)) continue;
      const file = relative + entry.name;
      const from = resolveWithin(source, file);
      const to = resolveWithin(staging, file);
      const stat = await fs.lstat(from);
      if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile())) {
        throw new Error('安全检查已阻止链接或特殊文件：' + file);
      }
      if (stat.isDirectory()) {
        await ensureDir(to);
        await visit(file + '/');
      } else {
        assertPackFile(file);
        bytes += stat.size;
        if (bytes > MAX_ARCHIVE_BYTES) throw new Error('材质包文件夹超过 500 MB');
        await fs.copyFile(from, to, fs.constants.COPYFILE_EXCL);
        if (++done % 25 === 0) progress?.({ done, total: 0, message: '正在复制 ' + file });
      }
    }
  }
  await visit('');
}

function isPackEntry(entryPath: string, kind: PackSourceKind): boolean {
  if (entryPath === 'pack.mcmeta' || entryPath === 'pack.png') return true;
  if (entryPath.startsWith('.') || entryPath.startsWith('__MACOSX/')) return false;
  if (kind === 'jar') return /^pack\.(mcmeta|png)$/i.test(entryPath) || ASSET_CATEGORIES.test(entryPath);
  return !/^META-INF\//i.test(entryPath);
}
