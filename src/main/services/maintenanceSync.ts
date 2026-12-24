import path from 'node:path';
import { syncState, type MaintenanceRequest, type MaintenanceResult, type SyncBaseline, type SyncPlan, type SyncRow } from '@shared/maintenance';
import type { Edition, VersionData } from '@shared/types';
import { mapExportPath } from '@shared/export/pathMap';
import { hashBytes } from '../utils/hash';
import { resolveBedrockTexture, type ExportContext } from './exportEngine';
import { convertLangBytes } from './langFile';
import { applyMaintenanceBatches, type MaintenanceBatch, checkRevision, ensureNoSavedDrafts, revision } from './maintenanceBackup';
import { bedrockSyncable, javaSyncable, readSyncBaseline, saveSyncBaseline, validPair } from './maintenanceBaseline';
import { ensureWorkModeStore, mirrorRootFor, readConversionRecord, reverseBedrockPath } from './workMode';
import { resolvePackFile } from './packSecurity';
import type { ProjectStore } from './projectStore';

type SyncRequest = Extract<MaintenanceRequest, { type: 'scanSync' | 'sync' }>;
type Pair = Record<Edition, ProjectStore>;
const other = (mode: Edition) => mode === 'java' ? 'bedrock' : 'java';
const unsupported = (mode: Edition, file: string, note: string): SyncRow => ({
  java: mode === 'java' ? file : '', bedrock: mode === 'bedrock' ? file : '',
  javaHash: null, bedrockHash: null, state: 'unsupported', note,
});

async function inspect(pair: Pair, mirror: string, versions: VersionData, context: ExportContext, warnings: string[]) {
  const record = await readConversionRecord(mirror);
  const previous = await readSyncBaseline(mirror);
  const bases = new Map(previous.map(b => [b.java, b]));
  const paths = new Map<string, string>();
  const used = new Set<string>();
  const rows: SyncRow[] = [];
  function add(java: string, bedrock: string) {
    if (paths.has(java) || !validPair({ java, bedrock, javaHash: null, bedrockHash: null })) return;
    paths.set(java, bedrock);
    used.add(bedrock);
  }
  for (const b of previous) add(b.java, b.bedrock);
  for (const file of record?.files ?? []) {
    if (!file.source || !file.target) continue;
    if (record?.sourceMode === 'java') add(file.source, file.target);
    else add(file.target, file.source);
  }
  const javaFiles = await pair.java.scanSnapshotFiles();
  const bedrockFiles = await pair.bedrock.scanSnapshotFiles();
  for (const { path: file } of javaFiles) {
    if (!javaSyncable(file)) {
      if (file !== 'pack.mcmeta') rows.push(unsupported('java', file, 'Java 专用或需要手动转换'));
      continue;
    }
    if (paths.has(file)) continue;
    const target = mapExportPath(file, { edition: 'bedrock', versionId: record?.targetVersion ?? '', versions });
    if (!target.dropped) add(file, resolveBedrockTexture(file, target.path, context.bedrockVanilla?.index ?? null).outputPath);
  }
  for (const { path: file } of bedrockFiles) {
    if (used.has(file)) continue;
    const candidate = bedrockSyncable(file) ? reverseBedrockPath(file) : null;
    if (candidate) add(candidate, file);
    if (!used.has(file) && file !== 'manifest.json') rows.push(unsupported('bedrock', file, '基岩专用、图集或没有唯一 Java 路径'));
  }
  const counts = new Map<string, number>();
  const existing = (store: ProjectStore) => new Map(store.listFiles().map(f => [f.path.toLowerCase(), f.path]));
  const javaLower = existing(pair.java);
  const bedrockLower = existing(pair.bedrock);
  for (const target of paths.values()) counts.set(target.toLowerCase(), 1 + (counts.get(target.toLowerCase()) ?? 0));
  for (const [java, bedrock] of paths) {
    const javaHash = pair.java.getFileEntry(java)?.hash ?? null;
    const bedrockHash = pair.bedrock.getFileEntry(bedrock)?.hash ?? null;
    if (!javaHash && !bedrockHash) continue;
    const base = bases.get(java);
    const ambiguous = counts.get(bedrock.toLowerCase()) !== 1 ||
      (javaLower.get(java.toLowerCase()) ?? java) !== java || (bedrockLower.get(bedrock.toLowerCase()) ?? bedrock) !== bedrock;
    const state = ambiguous ? 'unsupported' : syncState(base, javaHash, bedrockHash);
    let note = ambiguous ? '路径冲突，需手工处理' :
      state === 'conflict' ? !base ? '缺少逐文件同步记录，两端内容不同' :
      !javaHash || !bedrockHash ? '一端已删除，只能手动恢复或保持独立' : '两端都已修改，请指定保留哪一端' : '';
    if (/\.lang$/i.test(bedrock)) note += ' 语言格式转换可能不保留注释。';
    rows.push({ java, bedrock, javaHash, bedrockHash, state, note });
  }
  const priority = { conflict: 0, java: 1, bedrock: 2, independent: 3, unsupported: 4, same: 5 };
  rows.sort((a, b) => priority[a.state] - priority[b.state] || (a.java || a.bedrock).localeCompare(b.java || b.bedrock));
  const plan: SyncPlan = { rows, revision: revision([previous, rows]), warnings };
  return { plan, bases };
}

export async function maintainSync(
  active: ProjectStore, request: SyncRequest, versions: VersionData, context: ExportContext = {},
): Promise<SyncPlan | MaintenanceResult> {
  const target = other(active.workMode);
  const parent = active.config.modePairPath;
  const derived = !!parent && path.relative(mirrorRootFor(parent, active.workMode), active.root) === '';
  const original = derived ? parent : active.root;
  const mirror = mirrorRootFor(original, derived ? active.workMode : target);
  await resolvePackFile(original, path.relative(original, mirror).replace(/\\/g, '/') + '/.linghue');
  const peer = await ensureWorkModeStore(active, target, versions, context);
  try {
    if (peer.store.workMode !== target || path.relative(peer.store.root, derived ? original : mirror)) {
      throw Error('工作目录未正确配对，请检查项目。');
    }
    const pair: Pair = active.workMode === 'java' ? { java: active, bedrock: peer.store } : { bedrock: active, java: peer.store };
    const { plan, bases } = await inspect(pair, mirror, versions, context, peer.warnings);
    if (request.type === 'scanSync') return plan;
    checkRevision(request.revision, plan.revision);
    const choices = new Map(request.choices.map(row => [row.java, row.choice]));
    if (!choices.size || choices.size !== request.choices.length) throw Error('请重新选择同步项。');
    const batches: Record<Edition, MaintenanceBatch> = {
      java: { store: pair.java, edits: [], label: '基岩 → Java', details: [] },
      bedrock: { store: pair.bedrock, edits: [], label: 'Java → 基岩', details: [] },
    };
    await ensureNoSavedDrafts(pair.java, plan.rows.filter(row => choices.get(row.java) === 'java').map(row => row.java));
    await ensureNoSavedDrafts(pair.bedrock, plan.rows.filter(row => choices.get(row.java) === 'bedrock').map(row => row.bedrock));
    let flags = 0;
    for (const row of plan.rows) {
      const { java, bedrock, javaHash, bedrockHash, state } = row;
      if (state === 'unsupported') continue;
      const choice = choices.get(java);
      if (!choice) {
        if (state === 'same') bases.set(java, { java, bedrock, javaHash, bedrockHash });
        continue;
      }
      choices.delete(java);
      const base: SyncBaseline = { java, bedrock, javaHash, bedrockHash };
      if (choice === 'independent') {
        base.independent = true;
        flags++;
      } else if (choice === 'reconnect' && state === 'independent') {
        // An unlinked pair has no safe common baseline after independent edits.
        bases.delete(java);
        flags++;
        continue;
      } else if ((choice === 'java' || choice === 'bedrock') && state !== 'independent' && state !== 'same') {
        const destination = other(choice);
        const source = row[choice];
        const file = row[destination];
        const expected = choice === 'java' ? javaHash : bedrockHash;
        if (!expected) throw Error('源文件已删除，不能同步 ' + source);
        const bytes = await pair[choice].readFile(source);
        checkRevision(expected, hashBytes(bytes));
        const data = convertLangBytes(source, file, bytes);
        const batch = batches[destination];
        batch.edits.push({ path: file, expectedHash: destination === 'java' ? javaHash : bedrockHash, data });
        batch.details.push(source + ' → ' + file);
        if (destination === 'java') base.javaHash = hashBytes(data);
        else base.bedrockHash = hashBytes(data);
      } else throw Error('同步项已失效，请重新扫描 ' + java);
      bases.set(java, base);
    }
    if (choices.size) throw Error('存在不可同步的路径');
    await applyMaintenanceBatches(Object.values(batches), () => saveSyncBaseline(mirror, [...bases.values()]));
    return { message: '写入 Java ' + batches.java.edits.length + ' 项，基岩 ' + batches.bedrock.edits.length +
      ' 项，更新关联 ' + flags + ' 项。备份位于各自的工作目录。' };
  } finally {
    await peer.store.close();
  }
}
