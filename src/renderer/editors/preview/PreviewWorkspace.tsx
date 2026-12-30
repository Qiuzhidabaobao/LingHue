import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import * as THREE from 'three';
import { overlayDirectories } from '@shared/packmeta';
import { javaAsset } from '@shared/resourceTools';
import { api, errorMessage, toBytes } from '../../api';
import { decodePng } from '../../utils/image';
import { useProjectStore } from '../../store/projectStore';
import { arrangeScene, type SceneLayout } from './sceneLayouts';
import { enableSceneWalk } from './sceneWalk';
import { canonicalTexture, resolveSceneModel, sceneSource, usedTextureRefs } from './sceneModels';
import { watchModelAnimations } from '../model/modelAnimation';
import {
  loadPreviewAssetIndex, previewAssetKey, previewIndexScope, readPreviewCache, writePreviewCache,
  type PreviewAssetIndex,
} from './previewModels';
import { findPreviewModels, type PreviewModelChoice } from './previewModelChoices';
import { useElementSize } from './useElementSize';
import { useUiStore } from '../../store/uiStore';
import { createThreeViewport, type ThreeViewport } from '../../three/viewport';
import { activeFrameBounds, redrawComposite, type TextureDoc } from '../texture/model/document';
import { useTextureEditorStore } from '../texture/state/editorStore';
import type { Point } from '../texture/core/types';
import { SceneStudio, loadSceneTexture } from './SceneStudio';
import { ItemStudio } from './ItemStudio';
import { BIOMES, RIGS, PARTS, buildAtlasRig, recommendedRig, type Rig, type Part, type Biome } from './atlasRig';
import { javaEntityMesh } from '../../components/atlas/vanillaEntityIcons';
import { companionSheet, javaLayerIds, type LayerMesh } from '../../components/atlas/javaModelLayers';
import { entityGeometry } from '../../components/atlas/entityModelIcons';
import { blockGroupIconHints } from '../../components/atlas/blockIconPaths';
import { selectBlockIconChoice, blockIconMaterial } from '../../components/atlas/blockModelIconData';
import './preview.css';

type PaneId = 'texture' | 'model' | 'original' | 'seams';
interface CompanionEntity { mesh: LayerMesh; image: ImageBitmap; offset: number }


const SCENE_LAYOUTS: Array<{ id: SceneLayout | 'studio'; label: string }> = [
  { id: 'studio', label: '自建场景' },
  { id: 'seams', label: '无缝拼接' }, { id: 'corner', label: '墙地转角' },
  { id: 'doorway', label: '门框' }, { id: 'stairs', label: '楼梯拼接' },
];


type PreviewPreferences = {
  expanded: PaneId | null;
  layout: SceneLayout | 'studio';
  random: boolean;
  context: string;
  texture: string;
  model: string;
  subject: ReturnType<typeof recommendedRig> | 'entity';
};

function preferences(key: string, texture: string): PreviewPreferences {
  const fallback: PreviewPreferences = { expanded:null, layout:'seams', random:false, context:'', texture, model:'', subject:recommendedRig(texture) };
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null') as PreviewPreferences | null;
    if (!saved || !SCENE_LAYOUTS.some(v=>v.id===saved.layout)) return fallback;
    return {
      ...fallback, layout:saved.layout, context:typeof saved.context === 'string' ? saved.context : '',
      random:!!saved.random, expanded:saved.expanded && ['texture','model','seams','original'].includes(saved.expanded) ? saved.expanded : null,
      model:saved.texture===texture ? saved.model : '',
      subject:saved.texture===texture && (saved.subject==='block'||saved.subject==='item'||Object.hasOwn(RIGS,saved.subject)) ? saved.subject : fallback.subject,
    };
  } catch { return fallback; }
}

function PreviewPane({ title, id, expanded, onExpand, actions, children }: {
  title: string;
  id: PaneId;
  expanded: PaneId | null;
  onExpand(id: PaneId): void;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="lh-preview-quadrant" aria-label={title} hidden={expanded !== null && expanded !== id}>
      <header>
        <h3>{title}</h3>
        <div className="lh-preview-pane-header-actions">
          {actions}
          <button type="button" className="lh-btn sm ghost" aria-pressed={expanded === id}
            title={expanded === id ? '恢复四格预览' : '放大' + title}
            onClick={() => onExpand(id)}>{expanded === id ? '恢复' : '放大'}</button>
        </div>
      </header>
      <div className="lh-preview-quadrant-content">{children}</div>
    </section>
  );
}

export function PreviewWorkspace({ doc, drawingCanvas }: { doc: TextureDoc; drawingCanvas: ReactNode }) {
  const tick = useTextureEditorStore((state) => state.canvasTick);
  const revision = useTextureEditorStore((state) => state.revision);
  const reference = useTextureEditorStore((state) => state.reference);
  const referenceCanvas = useRef<HTMLCanvasElement>(null);
  const [referencePane, referenceSize] = useElementSize();
  const info = useProjectStore((state) => state.info);
  const referenceFiles = useProjectStore(s=>s.referenceFiles);
  const storageKey = 'LingHue.preview.v2.' + info?.filePath;
  const [saved] = useState(()=>preferences(storageKey,doc.path));
  const [randomDirections, setRandomDirections] = useState(saved.random);
  const [layout, setLayout] = useState(saved.layout);
  const [manualSubject, setSubject] = useState<PreviewPreferences['subject']>();
  const [contextPath, setContextPath] = useState(saved.context);
  const assetPath = info ? javaAsset(doc.path, overlayDirectories(info.packMeta))?.inner : undefined;
  const indexKey = useMemo(() => info?.workMode === 'java' && assetPath && !info.partialIndex ? previewAssetKey(info) : '',
    [info?.filePath,info?.workMode,info?.files,info?.reference,info?.packMeta,info?.partialIndex,assetPath]);
  const scope = info && assetPath && info.workMode==='java' ? previewIndexScope(info, doc.path) : '';
  const [cachedModels, setModels] = useState<{ scope:string; key:string; forPath:string; choices:PreviewModelChoice[]; index:PreviewAssetIndex } | null>(null);
  const models = cachedModels?.scope === scope && cachedModels.forPath === assetPath ? cachedModels : undefined;
  const preference = useUiStore((state) => state.previewModelPreference);
  const currentPreference = preference?.projectPath === info?.filePath && preference?.texturePath === doc.path ? preference : undefined;
  const modelId = currentPreference?.id ?? saved.model;
  const atlasGroup = currentPreference?.atlasGroup ?? '';
  const entityKey = info?.workMode === 'java' && javaLayerIds(doc.path, atlasGroup).length ? doc.path + '|' + atlasGroup : '';
  const [entityResult, setEntityResult] = useState<{key: string; mesh: LayerMesh | null}>();
  useEffect(() => {
    if (!entityKey) return;
    let live = true;
    void javaEntityMesh(doc.path,atlasGroup).then(mesh => { if(live) setEntityResult({key:entityKey, mesh}); });
    return () => { live=false; };
  }, [doc.path, atlasGroup, entityKey]);
  const entity = entityKey && entityResult?.key === entityKey ? entityResult.mesh : null;
  const [paired,setPaired] = useState<{key:string; value:CompanionEntity}>();
  const pairPath = entity ? companionSheet(doc.path) : undefined;
  const pairFile = pairPath && (models?.index.paths.get(pairPath) ?? pairPath);
  const pairHash = pairFile && info?.files.find(f => f.path === pairFile)?.hash;
  useEffect(() => {
    if (!pairPath || !pairFile) return;
    let live = true;
    let image: ImageBitmap | undefined;
    void (async () => {
      const mesh = await javaEntityMesh(pairPath);
      if (!mesh || !live) return;
      const bytes = await (pairHash ? api.project : api.reference).readFile(pairFile);
      image = await decodePng(toBytes(bytes));
      if (live) setPaired({key:entityKey,value:{mesh,image,offset:pairPath.endsWith('_eyes.png') ? -1 : 1}});
      else image.close();
    })().catch(()=>undefined);
    return () => { live=false; image?.close(); setPaired(undefined); };
  },[entityKey,pairPath,pairFile,pairHash]);
  const subject = manualSubject ?? (entity ? 'entity' : atlasGroup.includes(':block:') ? 'block' : saved.subject);
  const rearView = subject === 'entity' && !!entity && layout === 'seams';
  const [expanded, setExpanded] = useState<PaneId | null>(saved.expanded);
  const toggleExpanded = (id: PaneId): void => setExpanded((current) => current === id ? null : id);
  const paneOptions = { expanded, onExpand: toggleExpanded };
  const choices = useMemo(() => {
    if (!models) return [];
    const hints = blockGroupIconHints(atlasGroup);
    if (!hints) return models.choices;
    const preferred = selectBlockIconChoice(models.index, { groupId: atlasGroup, coverPath: assetPath, ...hints });
    if (!preferred) return models.choices;
    return [preferred, ...models.choices.filter(choice => choice.id !== preferred.id)];
  },[models,atlasGroup,assetPath]);
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const selectedModel = choices.find((choice) => choice.id === modelId) ?? choices[0];
  const indexError = useProjectStore(s=>s.indexStatus==='error');
  const resolving = !!scope && !models && failedKey !== indexKey && !indexError;
  useEffect(()=>{
    if (!modelId && atlasGroup.includes(':block:') && !entityKey && selectedModel && info && models?.key === indexKey && subject === 'block') {
      useUiStore.getState().setPreviewModelPreference({id:selectedModel.id,texturePath:doc.path,projectPath:info.filePath,atlasGroup});
    }
    if (modelId && selectedModel?.id===modelId && (!preference || preference.texturePath!==doc.path || preference.projectPath!==info?.filePath) && info) {
      useUiStore.getState().setPreviewModelPreference({id:modelId,texturePath:doc.path,projectPath:info.filePath});
    }
  },[modelId,selectedModel,preference,doc.path,info?.filePath,atlasGroup,subject,entityKey,models?.key,indexKey]);
  useEffect(()=>{
    try {
      localStorage.setItem(storageKey,JSON.stringify({expanded,layout,random:randomDirections,context:contextPath,
        texture:doc.path,model:modelId,subject} satisfies PreviewPreferences));
    } catch { /* optional */ }
  },[storageKey,expanded,layout,randomDirections,contextPath,doc.path,modelId,subject]);

  const index = useMemo<PreviewAssetIndex>(()=>models?.index ?? {
    models:new Map(), states:new Map(),
    paths:new Map(info?.files.filter(f=>/\.png$/i.test(f.path)).map(f=>[canonicalTexture(f.path),f.path])),
    assets:new Set(referenceFiles.filter(f=>/\.png$/i.test(f.path)).map(f=>f.path)),
  },[models?.index,info?.files,referenceFiles]);
  const active = assetPath ?? canonicalTexture(doc.path);
  const model = useMemo(()=>resolveSceneModel(active,index,selectedModel),[active,index,selectedModel]);
  const hasContext = layout !== 'studio' && layout !== 'seams';
  const contextOptions = useMemo(()=>hasContext ? info?.files.filter(({path})=>path!==doc.path && /\.png$/i.test(path))
    .map(({path})=><option key={path} value={path}>{path}</option>) : undefined,[hasContext,info?.files,doc.path]);
  const contextFile = hasContext ? info?.files.find(f=>f.path===contextPath && f.path!==doc.path) : undefined;
  const companion = useMemo(()=>{
    if (!hasContext) return;
    if (contextFile) return canonicalTexture(contextFile.path);
    const names = layout === 'doorway' ? ['oak_planks','planks_oak','stone_bricks','stone'] : ['stone_bricks','stone','cobblestone','oak_planks'];
    for (const paths of [index.paths.keys(), index.assets ?? []]) {
      const pool = new Set(paths);
      for (const name of names) for (const base of ['assets/minecraft/textures/block/','assets/minecraft/textures/blocks/','textures/blocks/']) {
        const path=base+name+'.png';
        if (pool.has(path) && path!==active) return path;
      }
    }
    return 'stone';
  },[hasContext,contextFile,layout,index,active]);
  const companionModel = useMemo(()=>companion ? resolveSceneModel(companion,index) : undefined,[companion,index]);
  const [loaded,setLoaded] = useState<{key:string; textures:Map<string, THREE.Texture | null>}>();
  const {bindings:currentBindings,requests} = useMemo(()=>{
    const bindings = new Map<string,string>();
    const requests = new Map<string,{file:string; ref:string; reference:boolean; hash?:string; metaHash?:string}>();
    const hashes = new Map(info?.files.map(f=>[f.path,f.hash]));
    const bind = (choice:PreviewModelChoice, material:string, prefix:string) => {
      for (const ref of usedTextureRefs(choice)) {
        const path = sceneSource(ref,material);
        if (!path) continue;
        const explicit = prefix==='context/' && contextFile && path===companion;
        if (!explicit && path===active) { bindings.set(prefix+ref,''); continue; }
        const file = explicit ? contextFile.path : index.paths.get(path) ?? path;
        bindings.set(prefix+ref,file);
        requests.set(file,{file,ref,reference:!hashes.has(file),hash:hashes.get(file),metaHash:hashes.get(file+'.mcmeta')});
      }
    };
    bind(model,active,'main/');
    if (companionModel && companion) bind(companionModel,companion,'context/');
    return {bindings,requests:[...requests.values()]};
  },[info?.files,index,model,active,companionModel,companion,contextFile]);
  const bindingKey=JSON.stringify([...currentBindings]);
  const bindings=useMemo(()=>currentBindings,[bindingKey]);
  const textureKey = JSON.stringify([info?.filePath, info?.reference?.importedAt, requests]);
  const modelTextures = loaded?.key === textureKey ? loaded.textures : undefined;
  const referenceScale = reference ? Math.max(0, Math.min(
    (referenceSize.width - 36) / reference.width, (referenceSize.height - 36) / reference.height,
  )) : 0;

  useEffect(() => {
    if (!info || !scope || !assetPath) return;
    let current = true;
    const update = (index: PreviewAssetIndex, key: string): void => {
      setModels({ scope, key, choices: findPreviewModels(index, assetPath), forPath:assetPath, index });
    };

    void (async () => {
      const cached = await readPreviewCache(scope);
      if (!current) return;
      if (cached) update(cached.index, cached.key);
      if (!indexKey || cached?.key === indexKey) return;
      try {
        const index = await loadPreviewAssetIndex(info, indexKey, doc.path);
        if (!current) return;
        update(index, indexKey);
        setFailedKey(null);
        void writePreviewCache(scope, { key: indexKey, index });
      } catch {
        if (current) setFailedKey(indexKey);
      }
    })();
    return () => { current = false; };
  }, [indexKey, scope, assetPath, doc.path]);

  useEffect(() => {
    let current = true;
    const textures = new Map<string, THREE.Texture | null>();
    void Promise.all(requests.map(async request => {
      const texture = await loadSceneTexture(request);
      if (current) textures.set(request.file,texture);
      else texture?.dispose();
    })).then(() => {
      if (current) setLoaded({key:textureKey, textures});
    });
    return () => {
      current = false;
      for (const texture of textures.values()) texture?.dispose();
    };
  }, [textureKey]);
  const frameCanvas = useMemo(() => document.createElement('canvas'), [doc]);
  const [paint, setPaint] = useState(false);
  const [part, setPart] = useState<Part>('all');
  useEffect(() => {
    if (!currentPreference?.focusEntity || !entity) return;
    setSubject('entity');
    setPaint(false);
    setExpanded('model');
    useUiStore.getState().setPreviewModelPreference({ ...currentPreference, focusEntity: false });
  }, [currentPreference, entity]);
  const [outer, setOuter] = useState(true);
  const [biome, setBiome] = useState<Biome>('plain');
  const rig = subject==='block' || subject==='item' || subject==='entity' ? undefined : subject;

  useLayoutEffect(() => {
    const frame = activeFrameBounds(doc);
    if (frameCanvas.width !== frame.w) frameCanvas.width = frame.w;
    if (frameCanvas.height !== frame.h) frameCanvas.height = frame.h;
    redrawComposite(doc);
    const ctx = frameCanvas.getContext('2d');
    ctx?.clearRect(0, 0, frame.w, frame.h);
    ctx?.drawImage(doc.composite, 0, frame.y, frame.w, frame.h, 0, 0, frame.w, frame.h);
  }, [doc, frameCanvas, tick, revision]);

  useLayoutEffect(() => {
    const canvas = referenceCanvas.current;
    if (!canvas || !reference) return;
    canvas.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(reference.data), reference.width, reference.height), 0, 0);
  }, [reference]);

  return (
    <div className={expanded ? "lh-preview-quadrants is-expanded" : "lh-preview-quadrants"}>
      <PreviewPane id="texture" title="贴图绘制" {...paneOptions}>{drawingCanvas}</PreviewPane>
      <PreviewPane id="model" title="模型预览" {...paneOptions} actions={
        <div className="lh-preview-quadrant-actions">
          <select className="lh-ws-select lh-preview-subject" aria-label="预览对象" value={subject}
            onChange={e=>{setSubject(e.target.value as typeof subject);setPart('all');setPaint(false);}}>
            {entity && <option value="entity">Java 原版实体 · 1.21.4</option>}
            <option value="block">方块模型</option><option value="item">物品展示</option>
            {Object.entries(RIGS).map(([id,label])=><option key={id} value={id}>{label}</option>)}
          </select>
          {subject==='block' && choices.length > 1 && (
            <select className="lh-ws-select lh-preview-model-select" aria-label="选择预览模型"
              title={selectedModel?.label} value={selectedModel?.id ?? ''} onChange={(event) => {
                if (info) useUiStore.getState().setPreviewModelPreference({
                  id: event.target.value, projectPath: info.filePath, texturePath: doc.path, atlasGroup,
                });
              }}>
              {choices.map((choice) => <option key={choice.id} value={choice.id}>{choice.label}</option>)}
            </select>
          )}
          {subject!=='item' && <div className="lh-seg" role="group" aria-label="模型操作">
            <button type="button" aria-pressed={!paint} className={!paint ? 'active' : ''} onClick={() => setPaint(false)}>旋转查看</button>
            <button type="button" aria-pressed={paint} className={paint ? 'active' : ''} onClick={() => setPaint(true)}
              title="在模型上绘制、擦除、取色或填充">表面绘制</button>
          </div>}
        </div>
      }>
        {subject==='item' && info ? <ItemStudio key={info.filePath + doc.path}
          path={doc.path} canvas={frameCanvas} tick={tick} revision={revision}
          project={info.filePath} java={info.workMode==='java'} assetPath={assetPath}
          matched={selectedModel && models?.index.paths.get(selectedModel.parts[0]?.path)} paths={models?.index.paths}/> :
        <div className="lh-studio">
          {subject==='entity' ? <div className="lh-studio-tools"><small>Java 1.21.4 · {javaLayerIds(doc.path,atlasGroup).join(' + ')}</small></div> :
          rig ? <div className="lh-studio-tools">
            <select aria-label="显示部位" className="lh-ws-select" value={part} onChange={e=>setPart(e.target.value as Part)}>
              {Object.entries(PARTS).filter(([id])=>rig!=='legs'||(id!=='head'&&id!=='arms')).map(([id,label])=>
                <option key={id} value={id}>{rig==='animal' ? ({arms:'前足',legs:'后足'} as Record<string,string>)[id]??label : label}</option>)}
            </select>
            {(rig==='body'||rig==='slim') && <label><input type="checkbox" checked={outer} onChange={e=>setOuter(e.target.checked)}/>外层</label>}
            <small>通用展开图 · {(rig==='body'||rig==='slim') && doc.frameHeight===doc.width ? '64×64' : '64×32'} 比例</small>
          </div> : <div className="lh-studio-tools is-tint">
            <select aria-label="群系着色模拟" title="仅预览着色，不修改文件" className="lh-ws-select"
              value={biome} onChange={e=>setBiome(e.target.value as Biome)}>
              {Object.entries(BIOMES).map(([id,[name]])=><option key={id} value={id}>群系 · {name}</option>)}
            </select>
            {scope && <button type="button" className="lh-btn sm" disabled={resolving}
              title={selectedModel ? '打开匹配模型 · '+selectedModel.label : '生成临时模型'}
              onClick={()=>window.dispatchEvent(new Event('linghue:open-texture-model'))}>
              {resolving ? '识别中…' : selectedModel ? '编辑对应模型' : '贴图转模型'}
            </button>}
          </div>}
          {(!resolving || rig || subject==='entity') && <PreviewBlocks entity={subject==='entity' ? entity : null} paired={paired?.key===entityKey ? paired.value : undefined} atlasGroup={atlasGroup} doc={doc} canvas={frameCanvas} tick={tick} revision={revision} paint={paint}
            model={model} textures={rig || subject==='entity' ? undefined : modelTextures} bindings={bindings}
            assetPath={active} rig={rig} part={part} outer={outer} biome={rig ? 'plain' : biome} />}
        </div>}
        {subject==='block' && <>
        {indexKey && models?.key !== indexKey && failedKey !== indexKey && (
          <div className="lh-hint lh-preview-grid-message">
            {choices.length ? '检查模型更新…' : '匹配模型…'}
          </div>
        )}
        {indexKey && failedKey === indexKey && (
          <div className="lh-hint lh-preview-grid-message">
            {choices.length ? '暂用上次匹配结果。' : '无法读取模型。'}
          </div>
        )}
        {selectedModel && !modelTextures && <div className="lh-hint lh-preview-grid-message">正在加载模型贴图…</div>}
        {models?.key === indexKey && indexKey && !selectedModel && (
          <div className="lh-hint lh-preview-grid-message">未匹配到模型，显示推测形状。</div>
        )}
        </>}
      </PreviewPane>
      <PreviewPane id="original" title="原版贴图对照" {...paneOptions}>
        <div ref={referencePane} className="lh-preview-reference-tile">
          {reference ? (
            <canvas ref={referenceCanvas} width={reference.width} height={reference.height} className="lh-preview-checker"
              style={{ width: reference.width * referenceScale, height: reference.height * referenceScale }} />
          ) : <span className="lh-hint">无原版参考</span>}
        </div>
      </PreviewPane>
      <PreviewPane id="seams" title={rearView ? '实体背面' : layout === 'seams' ? '无缝纹理测试' : '场景预览'} {...paneOptions} actions={
        <div className="lh-preview-quadrant-actions">
          <select className="lh-ws-select" aria-label="预览场景" value={layout}
            onChange={(event) => setLayout(event.target.value as typeof layout)}>
            {SCENE_LAYOUTS.map(({ id, label }) => <option key={id} value={id}>{id==='seams' && subject==='entity' ? '实体背面' : label}</option>)}
          </select>
          {layout==='studio' || rearView ? null : layout !== 'seams' ? (
            <select className="lh-ws-select lh-preview-model-select" aria-label="搭配贴图" value={contextFile?.path ?? ''}
              title={contextFile?.path ?? '选择搭配方块贴图'}
              onChange={(event) => setContextPath(event.target.value)}>
              <option value="">默认搭配材质</option>
              {contextOptions}
            </select>
          ) : <div className="lh-seg" role="group" aria-label="方块方向">
          <button type="button" aria-pressed={!randomDirections} className={!randomDirections ? 'active' : ''}
            onClick={() => setRandomDirections(false)}>方向固定</button>
          <button type="button" aria-pressed={randomDirections} className={randomDirections ? 'active' : ''}
            onClick={() => setRandomDirections(true)}>方向随机</button>
          </div>}
        </div>
      }>
        {rearView ? <PreviewBlocks doc={doc} canvas={frameCanvas} tick={tick} revision={revision} entity={entity}
          paired={paired?.key===entityKey ? paired.value : undefined} rear model={model} bindings={bindings} assetPath={active}/> :
        resolving ? <span className="lh-hint lh-preview-grid-message">匹配场景资源…</span> :
        layout==='studio' ? <SceneStudio key={info?.filePath} project={info?.filePath ?? ''} path={doc.path}
          index={index} assetPath={active} selectedModel={selectedModel}
          canvas={frameCanvas} tick={tick} revision={revision}/> :
        <PreviewBlocks doc={doc} canvas={frameCanvas} tick={tick} revision={revision}
          directions={layout === 'seams' ? (randomDirections ? 'random' : 'fixed') : undefined}
          layout={layout === 'seams' ? undefined : layout} companion={companion} companionModel={companionModel}
          model={model} textures={modelTextures} bindings={bindings} assetPath={active} atlasGroup={atlasGroup}
          biome={biome}/>}
      </PreviewPane>
    </div>
  );
}

type SurfacePixel = Point & { face: string };

function PreviewBlocks({ doc, canvas, tick, revision, paint = false, directions, model, textures, assetPath, layout, bindings, companion, companionModel,
  entity,paired,rear,atlasGroup,rig,part='all',outer=true,biome='plain' }: {
  entity?: LayerMesh | null;
  paired?: CompanionEntity;
  rear?: boolean;
  atlasGroup?: string;
  doc: TextureDoc;
  canvas: HTMLCanvasElement;
  tick: number;
  revision: number;
  paint?: boolean;
  directions?: 'fixed' | 'random';
  model: PreviewModelChoice;
  textures?: Map<string, THREE.Texture | null>;
  assetPath: string;
  layout?: Exclude<SceneLayout, 'seams'>;
  bindings: Map<string,string>;
  companion?: string;
  companionModel?: PreviewModelChoice;
  rig?: Rig;
  part?: Part;
  outer?: boolean;
  biome?: Biome;
}) {
  const host = useRef<HTMLDivElement>(null);
  const viewport = useRef<ThreeViewport | null>(null);
  const texture = useRef<THREE.CanvasTexture | null>(null);
  const meshes = useRef<THREE.Object3D[]>([]);
  const raycaster = useMemo(() => new THREE.Raycaster(), []);
  const drag = useRef<{ pointerId: number; mode: 'paint' | 'erase'; last: SurfacePixel | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [walking,setWalking] = useState(false);
  const tiled = directions !== undefined;
  const wide = tiled || layout !== undefined;
  const tool = useUiStore((state) => state.activeTool);
  const canPaint = tool === 'pencil' || tool === 'eraser' || tool === 'fill' || tool === 'picker';

  useEffect(() => {
    if (!host.current) return;
    let scene: ThreeViewport;
    try {
      scene = createThreeViewport(host.current, { background: '#0b1721' });
    } catch (err) {
      setError(errorMessage(err));
      return;
    }
    // The renderer resizes its drawing buffer without updating CSS dimensions.
    // Let the pane size the canvas in both the four-pane and expanded layouts.
    scene.renderer.domElement.style.removeProperty('width');
    scene.renderer.domElement.style.removeProperty('height');
    viewport.current = scene;
    scene.camera.position.setScalar(wide ? 4 : 1.8);
    scene.controls.target.set(0, 0, 0);
    scene.controls.minDistance = wide ? 3 : 1.5;
    scene.controls.maxDistance = 18;
    scene.controls.enableDamping = false;
    scene.controls.update();
    scene.renderer.outputColorSpace = THREE.SRGBColorSpace;

    const map = new THREE.CanvasTexture(canvas);
    map.colorSpace = THREE.SRGBColorSpace;
    map.magFilter = THREE.NearestFilter;
    map.minFilter = THREE.NearestFilter;
    map.generateMipmaps = false;
    texture.current = map;
    let pairedTexture: THREE.Texture | undefined;
    let size: THREE.Vector3;
    if (rig || entity) {
      const body = entity ? new THREE.Group() : buildAtlasRig(map,rig!,part,outer,doc.frameHeight===doc.width);
      if (entity) {
        body.add(new THREE.Mesh(entityGeometry(entity,true), new THREE.MeshLambertMaterial({ map, transparent: !!entity.translucent, alphaTest: entity.translucent ? .01 : .1 })));
        if (paired) {
          const other = new THREE.Texture(paired.image);
          pairedTexture = other;
          other.flipY = false;
          other.colorSpace = THREE.SRGBColorSpace;
          other.minFilter = other.magFilter = THREE.NearestFilter;
          other.needsUpdate = true;
          body.add(new THREE.Mesh(entityGeometry(paired.mesh),
            new THREE.MeshLambertMaterial({ map: other, alphaTest:.1, polygonOffset:true,polygonOffsetFactor:paired.offset,polygonOffsetUnits:paired.offset })));
        }
      }
      const bounds = new THREE.Box3().setFromObject(body);
      body.position.sub(bounds.getCenter(new THREE.Vector3()));
      size = bounds.getSize(new THREE.Vector3());
      scene.scene.add(body);
      meshes.current.push(body);
    } else {
      const bind = (prefix:string) => (ref:string) => {
        const file = bindings.get(prefix+ref);
        return file === '' ? map : file ? textures?.get(file) ?? null : null;
      };
      const arrangement = arrangeScene(layout ?? (tiled ? 'seams' : undefined),
        {choice:model, material:atlasGroup?.includes(':block:') ? blockIconMaterial(atlasGroup) : assetPath, map:bind('main/')},
        companion && companionModel ? {choice:companionModel, material:companion, map:bind('context/')} : undefined);
      scene.scene.add(arrangement.root);
      meshes.current = arrangement.tiles;
      size=arrangement.size;
    }
    if (wide) { scene.camera.near=.025; scene.camera.updateProjectionMatrix(); }
    const disableWalk = wide ? enableSceneWalk(scene,setWalking) : undefined;
    const fitScale = Math.max(1,Math.max(size.x,size.y,size.z)/(wide ? 3 : 1));
    if (entity) {
      const aspect = Math.min(1,host.current.clientWidth / Math.max(1,host.current.clientHeight));
      const distance = size.length() * .55 / (Math.sin(THREE.MathUtils.degToRad(scene.camera.fov / 2)) * Math.max(.35, aspect));
      scene.camera.position.set(rear ? -.8 : .8,.6,rear ? 1 : -1).normalize().multiplyScalar(distance);
      scene.controls.minDistance=.1;
    } else if (rig) {
      scene.camera.position.set(.35,.25,1.65).multiplyScalar(fitScale);
      scene.controls.minDistance=.28;
    } else {
      scene.camera.position.setScalar((layout ? 3.8 : tiled ? 4 : 1.8) * fitScale);
      if (!wide) scene.camera.position.z *= -1;
    }
    scene.controls.maxDistance = 18 * fitScale;
    scene.controls.update();
    scene.resize();
    const stopAnimation = watchModelAnimations(textures?.values() ?? [], scene.invalidate);
    return () => {
      disableWalk?.();
      scene.scene.traverse(obj=>{if (obj instanceof THREE.InstancedMesh) obj.dispose();});
      stopAnimation();
      if (drag.current) useTextureEditorStore.getState().endStroke('模型表面绘制');
      drag.current = null;
      pairedTexture?.dispose();
      map.dispose();
      scene.dispose();
      meshes.current = [];
      viewport.current = null;
      texture.current = null;
    };
  }, [canvas, tiled, model, textures, assetPath, layout, bindings, companion, companionModel,entity,paired,rear,atlasGroup,rig,part,outer,doc.frameHeight,doc.width]);

  useEffect(()=>{
    const scene=viewport.current;
    if (!scene) return;
    scene.scene.traverse(obj=>{
      const mat=(obj as THREE.Mesh).material;
      if (mat instanceof THREE.MeshLambertMaterial && mat.map===texture.current && !entity) {
        mat.userData.baseTint ??= mat.color.getHex();
        mat.color.set(biome==='plain' ? mat.userData.baseTint : BIOMES[biome][1]);
      }
    });
    scene.invalidate();
  },[biome,canvas,tiled,model,textures,assetPath,layout,bindings,companion,companionModel,entity,paired,rear,atlasGroup,rig,part,outer,doc.frameHeight,doc.width]);

  useEffect(() => {
    if (texture.current) texture.current.needsUpdate = true;
    viewport.current?.invalidate();
  }, [canvas, tick, revision]);

  useEffect(() => {
    if (viewport.current && !wide) viewport.current.controls.enabled = !paint;
  }, [canvas, paint, model, textures, assetPath,bindings,companion,companionModel,wide,rig,part,outer,doc.frameHeight,doc.width]);

  useEffect(() => {
    if (!tiled) return;
    for (const mesh of meshes.current) {
      mesh.rotation.y = directions === 'random' ? Math.floor(Math.random() * 4) * Math.PI / 2 : 0;
    }
    viewport.current?.invalidate();
  }, [canvas, tiled, directions, model, textures, assetPath,bindings]);

  const hitPixel = (event: React.PointerEvent<HTMLDivElement>): SurfacePixel | null => {
    const scene = viewport.current;
    if (!scene || useTextureEditorStore.getState().doc !== doc) return null;
    const bounds = scene.renderer.domElement.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return null;
    const pointer = new THREE.Vector2(
      (event.clientX - bounds.left) / bounds.width * 2 - 1,
      1 - (event.clientY - bounds.top) / bounds.height * 2,
    );
    raycaster.setFromCamera(pointer, scene.camera);
    const hit = raycaster.intersectObjects(meshes.current, true)[0];
    if (!hit?.uv || !hit.face) return null;
    const material = (hit.object as THREE.Mesh).material as THREE.MeshLambertMaterial;
    if (material.map !== texture.current) return null;
    const frame = activeFrameBounds(doc);
    return {
      face: hit.object.id + '/' + hit.face.normal.toArray().join(','),
      x: THREE.MathUtils.clamp(Math.floor(hit.uv.x * frame.w), 0, frame.w - 1),
      y: frame.y + THREE.MathUtils.clamp(Math.floor((1 - hit.uv.y) * frame.h), 0, frame.h - 1),
    };
  };

  const finish = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (drag.current?.pointerId !== event.pointerId) return;
    drag.current = null;
    useTextureEditorStore.getState().endStroke('模型表面绘制');
  };

  return (
    <>
      <div ref={host} className={paint && canPaint ? 'lh-preview-three-grid is-painting' : 'lh-preview-three-grid'}
        onContextMenu={(event) => event.preventDefault()}
        onPointerDown={(event) => {
          if (!paint || !canPaint || drag.current || !event.isPrimary || (event.button !== 0 && event.button !== 2)) return;
          const point = hitPixel(event);
          if (!point) return;
          event.preventDefault();
          const state = useTextureEditorStore.getState();
          if (doc.animation?.playing) state.togglePlayback();
          if (tool === 'fill') {
            if (event.button === 0) state.fillAt(point.x, point.y);
            return;
          }
          if (tool === 'picker' || event.altKey) {
            state.pickAt(point.x, point.y);
            return;
          }
          const mode = tool === 'eraser' || event.button === 2 ? 'erase' : 'paint';
          state.beginStroke();
          state.paintAt(point.x, point.y, mode);
          drag.current = { pointerId: event.pointerId, mode, last: point };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          const stroke = drag.current;
          if (!stroke || stroke.pointerId !== event.pointerId) return;
          const point = hitPixel(event);
          if (point) {
            const state = useTextureEditorStore.getState();
            if (stroke.last?.face === point.face) state.paintSegment(stroke.last, point, stroke.mode);
            else state.paintAt(point.x, point.y, stroke.mode);
          }
          stroke.last = point;
        }}
        onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}
      />
      {wide && !error && <div className="lh-hint lh-preview-grid-message">
        {walking ? '鼠标环顾 · WASD 移动 · Q/E 升降 · Esc 退出' : '拖动旋转 · 双击漫游'}
        {textures && [...textures.values()].some(t=>!t) ? ' · 部分贴图缺失' : ''}
      </div>}
      {error && <div className="lh-inline-error lh-preview-grid-message">无法打开 3D 视图：{error}</div>}
      {!error && paint && !canPaint && <div className="lh-hint lh-preview-grid-message">请选择铅笔、橡皮、填充或取色。</div>}
    </>
  );
}
