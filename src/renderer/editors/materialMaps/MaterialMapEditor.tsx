import { useDeferredValue, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api, errorMessage } from '../../api';
import { useProjectStore } from '../../store/projectStore';
import { useUiStore } from '../../store/uiStore';
import { encodePng } from '../../utils/image';
import { readProjectTextureImage } from '../../utils/textureAsset';
import type { RgbaImage } from '../texture/core/types';
import { imageFromCanvas, renderSheet } from '../texture/model/document';
import { useTextureEditorStore } from '../texture/state/editorStore';
import { saveMapPreset } from './mapPresets';
import {
  DEFAULT_MAP_OPTIONS,
  MAP_TABS,
  generateMap,
  outputPath,
  previewParallax,
  type HeightChannel,
  type MapEditorId,
  type MapOptions,
} from './maps';
import './materialMaps.css';

const PNG = /\.png$/i;
const CHANNELS: { id: HeightChannel; label: string }[] = [
  { id: 'luminance', label: '亮度' },
  { id: 'red', label: '红色通道' },
  { id: 'green', label: '绿色通道' },
  { id: 'blue', label: '蓝色通道' },
  { id: 'alpha', label: '透明度通道' },
];

const DESCRIPTIONS: Record<MapEditorId, string> = {
  'height-map': '将贴图的亮度或单个颜色通道转换成灰度高度，白色代表较高的位置。',
  'normal-map': '根据相邻像素的高度差生成切线空间法线。绿色通道方向可按渲染器调整。',
  'parallax-map': '生成独立的灰度深度图。倾斜预览可检查高度差产生的位移效果。',
};

function imageCanvas(image: RgbaImage): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = image.height;
  drawImage(canvas, image);
  return canvas;
}

function drawImage(canvas: HTMLCanvasElement, image: RgbaImage): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法创建贴图画布');
  const frame = ctx.createImageData(image.width, image.height);
  frame.data.set(image.data);
  ctx.putImageData(frame, 0, 0);
}

function previewSize(image: RgbaImage): RgbaImage {
  const scale = Math.min(1, 512 / Math.max(image.width, image.height));
  if (scale === 1) return image;
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const row = Math.floor(y * image.height / height) * image.width;
    for (let x = 0; x < width; x++) {
      const index = (row + Math.floor(x * image.width / width)) * 4;
      data.set(image.data.subarray(index, index + 4), (y * width + x) * 4);
    }
  }
  return { width, height, data };
}

function MapPreview({ label, image }: { label: string; image: RgbaImage }): React.ReactElement {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (canvas.current) drawImage(canvas.current, image);
  }, [image]);
  return (
    <figure className="lh-map-preview">
      <figcaption>{label}</figcaption>
      <div className="lh-map-preview-viewport">
        <canvas
          ref={canvas}
          width={image.width}
          height={image.height}
          role="img"
          aria-label={label}
          style={{ aspectRatio: image.width + ' / ' + image.height }}
        />
      </div>
    </figure>
  );
}

function MapRange({ label, min, max, step, value, onChange }: {
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
  onChange(value: number): void;
}): React.ReactElement {
  const id = useId();
  return (
    <div className="lh-map-range">
      <label htmlFor={id}>{label}</label>
      <output htmlFor={id}>{value.toFixed(step >= 1 ? 0 : 2)}</output>
      <input id={id} type="range" min={min} max={max} step={step} value={value}
        onChange={(event) => onChange(event.currentTarget.valueAsNumber)} />
    </div>
  );
}

type LoadedSource = { path: string; hash: string; revision: number; image?: RgbaImage; error?: string };

export function MaterialMapEditor({ editor, properties, visible }: {
  editor: MapEditorId;
  properties: HTMLDivElement | null;
  visible: boolean;
}): React.ReactElement {
  const info = useProjectStore((state) => state.info);
  const activePath = useProjectStore((state) => state.activePath);
  const notify = useUiStore((state) => state.notify);
  const revision = useTextureEditorStore((state) => visible && state.doc?.path === activePath ? state.revision : 0);
  const [loaded, setLoaded] = useState<LoadedSource | null>(null);
  const [settings, setSettings] = useState<Partial<Record<MapEditorId, MapOptions>>>({});
  const [tilt, setTilt] = useState(35);
  const [previewMode, setPreviewMode] = useState<'map' | 'shift'>('map');
  const [saving, setSaving] = useState(false);
  const [lastSaved, setLastSaved] = useState('');
  const [presetName, setPresetName] = useState('');
  const tab = MAP_TABS.find((item) => item.id === editor)!;
  const options = settings[editor] ?? DEFAULT_MAP_OPTIONS;
  const previewOptions = useDeferredValue(settings)[editor] ?? DEFAULT_MAP_OPTIONS;
  const setOption = <K extends keyof MapOptions>(key: K, value: MapOptions[K]): void => {
    setSettings((previous) => ({
      ...previous,
      [editor]: { ...(previous[editor] ?? DEFAULT_MAP_OPTIONS), [key]: value },
    }));
  };

  const files = useMemo(() => info?.files.filter((file) => PNG.test(file.path)) ?? [], [info?.files]);
  const source = files.find((file) => file.path === activePath);
  const selectedPath = source?.path;
  const selectedHash = source?.hash;
  useEffect(() => {
    if (!visible || !selectedPath || !selectedHash) return;
    let cancelled = false;
    const read = async (): Promise<RgbaImage> => {
      const document = useTextureEditorStore.getState().doc;
      return document?.dirty && document.path === selectedPath
        ? imageFromCanvas(renderSheet(document))
        : readProjectTextureImage(selectedPath);
    };
    void read().then(
      (image) => { if (!cancelled) setLoaded({ path: selectedPath, hash: selectedHash, revision, image }); },
      (error) => { if (!cancelled) setLoaded({ path: selectedPath, hash: selectedHash, revision, error: errorMessage(error) }); },
    );
    return () => { cancelled = true; };
  }, [selectedPath, selectedHash, revision, visible]);

  const current = loaded && loaded.path === selectedPath && loaded.hash === selectedHash && loaded.revision === revision ? loaded : null;
  const image = current?.image;
  const previewSource = useMemo(() => image ? previewSize(image) : null, [image]);
  const preview = useMemo(
    () => previewSource ? generateMap(previewSource, editor, previewOptions) : null,
    [previewSource, editor, previewOptions],
  );
  const showShift = editor === 'parallax-map' && previewMode === 'shift';
  const shift = useMemo(
    () => showShift && previewSource && preview ? previewParallax(previewSource, preview, tilt / 100) : null,
    [showShift, previewSource, preview, tilt],
  );
  const destination = selectedPath ? outputPath(selectedPath, editor) : '';

  const save = async (): Promise<void> => {
    if (!selectedPath || !destination || !info || saving) return;
    const projectPath = info.filePath;
    setSaving(true);
    try {
      const filesOnDisk = await api.project.listFiles();
      if (useProjectStore.getState().info?.filePath !== projectPath) return;
      const existing = filesOnDisk.find((file) => file.path.toLowerCase() === destination.toLowerCase());
      if (existing && !window.confirm('覆盖已有贴图？\n' + existing.path)) return;
      const draft = useTextureEditorStore.getState().doc;
      const sourceImage = draft?.dirty && draft.path === selectedPath
        ? imageFromCanvas(renderSheet(draft))
        : image ?? await readProjectTextureImage(selectedPath);
      const bytes = await encodePng(imageCanvas(generateMap(sourceImage, editor, options)));
      if (useProjectStore.getState().info?.filePath !== projectPath) return;
      const saved = await api.project.writeFile(existing?.path ?? destination, bytes);
      if (useProjectStore.getState().info?.filePath !== projectPath) return;
      setLastSaved(saved.path);
      notify('success', tab.label + '已保存', saved.path);
      await useProjectStore.getState().refresh();
    } catch (error) {
      notify('error', '保存贴图失败', errorMessage(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="lh-map-editor" aria-label={tab.label + '编辑器'}>
      <header className="lh-map-header">
        <div>
          <h2>{tab.label}</h2>
          <p>{DESCRIPTIONS[editor]}</p>
        </div>
      </header>
      {properties && createPortal(
        <section className="lh-map-controls" aria-label="生成设置">
          <label>
            高度来源
            <select value={options.channel} onChange={(event) => setOption('channel', event.currentTarget.value as HeightChannel)}>
              {CHANNELS.map((channel) => <option key={channel.id} value={channel.id}>{channel.label}</option>)}
            </select>
          </label>
          <MapRange label="对比度" min={0} max={3} step={0.05} value={options.contrast} onChange={(value) => setOption('contrast', value)} />
          <MapRange label="高度偏移" min={-0.5} max={0.5} step={0.01} value={options.offset} onChange={(value) => setOption('offset', value)} />
          {editor === 'normal-map' && (
            <>
              <MapRange label="法线强度" min={0} max={12} step={0.1} value={options.strength} onChange={(value) => setOption('strength', value)} />
              <label>
                绿色通道方向
                <select value={options.flipGreen ? 'directx' : 'opengl'} onChange={(event) => setOption('flipGreen', event.currentTarget.value === 'directx')}>
                  <option value="opengl">OpenGL（+Y）</option>
                  <option value="directx">DirectX（−Y）</option>
                </select>
              </label>
              <label className="lh-map-check"><input type="checkbox" checked={options.wrap} onChange={(event) => setOption('wrap', event.currentTarget.checked)} />平铺边缘</label>
            </>
          )}
          {editor === 'parallax-map' && (
            <MapRange label="深度幅度" min={0} max={2} step={0.05} value={options.depth} onChange={(value) => setOption('depth', value)} />
          )}
          <label className="lh-map-check"><input type="checkbox" checked={options.invert} onChange={(event) => setOption('invert', event.currentTarget.checked)} />反转高低</label>
          <label className="lh-map-check"><input type="checkbox" checked={options.preserveAlpha} onChange={(event) => setOption('preserveAlpha', event.currentTarget.checked)} />保留原贴图透明度</label>
                {editor === 'parallax-map' && (
                  <div role="group" aria-label="预览方式">
                    <button type="button" className="lh-btn ghost sm" aria-pressed={!showShift} onClick={() => setPreviewMode('map')}>深度图</button>
                    <button type="button" className="lh-btn ghost sm" aria-pressed={showShift} onClick={() => setPreviewMode('shift')}>位移预览</button>
                  </div>
                )}
              {showShift && <MapRange label="视角偏移" min={-100} max={100} step={1} value={tilt} onChange={setTilt} />}
        <button type="button" className="lh-btn primary" disabled={!selectedPath || saving} onClick={() => void save()}>
          {saving ? '正在保存…' : '保存 PNG'}
        </button>
          <button type="button" className="lh-btn ghost sm lh-map-reset"
            onClick={() => setSettings((previous) => ({ ...previous, [editor]: DEFAULT_MAP_OPTIONS }))}>
            重置参数
          </button>
          <label>批量预设名称 <input value={presetName} onChange={(event) => setPresetName(event.currentTarget.value)} /></label>
          <button type="button" className="lh-btn ghost sm" disabled={!presetName.trim()} onClick={() => {
            const name = presetName.trim();
            try {
              saveMapPreset({ name, editor, options });
              notify('success', '已保存批量预设', name);
              setPresetName('');
            } catch (error) {
              notify('error', '保存预设失败', errorMessage(error));
            }
          }}>保存为批量预设</button>
          {destination && (
            <footer className="lh-map-output">
              <span>{lastSaved === destination ? '已保存到项目' : '输出路径'}</span>
              <code>{destination}</code>
              {lastSaved === destination && (
                <button type="button" className="lh-btn ghost sm" onClick={() => {
                  useProjectStore.getState().setActivePath(destination);
                  useUiStore.getState().openEditor('texture');
                }}>
                  在贴图页打开
                </button>
              )}
            </footer>
          )}
        </section>, properties,
      )}
      <div className="lh-map-stage">
          {previewSource && preview && image ? (
            <>
              <div className="lh-map-preview-header">
                <span>{image.width} × {image.height} px</span>
              </div>
              <div className="lh-map-comparison">
                <MapPreview label="来源贴图" image={previewSource} />
                <MapPreview label={showShift ? '位移效果' : tab.label} image={shift ?? preview} />
              </div>
            </>
          ) : (
            <p className="lh-map-empty" role={current?.error ? 'alert' : 'status'}>
              {current?.error
                ? '读取贴图失败：' + current.error
                : selectedPath ? '正在读取贴图…' : '先导入一张 PNG 贴图，再生成贴图。'}
            </p>
          )}
      </div>
    </section>
  );
}
