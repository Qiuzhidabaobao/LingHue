// three.js viewport for the block model editor (M7-③ preview, M7-④ gizmo drag).
//
// A stable renderer/TransformControls instance is created once; model geometry is
// rebuilt from React state without recreating the renderer. Dragging mutates the
// element group + a gizmo proxy only, so React does not re-render the scene until
// the drag is committed (one undo entry, per M7-④).

import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import * as THREE from 'three';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import type { JavaModel, ModelElement, Vec3 } from '@shared/model/modelFormat';
import { createThreeViewport, type ThreeViewport } from '../../../three/viewport';
import {
  type BuiltModel,
  buildModelGroup,
  clearModelTextureCache,
  disposeGroup,
  elementLocalBox,
  preloadModelTextures,
} from '../sceneBuilder';

export interface ModelViewportHandle {
  resetView(): void;
  focusSelection(): void;
}

export interface ModelViewportProps {
  model: JavaModel;
  /** Geometry to display: own elements, or the inherited parent preview. */
  elements: ModelElement[];
  /** Texture slots of the full parent chain (child overrides parent). */
  textures: Record<string, string>;
  selectedElement: number;
  gizmo: boolean;
  snap: boolean;
  textureEpoch: number;
  rebuildNonce: number;
  onSelectElement(index: number): void;
  onDragStart(index: number): void;
  onDragUpdate(index: number, from: Vec3, to: Vec3): void;
  onDragEnd(commit: boolean): void;
}

function roundModel(value: number): number {  const rounded = Math.round(value * 1000) / 1000;
  return Object.is(rounded, -0) ? 0 : rounded;
}

export const ModelViewport = forwardRef<ModelViewportHandle, ModelViewportProps>(function ModelViewport(
  props,
  ref,
) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewportRef = useRef<ThreeViewport | null>(null);
  const containerRef = useRef<THREE.Group | null>(null);
  const proxyRef = useRef<THREE.Object3D | null>(null);
  const transformRef = useRef<TransformControls | null>(null);
  const builtRef = useRef<BuiltModel | null>(null);
  const boundsRef = useRef<THREE.Box3>(new THREE.Box3());
  const elementGroupsRef = useRef<THREE.Group[]>([]);
  const highlightRef = useRef<THREE.LineSegments | null>(null);
  const draggingRef = useRef(false);
  const dragStartRef = useRef<{
    index: number;
    from: Vec3;
    to: Vec3;
    proxyStart: THREE.Vector3;
    group: THREE.Group;
    basePosition: THREE.Vector3;
  } | null>(null);
  const dragMovedRef = useRef(false);
  const lastDragNotifyRef = useRef(0);
  const buildTokenRef = useRef(0);
  const framedRef = useRef(false);
  const [renderError, setRenderError] = useState<string | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;

  const frameBox = useCallback((box: THREE.Box3, radiusFactor = 1.35): void => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const radius = Math.max(size.length(), 0.35);
    const distance = Math.max(radius * radiusFactor * 1.6, 0.85);
    const direction = new THREE.Vector3(0.72, 0.62, 0.95).normalize();
    const camera = viewport.camera;
    camera.position.copy(center).addScaledVector(direction, distance);
    camera.near = Math.max(distance / 100, 0.01);
    camera.far = distance * 24;
    camera.updateProjectionMatrix();
    viewport.controls.target.copy(center);
    viewport.controls.update();
    viewport.invalidate();
  }, []);

  const resetView = useCallback((): void => {
    frameBox(boundsRef.current);
  }, [frameBox]);

  const focusSelection = useCallback((): void => {
    const selected = elementGroupsRef.current[propsRef.current.selectedElement];
    const element = propsRef.current.model.elements?.[propsRef.current.selectedElement];
    if (!selected || !element) {
      frameBox(boundsRef.current);
      return;
    }
    selected.updateWorldMatrix(true, false);
    const box = elementLocalBox(element);
    box.applyMatrix4(selected.matrixWorld);
    frameBox(box, 1.05);
  }, [frameBox]);

  useImperativeHandle(ref, () => ({ resetView, focusSelection }), [resetView, focusSelection]);

  const applySelection = useCallback((selectedElement: number, gizmo: boolean): void => {
    const viewport = viewportRef.current;
    const transform = transformRef.current;
    const proxy = proxyRef.current;
    if (!viewport || !transform || !proxy) return;
    const group = elementGroupsRef.current[selectedElement] ?? null;

    if (highlightRef.current) {
      highlightRef.current.removeFromParent();
      highlightRef.current.geometry.dispose();
      (highlightRef.current.material as THREE.Material).dispose();
      highlightRef.current = null;
    }

    if (group) {
      const element = propsRef.current.model.elements?.[selectedElement];
      if (element) {
        proxy.userData.elementIndex = selectedElement;
        const localBox = elementLocalBox(element);        const size = localBox.getSize(new THREE.Vector3());
        const centerLocal = localBox.getCenter(new THREE.Vector3());
        const centerWorld = centerLocal.clone().applyQuaternion(group.quaternion).add(group.position);
        proxy.position.copy(centerWorld);
        proxy.quaternion.identity();
        const edges = new THREE.EdgesGeometry(
          new THREE.BoxGeometry(
            Math.max(size.x, 1e-4),
            Math.max(size.y, 1e-4),
            Math.max(size.z, 1e-4),
          ),
        );
        const highlight = new THREE.LineSegments(
          edges,
          new THREE.LineBasicMaterial({ color: 0xffcc55, depthTest: false, transparent: true, opacity: 0.95 }),
        );
        highlight.position.copy(centerLocal);
        highlight.renderOrder = 10;
        group.add(highlight);
        highlightRef.current = highlight;
      }
    }

    transform.enabled = gizmo;
    const hasElement = Boolean(group && propsRef.current.model.elements?.[selectedElement]);
    if (gizmo && hasElement) {
      transform.attach(proxy);
      transform.getHelper().visible = true;
    } else {
      transform.detach();
      transform.getHelper().visible = false;
    }
    viewport.invalidate();
  }, []);

  // -- one-time scene setup --------------------------------------------------
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    framedRef.current = false;
    let viewport: ThreeViewport;
    try {
      viewport = createThreeViewport(host, { background: '#12151d' });
    } catch (err) {
      // Keep the form usable when WebGL is unavailable (remote desktop, etc.).
      setRenderError((err as Error).message || 'WebGL 初始化失败');
      return;
    }
    setRenderError(null);
    viewportRef.current = viewport;
    const { camera, controls, scene, renderer } = viewport;

    camera.near = 0.02;
    camera.far = 100;
    camera.position.set(1.9, 1.55, 2.2);
    controls.target.set(0.5, 0.5, 0.5);
    controls.minDistance = 0.35;
    controls.maxDistance = 14;
    controls.enableDamping = true;
    controls.dampingFactor = 0.14;
    controls.update();

    const grid = new THREE.GridHelper(1, 16, 0x3c465c, 0x242b39);
    grid.position.set(0.5, 0, 0.5);
    const gridMaterial = grid.material as THREE.Material;
    gridMaterial.transparent = true;
    gridMaterial.opacity = 0.85;
    scene.add(grid);
    const axes = new THREE.AxesHelper(0.7);
    scene.add(axes);
    const blockOutline = new THREE.Box3Helper(
      new THREE.Box3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(1, 1, 1)),
      0x2f3a4f,
    );
    scene.add(blockOutline);

    const container = new THREE.Group();
    container.name = 'model-container';
    scene.add(container);
    containerRef.current = container;

    const proxy = new THREE.Object3D();
    proxy.name = 'gizmo-proxy';
    scene.add(proxy);
    proxyRef.current = proxy;

    const transform = new TransformControls(camera, renderer.domElement);
    transform.setMode('translate');
    transform.size = 0.85;
    transform.space = 'world';
    // Snapping is applied to the model-unit delta in `emitDrag` (Math.round(v*16))
    // instead of TransformControls' own snap, which would jump when the gizmo
    // anchor is not aligned to the 1/16 grid.
    transform.translationSnap = null;
    transform.enabled = false;
    const helper = transform.getHelper();
    helper.visible = false;
    scene.add(helper);
    transformRef.current = transform;

    const emitDrag = (force: boolean): void => {
      const start = dragStartRef.current;
      const transformObject = transform.object;
      if (!start || !transformObject) return;
      const worldDelta = transformObject.position.clone().sub(start.proxyStart);
      // Element rotation happens around its origin, so convert the world drag
      // delta into the element's local (model) axes before applying it.
      const rotation = start.group.quaternion;
      const modelDelta = worldDelta.clone().applyQuaternion(rotation.clone().invert());
      const snap = propsRef.current.snap;
      const dx = snap ? Math.round(modelDelta.x * 16) : modelDelta.x * 16;
      const dy = snap ? Math.round(modelDelta.y * 16) : modelDelta.y * 16;
      const dz = snap ? Math.round(modelDelta.z * 16) : modelDelta.z * 16;
      const from: Vec3 = [
        roundModel(start.from[0] + dx),
        roundModel(start.from[1] + dy),
        roundModel(start.from[2] + dz),
      ];
      const to: Vec3 = [
        roundModel(start.to[0] + dx),
        roundModel(start.to[1] + dy),
        roundModel(start.to[2] + dz),
      ];
      // Move the rendered element live while the gizmo is dragged.
      const snappedWorld = new THREE.Vector3(dx / 16, dy / 16, dz / 16).applyQuaternion(rotation);
      start.group.position.copy(start.basePosition).add(snappedWorld);
      const now = performance.now();
      if (!force && now - lastDragNotifyRef.current < 60) return;
      lastDragNotifyRef.current = now;
      propsRef.current.onDragUpdate(start.index, from, to);
    };

    transform.addEventListener('dragging-changed', (event) => {
      const active = Boolean((event as { value?: unknown }).value);
      draggingRef.current = active;
      controls.enabled = !active;
      if (active) {
        const object = transform.object as THREE.Object3D | null;
        const index = typeof object?.userData.elementIndex === 'number' ? (object.userData.elementIndex as number) : -1;
        const element = index >= 0 ? propsRef.current.model.elements?.[index] : undefined;
        const group = elementGroupsRef.current[index];
        if (element && group && object) {
          dragStartRef.current = {
            index,
            from: [...element.from] as Vec3,
            to: [...element.to] as Vec3,
            proxyStart: object.position.clone(),
            group,
            basePosition: (group.userData.basePosition as THREE.Vector3 | undefined)?.clone() ?? new THREE.Vector3(),
          };
          propsRef.current.onDragStart(index);
        } else {
          dragStartRef.current = null;
        }
        dragMovedRef.current = false;
        viewport.setAnimationLoop(true);
      } else {
        const start = dragStartRef.current;
        if (start && dragMovedRef.current) emitDrag(true);
        dragStartRef.current = null;
        viewport.setAnimationLoop(false);
        if (start) propsRef.current.onDragEnd(dragMovedRef.current);
      }
    });

    transform.addEventListener('objectChange', () => {
      if (!draggingRef.current || !transform.object) return;
      dragMovedRef.current = true;
      emitDrag(false);
    });

    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let downX = 0;
    let downY = 0;
    let pressed = false;
    const onPointerDown = (event: PointerEvent): void => {
      if (event.button !== 0) return;
      pressed = true;
      downX = event.clientX;
      downY = event.clientY;
    };
    const onPointerUp = (event: PointerEvent): void => {
      if (!pressed) return;
      pressed = false;
      if (event.button !== 0) return;
      if (draggingRef.current || transform.axis) return;
      if (Math.hypot(event.clientX - downX, event.clientY - downY) > 5) return;
      const rect = renderer.domElement.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      pointer.set(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        -((event.clientY - rect.top) / rect.height) * 2 + 1,
      );
      raycaster.setFromCamera(pointer, camera);
      const hits = raycaster.intersectObjects(container.children, true);
      const hit = hits.find((entry) => typeof entry.object.userData.elementIndex === 'number');
      propsRef.current.onSelectElement(hit ? (hit.object.userData.elementIndex as number) : -1);
    };
    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointerup', onPointerUp);

    return () => {
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      transform.detach();
      transform.dispose();
      if (builtRef.current) {
        disposeGroup(builtRef.current.root);
        builtRef.current.root.removeFromParent();
        builtRef.current = null;
      }
      container.removeFromParent();
      proxy.removeFromParent();
      helper.removeFromParent();
      viewport.renderer.forceContextLoss();
      viewport.dispose();
      viewportRef.current = null;
      transformRef.current = null;
      containerRef.current = null;
      proxyRef.current = null;
      elementGroupsRef.current = [];
    };
  }, []);

  // Drop decoded texture cache when the document is reloaded.
  useEffect(() => {
    clearModelTextureCache();
  }, [props.textureEpoch]);

  // -- rebuild geometry from state ------------------------------------------
  useEffect(() => {
    const viewport = viewportRef.current;
    const container = containerRef.current;
    if (!viewport || !container) return;
    if (draggingRef.current) return;
    const token = ++buildTokenRef.current;
    const elements = props.elements;
    const textures = props.textures;
    void (async () => {
      const loaded = await preloadModelTextures({ elements }, textures);
      if (token !== buildTokenRef.current || !viewportRef.current) return;
      const transform = transformRef.current;
      transform?.detach();
      if (transform) transform.getHelper().visible = false;
      if (highlightRef.current) {
        highlightRef.current.removeFromParent();
        highlightRef.current.geometry.dispose();
        (highlightRef.current.material as THREE.Material).dispose();
        highlightRef.current = null;
      }
      if (builtRef.current) {
        disposeGroup(builtRef.current.root);
        builtRef.current.root.removeFromParent();
        builtRef.current = null;
      }
      const built = buildModelGroup(elements, textures, loaded);
      container.add(built.root);
      builtRef.current = built;
      boundsRef.current.copy(built.bounds);
      elementGroupsRef.current = built.elementGroups;
      applySelection(propsRef.current.selectedElement, propsRef.current.gizmo);
      if (!framedRef.current) {
        framedRef.current = true;
        frameBox(built.bounds);
      }
      viewport.invalidate();
    })();
    return () => {
      buildTokenRef.current += 1;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.model, props.elements, props.textures, props.selectedElement, props.gizmo, props.textureEpoch, props.rebuildNonce, applySelection, frameBox]);

  return (
    <div className="lh-model-viewport" ref={hostRef}>
      {renderError && <div className="lh-model-verror">3D 初始化失败：{renderError}（表单仍可编辑）</div>}
      <div className="lh-model-viewport-hint">
        {props.gizmo
          ? '拖动箭头平移选中元素 · 吸附 1/16 · 松手后写入撤销历史'
          : '点击元素选中 · 左键拖拽旋转视角 · 滚轮缩放'}
      </div>
      <div className="lh-model-viewport-actions">
        <button className="lh-btn sm ghost" onClick={() => resetView()} title="恢复到等轴测视角">
          重置视角
        </button>
        <button className="lh-btn sm ghost" onClick={() => focusSelection()} title="聚焦选中元素">
          聚焦选中
        </button>
      </div>
    </div>
  );
});
