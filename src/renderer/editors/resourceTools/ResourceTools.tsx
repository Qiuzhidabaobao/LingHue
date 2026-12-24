import TextureRulesTool from './TextureRulesTool';
import BitmapFontTool from './BitmapFontTool';
import LanguageTool from './LanguageTool';
import SoundTool from './SoundTool';
import { useMemo, useState } from 'react';
import { overlayDirectories } from '@shared/packmeta';
import { findResourceLogIssues, javaAsset, traceJavaAsset, type ResourceLogIssue, type ResourceRenamePreview } from '@shared/resourceTools';
import type { ProjectSessionInfo } from '@shared/types';
import { api, errorMessage } from '../../api';
import { useProjectStore } from '../../store/projectStore';
import { useUiStore } from '../../store/uiStore';
import { openEditorForPath } from '../../utils/openFile';
import { projectWorkMode } from '../../utils/workMode';
import { readProjectTextureImage } from '../../utils/textureAsset';
import { MAP_TABS, DEFAULT_MAP_OPTIONS, generateMap, outputPath, type MapEditorId } from '../materialMaps/maps';
import { readMapPresets, deleteMapPreset } from '../materialMaps/mapPresets';
import { encodeMaterialPng } from '../materialMaps/pbr';
import { BatchRecolorTool } from './BatchRecolorTool';
import { ensureResourceEditsHaveNoDrafts } from '../../utils/resourceDrafts';
import './resourceTools.css';

const TOOLS = [
  { id: 'batch', title: '批量贴图' },
  { id: 'recolor', title: '风格与批量换色' },
  { id: 'rules', title: '连接与随机纹理' },
  { id: 'font', title: '位图字体' },
  { id: 'languages', title: '语言对照' },
  { id: 'sounds', title: '音效' },
  { id: 'versions', title: '版本生效文件' },
  { id: 'logs', title: '游戏日志定位' },
  { id: 'rename', title: '联动重命名' },
] as const;
type Tool = (typeof TOOLS)[number]['id'];

const normalizePackSearch = (value: string): string => value.trim().toLowerCase();

function openResource(path: string): void {
  useProjectStore.getState().setActivePath(path);
  openEditorForPath(path);
}

function FileLink({ path }: { path: string }): React.ReactElement {
  return <button type="button" className="lh-tool-link" onClick={() => openResource(path)}>{path}</button>;
}

function BatchTool({ info }: { info: ProjectSessionInfo }): React.ReactElement {
  const activePath = useProjectStore((state) => state.activePath);
  const [kind, setKind] = useState<MapEditorId>('normal-map');
  const [selected, setSelected] = useState(() => new Set(activePath && /\.png$/i.test(activePath) ? [activePath] : []));
  const [presets, setPresets] = useState(readMapPresets);
  const [preset, setPreset] = useState('');
  const [filter, setFilter] = useState('');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [results, setResults] = useState<Array<{ output: string; message: string }>>([]);
  const presetsForKind = presets.filter((saved) => saved.editor === kind);
  const paths = useMemo(() => info.files.map((file) => file.path).filter((path) => /\.png$/i.test(path)), [info.files]);
  const occupied = useMemo(() => new Set(info.files.map((file) => file.path.toLowerCase())), [info.files]);
  const query = normalizePackSearch(filter);
  const filtered = paths.filter((path) => normalizePackSearch(path).includes(query));
  const queue = paths.filter((path) => selected.has(path)).map((source) => ({ source, output: outputPath(source, kind) }));
  const mark = (path: string, value: boolean) => {
    setSelected((previous) => {
      const next = new Set(previous);
      if (value) next.add(path);
      else next.delete(path);
      return next;
    });
  };

  const run = async (): Promise<void> => {
    if (!queue.length || busy) return;
    const root = info.filePath;
    const options = presetsForKind.find((option) => option.name === preset)?.options ?? DEFAULT_MAP_OPTIONS;
    setBusy(true);
    setProgress(0);
    setResults([]);
    const done: typeof results = [];
    try {
      const existing = new Set((await api.project.listFiles()).map((file) => file.path.toLowerCase()));
      for (const [index, item] of queue.entries()) {
        if (useProjectStore.getState().info?.filePath !== root) break;
        try {
          if (existing.has(item.output.toLowerCase())) {
            done.push({ output: item.output, message: '已跳过同名文件' });
          } else {
            const image = await readProjectTextureImage(item.source);
            const map = generateMap(image, kind, options);
            const data = encodeMaterialPng(map.width, map.height, 4, new Uint8Array(map.data.buffer, map.data.byteOffset, map.data.byteLength));
            await api.project.applyResourceEdits(root, [{ path: item.output, expectedHash: null, data }]);
            existing.add(item.output.toLowerCase());
            done.push({ output: item.output, message: '已写入' });
          }
        } catch (error) {
          done.push({ output: item.output, message: '失败：' + errorMessage(error) });
        }
        setProgress(index + 1);
      }
      await useProjectStore.getState().refresh();
    } catch (error) {
      done.push({ output: '', message: errorMessage(error) });
    } finally {
      setResults(done);
      setBusy(false);
    }
  };

  return (
    <div className="lh-resource-tool-body">
      <div className="lh-resource-actions">
        <label>输出类型 <select value={kind} disabled={busy} onChange={(event) => { setKind(event.currentTarget.value as MapEditorId); setPreset(''); }}>
          {MAP_TABS.map((tab) => <option key={tab.id} value={tab.id}>{tab.label}</option>)}
        </select></label>
        <label>参数预设 <select value={preset} disabled={busy} onChange={(event) => setPreset(event.currentTarget.value)}>
          <option value="">默认参数</option>
          {presetsForKind.map((saved) => <option key={saved.name} value={saved.name}>{saved.name}</option>)}
        </select></label>
        {preset && <button type="button" className="lh-btn ghost sm" disabled={busy} onClick={() => {
          if (!window.confirm('删除预设 ' + preset + '？')) return;
          deleteMapPreset(preset, kind);
          setPresets(readMapPresets());
          setPreset('');
        }}>删除预设</button>}
      </div>
      <p>在贴图生成页的「属性」中保存预设。跳过同名文件。</p>
      <div className="lh-resource-columns">
        <section>
          <label>查找 PNG <input value={filter} onChange={(event) => setFilter(event.currentTarget.value)} /></label>
          <div className="lh-resource-actions">
            <button type="button" className="lh-btn ghost sm" disabled={busy || !filtered.length} onClick={() => setSelected((items) => new Set([...items, ...filtered]))}>选中筛选结果</button>
            <button type="button" className="lh-btn ghost sm" disabled={busy || !selected.size} onClick={() => setSelected(new Set())}>清空选择</button>
          </div>
          <div className="lh-resource-list" aria-label="批量来源">
            {filtered.map((path) => <label key={path}><input type="checkbox" disabled={busy} checked={selected.has(path)}
              onChange={(event) => mark(path, event.currentTarget.checked)} />{path}</label>)}
            {!filtered.length && <p>无匹配 PNG。</p>}
          </div>
        </section>
        <section>
          <div className="lh-resource-actions">
            <button type="button" className="lh-btn primary sm" disabled={!queue.length || busy} onClick={() => void run()}>批量生成 · {queue.length} 项</button>
            {busy && <span role="status">{progress} / {queue.length}</span>}
          </div>
          <ul className="lh-resource-list">
            {queue.map(({ output }) => <li key={output}>{output}{occupied.has(output.toLowerCase()) && <small>已有文件</small>}</li>)}
          </ul>
        </section>
      </div>
      {results.length > 0 && <section><h3>处理结果</h3><ul className="lh-resource-list">
        {results.map(({ output, message }) => <li key={output}>{output}<small>{message}</small></li>)}
      </ul></section>}
    </div>
  );
}

function VersionTool({ info }: { info: ProjectSessionInfo }): React.ReactElement {
  const versions = useProjectStore((state) => state.versions);
  const current = info.config.settings.exportTargets.find((target) => target.edition === 'java')?.version;
  const active = useProjectStore((state) => state.activePath);
  const [target, setTarget] = useState(current ?? '');
  const [minor, setMinor] = useState(0);
  const [asset, setAsset] = useState(active ?? '');
  const [query, setQuery] = useState('');
  const directories = overlayDirectories(info.packMeta);
  const assets = useMemo(() => info.files.map((file) => file.path), [info.files]);
  const existing = useMemo(() => new Set(assets), [assets]);
  const format = versions?.java.find((version) => version.id === target)?.packFormat;
  const choice = javaAsset(asset, directories) ? asset : '';
  const trace = choice && format !== undefined ? traceJavaAsset(info.packMeta, existing, choice, [format, minor]) : null;
  if (projectWorkMode(info) !== 'java') return <p>覆盖目录仅限 Java 版。</p>;
  return (
    <div className="lh-resource-tool-body">
      <div className="lh-resource-actions">
        <label>Java 版本 <select value={target} onChange={(event) => { setTarget(event.currentTarget.value); setMinor(0); }}>
          {!versions?.java.some(({ id }) => id === target) && <option value={target}>{target || '选择版本'}</option>}
          {versions?.java.map((version) => <option key={version.id} value={version.id}>{version.label}</option>)}
        </select></label>
        {format !== undefined && <span>资源格式 {format}{format >= 65 ? '.' + minor : ''}</span>}
        {format !== undefined && format >= 65 && <label>格式次版本 <input type="number" min={0} step={1} value={minor}
          onChange={(event) => setMinor(Math.max(0, Math.trunc(event.currentTarget.valueAsNumber || 0)))} /></label>}
      </div>
      <label>查找项目资源 <input value={query} onChange={(event) => setQuery(event.currentTarget.value)} /></label>
      <select aria-label="要检查的项目资源" value={choice} onChange={(event) => setAsset(event.currentTarget.value)}>
        <option value="">选取贴图、模型或方块状态</option>
        {assets.filter((path) => javaAsset(path, directories) && (path === choice || normalizePackSearch(path).includes(normalizePackSearch(query))))
          .map((path) => <option key={path} value={path}>{path}</option>)}
      </select>
      {trace && <>
        <h3>生效文件</h3>
        {trace.effective ? <FileLink path={trace.effective} /> : <p>当前包无生效文件。</p>}
        <ul className="lh-resource-list">
          <li>{trace.canonical}<small>{trace.base ? '基础文件存在' : '基础文件缺失'}</small></li>
          {trace.overlays.map((overlay, index) => <li key={overlay.directory + ':' + index}>{overlay.path}
            <small>{overlay.matches ? (overlay.exists ? '匹配且存在' : '匹配，文件缺失') : '版本不匹配'}</small></li>)}
        </ul>
        <p>仅查当前项目，后匹配的目录优先。</p>
      </>}
    </div>
  );
}

function LogTool({ info }: { info: ProjectSessionInfo }): React.ReactElement {
  const [log, setLog] = useState<{ name: string; text: string; truncated: boolean }>();
  const [unmatched, setUnmatched] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const issues = useMemo(() =>
    log ? findResourceLogIssues(log.text, info.files.map((file) => file.path), overlayDirectories(info.packMeta)) : [],
  [log, info.files, info.packMeta]);
  const shown = unmatched ? issues : issues.filter((issue: ResourceLogIssue) => issue.paths.length);
  return (
    <div className="lh-resource-tool-body">
      <p>支持 Java 版 latest.log 和基岩版内容日志。</p>
      <label>打开日志 <input type="file" accept=".log,.txt" disabled={busy} onChange={(event) => {
        const file = event.currentTarget.files?.[0];
        if (!file) return;
        setBusy(true);
        setError('');
        const bytes = 2_000_000;
        void file.slice(Math.max(0, file.size - bytes)).text().then(
          (text) => setLog({ name: file.name, text, truncated: file.size > bytes }),
          (reason) => setError(errorMessage(reason)),
        ).finally(() => setBusy(false));
      }} /></label>
      <label><input type="checkbox" checked={unmatched} onChange={(event) => setUnmatched(event.currentTarget.checked)} /> 显示未匹配文件的错误</label>
      {error && <p role="alert">{error}</p>}
      {log && <p>{log.name} · {shown.length} 条{log.truncated ? ' · 仅显示最近 2 MB' : ''}</p>}
      {log && !shown.length && <p>无匹配错误。</p>}
      <ul className="lh-resource-list">
        {shown.map((issue, index) => <li key={index}><div>{issue.message}</div>{issue.paths.map((path) => <FileLink key={path} path={path} />)}</li>)}
      </ul>
    </div>
  );
}

function RenameTool({ info }: { info: ProjectSessionInfo }): React.ReactElement {
  const active = useProjectStore((state) => state.activePath);
  const [selected, setSelected] = useState(active ?? '');
  const [query, setQuery] = useState('');
  const [name, setName] = useState('');
  const [plan, setPlan] = useState<ResourceRenamePreview>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const notify = useUiStore((state) => state.notify);
  const directories = overlayDirectories(info.packMeta);
  const files = info.files.filter((file) => {
    const asset = javaAsset(file.path, directories);
    return asset && (asset.kind === 'texture' || asset.kind === 'model');
  });
  const source = files.some((file) => file.path === selected) ? selected : '';
  if (projectWorkMode(info) !== 'java') return <p>仅支持 Java 版贴图和模型。</p>;
  const preview = async () => {
    setBusy(true);
    setError('');
    setPlan(undefined);
    try {
      setPlan(await api.project.previewResourceRename(info.filePath, source, name.trim()));
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  };
  const apply = async () => {
    if (!plan || !window.confirm('重命名这些文件，并更新列出的引用？')) return;
    setBusy(true);
    try {
      ensureResourceEditsHaveNoDrafts([...plan.moves.flatMap(({ from, to }) => [from, to]), ...plan.references.map(({ path }) => path)]);
      const to = await api.project.applyResourceRename(info.filePath, source, name.trim(), plan.revision);
      await useProjectStore.getState().refresh();
      useProjectStore.getState().setActivePath(to);
      notify('success', '已重命名并更新引用', to);
      setSelected(to);
      setName('');
      setPlan(undefined);
    } catch (reason) {
      setError(errorMessage(reason));
      setPlan(undefined);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="lh-resource-tool-body">
      <p>同名覆盖文件和动画配置会一起迁移。</p>
      <label>查找资源 <input value={query} disabled={busy} onChange={(event) => setQuery(event.currentTarget.value)} /></label>
      <label>重命名的文件 <select value={source} disabled={busy} onChange={(event) => { setSelected(event.currentTarget.value); setPlan(undefined); }}>
        <option value="">选择贴图或模型</option>
        {files.filter((file) => file.path === source || normalizePackSearch(file.path).includes(normalizePackSearch(query)))
          .map((file) => <option key={file.path} value={file.path}>{file.path}</option>)}
      </select></label>
      <label>新名称或路径（不含扩展名） <input value={name} disabled={busy} onChange={(event) => { setName(event.currentTarget.value); setPlan(undefined); }} /></label>
      <div className="lh-resource-actions">
        <button type="button" className="lh-btn ghost sm" disabled={busy || !source || !name.trim()} onClick={() => void preview()}>预览受影响文件</button>
        <button type="button" className="lh-btn primary sm" disabled={busy || !plan || !!plan.warnings.length} onClick={() => void apply()}>执行重命名</button>
      </div>
      {error && <p role="alert">{error}</p>}
      {plan && <>
        <h3>将重命名</h3>
        <ul className="lh-resource-list">{plan.moves.map(({ from, to }) => <li key={from}>{from}<small>→ {to}</small></li>)}</ul>
        <h3>将更新 {plan.references.length} 个引用文件</h3>
        <ul className="lh-resource-list">{plan.references.map(({ path, count }) => <li key={path}>{path}<small>{count} 处引用</small></li>)}</ul>
        {plan.warnings.length > 0 && <ul className="lh-resource-list" role="alert">{plan.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>}
      </>}
    </div>
  );
}

export function ResourceTools(): React.ReactElement | null {
  const info = useProjectStore((state) => state.info);
  const [tool, setTool] = useState<Tool>('batch');
  if (!info) return null;
  return (
    <section className="lh-resource-tools" aria-label="资源工具">
      <header><h2>资源工具</h2><div className="lh-resource-actions" role="group" aria-label="工具">
        {TOOLS.map(({ id, title }) => <button type="button" key={id} className="lh-btn ghost sm"
          aria-pressed={tool === id} onClick={() => setTool(id)}>{title}</button>)}
      </div></header>
      {tool === 'rules' && <TextureRulesTool key={info.filePath}/>}
      {tool === 'font' && <BitmapFontTool key={info.filePath}/>}
      {tool === 'languages' && <LanguageTool key={info.filePath}/>}
      {tool === 'sounds' && <SoundTool key={info.filePath}/>}
      {tool === 'batch' && <BatchTool key={info.filePath} info={info} />}
      {tool === 'recolor' && <BatchRecolorTool key={info.filePath} info={info} />}
      {tool === 'versions' && <VersionTool key={info.filePath} info={info} />}
      {tool === 'logs' && <LogTool key={info.filePath} info={info} />}
      {tool === 'rename' && <RenameTool key={info.filePath} info={info} />}
    </section>
  );
}
