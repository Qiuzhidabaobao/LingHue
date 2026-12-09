import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTextureEditorStore, type EditorTool } from '../state/editorStore';
import { reloadTextureFromDisk, saveTexture } from '../state/loadSave';
import { useUiStore } from '../../../store/uiStore';
import { useQueueStore } from '../../../store/queueStore';
import { navigateQueue } from '../../../queue/queueNavigation';
import { BrushCustomButton, BrushPresetButtons } from './BrushSizeControl';
import { BrushShapeToolButton } from './BrushShapeToolButton';

interface ToolEntry {
  id: EditorTool;
  label: string;
  key?: string;
  hint?: string;
}

interface ToolGroup {
  id: string;
  label: string;
  tools: ToolEntry[];
}

type RailEntry = { kind: 'tool'; tool: ToolEntry } | { kind: 'group'; group: ToolGroup };

const PENCIL: ToolEntry = { id: 'pencil', label: '铅笔', key: 'B' };
const ERASER: ToolEntry = { id: 'eraser', label: '橡皮', key: 'E' };
const FILL: ToolEntry = { id: 'fill', label: '填充', key: 'G', hint: '纯色填充：点击封闭区域上色' };
const GRADIENT: ToolEntry = {
  id: 'gradient',
  label: '渐变填充',
  key: 'Shift+G',
  hint: '渐变填充：拖动画出方向；单击按面板角度填充选区 / 当前帧',
};
const PICKER: ToolEntry = { id: 'picker', label: '取色', key: 'I' };
const LINE: ToolEntry = { id: 'line', label: '直线', key: 'L' };
const RECT: ToolEntry = { id: 'rect', label: '矩形', key: 'R', hint: '矩形：左键描边，右键填充' };
const ELLIPSE: ToolEntry = {
  id: 'ellipse',
  label: '圆形',
  key: 'O',
  hint: '圆形：左键描边，右键填充',
};
const SELECT_RECT: ToolEntry = {
  id: 'selectRect',
  label: '矩形选择',
  key: 'M',
  hint: '矩形选择框：拖动框选；Shift 加选，Alt 减选，Ctrl+D 取消',
};
const SELECT_ELLIPSE: ToolEntry = {
  id: 'selectEllipse',
  label: '圆形选择',
  key: 'Shift+M',
  hint: '圆形/弧形（椭圆）选择框：拖动框选；Shift 加选，Alt 减选',
};
const SELECT_LASSO: ToolEntry = {
  id: 'selectLasso',
  label: '自定义形状选择',
  key: 'Q',
  hint: '自定义形状选择框：按住拖动勾画任意形状；Shift 加选，Alt 减选',
};

/** Groups that can be folded into a single mode button on the rail. */
const FILL_GROUP: ToolGroup = { id: 'fill', label: '填充', tools: [FILL, GRADIENT] };
const SHAPE_GROUP: ToolGroup = { id: 'shape', label: '形状绘制', tools: [RECT, ELLIPSE] };
const SELECTION_GROUP: ToolGroup = {
  id: 'selection',
  label: '形状选择',
  tools: [SELECT_RECT, SELECT_ELLIPSE],
};
const TOOL_GROUPS: ToolGroup[] = [FILL_GROUP, SHAPE_GROUP, SELECTION_GROUP];

/**
 * Drawing tools, in rail order. Groups render either as one "current mode"
 * button (folded) or as every tool (expanded); the same generic mechanism can
 * host future groups without touching the render code.
 */
const DRAW_ENTRIES: RailEntry[] = [
  { kind: 'tool', tool: PENCIL },
  { kind: 'tool', tool: ERASER },
  { kind: 'group', group: FILL_GROUP },
  { kind: 'tool', tool: PICKER },
  { kind: 'tool', tool: LINE },
  { kind: 'group', group: SHAPE_GROUP },
];

/**
 * Layer-transform commands (separate rail group). Move keeps its historical
 * V shortcut; rotate / scale default to T / Shift+T.
 */
const TRANSFORM_TOOLS: ToolEntry[] = [
  { id: 'move', label: '移动', key: 'V', hint: '移动选中图层：拖动整幅像素（多选时同时移动）' },
  {
    id: 'rotate',
    label: '旋转',
    key: 'T',
    hint: '旋转选中图层：拖动水平距离，默认 15° 步进；按住 Shift 为 1°',
  },
  {
    id: 'scale',
    label: '缩放',
    key: 'Shift+T',
    hint: '缩放选中图层：拖动水平/垂直距离，默认 0.1 步进；按住 Shift 为 0.01',
  },
];

function toolTitle(tool: ToolEntry): string {
  const base = tool.hint ?? tool.label;
  return tool.key ? `${base} (${tool.key})` : base;
}

function RailIcon({ children }: { children: React.ReactNode }): React.ReactElement {
  return (
    <svg
      viewBox="0 0 24 24"
      width="19"
      height="19"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

const TOOL_ICONS: Record<EditorTool, React.ReactNode> = {
  pencil: (
    <>
      <path d="M4 20h4L20 8l-4-4L4 16v4Z" />
      <path d="m14 6 4 4" />
    </>
  ),
  eraser: (
    <>
      <path d="m6 15 8-8a2 2 0 0 1 3 0l2 2a2 2 0 0 1 0 3l-5 5H9l-3-2Z" />
      <path d="M10 21h10" />
    </>
  ),
  fill: (
    <>
      <path d="m4 12 8-8 8 8-8 8-8-8Z" />
      <path d="M12 4v16" />
      <path d="M19 16c1.2 1.8 1.2 3.2 0 3.2s-1.2-1.4 0-3.2Z" />
    </>
  ),
  gradient: (
    <>
      <rect x="4" y="5" width="16" height="14" rx="1" />
      <path d="m4 16 16-8" />
      <circle cx="7.5" cy="14.8" r="1" fill="currentColor" stroke="none" />
      <circle cx="16.5" cy="9.2" r="1" fill="currentColor" stroke="none" />
    </>
  ),
  picker: (
    <>
      <path d="m19 4-3-3-2 2 1 1-8 8-1 4 4-1 8-8 1 1 2-2-2-2Z" />
      <path d="M4 21h3" />
    </>
  ),
  line: (
    <>
      <path d="M5 19 19 5" />
      <circle cx="5" cy="19" r="1.3" />
      <circle cx="19" cy="5" r="1.3" />
    </>
  ),
  rect: <rect x="4" y="5" width="16" height="14" rx="1" />,
  ellipse: <circle cx="12" cy="12" r="8" />,
  selectRect: <rect x="4" y="5" width="16" height="14" rx="1" strokeDasharray="3 2" />,
  selectEllipse: <ellipse cx="12" cy="12" rx="8" ry="6.5" strokeDasharray="3 2" />,
  selectLasso: (
    <>
      <path
        d="M5 15c-2-3-1-8 3-9.5C13 3.5 20 6 20 11c0 4-4 6.5-7 6.5-2 0-3-1-2.5-2.5s3-1 3-3"
        strokeDasharray="3 2"
      />
      <path d="M13 17c-.5 2-2 3-4 3" />
    </>
  ),
  move: (
    <>
      <path d="M12 3v18M3 12h18" />
      <path d="m9 6 3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3" />
    </>
  ),
  rotate: (
    <>
      <path d="M20 12a8 8 0 1 1-2.4-5.7" />
      <path d="M20 4v5h-5" />
      <rect x="9" y="9" width="6" height="6" rx="0.5" />
    </>
  ),
  scale: (
    <>
      <rect x="3" y="13" width="6" height="6" rx="0.5" />
      <rect x="13" y="5" width="8" height="8" rx="0.5" />
      <path d="M10.5 14.5 18 7M14 7h4v4" />
    </>
  ),
};

const ALL_TOOLS: ToolEntry[] = [
  PENCIL,
  ERASER,
  FILL,
  GRADIENT,
  PICKER,
  LINE,
  RECT,
  ELLIPSE,
  ...SELECTION_GROUP.tools,
  SELECT_LASSO,
  ...TRANSFORM_TOOLS,
];
const TOOL_BY_ID = new Map<EditorTool, ToolEntry>(ALL_TOOLS.map((tool) => [tool.id, tool]));

function toolForId(id: EditorTool): ToolEntry {
  return TOOL_BY_ID.get(id) ?? { id, label: id };
}

/** Height estimate used to auto-choose one or two rail columns. */
function estimateRailHeight(units: number, pinnedGroups: number): number {
  return units * 34 + pinnedGroups * 12 + 6 * 16 + 28;
}

/**
 * Left click activates the displayed tool. Right click opens the group menu.
 */
function GroupToolButton({
  group,
  currentId,
  active,
  onSelect,
}: {
  group: ToolGroup;
  currentId: EditorTool;
  /** True when the active tool belongs to this group. */
  active: boolean;
  onSelect(tool: EditorTool): void;
}): React.ReactElement {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const openFlyout = (): void => {
    const rect = buttonRef.current?.getBoundingClientRect();
    if (!rect) return;
    const width = 190;
    const height = Math.min(320, 56 + group.tools.length * 36);
    let left = rect.right + 6;
    let top = rect.top;
    if (left + width > window.innerWidth - 8) left = Math.max(8, rect.left - width - 6);
    top = Math.max(8, Math.min(top, window.innerHeight - height - 8));
    setPosition({ left, top });
    setOpen(true);
  };

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (popoverRef.current?.contains(target) || buttonRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    };
    const onScroll = (event: Event): void => {
      if (event.target instanceof Node && popoverRef.current?.contains(event.target)) return;
      setOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('scroll', onScroll, true);
    const onResize = (): void => setOpen(false);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
    };
  }, [open]);

  const current = toolForId(currentId);
  const groupActive = active ? 'active' : '';

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={`lh-tex-rail-btn lh-tex-rail-fold ${groupActive} ${open ? 'open' : ''}`}
        title={`${group.label}：${current.label}。左键启用，右键展开折叠工具 (${group.tools
          .map((tool) => tool.label)
          .join(' / ')})`}
        aria-label={`${group.label}：${current.label}`}
        aria-pressed={active}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          onSelect(current.id);
          setOpen(false);
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          openFlyout();
        }}
      >
        <RailIcon>{TOOL_ICONS[current.id]}</RailIcon>
        <span className="lh-tex-rail-fold-mark" aria-hidden="true">
          ⌄
        </span>
      </button>
      {open && position
        ? createPortal(
            <div
              ref={popoverRef}
              className="lh-tex-tool-flyout"
              style={{ left: position.left, top: position.top }}
              role="menu"
              aria-label={group.label}
            >
              <div className="lh-tex-tool-flyout-title">{group.label}</div>
              {group.tools.map((tool) => (
                <button
                  key={tool.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={tool.id === currentId}
                  aria-label={tool.label}
                  className={`lh-tex-tool-flyout-item ${tool.id === currentId ? 'active' : ''}`}
                  title={toolTitle(tool)}
                  onClick={() => {
                    onSelect(tool.id);
                    setOpen(false);
                  }}
                >
                  <RailIcon>{TOOL_ICONS[tool.id]}</RailIcon>
                  <span className="lh-tex-tool-flyout-label">{tool.label}</span>
                  {tool.key ? <kbd className="lh-tex-tool-flyout-key">{tool.key}</kbd> : null}
                </button>
              ))}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

/**
 * Vertical tool rail on the left of the canvas. Tool groups can be folded into
 * one "current mode" button; the rail automatically switches to two columns
 * when the visible tool count no longer fits the available height.
 */
export function EditorToolbar(): React.ReactElement {
  const doc = useTextureEditorStore((s) => s.doc);
  const dirty = useTextureEditorStore((s) => s.doc?.dirty ?? false);
  const historyInfo = useTextureEditorStore((s) => s.historyInfo);
  const grid = useTextureEditorStore((s) => s.grid);
  const tilePreview = useTextureEditorStore((s) => s.tilePreview);
  const selection = useTextureEditorStore((s) => s.selection);
  const activeTool = useUiStore((s) => s.activeTool);
  const setActiveTool = useUiStore((s) => s.setActiveTool);
  const toolbarMode = useUiStore((s) => s.toolbarMode);
  const notify = useUiStore((s) => s.notify);
  const queueLength = useQueueStore((s) => s.queue.length);
  const queueIndex = useQueueStore((s) => s.index);
  const [saving, setSaving] = useState(false);
  const [groupLast, setGroupLast] = useState<Record<string, EditorTool>>({});
  const railRef = useRef<HTMLDivElement>(null);
  const [railHeight, setRailHeight] = useState(0);
  const state = useTextureEditorStore.getState;
  const queuePosition = queueLength === 0 ? 0 : Math.min(queueIndex + 1, queueLength);
  const hasQueue = queueLength > 0;

  useEffect(() => {
    const element = railRef.current;
    if (!element) return;
    const measure = (): void => setRailHeight(element.clientHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // Remember the last mode of every folded group even when the tool was picked
  // through a keyboard shortcut rather than the flyout.
  useEffect(() => {
    const group = TOOL_GROUPS.find((item) => item.tools.some((tool) => tool.id === activeTool));
    if (!group) return;
    setGroupLast((previous) =>
      previous[group.id] === activeTool ? previous : { ...previous, [group.id]: activeTool },
    );
  }, [activeTool]);

  const folded = toolbarMode === 'folded';
  const toolUnits = DRAW_ENTRIES.reduce(
    (sum, entry) =>
      sum + (entry.kind === 'tool' ? 1 : folded ? 1 : entry.group.tools.length),
    0,
  );
  const units =
    toolUnits +
    TRANSFORM_TOOLS.length +
    (folded ? 1 : 2) +
    1 /* lasso */ +
    1 /* clear selection */ +
    5 /* brush shape + 3 presets + custom */ +
    2 /* undo / redo */ +
    3 /* fit / grid / tile */ +
    2 /* queue */ +
    2; /* save / reload */
  // Folded groups replace (tools - 1) buttons; two columns are chosen when one
  // column overflows for the current visible tool count and viewport height.
  const twoColumn = railHeight > 0 && estimateRailHeight(units, 3) > railHeight - 6;

  const chooseGroupTool = (group: ToolGroup, tool: EditorTool): void => {
    setGroupLast((previous) => ({ ...previous, [group.id]: tool }));
    setActiveTool(tool);
  };

  const currentToolForGroup = (group: ToolGroup): EditorTool => {
    const activeInGroup = group.tools.find((tool) => tool.id === activeTool);
    return activeInGroup?.id ?? groupLast[group.id] ?? group.tools[0].id;
  };

  const renderTool = (tool: ToolEntry): React.ReactElement => (
    <button
      key={tool.id}
      type="button"
      className={`lh-tex-rail-btn ${activeTool === tool.id ? 'active' : ''}`}
      title={toolTitle(tool)}
      aria-label={tool.label}
      aria-pressed={activeTool === tool.id}
      onClick={() => setActiveTool(tool.id)}
    >
      <RailIcon>{TOOL_ICONS[tool.id]}</RailIcon>
    </button>
  );

  const renderEntry = (entry: RailEntry): React.ReactNode => {
    if (entry.kind === 'tool') return renderTool(entry.tool);
    if (folded) {
      return (
        <GroupToolButton
          key={entry.group.id}
          group={entry.group}
          currentId={currentToolForGroup(entry.group)}
          active={entry.group.tools.some((tool) => tool.id === activeTool)}
          onSelect={(tool) => chooseGroupTool(entry.group, tool)}
        />
      );
    }
    return entry.group.tools.map((tool) => renderTool(tool));
  };

  const handleSave = async (): Promise<void> => {
    if (!doc || saving) return;
    setSaving(true);
    try {
      await saveTexture();
    } finally {
      setSaving(false);
    }
  };

  const handleReload = async (): Promise<void> => {
    if (!doc) return;
    if (doc.dirty && !window.confirm('放弃当前未保存的修改并重新读取磁盘上的贴图？')) return;
    await reloadTextureFromDisk();
    notify('info', '已重新读取磁盘贴图', doc.path);
  };

  return (
    <div
      ref={railRef}
      className={`lh-tex-rail ${twoColumn ? 'two-col' : ''}`}
      role="toolbar"
      aria-label="贴图工具"
      aria-orientation="vertical"
      data-toolbar-mode={toolbarMode}
    >
      <div className="lh-tex-rail-group">{DRAW_ENTRIES.map(renderEntry)}</div>

      <span className="lh-tex-rail-sep" aria-hidden="true" />

      <div className="lh-tex-rail-group" role="group" aria-label="图层变换">
        <span className="lh-tex-rail-group-cap" aria-hidden="true">
          变换
        </span>
        {TRANSFORM_TOOLS.map(renderTool)}
      </div>

      <span className="lh-tex-rail-sep" aria-hidden="true" />

      <div className="lh-tex-rail-group" role="group" aria-label="选择">
        <span className="lh-tex-rail-group-cap" aria-hidden="true">
          选择
        </span>
        {folded ? (
          <GroupToolButton
            group={SELECTION_GROUP}
            currentId={currentToolForGroup(SELECTION_GROUP)}
            active={SELECTION_GROUP.tools.some((tool) => tool.id === activeTool)}
            onSelect={(tool) => chooseGroupTool(SELECTION_GROUP, tool)}
          />
        ) : (
          SELECTION_GROUP.tools.map(renderTool)
        )}
        {renderTool(SELECT_LASSO)}
        <button
          type="button"
          className="lh-tex-rail-btn lh-tex-rail-selection-clear"
          title="取消选区 (Ctrl+D)"
          aria-label="取消选区"
          disabled={!selection}
          onClick={() => state().clearSelection()}
        >
          <RailIcon>
            <rect x="4" y="5" width="16" height="14" rx="1" strokeDasharray="3 2" />
            <path d="m9.5 9.5 5 5M14.5 9.5l-5 5" />
          </RailIcon>
        </button>
      </div>

      <span className="lh-tex-rail-sep" aria-hidden="true" />

      <div className="lh-tex-rail-group lh-tex-rail-brush-group" role="group" aria-label="画笔粗细">
        <span className="lh-tex-rail-group-cap" aria-hidden="true">
          粗细
        </span>
        <BrushShapeToolButton />
        <BrushPresetButtons direction="column" />
        <BrushCustomButton />
      </div>

      <span className="lh-tex-rail-sep" aria-hidden="true" />

      <div className="lh-tex-rail-group">
        <button
          type="button"
          className="lh-tex-rail-btn"
          title={`撤销${historyInfo.undoLabel ? `：${historyInfo.undoLabel}` : ''} (Ctrl+Z)`}
          aria-label="撤销"
          disabled={!historyInfo.canUndo}
          onClick={() => state().undo()}
        >
          <RailIcon>
            <path d="M9 7 4 12l5 5" />
            <path d="M4 12h10a5 5 0 0 1 0 10H8" />
          </RailIcon>
        </button>
        <button
          type="button"
          className="lh-tex-rail-btn"
          title={`重做${historyInfo.redoLabel ? `：${historyInfo.redoLabel}` : ''} (Ctrl+Shift+Z)`}
          aria-label="重做"
          disabled={!historyInfo.canRedo}
          onClick={() => state().redo()}
        >
          <RailIcon>
            <path d="m15 7 5 5-5 5" />
            <path d="M20 12H10a5 5 0 0 0 0 10h6" />
          </RailIcon>
        </button>
      </div>

      <span className="lh-tex-rail-sep" aria-hidden="true" />

      <div className="lh-tex-rail-group">
        <button
          type="button"
          className="lh-tex-rail-btn"
          title="适应窗口 (F)"
          aria-label="适应窗口"
          onClick={() => state().requestFit()}
        >
          <RailIcon>
            <path d="M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5" />
          </RailIcon>
        </button>
        <button
          type="button"
          className={`lh-tex-rail-btn ${grid ? 'active' : ''}`}
          title="像素网格"
          aria-label="像素网格"
          aria-pressed={grid}
          onClick={() => state().setGrid(!grid)}
        >
          <RailIcon>
            <rect x="4" y="4" width="16" height="16" />
            <path d="M9.3 4v16M14.6 4v16M4 9.3h16M4 14.6h16" />
          </RailIcon>
        </button>
        <button
          type="button"
          className={`lh-tex-rail-btn ${tilePreview ? 'active' : ''}`}
          title="连续贴图视图（3×3，中间方块可绘制）"
          aria-label="连续贴图视图"
          aria-pressed={tilePreview}
          onClick={() => state().setTilePreview(!tilePreview)}
        >
          <RailIcon>
            <rect x="3" y="3" width="18" height="18" />
            <path d="M9 3v18M15 3v18M3 9h18M3 15h18" />
            <rect x="9" y="9" width="6" height="6" />
          </RailIcon>
        </button>
      </div>

      <div className="lh-tex-rail-spacer" />

      {/* Drawing-queue pagination: saves the active texture before switching. */}
      <div className="lh-tex-rail-group lh-tex-rail-queue">
        <span
          className="lh-tex-rail-counter"
          title={hasQueue ? `绘制队列 ${queuePosition} / ${queueLength}` : '尚未生成绘制队列'}
        >
          {hasQueue ? `${queuePosition}/${queueLength}` : '—'}
        </span>
        <button
          type="button"
          className="lh-tex-rail-btn"
          title="上一项（保存当前贴图后翻页）"
          aria-label="上一项"
          disabled={!hasQueue || queueIndex <= 0}
          onClick={() => void navigateQueue('prev')}
        >
          <RailIcon>
            <path d="m6 14 6-6 6 6" />
          </RailIcon>
        </button>
        <button
          type="button"
          className="lh-tex-rail-btn"
          title="下一项（保存当前贴图后翻页）"
          aria-label="下一项"
          disabled={!hasQueue || queueIndex + 1 >= queueLength}
          onClick={() => void navigateQueue('next')}
        >
          <RailIcon>
            <path d="m6 10 6 6 6-6" />
          </RailIcon>
        </button>
      </div>

      <div className="lh-tex-rail-group">
        <button
          type="button"
          className="lh-tex-rail-btn lh-tex-rail-save"
          title={dirty ? '写回项目（有未保存修改）' : '写回项目'}
          aria-label="写回项目"
          disabled={!doc || saving}
          onClick={() => void handleSave()}
        >
          <RailIcon>
            <path d="M5 4h11l3 3v13H5z" />
            <path d="M9 4v6h6V4" />
            <path d="M9 20v-6h6v6" />
          </RailIcon>
          {dirty ? <span className="lh-tex-rail-dirty" aria-hidden="true" /> : null}
        </button>
        <button
          type="button"
          className="lh-tex-rail-btn"
          title="还原磁盘（丢弃修改并重新读取）"
          aria-label="还原磁盘"
          disabled={!doc}
          onClick={() => void handleReload()}
        >
          <RailIcon>
            <path d="M20 11a8 8 0 1 0-2.3 6.4" />
            <path d="M20 4v7h-7" />
          </RailIcon>
        </button>
      </div>
    </div>
  );
}

export type BrushDrawingTool = 'pencil' | 'eraser' | 'fill' | 'line' | 'rect' | 'ellipse';

export function BrushDrawingToolbar({ tool, onSelect }: {
  tool: BrushDrawingTool;
  onSelect(tool: BrushDrawingTool): void;
}): React.ReactElement {
  const toolbarMode = useUiStore((state) => state.toolbarMode);
  const [shape, setShape] = useState<ShapeTool>('rect');
  const select = (id: EditorTool): void => {
    const next = id as BrushDrawingTool;
    if (next === 'rect' || next === 'ellipse') setShape(next);
    onSelect(next);
  };
  const button = (entry: ToolEntry): React.ReactElement => (
    <button key={entry.id} type="button" className={`lh-tex-rail-btn ${tool === entry.id ? 'active' : ''}`}
      title={entry.hint ?? entry.label} aria-label={entry.label} aria-pressed={tool === entry.id}
      onClick={() => select(entry.id)}>
      <RailIcon>{TOOL_ICONS[entry.id]}</RailIcon>
    </button>
  );

  return (
    <div className="lh-tex-rail" role="toolbar" aria-label="画笔绘制工具" aria-orientation="vertical">
      <div className="lh-tex-rail-group">
        {[PENCIL, ERASER, FILL, LINE].map(button)}
        {toolbarMode === 'folded' ? (
          <GroupToolButton group={SHAPE_GROUP} currentId={shape}
            active={tool === 'rect' || tool === 'ellipse'} onSelect={select} />
        ) : [RECT, ELLIPSE].map(button)}
      </div>
    </div>
  );
}
type ShapeTool = 'rect' | 'ellipse';
