import { useMemo, useState } from 'react';
import { Modal } from '../ui/Modal';
import { displayTexturePath, groupPathsByDirectory } from '../../queue/buildQueue';

export interface CustomScopeDialogProps {
  textures: string[];
  selected: string[];
  onApply(selected: string[]): void;
  onClose(): void;
  /** False when the queue folder is not `textures` (models / lang / …). */
  texturesOnly?: boolean;
}

function groupLabel(directory: string): string {
  if (!directory) return '（根目录）';
  const relative = displayTexturePath(directory);
  return relative === '.' ? '（贴图根目录）' : relative;
}

/** Searchable, directory-grouped checkbox picker for the custom queue scope (§4.5-1). */
export function CustomScopeDialog({
  textures,
  selected,
  onApply,
  onClose,
  texturesOnly = true,
}: CustomScopeDialogProps): React.ReactElement {
  const [query, setQuery] = useState('');
  const [draft, setDraft] = useState<Set<string>>(() => new Set(selected));

  const groups = useMemo(
    () => groupPathsByDirectory(textures, query, { texturesOnly }),
    [textures, query, texturesOnly],
  );
  const visiblePaths = useMemo(() => groups.flatMap((group) => group.paths), [groups]);
  const visibleSelected = useMemo(
    () => visiblePaths.filter((path) => draft.has(path)).length,
    [visiblePaths, draft],
  );
  const allVisibleSelected = visiblePaths.length > 0 && visibleSelected === visiblePaths.length;

  const toggle = (path: string): void => {
    setDraft((previous) => {
      const next = new Set(previous);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const setPaths = (paths: readonly string[], checked: boolean): void => {
    setDraft((previous) => {
      const next = new Set(previous);
      for (const path of paths) {
        if (checked) next.add(path);
        else next.delete(path);
      }
      return next;
    });
  };

  const invertVisible = (): void => {
    setDraft((previous) => {
      const next = new Set(previous);
      for (const path of visiblePaths) {
        if (next.has(path)) next.delete(path);
        else next.add(path);
      }
      return next;
    });
  };

  return (
    <Modal
      title="自定义勾选队列项"
      width={720}
      onClose={onClose}
      footer={
        <div className="lh-qb-check-footer">
          <span className="lh-hint">
            已选 {draft.size} / {textures.length}
            {query.trim() ? ` · 当前筛选 ${visiblePaths.length}` : ''}
          </span>
          <div className="lh-toolbar-spacer" />
          <button className="lh-btn ghost" onClick={() => setDraft(new Set(textures))}>
            全选全部
          </button>
          <button className="lh-btn ghost" onClick={onClose}>
            取消
          </button>
          <button className="lh-btn primary" onClick={() => onApply([...draft])}>
            应用勾选
          </button>
        </div>
      }
    >
      <div className="lh-row" style={{ flexWrap: 'wrap' }}>
        <input
          autoFocus
          className="lh-qb-search"
          placeholder="搜索路径…"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <button className="lh-btn sm ghost" onClick={() => setPaths(visiblePaths, true)}>
          全选当前筛选
        </button>
        <button className="lh-btn sm ghost" onClick={() => setPaths(visiblePaths, false)}>
          取消当前筛选
        </button>
        <button className="lh-btn sm ghost" onClick={invertVisible}>
          反选当前筛选
        </button>
        <span className="lh-hint">
          {allVisibleSelected ? '当前筛选已全选' : `当前筛选 ${visibleSelected} / ${visiblePaths.length}`}
        </span>
      </div>

      <div className="lh-qb-check-list">
        {groups.length === 0 ? (
          <div className="lh-empty-note">没有匹配的文件。</div>
        ) : (
          groups.map((group) => {
            const checked = group.paths.filter((path) => draft.has(path)).length;
            const all = checked === group.paths.length;
            return (
              <div className="lh-qb-check-group" key={group.directory || '(root)'}>
                <label className="lh-qb-check-group-head">
                  <input type="checkbox" checked={all} onChange={() => setPaths(group.paths, !all)} />
                  <span className="lh-qb-check-dir" title={group.directory}>
                    {groupLabel(group.directory)}
                  </span>
                  <span className="lh-hint">
                    {checked} / {group.paths.length}
                  </span>
                </label>
                {group.paths.map((path) => (
                  <label className="lh-qb-check-file" key={path} title={path}>
                    <input type="checkbox" checked={draft.has(path)} onChange={() => toggle(path)} />
                    <span>{displayTexturePath(path)}</span>
                  </label>
                ))}
              </div>
            );
          })
        )}
      </div>
    </Modal>
  );
}
