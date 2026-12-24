import { promises as fs } from 'node:fs';
import { hashBytes } from '../utils/hash';
import { assertSafeRelativePath, writeFileAtomic } from '../utils/fsx';
import { resolvePackFile } from './packSecurity';
import type { ProjectStore } from './projectStore';

const MAX_BYTES = 260 * 1024 * 1024;

export function textureSourcePath(path: string, kind: 'saved' | 'draft'): string {
  const key = hashBytes(new TextEncoder().encode(assertSafeRelativePath(path)));
  return 'texture-sources/' + key + '.' + kind;
}

/** Source documents are private project state, never exposed as pack assets. */
export async function textureSource(
  store: ProjectStore,
  root: string,
  path: string,
  kind: 'saved' | 'draft',
  data?: Uint8Array | null,
): Promise<Uint8Array | null> {
  if (root !== store.filePath) throw new Error('项目已切换，无法访问贴图原稿。');
  const safe = assertSafeRelativePath(path);
  if (!/\.png$/i.test(safe) || !['saved', 'draft'].includes(kind)) throw new Error('贴图原稿参数无效');
  const target = await resolvePackFile(store.root, '.linghue/' + textureSourcePath(safe, kind));
  if (data === null) {
    await fs.rm(target, { force: true });
    return null;
  }
  if (data !== undefined) {
    if (!(data instanceof Uint8Array) || data.length < 8 || data.length > MAX_BYTES ||
        Buffer.from(data.subarray(0, 4)).toString('ascii') !== 'LHS1') throw new Error('贴图原稿格式或大小无效');
    await writeFileAtomic(target, data);
    return null;
  }
  try {
    if ((await fs.stat(target)).size > MAX_BYTES) throw new Error('贴图原稿超出读取上限');
    return await fs.readFile(target);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}
