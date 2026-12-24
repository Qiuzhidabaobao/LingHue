// three.js viewport for the block model editor (M1 workspace).
//
// A stable renderer/TransformControls instance is created once; model geometry is
// rebuilt from React state without recreating the renderer. Dragging mutates the
// element group + a gizmo proxy only, so React does not re-render the scene until
// the drag is committed (one undo entry). The gizmo mode follows `tool`:
//   move   → translate (1 model unit = 1/16 block steps when vertex snap is on)
//   rotate → rotate    (22.5° steps, committed as Minecraft's axis + angle)
//   resize → scale     (element *size* steps; ALT = centre-symmetric)
//   pivot  → click raycast writes the element's rotation origin
//
// Step size (move / resize / pivot) is shared: with vertex snap on the default
// step is one model unit and holding SHIFT switches to a 0.1-unit fine step;
// with vertex snap off the transform is completely free (advanced option).

import { editorViews } from '../../editorViews';
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import * as THREE from 'three';
import { TransformControls, TransformControlsGizmo } from 'three/examples/jsm/controls/TransformControls.js';
import type { ElementRotation, FaceName, JavaModel, ModelElement, Vec3 } from '@shared/model/modelFormat';
import { FACE_NAMES } from '@shared/model/modelFormat';
import { createThreeViewport, type ThreeViewport } from '../../../three/viewport';
import { resizeAnchor, scaleCorner } from '../resize';
import { watchModelAnimations } from '../modelAnimation';
import {
  type BuiltModel,
  buildModelGroup,
  clearModelTextureCache,
  disposeGroup,
  elementLocalBox,
  preloadModelTextures,
} from '../sceneBuilder';

export type ModelTool = 'move' | 'rotate' | 'resize' | 'pivot';

type AxisName = 'x' | 'y' | 'z';

class ModelTransformControls extends TransformControls {
  // Set by Three at pointerDown before dragging-changed, missing from its typings.
  declare readonly pointStart: THREE.Vector3;
  private readonly scaleHandles = this.getHelper().children
    .find(child => child instanceof TransformControlsGizmo)?.gizmo.scale;

  override pointerHover(pointer: PointerEvent | null): void {
    super.pointerHover(pointer);
    if (this.mode !== 'scale' || !this.object || this.dragging || !this.scaleHandles) return;
    // The generous invisible pickers can overlap a different axis at an angle.
    // Prefer a direct hit, retaining the default hit area around each handle.
    const hit = this.getRaycaster().intersectObject(this.scaleHandles).find(item => item.object.visible);
    const axis = hit?.object.name;
    if (axis === 'X' || axis === 'Y' || axis === 'Z') this.axis = axis;
  }
}

/** One block = 16 model units. */
const MODEL_UNITS = 16;
/** Default step with vertex snap on: one model unit (1/16 block). */
const SNAP_STEP = 1;
/** SHIFT fine step: 0.1 model unit (1/160 block). */
const FINE_STEP = 0.1;

export interface ModelViewportHandle {
  resetView(): void;
  focusSelection(): void;
}

export interface ModelViewportProps {
  projectFile?: string | null;
  modelPath?: string | null;
  model: JavaModel;
  /** Geometry to display: own elements, or the inherited parent preview. */
  elements: ModelElement[];
  /** Texture slots of the full parent chain (child overrides parent). */
  textures: Record<string, string>;
  selectedElement: number;
  tool: ModelTool;
  /**
   * When on, move/resize/pivot use whole model units (1/16 block) by default
   * and 0.1-unit fine steps while SHIFT is held; when off they are free.
   */
  vertexSnap: boolean;
  /** Element indices hidden by the right sidebar's eye toggles. */
  hiddenElements: number[];
  textureEpoch: number;
  rebuildNonce: number;
  onSelectElement(index: number): void;
  /** Clicking a face in the 3D view also selects that face. */
  onSelectFace(face: FaceName, multi?: boolean): void;
  onDragStart(index: number): void;
  onDragUpdate(index: number, from: Vec3, to: Vec3): void;
  onDragEnd(commit: boolean): void;
  /** Rotation drag finished: a complete `element.rotation` to write. */
  onRotationCommit(index: number, rotation: ElementRotation): void;
  /** Scale drag finished: the new element bounds to write. */
  onResizeCommit(index: number, from: Vec3, to: Vec3): void;
  /** Pivot tool clicked a model surface: snapped rotation origin (model units, -16..32). */
  onPivotSet(index: number, origin: Vec3): void;
}

interface DragState {
  index: number;
  tool: ModelTool;
  group: THREE.Group;
  element: ModelElement;
  from: Vec3;
  to: Vec3;
  basePosition: THREE.Vector3;
  baseQuaternion: THREE.Quaternion;
  pivot: THREE.Vector3;
  proxyStartPosition: THREE.Vector3;
  proxyStartQuaternion: THREE.Quaternion;
  proxyStartScale: THREE.Vector3;
  anchor: Vec3;
  center: Vec3;
  baseSize: THREE.Vector3;
}

function roundModel(value: number): number {
  const rounded = Math.round(value * 1000) / 1000;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function roundVec(value: Vec3): Vec3 {
  return [roundModel(value[0]), roundModel(value[1]), roundModel(value[2])];
}

/** Nudge step in model units: SHIFT gives the 0.1 fine step, otherwise 1. */
function stepUnits(fine: boolean): number {
  return fine ? FINE_STEP : SNAP_STEP;
}

/** Snaps a model-unit value onto a `step`-spaced grid, cleaned of float noise. */
function quantizeToStep(value: number, step: number): number {
  return roundModel(Math.round(value / step) * step);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function vecToArray(value: THREE.Vector3, scale = 1): Vec3 {
  return [roundModel(value.x * scale), roundModel(value.y * scale), roundModel(value.z * scale)];
}

/**
 * Converts a quaternion to Minecraft's single-axis rotation. The dominant axis
 * wins, the angle is snapped to 22.5° and clamped to the valid -45°–45° range
 * (vanilla rejects anything else). A quaternion that cancels out returns angle 0.
 */
function quaternionToAxisAngle(quaternion: THREE.Quaternion): { axis: AxisName; angle: number } {
  const vector = new THREE.Vector3(quaternion.x, quaternion.y, quaternion.z);
  let w = quaternion.w;
  if (w < 0) {
    vector.multiplyScalar(-1);
    w = -w;
  }
  const length = vector.length();
  if (length < 1e-8) return { axis: 'y', angle: 0 };
  let axis: AxisName = 'x';
  let magnitude = Math.abs(vector.x);
  if (Math.abs(vector.y) > magnitude) {
    axis = 'y';
    magnitude = Math.abs(vector.y);
  }
  if (Math.abs(vector.z) > magnitude) {
    axis = 'z';
    magnitude = Math.abs(vector.z);
  }
  let angle = (2 * Math.atan2(length, w) * 180) / Math.PI;
  if (angle > 180) angle -= 360;
  if (vector[axis] < 0) angle = -angle;
  angle = Math.round(angle / 22.5) * 22.5;
  angle = clamp(angle, -45, 45);
  return { axis, angle: Object.is(angle, -0) ? 0 : angle };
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
  const pivotMarkerRef = useRef<THREE.Group | null>(null);
  const draggingRef = useRef(false);
  const dragStateRef = useRef<DragState | null>(null);
  const dragMovedRef = useRef(false);
  const lastDragNotifyRef = useRef(0);
  const altRef = useRef(false);
  const shiftRef = useRef(false);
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

  /**
   * Applies the current tool/selection to the gizmo, highlight and pivot marker.
   * Also refreshes element-group visibility from `hiddenElements`.
   */
  const applySelection = useCallback((selectedElement: number, tool: ModelTool): void => {
    const viewport = viewportRef.current;
    const transform = transformRef.current;
    const proxy = proxyRef.current;
    if (!viewport || !transform || !proxy) return;

    const hidden = propsRef.current.hiddenElements;
    elementGroupsRef.current.forEach((group, index) => {
      group.visible = !hidden.includes(index);
    });

    const group = elementGroupsRef.current[selectedElement] ?? null;
    const element = propsRef.current.model.elements?.[selectedElement];
    const visible = Boolean(group && element && !hidden.includes(selectedElement));

    if (highlightRef.current) {
      highlightRef.current.removeFromParent();
      highlightRef.current.geometry.dispose();
      (highlightRef.current.material as THREE.Material).dispose();
      highlightRef.current = null;
    }

    if (group && element && visible) {
      group.updateWorldMatrix(true, false);
      proxy.userData.elementIndex = selectedElement;
      const localBox = elementLocalBox(element);
      const size = localBox.getSize(new THREE.Vector3());
      const centerLocal = localBox.getCenter(new THREE.Vector3());
      const centerWorld = group.localToWorld(centerLocal.clone());
      const pivotWorld = element.rotation
        ? new THREE.Vector3(
            element.rotation.origin[0] / MODEL_UNITS,
            element.rotation.origin[1] / MODEL_UNITS,
            element.rotation.origin[2] / MODEL_UNITS,
          )
        : centerWorld.clone();

      if (tool === 'rotate') {
        // Rotate around the file's rotation origin; compose the gizmo delta on
        // top of the element's existing rotation so repeated drags accumulate.
        proxy.position.copy(pivotWorld);
        proxy.quaternion.copy(group.quaternion);
      } else {
        proxy.position.copy(centerWorld);
        if (tool === 'resize') proxy.quaternion.copy(group.quaternion);
        else proxy.quaternion.identity();
      }
      proxy.scale.set(1, 1, 1);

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

    transform.setMode(tool === 'resize' ? 'scale' : tool === 'rotate' ? 'rotate' : 'translate');
    transform.space = tool === 'resize' ? 'local' : 'world';
    const gizmoActive = visible && tool !== 'pivot';
    transform.enabled = gizmoActive;
    if (gizmoActive) {
      transform.attach(proxy);
      transform.getHelper().visible = true;
    } else {
      transform.detach();
      transform.getHelper().visible = false;
    }

    const marker = pivotMarkerRef.current;
    if (marker) {
      const origin = element?.rotation?.origin;
      if (tool === 'pivot' && origin) {
        marker.position.set(origin[0] / MODEL_UNITS, origin[1] / MODEL_UNITS, origin[2] / MODEL_UNITS);
        marker.visible = true;
      } else {
        marker.visible = false;
      }
    }

    viewport.invalidate();
  }, []);
  const applySelectionRef = useRef(applySelection);
  applySelectionRef.current = applySelection;

  // -- one-time scene setup --------------------------------------------------
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    framedRef.current = false;
    let viewport: ThreeViewport;
    try {
      viewport = createThreeViewport(host, { background: '#07131d' });
    } catch (err) {
      // Keep the rest of the workspace usable when WebGL is unavailable.
      setRenderError((err as Error).message || 'WebGL 初始化失败');
      return;
    }
    setRenderError(null);
    viewportRef.current = viewport;
    const { camera, controls, scene, renderer } = viewport;

    camera.near = 0.02;
    camera.far = 100;
    // 略后移，初始视角能同时看到中心方块本体与外围 3×3 网格。
    camera.position.set(2.8, 2.15, 3.1);
    controls.target.set(0.5, 0.5, 0.5);
    controls.minDistance = 0.35;
    controls.maxDistance = 14;
    controls.enableDamping = true;
    controls.dampingFactor = 0.14;
    controls.update();
    const { projectFile, modelPath } = propsRef.current;
    const rememberCamera = () => {
      if (!framedRef.current || !projectFile || !modelPath) return;
      editorViews.set(projectFile, modelPath, { camera: {
        position: camera.position.toArray(), target: controls.target.toArray(),
      } });
    };
    controls.addEventListener('change', rememberCamera);

    // 3×3 blocks of model space, centered on the block body (0.5, 0, 0.5):
    // -1..2 in world units, with 0..1 being the block body.
    const grid = new THREE.GridHelper(3, 48, 0x2c3940, 0x17262f);
    grid.position.set(0.5, 0, 0.5);
    const gridMaterial = grid.material as THREE.Material;
    gridMaterial.transparent = true;
    gridMaterial.opacity = 0.85;
    scene.add(grid);
    const axes = new THREE.AxesHelper(0.7);
    scene.add(axes);
    const blockOutline = new THREE.Box3Helper(
      new THREE.Box3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(1, 1, 1)),
      0x2c3940,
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

    // Pivot marker (only shown while the pivot tool is active and the selected
    // element already has a rotation origin).
    const marker = new THREE.Group();
    marker.name = 'pivot-marker';
    const markerMaterial = new THREE.LineBasicMaterial({
      color: 0xe2b455,
      depthTest: false,
      transparent: true,
      opacity: 0.95,
    });
    const markerPoints: THREE.Vector3[] = [
      new THREE.Vector3(-0.09, 0, 0),
      new THREE.Vector3(0.09, 0, 0),
      new THREE.Vector3(0, -0.09, 0),
      new THREE.Vector3(0, 0.09, 0),
      new THREE.Vector3(0, 0, -0.09),
      new THREE.Vector3(0, 0, 0.09),
    ];
    const cross = new THREE.LineSegments(
      new THREE.BufferGeometry().setFromPoints(markerPoints),
      markerMaterial,
    );
    cross.renderOrder = 20;
    marker.add(cross);
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.045, 0.062, 24),
      new THREE.MeshBasicMaterial({
        color: 0xe2b455,
        depthTest: false,
        transparent: true,
        opacity: 0.9,
        side: THREE.DoubleSide,
      }),
    );
    ring.rotation.x = -Math.PI / 2;
    ring.renderOrder = 20;
    marker.add(ring);
    marker.visible = false;
    scene.add(marker);
    pivotMarkerRef.current = marker;

    const transform = new ModelTransformControls(camera, renderer.domElement);
    transform.addEventListener('axis-changed', viewport.invalidate);
    transform.setMode('translate');
    transform.size = 0.85;
    transform.space = 'world';
    // Translate snapping is applied to the model-unit delta in emitTranslate()
    // instead of TransformControls' own snap, which would jump when the gizmo
    // anchor is not aligned to the 1/16 grid.
    transform.translationSnap = null;
    // Minecraft rotations must be multiples of 22.5°.
    transform.rotationSnap = Math.PI / 8;
    transform.enabled = false;
    const helper = transform.getHelper();
    helper.visible = false;
    scene.add(helper);
    transformRef.current = transform;

    const tempVector = new THREE.Vector3();
    const tempQuaternion = new THREE.Quaternion();

    const emitTranslate = (state: DragState, force: boolean): void => {
      const object = transform.object as THREE.Object3D | null;
      if (!object) return;
      const worldDelta = object.position.clone().sub(state.proxyStartPosition);
      // Element geometry is rotated around its origin, so convert the world
      // drag delta into the element's local (model) axes before writing from/to.
      const modelDelta = worldDelta.clone().applyQuaternion(tempQuaternion.copy(state.baseQuaternion).invert());
      // Moving snaps to whole model units by default; SHIFT switches to the
      // 0.1-unit fine grid. The vertex-snap toggle disables snapping entirely.
      const snap = propsRef.current.vertexSnap;
      const step = stepUnits(shiftRef.current);
      const dx = snap ? quantizeToStep(modelDelta.x * MODEL_UNITS, step) : modelDelta.x * MODEL_UNITS;
      const dy = snap ? quantizeToStep(modelDelta.y * MODEL_UNITS, step) : modelDelta.y * MODEL_UNITS;
      const dz = snap ? quantizeToStep(modelDelta.z * MODEL_UNITS, step) : modelDelta.z * MODEL_UNITS;
      const from: Vec3 = [
        roundModel(state.from[0] + dx),
        roundModel(state.from[1] + dy),
        roundModel(state.from[2] + dz),
      ];
      const to: Vec3 = [
        roundModel(state.to[0] + dx),
        roundModel(state.to[1] + dy),
        roundModel(state.to[2] + dz),
      ];
      // Move the rendered element live while the gizmo is dragged.
      const snappedWorld = new THREE.Vector3(dx / MODEL_UNITS, dy / MODEL_UNITS, dz / MODEL_UNITS)
        .applyQuaternion(state.baseQuaternion);
      state.group.position.copy(state.basePosition).add(snappedWorld);
      viewport.invalidate();
      const now = performance.now();
      if (!force && now - lastDragNotifyRef.current < 60) return;
      lastDragNotifyRef.current = now;
      propsRef.current.onDragUpdate(state.index, from, to);
    };

    const scaleFactors = (state: DragState): THREE.Vector3 => {
      const object = transform.object as THREE.Object3D | null;
      if (!object) return new THREE.Vector3(1, 1, 1);
      const factors = new THREE.Vector3(
        Math.max(0.02, object.scale.x / state.proxyStartScale.x),
        Math.max(0.02, object.scale.y / state.proxyStartScale.y),
        Math.max(0.02, object.scale.z / state.proxyStartScale.z),
      );
      // Quantise the resulting element *size* (not the raw factor) so the
      // written from/to bounds land on the grid: 1 unit by default, 0.1 with
      // SHIFT, and no quantisation at all when vertex snap is off.
      if (propsRef.current.vertexSnap) {
        const values = [factors.x, factors.y, factors.z] as const;
        const sizes = [state.baseSize.x, state.baseSize.y, state.baseSize.z] as const;
        const step = stepUnits(shiftRef.current);
        for (let axis = 0; axis < 3; axis += 1) {
          const base = sizes[axis];
          if (Math.abs(values[axis] - 1) < 1e-4 || base < 1e-6) continue;
          const quantised = Math.max(step, quantizeToStep(base * values[axis], step));
          if (axis === 0) factors.x = quantised / base;
          else if (axis === 1) factors.y = quantised / base;
          else factors.z = quantised / base;
        }
      }
      return factors;
    };

    const emitScale = (state: DragState): void => {
      const factors = scaleFactors(state);
      const anchorModel = altRef.current ? state.center : state.anchor;
      const origin = state.element.rotation?.origin ?? ([0, 0, 0] as Vec3);
      const anchorLocal = new THREE.Vector3(
        (anchorModel[0] - origin[0]) / MODEL_UNITS,
        (anchorModel[1] - origin[1]) / MODEL_UNITS,
        (anchorModel[2] - origin[2]) / MODEL_UNITS,
      );
      const anchorWorld = state.basePosition
        .clone()
        .add(anchorLocal.clone().applyQuaternion(state.baseQuaternion));
      const scaledLocal = anchorLocal
        .clone()
        .multiply(factors)
        .applyQuaternion(state.baseQuaternion);
      state.group.scale.copy(factors);
      state.group.position.copy(anchorWorld).sub(scaledLocal);
      viewport.invalidate();
    };

    const emitRotate = (state: DragState): void => {
      const object = transform.object as THREE.Object3D | null;
      if (!object) return;
      const finalQuaternion = object.quaternion.clone();
      const delta = finalQuaternion.clone().multiply(tempQuaternion.copy(state.baseQuaternion).invert());
      state.group.quaternion.copy(finalQuaternion);
      // Keep the pivot point fixed while the element rotates around it.
      state.group.position
        .copy(state.pivot)
        .sub(tempVector.copy(state.pivot).sub(state.basePosition).applyQuaternion(delta));
      viewport.invalidate();
    };

    const commitRotate = (state: DragState): void => {
      const object = transform.object as THREE.Object3D | null;
      if (!object) return;
      const { axis, angle } = quaternionToAxisAngle(object.quaternion);
      const previous = state.element.rotation;
      const origin = previous ? ([...previous.origin] as Vec3) : roundVec(state.center);
      if (previous && previous.axis === axis && Math.abs(previous.angle - angle) < 1e-6) return;
      const rotation: ElementRotation = previous
        ? { ...previous, origin, axis, angle }
        : { origin, axis, angle };
      propsRef.current.onRotationCommit(state.index, rotation);
    };

    const commitScale = (state: DragState): void => {
      const factors = scaleFactors(state);
      if (
        Math.abs(factors.x - 1) < 1e-5 &&
        Math.abs(factors.y - 1) < 1e-5 &&
        Math.abs(factors.z - 1) < 1e-5
      ) {
        return;
      }
      const anchor = altRef.current ? state.center : state.anchor;
      const from = scaleCorner(state.from, anchor, factors);
      const to = scaleCorner(state.to, anchor, factors);
      propsRef.current.onResizeCommit(state.index, from, to);
    };

    const updateModifiers = (event: KeyboardEvent): void => {
      // KeyboardEvent.shiftKey/altKey is authoritative, so pressing or
      // releasing either modifier mid-drag re-applies the new step at once.
      altRef.current = event.altKey;
      shiftRef.current = event.shiftKey;
      const state = dragStateRef.current;
      if (!draggingRef.current || !state) return;
      if (state.tool === 'resize') emitScale(state);
      else if (state.tool === 'move') emitTranslate(state, true);
    };
    const onKeyDown = (event: KeyboardEvent): void => updateModifiers(event);
    const onKeyUp = (event: KeyboardEvent): void => updateModifiers(event);
    const onWindowBlur = (): void => {
      altRef.current = false;
      shiftRef.current = false;
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('blur', onWindowBlur);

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
          const from = [...element.from] as Vec3;
          const to = [...element.to] as Vec3;
          const center: Vec3 = [
            (from[0] + to[0]) / 2,
            (from[1] + to[1]) / 2,
            (from[2] + to[2]) / 2,
          ];
          dragStateRef.current = {
            index,
            tool: propsRef.current.tool,
            group,
            element,
            from,
            to,
            basePosition: group.position.clone(),
            baseQuaternion: group.quaternion.clone(),
            pivot: object.position.clone(),
            proxyStartPosition: object.position.clone(),
            proxyStartQuaternion: object.quaternion.clone(),
            proxyStartScale: object.scale.clone(),
            anchor: resizeAnchor(from, to, transform.axis, transform.pointStart, group.quaternion),
            center,
            baseSize: new THREE.Vector3(
              Math.max(1e-6, Math.abs(to[0] - from[0])),
              Math.max(1e-6, Math.abs(to[1] - from[1])),
              Math.max(1e-6, Math.abs(to[2] - from[2])),
            ),
          };
          propsRef.current.onDragStart(index);
        } else {
          dragStateRef.current = null;
        }
        dragMovedRef.current = false;
        lastDragNotifyRef.current = 0;
        viewport.setAnimationLoop(true);
      } else {
        const state = dragStateRef.current;
        const moved = dragMovedRef.current;
        if (state && moved) {
          if (state.tool === 'move') emitTranslate(state, true);
          else if (state.tool === 'rotate') commitRotate(state);
          else if (state.tool === 'resize') commitScale(state);
        }
        dragStateRef.current = null;
        viewport.setAnimationLoop(false);
        propsRef.current.onDragEnd(Boolean(state && moved && state.tool === 'move'));
      }
    });

    transform.addEventListener('objectChange', () => {
      const state = dragStateRef.current;
      if (!draggingRef.current || !state) return;
      dragMovedRef.current = true;
      if (state.tool === 'move') emitTranslate(state, false);
      else if (state.tool === 'resize') emitScale(state);
      else if (state.tool === 'rotate') emitRotate(state);
    });

    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let downX = 0;
    let downY = 0;
    let pressed = false;

    const findHit = (
      clientX: number,
      clientY: number,
    ): { index: number; face: FaceName | null; point: THREE.Vector3 } | null => {
      const rect = renderer.domElement.getBoundingClientRect();
      if (!rect.width || !rect.height) return null;
      pointer.set(
        ((clientX - rect.left) / rect.width) * 2 - 1,
        -((clientY - rect.top) / rect.height) * 2 + 1,
      );
      raycaster.setFromCamera(pointer, camera);
      const hidden = propsRef.current.hiddenElements;
      const hits = raycaster.intersectObjects(container.children, true);
      for (const entry of hits) {
        const index = entry.object.userData.elementIndex;
        if (typeof index !== 'number' || hidden.includes(index)) continue;
        const rawFace = entry.object.userData.face;
        const face =
          typeof rawFace === 'string' && FACE_NAMES.includes(rawFace as FaceName)
            ? (rawFace as FaceName)
            : null;
        return { index, face, point: entry.point.clone() };
      }
      return null;
    };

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
      const hit = findHit(event.clientX, event.clientY);
      const current = propsRef.current.selectedElement;
      if (propsRef.current.tool === 'pivot') {
        if (!hit) {
          propsRef.current.onSelectElement(-1);
          return;
        }
        if (hit.index !== current) {
          propsRef.current.onSelectElement(hit.index);
          if (hit.face) propsRef.current.onSelectFace(hit.face);
          return;
        }
        if (hit.face) propsRef.current.onSelectFace(hit.face);
        const point = hit.point.clone().multiplyScalar(MODEL_UNITS);
        // Pivot uses the same grid as move/resize: whole model units by
        // default, 0.1-unit fine steps with SHIFT, and the raw hit point when
        // vertex snap is switched off.
        const step = stepUnits(event.shiftKey);
        const snap = propsRef.current.vertexSnap;
        const snapAxis = (value: number): number =>
          clamp(
            snap ? quantizeToStep(value, step) : roundModel(value),
            -MODEL_UNITS,
            MODEL_UNITS * 2,
          );
        const origin: Vec3 = [snapAxis(point.x), snapAxis(point.y), snapAxis(point.z)];
        propsRef.current.onPivotSet(hit.index, origin);
        return;
      }
      if (hit) {
        propsRef.current.onSelectElement(hit.index);
        if (hit.face) propsRef.current.onSelectFace(hit.face,
          hit.index === current && (event.ctrlKey || event.metaKey || event.shiftKey));
      } else {
        propsRef.current.onSelectElement(-1);
      }
    };
    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointerup', onPointerUp);

    return () => {
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('blur', onWindowBlur);
      controls.removeEventListener('change', rememberCamera);
      transform.detach();
      transform.dispose();
      if (builtRef.current) {
        disposeGroup(builtRef.current.root);
        builtRef.current.root.removeFromParent();
        builtRef.current = null;
      }
      marker.traverse((object) => {
        const mesh = object as THREE.Mesh;
        mesh.geometry?.dispose();
        const material = mesh.material as THREE.Material | THREE.Material[] | undefined;
        if (Array.isArray(material)) material.forEach((item) => item.dispose());
        else material?.dispose();
      });
      marker.removeFromParent();
      container.removeFromParent();
      proxy.removeFromParent();
      helper.removeFromParent();
      viewport.renderer.forceContextLoss();
      viewport.dispose();
      viewportRef.current = null;
      transformRef.current = null;
      containerRef.current = null;
      proxyRef.current = null;
      pivotMarkerRef.current = null;
      highlightRef.current = null;
      elementGroupsRef.current = [];
    };
  }, []);

  // Drop decoded texture cache when the document is reloaded.
  useEffect(() => clearModelTextureCache, [props.textureEpoch]);

  // -- tool / selection / visibility -> gizmo --------------------------------
  useEffect(() => {
    applySelectionRef.current(props.selectedElement, props.tool);
  }, [props.selectedElement, props.tool, props.hiddenElements]);

  // -- rebuild geometry from state ------------------------------------------
  useEffect(() => {
    const viewport = viewportRef.current;
    const container = containerRef.current;
    if (!viewport || !container) return;
    if (draggingRef.current) return;
    const token = ++buildTokenRef.current;
    let stopAnimation: (() => void) | undefined;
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
      stopAnimation = watchModelAnimations(loaded.values(), viewport.invalidate);
      container.add(built.root);
      builtRef.current = built;
      boundsRef.current.copy(built.bounds);
      elementGroupsRef.current = built.elementGroups;
      applySelectionRef.current(propsRef.current.selectedElement, propsRef.current.tool);
      if (!framedRef.current && elements.length) {
        const { projectFile, modelPath } = propsRef.current;
        const camera = modelPath && editorViews.get(projectFile, modelPath).camera;
        if (camera) {
          viewport.camera.position.fromArray(camera.position);
          viewport.controls.target.fromArray(camera.target);
          viewport.controls.update();
        } else {
          frameBox(built.bounds);
        }
        framedRef.current = true;
      }
      viewport.invalidate();
    })();
    return () => {
      stopAnimation?.();
      buildTokenRef.current += 1;
    };
    // Selection/tool changes are handled by the effect above; a full rebuild is
    // only needed for document, texture or explicit rebuild changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.model, props.elements, props.textures, props.textureEpoch, props.rebuildNonce, frameBox]);

  return (
    <div className={`lh-model-viewport${props.tool === 'pivot' ? ' is-pivot' : ''}`} ref={hostRef}>
      {renderError && <div className="lh-model-verror">3D 初始化失败：{renderError}</div>}
    </div>
  );
});
