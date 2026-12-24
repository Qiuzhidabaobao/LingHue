import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { performance } from 'node:perf_hooks';
import { ProjectStore } from '@main/services/projectStore';
import { hashBytes } from '@main/utils/hash';

let base: string, root: string, profile: string;
const opened: ProjectStore[] = [];
const track = (store: ProjectStore) => { opened.push(store); return store; };
const folder = 'assets/minecraft/textures/block';
const file = (i: number) => folder + '/texture_' + i + '.png';
const index = () => path.join(root, '.linghue', 'file-index.v1.json');
const fileBytes = Math.max(4, Number(process.env.LINGHUE_INDEX_FILE_BYTES || 4));
const data = (i: number) => Buffer.alloc(fileBytes, i % 250);
beforeEach(async () => {
  base = await fs.mkdtemp(path.join(os.tmpdir(), 'lh-index-'));
  root = path.join(base, 'pack');
  profile = path.join(base, 'profile');
  ProjectStore.setIndexCacheDirectory(profile);
});
afterEach(async () => {
  vi.restoreAllMocks();
  while (opened.length) await opened.pop()!.close();
  ProjectStore.setIndexCacheDirectory();
  if (path.dirname(base) === path.resolve(os.tmpdir()) && path.basename(base).startsWith('lh-index-')) {
    await fs.rm(base, { recursive:true, force:true });
  }
});

async function legacy(count: number) {
  const source = track(await ProjectStore.create(root, 'Performance', 46));
  await source.updateConfig({ uiState:{ ...source.config.uiState!, activePath: file(0), activeSource:'project' } });
  await source.close();
  await fs.unlink(index());
  await fs.mkdir(path.join(root, folder, 'empty'), { recursive:true });
  for (let offset=0; offset<count; offset+=32) {
    await Promise.all(Array.from({ length:Math.min(count-offset,32) }, (_,i) =>
      fs.writeFile(path.join(root,file(i+offset)), data(i+offset))));
  }
}
const interactive = async () => track(await ProjectStore.open(root, { deferIndexCheck:true }));

describe('project index', () => {
  it('opens a previous release immediately, persists the inventory, checks only changed files and exposes measured work', async () => {
    const n = Number(process.env.LINGHUE_INDEX_BENCHMARK || 240);
    await legacy(n);
    const start = performance.now();
    const cold = await interactive();
    const initial = await cold.sessionInfo({fast:true});
    const shown = performance.now();
    expect(cold.partialIndex).toBe(true);
    expect(cold.indexCheckPending).toBe(true);
    expect(initial).toMatchObject({ indexPending:true, partialIndex:true });
    expect(initial.files.map(f => f.path)).toEqual([file(0),'pack.mcmeta']);
    const first = await cold.reconcileIndex();
    const ready = performance.now();
    expect(first).toMatchObject({ changed:true, scanned:n + 1, hashed:n - 1, reused:2 });
    expect(cold.listDirectories()).toContain(folder + '/empty');
    expect(cold.partialIndex).toBe(false);
    expect(cold.indexCheckPending).toBe(false);
    expect(cold.dirty).toBe(false);
    await cold.close();
    ProjectStore.setIndexCacheDirectory(profile); // new session, no memory receipts
    const last = await fs.stat(index());
    const warmStart = performance.now();
    const fast = await interactive();
    const info = await fast.sessionInfo({fast:true});
    const restored = performance.now();
    expect(info.files).toHaveLength(n + 1);
    expect(info.directories).toContain(folder + '/empty');
    expect(fast.partialIndex).toBe(false);
    expect(fast.indexCheckPending).toBe(true);
    const a = fast.reconcileIndex(), b = fast.reconcileIndex();
    expect(a).toBe(b);
    expect(await a).toMatchObject({ changed:false, cancelled:false, hashed:0, reused:n + 1 });
    const verified = performance.now();
    expect((await fs.stat(index())).mtimeMs).toBe(last.mtimeMs);
    expect((await fast.reconcileIndex()).scanned).toBe(0);
    const original = await fs.stat(path.join(root,file(2)));
    await fs.writeFile(path.join(root,file(2)), data(64));
    await fs.utimes(path.join(root,file(2)), original.atime, original.mtime);
    await fs.unlink(path.join(root,file(3)));
    await fs.writeFile(path.join(root,file(n)), data(66));
    await fs.mkdir(path.join(root,folder,'external'));
    const deltaStart = performance.now();
    const delta = await fast.reconcileIndex(true);
    const final = performance.now();
    expect(delta).toMatchObject({ changed:true, hashed:2, reused:n - 1 });
    expect(fast.getFileEntry(file(2))?.hash).toBe(hashBytes(data(64)));
    expect(fast.getFileEntry(file(3))).toBeUndefined();
    expect(fast.listDirectories()).toContain(folder + '/external');
    const fullStart = performance.now();
    await fast.resyncIndex();
    const rebuilt = performance.now();
    if (process.env.LINGHUE_INDEX_BENCHMARK) console.log(JSON.stringify({
      files:n+1, fileBytes, partialSessionMs:shown-start, backgroundInitialMs:ready-shown, warmRestoreMs:restored-warmStart,
      unchangedBackgroundMs:verified-restored, incrementalMs:final-deltaStart, fullRescanMs:rebuilt-fullStart,
      changedHashed:delta.hashed, reused:delta.reused,
    }));
  });

  it('preserves an edit racing a check and cancels a closing project', async () => {
    await legacy(80);
    const store = await interactive();
    const checking = store.reconcileIndex();
    await store.writeFile(file(0), data(99));
    expect((await checking).cancelled).toBe(false);
    expect(store.getFileEntry(file(0))?.hash).toBe(hashBytes(data(99)));
    expect(store.listFiles().find(f => f.path === file(0))?.hash).toBe(hashBytes(data(99)));
    const next = store.reconcileIndex(true);
    await store.close();
    expect((await next).cancelled).toBe(true);
    expect((await store.reconcileIndex()).cancelled).toBe(true);
    await expect(store.writeFile(file(3),data(1))).rejects.toThrow('关闭');
  });

  it('does not trust a damaged index or a receipt from another profile', async () => {
    await legacy(4);
    await track(await ProjectStore.open(root)).close();
    const original = await fs.readFile(index(),'utf8');
    await fs.writeFile(index(), original.replace('texture_1','forged_entry'));
    const damaged = await interactive();
    expect(damaged.partialIndex).toBe(true);
    expect(damaged.getFileEntry(folder+'/forged_entry.png')).toBeUndefined();
    await damaged.reconcileIndex();
    await damaged.close();
    ProjectStore.setIndexCacheDirectory(path.join(base,'someone-else'));
    const next = await interactive();
    expect(next.partialIndex).toBe(true);
    await next.close();
  });

  it('blocks a newly introduced unsafe file, retains the old inventory on failure, and allows a retry', async () => {
    await legacy(3);
    await track(await ProjectStore.open(root)).close();
    const bad = path.join(root,folder,'bad.png');
    await fs.writeFile(bad, Buffer.from([0x7f,0x45,0x4c,0x46,0x01]));
    const store = await interactive();
    await expect(store.reconcileIndex()).rejects.toThrow('安全检查');
    expect(store.indexCheckPending).toBe(true);
    expect(store.getFileEntry(folder+'/bad.png')).toBeUndefined();
    await expect(ProjectStore.open(root)).rejects.toThrow('安全检查');
    await fs.unlink(bad);
    await store.reconcileIndex();
    expect(store.indexCheckPending).toBe(false);
  });

  it('rejects redirected metadata directories even on a cache hit',async () => {
    await legacy(3);
    await track(await ProjectStore.open(root)).close();
    const outside = path.join(base,'outside');
    await fs.mkdir(outside);
    await fs.symlink(outside,path.join(root,'.linghue','reference'),'junction');
    await expect(interactive()).rejects.toThrow('目录联接');
    expect(await fs.readdir(outside)).toEqual([]);
  });

  it('uses one reference read per session and skips the snapshot manifest in fast mode', async () => {
    const store = track(await ProjectStore.create(root,'Index',46));
    const value = { formatVersion:1, sourceKind:'folder' as const, sourcePath:base, importedAt:'2025-01-01', files:[] };
    await store.saveReferenceManifest(value);
    await store.close();
    const active = await interactive();
    const snapshots = vi.spyOn(active, 'loadSnapshotManifest');
    const reads = vi.spyOn(fs,'readFile');
    await Promise.all([active.sessionInfo({fast:true}), active.sessionInfo({fast:true}), active.loadReferenceManifest()]);
    expect(snapshots).not.toHaveBeenCalled();
    expect(reads.mock.calls.filter(([name]) => String(name).endsWith(path.join('reference','manifest.json')))).toHaveLength(1);
    await active.sessionInfo();
    expect(snapshots).toHaveBeenCalledOnce();
    await active.saveReferenceManifest({ ...value, sourcePath:root });
    expect((await active.referenceSummary())?.sourcePath).toBe(root);
    await active.saveReferenceManifest(null);
    expect(await active.referenceSummary()).toBeNull();
    expect(await active.loadReferenceManifest()).toBeNull();
  });

  it('persists app writes on close and avoids rehashing unchanged large files', async () => {
    const store = track(await ProjectStore.create(root,'Index',46));
    const payload = Buffer.alloc(1_500_000,45);
    await store.writeFile(file(1),payload);
    await store.createFolder(folder + '/extra');
    await store.close();
    const active = await interactive();
    expect(active.partialIndex).toBe(false);
    expect(active.getFileEntry(file(1))?.hash).toBe(hashBytes(payload));
    expect(active.listDirectories()).toContain(folder + '/extra');
    expect((await active.reconcileIndex()).hashed).toBe(0);
    await active.resyncIndex();
    expect(active.getFileEntry(file(1))?.hash).toBe(hashBytes(payload));
  });
});

describe('index safety during interactive opens', () => {
  it('does not replace an existing file omitted from the initial list or race two guarded text writes', async () => {
    await legacy(2);
    const original = 'assets/demo/lang/en_us.json';
    const target = 'assets/demo/lang/zh_cn.json';
    await fs.mkdir(path.join(root,'assets/demo/lang'),{ recursive:true });
    await fs.writeFile(path.join(root,original),'a');
    await fs.writeFile(path.join(root,target),'b');
    const source = track(await ProjectStore.open(root));
    await source.updateConfig({ uiState:{ ...source.config.uiState!, activePath: original } });
    await source.close();
    await fs.unlink(index());
    const view = await interactive();
    expect(view.getFileEntry(target)).toBeUndefined();
    await expect(view.writeFile(target,Buffer.from('x'))).rejects.toThrow();
    await expect(view.renameFile(original,target)).rejects.toThrow('已存在');
    await expect(view.deleteFile(target)).rejects.toThrow('待核对');
    expect(await fs.readFile(path.join(root,target),'utf8')).toBe('b');
    const guard = { projectPath: root, original: 'a' };
    const writes = await Promise.allSettled([view.writeFile(original,Buffer.from('a1'),guard),
      view.writeFile(original,Buffer.from('a2'),guard)]);
    expect(writes.map(w => w.status)).toEqual(['fulfilled','rejected']);
    expect(await fs.readFile(path.join(root,original),'utf8')).toBe('a1');
    await view.reconcileIndex();
    expect(await view.sessionInfo()).toMatchObject({ indexPending:false, partialIndex:false });
  });

  it('checks a changed active file before returning the cached list and handles a disappeared active file',async () => {
    await legacy(4);
    await track(await ProjectStore.open(root)).close();
    await fs.writeFile(path.join(root,file(0)),data(44));
    const changed = await interactive();
    expect(changed.getFileEntry(file(0))?.hash).toBe(hashBytes(data(44)));
    await changed.reconcileIndex();
    await changed.close();
    await fs.unlink(path.join(root,file(0)));
    const removed = await interactive();
    expect(removed.getFileEntry(file(0))).toBeUndefined();
    await removed.reconcileIndex();
    expect(removed.listFiles()).toHaveLength(4);
    await removed.close();
    await fs.writeFile(path.join(root,file(0)),Buffer.from([0x7f,0x45,0x4c,0x46,0x01]));
    await expect(interactive()).rejects.toThrow('安全检查');
  });

  it('refuses redirected paths used for project files, snapshots, references or the index after opening',async () => {
    const store = track(await ProjectStore.create(root,'Index',46));
    const external = path.join(base,'outside');
    await fs.mkdir(external);
    await fs.writeFile(path.join(external,'protected.txt'),'private');
    for (const rel of ['references','snapshots','reference']) {
      const local = rel === 'references' ? path.join(root, rel) : path.join(root,'.linghue',rel);
      await fs.symlink(external,local,'junction');
    }
    await expect(store.readFile('references/protected.txt')).rejects.toThrow('目录联接');
    await expect(store.writeFile('references/protected.txt',data(3))).rejects.toThrow('目录联接');
    await expect(store.loadSnapshotManifest()).rejects.toThrow('目录联接');
    await expect(store.saveSnapshotManifest({formatVersion:1,snapshots:[]})).rejects.toThrow('目录联接');
    await expect(store.saveReferenceManifest(null)).rejects.toThrow('目录联接');
    await expect(store.reconcileIndex(true)).rejects.toThrow('目录联接');
    expect(await fs.readdir(external)).toEqual(['protected.txt']);
    expect(await fs.readFile(path.join(external,'protected.txt'),'utf8')).toBe('private');
  });
});
