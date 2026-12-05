import { useEffect, useState } from 'react';
import type { ProgressState } from '@shared/types';
import { displayQueueState, type DrawQueueBoardItem } from '@shared/drawQueue';
import { api, toBytes } from '../../api';
import { displayTexturePath } from '../../queue/buildQueue';

const MAX_ROWS = 400;
/** §4.5-3: only load thumbnails for roughly one screenful. */
const MAX_THUMBS = 60;
const CACHE_LIMIT = 140;

const thumbCache = new Map<string, string>();
const thumbPending = new Map<string, Promise<string | null>>();

function cacheThumb(key: string, url: string): void {
  if (thumbCache.size >= CACHE_LIMIT) {
    const oldest = thumbCache.keys().next().value;
    if (oldest) {
      const stale = thumbCache.get(oldest);
      if (stale) URL.revokeObjectURL(stale);
      thumbCache.delete(oldest);
    }
  }
  thumbCache.set(key, url);
}

function loadThumb(key: string, path: string, source: 'project' | 'reference'): Promise<string | null> {
  const cached = thumbCache.get(key);
  if (cached) return Promise.resolve(cached);
  const pending = thumbPending.get(key);
  if (pending) return pending;
  const promise = (async () => {
    try {
      const bytes = toBytes(
        source === 'reference' ? await api.reference.readFile(path) : await api.project.readFile(path),
      );
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const url = URL.createObjectURL(new Blob([copy], { type: 'image/png' }));
      if (thumbCache.has(key)) URL.revokeObjectURL(url);
      else cacheThumb(key, url);
      return url;
    } catch {
      return null;
    } finally {
      thumbPending.delete(key);
    }
  })();
  thumbPending.set(key, promise);
  return promise;
}

function QueueThumb({ item }: { item: DrawQueueBoardItem }): React.ReactElement {
  // Missing project files fall back to the read-only vanilla reference image.
  const source: 'project' | 'reference' = item.inProject ? 'project' : 'reference';
  const key = `${source}:${item.path}@${item.hash}`;
  const [url, setUrl] = useState<string | null>(() => thumbCache.get(key) ?? null);
  useEffect(() => {
    let alive = true;
    setUrl(thumbCache.get(key) ?? null);
    if (!/\.png$/i.test(item.path)) {
      setUrl(null);
      return () => {
        alive = false;
      };
    }
    void loadThumb(key, item.path, source).then((result) => {
      if (alive) setUrl(result);
    });
    return () => {
      alive = false;
    };
  }, [key, item.path, source]);
  if (!url) return <span className="lh-qb-thumb" />;
  return <img className="lh-qb-thumb" src={url} alt="" draggable={false} />;
}

const STATE_LABEL: Record<ProgressState, string> = {
  todo: '未开始',
  modified: '已修改',
  vanilla: '沿用原版',
};

const DISPLAY_STATE_LABEL = {
  ...STATE_LABEL,
  done: '已完成',
} as const;

/** Short label for the board (textures keep the familiar stripped path). */
export function displayBoardPath(path: string): string {
  if (/^assets\/[^/]+\/textures\//.test(path)) return displayTexturePath(path);
  return path;
}

export interface ProgressTableProps {
  items: DrawQueueBoardItem[];
  activePath: string | null;
  onOpen(path: string): void;
  onChangeState(path: string, state: ProgressState): void;
}

/** Three-state progress table with thumbnails and inline status selects (§4.5-3). */
export function ProgressTable({
  items,
  activePath,
  onOpen,
  onChangeState,
}: ProgressTableProps): React.ReactElement {
  if (items.length === 0) {
    return <div className="lh-empty-note">当前筛选没有队列项目。</div>;
  }
  const rows = items.slice(0, MAX_ROWS);
  return (
    <>
      <div className="lh-qb-table-wrap">
        <table className="lh-table lh-qb-table">
          <thead>
            <tr>
              <th title="缩略图">图</th>
              <th>路径</th>
              <th style={{ width: 116 }}>状态</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((item, position) => {
              const displayState = displayQueueState(item);
              return (
                <tr
                  key={item.path}
                  className={activePath === item.path ? 'current' : ''}
                  style={{ cursor: 'pointer' }}
                  title={`${item.path}\n${DISPLAY_STATE_LABEL[displayState]}${
                    item.inProject ? '' : '\n（项目中尚未创建，可点「从原版新建当前贴图」）'
                  }`}
                  onClick={() => onOpen(item.path)}
                >
                  <td>{position < MAX_THUMBS ? <QueueThumb item={item} /> : null}</td>
                  <td className="mono">
                    {displayBoardPath(item.path)}
                    {!item.inProject && (
                      <span className="lh-qb-missing-flag" title="项目中尚无此文件">
                        仅原版
                      </span>
                    )}
                  </td>
                  <td>
                    {displayState === 'done' ? (
                      <span className="lh-qb-completed" title="项目中已有该文件，自动视为已完成，无需再标记">
                        已完成
                      </span>
                    ) : (
                      <select
                        className="lh-select"
                        style={{ height: 24, fontSize: 11.5 }}
                        value={item.state}
                        aria-label={`${item.path} 的绘制状态`}
                        onClick={(event) => event.stopPropagation()}
                        onChange={(event) => onChangeState(item.path, event.target.value as ProgressState)}
                      >
                        <option value="todo">未开始</option>
                        <option value="modified">已修改</option>
                        <option value="vanilla">沿用原版</option>
                      </select>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {items.length > MAX_ROWS && (
        <div className="lh-hint">
          仅显示前 {MAX_ROWS} 项（当前筛选共 {items.length} 项），用搜索或状态筛选缩小范围。
        </div>
      )}
      <div className="lh-hint">
        缩略图按需加载，最多 {MAX_THUMBS} 个；状态可直接在下拉框中切换。标注「已完成」的项目内已有文件，属于自动完成，不用再标记；标注「仅原版」的项目在项目内尚无同路径文件。
      </div>
    </>
  );
}
