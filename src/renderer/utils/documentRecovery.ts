import { useEffect, useRef } from 'react';
import { createRecovery, draftKey } from './recoveryStore';

export function askRecovery(path: string, changed: boolean, time: number) {
  return window.confirm('发现未保存的草稿（' + new Date(time).toLocaleString() + '）\n' + path +
    (changed ? '\n磁盘文件已更改。恢复后保存或切换编辑器可能覆盖这些更改。' : '') +
    '\n确定恢复到编辑器，取消则丢弃草稿。');
}

export function useDocumentRecovery(root: string | undefined, path: string | null, kind: 'text' | 'json',
  value: string, ready: boolean, warn: () => void) {
  const active = useRef<ReturnType<typeof createRecovery> | null>(null);
  useEffect(() => {
    function flush() { active.current?.flush(); }
    window.addEventListener('pagehide', flush);
    window.addEventListener('blur', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      window.removeEventListener('blur', flush);
      flush();
      active.current = null;
    };
  }, [root, path]);
  useEffect(() => { if (ready) active.current?.edit(value); }, [ready, value]);
  function open(base: string) {
    if (!root || !path) return base;
    try {
      const recovery = createRecovery(draftKey(root, path, kind), base, localStorage, warn);
      active.current = recovery;
      return recovery.restore((changed, time) => askRecovery(path, changed, time), kind === 'json');
    } catch { warn(); return base; }
  }
  return { open, active };
}
