import { useState } from 'react';
import { normalizePbrMaterial, type PbrMaterial } from '@shared/resourceTools';
import { api, errorMessage, toBytes } from '../../api';
import { useProjectStore } from '../../store/projectStore';
import { useUiStore } from '../../store/uiStore';
import { projectWorkMode } from '../../utils/workMode';
import { readProjectTextureImage } from '../../utils/textureAsset';
import { imageFromCanvas, renderSheet } from '../texture/model/document';
import { useTextureEditorStore } from '../texture/state/editorStore';
import { saveTexture } from '../texture/state/loadSave';
import { MAP_TABS } from './maps';
import { makeMaterialFiles, materialOutputPaths, prepareMaterialMetadata } from './pbr';

async function readImage(path: string) {
  const draft = useTextureEditorStore.getState().doc;
  return draft?.dirty && path === draft.path
    ? imageFromCanvas(renderSheet(draft))
    : readProjectTextureImage(path);
}

export function PbrProperties({ path, onCreateAnimation }: {
  path: string;
  onCreateAnimation?: () => void;
}): React.ReactElement {
  const info = useProjectStore((state) => state.info);
  const exists = Boolean(info?.config.materialGroups?.[path]);
  const [draft, setDraft] = useState(() => normalizePbrMaterial(info?.config.materialGroups?.[path]));
  const [busy, setBusy] = useState(false);
  const notify = useUiStore((state) => state.notify);
  const openEditor = useUiStore((state) => state.openEditor);
  const mode = projectWorkMode(info);
  const paths = info?.files.filter((file) => /\.png$/i.test(file.path) && file.path !== path) ?? [];
  const setField = <K extends keyof PbrMaterial>(field: K, value: PbrMaterial[K]) => {
    setDraft((valueBefore) => ({ ...valueBefore, [field]: value }));
  };

  async function persist(recipe: PbrMaterial, root: string) {
    const project = useProjectStore.getState();
    if (project.info?.filePath !== root) throw new Error('项目已切换');
    await project.updateConfig({ materialGroups: { ...project.info.config.materialGroups, [path]: recipe } });
  }

  const save = async (writeFiles: boolean): Promise<void> => {
    if (!info || busy) return;
    const root = info.filePath;
    setBusy(true);
    try {
      const recipe = normalizePbrMaterial(draft);
      if (writeFiles) {
        if (mode === 'bedrock' && !/^textures\/blocks\/.+\.png$/i.test(path)) {
          throw new Error('基岩 PBR 输出目前用于 textures/blocks 下的方块贴图');
        }
        if (mode === 'java' && !/(^|\/)assets\/[^/]+\/textures\/.+\.png$/i.test(path)) {
          throw new Error('Java LabPBR 输出需要项目资源目录中的贴图');
        }
        const activeTexture = useTextureEditorStore.getState().doc;
        if (activeTexture?.dirty && activeTexture.path === path && !await saveTexture()) return;
        if (useProjectStore.getState().info?.filePath !== root) return;
        const currentFiles = await api.project.listFiles();
        const current = new Map(currentFiles.map((file) => [file.path, file]));
        const expected = materialOutputPaths(path, mode, recipe);
        const replaced = expected.slice(0, -1).filter((file) => current.has(file));
        if (replaced.length && !window.confirm('替换以下 PBR 输出？\n' + replaced.join('\n'))) return;
        const stem = path.replace(/\.png$/i, '');
        const normalPath = recipe.normal || (current.has(stem + '_normal.png') ? stem + '_normal.png' : '');
        const heightPath = recipe.height || [stem + '_height.png', stem + '_parallax.png'].find((file) => current.has(file)) || '';
        const readOptional = (file: string) => file ? readImage(file) : Promise.resolve(undefined);
        const [base, normal, height, roughness, metalness, emission] = await Promise.all([
          readImage(path), mode === 'bedrock' && recipe.surface === 'heightmap' ? undefined : readOptional(normalPath),
          readOptional(heightPath), readOptional(recipe.roughnessMap), readOptional(recipe.metalnessMap), readOptional(recipe.emissionMap),
        ]);
        const generated = makeMaterialFiles(path, mode, recipe, { base, normal, height, roughness, metalness, emission });
        const metadata = expected.at(-1)!;
        const metadataBefore = current.has(metadata)
          ? new TextDecoder().decode(toBytes(await api.project.readFile(metadata)))
          : '';
        generated[metadata] = prepareMaterialMetadata(mode, metadataBefore);
        await api.project.applyResourceEdits(root, Object.entries(generated).map(([output, data]) => ({
          path: output, data, expectedHash: current.get(output)?.hash ?? null,
        })));
      }
      await persist(recipe, root);
      if (writeFiles) await useProjectStore.getState().refresh();
      notify('success', writeFiles ? '已写入 PBR 材质文件' : exists ? '材质组已保存' : '已创建 PBR 贴图', path);
    } catch (error) {
      notify('error', 'PBR 操作失败', errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const pickMap = (label: string, field: 'normal' | 'height' | 'roughnessMap' | 'metalnessMap' | 'emissionMap', empty: string) => (
    <label>
      {label}
      <select value={draft[field]} onChange={(event) => setField(field, event.currentTarget.value)}>
        <option value="">{empty}</option>
        {draft[field] && !paths.some((file) => file.path === draft[field]) && <option value={draft[field]}>缺失：{draft[field]}</option>}
        {paths.map((file) => <option key={file.path} value={file.path}>{file.path}</option>)}
      </select>
    </label>
  );
  return (
    <>
      {(onCreateAnimation || !exists) && (
        <section className="lh-ws-group">
          <h3 className="lh-ws-section-title">更多</h3>
          {onCreateAnimation && (
            <button type="button" className="lh-ws-wide" onClick={onCreateAnimation}>创建动画</button>
          )}
          {!exists && (
            <button type="button" className="lh-ws-wide" disabled={busy} onClick={() => void save(false)}>创建 PBR 贴图</button>
          )}
        </section>
      )}
      {exists && (
        <section className="lh-ws-group lh-pbr-properties">
          <h3 className="lh-ws-section-title">PBR 材质</h3>
          <div className="lh-map-controls lh-pbr-fields">
            <div className="lh-resource-actions" role="group" aria-label="PBR 贴图编辑页">
              {MAP_TABS.map((tab) => <button type="button" key={tab.id} className="lh-btn sm ghost" onClick={() => openEditor(tab.id)}>{tab.label}</button>)}
            </div>
            {mode === 'bedrock' && (
              <label>
                表面贴图
                <select value={draft.surface} onChange={(event) => setField('surface', event.currentTarget.value as PbrMaterial['surface'])}>
                  <option value="normal">法线图</option><option value="heightmap">高度图</option>
                </select>
              </label>
            )}
            {(mode === 'java' || draft.surface === 'normal') && (
              <>
                {pickMap('法线贴图', 'normal', '自动选择已生成法线图或重新生成')}
                <label>
                  输入法线方向
                  <select value={draft.normalY} onChange={(event) => setField('normalY', event.currentTarget.value as PbrMaterial['normalY'])}>
                    <option value="opengl">OpenGL（+Y）</option><option value="directx">DirectX（−Y）</option>
                  </select>
                </label>
              </>
            )}
            {pickMap('高度或视差贴图', 'height', '自动选择已生成图或使用亮度')}
            {([
              ['粗糙度', 'roughness', 'roughnessMap'],
              ['金属度', 'metalness', 'metalnessMap'],
              ['发光', 'emission', 'emissionMap'],
            ] as const).map(([label, field, map]) => (
              <div className="lh-pbr-channel" key={field}>
                {pickMap(label + '通道', map, '使用统一数值')}
                {!draft[map] && <label>{label}（0–255）
                  <input type="number" value={draft[field]} min={0} max={255} onChange={(event) => setField(field, Number(event.currentTarget.value))} />
                </label>}
              </div>
            ))}
            <p className="lh-ws-note">{mode === 'java' ? 'Java · LabPBR 1.3（材质反光使用金属 / 非金属编码）' : '基岩 · Vibrant Visuals 1.21.120+'}</p>
            <div className="lh-resource-actions">
              <button type="button" className="lh-btn ghost sm" disabled={busy} onClick={() => void save(false)}>保存设置</button>
              <button type="button" className="lh-btn primary sm" disabled={busy} onClick={() => void save(true)}>写入 PBR 材质</button>
            </div>
          </div>
        </section>
      )}
    </>
  );
}
