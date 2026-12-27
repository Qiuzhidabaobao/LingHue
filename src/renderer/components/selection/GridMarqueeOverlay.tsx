import { createPortal } from 'react-dom';
import type { GridMarqueeRect } from './useGridMarquee';
import './gridMarquee.css';

/** Fixed, click-through marquee rectangle rendered above the whole window. */
export function GridMarqueeOverlay({ rect }: { rect: GridMarqueeRect | null }): React.ReactElement | null {
  if (rect === null) return null;
  return createPortal(
    <div
      className="lh-grid-marquee"
      style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }}
      aria-hidden="true"
    />,
    document.body,
  );
}
