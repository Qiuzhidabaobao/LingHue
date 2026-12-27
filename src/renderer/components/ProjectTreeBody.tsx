import { useLayoutEffect, useRef, useState } from 'react';
import { editorViews } from '../editors/editorViews';
import { visibleTreeWindow, type TreeRow } from './projectTreeUtils';

interface Props {
  project?: string;
  scope: string;
  ready: boolean;
  filtered: boolean;
  embedded: boolean;
  gallery: boolean;
  selected: number;
  rows: TreeRow[];
  renderRow(row: TreeRow): React.ReactNode;
  onClick(event: React.MouseEvent<HTMLDivElement>): void;
  children?: React.ReactNode;
}

/** Keep scroll updates local: scrolling must never rebuild the entire file index. */
export function ProjectTreeBody({
  project, scope, ready, filtered, embedded, gallery, selected, rows, renderRow, onClick, children,
}: Props) {
  const host = useRef<HTMLDivElement>(null);
  const restored = useRef(false);
  const [viewport, setViewport] = useState(() => ({
    top: ready && !filtered ? editorViews.get(project, scope).treeScroll ?? 0 : 0,
    height: 600,
  }));

  useLayoutEffect(() => {
    const body = host.current;
    restored.current = false;
    if (!body || !ready) return;
    const measure = () => {
      if (body.clientHeight < 1) return;
      if (!restored.current) {
        body.scrollTop = filtered ? 0 : editorViews.get(project, scope).treeScroll ?? 0;
        restored.current = true;
      }
      const top = body.scrollTop;
      const height = body.clientHeight;
      if (!gallery) setViewport(prev => prev.height === height && prev.top === top ? prev : { height, top });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(body);
    return () => observer.disconnect();
  }, [project, scope, ready, filtered, gallery]);

  const slice = visibleTreeWindow(rows.length, viewport.top, viewport.height, embedded ? 22 : 23);
  return (
    <div
      ref={host}
      className={'lh-sidebar-body ' + (gallery ? 'lh-gallery' : 'lh-tree' + (rows.length > 120 ? ' lh-tree-virtual' : ''))}
      onClick={onClick}
      onScroll={event => {
        const top = event.currentTarget.scrollTop;
        if (!gallery) setViewport(prev => prev.top === top ? prev : { ...prev, top });
        if (ready && !filtered && restored.current && event.currentTarget.clientHeight > 0) {
          editorViews.set(project, scope, { treeScroll: top });
        }
      }}
    >
      {selected > 1 && <div className="lh-tree-multi-note" role="status">
        已选 {selected} 项 · Shift 连选 / Ctrl 多选{gallery ? ' / 拖动框选 / Ctrl+A 全选' : ''}
      </div>}
      {children ?? <>
        {slice.before > 0 && <div aria-hidden style={{ height: slice.before }} />}
        {rows.slice(slice.start, slice.end).map(renderRow)}
        {slice.after > 0 && <div aria-hidden style={{ height: slice.after }} />}
      </>}
    </div>
  );
}
