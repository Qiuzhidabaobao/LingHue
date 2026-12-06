import { useRef, useState } from 'react';
import { useBrushStore } from '../state/brushStore';
import { useBrushEditorStore } from '../state/brushEditorStore';
import { useUiStore } from '../../../store/uiStore';
import { BrushThumb } from './BrushThumb';
import { BrushPicker } from './BrushPicker';

/**
 * Brush-shape control in the brush-size rail group.
 *
 * Left click opens the 画笔 workspace area (resuming an unfinished draft);
 * right click opens the brush picker window with the built-in / drawn brushes
 * plus create / import / export actions.
 */
export function BrushShapeToolButton(): React.ReactElement {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const brushes = useBrushStore((s) => s.brushes);
  const activeBrushId = useBrushStore((s) => s.activeBrushId);
  const openEditor = useUiStore((s) => s.openEditor);
  const activeEditor = useUiStore((s) => s.activeEditor);
  const editorStore = useBrushEditorStore.getState;
  const brush = brushes.find((item) => item.id === activeBrushId) ?? brushes[0];

  const openBrushArea = (): void => {
    // Reuse the unfinished draft when there is one; otherwise start blank.
    if (!useBrushEditorStore.getState().draft) editorStore().openNew();
    openEditor('brush');
  };

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={`lh-tex-rail-btn lh-tex-rail-brush-shape ${
          open || activeEditor === 'brush' ? 'active' : ''
        }`}
        title={`画笔形状：左键打开「画笔」操作区；右键选择 / 新建画笔（当前：${brush?.name ?? '—'}）`}
        aria-label="画笔形状"
        aria-pressed={activeEditor === 'brush'}
        aria-haspopup="dialog"
        onClick={openBrushArea}
        onContextMenu={(event) => {
          event.preventDefault();
          setOpen((value) => !value);
        }}
      >
        {brush ? <BrushThumb brush={brush} pixels={20} /> : <span aria-hidden="true">笔</span>}
        <span className="lh-tex-rail-brush-shape-dot" aria-hidden="true" />
      </button>
      {open ? <BrushPicker trigger={buttonRef.current} onClose={() => setOpen(false)} /> : null}
    </>
  );
}
