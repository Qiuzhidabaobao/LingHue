import { promises as fs } from 'node:fs';
import path from 'node:path';
import type {
  DiffCounts,
  DiffEntry,
  DiffResult,
  FileEntry,
  SnapshotManifest,
  SnapshotMeta,
  SnapshotRecord,
} from '@shared/types';
import type { ProjectStore } from './projectStore';
import { writeFileAtomic } from '../utils/fsx';

const STATUS_LABEL: Record<DiffEntry['status'], string> = {
  added: '新增',
  modified: '修改',
  deleted: '删除',
  unchanged: '未变',
};

function newSnapshotId(): string {
  const stamp = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 8);
  return `s${stamp}${rand}`;
}

function toMeta(record: SnapshotRecord): SnapshotMeta {
  return {
    id: record.id,
    createdAt: record.createdAt,
    note: record.note,
    fileCount: record.fileCount,
    totalBytes: record.totalBytes,
    ...(record.packVersion ? { packVersion: record.packVersion } : {}),
  };
}

function sortMetas(metas: SnapshotMeta[]): SnapshotMeta[] {
  return metas.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

// Serialize manifest changes, blob collection and restores for the same project.
const snapshotJobs = new Map<string, Promise<unknown>>();

function withSnapshotAccess<T>(store: ProjectStore, run: () => Promise<T>): Promise<T> {
  const key = store.snapshotsRoot;
  const job = (snapshotJobs.get(key) ?? Promise.resolve()).then(run, run);
  snapshotJobs.set(key, job);
  return job.finally(() => {
    if (snapshotJobs.get(key) === job) snapshotJobs.delete(key);
  });
}

export function createSnapshot(store: ProjectStore, note?: string): Promise<SnapshotMeta>;
export function createSnapshot(store: ProjectStore, note: string, onlyIfChanged: boolean): Promise<SnapshotMeta | null>;
export async function createSnapshot(store: ProjectStore, note = '', onlyIfChanged = false): Promise<SnapshotMeta | null> {
  return withSnapshotAccess(store, async () => {
    // A snapshot is also a version release: bump first so the captured
    // pack.mcmeta and the new version stay consistent (the project is not
    // immediately "dirty" against its own baseline).
    const manifest = await store.loadSnapshotManifest();
    if (onlyIfChanged) {
      const files = await store.scanSnapshotFiles();
      const latest = manifest.snapshots.at(-1);
      if (!files.length && !latest) return null;
      if (latest && latest.files.length === files.length) {
        const hashes = new Map(latest.files.map((file) => [file.path, file.hash]));
        if (files.every((file) => hashes.get(file.path) === file.hash)) return null;
      }
    }
    const nextVersion = await store.bumpPackVersion();
    const currentFiles = store.listFiles();
    const files: FileEntry[] = [];
    let totalBytes = 0;
    for (const entry of currentFiles) {
      // Content-addressed storage: writing an already known hash is a no-op, so
      // avoid reading the file again when a previous snapshot owns the blob.
      if (!(await store.hasBlob(entry.hash))) {
        await store.writeBlob(entry.hash, await store.readFile(entry.path));
      }
      files.push(entry);
      totalBytes += entry.size;
    }
    const record: SnapshotRecord = {
      id: newSnapshotId(),
      createdAt: new Date().toISOString(),
      note,
      fileCount: files.length,
      totalBytes,
      packVersion: nextVersion,
      files,
    };
    manifest.snapshots.push(record);
    await store.saveSnapshotManifest(manifest);
    await garbageCollectBlobs(store, manifest);
    // Snapshot data lives in the container, so the project now differs on disk.
    store.touch();
    return toMeta(record);
  });
}

export async function listSnapshots(store: ProjectStore): Promise<SnapshotMeta[]> {
  const manifest = await store.loadSnapshotManifest();
  return sortMetas(manifest.snapshots.map(toMeta));
}

async function findRecord(store: ProjectStore, snapshotId: string): Promise<SnapshotRecord> {
  const manifest = await store.loadSnapshotManifest();
  const record = manifest.snapshots.find((s) => s.id === snapshotId);
  if (!record) throw new Error(`快照不存在：${snapshotId}`);
  return record;
}

export async function readSnapshotFile(
  store: ProjectStore,
  snapshotId: string,
  relPath: string,
): Promise<Uint8Array> {
  return withSnapshotAccess(store, () => readSnapshotFileData(store, snapshotId, relPath));
}

async function readSnapshotFileData(store: ProjectStore, snapshotId: string, relPath: string): Promise<Uint8Array> {
  const record = await findRecord(store, snapshotId);
  const entry = record.files.find((f) => f.path === relPath);
  if (!entry) throw new Error(`快照中不存在文件：${relPath}`);
  return store.readBlob(entry.hash);
}

/**
 * Hash-based three-state comparison between a snapshot and the current source.
 *
 * Unchanged entries are included in `entries` as well (with status `unchanged`)
 * so the renderer can build a complete tree and offer a "show unchanged" toggle.
 * `counts` always reflects the full comparison. Reports filter unchanged rows out.
 */
export async function diffSnapshot(store: ProjectStore, snapshotId: string): Promise<DiffResult> {
  const record = await findRecord(store, snapshotId);
  const before = new Map(record.files.map((f) => [f.path, f]));
  const after = new Map(store.listFiles().map((f) => [f.path, f]));
  const counts: DiffCounts = { added: 0, modified: 0, deleted: 0, unchanged: 0 };
  const entries: DiffEntry[] = [];
  const allPaths = new Set<string>([...before.keys(), ...after.keys()]);
  for (const filePath of [...allPaths].sort((a, b) => a.localeCompare(b))) {
    const b = before.get(filePath);
    const a = after.get(filePath);
    let status: DiffEntry['status'];
    if (b && a) status = b.hash === a.hash ? 'unchanged' : 'modified';
    else if (a) status = 'added';
    else status = 'deleted';
    counts[status] += 1;
    entries.push({
      path: filePath,
      status,
      beforeHash: b?.hash,
      afterHash: a?.hash,
      beforeSize: b?.size,
      afterSize: a?.size,
    });
  }
  return {
    snapshotId: record.id,
    createdAt: record.createdAt,
    note: record.note,
    entries,
    counts,
  };
}

export async function restoreAll(store: ProjectStore, snapshotId: string): Promise<void> {
  return withSnapshotAccess(store, async () => {
    const record = await findRecord(store, snapshotId);
    const files: Array<{ path: string; data: Uint8Array }> = [];
    for (const entry of record.files) {
      files.push({ path: entry.path, data: await store.readBlob(entry.hash) });
    }
    await store.replaceAllFiles(files);
  });
}

export async function restoreFile(
  store: ProjectStore,
  snapshotId: string,
  relPath: string,
): Promise<FileEntry> {
  return withSnapshotAccess(store, async () => {
    const data = await readSnapshotFileData(store, snapshotId, relPath);
    return store.writeFile(relPath, data);
  });
}

export async function deleteSnapshot(store: ProjectStore, snapshotId: string): Promise<SnapshotMeta[]> {
  return withSnapshotAccess(store, async () => {
    const manifest = await store.loadSnapshotManifest();
    const before = manifest.snapshots.length;
    manifest.snapshots = manifest.snapshots.filter((s) => s.id !== snapshotId);
    if (manifest.snapshots.length === before) throw new Error(`快照不存在：${snapshotId}`);
    await store.saveSnapshotManifest(manifest);
    await garbageCollectBlobs(store, manifest);
    store.touch();
    return sortMetas(manifest.snapshots.map(toMeta));
  });
}

/**
 * Removes blobs that are no longer referenced by any snapshot.
 *
 * Only hashes absent from every remaining snapshot are deleted, so identical
 * content shared by two snapshots survives exactly once (content addressing).
 */
export async function garbageCollectBlobs(store: ProjectStore, manifest?: SnapshotManifest): Promise<number> {
  const current = manifest ?? (await store.loadSnapshotManifest());
  const referenced = new Set<string>();
  for (const record of current.snapshots) {
    for (const file of record.files) referenced.add(file.hash);
  }
  let removed = 0;
  let names: string[] = [];
  try {
    names = await fs.readdir(store.blobsDir);
  } catch {
    return 0;
  }
  for (const name of names) {
    if (referenced.has(name)) continue;
    await fs.rm(path.join(store.blobsDir, name), { force: true });
    removed += 1;
  }
  return removed;
}

export function buildCsvReport(diff: DiffResult): string {
  const lines = ['path,status,beforeSize,afterSize,beforeHash,afterHash'];
  for (const entry of diff.entries) {
    if (entry.status === 'unchanged') continue;
    lines.push(
      [
        csvCell(entry.path),
        entry.status,
        entry.beforeSize ?? '',
        entry.afterSize ?? '',
        entry.beforeHash ?? '',
        entry.afterHash ?? '',
      ].join(','),
    );
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

function csvCell(value: string): string {
  if (/[",\r\n]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

export function buildHtmlReport(diff: DiffResult): string {
  const changed = diff.entries.filter((entry) => entry.status !== 'unchanged');
  const generatedAt = new Date().toISOString();
  const rows =
    changed.length === 0
      ? '      <tr><td colspan="5" class="empty">与快照相比没有文件变化。</td></tr>'
      : changed
          .map(
            (entry) => `      <tr class="${entry.status}">
        <td class="path">${escapeHtml(entry.path)}</td>
        <td class="status"><span class="dot"></span>${statusLabel(entry.status)}</td>
        <td>${formatBytes(entry.beforeSize)}</td>
        <td>${formatBytes(entry.afterSize)}</td>
        <td>${sizeDelta(entry)}</td>
      </tr>`,
          )
          .join('\n');
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>快照差异报告 · ${escapeHtml(diff.snapshotId)}</title>
<style>
  :root { color-scheme: dark; }
  body { font-family: "Segoe UI", "Microsoft YaHei", system-ui, sans-serif; margin: 32px; background: #14161c; color: #e6e8ef; }
  h1 { font-size: 20px; margin: 0 0 4px; }
  .meta { color: #9aa3b2; margin-bottom: 8px; font-size: 13px; line-height: 1.7; }
  .meta code { color: #c8d0e0; }
  .summary { margin: 14px 0 6px; }
  .summary span { display: inline-block; margin-right: 10px; padding: 3px 10px; border-radius: 999px; background: #1e2230; border: 1px solid #2a3040; font-size: 12px; color: #c3cad8; }
  .summary .added { color: #58c98a; border-color: rgba(88, 201, 138, .35); background: rgba(88, 201, 138, .1); }
  .summary .modified { color: #e2b455; border-color: rgba(226, 180, 85, .35); background: rgba(226, 180, 85, .1); }
  .summary .deleted { color: #e2686c; border-color: rgba(226, 104, 108, .35); background: rgba(226, 104, 108, .1); }
  .filter-note { color: #9aa3b2; font-size: 12px; margin: 12px 0 0; line-height: 1.6; }
  table { border-collapse: collapse; width: 100%; margin-top: 16px; font-size: 13px; }
  th, td { text-align: left; padding: 7px 10px; border-bottom: 1px solid #262b39; }
  th { color: #9aa3b2; font-weight: 600; background: #1a1e28; }
  tbody tr:hover { background: rgba(255, 255, 255, .02); }
  td.path { font-family: Consolas, "Cascadia Mono", monospace; font-size: 12px; }
  td.status { white-space: nowrap; }
  .dot { display: inline-block; width: 8px; height: 8px; border-radius: 2px; margin-right: 6px; background: #747d8f; vertical-align: 1px; }
  tr.added .dot { background: #58c98a; }
  tr.modified .dot { background: #e2b455; }
  tr.deleted .dot { background: #e2686c; }
  tr.added td.status { color: #58c98a; }
  tr.modified td.status { color: #e2b455; }
  tr.deleted td.status { color: #e2686c; }
  td.empty { text-align: center; color: #9aa3b2; padding: 22px; }
  .footer { margin-top: 18px; color: #747d8f; font-size: 11.5px; }
</style>
</head>
<body>
  <h1>快照差异报告</h1>
  <div class="meta">
    对比基准：快照 <code>${escapeHtml(diff.snapshotId)}</code> · 创建于 ${escapeHtml(diff.createdAt)}${diff.note ? ` · ${escapeHtml(diff.note)}` : ''}<br>
    判定方式：blake3 内容哈希比对（不做像素级比较） · 生成于 ${generatedAt}
  </div>
  <div class="summary">
    <span class="added">新增 ${diff.counts.added}</span>
    <span class="modified">修改 ${diff.counts.modified}</span>
    <span class="deleted">删除 ${diff.counts.deleted}</span>
    <span>未变 ${diff.counts.unchanged}</span>
  </div>
  <p class="filter-note">本报告仅列出新增 / 修改 / 删除的文件（共 ${changed.length} 项）；未变的 ${diff.counts.unchanged} 项未列出。</p>
  <table>
    <thead><tr><th>路径</th><th>状态</th><th>快照大小</th><th>当前大小</th><th>大小变化</th></tr></thead>
    <tbody>
${rows}
    </tbody>
  </table>
  <div class="footer">由灵织绘梦 · 材质工坊 (LingHue) 生成</div>
</body>
</html>`;
}

function statusLabel(status: DiffEntry['status']): string {
  return STATUS_LABEL[status] ?? status;
}

function formatBytes(size: number | undefined): string {
  if (size === undefined) return '—';
  if (size < 1024) return `${size} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = size / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[unit]}`;
}

function sizeDelta(entry: DiffEntry): string {
  if (entry.status === 'added') return entry.afterSize === undefined ? '—' : `+${formatBytes(entry.afterSize)}`;
  if (entry.status === 'deleted') return entry.beforeSize === undefined ? '—' : `-${formatBytes(entry.beforeSize)}`;
  if (entry.beforeSize === undefined || entry.afterSize === undefined) return '—';
  const delta = entry.afterSize - entry.beforeSize;
  if (delta === 0) return '大小不变';
  return delta > 0 ? `+${formatBytes(delta)}` : `-${formatBytes(Math.abs(delta))}`;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export async function exportReport(
  store: ProjectStore,
  snapshotId: string,
  format: 'csv' | 'html',
  outputPath: string,
): Promise<string> {
  if (!outputPath || !outputPath.trim()) throw new Error('导出路径为空');
  const diff = await diffSnapshot(store, snapshotId);
  const content = format === 'csv' ? buildCsvReport(diff) : buildHtmlReport(diff);
  await writeFileAtomic(outputPath, content);
  return outputPath;
}
