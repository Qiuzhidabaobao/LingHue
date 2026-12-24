import { promises as fs } from 'node:fs';
import { randomUUID } from 'node:crypto';
import type { MaintenanceHistory, MaintenanceResult } from '@shared/maintenance';
import type { ResourceEdit } from '@shared/resourceTools';
import { hashBytes } from '../utils/hash';
import { writeFileAtomic } from '../utils/fsx';
import { resolvePackFile } from './packSecurity';
import type { ProjectStore } from './projectStore';

const metadata = '.linghue/maintenance';
type Entry = { path: string; before: string | null; after: string };
type RecordData = MaintenanceHistory & { files: Entry[] };
export type MaintenanceBatch = {
  store: ProjectStore;
  edits: ResourceEdit[];
  label: string;
  details: string[];
};

export function revision(value: unknown): string {
  return hashBytes(Buffer.from(JSON.stringify(value)));
}
export function checkRevision(expected: string, actual: string) {
  if (expected !== actual) throw Error('预览后文件或选项已有变化，请重新扫描。');
}
async function readRecord(store: ProjectStore, id: string): Promise<RecordData> {
  if (!/^[a-f0-9-]{36}$/.test(id)) throw Error('无效备份编号');
  const file = await resolvePackFile(store.root, metadata + '/' + id + '/record.json');
  const record: RecordData = JSON.parse(await fs.readFile(file, 'utf8'));
  if (record.id !== id || !Array.isArray(record.files) || !Array.isArray(record.details) ||
      !record.files.every(f => typeof f.path === 'string' && !f.path.split('/').some(s => s.startsWith('.')) &&
        (f.before === null || /^[a-f0-9]{64}$/.test(f.before)) && /^[a-f0-9]{64}$/.test(f.after))) throw Error('无效备份清单');
  return record;
}

export async function listMaintenanceHistory(store: ProjectStore): Promise<MaintenanceHistory[]> {
  const folder = await resolvePackFile(store.root, metadata);
  const entries = await fs.readdir(folder).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const result: MaintenanceHistory[] = [];
  for (const id of entries) {
    if (!/^[a-f0-9-]{36}$/.test(id)) continue;
    const record = await readRecord(store, id).catch(() => null);
    if (!record) continue;
    const { files, ...item } = record;
    result.push(item);
  }
  return result.sort((a, b) => b.at.localeCompare(a.at));
}

export async function ensureNoSavedDrafts(store: ProjectStore, files: Iterable<string>) {
  const folder = await resolvePackFile(store.root, '.linghue/texture-sources');
  const existing = await fs.readdir(folder).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const drafts = new Set(existing.filter(name => name.endsWith('.draft')));
  if (!drafts.size) return;
  for (const file of files) {
    const png = file.replace(/\.png\.mcmeta$/i, '.png');
    if (png === 'textures/flipbook_textures.json' ||
        (/\.png$/i.test(png) && drafts.has(hashBytes(Buffer.from(png)) + '.draft'))) {
      throw Error('请先在' + (store.workMode === 'java' ? ' Java ' : '基岩') + '工作目录处理关联的未保存草稿 ' + file);
    }
  }
}

async function backupBatch({ store, label, details, edits }: MaintenanceBatch) {
  await ensureNoSavedDrafts(store, edits.map(edit => edit.path));
  const id = randomUUID();
  const prefix = metadata + '/' + id + '/';
  const files: Entry[] = [];
  const restore: ResourceEdit[] = [];
  for (const edit of edits) {
    if (!edit.data) throw Error('维护工具不能删除源文件');
    const old = edit.expectedHash === null ? null : await store.readFile(edit.path);
    if (old) {
      if (hashBytes(old) !== edit.expectedHash) throw Error('待备份文件已变化，请重新扫描 ' + edit.path);
      await writeFileAtomic(await resolvePackFile(store.root, prefix + edit.expectedHash), old);
    }
    const after = hashBytes(edit.data);
    files.push({ path: edit.path, before: edit.expectedHash, after });
    restore.push({ path: edit.path, expectedHash: after, data: old });
  }
  const record: RecordData = { id, at: new Date().toISOString(), label, count: files.length, details, files };
  const location = await resolvePackFile(store.root, prefix + 'record.json');
  await writeFileAtomic(location, JSON.stringify(record, null, 2));
  return { store, edits, restore, location, record };
}

// Preflight and retain original bytes for every destination before touching either
// edition. Private backups do not bump pack versions or change the export baseline.
export async function applyMaintenanceBatches(batches: MaintenanceBatch[], finish?: () => Promise<void>) {
  const prepared: Awaited<ReturnType<typeof backupBatch>>[] = [];
  const applied = new Set<typeof prepared[number]>();
  try {
    for (const batch of batches) if (batch.edits.length) prepared.push(await backupBatch(batch));
    for (const batch of prepared) {
      await batch.store.applyResourceEdits(batch.edits);
      applied.add(batch);
    }
    await finish?.();
  } catch (error) {
    const failed: string[] = [];
    for (const batch of [...prepared].reverse()) {
      try {
        if (applied.has(batch)) await batch.store.applyResourceEdits(batch.restore);
        await writeFileAtomic(batch.location, JSON.stringify({ ...batch.record, undone: true }));
      } catch { failed.push(batch.location); }
    }
    if (failed.length) throw Error('自动恢复未完成，请检查备份 ' + failed.join('、'), { cause: error });
    throw error;
  }
}

export async function undoMaintenance(store: ProjectStore, id: string): Promise<MaintenanceResult> {
  const record = await readRecord(store, id);
  if (record.undone) throw Error('这次操作已经撤回');
  const edits: ResourceEdit[] = [];
  for (const file of record.files) {
    const data = file.before === null ? null : await fs.readFile(await resolvePackFile(store.root, metadata + '/' + id + '/' + file.before));
    if (data && hashBytes(data) !== file.before) throw Error('原始备份不完整 ' + file.path);
    edits.push({ path: file.path, data, expectedHash: file.after });
  }
  await ensureNoSavedDrafts(store, edits.map(edit => edit.path));
  await store.applyResourceEdits(edits);
  await writeFileAtomic(await resolvePackFile(store.root, metadata + '/' + id + '/record.json'), JSON.stringify({ ...record, undone: true }));
  return { message: '已恢复当前工作目录中的 ' + edits.length + ' 个文件。' };
}
