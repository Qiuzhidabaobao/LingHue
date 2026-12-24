import { useMemo } from 'react';
import { computeQueueProgress } from '@shared/drawQueue';
import { useProjectStore } from '../../store/projectStore';
import { useQueueStore } from '../../store/queueStore';
import './QueueProgressRow.css';

/**
 * File-tree header row showing the persisted drawing queue progress
 * (§ queue project persistence). Renders in both the list and thumbnail views;
 * closing it writes `visibleInTree = false` into the project config, and the
 * queue board can show it again.
 */
export function QueueProgressRow(): React.ReactElement | null {
  const info = useProjectStore((s) => s.info);
  const queue = useQueueStore((s) => s.queue);
  const visibleInTree = useQueueStore((s) => s.visibleInTree);
  const progress = info?.config.progress ?? {};
  const summary = useMemo(
    () => computeQueueProgress(queue, info?.files ?? [], progress),
    [queue, info?.files, progress],
  );

  if (!info || queue.length === 0 || !visibleInTree) return null;

  return (
    <div
      className="lh-tree-queue-progress"
      role="status"
      title={`已完成 ${summary.completed} / ${summary.total} 项（含沿用原版） · 覆盖率 ${summary.coverage}%`}
    >
      <span className="lh-tree-queue-progress-label">
        绘制进度 <strong>{summary.percent}%</strong>
      </span>
      <span className="lh-tree-queue-progress-track" aria-hidden="true">
        <span className="lh-tree-queue-progress-fill" style={{ width: `${summary.percent}%` }} />
      </span>
      <span className="lh-tree-queue-progress-count">
        {summary.completed}/{summary.total}
      </span>
      <button
        type="button"
        className="lh-tree-queue-progress-close"
        title="隐藏进度，可在绘制队列中恢复"
        aria-label="隐藏绘制进度"
        onClick={() => useQueueStore.getState().setVisibleInTree(false)}
      >
        ✕
      </button>
    </div>
  );
}
