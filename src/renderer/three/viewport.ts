import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

export interface ThreeViewport {
  host: HTMLElement;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  renderer: THREE.WebGLRenderer;
  controls: OrbitControls;
  /** Schedules a render on the next frame. */
  invalidate(): void;
  /** Re-renders continuously (used while gizmos are dragged). */
  setAnimationLoop(enabled: boolean): void;
  resize(): void;
  dispose(): void;
}

/**
 * Minimal three.js viewport with OrbitControls, DPR-aware sizing and on-demand
 * rendering. Shared by the block preview (M6) and model editor (M7).
 */
export function createThreeViewport(host: HTMLElement, options: { background?: string } = {}): ThreeViewport {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(options.background ?? '#151821');

  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 500);
  camera.position.set(28, 24, 32);
  camera.lookAt(8, 8, 8);

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(host.clientWidth || 320, host.clientHeight || 240);
  renderer.shadowMap.enabled = false;
  host.appendChild(renderer.domElement);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(8, 8, 8);
  controls.enableDamping = true;
  controls.dampingFactor = 0.12;
  controls.minDistance = 6;
  controls.maxDistance = 160;
  controls.update();

  const hemi = new THREE.HemisphereLight(0xffffff, 0x3a4050, 1.15);
  scene.add(hemi);
  const dir = new THREE.DirectionalLight(0xffffff, 1.4);
  dir.position.set(30, 60, 20);
  scene.add(dir);
  const fill = new THREE.DirectionalLight(0xffffff, 0.35);
  fill.position.set(-40, 20, -30);
  scene.add(fill);

  let frameHandle = 0;
  let loopHandle = 0;

  const render = (): void => {
    frameHandle = 0;
    controls.update();
    renderer.render(scene, camera);
  };

  const invalidate = (): void => {
    if (!frameHandle && !loopHandle) frameHandle = requestAnimationFrame(render);
  };

  const setAnimationLoop = (enabled: boolean): void => {
    if (enabled) {
      if (!loopHandle) {
        const tick = (): void => {
          renderer.render(scene, camera);
          loopHandle = requestAnimationFrame(tick);
        };
        loopHandle = requestAnimationFrame(tick);
      }
    } else if (loopHandle) {
      cancelAnimationFrame(loopHandle);
      loopHandle = 0;
      invalidate();
    }
  };

  controls.addEventListener('change', invalidate);

  const resize = (): void => {
    const width = host.clientWidth || 1;
    const height = host.clientHeight || 1;
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    renderer.setSize(width, height, false);
    invalidate();
  };

  const observer = new ResizeObserver(resize);
  observer.observe(host);

  const dispose = (): void => {
    observer.disconnect();
    controls.dispose();
    renderer.dispose();
    renderer.domElement.remove();
    if (frameHandle) cancelAnimationFrame(frameHandle);
    if (loopHandle) cancelAnimationFrame(loopHandle);
    scene.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (mesh.geometry) mesh.geometry.dispose();
      const material = mesh.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(material)) material.forEach((m) => m.dispose());
      else if (material) material.dispose();
    });
  };

  invalidate();

  return { host, scene, camera, renderer, controls, invalidate, setAnimationLoop, resize, dispose };
}

/** A 2×2×2-ish guide grid in Minecraft model space (0–16). */
export function addModelGrid(scene: THREE.Scene, size = 16): THREE.GridHelper {
  const grid = new THREE.GridHelper(size, size, 0x394154, 0x262c3b);
  grid.position.set(size / 2, 0, size / 2);
  scene.add(grid);
  return grid;
}

export function disposeObject(object: THREE.Object3D): void {
  object.traverse((child) => {
    const mesh = child as THREE.Mesh;
    if (mesh.geometry) mesh.geometry.dispose();
    const material = mesh.material as THREE.Material | THREE.Material[] | undefined;
    if (Array.isArray(material)) material.forEach((m) => m.dispose());
    else if (material) material.dispose();
  });
  object.removeFromParent();
}
