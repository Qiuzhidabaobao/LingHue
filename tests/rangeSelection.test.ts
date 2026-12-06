import { describe, expect, it } from 'vitest';
import {
  applyRangeSelection,
  pruneRangeSelection,
  type RangeSelectionState,
  type SelectionModifiers,
} from '../src/renderer/utils/rangeSelection';

const ORDER = ['a', 'b', 'c', 'd', 'e'] as const;

/** No modifier keys pressed. */
const PLAIN: SelectionModifiers = { shiftKey: false, ctrlKey: false, metaKey: false };
const SHIFT: SelectionModifiers = { shiftKey: true, ctrlKey: false, metaKey: false };
const CTRL: SelectionModifiers = { shiftKey: false, ctrlKey: true, metaKey: false };
const META: SelectionModifiers = { shiftKey: false, ctrlKey: false, metaKey: true };

function state(selected: string[], anchor: string | null): RangeSelectionState {
  return { selected, anchor };
}

describe('applyRangeSelection — 普通点击', () => {
  it('只选当前项并把锚点移到该项', () => {
    expect(applyRangeSelection(ORDER, state(['a', 'b', 'c'], 'a'), 'd', PLAIN)).toEqual(
      state(['d'], 'd'),
    );
  });

  it('从空选择开始也得到单项结果', () => {
    expect(applyRangeSelection(ORDER, state([], null), 'c', PLAIN)).toEqual(state(['c'], 'c'));
  });
});

describe('applyRangeSelection — Ctrl / Cmd 多选', () => {
  it('点击未选中项时追加，selected 按可见顺序排列', () => {
    const first = applyRangeSelection(ORDER, state([], null), 'a', PLAIN);
    const second = applyRangeSelection(ORDER, first, 'e', CTRL);
    const third = applyRangeSelection(ORDER, second, 'c', CTRL);
    // 追加顺序是 a → e → c，但结果必须按列表顺序 a, c, e。
    expect(third.selected).toEqual(['a', 'c', 'e']);
    expect(third.anchor).toBe('a');
  });

  it('再次点击已选中项时移除该项，锚点保持不变', () => {
    const next = applyRangeSelection(ORDER, state(['a', 'c', 'e'], 'a'), 'c', CTRL);
    expect(next).toEqual(state(['a', 'e'], 'a'));
  });

  it('macOS Cmd（metaKey）与 Ctrl 行为一致', () => {
    expect(applyRangeSelection(ORDER, state(['a'], 'a'), 'b', META)).toEqual(
      state(['a', 'b'], 'a'),
    );
  });

  it('取消最后一项后得到空选择，锚点仍保留', () => {
    expect(applyRangeSelection(ORDER, state(['a'], 'a'), 'a', CTRL)).toEqual(state([], 'a'));
  });
});

describe('applyRangeSelection — Shift 连选', () => {
  it('正向连选包含首尾两项，selected 按可见顺序', () => {
    expect(applyRangeSelection(ORDER, state(['b'], 'b'), 'd', SHIFT)).toEqual(
      state(['b', 'c', 'd'], 'b'),
    );
  });

  it('反向连选同样包含首尾两项', () => {
    expect(applyRangeSelection(ORDER, state(['d'], 'd'), 'b', SHIFT)).toEqual(
      state(['b', 'c', 'd'], 'd'),
    );
  });

  it('点击锚点自身时只选该项', () => {
    expect(applyRangeSelection(ORDER, state(['c'], 'c'), 'c', SHIFT)).toEqual(state(['c'], 'c'));
  });

  it('Shift 连选会替换此前的多选范围', () => {
    const next = applyRangeSelection(ORDER, state(['a', 'e'], 'c'), 'd', SHIFT);
    expect(next.selected).toEqual(['c', 'd']);
    expect(next.anchor).toBe('c');
  });

  it('连续 Shift 点击都以锚点为起点，而不是以上一次 Shift 终点为起点', () => {
    const first = applyRangeSelection(ORDER, state(['b'], 'b'), 'd', SHIFT);
    const second = applyRangeSelection(ORDER, first, 'e', SHIFT);
    expect(second.selected).toEqual(['b', 'c', 'd', 'e']);
    expect(second.anchor).toBe('b');
  });
});

describe('applyRangeSelection — 锚点不可见 / 跨筛选退化', () => {
  it('锚点被筛选掉后 Shift 点击退化为单选，并重设锚点', () => {
    const filtered = ['c', 'd', 'e'];
    const next = applyRangeSelection(filtered, state([], 'a'), 'e', SHIFT);
    expect(next).toEqual(state(['e'], 'e'));
  });

  it('锚点为 null 时 Shift 点击同样退化为单选', () => {
    expect(applyRangeSelection(ORDER, state([], null), 'c', SHIFT)).toEqual(state(['c'], 'c'));
  });

  it('目标项不在可见顺序中时保持原状态（同一个引用）', () => {
    const current = state(['a', 'b'], 'a');
    expect(applyRangeSelection(['a', 'b'], current, 'z', PLAIN)).toBe(current);
    expect(applyRangeSelection(['a', 'b'], current, 'z', SHIFT)).toBe(current);
    expect(applyRangeSelection(['a', 'b'], current, 'z', CTRL)).toBe(current);
  });

  it('过滤后 Ctrl 切换只保留可见项', () => {
    // b 已被筛选掉：Ctrl 点击 a 时结果里不能再带回 b。
    const next = applyRangeSelection(['a', 'c'], state(['a', 'b'], 'b'), 'c', CTRL);
    expect(next).toEqual(state(['a', 'c'], 'b'));
  });

  it('可见顺序有重复 id 时按首次出现去重', () => {
    const first = applyRangeSelection(['a', 'b', 'a'], state([], null), 'a', PLAIN);
    expect(applyRangeSelection(['a', 'b', 'a'], first, 'b', SHIFT)).toEqual(
      state(['a', 'b'], 'a'),
    );
  });
});

describe('pruneRangeSelection', () => {
  it('只保留仍可见的项，锚点消失时清空', () => {
    expect(pruneRangeSelection(['b', 'c'], state(['a', 'b', 'c'], 'a'))).toEqual(
      state(['b', 'c'], null),
    );
  });

  it('无需变化时返回同一个引用', () => {
    const current = state(['a', 'c'], 'a');
    expect(pruneRangeSelection(['a', 'b', 'c'], current)).toBe(current);
  });
});
