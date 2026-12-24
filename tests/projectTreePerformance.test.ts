import { describe, expect, it } from 'vitest';
import {
  buildTree, collectTextureEntries, collectTreeRows, treeThumbnailKey, visibleTreeWindow,
} from '@renderer/components/projectTreeUtils';
import { applyRangeSelection } from '@renderer/utils/rangeSelection';

const file = (path: string, hash = path) => ({ path, hash, size: 32 });

describe('project directory rendering', () => {
  it('sorts directories first, keeps empty folders and counts nested files once', () => {
    const tree = buildTree([file('b.png'), file('a/b.png'), file('a/c/z.png'), file('a/a.png')], undefined,
      ['a/c', 'a/empty', 'a/c', 'other']);
    expect(tree.count).toBe(4);
    expect(tree.children.map(node => [node.name, node.count])).toEqual([['a', 3], ['other', 0], ['b.png', 1]]);
    const { rows, paths } = collectTreeRows(tree, new Set(['a']));
    expect(rows.map(row => [row.node.name, row.depth])).toEqual([
      ['a', 0], ['c', 1], ['empty', 1], ['a.png', 1], ['b.png', 1], ['other', 0], ['b.png', 0],
    ]);
    expect(paths).toEqual(['a/a.png', 'a/b.png', 'b.png']);
  });

  it('keeps canonical paths for mapped export names and Shift selection, even on collisions', () => {
    const files = [file('assets/old.png'), file('assets/new.png')];
    const mapped = new Map(files.map(item => [item.path, 'textures/same.png']));
    const tree = buildTree(files, mapped);
    const { paths } = collectTreeRows(tree, new Set(['textures']));
    expect(paths).toEqual(files.map(entry => entry.path));
    expect(applyRangeSelection(paths, { anchor: paths[0], selected: [paths[0]] }, paths[1],
      { ctrlKey: false, shiftKey: true, metaKey: false }).selected).toEqual(paths);
  });

  it('keeps the full logical selection order of a wide directory while mounting at most a viewport and buffer', () => {
    const files = Array.from({ length: 25_000 }, (_, i) => file('textures/' + String(i).padStart(5, '0') + '.png'));
    const { rows, paths } = collectTreeRows(buildTree(files), new Set(['textures']));
    expect(rows.length).toBe(files.length + 1);
    expect(paths[24_999]).toBe('textures/24999.png');
    for (const rowHeight of [22, 23]) {
      for (const scroll of [-1, 0, 321_765, 9_999_999]) {
        const { start, end, before, after } = visibleTreeWindow(rows.length, scroll, 640, rowHeight);
        expect(start).toBeGreaterThanOrEqual(0);
        expect(end - start).toBeLessThanOrEqual(51);
        expect(end - start).toBeGreaterThan(25);
        expect(before + after + (end - start) * rowHeight).toBe(rows.length * rowHeight);
        if (scroll === 321_765) {
          expect(before).toBeLessThan(scroll);
          expect(end * rowHeight).toBeGreaterThan(scroll + 640);
        }
      }
    }
    expect(visibleTreeWindow(3, 1000, 640, 23)).toEqual({ start: 0, end: 3, before: 0, after: 0 });
  });

  it('does not reuse a stale image across projects, external edits or reference switches', () => {
    const entry = collectTextureEntries([file('a.png', 'hash1')])[0];
    expect(entry.hash).toBe('hash1');
    const key = treeThumbnailKey('A', 'project', entry.path, entry.hash!);
    expect(key).not.toEqual(treeThumbnailKey('A', 'reference', 'a.png', 'hash1'));
    expect(key).not.toEqual(treeThumbnailKey('B', 'project', 'a.png', 'hash1'));
    expect(key).not.toEqual(treeThumbnailKey('A', 'project', 'a.png', 'hash2'));
  });
});
