import type { FileEntry, ProgressState } from '@shared/types';
import { api, baseName, dirName, joinPath, toBytes } from '../api';
import { computeReferenceUpdates, type ReferenceUpdate } from './referenceUpdates';

export type NewFileKind = 'texture' | 'model' | 'blockstate' | 'lang';
export type { ReferenceUpdate };

/**
 * Renames a project file and rewrites model/blockstate references that point at
 * it, so textures and models keep resolving after the move (§4.7-3).
 */
export async function renameProjectFile(
  files: FileEntry[],
  from: string,
  to: string,
): Promise<{ updated: string[]; entry: FileEntry }> {
  const jsonFiles: Array<{ path: string; text: string }> = [];
  for (const file of files) {
    if (file.path === from) continue;
    if (!/\.json$/i.test(file.path)) continue;
    if (!/\/models\/|\/blockstates\//.test(file.path)) continue;
    if (file.size > 2 * 1024 * 1024) continue;
    try {
      const text = new TextDecoder().decode(toBytes(await api.project.readFile(file.path)));
      jsonFiles.push({ path: file.path, text });
    } catch {
      continue;
    }
  }

  const updates = computeReferenceUpdates(jsonFiles, from, to);
  const entry = await api.project.renameFile(from, to);
  for (const update of updates) {
    await api.project.writeFile(update.path, new TextEncoder().encode(update.text));
  }
  return { updated: updates.map((update) => update.path), entry };
}

async function makeBlankPng(size = 16): Promise<Uint8Array> {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('PNG 编码失败');
  return new Uint8Array(await blob.arrayBuffer());
}

/** Creates a new file from the matching template. */
export async function createProjectFile(path: string, kind: NewFileKind): Promise<void> {
  const name = baseName(path).replace(/\.[^.]+$/, '');
  if (kind === 'texture') {
    if (!/\.png$/i.test(path)) throw new Error('贴图文件必须以 .png 结尾');
    await api.project.writeFile(path, await makeBlankPng(16));
    await api.project.setProgress(path, 'modified');
    return;
  }
  if (kind === 'model') {
    if (!/\/models\//.test(path)) throw new Error('模型必须放在 assets/<命名空间>/models/ 下');
    const model = { parent: 'block/cube_all', textures: { all: `block/${name}` } };
    await api.project.writeFile(path, new TextEncoder().encode(`${JSON.stringify(model, null, 2)}\n`));
    await api.project.setProgress(path, 'modified');
    return;
  }
  if (kind === 'blockstate') {
    if (!/\/blockstates\//.test(path)) throw new Error('blockstate 必须放在 assets/<命名空间>/blockstates/ 下');
    const blockstate = { variants: { '': { model: `block/${name}` } } };
    await api.project.writeFile(path, new TextEncoder().encode(`${JSON.stringify(blockstate, null, 2)}\n`));
    await api.project.setProgress(path, 'modified');
    return;
  }
  if (!/\/lang\//.test(path)) throw new Error('语言文件必须放在 assets/<命名空间>/lang/ 下');
  const langName = baseName(path).replace(/\.(json|lang)$/i, '');
  const content = /\.lang$/i.test(path) ? `# ${langName}\n` : `${JSON.stringify({}, null, 2)}\n`;
  await api.project.writeFile(path, new TextEncoder().encode(content));
  await api.project.setProgress(path, 'modified');
}

const KIND_DIR_PATTERN: Record<NewFileKind, RegExp> = {
  texture: /\/textures\//,
  model: /\/models\//,
  blockstate: /\/blockstates\//,
  lang: /\/lang\//,
};

const KIND_DEFAULT_DIR: Record<NewFileKind, string> = {
  texture: 'assets/minecraft/textures/block',
  model: 'assets/minecraft/models/block',
  blockstate: 'assets/minecraft/blockstates',
  lang: 'assets/minecraft/lang',
};

export function suggestDefaultPath(dir: string, kind: NewFileKind, name: string): string {
  const clean = name.trim() || 'new_file';
  const base = dir && KIND_DIR_PATTERN[kind].test(dir) ? dir : KIND_DEFAULT_DIR[kind];
  switch (kind) {
    case 'texture':
      return joinPath(base, `${clean}.png`);
    case 'model':
      return joinPath(base, `${clean}.json`);
    case 'blockstate':
      return joinPath(base, `${clean}.json`);
    default:
      return joinPath(base, `${clean}.json`);
  }
}

export function defaultDirectoryFor(path: string | null): string {
  if (!path) return 'assets/minecraft';
  return dirName(path) || 'assets/minecraft';
}

export type { ProgressState };
