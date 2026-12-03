import { useEffect, useState } from 'react';
import type { FileEntry, ProgressState, TextureProgressEntry } from '@shared/types';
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

function loadThumb(key: string, path: string): Promise<string | null> {
  const cached = thumbCache.get(key);
  if (cached) return Promise.resolve(cached);
  const pending = thumbPending.get(key);
  if (pending) return pending;
  const promise = (async () => {
    try {
      const bytes = toBytes(await api.project.readFile(path));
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

function QueueThumb({ path, hash }: { path: string; hash: string }): React.ReactElement {
  const key = `${path}@${hash}`;
  const [url, setUrl] = useState<string | null>(() => thumbCache.get(key) ?? null);
  useEffect(() => {
    let alive = true;
    setUrl(thumbCache.get(key) ?? null);
    void loadThumb(key, path).then((result) => {
      if (alive) setUrl(result);
    });
    return () => {
      alive = false;
    };
  }, [key, path]);
  if (!url) return <span className="lh-qb-thumb" />;
  return <img className="lh-qb-thumb" src={url} alt="" draggable={false} />;
}

const STATE_LABEL: Record<ProgressState, string> = {
  todo: '未开始',
  modified: '已修改',
  vanilla: '沿用原版',
};

export interface ProgressTableProps {
  files: FileEntry[];
  progress: Readonly<Record<string, TextureProgressEntry | undefined>>;
  activePath: string | null;
  onOpen(path: string): void;
  onChangeState(path: string, state: ProgressState): void;
}

/** Three-state progress table with thumbnails and inline status selects (§4.5-3). */
export function ProgressTable({
  files,
  progress,
  activePath,
  onOpen,
  onChangeState,
}: ProgressTableProps): React.ReactElement {
  if (files.length === 0) {
    return <div className="lh-empty-note">当前筛选没有贴图。</div>;
  }
  const rows = files.slice(0, MAX_ROWS);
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
            {rows.map((file, position) => {
              const state = progress[file.path]?.state ?? 'todo';
              return (
                <tr
                  key={file.path}
                  className={activePath === file.path ? 'current' : ''}
                  style={{ cursor: 'pointer' }}
                  title={file.path}
                  onClick={() => onOpen(file.path)}
                >
                  <td>{position < MAX_THUMBS ? <QueueThumb path={file.path} hash={file.hash} /> : null}</td>
                  <td className="mono">{displayTexturePath(file.path)}</td>
                  <td>
                    <select
                      className="lh-select"
                      style={{ height: 24, fontSize: 11.5 }}
                      value={state}
                      onClick={(event) => event.stopPropagation()}
                      onChange={(event) => onChangeState(file.path, event.target.value as ProgressState)}
                    >
                      <option value="todo">未开始</option>
                      <option value="modified">已修改</option>
                      <option value="vanilla">沿用原版</option>
                    </select>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {files.length > MAX_ROWS && (
        <div className="lh-hint">
          仅显示前 {MAX_ROWS} 项（当前筛选共 {files.length} 项），用搜索或状态筛选缩小范围。
        </div>
      )}
      <div className="lh-hint">缩略图按需加载，最多 {MAX_THUMBS} 个；状态可直接在下拉框中切换。</div>
    </>
  );
}
