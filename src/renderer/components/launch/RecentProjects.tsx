import type { RecentProjectEntry, RecentView } from '@shared/types';

export interface RecentProjectsProps {
  recents: RecentProjectEntry[];
  view: RecentView;
  loading: boolean;
  openingPath: string | null;
  onOpen(entry: RecentProjectEntry): void;
  onRemove(path: string): void;
  onViewChange(view: RecentView): void;
}

/** `2026/12/4` — no zero padding, matching the design. */
function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`;
}

/** Windows paths are shown with forward slashes in the launch page. */
function displayPath(path: string): string {
  return path.replace(/\\/g, '/');
}

function versionLine(entry: RecentProjectEntry): string {
  return `java ${entry.javaVersion} / 基岩 ${entry.bedrockVersion}`;
}

/** `最近项目` panel with the table and thumbnail presentations. */
export function RecentProjects({
  recents,
  view,
  loading,
  openingPath,
  onOpen,
  onRemove,
  onViewChange,
}: RecentProjectsProps): React.ReactElement {
  const removeButton = (entry: RecentProjectEntry, className: string): React.ReactElement => (
    <button
      type="button"
      className={`lh-launch-remove ${className}`}
      title="从最近项目移除"
      aria-label={`从最近项目移除 ${entry.name}`}
      onClick={(event) => {
        event.stopPropagation();
        onRemove(entry.path);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.stopPropagation();
          event.preventDefault();
          onRemove(entry.path);
        }
      }}
    >
      ✕
    </button>
  );

  const table = (
    <div className="lh-launch-grid-table">
      {recents.map((entry) => (
        <div
          key={entry.path}
          role="button"
          tabIndex={0}
          className={[
            'lh-launch-card',
            entry.available ? '' : 'is-missing',
            openingPath === entry.path ? 'is-opening' : '',
          ]
            .filter(Boolean)
            .join(' ')}
          title={entry.available ? entry.path : '路径不存在'}
          onClick={() => onOpen(entry)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              onOpen(entry);
            }
          }}
        >
          <span className="lh-launch-card-thumb" aria-hidden={!entry.thumbnail}>
            {entry.thumbnail && <img src={entry.thumbnail} alt="" draggable={false} />}
          </span>
          <span className="lh-launch-card-text">
            <span className="lh-launch-card-title">{entry.name}</span>
            <span className="lh-launch-card-meta">{formatDate(entry.lastOpenedAt)}</span>
            <span className="lh-launch-card-meta lh-launch-card-path">{displayPath(entry.path)}</span>
            <span className="lh-launch-card-meta">{versionLine(entry)}</span>
          </span>
          {removeButton(entry, 'lh-launch-remove-card')}
        </div>
      ))}
    </div>
  );

  const thumbnails = (
    <div className="lh-launch-grid-thumbs">
      {recents.map((entry) => (
        <div
          key={entry.path}
          role="button"
          tabIndex={0}
          className={[
            'lh-launch-thumb',
            entry.available ? '' : 'is-missing',
            openingPath === entry.path ? 'is-opening' : '',
          ]
            .filter(Boolean)
            .join(' ')}
          title={entry.available ? entry.name : `${entry.name}（路径不存在）`}
          onClick={() => onOpen(entry)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              onOpen(entry);
            }
          }}
        >
          <span className="lh-launch-thumb-image">
            {entry.thumbnail && <img src={entry.thumbnail} alt="" draggable={false} />}
          </span>
          <span className="lh-launch-thumb-overlay">
            <span className="lh-launch-thumb-name">{entry.name}</span>
            <span className="lh-launch-thumb-ver">{versionLine(entry)}</span>
          </span>
          {removeButton(entry, 'lh-launch-remove-thumb')}
        </div>
      ))}
    </div>
  );

  let body: React.ReactNode = null;
  if (!loading) {
    if (recents.length === 0) {
      body = (
        <div className="lh-launch-empty">
          <span className="lh-launch-empty-title">还没有最近项目</span>
          <span className="lh-launch-empty-hint">新建或打开项目后会显示在这里</span>
        </div>
      );
    } else {
      body = view === 'thumbnails' ? thumbnails : table;
    }
  }

  return (
    <section className="lh-launch-panel" aria-label="最近项目">
      <div className="lh-launch-panel-head">
        <span className="lh-launch-panel-title">最近项目</span>
        <div className="lh-launch-views" role="group" aria-label="最近项目展现方式">
          <button
            type="button"
            className={`lh-launch-view-btn${view === 'table' ? ' is-active' : ''}`}
            aria-pressed={view === 'table'}
            onClick={() => onViewChange('table')}
          >
            表格
          </button>
          <span className="lh-launch-view-sep" aria-hidden="true">
            \
          </span>
          <button
            type="button"
            className={`lh-launch-view-btn${view === 'thumbnails' ? ' is-active' : ''}`}
            aria-pressed={view === 'thumbnails'}
            onClick={() => onViewChange('thumbnails')}
          >
            缩略图
          </button>
        </div>
      </div>
      <div className={`lh-launch-panel-body lh-launch-panel-body-${view}`}>{body}</div>
    </section>
  );
}
