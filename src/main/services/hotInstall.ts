import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { HotInstallResult } from '@shared/types';
import { PROJECT_INTERNAL_DIR } from './projectStore';

/**
 * Links (Windows directory junction) or copies the project folder into the
 * game's `resourcepacks` folder so F3+T picks up edits without exporting.
 */
export async function installPackToResourcePacks(
  projectDir: string,
  resourcePacksDir: string,
  mode: 'junction' | 'copy',
): Promise<HotInstallResult> {
  const root = path.resolve(resourcePacksDir);
  await fs.mkdir(root, { recursive: true });
  const target = path.join(root, path.basename(projectDir));

  let existingKind: 'none' | 'link' | 'dir' = 'none';
  try {
    const stat = await fs.lstat(target);
    existingKind = stat.isSymbolicLink() ? 'link' : 'dir';
  } catch {
    existingKind = 'none';
  }

  if (mode === 'junction' && existingKind === 'dir') {
    throw new Error(
      `资源包目录里已存在同名真实文件夹：${target}\n请先移走它，或改用「复制」模式覆盖内容。`,
    );
  }
  if (existingKind === 'link') {
    // Never delete real data, only our own junction/symlink.
    await fs.rm(target, { recursive: true, force: true });
  }

  if (mode === 'junction') {
    await fs.symlink(path.resolve(projectDir), target, 'junction');
    return {
      ok: true,
      mode,
      targetPath: target,
      message: '已创建目录联接：工程改动会即时反映到游戏，进入游戏后按 F3+T 重载资源包。',
    };
  }

  await fs.cp(path.resolve(projectDir), target, {
    recursive: true,
    force: true,
    filter: (source) => {
      const rel = path.relative(path.resolve(projectDir), source);
      return rel !== PROJECT_INTERNAL_DIR && !rel.startsWith(`${PROJECT_INTERNAL_DIR}${path.sep}`);
    },
  });
  return {
    ok: true,
    mode,
    targetPath: target,
    message: '已复制到资源包目录。重新复制一次即可同步改动，游戏内按 F3+T 重载。',
  };
}
