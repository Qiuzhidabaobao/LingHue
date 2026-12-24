import { createThumbnailCache } from '../../utils/thumbnailCache';
import { useEffect, useState } from 'react';
import type { ProgressState } from '@shared/types';
import { displayQueueState, type DrawQueueBoardItem } from '@shared/drawQueue';
import { displayTexturePath } from '../../queue/buildQueue';

const MAX_ROWS = 400;
/** §4.5-3: only load thumbnails for roughly one screenful. */
const MAX_THUMBS = 60;
const thumbCache = createThumbnailCache(140);

function QueueThumb({ item }: { item: DrawQueueBoardItem }): React.ReactElement {
  // Missing project files fall back to the read-only vanilla reference image.
  const source: 'project' | 'reference' = item.inProject ? 'project' : 'reference';
  const key = `${source}:${item.path}@${item.hash}`;
  const [url, setUrl] = useState<string | null>(() => thumbCache.get(key));
  useEffect(() => {
    let alive = true;
    setUrl(thumbCache.get(key));
    if (!/\.png$/i.test(item.path)) {
      setUrl(null);
      return () => {
        alive = false;
      };
    }
    void thumbCache.load(key, item.path, source).then((result) => {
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
  modified: '绘制中',
  finished: '已完成',
  vanilla: '沿用原版',
};

const DISPLAY_STATE_LABEL = {
  ...STATE_LABEL,
  existing: '已有待确认',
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
                    item.inProject ? '' : '\n仅原版'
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
                                          <select
                        className="lh-select"
                        style={{ height: 24, fontSize: 11.5 }}
                        value={item.state}
                        aria-label={`${item.path} 的绘制状态`}
                        onClick={(event) => event.stopPropagation()}
                        onChange={(event) => onChangeState(item.path, event.target.value as ProgressState)}
                      >
                        <option value="todo">{item.inProject ? '已有待确认' : '待绘制'}</option>
                        <option value="modified">绘制中</option>
                        <option value="finished" disabled={!item.inProject}>已完成</option>
                        <option value="vanilla">沿用原版</option>
                      </select>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {items.length > MAX_ROWS && (
        <div className="lh-hint">
          显示前 {MAX_ROWS} 项，共 {items.length} 项。
        </div>
      )}
    </>
  );
}
