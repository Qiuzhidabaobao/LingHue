import path from 'node:path';
import type { FileEntry, ReferenceManifest } from '@shared/types';
import { resourceKind, type MaintenanceRequest, type MaintenanceResult, type UpgradePlan, type UpgradeRow } from '@shared/maintenance';
import { parseJsonText } from '@shared/jsonText';
import { hashBytes } from '../utils/hash';
import { readPngSize } from './pngInfo';
import { applyMaintenanceBatches, checkRevision, revision, type MaintenanceBatch } from './maintenanceBackup';
import { readMaintenancePack, type PackFiles } from './maintenanceSource';
import type { ProjectStore } from './projectStore';

function entries(files: PackFiles): FileEntry[] {
  return [...files].map(([path, bytes]) => ({ path, size: bytes.byteLength, hash: hashBytes(bytes) }))
    .sort((a, b) => a.path.localeCompare(b.path));
}
function shape(bytes: Uint8Array): string {
  const parsed = parseJsonText(Buffer.from(bytes).toString('utf8')) as Record<string, unknown>;
  return JSON.stringify([Object.keys(parsed).sort(), parsed.parent, parsed.elements, parsed.variants,
    parsed.multipart, parsed.overrides, parsed['minecraft:geometry'], Object.keys(parsed.textures ?? {}).sort()]);
}
function review(file: string, old?: Uint8Array, next?: Uint8Array): string {
  const kind = resourceKind(file);
  if (kind === 'model') {
    try {
      if (old && next && shape(old) !== shape(next)) return '模型结构变化，检查父模型、面、状态与贴图槽';
    } catch { return '模型无法解析，检查 JSON 结构'; }
    return '检查模型、状态与贴图引用';
  }
  if (kind === 'ui') return '检查界面布局、控件和不同屏幕比例';
  if (kind === 'animation') return '检查动画帧、高度和对应贴图';
  if (old && next && /\.png$/i.test(file)) {
    const a = readPngSize(old);
    const b = readPngSize(next);
    if (a && b && (a.width !== b.width || a.height !== b.height)) {
      return '尺寸 ' + a.width + '×' + a.height + ' → ' + b.width + '×' + b.height + '，检查 UV 和动画帧';
    }
  }
  return '';
}

export function comparePacks(before: PackFiles, after: PackFiles, project: FileEntry[]): UpgradePlan {
  const oldFiles = entries(before);
  const newFiles = entries(after);
  const current = new Map(project.map(x => [x.path, x.hash]));
  const oldByPath = new Map(oldFiles.map(x => [x.path, x]));
  const nextByPath = new Map(newFiles.map(x => [x.path, x]));
  const gone = oldFiles.filter(x => !nextByPath.has(x.path));
  const added = newFiles.filter(x => !oldByPath.has(x.path));
  const moved = new Map<string, { from: string; reason: string }>();
  const used = new Set<string>();
  // Only one-to-one candidates. A repeated texture hash (e.g. a blank placeholder)
  // is not evidence of a rename. Never remove a user's old file automatically.
  function match(key: (f: FileEntry) => string, reason: string) {
    function unique(files: FileEntry[]) {
      const byKey = new Map<string, string | null>();
      for (const f of files) {
        const k = resourceKind(f.path) + ':' + path.extname(f.path) + ':' + key(f);
        byKey.set(k, byKey.has(k) ? null : f.path);
      }
      return byKey;
    }
    const from = unique(gone.filter(x => !used.has(x.path)));
    const to = unique(added.filter(x => !moved.has(x.path)));
    for (const [k, name] of to) {
      const previous = from.get(k);
      if (name && previous) {
        moved.set(name, { from: previous, reason });
        used.add(previous);
      }
    }
  }
  match(x => x.hash, '内容一致，可能改名或迁移');
  match(x => path.basename(x.path), '同名但内容变化，可能迁移，需确认');
  const rows: UpgradeRow[] = [];
  for (const entry of newFiles) {
    const file = entry.path;
    const old = oldByPath.get(file);
    if (old?.hash === entry.hash) continue;
    const move = moved.get(file);
    const exists = current.has(file);
    const status = old ? 'changed' : move ? 'moved' : 'added';
    const note = [move?.reason, move && exists ? '新路径已有文件，保留现状' : '',
      review(file, before.get(move?.from ?? file), after.get(file))].filter(Boolean).join(' · ');
    rows.push({ path: file, previous: move?.from, status, note,
      inProject: exists || !!move && current.has(move.from),
      canCopy: !!move && !exists && current.has(move.from), canQueue: /\.png$/i.test(file) });
  }
  for (const entry of gone) {
    if (used.has(entry.path)) continue;
    rows.push({ path: entry.path, status: 'removed', note: '新版不再包含，保留项目原件。' + review(entry.path),
      inProject: current.has(entry.path), canCopy: false, canQueue: false });
  }
  rows.sort((a, b) => Number(b.inProject) - Number(a.inProject) || a.path.localeCompare(b.path));
  return { revision: revision([oldFiles, newFiles, project]), rows, oldCount: oldFiles.length, newCount: newFiles.length };
}

type UpgradeRequest = Extract<MaintenanceRequest, { type: 'scanUpgrade' | 'upgrade' }>;
export async function maintainUpgrade(store: ProjectStore, request: UpgradeRequest): Promise<UpgradePlan | MaintenanceResult> {
  const old = await readMaintenancePack(request.before, store.workMode);
  const next = await readMaintenancePack(request.after, store.workMode);
  const project = await store.scanSnapshotFiles();
  const plan = comparePacks(old.contents, next.contents, project);
  if (request.type === 'scanUpgrade') return plan;
  checkRevision(request.revision, plan.revision);
  const marked = new Set(request.paths);
  const items = plan.rows.filter(row => marked.has(row.path));
  if (!marked.size || items.length !== marked.size) throw Error('请重新选择需要处理的资源。');
  if (request.operation === 'copy') {
    const batch: MaintenanceBatch = { store, edits: [], label: '版本路径迁移', details: [request.before + ' → ' + request.after] };
    for (const row of items) {
      if (!row.canCopy || !row.previous) throw Error('不能迁移此路径 ' + row.path);
      const bytes = await store.readFile(row.previous);
      checkRevision(store.getFileEntry(row.previous)!.hash, hashBytes(bytes));
      batch.edits.push({ path: row.path, data: bytes, expectedHash: null });
      batch.details.push(row.previous + ' → ' + row.path);
    }
    await applyMaintenanceBatches([batch]);
    return { message: '已复制 ' + items.length + ' 项到新路径，旧文件未删除。请检查相关模型和动画引用。' };
  }
  if (request.operation !== 'queue' || items.some(row => !row.canQueue)) throw Error('绘制队列仅接收新版 PNG 贴图。');
  const saved = store.config.drawQueue;
  const queue = new Set(saved?.items ?? []);
  const blocked = [...queue].filter(p => !store.getFileEntry(p) && !next.contents.has(p));
  if (blocked.length) {
    throw Error('原队列中有 ' + blocked.length + ' 项仅旧参考包可提供。请先从原版复制或调整队列，例如 ' + blocked[0]);
  }
  const added = items.filter(x => !queue.has(x.path));
  for (const row of added) queue.add(row.path);
  if (queue.size > 50000) throw Error('加入后超过 50000 项，请缩小选择范围。');
  const previous = await store.loadReferenceManifest();
  const cache = store.getReferenceCache();
  const now = new Date().toISOString();
  const manifest: ReferenceManifest = { formatVersion: 1, nativeLayout: store.workMode, sourceKind: next.kind,
    sourcePath: path.resolve(request.after), importedAt: now, files: entries(next.contents) };
  await store.saveReferenceManifest(manifest);
  store.setReferenceCache(next.contents);
  try {
    await store.updateConfig({ drawQueue: { items: [...queue], index: saved?.index ?? 0, createdAt: now,
      compareFolder: 'textures', visibleInTree: true, source: { kind: 'reference', referencePath: manifest.sourcePath,
        referenceImportedAt: now, scope: 'custom', folder: 'textures' } } });
  } catch (error) {
    await store.saveReferenceManifest(previous);
    store.setReferenceCache(cache);
    throw error;
  }
  return { message: '已切换新版参考包并追加 ' + added.length + ' 张贴图，队列共 ' + queue.size + ' 项。', referenceChanged: true };
}
