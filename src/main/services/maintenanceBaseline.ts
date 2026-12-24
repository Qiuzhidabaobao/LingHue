import { promises as fs } from 'node:fs';
import type { WorkModeConversionRecord } from '@shared/types';
import type { SyncBaseline } from '@shared/maintenance';
import { hashBytes } from '../utils/hash';
import { writeFileAtomic } from '../utils/fsx';
import { resolvePackFile } from './packSecurity';
import type { ProjectStore } from './projectStore';

const location = '.linghue/maintenance-sync.json';
export const javaSyncable = (p: string) => p === 'pack.png' ||
  /^assets\/[a-z0-9_.-]+\/(?:textures\/(?!entity\/).+\.png|lang\/[a-z0-9_]+\.(?:json|lang))$/i.test(p);
export const bedrockSyncable = (p: string) => p === 'pack_icon.png' ||
  /^(?:textures\/.+\.png|texts\/(?:[a-z0-9_.-]+\/)?[a-z0-9_]+\.lang)$/i.test(p);
export function validPair(pair: SyncBaseline) {
  return javaSyncable(pair.java) && bedrockSyncable(pair.bedrock)
    && /\.png$/i.test(pair.java) === /\.png$/i.test(pair.bedrock)
    && ![pair.java, pair.bedrock].some(p => p.split('/').some(part => part.startsWith('.')));
}

export async function readSyncBaseline(dir: string): Promise<SyncBaseline[]> {
  const target = await resolvePackFile(dir, location);
  const saved = await fs.readFile(target, 'utf8').catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return null;
    throw err;
  });
  if (saved === null) return [];
  const rows = JSON.parse(saved);
  if (!Array.isArray(rows) || !rows.every(r => r && typeof r.java === 'string' && typeof r.bedrock === 'string'
    && validPair(r) && [r.javaHash, r.bedrockHash].every(h => h === null || /^[a-f0-9]{64}$/.test(h)))) {
    throw Error('双端同步记录损坏，请先检查 ' + target);
  }
  return rows;
}
export async function saveSyncBaseline(dir: string, rows: SyncBaseline[]) {
  await writeFileAtomic(await resolvePackFile(dir, location), JSON.stringify(rows));
}

// Capture the actual converted files, including language conversion and atlas
// remapping, in the staging folder. No additional project-open scan is needed.
export async function captureSyncBaseline(source: ProjectStore, dir: string, record: WorkModeConversionRecord) {
  const rows: SyncBaseline[] = [];
  for (const file of record.files) {
    if (!file.source || !file.target) continue;
    const java = record.sourceMode === 'java' ? file.source : file.target;
    const bedrock = record.sourceMode === 'java' ? file.target : file.source;
    const pair: SyncBaseline = { java, bedrock, javaHash: null, bedrockHash: null };
    if (!validPair(pair)) continue;
    const src = source.getFileEntry(file.source);
    if (!src) continue;
    const other = /\.png$/i.test(java) ? src.hash : hashBytes(await fs.readFile(await resolvePackFile(dir, file.target)));
    rows.push({ java, bedrock, javaHash: record.sourceMode === 'java' ? src.hash : other,
      bedrockHash: record.sourceMode === 'java' ? other : src.hash });
  }
  await saveSyncBaseline(dir, rows);
}
