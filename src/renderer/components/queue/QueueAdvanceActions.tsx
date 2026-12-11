import { useState } from 'react';
import { completeQueueItemAndOpenNext } from '../../queue/queueNavigation';
import { useProjectStore } from '../../store/projectStore';
import { useQueueStore } from '../../store/queueStore';
import type { ProgressState } from '@shared/types';

export function QueueAdvanceActions({ path, saveCurrent }: {
  path?: string;
  saveCurrent?: () => Promise<boolean>;
}): React.ReactElement | null {
  const activePath = useProjectStore((state) => state.activePath);
  const queue = useQueueStore((state) => state.queue);
  const [busy, setBusy] = useState(false);
  const current = path ?? activePath;
  if (!current || !queue.includes(current)) return null;

  const advance = async (status: Exclude<ProgressState, 'todo'>): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      await completeQueueItemAndOpenNext(current, status, saveCurrent);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="lh-row lh-queue-advance" role="group" aria-label="绘制队列处理">
      <button type="button" className="lh-btn sm ghost" disabled={busy}
        title="保存当前文件，标记为已修改并打开下一项"
        onClick={() => void advance('modified')}>完成并打开下一项</button>
      <button type="button" className="lh-btn sm ghost" disabled={busy}
        title="保存当前文件，标记为沿用原版并打开下一项"
        onClick={() => void advance('vanilla')}>沿用原版并打开下一项</button>
    </div>
  );
}
