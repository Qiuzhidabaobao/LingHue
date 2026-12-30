import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { PackImportRequest, PackSourceKind } from '@shared/types';
import { assertPackFile, isIgnoredClientJarEntry, auditPackDirectory, type PackSecurityWarning } from './packSecurity';
import { ProjectStore } from './projectStore';
import { ensureDir, pathExists, resolveWithin, writeFileAtomic } from '../utils/fsx';
import { MAX_ARCHIVE_BYTES } from '../utils/zip';
import { readZipFile } from '../utils/readZipFile';

const ASSET_CATEGORIES = /^assets\/[^/]+\/(textures|lang|models|blockstates)\//i;
const STAGING_PREFIX = '.linghue-import-';

export interface PackImportProgress {
  done: number;
  total: number;
  message: string;
}

/** Source kinds accepted by {@link stagePackSource}; `drop` covers folders and archives. */
export type StagePackSourceKind = 'drop' | 'zip' | 'jar';

export interface StagePackSourceOptions {
  sourcePath: string;
  kind: StagePackSourceKind;
  /** Directory that receives the temporary staging folder. */
  destinationParent: string;
  onProgress?: (progress: PackImportProgress) => void;
  onWarning?: PackSecurityWarning;
  /**
   * Reject sources that contain neither Java nor Bedrock pack markers. Defaults
   * to true. Player-mode imports pass false so their stricter Java-only
   * validation can report a more specific error (for example for Bedrock packs).
   */
  requirePackContent?: boolean;
}

/** A fully copied / extracted and audited pack that is still inside staging. */
export interface StagedPackSource {
  /** Resolved path of the original source. */
  sourcePath: string;
  /** True when a folder was copied; false when an archive was extracted. */
  folder: boolean;
  /** Preferred destination folder name, matching importPack's historical naming. */
  baseName: string;
  /** Temporary directory created under `destinationParent`; owns the staged files. */
  staging: string;
  /** Actual pack root: `staging` or its unambiguous single wrapper directory. */
  root: string;
  /** Removes the staging directory. Safe to call after `root` was moved away. */
  cleanup: () => Promise<void>;
}

/**
 * Copies / extracts a drag-in source into a fresh staging folder under
 * `destinationParent`, then audits the staged pack. The caller owns the result:
 * it must move `root` to its final location and always call `cleanup`.
 *
 * On any failure the staging folder is removed before the error is rethrown.
 */
export async function stagePackSource(options: StagePackSourceOptions): Promise<StagedPackSource> {
  const { onProgress, onWarning } = options;
  const sourcePath = path.resolve(options.sourcePath);
  if (!(await pathExists(sourcePath))) throw new Error(`路径不存在：${sourcePath}`);

  const drop = options.kind === 'drop';
  const stat = await fs.lstat(sourcePath);
  const folder = drop && stat.isDirectory();
  if (drop && !folder && (!stat.isFile() || !/\.(?:zip|mcpack)$/i.test(sourcePath))) {
    throw new Error('请拖入材质包文件夹、ZIP 或 MCPACK 文件，不支持快捷方式或目录联接');
  }
  const destinationParent = path.resolve(options.destinationParent);
  if (folder && options.requirePackContent !== false) {
    if (!(await ProjectStore.looksLikePack(sourcePath))) throw new Error('文件夹中没有找到 Java 或基岩版材质包');
  }
  await ensureDir(destinationParent);
  if (folder) {
    const relative = path.relative(await fs.realpath(sourcePath), await fs.realpath(destinationParent));
    if (!relative || (!path.isAbsolute(relative) && relative.split(path.sep)[0] !== '..')) {
      throw new Error('默认项目目录位于拖入的文件夹内，无法复制到自身');
    }
  }

  const base = (folder ? path.basename(sourcePath) : path.parse(sourcePath).name).trim().replace(/\.+$/, '') || '材质包';
  const staging = await fs.mkdtemp(path.join(destinationParent, STAGING_PREFIX));
  const cleanup = async (): Promise<void> => {
    await fs.rm(staging, { recursive: true, force: true }).catch(() => undefined);
  };
  try {
    let root = staging;
    if (folder) {
      await copyFolder(sourcePath, staging, onProgress);
    } else {
      const kind: 'zip' | 'jar' = options.kind === 'jar' ? 'jar' : 'zip';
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
    if (options.requirePackContent !== false && !(await ProjectStore.looksLikePack(root))) {
      throw new Error('没有找到可用的 Java 或基岩材质包内容');
    }
    // Recheck the actual root (including wrapped manifests) before publishing any files.
    await auditPackDirectory(root, onWarning);
    return { sourcePath, folder, baseName: base, staging, root, cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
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

  const destinationParent = request.destination ? path.resolve(request.destination) : path.dirname(sourcePath);
  const staged = await stagePackSource({
    sourcePath,
    kind: request.kind,
    destinationParent,
    onProgress,
    onWarning,
  });
  try {
    let target = resolveWithin(destinationParent, staged.baseName);
    for (let n = 2; await pathExists(target); n++) {
      target = resolveWithin(destinationParent, staged.baseName + '-' + n);
    }
    if (await pathExists(target)) throw new Error('目标项目文件夹已存在');
    const wrapperName = staged.root === staged.staging ? undefined : path.basename(staged.root);
    await fs.rename(staged.root, target);
    return await ProjectStore.open(target, { wrapperName });
  } finally {
    await staged.cleanup();
  }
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
