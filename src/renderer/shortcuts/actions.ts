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

// A shortcut family shares a display group and a conflict scope.
function shortcuts(group: ShortcutGroup, scope: ShortcutScope) {
  return <Id extends string>(id: Id, label: string, defaultBinding: string, description: string, allowInInput?: true) =>
    ({ id, label, group, scope, defaultBinding, description, ...(allowInInput ? { allowInInput } : {}) });
}

const project = shortcuts('项目', 'global');
const textureEdit = shortcuts('编辑', 'texture');
const modelEdit = shortcuts('编辑', 'model');
const tool = shortcuts('工具', 'texture');
const view = shortcuts('视图', 'texture');
const queue = shortcuts('绘制队列', 'queue');
const model = shortcuts('模型', 'model');
const texture = shortcuts('贴图', 'texture');

export const SHORTCUT_ACTIONS = [
  project('project.new', '新建项目', 'Ctrl+N', '新建材质包项目'),
  project('project.open', '打开项目', 'Ctrl+O', '打开材质包文件夹'),
  project('project.importPack', '导入材质包', 'Ctrl+I', '从 zip / jar 导入材质包'),
  project('project.save', '保存项目', 'Ctrl+S', '保存当前项目', true),
  project('project.saveAs', '另存为', 'Ctrl+Shift+S', '将当前项目另存到新文件夹', true),
  project('project.snapshot', '打快照', 'Ctrl+Shift+K', '为当前项目创建快照'),
  project('project.hotReload', '热测试', 'Ctrl+H', '将项目链接到 Minecraft resourcepacks'),
  project('project.export', '导出材质包', 'Ctrl+E', '打开导出材质包对话框'),

  textureEdit('texture.undo', '撤销（贴图）', 'Ctrl+Z', '撤销上一步贴图编辑'),
  textureEdit('texture.redo', '重做（贴图）', 'Ctrl+Y', '重做被撤销的贴图编辑'),
  textureEdit('texture.redoAlt', '重做（贴图，备用）', 'Ctrl+Shift+Z', '与「重做（贴图）」等效，默认 Ctrl+Shift+Z'),

  modelEdit('model.undo', '撤销（模型）', 'Ctrl+Z', '撤销上一步模型编辑'),
  modelEdit('model.redo', '重做（模型）', 'Ctrl+Y', '重做被撤销的模型编辑'),
  modelEdit('model.redoAlt', '重做（模型，备用）', 'Ctrl+Shift+Z', '与「重做（模型）」等效，默认 Ctrl+Shift+Z'),

  tool('tool.pencil', '铅笔', 'B', '切换到铅笔工具'),
  tool('tool.eraser', '橡皮', 'E', '切换到橡皮工具'),
  tool('tool.fill', '填充', 'G', '切换到纯色填充工具'),
  tool('tool.gradient', '渐变填充', 'Shift+G', '切换到渐变填充工具：拖动画出渐变方向，单击按角度填充选区/画布'),
  tool('tool.picker', '取色', 'I', '切换到取色工具'),
  tool('tool.line', '直线', 'L', '切换到直线工具'),
  tool('tool.rect', '矩形', 'R', '切换到矩形工具'),
  tool('tool.ellipse', '圆形', 'O', '切换到圆形工具'),
  tool('tool.selectRect', '矩形选择', 'M', '切换到矩形选择框；拖动框选，Shift 加选，Alt 减选'),
  tool('tool.selectEllipse', '圆形选择', 'Shift+M', '切换到圆形/弧形（椭圆）选择框；拖动框选，Shift 加选，Alt 减选'),
  tool('tool.selectLasso', '自定义形状选择', 'Q', '切换到自定义形状选择框；按住拖动勾画任意选区，Shift 加选，Alt 减选'),
  tool('tool.rotate', '旋转图层', 'T', '切换到旋转工具：水平拖动旋转选中图层，默认 15° 步进，Shift 为 1°'),
  tool('tool.scale', '缩放图层', 'Shift+T', '切换到缩放工具：拖动缩放选中图层，默认 0.1 步进，Shift 为 0.01'),
  tool('tool.move', '移动', 'V', '切换到移动工具'),
  tool('brush.smaller', '缩小笔刷', '[', '画笔粗细 -1（覆盖 1–64 全部数值）'),
  tool('brush.larger', '放大笔刷', ']', '画笔粗细 +1（覆盖 1–64 全部数值）'),

  view('view.zoomOut', '缩小画布', '-', '画布缩小 20%'),
  view('view.zoomIn', '放大画布', '=', '画布放大 20%'),
  view('view.fit', '适应画布', 'F', '缩放并居中显示整张贴图'),
  view('view.fitZero', '适应画布（备用）', '0', '与「适应画布」等效，默认 0'),
  view('view.playback', '播放 / 暂停动画', 'P', '在动画编辑器中切换播放与暂停'),

  queue('queue.prev', '队列上一项', 'ArrowLeft', '保存当前文件并切换到队列上一项'),
  queue('queue.next', '队列下一项', 'ArrowRight', '保存当前文件并切换到队列下一项'),
  queue('queue.skip', '跳过当前项', 'S', '保存当前文件并跳过当前队列项'),

  model('model.copyElement', '复制元素 / 组', 'Ctrl+C', '复制选中的模型元素；选中组时按整组复制'),
  model('model.pasteElement', '粘贴元素 / 组', 'Ctrl+V', '把复制的模型元素或元素组粘贴到当前模型'),
  model('model.deleteElement', '删除选中元素', 'Delete', '删除选中的元素（可多选，可 Ctrl+Z 撤销）'),
  model('model.groupElements', '把选中元素打组', 'Ctrl+G', '把选中的元素建立为一个组'),

  texture('texture.paste', '粘贴贴图', 'Ctrl+V', '把文件树中复制的贴图粘贴到当前画布'),
  texture('texture.deleteLayer', '删除当前图层', 'Delete', '删除贴图编辑器中当前选中的图层'),
  texture('selection.all', '全选', 'Ctrl+A', '把整个当前帧设为选区'),
  texture('selection.clear', '取消选区', 'Ctrl+D', '取消当前选区，恢复全画布绘制'),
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
