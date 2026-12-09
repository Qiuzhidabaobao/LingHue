import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { HotInstallResult } from '@shared/types';
import { auditPackDirectory, resolvePackFile } from './packSecurity';
import { assertSafeRelativePath, walkDirectories, walkFiles, writeFileAtomic } from '../utils/fsx';

const COPY_MANIFEST = '.linghue-hot-copy.json';
const activeTargets = new Set<string>();

function copyPathKey(file: string): string {
  return process.platform === 'win32' ? file.toLowerCase() : file;
}

function isWithin(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return !relative || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep));
}

async function previousCopyFiles(source: string, target: string): Promise<string[]> {
  const manifest = await resolvePackFile(target, COPY_MANIFEST);
  try {
    const prior = JSON.parse(await fs.readFile(manifest, 'utf8')) as { source?: unknown; files?: unknown };
    if (typeof prior.source !== 'string' || path.relative(source, prior.source) !== '' || !Array.isArray(prior.files)) return [];
    return prior.files.flatMap((file: unknown) => {
      if (typeof file !== 'string' || file.startsWith('.')) return [];
      return [assertSafeRelativePath(file)];
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' || error instanceof SyntaxError) return [];
    throw error;
  }
}

async function syncHotCopy(source: string, target: string): Promise<void> {
  const files = (await walkFiles(source)).filter((file) => !file.startsWith('.'));
  const current = new Set(files.map(copyPathKey));
  const removed = (await previousCopyFiles(source, target)).filter((file) => !current.has(copyPathKey(file)));
  await fs.mkdir(target, { recursive: true });
  const dirs = new Set<string>();
  for (const file of removed) {
    const absolute = await resolvePackFile(target, file).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOTDIR') return null;
      throw error;
    });
    if (!absolute) continue;
    const stat = await fs.lstat(absolute).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
      throw error;
    });
    if (!stat?.isFile()) continue;
    await fs.unlink(absolute);
    for (let dir = path.posix.dirname(file); dir !== '.'; dir = path.posix.dirname(dir)) dirs.add(dir);
  }
  for (const dir of [...dirs].sort((a, b) => b.length - a.length)) {
    await fs.rmdir(await resolvePackFile(target, dir)).catch((error: NodeJS.ErrnoException) => {
      if (!['ENOENT', 'ENOTEMPTY', 'EEXIST', 'ENOTDIR'].includes(error.code ?? '')) throw error;
    });
  }
  for (const dir of await walkDirectories(source)) {
    await fs.mkdir(await resolvePackFile(target, dir), { recursive: true });
  }
  for (const file of files) {
    const destination = await resolvePackFile(target, file);
    await fs.mkdir(path.dirname(destination), { recursive: true });
    const temporary = path.join(path.dirname(destination), '.linghue-copy-' + randomUUID());
    try {
      await fs.copyFile(await resolvePackFile(source, file), temporary);
      await fs.rename(temporary, destination);
    } finally {
      await fs.unlink(temporary).catch(() => undefined);
    }
  }
  await writeFileAtomic(await resolvePackFile(target, COPY_MANIFEST), JSON.stringify({ source, files }));
}

/**
 * Links (Windows directory junction) or copies the project folder into the
 * game's `resourcepacks` folder so F3+T picks up edits without exporting.
 */
export async function installPackToResourcePacks(
  projectDir: string,
  resourcePacksDir: string,
  mode: 'junction' | 'copy',
): Promise<HotInstallResult> {
  const source = await fs.realpath(projectDir);
  const root = path.resolve(resourcePacksDir);
  if (isWithin(source, root)) throw new Error('热测试目录不能位于项目内');
  await fs.mkdir(root, { recursive: true });
  const target = path.join(await fs.realpath(root), path.basename(projectDir));
  if (isWithin(source, target) || isWithin(target, source)) throw new Error('热测试目录不能覆盖项目或位于项目内');
  const key = copyPathKey(target);
  if (activeTargets.has(key)) throw new Error('这个资源包正在同步，请稍后再试');
  activeTargets.add(key);
  try {
    await auditPackDirectory(source, undefined, true);
    return await installHotPack(source, target, mode);
  } finally {
    activeTargets.delete(key);
  }
}

async function installHotPack(source: string, target: string, mode: 'junction' | 'copy'): Promise<HotInstallResult> {
  let existingKind: 'none' | 'link' | 'dir' = 'none';
  try {
    const stat = await fs.lstat(target);
    existingKind = stat.isSymbolicLink() ? 'link' : 'dir';
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }

  if (mode === 'junction' && existingKind === 'dir') {
    throw new Error(
      `资源包目录里已存在同名真实文件夹：${target}\n请先移走它，或改用「复制」模式覆盖内容。`,
    );
  }
  if (mode === 'junction' && existingKind === 'link') {
    const linkedDir = await fs.realpath(target).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT' && error.code !== 'ELOOP' && error.code !== 'ENOTDIR') throw error;
      return null;
    });
    if (linkedDir && path.relative(source, linkedDir) === '') {
      return {
        ok: true,
        mode,
        targetPath: target,
        message: '目录联接有效。保存贴图后，回到游戏按 F3+T 重载资源包。',
      };
    }
  }

  if (existingKind === 'link') {
    // Remove the link itself, leaving the linked directory intact.
    await fs.rm(target, { recursive: true, force: true });
  }

  if (mode === 'junction') {
    await fs.symlink(source, target, 'junction');
    return {
      ok: true,
      mode,
      targetPath: target,
      message: '已创建目录联接：工程改动会即时反映到游戏，进入游戏后按 F3+T 重载资源包。',
    };
  }

  await syncHotCopy(source, target);
  return {
    ok: true,
    mode,
    targetPath: target,
    message: '已同步热测试副本。下次修改后重新同步，再到游戏内按 F3+T 重载。',
  };
}
