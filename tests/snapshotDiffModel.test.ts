import { describe, expect, it } from 'vitest';
import type { DiffEntry } from '@shared/types';
import {
  buildDiffTree,
  collectDirPaths,
  filterDiffEntries,
  flattenDiffTree,
  formatBytes,
  statusLabel,
  type DiffFilterState,
} from '../src/renderer/components/diff/diffModel';

function entry(
  path: string,
  status: DiffEntry['status'],
  beforeSize?: number,
  afterSize?: number,
): DiffEntry {
  return {
    path,
    status,
    beforeHash: status === 'added' ? undefined : `before-${path}`,
    afterHash: status === 'deleted' ? undefined : `after-${path}`,
    beforeSize,
    afterSize,
  };
}

const ALL_VISIBLE: DiffFilterState = {
  status: 'all',
  query: '',
  showUnchanged: true,
  onlyUnchanged: false,
};

describe('diffModel', () => {
  const entries: DiffEntry[] = [
    entry('assets/a.png', 'added', undefined, 12),
    entry('assets/minecraft/textures/block/a.png', 'modified', 10, 30),
    entry('assets/minecraft/textures/block/b.png', 'deleted', 8),
    entry('assets/minecraft/textures/block/c.png', 'unchanged', 7, 7),
  ];

  it('按状态 / 路径过滤，默认隐藏未变项', () => {
    expect(filterDiffEntries(entries, { ...ALL_VISIBLE, showUnchanged: false })).toHaveLength(3);

    const unchanged = filterDiffEntries(entries, {
      ...ALL_VISIBLE,
      showUnchanged: false,
      onlyUnchanged: true,
    });
    expect(unchanged.map((item) => item.path)).toEqual(['assets/minecraft/textures/block/c.png']);

    expect(
      filterDiffEntries(entries, { ...ALL_VISIBLE, status: 'modified' }).map((item) => item.path),
    ).toEqual(['assets/minecraft/textures/block/a.png']);
    expect(filterDiffEntries(entries, { ...ALL_VISIBLE, query: 'BLOCK' })).toHaveLength(3);
    expect(filterDiffEntries(entries, { ...ALL_VISIBLE, query: 'assets/a' })).toHaveLength(1);
  });

  it('构建目录树并聚合每层的新增 / 修改 / 删除 / 未变计数', () => {
    const tree = buildDiffTree(entries);
    expect(tree.total).toBe(4);
    expect(tree.counts).toEqual({ added: 1, modified: 1, deleted: 1, unchanged: 1 });

    const assets = tree.children[0];
    expect(assets.kind).toBe('dir');
    if (assets.kind !== 'dir') return;
    expect(assets.children.map((child) => child.name)).toEqual(['minecraft', 'a.png']);

    const paths = collectDirPaths(tree);
    expect(paths).toEqual([
      'assets',
      'assets/minecraft',
      'assets/minecraft/textures',
      'assets/minecraft/textures/block',
    ]);
  });

  it('只为展开的分支生成行，并支持折叠目录', () => {
    const tree = buildDiffTree(entries);
    const expanded = flattenDiffTree(tree, new Set());
    expect(expanded.filter((row) => row.kind === 'dir')).toHaveLength(4);
    expect(expanded.filter((row) => row.kind === 'file')).toHaveLength(4);
    expect(expanded).toHaveLength(8);

    const collapsed = flattenDiffTree(tree, new Set(['assets/minecraft/textures/block']));
    expect(collapsed.filter((row) => row.kind === 'dir')).toHaveLength(4);
    expect(collapsed.filter((row) => row.kind === 'file')).toHaveLength(1);
    expect(collapsed.some((row) => row.kind === 'more')).toBe(false);
  });

  it('限制单目录 500 行并给出未渲染提示', () => {
    const many: DiffEntry[] = Array.from({ length: 600 }, (_, index) =>
      entry(`assets/minecraft/textures/block/t${index}.png`, 'modified', index, index + 1),
    );
    const tree = buildDiffTree(many);
    const rows = flattenDiffTree(tree, new Set(), 1200, 500);
    expect(rows.filter((row) => row.kind === 'file')).toHaveLength(500);
    const more = rows.filter((row) => row.kind === 'more');
    expect(more).toHaveLength(1);
    expect(more[0].kind === 'more' ? more[0].hidden : 0).toBe(100);
  });

  it('限制总渲染行数（数千条差异不会一次性全部渲染）', () => {
    const many: DiffEntry[] = Array.from({ length: 2000 }, (_, index) =>
      entry(`assets/minecraft/textures/${index % 2 === 0 ? 'block' : 'item'}/t${index}.png`, 'added', undefined, index),
    );
    const tree = buildDiffTree(many);
    const rows = flattenDiffTree(tree, new Set(), 100, 500);
    expect(rows.filter((row) => row.kind === 'file')).toHaveLength(100);
    const hidden = rows.reduce((sum, row) => (row.kind === 'more' ? sum + row.hidden : sum), 0);
    expect(hidden).toBe(1900);
  });

  it('提供中文状态名与大小描述', () => {
    expect(statusLabel('added')).toBe('新增');
    expect(statusLabel('modified')).toBe('修改');
    expect(statusLabel('deleted')).toBe('删除');
    expect(statusLabel('unchanged')).toBe('未变');
    expect(formatBytes(undefined)).toBe('—');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2.0 KB');
  });
});
