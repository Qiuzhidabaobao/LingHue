import { adjustColors } from '@shared/packStyle';
import StylePanel, {readStyle} from './StylePanel';
import { useState } from 'react';
import type { ProjectSessionInfo } from '@shared/types';
import type { ResourceEdit } from '@shared/resourceTools';
import { api, errorMessage } from '../../api';
import { useProjectStore } from '../../store/projectStore';
import { readProjectTextureImage } from '../../utils/textureAsset';
import { ensureResourceEditsHaveNoDrafts } from '../../utils/resourceDrafts';
import { encodeMaterialPng } from '../materialMaps/pbr';
import { loadTexture } from '../texture/state/loadSave';
import { useTextureEditorStore } from '../texture/state/editorStore';
import type { RgbaImage } from '../texture/core/types';

interface ColorRule { from: string; to: string }
interface RecolorPreview { deviation?: string; path: string; before: string; after: string; count: number; edit?: ResourceEdit }

export function recolorPixels(image: RgbaImage, rules: ColorRule[]): { image: RgbaImage; count: number } {
  const colors = new Map(rules.map(({ from, to }) => [parseInt(from.slice(1), 16), parseInt(to.slice(1), 16)]));
  const data = new Uint8ClampedArray(image.data);
  let count = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (!data[i + 3]) continue;
    const rgb = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
    const next = colors.get(rgb);
    if (next === undefined || rgb === next) continue;
    data[i] = next >>> 16;
    data[i + 1] = (next >>> 8) & 255;
    data[i + 2] = next & 255;
    count++;
  }
  return { image: { ...image, data }, count };
}

function thumbnail(image: RgbaImage): string {
  const source = document.createElement('canvas');
  source.width = image.width;
  source.height = image.height;
  source.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(image.data), image.width, image.height), 0, 0);
  const preview = document.createElement('canvas');
  const scale = Math.min(96 / image.width, 96 / image.height);
  preview.width = Math.max(1, Math.round(image.width * scale));
  preview.height = Math.max(1, Math.round(image.height * scale));
  const context = preview.getContext('2d');
  if (context) {
    context.imageSmoothingEnabled = false;
    context.drawImage(source, 0, 0, preview.width, preview.height);
  }
  return preview.toDataURL();
}

export function BatchRecolorTool({ info }: { info: ProjectSessionInfo }) {
  const active = useProjectStore((s) => s.activePath);
  const [selected, setSelected] = useState(() => new Set(active && /\.png$/i.test(active) ? [active] : []));
  const [preset] = useState(()=>readStyle(info.filePath));
  const [style, setStyle] = useState(preset.style);
  const [useRules, enable] = useState(preset.useRules);
  const [rules, setRules] = useState<ColorRule[]>(preset.rules.length ? preset.rules : [{from:'#ffffff', to:'#6cc07d'}]);
  const [query, setQuery] = useState('');
  const [previews, setPreviews] = useState<RecolorPreview[]>();
  const [applyPaths, setApplyPaths] = useState(new Set<string>());
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const files = info.files.filter((file) => /\.png$/i.test(file.path));
  const filtered = files.filter(({ path }) => path.toLowerCase().includes(query.trim().toLowerCase()));
  const chosen = files.filter(({ path }) => selected.has(path));

  const preview = async (): Promise<void> => {
    setBusy(true);
    setError('');
    setPreviews(undefined);
    setStatus('正在生成预览…');
    try {
      ensureResourceEditsHaveNoDrafts(chosen.map(({ path }) => path));
      if (useRules && new Set(rules.map(({ from }) => from)).size !== rules.length) throw new Error('每种原色只能对应一种替换色。');
      const results: RecolorPreview[] = [];
      for (const file of chosen) {
        if (useProjectStore.getState().info?.filePath !== info.filePath) return;
        const original = await readProjectTextureImage(file.path);
        const recolored = recolorPixels(original, useRules ? rules : []);
        const adjusted = adjustColors(recolored.image.data, style);
        recolored.image.data.set(adjusted.data);
        recolored.count=0;
        for(let i=0;i<adjusted.data.length;i+=4){
          if([0,1,2].some(c=>adjusted.data[i+c]!==original.data[i+c]))recolored.count++;
        }
        const { data, width, height } = recolored.image;
        const before = thumbnail(original);
        results.push({
          deviation: style.palette.length && adjusted.visible ? '偏离标准色 '+(100*adjusted.distant/adjusted.visible).toFixed(1)+'%' : undefined,
          path: file.path, before, after: recolored.count ? thumbnail(recolored.image) : before, count: recolored.count,
          edit: recolored.count ? { path: file.path, expectedHash: file.hash,
            data: encodeMaterialPng(width, height, 4, new Uint8Array(data)) } : undefined,
        });
      }
      setApplyPaths(new Set(results.filter((item) => item.edit).map((item) => item.path)));
      setPreviews(results);
      setStatus('请选择要写入的贴图。');
    } catch (reason) {
      setError(errorMessage(reason));
      setStatus('');
    } finally {
      setBusy(false);
    }
  };

  const apply = async (): Promise<void> => {
    const edits = previews?.flatMap((item) => item.edit && applyPaths.has(item.path) ? [item.edit] : []) ?? [];
    if (!edits.length || !window.confirm(`创建快照并写回 ${edits.length} 张贴图？`)) return;
    setBusy(true);
    setError('');
    try {
      ensureResourceEditsHaveNoDrafts(edits.map(({ path }) => path));
      if (useProjectStore.getState().info?.filePath !== info.filePath) throw Error('项目已切换');
      await api.snapshot.createIfChanged('批量换色前');
      await api.project.applyResourceEdits(info.filePath, edits);
      if (useProjectStore.getState().info?.filePath !== info.filePath) return;
      await api.project.setProgressBulk(edits.map(e=>({path:e.path,state:'modified'})));
      await useProjectStore.getState().refresh();
      const doc = useTextureEditorStore.getState().doc;
      if (doc && !doc.dirty && edits.some((item) => item.path === doc.path)) await loadTexture(doc.path, { force: true });
      setPreviews(undefined);
      setStatus(`已更新 ${edits.length} 张贴图`);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  };

  const toggle = (set: Set<string>, path: string, checked: boolean): Set<string> => {
    const next = new Set(set);
    if (checked) next.add(path);
    else next.delete(path);
    return next;
  };

  return (
    <fieldset disabled={busy} className="lh-resource-tool-body lh-recolor">
      <StylePanel root={info.filePath} paths={files.map(f=>f.path)} style={style} rules={rules} useRules={useRules}
        update={(next,colors,active)=>{setStyle(next);if(colors?.length)setRules(colors);if(active!==undefined)enable(active);setPreviews(undefined)}}/>
      <label><input type="checkbox" checked={useRules} onChange={e=>{enable(e.target.checked);setPreviews(undefined)}}/>启用逐色替换</label>
      {useRules && <div className="lh-resource-actions">
        {rules.map((rule, index) => (
          <div key={index} className="lh-resource-actions">
            {(['from', 'to'] as const).map((key) => <label key={key}>{key === 'from' ? '原颜色' : '替换为'}
              <input type="color" value={rule[key]} onChange={(e) => {
                setRules(rules.map((item, i) => i === index ? { ...item, [key]: e.target.value } : item));
                setPreviews(undefined);
              }} />
            </label>)}
            <button className="lh-btn ghost sm" disabled={rules.length === 1} onClick={() => {
              setRules(rules.filter((_, i) => i !== index)); setPreviews(undefined);
            }}>移除</button>
          </div>
        ))}
        <button className="lh-btn ghost sm" onClick={() => {
          setRules([...rules, { from: '#000000', to: '#303030' }]); setPreviews(undefined);
        }}>添加颜色</button>
      </div>}
      <p>仅修改合成 PNG，保留分层原稿。请勿选择法线等数据贴图。</p>
      <div className="lh-resource-columns">
        <section>
          <label>查找贴图 <input value={query} onChange={(e) => setQuery(e.target.value)} /></label>
          <div className="lh-resource-actions">
            <button className="lh-btn ghost sm" disabled={!filtered.length} onClick={() => {
              setSelected(new Set([...selected, ...filtered.map(({ path }) => path)])); setPreviews(undefined);
            }}>选中筛选结果</button>
            <button className="lh-btn ghost sm" disabled={!selected.size} onClick={() => {
              setSelected(new Set()); setPreviews(undefined);
            }}>清空选择</button>
            <button className="lh-btn primary sm" disabled={!chosen.length} onClick={() => void preview()}>预览换色 · {chosen.length} 张</button>
          </div>
          <div className="lh-resource-list">{filtered.map(({ path }) => <label key={path}>
            <input type="checkbox" checked={selected.has(path)} onChange={(e) => {
              setSelected(toggle(selected, path, e.target.checked)); setPreviews(undefined);
            }} />{path}
          </label>)}</div>
        </section>
        <section>
          {status && <p role="status">{status}</p>}
          {error && <p role="alert">{error}</p>}
          {previews && <>
            <button className="lh-btn primary sm" disabled={!applyPaths.size} onClick={() => void apply()}>写回选中的 {applyPaths.size} 张贴图</button>
            <ul className="lh-resource-list">{previews.map((item) => <li key={item.path}>
              <label><input type="checkbox" disabled={!item.edit} checked={applyPaths.has(item.path)}
                onChange={(e) => setApplyPaths(toggle(applyPaths, item.path, e.target.checked))} />{item.path}</label>
              <div className="lh-recolor-images">
                <img src={item.before} alt="换色前" /><img src={item.after} alt="换色后" />
                <small>{item.count ? `替换 ${item.count} 个像素` : '颜色未变化'}</small><small>{item.deviation}</small>
              </div>
            </li>)}</ul>
          </>}
        </section>
      </div>
    </fieldset>
  );
}
