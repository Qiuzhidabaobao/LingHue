import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { api } from '../../../api';
import { useUiStore } from '../../../store/uiStore';
import { useBrushStore } from '../state/brushStore';
import { useBrushEditorStore } from '../state/brushEditorStore';
import { BrushThumb } from './BrushThumb';

const PICKER_WIDTH = 320;
const PICKER_HEIGHT = 420;
const MARGIN = 8;

/**
 * Right-click window for the brush-shape tool: choose a built-in / drawn
 * brush, create or edit one, delete custom entries, and import / export a
 * `.lhbrush` library file.
 */
export function BrushPicker({
  trigger,
  onClose,
}: {
  /** The rail button that opened the picker (outside-click guard + anchor). */
  trigger: HTMLElement | null;
  onClose: () => void;
}): React.ReactElement | null {
  const popoverRef = useRef<HTMLDivElement>(null);
  const brushes = useBrushStore((s) => s.brushes);
  const activeBrushId = useBrushStore((s) => s.activeBrushId);
  const setActiveBrush = useBrushStore((s) => s.setActiveBrush);
  const removeBrush = useBrushStore((s) => s.removeBrush);
  const importLibrary = useBrushStore((s) => s.importLibrary);
  const exportLibrary = useBrushStore((s) => s.exportLibrary);
  const openEditor = useUiStore((s) => s.openEditor);
  const notify = useUiStore((s) => s.notify);
  const editorStore = useBrushEditorStore.getState;
  const dirtyDraft = useBrushEditorStore((s) => s.dirty);

  useEffect(() => {
    const isInside = (target: EventTarget | null): boolean => {
      if (!(target instanceof Node)) return false;
      return Boolean(
        popoverRef.current?.contains(target) || (trigger ? trigger.contains(target) : false),
      );
    };
    const onPointerDown = (event: PointerEvent): void => {
      if (!isInside(event.target)) onClose();
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    const close = (): void => onClose();
    const onScroll = (event: Event): void => {
      if (event.target instanceof Node && popoverRef.current?.contains(event.target)) return;
      close();
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [onClose, trigger]);

  if (!trigger) return null;
  const rect = trigger.getBoundingClientRect();
  let left = rect.right + MARGIN;
  let top = rect.top;
  if (left + PICKER_WIDTH > window.innerWidth - MARGIN) {
    left = Math.max(MARGIN, rect.left - PICKER_WIDTH - MARGIN);
  }
  top = Math.max(MARGIN, Math.min(top, window.innerHeight - PICKER_HEIGHT - MARGIN));

  const builtins = brushes.filter((brush) => brush.builtin);
  const custom = brushes.filter((brush) => !brush.builtin);
  const active = brushes.find((brush) => brush.id === activeBrushId) ?? brushes[0];

  const select = (id: string): void => {
    setActiveBrush(id);
    onClose();
  };

  const startNew = (): void => {
    if (dirtyDraft && !window.confirm('当前画笔有未保存的修改，新建会丢弃它。继续？')) return;
    editorStore().openNew();
    openEditor('brush');
    onClose();
  };

  const editActive = (): void => {
    if (!active) return;
    if (dirtyDraft && !window.confirm('当前画笔有未保存的修改，打开其他画笔会丢弃它。继续？')) return;
    editorStore().openExisting(active.id);
    openEditor('brush');
    onClose();
  };

  const deleteActive = (): void => {
    if (!active || active.builtin) return;
    if (!window.confirm(`删除画笔「${active.name}」？此操作不可撤销。`)) return;
    if (removeBrush(active.id)) notify('info', '已删除画笔', active.name);
  };

  const handleImport = async (): Promise<void> => {
    try {
      const result = await api.brushes.importFile();
      if (!result) return;
      const imported = importLibrary(result.data);
      if (!imported.ok) {
        notify('warning', '导入画笔失败', imported.error);
        return;
      }
      notify('success', '画笔已导入', `${imported.added} 个 · ${result.path}`);
    } catch (err) {
      notify('error', '导入画笔失败', (err as Error).message);
    }
  };

  const handleExport = async (): Promise<void> => {
    try {
      const data = exportLibrary();
      const written = await api.brushes.exportFile({
        defaultName: 'linghue-brushes.lhbrush',
        data,
      });
      if (!written) return;
      notify('success', '画笔已导出', written);
    } catch (err) {
      notify('error', '导出画笔失败', (err as Error).message);
    }
  };

  return createPortal(
    <div
      ref={popoverRef}
      className="lh-brush-picker"
      style={{ left, top }}
      role="dialog"
      aria-label="选择画笔"
    >
      <div className="lh-brush-picker-head">
        <span className="lh-brush-picker-title">画笔选择</span>
        <div className="lh-brush-picker-actions">
          <button type="button" className="lh-btn sm primary" title="新建画笔" onClick={startNew}>
            新建
          </button>
          <button type="button" className="lh-btn sm" title="导入 .lhbrush 画笔库" onClick={() => void handleImport()}>
            导入
          </button>
          <button type="button" className="lh-btn sm" title="导出画笔库为 .lhbrush" onClick={() => void handleExport()}>
            导出
          </button>
        </div>
      </div>

      <div className="lh-brush-picker-group">
        <span className="lh-brush-picker-cap">自带画笔</span>
        <div className="lh-brush-picker-grid">
          {builtins.map((brush) => (
            <button
              key={brush.id}
              type="button"
              className={`lh-brush-picker-item ${brush.id === activeBrushId ? 'active' : ''}`}
              title={brush.hint ?? brush.name}
              onClick={() => select(brush.id)}
            >
              <BrushThumb brush={brush} pixels={44} />
              <span className="lh-brush-picker-name">{brush.name}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="lh-brush-picker-group">
        <span className="lh-brush-picker-cap">我的画笔</span>
        {custom.length === 0 ? (
          <div className="lh-brush-picker-hint">
            还没有自定义画笔。点「新建」打开「画笔」操作区，用黑色画出笔尖后保存。
          </div>
        ) : (
          <div className="lh-brush-picker-grid">
            {custom.map((brush) => (
              <button
                key={brush.id}
                type="button"
                className={`lh-brush-picker-item ${brush.id === activeBrushId ? 'active' : ''}`}
                title={`${brush.name} · ${brush.size}×${brush.size}`}
                onClick={() => select(brush.id)}
              >
                <BrushThumb brush={brush} pixels={44} />
                <span className="lh-brush-picker-name">{brush.name}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="lh-brush-picker-actions" style={{ marginLeft: 0, justifyContent: 'flex-end' }}>
        <button
          type="button"
          className="lh-btn sm"
          title="编辑当前画笔（自带画笔会复制为新画笔）"
          onClick={editActive}
        >
          编辑当前
        </button>
        <button
          type="button"
          className="lh-btn sm danger"
          title="删除当前自定义画笔"
          disabled={!active || active.builtin}
          onClick={deleteActive}
        >
          删除
        </button>
      </div>

      <div className="lh-brush-picker-hint">
        左键画笔按钮打开「画笔」操作区；右键打开此窗口。绘制贴图时按所选形状落笔，并高亮笔尖外轮廓。
      </div>
    </div>,
    document.body,
  );
}
