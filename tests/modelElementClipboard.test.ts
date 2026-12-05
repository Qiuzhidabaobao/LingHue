import { beforeEach, describe, expect, it } from 'vitest';
import type { JavaModel, ModelElement } from '@shared/model/modelFormat';
import {
  canPasteElementInto,
  cloneCopiedElement,
  cloneCopiedElements,
  createCopiedElement,
  createCopiedGroup,
  elementClipboardWins,
  pasteClipboardInto,
  pasteElementInto,
  useElementClipboardStore,
} from '@renderer/editors/model/elementClipboard';

/** Element exercising every field the clipboard must preserve. */
function sampleElement(): ModelElement {
  return {
    from: [0, 0, 0],
    to: [16, 8, 16],
    rotation: { origin: [8, 8, 8], axis: 'y', angle: 22.5, rescale: true },
    shade: false,
    light_emission: 7,
    name: 'cap',
    faces: {
      north: {
        uv: [0, 0, 16, 16],
        texture: '#all',
        cullface: 'north',
        rotation: 90,
        tintindex: 0,
      },
      up: { texture: '#top' },
    },
    extra: { custom_flag: true, nested: { list: [1, 2, 3] } },
  };
}

function emptyModel(): JavaModel {
  return { textures: { all: 'block/stone' }, elements: [] };
}

const SOURCE_A = 'assets/mypack/models/block/a.json';
const SOURCE_B = 'assets/mypack/models/block/b.json';

beforeEach(() => {
  useElementClipboardStore.getState().clear();
});

describe('模型元素剪贴板 — 深拷贝', () => {
  it('复制后修改源元素不会影响剪贴板快照', () => {
    const source = sampleElement();
    const copied = createCopiedElement(source, SOURCE_A, 'block/a');
    expect(copied).not.toBeNull();
    expect(copied!.copiedAt).toBeGreaterThan(0);

    source.name = 'mutated';
    source.from[0] = 9;
    source.faces.north!.uv![2] = 4;
    source.extra!.custom_flag = false;
    source.rotation!.angle = 45;

    expect(copied!.element.name).toBe('cap');
    expect(copied!.element.from).toEqual([0, 0, 0]);
    expect(copied!.element.faces.north!.uv).toEqual([0, 0, 16, 16]);
    expect(copied!.element.extra).toEqual({ custom_flag: true, nested: { list: [1, 2, 3] } });
    expect(copied!.element.rotation!.angle).toBe(22.5);
  });

  it('剪贴板与源元素不共享嵌套对象', () => {
    const source = sampleElement();
    const copied = createCopiedElement(source, SOURCE_A)!;
    expect(copied.element).not.toBe(source);
    expect(copied.element.from).not.toBe(source.from);
    expect(copied.element.faces).not.toBe(source.faces);
    expect(copied.element.faces.north).not.toBe(source.faces.north);
    expect(copied.element.rotation).not.toBe(source.rotation);
    expect(copied.element.extra).not.toBe(source.extra);
  });

  it('文件路径统一为正斜杠', () => {
    const copied = createCopiedElement(sampleElement(), 'assets\\mypack\\models\\block\\a.json');
    expect(copied!.sourcePath).toBe('assets/mypack/models/block/a.json');
  });
});

describe('模型元素剪贴板 — 跨文件粘贴', () => {
  it('把 A 文件的元素粘贴到 B 文件时保留全部字段', () => {
    const copied = createCopiedElement(sampleElement(), SOURCE_A, 'block/a')!;
    const sourceBefore = structuredClone(copied.element);
    const modelB = emptyModel();

    const pasted = pasteElementInto(modelB, copied);

    expect(pasted).not.toBeNull();
    expect(pasted!.index).toBe(0);
    expect(modelB.elements).toHaveLength(1);
    expect(copied.sourcePath).toBe(SOURCE_A); // 来源仍是 A，未变成 B
    expect(pasted!.element).toEqual(sourceBefore);
    expect(pasted!.element.faces.north!.uv).toEqual([0, 0, 16, 16]);
    expect(pasted!.element.rotation).toEqual({
      origin: [8, 8, 8],
      axis: 'y',
      angle: 22.5,
      rescale: true,
    });
    expect(pasted!.element.shade).toBe(false);
    expect(pasted!.element.light_emission).toBe(7);
    expect(pasted!.element.extra).toEqual({ custom_flag: true, nested: { list: [1, 2, 3] } });
    // 目标模型其它字段不受影响。
    expect(modelB.textures).toEqual({ all: 'block/stone' });
  });

  it('连续粘贴多次得到互不影响的独立深拷贝', () => {
    const copied = createCopiedElement(sampleElement(), SOURCE_A)!;
    const model = emptyModel();

    const first = pasteElementInto(model, copied)!;
    const second = pasteElementInto(model, copied)!;

    expect(model.elements).toHaveLength(2);
    expect(first.index).toBe(0);
    expect(second.index).toBe(1);
    expect(first.element).not.toBe(second.element);
    expect(first.element.faces.north).not.toBe(second.element.faces.north);

    first.element.faces.north!.uv![0] = 12;
    first.element.name = 'first-only';

    expect(second.element.faces.north!.uv).toEqual([0, 0, 16, 16]);
    expect(second.element.name).toBe('cap');
    expect(copied.element.faces.north!.uv).toEqual([0, 0, 16, 16]);
    expect(copied.element.name).toBe('cap');
  });

  it('粘贴不改动剪贴板，剪贴板也不跟随后续模型编辑', () => {
    const copied = createCopiedElement(sampleElement(), SOURCE_A)!;
    const model = emptyModel();
    const pasted = pasteElementInto(model, copied)!;
    pasted.element.shade = true;
    expect(copied.element.shade).toBe(false);
    expect(cloneCopiedElement(copied)).toEqual(sampleElement());
  });
});

describe('模型元素剪贴板 — 空 / 无效输入', () => {
  it('无效元素不会进入剪贴板', () => {
    const store = useElementClipboardStore.getState();
    expect(store.copyElement(null, SOURCE_A)).toBeNull();
    expect(store.copyElement(undefined, SOURCE_A)).toBeNull();
    expect(store.copyElement({} as ModelElement, SOURCE_A)).toBeNull();
    expect(
      store.copyElement({ from: [0, 0, 0], to: [16, 16, 16] } as ModelElement, SOURCE_A),
    ).toBeNull();
    expect(useElementClipboardStore.getState().copied).toBeNull();
  });

  it('无效复制不会覆盖已有的剪贴板内容', () => {
    const good = createCopiedElement(sampleElement(), SOURCE_A)!;
    useElementClipboardStore.getState().copyElement(good.element, good.sourcePath, good.label);
    expect(useElementClipboardStore.getState().copyElement(null, SOURCE_B)).toBeNull();
    expect(useElementClipboardStore.getState().copied!.sourcePath).toBe(SOURCE_A);
  });

  it('没有 elements 的模型禁止粘贴', () => {
    const copied = createCopiedElement(sampleElement(), SOURCE_A);
    const inheritedOnly: JavaModel = { parent: 'block/cube_all', textures: { all: 'block/stone' } };
    expect(canPasteElementInto(inheritedOnly)).toBe(false);
    expect(pasteElementInto(inheritedOnly, copied)).toBeNull();
    expect(inheritedOnly.elements).toBeUndefined();

    expect(canPasteElementInto(emptyModel())).toBe(true);
    expect(pasteElementInto(emptyModel(), null)).toBeNull();
  });

  it('空剪贴板不产生元素，clone 返回 null', () => {
    expect(cloneCopiedElement(null)).toBeNull();
    expect(cloneCopiedElement(undefined)).toBeNull();
    expect(cloneCopiedElement({} as never)).toBeNull();
  });

  it('store 的 clear() 清空剪贴板', () => {
    useElementClipboardStore.getState().copyElement(sampleElement(), SOURCE_A);
    expect(useElementClipboardStore.getState().copied).not.toBeNull();
    useElementClipboardStore.getState().clear();
    expect(useElementClipboardStore.getState().copied).toBeNull();
  });
});

describe('模型元素剪贴板 — Ctrl+V 优先级', () => {
  it('元素剪贴板较新或同时复制时优先元素', () => {
    expect(elementClipboardWins(200, 100)).toBe(true);
    expect(elementClipboardWins(100, 100)).toBe(true);
  });

  it('asset 剪贴板较新时回退到贴图/模型粘贴', () => {
    expect(elementClipboardWins(100, 200)).toBe(false);
  });

  it('没有 asset 剪贴板时元素直接胜出；没有元素剪贴板时永不拦截', () => {
    expect(elementClipboardWins(100, undefined)).toBe(true);
    expect(elementClipboardWins(undefined, 100)).toBe(false);
    expect(elementClipboardWins(null, null)).toBe(false);
  });
});

describe('模型元素剪贴板 — 组深拷贝与整组粘贴', () => {
  it('createCopiedGroup 深拷贝全部成员并标记为组', () => {
    const first = sampleElement();
    const second = sampleElement();
    second.name = 'side';

    const copied = createCopiedGroup([first, second], '顶面组', SOURCE_A, 'block/a', 1000)!;

    expect(copied.kind).toBe('group');
    expect(copied.name).toBe('顶面组');
    expect(copied.elements).toHaveLength(2);
    expect(copied.copiedAt).toBe(1000);
    expect(copied.label).toBe('block/a');
    expect(copied.sourcePath).toBe(SOURCE_A);
    expect(copied.elements[0]).not.toBe(first);
    expect(copied.elements[0].faces.north).not.toBe(first.faces.north);

    first.name = 'mutated';
    first.from[1] = 5;
    first.faces.north!.uv![0] = 1;

    expect(copied.elements[0].name).toBe('cap');
    expect(copied.elements[0].from).toEqual([0, 0, 0]);
    expect(copied.elements[0].faces.north!.uv).toEqual([0, 0, 16, 16]);
    expect(copied.elements[1].name).toBe('side');
  });

  it('空组或含非法元素时拒绝复制，且不覆盖已有剪贴板', () => {
    const store = useElementClipboardStore.getState();
    expect(createCopiedGroup([], '空组', SOURCE_A)).toBeNull();
    expect(createCopiedGroup(null, '空组', SOURCE_A)).toBeNull();
    expect(createCopiedGroup(undefined, '空组', SOURCE_A)).toBeNull();
    expect(
      createCopiedGroup(
        [sampleElement(), { from: [0, 0, 0], to: [16, 16, 16] } as ModelElement],
        '坏组',
        SOURCE_A,
      ),
    ).toBeNull();

    store.copyElement(sampleElement(), SOURCE_B);
    expect(store.copyGroup([], '空组', SOURCE_A)).toBeNull();
    expect(useElementClipboardStore.getState().copied?.kind).toBe('element');
    expect(useElementClipboardStore.getState().copied?.sourcePath).toBe(SOURCE_B);
  });

  it('pasteClipboardInto 按顺序追加整组并返回索引 / 组名', () => {
    const model = emptyModel();
    model.elements = [sampleElement()];
    const copied = createCopiedGroup(
      [
        { ...sampleElement(), name: 'a' },
        { ...sampleElement(), name: 'b' },
      ],
      '组A',
      SOURCE_A,
    )!;

    const pasted = pasteClipboardInto(model, copied)!;

    expect(pasted.groupName).toBe('组A');
    expect(pasted.indexes).toEqual([1, 2]);
    expect(pasted.elements).toHaveLength(2);
    expect(model.elements.map((element) => element.name)).toEqual(['cap', 'a', 'b']);
    expect(model.textures).toEqual({ all: 'block/stone' });
  });

  it('连续粘贴整组得到互不影响的深拷贝', () => {
    const copied = createCopiedGroup([sampleElement()], '组A', SOURCE_A)!;
    const model = emptyModel();

    const first = pasteClipboardInto(model, copied)!;
    const second = pasteClipboardInto(model, copied)!;

    expect(model.elements).toHaveLength(2);
    expect(first.indexes).toEqual([0]);
    expect(second.indexes).toEqual([1]);
    expect(first.elements[0]).not.toBe(second.elements[0]);
    expect(first.elements[0].faces.north).not.toBe(second.elements[0].faces.north);

    first.elements[0].from[0] = 9;
    first.elements[0].faces.north!.uv![0] = 3;
    first.elements[0].name = 'first-only';

    expect(second.elements[0].from).toEqual([0, 0, 0]);
    expect(second.elements[0].faces.north!.uv).toEqual([0, 0, 16, 16]);
    expect(second.elements[0].name).toBe('cap');
    // 剪贴板本身不受任何一次粘贴影响。
    expect(copied.elements[0].from).toEqual([0, 0, 0]);
    expect(cloneCopiedElements(copied)[0].name).toBe('cap');
  });

  it('单元素剪贴板保持原有行为（无 groupName）', () => {
    const copied = createCopiedElement(sampleElement(), SOURCE_A)!;
    expect(cloneCopiedElements(copied)).toHaveLength(1);

    const model = emptyModel();
    const pasted = pasteClipboardInto(model, copied)!;
    expect(pasted.groupName).toBeUndefined();
    expect(pasted.indexes).toEqual([0]);

    // 旧的单元素入口仍然可用；组剪贴板不能走单元素入口。
    expect(pasteElementInto(model, copied)!.index).toBe(1);
    expect(pasteElementInto(model, createCopiedGroup([sampleElement()], '组A', SOURCE_A))).toBeNull();
  });

  it('store.copyGroup 写入组剪贴板，clear() 同时清空两种内容', () => {
    const store = useElementClipboardStore.getState();
    const copied = store.copyGroup([sampleElement()], '组A', SOURCE_A, 'block/a');
    expect(copied?.kind).toBe('group');
    expect(useElementClipboardStore.getState().copied).toMatchObject({
      kind: 'group',
      name: '组A',
    });

    // 组覆盖元素、元素覆盖组：同一份剪贴板，最后写入者胜出。
    store.copyElement(sampleElement(), SOURCE_B);
    expect(useElementClipboardStore.getState().copied?.kind).toBe('element');

    useElementClipboardStore.getState().clear();
    expect(useElementClipboardStore.getState().copied).toBeNull();
    expect(cloneCopiedElements(null)).toEqual([]);
    expect(cloneCopiedElements(undefined)).toEqual([]);
  });
});

describe('模型元素剪贴板 — 组 / 元素共用 copiedAt 仲裁', () => {
  it('组与元素快照使用同一个时间戳语义', () => {
    const groupCopy = createCopiedGroup([sampleElement()], '组A', SOURCE_A, undefined, 500)!;
    const elementCopy = createCopiedElement(sampleElement(), SOURCE_A, undefined, 600)!;

    expect(groupCopy.copiedAt).toBe(500);
    expect(elementCopy.copiedAt).toBe(600);
    expect(elementClipboardWins(groupCopy.copiedAt, 400)).toBe(true);
    expect(elementClipboardWins(groupCopy.copiedAt, 500)).toBe(true);
    expect(elementClipboardWins(groupCopy.copiedAt, 600)).toBe(false);
    expect(elementClipboardWins(elementCopy.copiedAt, null)).toBe(true);
  });
});
