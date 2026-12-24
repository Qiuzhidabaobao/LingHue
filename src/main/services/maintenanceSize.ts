import type { SizeReport } from '@shared/maintenance';
import { splitOverlayPath, overlayDirectories } from '@shared/packmeta';
import { parseJsonText } from '@shared/jsonText';
import type { ProjectStore } from './projectStore';

// Conservative hints only. Vanilla overrides, generated material maps and
// resources resolved by code cannot reliably be classified from local JSON.
export async function analyzePackSize(store: ProjectStore): Promise<SizeReport> {
  const files = await store.scanSnapshotFiles();
  const overlays = overlayDirectories(store.packMeta);
  const vanilla = new Set((await store.loadReferenceManifest())?.files.map(f => f.path.toLowerCase()) ?? []);
  const keys = new Set<string>();
  let unreadable = 0;
  function collect(value: unknown) {
    if (typeof value === 'string') {
      const token = value.toLowerCase().replace(/\\/g, '/').replace(/\.(png|json)$/i, '');
      if (token && !token.startsWith('#')) {
        keys.add(token);
        if (!token.includes(':')) keys.add('minecraft:' + token);
      }
    } else if (value && typeof value === 'object') {
      for (const child of Object.values(value)) collect(child);
    }
  }
  for (const { path, size } of files) {
    if (!/\.(?:json|jsonc|mcmeta)$/i.test(path)) continue;
    if (size > 5_000_000) { unreadable++; continue; }
    try {
      collect(parseJsonText(Buffer.from(await store.readFile(path)).toString('utf8')));
    } catch { unreadable++; }
  }
  const totals = new Map<string, number>();
  let totalBytes = 0;
  let repeatedBytes = 0;
  for (const file of files) {
    totalBytes += file.size;
    if (totals.has(file.hash)) repeatedBytes += file.size;
    totals.set(file.hash, (totals.get(file.hash) ?? 0) + 1);
  }
  const rows = files.map(file => {
    const inner = splitOverlayPath(file.path, overlays).inner.toLowerCase();
    const stem = inner.replace(/\.(png|json)$/i, '');
    const match = /^assets\/([^/]+)\/(textures|models)\/(.+)\.(png|json)$/.exec(inner);
    let reason = '';
    if (!vanilla.has(inner) && !keys.has(stem) && !/(_n|_s|_e|_mer|_normal|_heightmap|_roughness|_emissive)\.png$/i.test(inner)) {
      if (match && (match[1] !== 'minecraft' || vanilla.size > 0)) {
        const [, namespace, category, id, ext] = match;
        if ((category === 'textures' && ext === 'png' || category === 'models' && ext === 'json') &&
            !keys.has(namespace + ':' + id) && !keys.has(namespace + ':' + category + '/' + id) &&
            !keys.has(id) && !keys.has(category + '/' + id)) reason = '未发现项目内资源 ID 引用';
      } else if (store.workMode === 'bedrock' && /^textures\/.+\.png$/.test(inner) && !keys.has(stem)) {
        reason = '未发现本地 JSON 或图集路径引用';
      }
    }
    return { ...file, copies: totals.get(file.hash)!, reason };
  }).sort((a,b) => b.size - a.size || a.hash.localeCompare(b.hash) || a.path.localeCompare(b.path));
  return { totalBytes, repeatedBytes, unreadable, hasReference: vanilla.size > 0,
    groups: [...totals.values()].filter(count => count > 1).length, rows };
}
