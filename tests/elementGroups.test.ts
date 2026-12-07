import { describe, expect, it } from 'vitest';
import type { ModelElementGroup } from '@shared/types';

// `elementGroups.ts` pulls in the renderer project store, and the renderer
// `api` module reads `window.api` while it is imported. These tests only need
// the pure group helpers, so install a minimal shim *before* the dynamic import
// below.
//
// The specifier is widened to `string` on purpose: `tsconfig.main.json`
// type-checks `tests/**` without the DOM lib, so the compiler must not pull the
// renderer (DOM-dependent) module graph into that main project. Vite still
// resolves the alias at runtime because the cast is erased from the JS.
(globalThis as unknown as { window?: unknown }).window = { api: {} };

const {
  normalizeElementGroups,
  groupsForModel,
  groupForElement,
  groupById,
  ungroupedElementIndexes,
  orderedElementIndexes,
  nextGroupName,
  createGroup,
  renameGroup,
  addElementsToGroup,
  removeElementsFromGroup,
  remapElementIndexesAfterDelete,
  groupMembersFromSelection,
  deleteGroup,
  setGroupCollapsed,
  getSelectedGroup,
  useElementGroupSelectionStore,
} = (await import('@renderer/editors/model/elementGroups' as string)) as any;

const MODEL_A = 'assets/minecraft/models/block/a.json';
const MODEL_B = 'assets/minecraft/models/block/b.json';

/** Short group literal. */
function group(
  id: string,
  name: string,
  elements: number[] = [],
  collapsed?: boolean,
): ModelElementGroup {
  return collapsed === undefined ? { id, name, elements } : { id, name, elements, collapsed };
}

describe('normalizeElementGroups — 容错归一化', () => {
  it('过滤非法项、重复 id、越界索引与重复成员', () => {
    const raw = [
      { id: 'g1', name: '顶面', elements: [0, 1, 1, 4, -1, 2.5, '2'] },
      { id: 'g2', name: '侧面', elements: [2, 1] }, // 1 已被 g1 占用（一个元素只属于一个组）
      { id: 'g1', name: '重复 id', elements: [3] },
      { id: '', name: '空 id', elements: [3] },
      { id: 'g3', elements: [3] }, // 缺少 name
      null,
      42,
      'x',
      { id: 'g4', name: '   ', elements: [] }, // 空名回退默认名
    ];

    expect(normalizeElementGroups(raw, 4)).toEqual([
      group('g1', '顶面', [0, 1]),
      group('g2', '侧面', [2]),
      group('g4', '组 3'),
    ]);
  });

  it('索引越界只裁剪成员，空组保留', () => {
    expect(
      normalizeElementGroups([{ id: 'a', name: 'A', elements: [0, 5] }], 1),
    ).toEqual([group('a', 'A', [0])]);
    // 元素数量为 0 时所有成员被过滤，但组本身仍然存在（之后还能加入元素）。
    expect(
      normalizeElementGroups([{ id: 'a', name: 'A', elements: [0] }], 0),
    ).toEqual([group('a', 'A')]);
  });

  it('collapsed 只保留布尔 true', () => {
    expect(
      normalizeElementGroups(
        [
          { id: 'a', name: 'A', elements: [], collapsed: true },
          { id: 'b', name: 'B', elements: [], collapsed: 'yes' },
          { id: 'c', name: 'C', elements: [], collapsed: false },
        ],
        3,
      ),
    ).toEqual([group('a', 'A', [], true), group('b', 'B'), group('c', 'C')]);
  });

  it('非数组输入返回空列表', () => {
    expect(normalizeElementGroups(null, 3)).toEqual([]);
    expect(normalizeElementGroups(undefined, 3)).toEqual([]);
    expect(normalizeElementGroups({}, 3)).toEqual([]);
    expect(normalizeElementGroups('nope', 3)).toEqual([]);
  });
});

describe('groupsForModel — 按模型路径读取', () => {
  const settings = {
    modelGroups: {
      [MODEL_A]: [group('g1', '顶面', [0])],
    },
  };

  it('反斜杠路径也能命中同一个模型', () => {
    expect(groupsForModel(settings, MODEL_A, 1)).toEqual([group('g1', '顶面', [0])]);
    expect(
      groupsForModel(settings, 'assets\\minecraft\\models\\block\\a.json', 1),
    ).toEqual([group('g1', '顶面', [0])]);
  });

  it('其它模型 / 无设置 / 空 key 返回空列表', () => {
    expect(groupsForModel(settings, MODEL_B, 1)).toEqual([]);
    expect(groupsForModel(null, MODEL_A, 1)).toEqual([]);
    expect(groupsForModel({}, MODEL_A, 1)).toEqual([]);
    expect(groupsForModel(settings, '', 1)).toEqual([]);
    expect(groupsForModel(settings, null, 1)).toEqual([]);
  });

  it('读取时过滤加载后已不存在的元素索引', () => {
    const wider = { modelGroups: { [MODEL_A]: [group('g', 'G', [0, 1, 2])] } };
    expect(groupsForModel(wider, MODEL_A, 2)).toEqual([group('g', 'G', [0, 1])]);
  });
});

describe('groupForElement / groupById / ungroupedElementIndexes', () => {
  const groups = [group('g1', '顶面', [0, 2]), group('g2', '侧面', [1])];

  it('找到元素所属的组', () => {
    expect(groupForElement(groups, 2)?.id).toBe('g1');
    expect(groupForElement(groups, 1)?.id).toBe('g2');
    expect(groupForElement(groups, 3)).toBeNull();
    expect(groupForElement(groups, -1)).toBeNull();
    expect(groupForElement(null, 0)).toBeNull();
  });

  it('按 id 查找', () => {
    expect(groupById(groups, 'g2')?.name).toBe('侧面');
    expect(groupById(groups, 'missing')).toBeNull();
    expect(groupById(groups, null)).toBeNull();
  });

  it('未分组元素按索引顺序返回', () => {
    expect(ungroupedElementIndexes(groups, 5)).toEqual([3, 4]);
    expect(ungroupedElementIndexes([], 3)).toEqual([0, 1, 2]);
    // 越界索引不会把不存在的元素算进未分组列表。
    expect(ungroupedElementIndexes([group('g', 'G', [0, 9])], 2)).toEqual([1]);
  });
});

describe('orderedElementIndexes — 元素多选的可见顺序', () => {
  it('按分组顺序 + 组内顺序 + 未分组顺序排列，跳过分组行本身', () => {
    const groups = [
      group('g1', '顶面', [3, 1]),
      group('g2', '侧面', [0]),
      group('g3', '底面', [2]),
    ];
    // 组顺序 g1 → g2 → g3，之后才是未分组元素 4。
    expect(orderedElementIndexes(groups, 5)).toEqual([3, 1, 0, 2, 4]);
  });

  it('折叠的组不渲染成员，因此不进入可见顺序，也不算未分组', () => {
    const groups = [
      group('g1', '顶面', [3, 1]),
      group('g2', '侧面', [0], true),
      group('g3', '底面', [2]),
    ];
    expect(orderedElementIndexes(groups, 5)).toEqual([3, 1, 2, 4]);
  });

  it('没有分组时按索引顺序返回，并忽略越界 / 重复索引', () => {
    expect(orderedElementIndexes([], 4)).toEqual([0, 1, 2, 3]);
    expect(orderedElementIndexes(null, 3)).toEqual([0, 1, 2]);
    expect(orderedElementIndexes([group('g', 'G', [2, 2, 9, -1])], 3)).toEqual([2, 0, 1]);
  });
});

describe('nextGroupName / createGroup', () => {
  it('默认名称从「组 1」开始并跳过已占用的名字', () => {
    expect(nextGroupName([])).toBe('组 1');
    expect(nextGroupName([group('a', '组 1'), group('b', '组 2')])).toBe('组 3');
  });

  it('创建组时生成唯一 id 与唯一名称', () => {
    const first = createGroup([], '顶面', [0]);
    expect(first.groups).toHaveLength(1);
    expect(first.group.id).toMatch(/^g-/);
    expect(first.group.name).toBe('顶面');

    const second = createGroup(first.groups, '顶面', [1]);
    expect(second.group.name).toBe('顶面 2');
    expect(second.group.id).not.toBe(first.group.id);
    expect(second.groups).toHaveLength(2);
  });

  it('省略名称时使用默认组名', () => {
    const created = createGroup([], null, [0]);
    expect(created.group.name).toBe('组 1');
    expect(createGroup([], '   ', [0]).group.name).toBe('组 1');
  });

  it('成员去重、排序，并从其它组移出（同一元素只属于一个组）', () => {
    const start = [group('a', 'A', [0, 1]), group('b', 'B', [2])];
    const created = createGroup(start, 'C', [2, 0, 0, -1]);
    expect(created.group.elements).toEqual([0, 2]);
    expect(created.groups.find((item: ModelElementGroup) => item.id === 'a')!.elements).toEqual([1]);
    expect(created.groups.find((item: ModelElementGroup) => item.id === 'b')!.elements).toEqual([]);
    // 原始数组不被修改。
    expect(start[0].elements).toEqual([0, 1]);
    expect(start[1].elements).toEqual([2]);
  });

  it('不带成员时创建空组', () => {
    const created = createGroup([], '空组', []);
    expect(created.group.elements).toEqual([]);
    expect(created.groups[0].elements).toEqual([]);
  });
});

describe('renameGroup', () => {
  it('重命名并保留成员', () => {
    const groups = [group('a', '旧名', [0, 1])];
    expect(renameGroup(groups, 'a', '  新名  ')).toEqual([group('a', '新名', [0, 1])]);
  });

  it('空名被拒绝，保留原名', () => {
    const groups = [group('a', '顶面', [0])];
    expect(renameGroup(groups, 'a', '   ')).toEqual(groups);
    expect(renameGroup(groups, 'a', '')).toEqual(groups);
  });

  it('与其它组重名时自动编号，改回自身名称则保持原样', () => {
    const groups = [group('a', '顶面', [0]), group('b', '侧面', [1])];
    expect(renameGroup(groups, 'b', '顶面')).toEqual([
      group('a', '顶面', [0]),
      group('b', '顶面 2', [1]),
    ]);
    expect(renameGroup(groups, 'a', '顶面')).toEqual(groups);
  });

  it('未知 id 不改变任何内容', () => {
    const groups = [group('a', '顶面', [0])];
    expect(renameGroup(groups, 'nope', '其它')).toEqual(groups);
  });
});

describe('addElementsToGroup', () => {
  it('把元素从其它组移入目标组（追加在末尾）', () => {
    const groups = [group('a', 'A', [0, 1]), group('b', 'B', [2])];
    const next = addElementsToGroup(groups, 'b', [1, 3]);
    expect(next.find((item: ModelElementGroup) => item.id === 'b')!.elements).toEqual([2, 1, 3]);
    expect(next.find((item: ModelElementGroup) => item.id === 'a')!.elements).toEqual([0]);
  });

  it('已在该组 / 重复 / 非法索引不会重复添加', () => {
    const groups = [group('a', 'A', [0])];
    expect(addElementsToGroup(groups, 'a', [0, -1, 1.5])).toEqual(groups);
    expect(addElementsToGroup(groups, 'a', [0, 0])).toEqual(groups);
  });

  it('未知组不改变任何内容', () => {
    const groups = [group('a', 'A', [0])];
    expect(addElementsToGroup(groups, 'nope', [1])).toEqual(groups);
  });
});

describe('removeElementsFromGroup', () => {
  it('从各自所在的组移除，空组保留', () => {
    const groups = [group('a', 'A', [0, 1]), group('b', 'B', [2])];
    const next = removeElementsFromGroup(groups, [1, 2]);
    expect(next).toEqual([group('a', 'A', [0]), group('b', 'B', [])]);
  });

  it('非成员与非法索引不影响结果', () => {
    const groups = [group('a', 'A', [0])];
    expect(removeElementsFromGroup(groups, [5, -2, 1.5])).toEqual(groups);
    expect(removeElementsFromGroup(groups, [])).toEqual(groups);
  });
});

describe('deleteGroup', () => {
  it('只删除分组元数据，其它组不受影响', () => {
    const groups = [group('a', 'A', [0]), group('b', 'B', [1])];
    expect(deleteGroup(groups, 'a')).toEqual([group('b', 'B', [1])]);
    // 原始数组没有被就地修改（元素本身从未被触碰）。
    expect(groups).toHaveLength(2);
  });

  it('未知 id 保持原样', () => {
    const groups = [group('a', 'A', [0])];
    expect(deleteGroup(groups, 'nope')).toEqual(groups);
  });
});

describe('setGroupCollapsed', () => {
  it('折叠状态写入 / 移除 collapsed 字段', () => {
    const groups = [group('a', 'A', [0])];
    const collapsed = setGroupCollapsed(groups, 'a', true);
    expect(collapsed[0]).toEqual(group('a', 'A', [0], true));
    const expanded = setGroupCollapsed(collapsed, 'a', false);
    expect(expanded[0]).toEqual(group('a', 'A', [0]));
    expect(expanded[0]).not.toHaveProperty('collapsed');
  });
});

describe('组选择辅助', () => {
  it('getSelectedGroup 返回选中的组，clear() 后为空', () => {
    const groups = [group('g1', '顶面', [0]), group('g2', '侧面', [1])];
    useElementGroupSelectionStore.getState().select('g2');
    expect(getSelectedGroup(groups)?.name).toBe('侧面');
    useElementGroupSelectionStore.getState().clear();
    expect(getSelectedGroup(groups)).toBeNull();
    expect(useElementGroupSelectionStore.getState().selectedGroupId).toBeNull();
  });

  it('选中已删除的组时返回 null（复制逻辑据此回退到元素）', () => {
    useElementGroupSelectionStore.getState().select('gone');
    expect(getSelectedGroup([group('g1', '顶面', [0])])).toBeNull();
    useElementGroupSelectionStore.getState().clear();
  });
});

describe('remapElementIndexesAfterDelete — 删除元素后的组成员重映射', () => {
  it('删除开头索引：成员前移且组保留', () => {
    const groups = [group('a', 'A', [0, 1, 2]), group('b', 'B', [3])];
    expect(remapElementIndexesAfterDelete(groups, [0])).toEqual([
      group('a', 'A', [0, 1]),
      group('b', 'B', [2]),
    ]);
  });

  it('删除中间索引：只前移其后的成员', () => {
    const groups = [group('a', 'A', [0, 1, 2, 3])];
    expect(remapElementIndexesAfterDelete(groups, [1])).toEqual([
      group('a', 'A', [0, 1, 2]),
    ]);
  });

  it('一次删除多个索引：按删除数量整体前移', () => {
    const groups = [group('a', 'A', [0, 1, 2, 3, 4]), group('b', 'B', [5])];
    expect(remapElementIndexesAfterDelete(groups, [1, 3])).toEqual([
      group('a', 'A', [0, 1, 2]),
      group('b', 'B', [3]),
    ]);
  });

  it('被删除的成员移除后组本身保留（允许空组）', () => {
    const groups = [group('a', 'A', [0]), group('b', 'B', [1, 2])];
    expect(remapElementIndexesAfterDelete(groups, [0])).toEqual([
      group('a', 'A', []),
      group('b', 'B', [0, 1]),
    ]);
  });

  it('没有组 / 没有删除索引时保持原样，且不修改输入', () => {
    const groups = [group('a', 'A', [0, 1])];
    expect(remapElementIndexesAfterDelete([], [0])).toEqual([]);
    expect(remapElementIndexesAfterDelete(null, [0])).toEqual([]);
    expect(remapElementIndexesAfterDelete(groups, [])).toEqual(groups);
    expect(remapElementIndexesAfterDelete(groups, [-1, 1.5])).toEqual(groups);
    expect(groups[0].elements).toEqual([0, 1]);
  });

  it('重复 / 非法删除索引被忽略，折叠状态保留', () => {
    const groups = [group('a', 'A', [0, 1, 2], true)];
    expect(remapElementIndexesAfterDelete(groups, [1, 1, -1, 9.5])).toEqual([
      group('a', 'A', [0, 1], true),
    ]);
  });
});

describe('groupMembersFromSelection — 多选优先、回退主选中', () => {
  it('多选有效索引去重排序', () => {
    expect(groupMembersFromSelection([3, 1, 3, -1], 0, 5)).toEqual([1, 3]);
  });

  it('多选为空时使用主选中元素', () => {
    expect(groupMembersFromSelection([], 2, 5)).toEqual([2]);
    expect(groupMembersFromSelection(null, 2, 5)).toEqual([2]);
  });

  it('越界索引被过滤，全部无效时回退主选中', () => {
    expect(groupMembersFromSelection([9], 1, 3)).toEqual([1]);
    expect(groupMembersFromSelection([9], 9, 3)).toEqual([]);
    expect(groupMembersFromSelection([], -1, 3)).toEqual([]);
  });
});
