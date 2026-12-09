import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import * as THREE from 'three';
import { overlayDirectories } from '@shared/packmeta';
import { javaAsset } from '@shared/resourceTools';
import { textureRefToPath } from '@shared/model/modelFormat';
import { errorMessage } from '../../api';
import { useProjectStore } from '../../store/projectStore';
import { buildModelGroup, collectTextureRefs, loadModelTexture } from '../model/sceneBuilder';
import { loadPreviewAssetIndex, previewAssetKey } from './previewModels';
import { findPreviewModels, type PreviewModelChoice } from './previewModelChoices';
import { useElementSize } from './useElementSize';
import { useUiStore } from '../../store/uiStore';
import { createThreeViewport, type ThreeViewport } from '../../three/viewport';
import { activeFrameBounds, redrawComposite, type TextureDoc } from '../texture/model/document';
import { useTextureEditorStore } from '../texture/state/editorStore';
import type { Point } from '../texture/core/types';
import './preview.css';

function PreviewPane({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="lh-preview-quadrant" aria-label={title}>
      <header><h3>{title}</h3>{actions}</header>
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
  const assetPath = info ? javaAsset(doc.path, overlayDirectories(info.packMeta))?.inner : undefined;
  const indexKey = useMemo(() => info?.workMode === 'java' && assetPath ? previewAssetKey(info) : '', [info, assetPath]);
  const [models, setModels] = useState<{ key: string; choices: PreviewModelChoice[]; paths: Map<string, string> } | null>(null);
  const [modelId, setModelId] = useState('');
  const choices = models?.key === indexKey ? models.choices : [];
  const selectedModel = choices.find((choice) => choice.id === modelId) ?? choices[0];
  const [loaded, setLoaded] = useState<{ key: string; choice: PreviewModelChoice; textures: Map<string, THREE.Texture | null> } | null>(null);
  const textureSources = useMemo(() => {
    if (!selectedModel || !models || !info) return [];
    const refs = new Set(selectedModel.parts.flatMap(({ model }) => collectTextureRefs(model, model.textures)));
    const hashes = new Map(info.files.map((file) => [file.path, file.hash]));
    return [...refs].flatMap((ref) => {
      const path = textureRefToPath(ref);
      if (!path || path === assetPath) return [];
      const projectPath = models.paths.get(path);
      return [{ ref, projectPath, hash: hashes.get(projectPath ?? path) }];
    });
  }, [selectedModel, models, info, assetPath]);
  const textureKey = JSON.stringify([info?.filePath, info?.reference?.importedAt, textureSources]);
  const modelTextures = loaded?.choice === selectedModel && loaded?.key === textureKey ? loaded.textures : undefined;
  const referenceScale = reference ? Math.max(0, Math.min(
    (referenceSize.width - 36) / reference.width, (referenceSize.height - 36) / reference.height,
  )) : 0;

  useEffect(() => {
    if (!info || !indexKey || !assetPath) return;
    let current = true;
    void loadPreviewAssetIndex(info, indexKey, doc.path).then((index) => {
      if (current) setModels({ key: indexKey, choices: findPreviewModels(index, assetPath), paths: index.paths });
    }).catch(() => {
      if (current) setModels({ key: indexKey, choices: [], paths: new Map() });
    });
    return () => { current = false; };
  }, [indexKey, assetPath, doc.path]);

  useEffect(() => {
    if (!selectedModel || !models) return;
    let current = true;
    const textures = new Map<string, THREE.Texture | null>();
    void Promise.all(textureSources.map(async ({ ref, projectPath }) => {
      const texture = await loadModelTexture(ref, projectPath, false);
      if (current) textures.set(ref, texture);
      else texture?.dispose();
    })).then(() => {
      if (current) setLoaded({ key: textureKey, choice: selectedModel, textures });
    });
    return () => {
      current = false;
      for (const texture of textures.values()) texture?.dispose();
    };
  }, [selectedModel, textureKey]);
  const frameCanvas = useMemo(() => document.createElement('canvas'), [doc]);
  const [paint, setPaint] = useState(false);
  const [randomDirections, setRandomDirections] = useState(false);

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
    <div className="lh-preview-quadrants">
      <PreviewPane title="贴图绘制">{drawingCanvas}</PreviewPane>
      <PreviewPane title="模型预览" actions={
        <div className="lh-preview-quadrant-actions">
          {choices.length > 1 && (
            <select className="lh-ws-select lh-preview-model-select" aria-label="选择预览模型"
              title={selectedModel?.label} value={selectedModel?.id ?? ''} onChange={(event) => setModelId(event.target.value)}>
              {choices.map((choice) => <option key={choice.id} value={choice.id}>{choice.label}</option>)}
            </select>
          )}
          <div className="lh-seg" role="group" aria-label="单方块操作">
            <button type="button" aria-pressed={!paint} className={!paint ? 'active' : ''} onClick={() => setPaint(false)}>旋转查看</button>
            <button type="button" aria-pressed={paint} className={paint ? 'active' : ''} onClick={() => setPaint(true)}
              title="使用工具栏的铅笔、橡皮、取色或填充，在引用当前贴图的模型表面绘制">表面绘制</button>
          </div>
        </div>
      }>
        <PreviewBlocks doc={doc} canvas={frameCanvas} tick={tick} revision={revision} paint={paint}
          model={modelTextures ? selectedModel : undefined} textures={modelTextures} assetPath={assetPath} />
        {indexKey && models?.key !== indexKey && <div className="lh-hint lh-preview-grid-message">正在查找对应模型…</div>}
        {selectedModel && !modelTextures && <div className="lh-hint lh-preview-grid-message">正在加载模型贴图…</div>}
        {models?.key === indexKey && indexKey && !selectedModel && (
          <div className="lh-hint lh-preview-grid-message">未找到引用当前贴图的模型，显示通用方块。</div>
        )}
      </PreviewPane>
      <PreviewPane title="原版贴图对照">
        <div ref={referencePane} className="lh-preview-reference-tile">
          {reference ? (
            <canvas ref={referenceCanvas} width={reference.width} height={reference.height} className="lh-preview-checker"
              style={{ width: reference.width * referenceScale, height: reference.height * referenceScale }} />
          ) : <span className="lh-hint">当前贴图没有可用的原版参考</span>}
        </div>
      </PreviewPane>
      <PreviewPane title="无缝纹理测试" actions={
        <div className="lh-seg" role="group" aria-label="方块方向">
          <button type="button" aria-pressed={!randomDirections} className={!randomDirections ? 'active' : ''}
            onClick={() => setRandomDirections(false)}>方向固定</button>
          <button type="button" aria-pressed={randomDirections} className={randomDirections ? 'active' : ''}
            onClick={() => setRandomDirections(true)}>方向随机</button>
        </div>
      }>
        <PreviewBlocks doc={doc} canvas={frameCanvas} tick={tick} revision={revision} directions={randomDirections ? 'random' : 'fixed'}
          model={modelTextures ? selectedModel : undefined} textures={modelTextures} assetPath={assetPath} />
      </PreviewPane>
    </div>
  );
}

type SurfacePixel = Point & { face: string };

function PreviewBlocks({ doc, canvas, tick, revision, paint = false, directions, model, textures, assetPath }: {
  doc: TextureDoc;
  canvas: HTMLCanvasElement;
  tick: number;
  revision: number;
  paint?: boolean;
  directions?: 'fixed' | 'random';
  model?: PreviewModelChoice;
  textures?: Map<string, THREE.Texture | null>;
  assetPath?: string;
}) {
  const host = useRef<HTMLDivElement>(null);
  const viewport = useRef<ThreeViewport | null>(null);
  const texture = useRef<THREE.CanvasTexture | null>(null);
  const meshes = useRef<THREE.Object3D[]>([]);
  const raycaster = useMemo(() => new THREE.Raycaster(), []);
  const drag = useRef<{ pointerId: number; mode: 'paint' | 'erase'; last: SurfacePixel | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const tiled = directions !== undefined;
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
    viewport.current = scene;
    scene.camera.position.setScalar(tiled ? 4 : 1.8);
    scene.controls.target.set(0, 0, 0);
    scene.controls.minDistance = tiled ? 3 : 1.5;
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
    const block = new THREE.Group();
    if (model) {
      for (const part of model.parts) {
        const maps = new Map(textures);
        for (const ref of collectTextureRefs(part.model, part.model.textures)) {
          if (textureRefToPath(ref) === assetPath) maps.set(ref, map);
        }
        const pivot = new THREE.Group();
        const built = buildModelGroup(part.model.elements, part.model.textures, maps).root;
        built.position.setScalar(-0.5);
        pivot.rotation.set(THREE.MathUtils.degToRad(-part.x), THREE.MathUtils.degToRad(-part.y), 0, 'YXZ');
        if (part.offset) pivot.position.set(...part.offset);
        pivot.add(built);
        block.add(pivot);
      }
    } else {
      block.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1),
        new THREE.MeshLambertMaterial({ map, alphaTest: 0.5 })));
    }
    // Centre composite models around their full bounds and leave room for
    // adjacent copies even when a two-block model rotates during seam preview.
    const bounds = new THREE.Box3().setFromObject(block);
    const size = bounds.getSize(new THREE.Vector3());
    const centre = bounds.getCenter(new THREE.Vector3());
    const spacing = model?.parts.some((part) => part.offset)
      ? Math.max(1, Math.ceil(Math.max(size.x, size.z)))
      : 1;
    const assembly = new THREE.Group();
    block.position.copy(centre).negate();
    assembly.add(block);
    const radius = tiled ? 1 : 0;
    for (let z = -radius; z <= radius; z++) {
      for (let x = -radius; x <= radius; x++) {
        const mesh = x === -radius && z === -radius ? assembly : assembly.clone(true);
        mesh.position.set(x * spacing, 0, z * spacing);
        meshes.current.push(mesh);
        scene.scene.add(mesh);
      }
    }
    const fitScale = Math.max(1, size.x, size.y, size.z, tiled ? spacing : 1);
    scene.camera.position.setScalar((tiled ? 4 : 1.8) * fitScale);
    scene.controls.maxDistance = 18 * fitScale;
    scene.controls.update();
    scene.resize();
    return () => {
      if (drag.current) useTextureEditorStore.getState().endStroke('方块表面绘制');
      drag.current = null;
      map.dispose();
      scene.dispose();
      meshes.current = [];
      viewport.current = null;
      texture.current = null;
    };
  }, [canvas, tiled, model, textures, assetPath]);

  useEffect(() => {
    if (texture.current) texture.current.needsUpdate = true;
    viewport.current?.invalidate();
  }, [canvas, tick, revision]);

  useEffect(() => {
    if (viewport.current) viewport.current.controls.enabled = !paint;
  }, [canvas, paint, model, textures, assetPath]);

  useEffect(() => {
    if (!tiled) return;
    for (const mesh of meshes.current) {
      mesh.rotation.y = directions === 'random' ? Math.floor(Math.random() * 4) * Math.PI / 2 : 0;
    }
    viewport.current?.invalidate();
  }, [canvas, tiled, directions, model, textures, assetPath]);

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
    useTextureEditorStore.getState().endStroke('方块表面绘制');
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
      {error && <div className="lh-inline-error lh-preview-grid-message">无法打开 3D 视图：{error}</div>}
      {!error && paint && !canPaint && <div className="lh-hint lh-preview-grid-message">请选择铅笔、橡皮、填充或取色。</div>}
    </>
  );
}
