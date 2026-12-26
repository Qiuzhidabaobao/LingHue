import { useMemo, useState } from 'react';
import { projectProgress } from '@shared/projectProgress';
import { useProjectStore } from '../../store/projectStore';
import { useUiStore } from '../../store/uiStore';
import { openEditorForPath } from '../../utils/openFile';
import { ProgressTable } from './ProgressTable';

export function ProjectProgress() {
  const info = useProjectStore(s => s.info);
  const reference = useProjectStore(s => s.referenceFiles);
  const activePath = useProjectStore(s => s.activePath);
  const [category, select] = useState('全部');
  const [pending, setPending] = useState(true);
  const [search, setSearch] = useState('');
  const groups = useMemo(() => projectProgress(info?.files ?? [], reference, info?.config.progress ?? {}),
    [info?.files, reference, info?.config.progress]);
  const group = groups.find(g => g.name === category) ?? groups[0]!;
  const items = useMemo(() => {
    const term = search.trim().toLowerCase();
    return group.rows.filter(item => (!pending || !item.completed) && item.path.toLowerCase().includes(term));
  }, [group, pending, search]);
  if (!info) return null;
  return <>
    <div className="lh-hint">
      {info.indexPending || info.partialIndex ? '正在索引，统计可能不完整。' : ''}
      {reference.length ? '按项目与原版包中的资源路径去重统计。' : '当前仅统计项目文件。导入原版包后可查看缺失资源。'}
      进度包含已完成和沿用原版。
    </div>
    <div style={{overflowX:'auto'}}>
      <table className="lh-table lh-qb-summary">
        <thead><tr><th>分类</th><th>总数</th><th>已完成</th><th>沿用原版</th><th>剩余</th><th>进度</th></tr></thead>
        <tbody>{groups.map(g => <tr key={g.name} className={group === g ? 'current' : ''}>
          <td><button className="lh-chip" aria-pressed={group === g} onClick={() => {select(g.name); setSearch('');}}>{g.name}</button></td>
          <td>{g.rows.length}</td><td>{g.finished}</td><td>{g.vanilla}</td><td>{g.remaining}</td>
          <td><progress aria-label={g.name} value={g.percent} max={100} /> {g.percent}%</td>
        </tr>)}</tbody>
      </table>
    </div>
    <div className="lh-row" style={{flexWrap:'wrap', gap:8}}>
      <strong>{group.name} · {items.length} 项</strong>
      <label><input type="checkbox" checked={pending} onChange={e=>setPending(e.target.checked)} /> 只看未完成</label>
      <input className="lh-qb-search" placeholder="按路径搜索…" value={search} onChange={e=>setSearch(e.target.value)} />
    </div>
    <ProgressTable key={JSON.stringify([group.name, pending, search])} items={items} activePath={activePath}
      onChangeState={(path, state) => void useProjectStore.getState().setProgress(path, state)
        .catch(err => useUiStore.getState().notify('error', '更新制作进度失败', String(err)))}
      onOpen={path => {
        const source = items.find(i => i.path === path)?.inProject ? 'project' : 'reference';
        useProjectStore.getState().setActivePath(path, source);
        useUiStore.getState().setFileView(source);
        if (source === 'project') openEditorForPath(path);
        else useUiStore.getState().openEditor('reference');
      }} />
  </>;
}
