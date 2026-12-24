import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { mergeWarnings, RESOURCE_NAMES, resourceKind, type MaintenanceHistory, type MaintenanceResult,
  type MergePlan, type PackSource, type SizeReport, type SyncChoice, type SyncPlan, type SyncState, type UpgradePlan, type UpgradeStatus } from '@shared/maintenance';
import type { ProjectSessionInfo } from '@shared/types';
import { api, errorMessage } from '../../api';
import { useUiStore } from '../../store/uiStore';
import { openEditorForPath } from '../../utils/openFile';
import { useProjectStore } from '../../store/projectStore';
import { flushDrawQueue } from '../../store/queueStore';
import { projectTransitionBlocker } from '../../utils/projectTransition';
import { ensureResourceEditsHaveNoDrafts } from '../../utils/resourceDrafts';
import { useTextureEditorStore } from '../texture/state/editorStore';
import { loadTexture } from '../texture/state/loadSave';
import { useModelSession } from '../model/session';
import './maintenance.css';

const tabs = { sync: '双端同步', upgrade: '版本升级', merge: '多包合并', size: '体积分析', history: '备份与来源' };
type Page = keyof typeof tabs;
type Task = (message: string, job: () => Promise<MaintenanceResult | void>, writes?: boolean) => void;
type Props = { info: ProjectSessionInfo; run: Task };
const leaf = (file: string) => file.split(/[\\/]/).at(-1) || file;
const button = 'lh-btn sm ghost';
const primary = 'lh-btn sm primary';
const labels: Record<SyncState, string> = {
  java: 'Java 有更改', bedrock: '基岩有更改', same: '已对齐', independent: '独立维护', unsupported: '手动处理', conflict: '需确认',
};
const upgradeLabels: Record<UpgradeStatus, string> = { added: '新增', removed: '移除', moved: '路径变化', changed: '内容变化' };

function setChoice<T>(previous: Map<string, T>, file: string, value?: T): Map<string, T> {
  const next = new Map(previous);
  if (value === undefined) next.delete(file);
  else next.set(file, value);
  return next;
}

function Filter({ onFilter, children }: { onFilter: (query: string, kind: string) => void; children?: ReactNode }) {
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState('');
  return <div className="lh-mt-actions">
    <input type="search" aria-label="查找路径" placeholder="查找路径…" value={query} onChange={e => {
      setQuery(e.target.value); onFilter(e.target.value.trim().toLowerCase(), kind);
    }} />
    <select value={kind} aria-label="资源类型" onChange={e => {
      setKind(e.target.value); onFilter(query.trim().toLowerCase(), e.target.value);
    }}><option value="">全部类型</option>{Object.entries(RESOURCE_NAMES).map(([key, label]) =>
      <option key={key} value={key}>{label}</option>)}</select>{children}
  </div>;
}

function useFilter() {
  const [[query, kind], set] = useState(['', '']);
  return { matches: (path: string, alt = '') => (!kind || resourceKind(path) === kind)
    && (!query || (path + ' ' + alt).toLowerCase().includes(query)), change: (q: string, k: string) => set([q, k]) };
}

function Rows<T>({ data, render }: { data: T[]; render: (item: T) => ReactNode }) {
  const [offset, set] = useState(0);
  const step = 80;
  const start = offset >= data.length ? 0 : offset;
  if (!data.length) return <p className="lh-mt-empty">无匹配资源。</p>;
  return <>
    <div className="lh-mt-actions"><small>第 {start + 1}–{Math.min(start + step, data.length)} 项，共 {data.length} 项</small>
      {data.length > step && <><button className={button} disabled={!start} onClick={() => set(start - step)}>上一页</button>
        <button className={button} disabled={start + step >= data.length} onClick={() => set(start + step)}>下一页</button></>}
    </div>
    <ul className="lh-mt-list">{data.slice(start, start + step).map(render)}</ul>
  </>;
}

function Sync({ info, run }: Props) {
  const [plan, setPlan] = useState<SyncPlan>();
  const [choices, setChoices] = useState(new Map<string, SyncChoice>());
  const [view, setView] = useState('changes');
  const filter = useFilter();
  const root = info.filePath;
  const rows = plan?.rows ?? [];
  const shown = rows.filter(r => filter.matches(r.java || r.bedrock, r.bedrock)
    && (view === 'all' || (view === 'changes' ? ['java', 'bedrock', 'conflict'].includes(r.state) : r.state === view)));
  const scan = async () => {
    setPlan(await api.maintenance(root, { type: 'scanSync' }));
    setChoices(new Map());
  };
  const apply = () => {
    if (!plan || !choices.size) return;
    const targetCount = [...choices.values()].filter(c => c === 'java' || c === 'bedrock').length;
    if (!window.confirm('将写入 ' + targetCount + ' 个目标文件，并更新 ' + (choices.size - targetCount) +
      ' 项关联设置。目标文件会先备份。确认继续？')) return;
    run('正在备份并同步…', async () => {
      ensureResourceEditsHaveNoDrafts(rows.filter(r => choices.has(r.java)).map(r => r[info.workMode]));
      const result = await api.maintenance(root, { type: 'sync', revision: plan.revision,
        choices: [...choices].map(([java, choice]) => ({ java, choice })) });
      setPlan(undefined);
      setChoices(new Map());
      return result;
    }, true);
  };
  return <>
    <p>同步 PNG、图标和语言文件，不删文件、不重建图集。首次扫描会补建目录。</p>
    <div className="lh-mt-actions">
      <button className={primary} onClick={() => run('正在比较…', scan, true)}>{plan ? '重新扫描' : '扫描双端差异'}</button>
      {plan && <span>Java 更改 {rows.filter(r => r.state === 'java').length} · 基岩更改 {rows.filter(r => r.state === 'bedrock').length} · 需确认 {rows.filter(r => r.state === 'conflict').length}</span>}
    </div>
    {plan && <>
      {plan.warnings.length > 0 && <details><summary>目录提示（{plan.warnings.length}）</summary>{plan.warnings.map((w,i) => <p key={i}>{w}</p>)}</details>}
      <Filter onFilter={filter.change}>
        <select aria-label="同步状态" value={view} onChange={e => setView(e.target.value)}>
          <option value="changes">待处理差异</option><option value="all">全部状态</option>
          {Object.entries(labels).map(([key,label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </Filter>
      <div className="lh-mt-actions lh-mt-commands">
        <button className={button} onClick={() => {
          const next = new Map(choices);
          for (const row of shown) if (!next.has(row.java) && (row.state === 'java' || row.state === 'bedrock')) next.set(row.java, row.state);
          setChoices(next);
        }}>选中单端更改（筛选内）</button>
        <button className={button} onClick={() => setChoices(new Map())}>清空</button>
        <button className={primary} disabled={!choices.size} onClick={apply}>执行所选（{choices.size}）</button>
      </div>
      <Rows data={shown} render={row => <li key={row.java + ':' + row.bedrock}>
        <span className={'lh-mt-badge is-' + row.state}>{labels[row.state]}</span>
        <div>{row.java && <div>Java · {row.java}</div>}{row.bedrock && <div>基岩 · {row.bedrock}</div>}{row.note && <small>{row.note}</small>}</div>
        {row.state !== 'unsupported' && <select aria-label={'操作 ' + row.java} value={choices.get(row.java) ?? ''}
          onChange={e => setChoices(setChoice(choices, row.java, (e.target.value || undefined) as SyncChoice | undefined))}>
          <option value="">暂不处理</option>
          {row.state === 'independent' ? <option value="reconnect">重新比较</option> : <>
            {row.state !== 'same' && row.javaHash && <option value="java">Java → 基岩</option>}
            {row.state !== 'same' && row.bedrockHash && <option value="bedrock">基岩 → Java</option>}
            <option value="independent">保持独立</option></>}
        </select>}
      </li>} />
    </>}
  </>;
}

function ReferencePicker({ info, run, value, label, onPick }: Props & { value: string; label: string; onPick: (v: string) => void }) {
  const versions = useProjectStore(s => s.versions);
  const [version, set] = useState('');
  const pick = (kind: 'folder' | 'archive') => run('请选择参考包…', async () => {
    const [file] = await api.maintenance(info.filePath, { type: 'pick', kind, multiple: false });
    if (file) onPick(file);
  });
  return <div className="lh-mt-source">
    <div className="lh-mt-actions"><strong>{label}</strong>
      <button className={button} onClick={() => pick('archive')}>选文件</button>
      <button className={button} onClick={() => pick('folder')}>选目录</button>
      {info.workMode === 'java' && <>
        <select aria-label={label + ' Java 版本'} value={version} onChange={e => set(e.target.value)}>
          <option value="">Java 版本</option>
          {versions?.java.slice().sort((a,b) => b.order - a.order).map(v => <option key={v.id} value={v.id}>{v.label}</option>)}
        </select>
        <button className={button} disabled={!version} onClick={() => run('正在获取 Java ' + version + ' 客户端…', async () => {
          onPick(await api.maintenance(info.filePath, { type: 'official', version }));
        })}>获取原版</button>
      </>}
    </div>
    <small title={value}>{value || '尚未选择'}</small>
  </div>;
}

function Upgrade({ info, run }: Props) {
  const root = info.filePath;
  const [before, setBefore] = useState(info.reference?.sourcePath ?? '');
  const [after, setAfter] = useState('');
  const [plan, setPlan] = useState<UpgradePlan>();
  const [chosen, setChosen] = useState(new Set<string>());
  const [status, setStatus] = useState('');
  const [onlyProject, setOnlyProject] = useState(false);
  const filter = useFilter();
  const shown = plan?.rows.filter(r => filter.matches(r.path,r.previous) && (!status || status === r.status) && (!onlyProject || r.inProject)) ?? [];
  const selected = plan?.rows.filter(r => chosen.has(r.path)) ?? [];
  const copy = selected.filter(r => r.canCopy);
  const queue = selected.filter(r => r.canQueue);
  const update = (value: string, setter: (v: string) => void) => { setter(value); setPlan(undefined); setChosen(new Set()); };
  function apply(operation: 'copy' | 'queue') {
    if (!plan) return;
    const paths = (operation === 'copy' ? copy : queue).map(r => r.path);
    if (!window.confirm(operation === 'copy' ? '复制 ' + paths.length + ' 个文件到新路径？保留旧文件，引用不变。'
      : '更换为新版参考包并追加 ' + paths.length + ' 张贴图？现有队列保留并去重。')) return;
    run('正在处理选中资源…', async () => {
      ensureResourceEditsHaveNoDrafts(paths);
      if (operation === 'queue' && !await flushDrawQueue()) throw Error('请先保存当前绘制队列。');
      const result = await api.maintenance(root, { type: 'upgrade', operation, revision: plan.revision, before, after, paths });
      setChosen(new Set());
      if (operation === 'copy') setPlan(undefined);
      return result;
    }, true);
  }
  return <>
    <p>限同平台参考包，支持 JAR、ZIP、MCPACK 或文件夹。比较不改变项目目标版本。</p>
    <div className="lh-mt-sources">
      <ReferencePicker info={info} run={run} label="旧版" value={before} onPick={v => update(v, setBefore)} />
      <ReferencePicker info={info} run={run} label="新版" value={after} onPick={v => update(v, setAfter)} />
    </div>
    <div className="lh-mt-actions">
      <button className={primary} disabled={!before || !after || before === after} onClick={() => run('正在比对两个版本…', async () => {
        setPlan(await api.maintenance(root, { type:'scanUpgrade', before, after })); setChosen(new Set());
      })}>比较版本</button>
      {plan && <span>资源 {plan.oldCount} → {plan.newCount} · {Object.entries(upgradeLabels).map(([key,label]) =>
        label + ' ' + plan.rows.filter(r => r.status === key).length).join(' · ')}</span>}
    </div>
    {plan && <>
      <Filter onFilter={filter.change}>
        <select aria-label="变化类型" value={status} onChange={e => setStatus(e.target.value)}><option value="">全部变化</option>
          {Object.entries(upgradeLabels).map(([key,label]) => <option value={key} key={key}>{label}</option>)}</select>
        <label><input type="checkbox" checked={onlyProject} onChange={e => setOnlyProject(e.target.checked)} />只看项目涉及项</label>
      </Filter>
      <div className="lh-mt-actions lh-mt-commands">
        <button className={button} onClick={() => setChosen(new Set([...chosen, ...shown.filter(r => r.canCopy || r.canQueue).map(r => r.path)]))}>选中可操作项</button>
        <button className={button} onClick={() => setChosen(new Set())}>清空</button>
        <button className={button} disabled={!copy.length} onClick={() => apply('copy')}>复制到新路径（{copy.length}）</button>
        <button className={primary} disabled={!queue.length} onClick={() => apply('queue')}>追加到绘制队列（{queue.length}）</button>
      </div>
      <Rows data={shown} render={r => <li key={r.path}>
        <span className={'lh-mt-badge is-' + r.status}>{upgradeLabels[r.status]}</span>
        <div>{r.previous && <div>{r.previous} →</div>}<div>{r.path}</div><small>{r.inProject ? '项目涉及 · ' : ''}{r.note || '待核对'}</small></div>
        {(r.canQueue || r.canCopy) && <input aria-label={'选择 ' + r.path} type="checkbox" checked={chosen.has(r.path)}
          onChange={e => { const next = new Set(chosen); if (e.target.checked) next.add(r.path); else next.delete(r.path); setChosen(next); }} />}
      </li>} />
    </>}
  </>;
}

function Merge({ info, run }: Props) {
  const [sources, setSources] = useState<PackSource[]>([]);
  const [plan, setPlan] = useState<MergePlan>();
  const [choices,setChoices] = useState(new Map<string,number>());
  const [status, setStatus] = useState('');
  const filter = useFilter();
  const root = info.filePath;
  const warnings = useMemo(() => plan ? mergeWarnings(plan, choices) : new Map<string,string[]>(), [choices,plan]);
  const shown = plan?.rows.filter(r => filter.matches(r.path) &&
    (!status || status === r.status || status === 'warnings' && warnings.has(r.path))) ?? [];
  function reset(next: PackSource[]) {
    setSources(next); setPlan(undefined); setChoices(new Map());
  }
  const pick = (kind: 'folder' | 'archive') => run('请选择要合并的资源包…', async () => {
    const selected = await api.maintenance(root, { type: 'pick', kind, multiple: true });
    const files = selected.filter(file => !sources.some(s => s.file === file));
    if (files.length) reset([...sources, ...files.map(file => ({ file }))]);
  });
  const apply = () => {
    if (!plan || !choices.size) return;
    const overwrites = plan.rows.filter(r => r.current && choices.has(r.path)).length;
    const unclear = new Set([...choices.values()].filter(i => !sources[i].license?.trim())).size;
    if (!window.confirm('将写入 ' + choices.size + ' 个资源，含 ' + overwrites + ' 个同路径替换。' +
      (warnings.size ? '\n' + warnings.size + ' 项关联需复查。' : '') + (unclear ? '\n' + unclear + ' 个来源未注明许可。' : '') +
      '\n合并前将备份。确认内容和授权后继续？')) return;
    run('正在备份并合并资源…', async () => {
      ensureResourceEditsHaveNoDrafts(choices.keys());
      const result = await api.maintenance(root, { type: 'merge', sources, revision: plan.revision,
        choices: [...choices].map(([path,index]) => ({ path,index })) });
      reset(sources);
      return result;
    }, true);
  };
  return <>
    <p>仅合并同平台包中选定的资源，不含包信息和内部数据。</p>
    <div className="lh-mt-actions">
      <button className={button} onClick={() => pick('archive')}>添加压缩包</button>
      <button className={button} onClick={() => pick('folder')}>添加目录</button>
      <button className={primary} disabled={!sources.length} onClick={() => run('正在分析重名文件与引用…', async () => {
        setPlan(await api.maintenance(root, { type: 'scanMerge', sources })); setChoices(new Map());
      })}>预览合并</button>
    </div>
    {sources.map((s,i) => <div className="lh-mt-pack" key={s.file}>
      <span title={s.file}>{i+1} · {leaf(s.file)}</span>
      <input aria-label={'来源 ' + (i+1) + ' 作者'} placeholder="作者或出处" maxLength={200} value={s.author ?? ''}
        onChange={e => setSources(sources.map((p,j) => j === i ? { ...p, author: e.target.value } : p))} />
      <input aria-label={'来源 ' + (i+1) + ' 许可'} placeholder="许可或授权说明" maxLength={500} value={s.license ?? ''}
        onChange={e => setSources(sources.map((p,j) => j === i ? { ...p, license: e.target.value } : p))} />
      <button className={button} onClick={() => reset(sources.filter((_,j) => j !== i))}>移除</button>
    </div>)}
    {plan && <>
      <p>可新增 {plan.rows.filter(r => r.status === 'added').length} · 冲突 {plan.rows.filter(r => r.status === 'conflict').length} · 已相同 {plan.rows.filter(r => r.status === 'same').length} · 跳过 {plan.skipped.reduce((a,b) => a+b,0)} · 所选待复查 {warnings.size}</p>
      <Filter onFilter={filter.change}>
        <select aria-label="合并状态" value={status} onChange={e => setStatus(e.target.value)}>
          <option value="">全部状态</option><option value="conflict">存在冲突</option><option value="added">可新增</option>
          <option value="warnings">选中项需复查</option><option value="same">与当前相同</option>
        </select>
      </Filter>
      <div className="lh-mt-actions lh-mt-commands">
        <button className={button} onClick={() => {
          const next = new Map(choices);
          for (const row of shown) if (row.status === 'added' && !next.has(row.path)) next.set(row.path, row.candidates[0].index);
          setChoices(next);
        }}>选中无冲突新增项（筛选内）</button>
        <button className={button} onClick={() => setChoices(new Map())}>清空</button>
        <button className={primary} disabled={!choices.size} onClick={apply}>合并所选（{choices.size}）</button>
      </div>
      <Rows data={shown} render={r => <li key={r.path}>
        <span className={'lh-mt-badge is-' + r.status}>{r.status === 'conflict' ? '冲突' : r.status === 'same' ? '已相同' : '可新增'}</span>
        <div>{r.path}
          <small>{r.current && '当前 ' + r.current.slice(0,8) + ' · '}{r.candidates.map(c => '包 ' + (c.index + 1) + ' ' + c.hash.slice(0,8) + '（' + c.size + ' B）').join('、')}</small>
          {r.candidates.some(c => c.dependencies.length) && <small>关联 · {[...new Set(r.candidates.flatMap(c => c.dependencies))].join('、')}</small>}
          {(warnings.get(r.path) ?? r.candidates.flatMap(c => c.warnings)).map((w,i) => <small className="lh-mt-warning" key={i}>{w}</small>)}
        </div>
        {r.status !== 'same' && <select aria-label={'来源 ' + r.path} value={choices.get(r.path) ?? ''}
          onChange={e => setChoices(setChoice(choices, r.path, e.target.value === '' ? undefined : Number(e.target.value)))}>
          <option value="">{r.current ? '保留当前' : '不合并'}</option>
          {r.candidates.filter(c => c.hash !== r.current).map(c => <option key={c.index} value={c.index}>包 {c.index + 1} · {leaf(sources[c.index].file)}</option>)}
        </select>}
      </li>} />
    </>}
  </>;
}

function formatBytes(value: number) {
  if (value < 1024) return value + ' B';
  return value < 1024 ** 2 ? (value / 1024).toFixed(1) + ' KB' : (value / 1024 ** 2).toFixed(2) + ' MB';
}

function SizeAnalysis({ info, run }: Props) {
  const [report, set] = useState<SizeReport>();
  const [view, setView] = useState('all');
  const filter = useFilter();
  const root = info.filePath;
  const refresh = useCallback(async () => set(await api.maintenance(root, { type: 'size' })), [root]);
  useEffect(() => { run('正在分析…', refresh); }, [refresh, run]);
  const rows = report?.rows.filter(row => filter.matches(row.path) &&
    (view === 'all' || (view === 'copies' ? row.copies > 1 : !!row.reason))) ?? [];
  return <>
    <div className="lh-mt-actions">
      <button className={button} onClick={() => run('正在分析…', refresh)}>重新分析</button>
      {report && <strong>{report.rows.length} 个文件 · 未压缩 {formatBytes(report.totalBytes)} · 重复 {report.groups} 组 · 重复占用 {formatBytes(report.repeatedBytes)}</strong>}
    </div>
    <p>不含内部备份。重复文件可能需保留，原版覆盖、动态加载及跨包引用可能漏查。分析不删文件。</p>
    {report && <>
      {(!report.hasReference || !!report.unreadable) && <small>
        {!report.hasReference && '缺少参考包，可能漏查原版资源。'}{!!report.unreadable && '有 ' + report.unreadable + ' 个配置过大或无法解析。'}
      </small>}
      <Filter onFilter={filter.change}>
        <select aria-label="体积分析范围" value={view} onChange={e => setView(e.target.value)}>
          <option value="all">按体积降序</option><option value="copies">内容重复</option>
          <option value="unused">疑似未使用（{report.rows.filter(r => !!r.reason).length}）</option>
        </select>
      </Filter>
      <Rows data={rows} render={r => <li key={r.path}>
        <span>{formatBytes(r.size)}</span>
        <div>{r.path}
          {r.copies > 1 && <small>相同内容 {r.copies} 份 · 组号 {r.hash.slice(0, 10)}</small>}
          {r.reason && <small className="lh-mt-warning">{r.reason}，需人工核实</small>}
        </div>
        <div className="lh-mt-actions">
          {/\.(?:png|json|mcmeta|txt|lang|jsonc|properties)$/i.test(r.path) && <button className={button} onClick={() => {
            useProjectStore.getState().setActivePath(r.path);
            useUiStore.getState().setFileView('project');
            openEditorForPath(r.path);
          }}>查看</button>}
          <button className={button} onClick={() => run('定位文件…', async () => {
            await api.shell.showItemInFolder(root + '/' + r.path);
          })}>定位</button>
        </div>
      </li>} />
    </>}
  </>;
}

function History({ info, run }: Props) {
  const [records, set] = useState<MaintenanceHistory[]>([]);
  const root = info.filePath;
  const refresh = useCallback(async () => set(await api.maintenance(root, { type: 'history' })), [root]);
  useEffect(() => { run('正在读取备份…', refresh); }, [run, refresh]);
  return <>
    <p>同步记录请在写入端查看。文件再次编辑后无法撤回。</p>
    {!records.length && <div className="lh-mt-empty">当前目录暂无维护备份。</div>}
    {records.map(item => <details key={item.id} className="lh-mt-source">
      <summary>{item.label} · {item.count} 个文件 · {new Date(item.at).toLocaleString()} {item.undone ? ' · 已撤回' : ''}</summary>
      {!item.undone && <button className={button} onClick={() => {
        if (!window.confirm('撤回本次写入的 ' + item.count + ' 个文件？将恢复原文件并移除新增文件。')) return;
        run('正在恢复原始文件…', async () => {
          const result = await api.maintenance(root, { type: 'undo', id:item.id });
          await refresh();
          return result;
        }, true);
      }}>撤回本次写入</button>}
      <div className="lh-mt-details">{item.details.map((note,i) => <p key={i}>{note}</p>)}</div>
    </details>)}
  </>;
}

function MaintenancePanel({ info }: { info: ProjectSessionInfo }) {
  const [page, setPage] = useState<Page>('sync');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [result, setResult] = useState<MaintenanceResult>();
  const root = info.filePath;
  const run: Task = useCallback((message, job, writes) => {
    setError(''); setBusy(message); setResult(undefined);
    void (async () => {
      if (writes) {
        const blocker = projectTransitionBlocker();
        if (blocker) throw Error(blocker);
      }
      const response = await job();
      if (root !== useProjectStore.getState().info?.filePath) return;
      if (response) setResult(response);
      if (writes) {
        const before = useProjectStore.getState().info;
        await useProjectStore.getState().refresh();
        const current = useProjectStore.getState();
        if (current.info?.filePath !== root) return;
        if (response?.referenceChanged) {
          const referenceFiles = await api.reference.listFiles();
          if (useProjectStore.getState().info?.filePath === root) useProjectStore.setState({ referenceFiles });
        }
        const doc = useTextureEditorStore.getState().doc;
        const changed = (name: string) => before?.files.find(f => f.path === name)?.hash !== current.info?.files.find(f => f.path === name)?.hash;
        if (doc && !doc.dirty && current.activePath === doc.path &&
          (changed(doc.path) || changed(doc.path + '.mcmeta') || changed('textures/flipbook_textures.json') || response?.referenceChanged)) {
          await loadTexture(doc.path, { force: true });
        }
        const model = useModelSession.getState();
        if (model.path && !model.dirty && !model.saving && changed(model.path)) model.reset();
      }
    })().catch(reason => setError(errorMessage(reason))).finally(() => setBusy(''));
  }, [root]);
  const Section = { sync: Sync, upgrade: Upgrade, merge: Merge, size: SizeAnalysis, history: History }[page];
  return <section className="lh-maintenance" aria-label="资源维护">
    <header className="lh-mt-actions">
      <strong>资源维护</strong>{Object.entries(tabs).map(([key,label]) =>
        <button key={key} className={button} disabled={!!busy} aria-pressed={page === key} onClick={() => {
          setError(''); setResult(undefined); setPage(key as Page);
        }}>{label}</button>)}
    </header>
    {(busy || error || result) && <div className={'lh-mt-notice' + (error ? ' is-error' : '')} role={error ? 'alert' : 'status'}>
      {busy || error || result?.message}
      {!!result?.warnings?.length && <details><summary>查看关联提醒</summary>{result.warnings.map((w,i) => <p key={i}>{w}</p>)}</details>}
    </div>}
    <fieldset disabled={!!busy}><Section run={run} info={info} /></fieldset>
  </section>;
}

export default function Maintenance() {
  const info = useProjectStore(s => s.info);
  return info ? <MaintenancePanel key={info.filePath} info={info} /> : null;
}
