// Central shortcut registry.
//
// Every customisable shortcut in the app is declared here exactly once. The
// settings page and the read-only shortcut overview both render from this
// array, and the keyboard handlers only need to call
// `matchesShortcut(event, '<id>')`.
//
// To add a shortcut later:
//   1. Add an entry below (id / label / group / scope / defaultBinding).
//   2. At the place that performs the action, replace the hard-coded key check
//      with `matchesShortcut(event, '<id>')`.
// No settings-page or persistence change is required: a new action appears
// automatically and starts with its default binding.

/** Section order used by the settings page and the shortcut overview. */
export const SHORTCUT_GROUPS = ['项目', '编辑', '工具', '视图', '绘制队列', '模型', '贴图'] as const;

export type ShortcutGroup = (typeof SHORTCUT_GROUPS)[number];

/**
 * Where a shortcut is allowed to fire. Conflict detection treats `global` as
 * overlapping every scope, while two different non-global scopes may reuse the
 * same combination (for example texture paste and model element paste).
 */
export type ShortcutScope = 'global' | 'texture' | 'model' | 'queue';

export const SHORTCUT_SCOPE_LABELS: Record<ShortcutScope, string> = {
  global: '全局',
  texture: '贴图',
  model: '模型',
  queue: '队列',
};

export interface ShortcutAction {
  /** Stable identifier used by persistence and `matchesShortcut`. */
  id: string;
  /** Chinese label shown in the UI. */
  label: string;
  group: ShortcutGroup;
  scope: ShortcutScope;
  /** Canonical binding string, e.g. `Ctrl+S`, `B`, `[`, `ArrowLeft`. */
  defaultBinding: string;
  description?: string;
  /** Defaults to true; reserved for future shortcuts that must stay fixed. */
  editable?: boolean;
  /**
   * Global actions only: allow the shortcut to fire while an input/textarea is
   * focused. This is what keeps Ctrl+S working in a text field; plain-letter
   * bindings are still ignored in inputs by the caller.
   */
  allowInInput?: boolean;
}

export const SHORTCUT_ACTIONS = [
  // -------------------------------------------------------------------------
  // 项目 (global menu actions)
  // -------------------------------------------------------------------------
  {
    id: 'project.new',
    label: '新建项目',
    group: '项目',
    scope: 'global',
    defaultBinding: 'Ctrl+N',
    description: '新建材质包项目',
  },
  {
    id: 'project.open',
    label: '打开项目',
    group: '项目',
    scope: 'global',
    defaultBinding: 'Ctrl+O',
    description: '打开材质包文件夹',
  },
  {
    id: 'project.importPack',
    label: '导入材质包',
    group: '项目',
    scope: 'global',
    defaultBinding: 'Ctrl+I',
    description: '从 zip / jar 导入材质包',
  },
  {
    id: 'project.save',
    label: '保存项目',
    group: '项目',
    scope: 'global',
    defaultBinding: 'Ctrl+S',
    description: '保存当前项目',
    allowInInput: true,
  },
  {
    id: 'project.saveAs',
    label: '另存为',
    group: '项目',
    scope: 'global',
    defaultBinding: 'Ctrl+Shift+S',
    description: '将当前项目另存到新文件夹',
    allowInInput: true,
  },
  {
    id: 'project.snapshot',
    label: '打快照',
    group: '项目',
    scope: 'global',
    defaultBinding: 'Ctrl+Shift+K',
    description: '为当前项目创建快照',
  },
  {
    id: 'project.hotReload',
    label: '热测试',
    group: '项目',
    scope: 'global',
    defaultBinding: 'Ctrl+H',
    description: '将项目链接到 Minecraft resourcepacks',
  },
  {
    id: 'project.export',
    label: '导出材质包',
    group: '项目',
    scope: 'global',
    defaultBinding: 'Ctrl+E',
    description: '打开导出材质包对话框',
  },

  // -------------------------------------------------------------------------
  // 编辑 (editor undo / redo; scopes keep texture and model independent)
  // -------------------------------------------------------------------------
  {
    id: 'texture.undo',
    label: '撤销（贴图）',
    group: '编辑',
    scope: 'texture',
    defaultBinding: 'Ctrl+Z',
    description: '撤销上一步贴图编辑',
  },
  {
    id: 'texture.redo',
    label: '重做（贴图）',
    group: '编辑',
    scope: 'texture',
    defaultBinding: 'Ctrl+Y',
    description: '重做被撤销的贴图编辑',
  },
  {
    id: 'texture.redoAlt',
    label: '重做（贴图，备用）',
    group: '编辑',
    scope: 'texture',
    defaultBinding: 'Ctrl+Shift+Z',
    description: '与「重做（贴图）」等效，默认 Ctrl+Shift+Z',
  },
  {
    id: 'model.undo',
    label: '撤销（模型）',
    group: '编辑',
    scope: 'model',
    defaultBinding: 'Ctrl+Z',
    description: '撤销上一步模型编辑',
  },
  {
    id: 'model.redo',
    label: '重做（模型）',
    group: '编辑',
    scope: 'model',
    defaultBinding: 'Ctrl+Y',
    description: '重做被撤销的模型编辑',
  },
  {
    id: 'model.redoAlt',
    label: '重做（模型，备用）',
    group: '编辑',
    scope: 'model',
    defaultBinding: 'Ctrl+Shift+Z',
    description: '与「重做（模型）」等效，默认 Ctrl+Shift+Z',
  },

  // -------------------------------------------------------------------------
  // 工具 (texture editor)
  // -------------------------------------------------------------------------
  {
    id: 'tool.pencil',
    label: '铅笔',
    group: '工具',
    scope: 'texture',
    defaultBinding: 'B',
    description: '切换到铅笔工具',
  },
  {
    id: 'tool.eraser',
    label: '橡皮',
    group: '工具',
    scope: 'texture',
    defaultBinding: 'E',
    description: '切换到橡皮工具',
  },
  {
    id: 'tool.fill',
    label: '填充',
    group: '工具',
    scope: 'texture',
    defaultBinding: 'G',
    description: '切换到纯色填充工具',
  },
  {
    id: 'tool.gradient',
    label: '渐变填充',
    group: '工具',
    scope: 'texture',
    defaultBinding: 'Shift+G',
    description: '切换到渐变填充工具：拖动画出渐变方向，单击按角度填充选区/画布',
  },
  {
    id: 'tool.picker',
    label: '取色',
    group: '工具',
    scope: 'texture',
    defaultBinding: 'I',
    description: '切换到取色工具',
  },
  {
    id: 'tool.line',
    label: '直线',
    group: '工具',
    scope: 'texture',
    defaultBinding: 'L',
    description: '切换到直线工具',
  },
  {
    id: 'tool.rect',
    label: '矩形',
    group: '工具',
    scope: 'texture',
    defaultBinding: 'R',
    description: '切换到矩形工具',
  },
  {
    id: 'tool.ellipse',
    label: '圆形',
    group: '工具',
    scope: 'texture',
    defaultBinding: 'O',
    description: '切换到圆形工具',
  },
  {
    id: 'tool.selectRect',
    label: '矩形选择',
    group: '工具',
    scope: 'texture',
    defaultBinding: 'M',
    description: '切换到矩形选择框；拖动框选，Shift 加选，Alt 减选',
  },
  {
    id: 'tool.selectEllipse',
    label: '圆形选择',
    group: '工具',
    scope: 'texture',
    defaultBinding: 'Shift+M',
    description: '切换到圆形/弧形（椭圆）选择框；拖动框选，Shift 加选，Alt 减选',
  },
  {
    id: 'tool.selectLasso',
    label: '自定义形状选择',
    group: '工具',
    scope: 'texture',
    defaultBinding: 'Q',
    description: '切换到自定义形状选择框；按住拖动勾画任意选区，Shift 加选，Alt 减选',
  },
  {
    id: 'tool.rotate',
    label: '旋转图层',
    group: '工具',
    scope: 'texture',
    defaultBinding: 'T',
    description: '切换到旋转工具：水平拖动旋转选中图层，默认 15° 步进，Shift 为 1°',
  },
  {
    id: 'tool.scale',
    label: '缩放图层',
    group: '工具',
    scope: 'texture',
    defaultBinding: 'Shift+T',
    description: '切换到缩放工具：拖动缩放选中图层，默认 0.1 步进，Shift 为 0.01',
  },
  {
    id: 'tool.move',
    label: '移动',
    group: '工具',
    scope: 'texture',
    defaultBinding: 'V',
    description: '切换到移动工具',
  },
  {
    id: 'brush.smaller',
    label: '缩小笔刷',
    group: '工具',
    scope: 'texture',
    defaultBinding: '[',
    description: '画笔粗细 -1（覆盖 1–64 全部数值）',
  },
  {
    id: 'brush.larger',
    label: '放大笔刷',
    group: '工具',
    scope: 'texture',
    defaultBinding: ']',
    description: '画笔粗细 +1（覆盖 1–64 全部数值）',
  },

  // -------------------------------------------------------------------------
  // 视图 (texture editor)
  // -------------------------------------------------------------------------
  {
    id: 'view.zoomOut',
    label: '缩小画布',
    group: '视图',
    scope: 'texture',
    defaultBinding: '-',
    description: '画布缩小 20%',
  },
  {
    id: 'view.zoomIn',
    label: '放大画布',
    group: '视图',
    scope: 'texture',
    defaultBinding: '=',
    description: '画布放大 20%',
  },
  {
    id: 'view.fit',
    label: '适应画布',
    group: '视图',
    scope: 'texture',
    defaultBinding: 'F',
    description: '缩放并居中显示整张贴图',
  },
  {
    id: 'view.fitZero',
    label: '适应画布（备用）',
    group: '视图',
    scope: 'texture',
    defaultBinding: '0',
    description: '与「适应画布」等效，默认 0',
  },
  {
    id: 'view.playback',
    label: '播放 / 暂停动画',
    group: '视图',
    scope: 'texture',
    defaultBinding: 'P',
    description: '在动画编辑器中切换播放与暂停',
  },

  // -------------------------------------------------------------------------
  // 绘制队列 (queue panel and texture/animation editors)
  // -------------------------------------------------------------------------
  {
    id: 'queue.prev',
    label: '队列上一项',
    group: '绘制队列',
    scope: 'queue',
    defaultBinding: 'ArrowLeft',
    description: '保存当前文件并切换到队列上一项',
  },
  {
    id: 'queue.next',
    label: '队列下一项',
    group: '绘制队列',
    scope: 'queue',
    defaultBinding: 'ArrowRight',
    description: '保存当前文件并切换到队列下一项',
  },
  {
    id: 'queue.skip',
    label: '跳过当前项',
    group: '绘制队列',
    scope: 'queue',
    defaultBinding: 'S',
    description: '保存当前文件并跳过当前队列项',
  },

  // -------------------------------------------------------------------------
  // 模型 (element clipboard; wired by the model editor integration)
  // -------------------------------------------------------------------------
  {
    id: 'model.copyElement',
    label: '复制元素 / 组',
    group: '模型',
    scope: 'model',
    defaultBinding: 'Ctrl+C',
    description: '复制选中的模型元素；选中组时按整组复制',
  },
  {
    id: 'model.pasteElement',
    label: '粘贴元素 / 组',
    group: '模型',
    scope: 'model',
    defaultBinding: 'Ctrl+V',
    description: '把复制的模型元素或元素组粘贴到当前模型',
  },
  {
    id: 'model.deleteElement',
    label: '删除选中元素',
    group: '模型',
    scope: 'model',
    defaultBinding: 'Delete',
    description: '删除选中的元素（可多选，可 Ctrl+Z 撤销）',
  },
  {
    id: 'model.groupElements',
    label: '把选中元素打组',
    group: '模型',
    scope: 'model',
    defaultBinding: 'Ctrl+G',
    description: '把选中的元素建立为一个组',
  },

  // -------------------------------------------------------------------------
  // 贴图 (clipboard / layer actions)
  // -------------------------------------------------------------------------
  {
    id: 'texture.paste',
    label: '粘贴贴图',
    group: '贴图',
    scope: 'texture',
    defaultBinding: 'Ctrl+V',
    description: '把文件树中复制的贴图粘贴到当前画布',
  },
  {
    id: 'texture.deleteLayer',
    label: '删除当前图层',
    group: '贴图',
    scope: 'texture',
    defaultBinding: 'Delete',
    description: '删除贴图编辑器中当前选中的图层',
  },
  {
    id: 'selection.all',
    label: '全选',
    group: '贴图',
    scope: 'texture',
    defaultBinding: 'Ctrl+A',
    description: '把整个当前帧设为选区',
  },
  {
    id: 'selection.clear',
    label: '取消选区',
    group: '贴图',
    scope: 'texture',
    defaultBinding: 'Ctrl+D',
    description: '取消当前选区，恢复全画布绘制',
  },
] as const satisfies readonly ShortcutAction[];

export type ShortcutActionId = (typeof SHORTCUT_ACTIONS)[number]['id'];

const ACTION_BY_ID = new Map<string, ShortcutAction>(
  SHORTCUT_ACTIONS.map((action) => [action.id, action]),
);

export function getShortcutAction(id: string): ShortcutAction | undefined {
  return ACTION_BY_ID.get(id);
}

export function isShortcutEditable(action: ShortcutAction): boolean {
  return action.editable !== false;
}

/** Actions in registry order for one group. */
export function actionsInGroup(group: ShortcutGroup): ShortcutAction[] {
  return SHORTCUT_ACTIONS.filter((action) => action.group === group);
}
