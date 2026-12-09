import { useRef, useState } from 'react';
import { useBrushStore } from '../state/brushStore';
import { useUiStore } from '../../../store/uiStore';
import { BrushThumb } from './BrushThumb';
import { BrushPicker } from './BrushPicker';

/**
 * Brush-shape control in the brush-size rail group.
 *
 * Left click activates the pencil. Right click opens the brush picker.
 */
export function BrushShapeToolButton(): React.ReactElement {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const brushes = useBrushStore((s) => s.brushes);
  const activeBrushId = useBrushStore((s) => s.activeBrushId);
  const activeTool = useUiStore((s) => s.activeTool);
  const setActiveTool = useUiStore((s) => s.setActiveTool);
  const brush = brushes.find((item) => item.id === activeBrushId) ?? brushes[0];

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={`lh-tex-rail-btn lh-tex-rail-brush-shape ${
          open || activeTool === 'pencil' ? 'active' : ''
        }`}
        title={`画笔形状：左键启用画笔；右键选择或编辑画笔（当前：${brush?.name ?? '—'}）`}
        aria-label="画笔形状"
        aria-pressed={activeTool === 'pencil'}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          setActiveTool('pencil');
          setOpen(false);
        }}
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
