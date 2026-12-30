import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { isRecord } from '@shared/jsonText';

const cache = new Map<string, Map<string, string>>();

/** Read the game's own offline language file, never treating a pack as an asset index. */
export async function localChineseNames(sources: readonly string[]): Promise<Map<string, string>> {
  const roots = new Set<string>();
  for (const source of sources) {
    if (!path.isAbsolute(source) || /^[\\/]{2}/.test(source)) continue;
    for (let dir = path.dirname(source); dir !== path.dirname(dir); dir = path.dirname(dir)) {
      if (path.basename(dir).toLowerCase() === '.minecraft') roots.add(dir);
    }
  }
  roots.add(path.join(process.env.APPDATA || os.homedir(), '.minecraft'));
  for (const root of roots) {
    const cached = cache.get(root);
    if (cached) return new Map(cached);
    const assets = path.join(root, 'assets');
    const indexes = path.join(assets, 'indexes');
    const files = await fs.readdir(indexes).catch(() => [] as string[]);
    const versions = files.filter(file => /^\d+(?:\.\d+)*\.json$/i.test(file));
    versions.sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
    for (const file of versions) {
      try {
        const index = JSON.parse(await fs.readFile(path.join(indexes, file), 'utf8'));
        const hash = index.objects?.['minecraft/lang/zh_cn.json']?.hash;
        if (typeof hash !== 'string' || !/^[a-f0-9]{40}$/.test(hash)) continue;
        const location = path.join(assets, 'objects', hash.slice(0, 2), hash);
        const lang: unknown = JSON.parse(await fs.readFile(location, 'utf8'));
        if (!isRecord(lang)) continue;
        const names = new Map<string, string>();
        for (const [key, value] of Object.entries(lang)) {
          if (/^(?:block|item|entity|effect|biome|enchantment)\.minecraft\./.test(key)
              && typeof value === 'string' && value.trim()) names.set(key, value.trim());
        }
        if (names.size) {
          cache.set(root, names);
          return new Map(names);
        }
      } catch { /* A launcher may only have downloaded a subset of its indexes. */ }
    }
  }
  return new Map();
}
