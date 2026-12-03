import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { errorMessage } from '../../api';
import { notify } from '../../store/uiStore';
import { createThreeViewport } from '../../three/viewport';
import type { ThreeViewport } from '../../three/viewport';
import type { BlockModeProps, LightingMode } from './previewTypes';

const CAMERA_POSITION = new THREE.Vector3(1.7, 2.4, 1.7);

const LIGHTING_OPTIONS: Array<{ value: LightingMode; label: string }> = [
  { value: 'bright', label: '明亮' },
  { value: 'dim', label: '昏暗' },
  { value: 'unlit', label: '无光照' },
];

function applyLightIntensity(lights: THREE.Light[], mode: LightingMode): void {
  const hemisphere = lights.find(
    (light): light is THREE.HemisphereLight => (light as THREE.HemisphereLight).isHemisphereLight,
  );
  const directionals = lights.filter(
    (light): light is THREE.DirectionalLight => (light as THREE.DirectionalLight).isDirectionalLight,
  );
  const [key, fill] = directionals;
  if (hemisphere) hemisphere.intensity = mode === 'bright' ? 1.15 : mode === 'dim' ? 0.3 : 0;
  if (key) key.intensity = mode === 'bright' ? 1.35 : mode === 'dim' ? 0.45 : 0;
  if (fill) fill.intensity = mode === 'bright' ? 0.35 : mode === 'dim' ? 0.1 : 0;
}

/**
 * Simple 3D block preview (§4.6, first three.js integration): the texture is
 * mapped onto a 1×1×1 BoxGeometry with nearest filtering and sRGB colour space.
 * The renderer is created once and the material is swapped when the texture
 * changes; everything is disposed on unmount (incl. CanvasTexture).
 */
export function BlockMode({ texture, path }: BlockModeProps): React.ReactElement {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewportRef = useRef<ThreeViewport | null>(null);
  const meshRef = useRef<THREE.Mesh | null>(null);
  const textureRef = useRef<THREE.CanvasTexture | null>(null);
  const gridRef = useRef<THREE.GridHelper | null>(null);
  const axesRef = useRef<THREE.AxesHelper | null>(null);
  const lightsRef = useRef<THREE.Light[]>([]);

  const [lighting, setLighting] = useState<LightingMode>('bright');
  const [showGrid, setShowGrid] = useState(true);
  const [showAxes, setShowAxes] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    let viewport: ThreeViewport;
    try {
      viewport = createThreeViewport(host, { background: '#10141c' });
    } catch (err) {
      const message = errorMessage(err);
      setError(message);
      notify('error', '3D 预览初始化失败', message);
      return;
    }

    viewportRef.current = viewport;
    viewport.renderer.outputColorSpace = THREE.SRGBColorSpace;
    viewport.renderer.toneMapping = THREE.NoToneMapping;
    viewport.camera.fov = 45;
    viewport.camera.position.copy(CAMERA_POSITION);
    viewport.camera.updateProjectionMatrix();
    viewport.controls.target.set(0, 0, 0);
    viewport.controls.enableDamping = false;
    viewport.controls.minDistance = 1.5;
    viewport.controls.maxDistance = 12;
    viewport.controls.update();

    lightsRef.current = viewport.scene.children.filter((child) =>
      (child as THREE.Light).isLight,
    ) as THREE.Light[];

    const geometry = new THREE.BoxGeometry(1, 1, 1);
    const material = new THREE.MeshLambertMaterial({ color: 0xffffff, alphaTest: 0.5 });
    const mesh = new THREE.Mesh(geometry, material);
    viewport.scene.add(mesh);
    meshRef.current = mesh;

    const grid = new THREE.GridHelper(4, 8, 0x394154, 0x262c3b);
    grid.position.y = -0.5001;
    viewport.scene.add(grid);
    gridRef.current = grid;

    const axes = new THREE.AxesHelper(1.6);
    axes.position.y = -0.5;
    axes.visible = false;
    viewport.scene.add(axes);
    axesRef.current = axes;

    applyLightIntensity(lightsRef.current, 'bright');
    viewport.resize();
    viewport.invalidate();

    return () => {
      textureRef.current?.dispose();
      textureRef.current = null;
      meshRef.current = null;
      gridRef.current = null;
      axesRef.current = null;
      lightsRef.current = [];
      viewport.dispose();
      viewportRef.current = null;
    };
  }, []);

  // Swap the texture on the existing material/renderer instead of rebuilding
  // the WebGL context when the active file changes.
  useEffect(() => {
    const viewport = viewportRef.current;
    const mesh = meshRef.current;
    if (!viewport || !mesh) return;

    const canvasTexture = new THREE.CanvasTexture(texture.canvas);
    canvasTexture.colorSpace = THREE.SRGBColorSpace;
    canvasTexture.magFilter = THREE.NearestFilter;
    canvasTexture.minFilter = THREE.NearestMipmapNearestFilter;
    canvasTexture.generateMipmaps = true;
    canvasTexture.anisotropy = 1;
    canvasTexture.needsUpdate = true;

    const previous = textureRef.current;
    textureRef.current = canvasTexture;
    const material = mesh.material as THREE.MeshLambertMaterial | THREE.MeshBasicMaterial;
    material.map = canvasTexture;
    material.needsUpdate = true;
    previous?.dispose();
    viewport.invalidate();
  }, [texture]);

  // Lighting switches only change intensities, except "unlit" which needs an
  // unlit material (MeshBasicMaterial ignores lights).
  useEffect(() => {
    const viewport = viewportRef.current;
    const mesh = meshRef.current;
    if (!viewport || !mesh) return;

    applyLightIntensity(lightsRef.current, lighting);
    const current = mesh.material as THREE.Material;
    if (lighting === 'unlit' && !(current instanceof THREE.MeshBasicMaterial)) {
      mesh.material = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        map: textureRef.current,
        alphaTest: 0.5,
      });
      current.dispose();
    } else if (lighting !== 'unlit' && !(current instanceof THREE.MeshLambertMaterial)) {
      mesh.material = new THREE.MeshLambertMaterial({
        color: 0xffffff,
        map: textureRef.current,
        alphaTest: 0.5,
      });
      current.dispose();
    }
    viewport.invalidate();
  }, [lighting]);

  useEffect(() => {
    if (!gridRef.current) return;
    gridRef.current.visible = showGrid;
    viewportRef.current?.invalidate();
  }, [showGrid]);

  useEffect(() => {
    if (!axesRef.current) return;
    axesRef.current.visible = showAxes;
    viewportRef.current?.invalidate();
  }, [showAxes]);

  const resetCamera = (): void => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    viewport.camera.position.copy(CAMERA_POSITION);
    viewport.controls.target.set(0, 0, 0);
    viewport.controls.update();
    viewport.invalidate();
  };

  return (
    <div className="lh-preview-mode">
      <div className="lh-preview-controls">
        <span className="lh-hint">光照</span>
        <div className="lh-seg">
          {LIGHTING_OPTIONS.map((option) => (
            <button
              key={option.value}
              className={lighting === option.value ? 'active' : ''}
              onClick={() => setLighting(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>
        <label className="lh-check-row">
          <input type="checkbox" checked={showGrid} onChange={(event) => setShowGrid(event.target.checked)} />
          网格
        </label>
        <label className="lh-check-row">
          <input type="checkbox" checked={showAxes} onChange={(event) => setShowAxes(event.target.checked)} />
          坐标轴
        </label>
        <button className="lh-btn sm" onClick={resetCamera}>
          重置视角
        </button>
      </div>
      <div className="lh-preview-stage lh-preview-stage-3d">
        {error ? <div className="lh-inline-error">{error}</div> : <div ref={hostRef} className="lh-preview-three" />}
      </div>
      <div className="lh-preview-meta">
        <span className="lh-preview-path" title={path}>
          {path}
        </span>
        <span>
          {texture.width}×{texture.height}
        </span>
        <span>1×1×1 方块</span>
        <span className="lh-hint">左键旋转 · 滚轮缩放 · 右键平移</span>
        <span className="lh-hint">半透明像素按 alphaTest 近似</span>
      </div>
    </div>
  );
}
