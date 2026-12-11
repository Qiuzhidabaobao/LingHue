import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HomeService } from '../src/main/services/homeService';
import { ProjectStore } from '../src/main/services/projectStore';
import {
  buildCsvReport,
  buildHtmlReport,
  createSnapshot,
  deleteSnapshot,
  diffSnapshot,
  exportReport,
  garbageCollectBlobs,
  readSnapshotFile,
  restoreAll,
  restoreFile,
} from '../src/main/services/snapshotService';

const A = 'assets/minecraft/textures/block/a.png';
const B = 'assets/minecraft/textures/block/b.png';
const C = 'assets/minecraft/textures/block/c.png';
const D = 'assets/minecraft/textures/block/d.png';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function bytes(value: string): Uint8Array {
  return encoder.encode(value);
}

function text(value: Uint8Array): string {
  return decoder.decode(value);
}

describe('snapshotService', () => {
  let tempRoot!: string;
  let store!: ProjectStore;

  beforeEach(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'linghue-snapshot-test-'));
    store = await ProjectStore.create(path.join(tempRoot, 'project.mcproj'), 'snapshot-test');
  });

  afterEach(async () => {
    if (store) await store.close();
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  it('自动快照只在磁盘文件变化时递增版本，外部删除也能识别', async () => {
    await store.writeFile(A, bytes('A-v1'));
    expect((await createSnapshot(store, '自动导出', true))?.packVersion).toBe('v1.1');
    expect(await createSnapshot(store, '自动导出', true)).toBeNull();
    expect(store.config.packVersion).toBe('v1.1');
    expect((await store.loadSnapshotManifest()).snapshots).toHaveLength(1);
    await fs.rm(path.join(store.filePath, A));
    expect((await createSnapshot(store, '自动导出', true))?.packVersion).toBe('v1.2');
    expect(await createSnapshot(store, '自动导出', true)).toBeNull();
  });

  it('以快照为基准给出新增 / 修改 / 删除 / 未变三态与计数', async () => {
    await store.writeFile(A, bytes('A-v1'));
    await store.writeFile(B, bytes('B-v1'));
    await store.writeFile(C, bytes('C-v1'));
    const meta = await createSnapshot(store, '初始快照');
    expect(meta.packVersion).toBe('v1.1');
    expect(store.config.packVersion).toBe('v1.1');
    const mcmeta = JSON.parse(await fs.readFile(path.join(store.filePath, 'pack.mcmeta'), 'utf8'));
    expect(mcmeta.pack.version).toBe('v1.1');
    expect(mcmeta.pack.game_version).toBe('1.21.4');
    // 3 textures + pack.mcmeta (always snapshotted so format changes roll back too)
    expect(meta.fileCount).toBe(4);

    await store.writeFile(A, bytes('A-v2-longer'));
    await store.deleteFile(B);
    await store.writeFile(D, bytes('D-v1'));

    const diff = await diffSnapshot(store, meta.id);
    expect(diff.snapshotId).toBe(meta.id);
    expect(diff.note).toBe('初始快照');
    expect(diff.counts).toEqual({ added: 1, modified: 1, deleted: 1, unchanged: 2 });

    const byPath = new Map(diff.entries.map((entry) => [entry.path, entry]));
    expect(byPath.get(A)?.status).toBe('modified');
    expect(byPath.get(B)?.status).toBe('deleted');
    expect(byPath.get(C)?.status).toBe('unchanged');
    expect(byPath.get(D)?.status).toBe('added');

    // Unchanged entries are still returned so the renderer can offer a toggle.
    expect(diff.entries).toHaveLength(5);
    expect(byPath.get(C)?.beforeHash).toBe(byPath.get(C)?.afterHash);
    expect(byPath.get(B)?.afterHash).toBeUndefined();
    expect(byPath.get(D)?.beforeHash).toBeUndefined();
    expect(byPath.get(A)?.beforeSize).not.toBe(byPath.get(A)?.afterSize);
  });

  it('restoreFile 将单个文件内容恢复为快照版本', async () => {
    await store.writeFile(A, bytes('original-content'));
    const meta = await createSnapshot(store, 'base');
    await store.writeFile(A, bytes('edited-content'));

    const entry = await restoreFile(store, meta.id, A);
    expect(text(await store.readFile(A))).toBe('original-content');
    expect(entry.path).toBe(A);
    expect(text(await readSnapshotFile(store, meta.id, A))).toBe('original-content');

    const diff = await diffSnapshot(store, meta.id);
    expect(diff.counts).toEqual({ added: 0, modified: 0, deleted: 0, unchanged: 2 });
  });

  it('restoreAll 后 source 文件集合与快照完全一致', async () => {
    await store.writeFile(A, bytes('A-v1'));
    await store.writeFile(B, bytes('B-v1'));
    const meta = await createSnapshot(store, 'base');
    const expected = store.listFiles().map((file) => ({ ...file }));

    await store.writeFile(A, bytes('A-v2'));
    await store.deleteFile(B);
    await store.writeFile(C, bytes('C-v1'));
    expect(store.listFiles()).toHaveLength(3);

    await restoreAll(store, meta.id);
    const actual = store.listFiles();
    expect(actual.map((file) => file.path)).toEqual(expected.map((file) => file.path));
    expect(actual.map((file) => file.hash)).toEqual(expected.map((file) => file.hash));
    expect(text(await store.readFile(A))).toBe('A-v1');
    expect(text(await store.readFile(B))).toBe('B-v1');
    await expect(store.readFile(C)).rejects.toThrow();
  });

  it('保留恢复前的项目，并保留当前项目的快照历史', async () => {
    await store.writeFile(A, bytes('snapshot'));
    const snapshot = await createSnapshot(store, 'base');
    await store.writeFile(A, bytes('working copy'));
    await fs.writeFile(path.join(store.root, '.local-note'), 'metadata');

    await restoreAll(store, snapshot.id);

    const backup = (await fs.readdir(tempRoot)).find((entry) => entry.startsWith('.linghue-snapshot-backup-'));
    expect(backup).toBeDefined();
    expect(await fs.readFile(path.join(tempRoot, backup!, path.basename(store.root), A), 'utf8')).toBe('working copy');
    expect(text(await store.readFile(A))).toBe('snapshot');
    expect(text(await readSnapshotFile(store, snapshot.id, A))).toBe('snapshot');
    expect(await fs.readFile(path.join(store.root, '.local-note'), 'utf8')).toBe('metadata');
  });

  it.each([false, true])('恢复替换失败时保留原项目（需要重新打开：%s）', async (interrupted) => {
    await store.writeFile(A, bytes('snapshot'));
    const snapshot = await createSnapshot(store, 'base');
    await store.writeFile(A, bytes('working copy'));
    const root = store.root;
    const home = new HomeService(path.join(tempRoot, 'user-data'));
    await home.record({ path: root, name: 'snapshot-test' });
    const rename = fs.rename;
    const mock = vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      const source = path.basename(String(from));
      if (String(to) === root && (source === 'staging' || (interrupted && source === 'original'))) {
        throw new Error('模拟目录替换失败');
      }
      await rename(from, to);
    });
    try {
      await expect(restoreAll(store, snapshot.id)).rejects.toThrow(interrupted ? '原项目保存在' : '模拟目录替换失败');
    } finally {
      mock.mockRestore();
    }

    if (interrupted) {
      await expect(fs.stat(root)).rejects.toMatchObject({ code: 'ENOENT' });
      expect(home.state().recents[0]?.available).toBe(true);
      await store.close();
      store = await ProjectStore.open(root);
    }
    expect(text(await store.readFile(A))).toBe('working copy');
    expect(text(await readSnapshotFile(store, snapshot.id, A))).toBe('snapshot');
  });

  it('拒绝损坏的快照内容并保留当前项目', async () => {
    const original = await store.writeFile(A, bytes('snapshot'));
    const snapshot = await createSnapshot(store, 'base');
    await store.writeFile(A, bytes('working copy'));
    await fs.writeFile(path.join(store.blobsDir, original.hash), 'corrupted');

    await expect(restoreAll(store, snapshot.id)).rejects.toThrow('快照文件校验失败');
    expect(text(await store.readFile(A))).toBe('working copy');
  });

  it('新快照保留旧版本，共用未变更的内容块', async () => {
    await store.writeFile(A, bytes('identical-content'));
    await store.writeFile(B, bytes('identical-content'));
    const first = await createSnapshot(store, 'first');
    expect(first.packVersion).toBe('v1.1');

    let blobNames = await fs.readdir(store.blobsDir);
    // identical-content + pack.mcmeta
    expect(blobNames).toHaveLength(2);

    await store.writeFile(A, bytes('new-content'));
    const second = await createSnapshot(store, 'second');
    expect(second.packVersion).toBe('v1.2');

    blobNames = await fs.readdir(store.blobsDir);
    // Shared texture content is stored once; both pack.mcmeta versions are retained.
    expect(blobNames).toHaveLength(4);

    const manifest = await store.loadSnapshotManifest();
    expect(manifest.snapshots.map((snapshot) => snapshot.id)).toEqual([first.id, second.id]);

    const secondRecord = manifest.snapshots[1]!;
    expect(new Set(secondRecord.files.map((file) => file.hash)).size).toBe(3);
    for (const hash of new Set(secondRecord.files.map((file) => file.hash))) {
      expect(await store.hasBlob(hash)).toBe(true);
    }
    expect(text(await readSnapshotFile(store, first.id, A))).toBe('identical-content');
    expect((await diffSnapshot(store, first.id)).entries.find((entry) => entry.path === A)?.status).toBe('modified');
    await restoreFile(store, first.id, A);
    expect(text(await store.readFile(A))).toBe('identical-content');

    await restoreAll(store, first.id);
    expect(text(await readSnapshotFile(store, second.id, A))).toBe('new-content');
  });

  it('CSV 带 BOM 且包含路径与状态，HTML 为深色报告并含摘要', async () => {
    await store.writeFile(A, bytes('A-v1'));
    await store.writeFile(B, bytes('B-v1'));
    await store.writeFile(D, bytes('D-v1'));
    const meta = await createSnapshot(store, 'base');
    await store.writeFile(A, bytes('A-v2'));
    await store.deleteFile(B);
    await store.writeFile(C, bytes('C-v1'));

    const diff = await diffSnapshot(store, meta.id);
    expect(diff.counts.unchanged).toBe(2);
    const csv = buildCsvReport(diff);
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv).toContain(A);
    expect(csv).toContain('modified');
    expect(csv).toContain('deleted');
    expect(csv).toContain(C);
    expect(csv).toContain('\r\n');
    // Unchanged files are part of the diff result (UI toggle) but not the report.
    expect(csv).not.toContain(D);

    const html = buildHtmlReport(diff);
    expect(html).toContain('<!DOCTYPE html>');
    expect(html).toContain('快照差异报告');
    expect(html).toContain(meta.id);
    expect(html).toContain(A);
    expect(html).toContain('修改');
    expect(html).toContain('删除');
    expect(html).toContain('新增');
    expect(html).toContain('未变');
    expect(html).toContain('生成于');
    expect(html).toContain('仅列出');
    expect(html).toContain('background: #14161c');
    expect(html).not.toContain(D);

    const csvPath = path.join(tempRoot, 'diff.csv');
    const htmlPath = path.join(tempRoot, 'diff.html');
    await exportReport(store, meta.id, 'csv', csvPath);
    await exportReport(store, meta.id, 'html', htmlPath);
    expect(await fs.readFile(csvPath, 'utf8')).toContain(A);
    expect(await fs.readFile(htmlPath, 'utf8')).toContain('快照差异报告');
    await expect(exportReport(store, meta.id, 'csv', '   ')).rejects.toThrow('导出路径为空');
  });

  it('删除最新快照只回收其独占内容，保留其他快照和项目文件', async () => {
    await store.writeFile(A, bytes('A-v1'));
    await store.writeFile(B, bytes('B-v1'));
    await store.writeFile(C, bytes('shared-content'));
    const first = await createSnapshot(store, 'first');

    await store.writeFile(A, bytes('A-v2'));
    await store.writeFile(B, bytes('B-v2'));
    const second = await createSnapshot(store, 'second');

    const manifest = await store.loadSnapshotManifest();
    expect(manifest.snapshots).toHaveLength(2);
    expect(await fs.readdir(store.blobsDir)).toHaveLength(7);

    // An orphan blob (e.g. left by an interrupted snapshot) is collected, while
    // every blob referenced by the remaining snapshot survives.
    await fs.writeFile(path.join(store.blobsDir, 'orphan-hash'), bytes('orphan'));
    expect(await garbageCollectBlobs(store)).toBe(1);

    await deleteSnapshot(store, second.id);
    expect(await fs.readdir(store.blobsDir)).toHaveLength(4);
    expect(text(await readSnapshotFile(store, first.id, A))).toBe('A-v1');
    expect(text(await readSnapshotFile(store, first.id, C))).toBe('shared-content');
    await expect(diffSnapshot(store, second.id)).rejects.toThrow('快照不存在');

    // Deleting the baseline never touches the project's own files.
    expect(text(await store.readFile(A))).toBe('A-v2');
    expect(text(await store.readFile(B))).toBe('B-v2');
    expect(text(await store.readFile(C))).toBe('shared-content');
  });
});
