// Vertical model workspace tool rail (design mock 1).
//
// The rail is intentionally icon-only: native `title` tooltips carry the tool
// hint, the active tool is highlighted and toggles (vertex snap) stay lit.
// Layout order is fixed by the M1 spec:
//   move · rotate · resize · pivot · vertex snap · ─ · undo · redo · save · fit
// plus a pinned "new block model" action at the bottom.

import type { ModelTool } from './ModelViewport';

export interface ModelToolRailProps {
  tool: ModelTool;
  onToolChange(tool: ModelTool): void;
  vertexSnap: boolean;
  onToggleVertexSnap(): void;
  /** A visible, own element is selected and the transform gizmo is usable. */
  canTransform: boolean;
  canUndo: boolean;
  canRedo: boolean;
  dirty: boolean;
  saving: boolean;
  onUndo(): void;
  onRedo(): void;
  onSave(): void;
  onFitView(): void;
  onNewModel(): void;
  /** Drawing queue pagination (0 / 0 when no queue exists). */
  queuePosition?: number;
  queueTotal?: number;
  onQueuePrev?(): void;
  onQueueNext?(): void;
}

type IconName = ModelTool | 'snap' | 'undo' | 'redo' | 'save' | 'fit' | 'new' | 'prev' | 'next';

const TOOLS: Array<{ id: ModelTool; label: string; title: string }> = [
  {
    id: 'move',
    label: '移动元素',
    title: '移动元素：拖动坐标轴平移选中元素（默认 1 格 = 1/16 方块，按住 SHIFT 为 0.1 精细）',
  },
  {
    id: 'rotate',
    label: '旋转元素',
    title: '旋转元素：围绕旋转原点旋转（22.5° 步进，角度限制 -45°～45°）',
  },
  {
    id: 'resize',
    label: '修改元素尺寸',
    title:
      '修改元素尺寸：默认按 1 格步进（锚定最小角）· 按住 ALT 以元素中心对称缩放 · 按住 SHIFT 为 0.1 精细',
  },
  {
    id: 'pivot',
    label: '枢轴',
    title: '枢轴：点击模型，把选中元素的 rotation.origin 设为命中点（默认 1 格吸附，按住 SHIFT 为 0.1 精细）',
  },
];

function Svg(props: {
  children?: React.ReactNode;
  size?: number;
}): React.ReactElement {
  return (
    <svg
      viewBox="0 0 24 24"
      width={props.size ?? 21}
      height={props.size ?? 21}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {props.children}
    </svg>
  );
}

function ToolIcon({ name }: { name: IconName }): React.ReactElement {
  switch (name) {
    case 'move':
      return (
        <Svg>
          <path d="M12 2.6v18.8M2.6 12h18.8" />
          <path d="M9.6 5 12 2.6 14.4 5M9.6 19 12 21.4 14.4 19M5 9.6 2.6 12 5 14.4M19 9.6 21.4 12 19 14.4" />
        </Svg>
      );
    case 'rotate':
      return (
        <Svg>
          <path d="M19.6 12a7.6 7.6 0 1 1-2.23-5.37" />
          <path d="M19.8 3.9v4.6h-4.6" />
        </Svg>
      );
    case 'resize':
      return (
        <Svg>
          <path d="M5.4 18.6 18.6 5.4" />
          <path d="M18.6 5.4 18.4 10M18.6 5.4 14 5.6M5.4 18.6 5.6 14M5.4 18.6 10 18.4" />
        </Svg>
      );
    case 'pivot':
      return (
        <Svg>
          <circle cx="12" cy="12" r="3.7" />
          <path d="M12 2.4v3.6M12 18v3.6M2.4 12h3.6M18 12h3.6" />
          <circle cx="12" cy="12" r="1" fill="currentColor" stroke="none" />
        </Svg>
      );
    case 'snap':
      return (
        <Svg>
          <path d="M7 4.2v6.1a5 5 0 0 0 10 0V4.2" />
          <path d="M7 8.3h4M13 8.3h4M5 4.2h4M15 4.2h4" />
        </Svg>
      );
    case 'undo':
      return (
        <Svg>
          <path d="M4.7 10.1a7.6 7.6 0 0 1 12.5-4.3" />
          <path d="M4.6 4.6v5.6h5.6" />
        </Svg>
      );
    case 'redo':
      return (
        <Svg>
          <path d="M19.3 10.1A7.6 7.6 0 0 0 6.8 5.8" />
          <path d="M19.4 4.6v5.6h-5.6" />
        </Svg>
      );
    case 'save':
      return (
        <Svg size={20}>
          <path d="M4.4 3.8h12l3.2 3.2v13.2H4.4z" />
          <path d="M8 3.8v5.6h7.4V3.8M8 20.2v-6.4h8v6.4" />
        </Svg>
      );
    case 'fit':
      return (
        <Svg>
          <path d="M3.8 9V3.8H9M15 3.8h5.2V9M20.2 15v5.2H15M9 20.2H3.8V15" />
          <path d="M9.2 9.2h5.6v5.6H9.2z" opacity="0.65" />
        </Svg>
      );
    case 'new':
      return (
        <Svg size={20}>
          <rect x="4" y="4" width="16" height="16" rx="2" />
          <path d="M12 8.2v7.6M8.2 12h7.6" />
        </Svg>
      );
    case 'prev':
      return (
        <Svg size={19}>
          <path d="m6 14.4 6-6 6 6" />
        </Svg>
      );
    case 'next':
      return (
        <Svg size={19}>
          <path d="m6 9.6 6 6 6-6" />
        </Svg>
      );
    default:
      return <Svg />;
  }
}

function RailButton(props: {
  icon: IconName;
  title: string;
  active?: boolean;
  disabled?: boolean;
  className?: string;
  onClick?(): void;
  children?: React.ReactNode;
}): React.ReactElement {
  return (
    <button
      type="button"
      className={`lh-mtool-btn${props.active ? ' active' : ''}${props.className ? ` ${props.className}` : ''}`}
      title={props.title}
      aria-label={props.title}
      aria-pressed={props.active}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      <ToolIcon name={props.icon} />
      {props.children}
    </button>
  );
}

export function ModelToolRail(props: ModelToolRailProps): React.ReactElement {
  return (
    <nav className="lh-mtool-rail" aria-label="模型工具栏">
      {TOOLS.map((item) => (
        <RailButton
          key={item.id}
          icon={item.id}
          title={item.title}
          active={props.tool === item.id}
          disabled={!props.canTransform}
          onClick={() => props.onToolChange(item.id)}
        />
      ))}

      <RailButton
        icon="snap"
        title={
          props.vertexSnap
            ? '顶点捕捉：已开启（默认 1 格 = 1/16 方块，按住 SHIFT 为 0.1 精细，点击关闭）'
            : '顶点捕捉：已关闭（完全自由拖动；开启后默认 1 格，按住 SHIFT 为 0.1 精细）'
        }
        active={props.vertexSnap}
        className="lh-mtool-toggle"
        onClick={props.onToggleVertexSnap}
      />

      <span className="lh-mtool-sep" role="separator" />

      <RailButton
        icon="undo"
        title={props.canUndo ? '撤销（Ctrl+Z）' : '撤销（暂无可撤销的操作）'}
        disabled={!props.canUndo}
        onClick={props.onUndo}
      />
      <RailButton
        icon="redo"
        title={props.canRedo ? '重做（Ctrl+Shift+Z）' : '重做（暂无可重做的操作）'}
        disabled={!props.canRedo}
        onClick={props.onRedo}
      />
      <RailButton
        icon="save"
        title={props.saving ? '保存中…' : props.dirty ? '保存（有未保存的修改）' : '保存（没有未保存的修改）'}
        disabled={!props.dirty || props.saving}
        onClick={props.onSave}
      >
        {props.dirty ? <span className="lh-mtool-dirty" aria-hidden="true" /> : null}
      </RailButton>
      <RailButton icon="fit" title="适应视图（显示完整模型）" onClick={props.onFitView} />

      <span className="lh-mtool-sep" role="separator" />
      <span className="lh-mtool-counter" title={props.queueTotal ? `绘制队列 ${props.queuePosition} / ${props.queueTotal}` : '尚未生成绘制队列'}>
        {props.queueTotal ? `${props.queuePosition}/${props.queueTotal}` : '—'}
      </span>
      <RailButton
        icon="prev"
        title="上一项（保存当前模型后翻页）"
        disabled={!props.queueTotal || (props.queuePosition ?? 0) <= 1}
        onClick={props.onQueuePrev}
      />
      <RailButton
        icon="next"
        title="下一项（保存当前模型后翻页）"
        disabled={!props.queueTotal || (props.queuePosition ?? 0) >= props.queueTotal}
        onClick={props.onQueueNext}
      />

      <span className="lh-mtool-spacer" />

      <RailButton icon="new" title="新建方块模型" onClick={props.onNewModel} />
    </nav>
  );
}
