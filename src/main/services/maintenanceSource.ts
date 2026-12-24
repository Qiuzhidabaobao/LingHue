import path from 'node:path';
import { promises as fs } from 'node:fs';
import type { Edition, ReferenceSourceKind } from '@shared/types';
import { assertPackFile, auditPackDirectory, isIgnoredClientJarEntry, resolvePackFile } from './packSecurity';
import { readZipFile } from '../utils/readZipFile';
import { MAX_ARCHIVE_BYTES } from '../utils/zip';

export type PackFiles = Map<string, Uint8Array>;

export function isNativeAsset(name: string, edition: Edition): boolean {
  if (name.includes('\\') || name.split('/').some(p => p.startsWith('.'))) return false;
  if (!/\.(png|jpg|jpeg|webp|tga|bmp|json|jsonc|mcmeta|lang|ogg|wav|ttf|otf|hex|properties|fsh|vsh|glsl|material|txt)$/i.test(name)) return false;
  return edition === 'java' ? /^assets\/[a-z0-9_.-]+\/.+/i.test(name)
    : /^(?:textures|ui|texts|sounds|models|animations|animation_controllers|render_controllers|particles|font|materials|entity|attachables|fogs)\/.+|^(blocks|sounds|biomes|splashes)\.json$/i.test(name);
}

// A read-only source, never opened as a project. Skip editor metadata and reject
// ambiguous duplicate names before offering any merge or queue action.
export async function readMaintenancePack(source: string, edition: Edition) {
  const absolute = path.resolve(source);
  const stat = await fs.lstat(absolute);
  const kind: ReferenceSourceKind = stat.isDirectory() ? 'folder' : /\.jar$/i.test(absolute) ? 'jar' : 'zip';
  if (stat.isSymbolicLink() || (kind !== 'folder' && (!stat.isFile() || !/\.(?:zip|jar|mcpack)$/i.test(absolute)))) {
    throw Error('请选择材质包文件夹、ZIP、MCPACK 或原版 JAR。');
  }
  let total = 0;
  let skipped = 0;
  const contents: PackFiles = new Map();
  const known = new Set<string>();
  function accept(name: string, data: Uint8Array) {
    assertPackFile(name, data);
    if (!isNativeAsset(name, edition)) { skipped++; return; }
    total += data.byteLength;
    if (total > MAX_ARCHIVE_BYTES) throw Error('待处理资源超过 500 MB，请缩小范围。');
    if (known.has(name.toLowerCase())) throw Error('包内包含重复路径 ' + name);
    known.add(name.toLowerCase());
    contents.set(name, data);
  }
  if (kind === 'folder') {
    await auditPackDirectory(absolute, undefined, true);
    const visit = async (dir: string, prefix: string): Promise<void> => {
      for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
        if (entry.name.startsWith('.') || entry.name === '__MACOSX') continue;
        const name = prefix + entry.name;
        const checked = await resolvePackFile(absolute, name);
        if (entry.isDirectory()) await visit(checked, name + '/');
        else if (isNativeAsset(name, edition)) {
          if (total + (await fs.stat(checked)).size > MAX_ARCHIVE_BYTES) throw Error('待处理资源超过 500 MB。');
          accept(name, await fs.readFile(checked));
        } else skipped++;
      }
    };
    await visit(absolute, '');
  } else {
    const raw: Array<[string, Uint8Array]> = [];
    for await (const entry of readZipFile(absolute, kind === 'jar' ? isIgnoredClientJarEntry : undefined)) {
      assertPackFile(entry.path, entry.data);
      if (!entry.path.split('/').some(p => p.startsWith('.') || p === '__MACOSX')) raw.push([entry.path, entry.data]);
    }
    const roots = new Set(raw.map(([p]) => p.split('/')[0]));
    const first = raw[0]?.[0].split('/')[0];
    const wrapped = roots.size === 1 && !raw.some(([p]) => isNativeAsset(p, edition))
      && raw.some(([p]) => isNativeAsset(p.slice(first.length + 1), edition));
    for (const [name, data] of raw) accept(wrapped ? name.slice(first.length + 1) : name, data);
  }
  if (!contents.size) throw Error(path.basename(absolute) + ' 没有可用的' + (edition === 'java' ? ' Java ' : '基岩版') + '资源，请检查工作模式。');
  return { contents, kind, total, skipped };
}
