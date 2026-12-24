import { BrushProperties } from '../../editors/brush/BrushEditor';
import { useBrushEditorStore } from '../../editors/texture/state/brushEditorStore';
import { useEffect, useRef, useState } from 'react';
import { create } from 'zustand';
import { COLOR_PICKER_PRESETS, ColorPicker, hexToRgb, rgbToHex } from '../ui/ColorPicker';
import {
  BLEND_MODES,
  syncLayerCanvas,
  type EditorLayer,
  type TextureDoc,
} from '../../editors/texture/model/document';
import { useTextureEditorStore } from '../../editors/texture/state/editorStore';
import { importAnimationMetaFromDisk } from '../../editors/texture/state/loadSave';
import { computeFrameLayout } from '../../editors/texture/core/animation';
import { DrawSettings } from '../../editors/texture/components/DrawSettings';
import { useCurrentTexturePalette } from '../../editors/texture/components/useCurrentTexturePalette';
import { readStyle, saveStandardPalette } from '../../editors/resourceTools/StylePanel';
import { colorRamp } from '@shared/packStyle';
import { isMapEditor } from '../../editors/materialMaps/maps';
import { PbrProperties } from '../../editors/materialMaps/PbrProperties';
import type { RgbaImage } from '../../editors/texture/core/types';
import { useProjectStore } from '../../store/projectStore';
import { useUiStore } from '../../store/uiStore';
import { formatBytes, isPowerOfTwo } from '../../utils/image';
import { UI_PREF_KEYS, readUiPref, writeUiPref } from '../../utils/uiPrefs';
import { HorizontalSplit } from './HorizontalSplit';
import { ModelWorkspaceSidebar, isModelWorkspacePath } from './ModelWorkspaceSidebar';
import { ReferenceSidebar } from './ReferenceSidebar';
import './workspaceSidebar.css';

export type WorkspaceSidebarTab = 'board' | 'props';

interface SidebarTabState {
  tab: WorkspaceSidebarTab;
  setTab(tab: WorkspaceSidebarTab): void;
}

/**
 * Tiny UI-only store shared with `TextureEditor`: opening the 动画 editor can
 * switch the sidebar to the 属性 tab (where the animation properties live).
 */
export const useWorkspaceSidebarStore = create<SidebarTabState>((set) => ({
  // Restored across restarts; the 属性 tab is where drawing/compare settings live.
  tab: readUiPref(UI_PREF_KEYS.workspaceSidebarTab, ['board', 'props'] as const, 'board'),
  setTab(tab) {
    writeUiPref(UI_PREF_KEYS.workspaceSidebarTab, tab);
    set({ tab });
  },
}));

// ---------------------------------------------------------------------------
// Board tab
// ---------------------------------------------------------------------------

function RgbSliders(): React.ReactElement {
  const color = useTextureEditorStore((s) => s.color);
  const state = useTextureEditorStore.getState;
  const rgb = hexToRgb(color) ?? { r: 0, g: 0, b: 0 };

  const rows: Array<{ key: 'r' | 'g' | 'b'; label: string; value: number; gradient: string }> = [
    {
      key: 'r',
      label: 'R',
      value: rgb.r,
      gradient: `linear-gradient(to right, rgb(0, ${rgb.g}, ${rgb.b}), rgb(255, ${rgb.g}, ${rgb.b}))`,
    },
    {
      key: 'g',
      label: 'G',
      value: rgb.g,
      gradient: `linear-gradient(to right, rgb(${rgb.r}, 0, ${rgb.b}), rgb(${rgb.r}, 255, ${rgb.b}))`,
    },
    {
      key: 'b',
      label: 'B',
      value: rgb.b,
      gradient: `linear-gradient(to right, rgb(${rgb.r}, ${rgb.g}, 0), rgb(${rgb.r}, ${rgb.g}, 255))`,
    },
  ];

  const apply = (key: 'r' | 'g' | 'b', raw: number): void => {
    const value = Math.max(0, Math.min(255, Math.round(Number.isFinite(raw) ? raw : 0)));
    const next = { ...rgb, [key]: value };
    state().setColor(rgbToHex(next.r, next.g, next.b));
  };

  return (
    <div className="lh-ws-rgb" aria-label="RGB 通道">
      {rows.map((row) => (
        <div className="lh-ws-rgb-row" key={row.key}>
          <span className="lh-ws-rgb-label">{row.label}</span>
          <input
            type="range"
            className="lh-ws-rgb-range"
            min={0}
            max={255}
            value={row.value}
            style={{ backgroundImage: row.gradient }}
            aria-label={`${row.label} 通道`}
            onChange={(event) => apply(row.key, Number(event.target.value))}
          />
          <input
            type="number"
            className="lh-ws-rgb-value lh-mono"
            min={0}
            max={255}
            value={row.value}
            aria-label={`${row.label} 数值`}
            title="0–255，滚轮不会修改数值"
            onWheel={(event) => event.currentTarget.blur()}
            onChange={(event) => apply(row.key, Number(event.target.value))}
          />
        </div>
      ))}
    </div>
  );
}

function ProjectSwatches({ root, color }: { root: string; color: string }) {
  const [palette, setPalette] = useState(() => readStyle(root).style.palette);
  const notify = useUiStore(s => s.notify);
  function save(colors: string[]) {
    const unique = [...new Set(colors)];
    if (unique.length > 128) {
      notify('warning', '项目标准色最多 128 个', '可右键移除不用的颜色');
      return;
    }
    try {
      setPalette(saveStandardPalette(root, unique));
    } catch (error) {
      notify('error', '保存项目标准色失败', String(error));
    }
  }
  return <div className="lh-ws-palette">
    <div className="lh-ws-palette-head">
      <span title="项目标准色保存在本机">项目标准色 · {palette.length}</span>
      <div className="lh-ws-palette-actions">
        <button type="button" className="lh-ws-mini-btn" title="加入当前色的七阶明暗"
          onClick={() => save([...palette, ...colorRamp(color)])}>七阶</button>
        <button type="button" className="lh-ws-mini-btn" title="加入当前色"
          onClick={() => save([...palette, color])}>＋</button>
      </div>
    </div>
    {palette.length ? <div className="lh-ws-swatches" style={{maxHeight: 132, overflowY: 'auto'}}>
      {palette.map(hex => <button type="button" className="lh-ws-swatch" key={hex}
        title={hex + '（右键移除）'} aria-label={'使用项目标准色 ' + hex} style={{background: hex}}
        onClick={() => useTextureEditorStore.getState().useColor(hex)}
        onContextMenu={event => { event.preventDefault(); save(palette.filter(c => c !== hex)); }}/>)}
    </div> : <div className="lh-ws-note">在「风格与批量换色」提取常用色。</div>}
  </div>;
}

function BoardPanel(): React.ReactElement {
  const projectRoot = useProjectStore(s => s.info?.filePath);
  const color = useTextureEditorStore((s) => s.color);
  const palette = useTextureEditorStore((s) => s.palette);
  const recent = useTextureEditorStore((s) => s.recent);
  const { canExtract, colors } = useCurrentTexturePalette();
  const state = useTextureEditorStore.getState;
  const paletteEmpty = palette.length === 0;
  // Palette swatches + recently used colours share one compact grid (like the
  // design's single swatch strip); presets stand in while the palette is empty.
  const swatches = [...new Set([...(paletteEmpty && recent.length === 0 ? COLOR_PICKER_PRESETS : palette), ...recent])];

  return (
    <>
      <section className="lh-ws-section lh-ws-board-picker">
        <ColorPicker
          value={color}
          onChange={(hex) => state().setColor(hex)}
          onCommit={(hex) => state().useColor(hex)}
        />
        <RgbSliders />
        <div className="lh-ws-palette">
          <div className="lh-ws-palette-head">
            <span>{paletteEmpty && recent.length === 0 ? '预设色板' : '色板 / 最近使用'}</span>
            <div className="lh-ws-palette-actions">
              <button
                type="button"
                className="lh-ws-mini-btn"
                title="把当前色加入色板"
                onClick={() => state().addPaletteColor(color)}
              >
                ＋
              </button>
            </div>
          </div>
          <div className="lh-ws-swatches">
            {swatches.map((hex) => {
              const inPalette = palette.includes(hex);
              return (
                <button
                  key={hex}
                  type="button"
                  className="lh-ws-swatch"
                  style={{ background: hex }}
                  title={inPalette ? `${hex}（右键从色板移除）` : hex}
                  onClick={() => state().useColor(hex)}
                  onContextMenu={
                    inPalette
                      ? (event) => {
                          event.preventDefault();
                          state().removePaletteColor(hex);
                        }
                      : (event) => event.preventDefault()
                  }
                />
              );
            })}
          </div>
          {paletteEmpty ? (
            <div className="lh-ws-note">点「＋」把当前颜色加入色板。</div>
          ) : null}
        </div>
        {projectRoot && <ProjectSwatches key={projectRoot} root={projectRoot} color={color} />}
        <div className="lh-ws-palette">
          <div className="lh-ws-palette-head">
            <span>当前贴图色板</span>
            <button type="button" className="lh-ws-mini-btn" disabled={!canExtract}
              title="按色系和面积提取颜色"
              onClick={() => state().extractPalette()}>提取</button>
          </div>
          {colors?.length ? <div className="lh-ws-swatches">
            {colors.map((hex) => <button key={hex} type="button" className="lh-ws-swatch"
              style={{ background: hex }} title={hex} aria-label={hex} onClick={() => state().setColor(hex)} />)}
          </div> : <div className="lh-ws-note">
            {colors ? '未找到可见颜色。' : canExtract ? '点击「提取」查看用色。' : '请先打开贴图。'}
          </div>}
        </div>
      </section>

      <section className="lh-ws-section">
        <h3 className="lh-ws-section-title">原版贴图</h3>
        <ReferencePreview />
      </section>
    </>
  );
}

/** Which slice of the reference sheet matches the current animation frame. */
function referenceSlice(
  doc: TextureDoc,
  reference: RgbaImage,
  frameIndex: number,
): { x: number; y: number; w: number; h: number } {
  const frameHeight = doc.frameHeight;
  if (reference.height === doc.height) {
    return { x: 0, y: frameIndex * frameHeight, w: reference.width, h: frameHeight };
  }
  if (reference.height === frameHeight) {
    return { x: 0, y: 0, w: reference.width, h: frameHeight };
  }
  if (frameHeight > 0 && reference.height % frameHeight === 0) {
    const count = Math.max(1, Math.round(reference.height / frameHeight));
    const index = Math.min(frameIndex, count - 1);
    return { x: 0, y: index * frameHeight, w: reference.width, h: frameHeight };
  }
  return { x: 0, y: 0, w: reference.width, h: reference.height };
}

function ReferencePreview(): React.ReactElement {
  const reference = useTextureEditorStore((s) => s.reference);
  const referenceState = useTextureEditorStore((s) => s.referenceState);
  const doc = useTextureEditorStore((s) => s.doc);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const frameIndex = doc?.frameIndex ?? 0;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !reference) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const size = canvas.width;
    ctx.clearRect(0, 0, size, size);

    // Checkerboard (transparent parts of the reference stay readable).
    const tile = 8;
    for (let y = 0; y < size; y += tile) {
      for (let x = 0; x < size; x += tile) {
        ctx.fillStyle = ((x / tile + y / tile) % 2 === 0 ? '#1b252d' : '#101a21') as string;
        ctx.fillRect(x, y, tile, tile);
      }
    }

    const source = doc
      ? referenceSlice(doc, reference, frameIndex)
      : { x: 0, y: 0, w: reference.width, h: reference.height };
    const image = document.createElement('canvas');
    image.width = reference.width;
    image.height = reference.height;
    const imageCtx = image.getContext('2d');
    if (!imageCtx) return;
    const data = imageCtx.createImageData(reference.width, reference.height);
    data.data.set(reference.data);
    imageCtx.putImageData(data, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(image, source.x, source.y, source.w, source.h, 0, 0, size, size);
  }, [reference, doc, frameIndex, doc?.path, doc?.frameHeight, doc?.height, doc?.width]);

  const slice = doc && reference ? referenceSlice(doc, reference, frameIndex) : null;

  if (!reference) {
    const message =
      referenceState === 'loading'
        ? '正在读取原版贴图…'
        : referenceState === 'unavailable'
          ? '原版不可读，白色方块为项目图片占位。'
          : '无原版对照，白色方块为项目图片占位。';
    return (
      <div className="lh-ws-reference">
        <div className="lh-ws-reference-frame">
          <div className="lh-ws-reference-placeholder" aria-label="项目图片占位" />
        </div>
        <div className="lh-ws-note">{message}</div>
      </div>
    );
  }

  return (
    <div className="lh-ws-reference">
      <div className="lh-ws-reference-frame">
        <canvas ref={canvasRef} width={300} height={300} className="lh-ws-reference-canvas" />
      </div>
      <div className="lh-ws-reference-caption">
        原版参照 {slice ? `${slice.w}×${slice.h}` : `${reference.width}×${reference.height}`}
        {doc?.animation ? ` · 第 ${frameIndex + 1} 帧` : ''}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Properties tab
// ---------------------------------------------------------------------------

/** Frame labels shown on the timeline ruler (all frames while they fit). */
function timelineTicks(frameCount: number): number[] {
  if (frameCount <= 12) return Array.from({ length: frameCount }, (_, index) => index);
  const step = Math.ceil(frameCount / 8);
  const ticks: number[] = [];
  for (let index = 0; index < frameCount; index += step) ticks.push(index);
  if (ticks[ticks.length - 1] !== frameCount - 1) ticks.push(frameCount - 1);
  return ticks;
}

/**
 * Draggable animation timeline.
 *
 * The frame count comes straight from the sheet (`height / frameHeight`); each
 * segment is one physical frame and shows its sheet band + tick duration in the
 * tooltip. Dragging anywhere on the track scrubs to that frame, which also
 * switches the paint target (drawing is clipped to the active frame).
 */
function AnimationTimeline({
  doc,
  frameCount,
}: {
  doc: TextureDoc;
  frameCount: number;
}): React.ReactElement | null {
  const animation = doc.animation;
  useTextureEditorStore(s => s.doc?.frameIndex);
  const trackRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);
  const [hoverFrame, setHoverFrame] = useState<number | null>(null);
  const state = useTextureEditorStore.getState;

  if (!animation) return null;
  const current = Math.max(0, Math.min(frameCount - 1, doc.frameIndex));
  const ticks = timelineTicks(frameCount);

  const durationOf = (physical: number): number => {
    const index = animation.order.indexOf(physical);
    return index >= 0 ? (animation.times[index] ?? animation.frametime) : animation.frametime;
  };

  const frameAtClientX = (clientX: number): number => {
    const track = trackRef.current;
    if (!track) return current;
    const rect = track.getBoundingClientRect();
    if (rect.width <= 0) return current;
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    return Math.min(frameCount - 1, Math.floor(ratio * frameCount));
  };

  return (
    <div className="lh-ws-timeline">
      <div className="lh-ws-tl-head">
        <span className="lh-ws-tl-title">时间轴</span>
        <span className="lh-ws-tl-readout lh-mono">
          第 {current + 1} / {frameCount} 帧 · y {current * doc.frameHeight}–
          {(current + 1) * doc.frameHeight}px
        </span>
      </div>
      <div className="lh-ws-tl-ruler" aria-hidden="true">
        {ticks.map((tick) => (
          <span
            key={tick}
            className={`lh-ws-tl-tick${tick === current ? ' is-current' : ''}`}
            style={{ left: `${((tick + 0.5) / frameCount) * 100}%` }}
          >
            {tick + 1}
          </span>
        ))}
      </div>
      <div
        ref={trackRef}
        className="lh-ws-tl-track"
        role="slider"
        tabIndex={0}
        aria-label="动画时间轴"
        aria-valuemin={1}
        aria-valuemax={frameCount}
        aria-valuenow={current + 1}
        aria-valuetext={`第 ${current + 1} 帧，共 ${frameCount} 帧`}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          draggingRef.current = true;
          event.currentTarget.setPointerCapture(event.pointerId);
          state().selectFrame(frameAtClientX(event.clientX));
        }}
        onPointerMove={(event) => {
          const frame = frameAtClientX(event.clientX);
          setHoverFrame(frame);
          if (draggingRef.current) state().selectFrame(frame);
        }}
        onPointerUp={(event) => {
          draggingRef.current = false;
          if (event.currentTarget.hasPointerCapture(event.pointerId)) {
            event.currentTarget.releasePointerCapture(event.pointerId);
          }
        }}
        onPointerCancel={() => {
          draggingRef.current = false;
        }}
        onPointerLeave={() => setHoverFrame(null)}
        onKeyDown={(event) => {
          if (event.key === 'ArrowLeft') {
            event.preventDefault();
            state().stepFrame(-1);
          } else if (event.key === 'ArrowRight') {
            event.preventDefault();
            state().stepFrame(1);
          } else if (event.key === 'Home') {
            event.preventDefault();
            state().selectFrame(0);
          } else if (event.key === 'End') {
            event.preventDefault();
            state().selectFrame(frameCount - 1);
          }
        }}
      >
        {Array.from({ length: frameCount }, (_, index) => (
          <span
            key={index}
            className={`lh-ws-tl-seg${index === current ? ' is-active' : ''}${
              index === hoverFrame ? ' is-hover' : ''
            }`}
            style={{ left: `${(index / frameCount) * 100}%`, width: `${100 / frameCount}%` }}
            title={`第 ${index + 1} 帧 · 贴图 y=${index * doc.frameHeight}–${
              (index + 1) * doc.frameHeight
            }px · 时长 ${durationOf(index)} tick`}
          >
            {frameCount <= 10 ? (
              <span className="lh-ws-tl-seg-time">{durationOf(index)}t</span>
            ) : null}
          </span>
        ))}
        <div
          className="lh-ws-tl-playhead"
          style={{ left: `${((current + 0.5) / frameCount) * 100}%` }}
          aria-hidden="true"
        >
          <span className="lh-ws-tl-handle" />
        </div>
      </div>
      <div className="lh-ws-tl-foot">
        <span>拖动时间轴切换帧，每一帧可独立绘制</span>
        <span className="lh-mono">{animation.order.length} 步播放序列</span>
      </div>
    </div>
  );
}

function PercentField({
  value,
  onChange,
  onBegin,
  onEnd,
  disabled,
}: {
  value: number;
  onChange(value: number): void;
  onBegin(): void;
  onEnd(): void;
  disabled?: boolean;
}): React.ReactElement {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => {
    setDraft(String(value));
  }, [value]);

  const commit = (): void => {
    const parsed = Number.parseInt(draft, 10);
    if (!Number.isFinite(parsed)) {
      setDraft(String(value));
      onEnd();
      return;
    }
    onChange(Math.max(0, Math.min(100, parsed)) / 100);
    onEnd();
  };

  return (
    <div className="lh-ws-percent">
      <input
        type="number"
        className="lh-ws-input lh-mono"
        min={0}
        max={100}
        value={draft}
        disabled={disabled}
        onFocus={onBegin}
        onChange={(event) => {
          setDraft(event.target.value);
          const parsed = Number.parseInt(event.target.value, 10);
          if (Number.isFinite(parsed)) onChange(Math.max(0, Math.min(100, parsed)) / 100);
        }}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            event.currentTarget.blur();
          }
        }}
        onWheel={(event) => event.currentTarget.blur()}
        aria-label="不透明度"
      />
      <span className="lh-ws-percent-unit">%</span>
    </div>
  );
}

interface PropsPanelProps {
  doc: TextureDoc;
  showAnimationProperties: boolean;
}

function PropsPanel({ doc, showAnimationProperties }: PropsPanelProps): React.ReactElement {
  const state = useTextureEditorStore.getState;
  const info = useProjectStore((s) => s.info);
  const notify = useUiStore((s) => s.notify);
  // `doc` is mutated in place for structural edits (add/delete frame, resize),
  // so subscribe to the revision counter to keep the panel in sync.
  const revision = useTextureEditorStore((s) => s.revision);
  void revision;
  const activeLayer = doc.layers.find((layer) => layer.id === doc.activeLayerId) ?? doc.layers[0] ?? null;
  const opacityBefore = useRef<number | null>(null);
  const entry = info?.files.find((file) => file.path === doc.path) ?? null;
  const projectPath = info?.filePath ?? null;
  const frameCount = Math.max(1, Math.round(doc.height / doc.frameHeight));
  const detectedLayout = computeFrameLayout(doc.width, doc.height);
  const metaName = info?.workMode === 'bedrock' ? 'flipbook' : '.mcmeta';
  const animation = doc.animation;
  const fileName = doc.path.split('/').pop() ?? doc.path;

  const [widthDraft, setWidthDraft] = useState(String(doc.width));
  const [heightDraft, setHeightDraft] = useState(String(doc.frameHeight));
  const [importing, setImporting] = useState(false);
  const loopMode = useTextureEditorStore(s => s.playOnce) ? 'once' : 'loop';
  const skipSizeCommit = useRef(false);

  useEffect(() => {
    setWidthDraft(String(doc.width));
    setHeightDraft(String(doc.frameHeight));
  }, [doc.path, doc.width, doc.frameHeight]);

  // Playback ends on the last sequence step, including repeated frames and ping-pong playback.

  const beginOpacity = (): void => {
    opacityBefore.current = activeLayer?.opacity ?? null;
  };
  const endOpacity = (): void => {
    if (!activeLayer || opacityBefore.current === null) return;
    state().commitLayerOpacity(activeLayer.id, opacityBefore.current);
    opacityBefore.current = null;
  };

  const dimensions = [
    { title: '宽度', short: 'W:', value: widthDraft, real: doc.width, set: setWidthDraft },
    { title: animation ? '单帧高度' : '高度', short: 'H:', value: heightDraft, real: doc.frameHeight, set: setHeightDraft },
  ];
  const commitSize = (index: number): void => {
    const field = dimensions[index];
    const value = Number(field.value);
    if (skipSizeCommit.current || !Number.isSafeInteger(value) || value <= 0) {
      skipSizeCommit.current = false;
      field.set(String(field.real));
      return;
    }
    try {
      if (value !== field.real) state().resizeCanvas(index === 0 ? value : doc.width, index === 1 ? value : doc.frameHeight);
      else field.set(String(field.real));
    } catch {
      field.set(String(field.real));
      notify('error', '无法分配这个尺寸的画布');
    }
  };

  const importFromFile = async (): Promise<void> => {
    if (importing) return;
    if (doc.dirty && !window.confirm('从 ' + metaName + ' 导入动画会覆盖当前动画设置，继续？')) return;
    setImporting(true);
    try {
      const result = await importAnimationMetaFromDisk();
      if (result.ok) notify('success', '已从文件中导入动画', doc.path);
      else notify('error', '读取动画配置失败', result.error);
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="lh-ws-props">
      <section className="lh-ws-group">
        <div className="lh-ws-row">
          <span className="lh-ws-prop-icon" aria-hidden="true" />
          <span className="lh-ws-row-label">不透明度</span>
          <PercentField
            value={Math.round((activeLayer?.opacity ?? 1) * 100)}
            disabled={!activeLayer}
            onBegin={beginOpacity}
            onEnd={endOpacity}
            onChange={(value) => activeLayer && state().previewLayerOpacity(activeLayer.id, value)}
          />
          <input
            className="lh-ws-range"
            type="range"
            min={0}
            max={100}
            value={Math.round((activeLayer?.opacity ?? 1) * 100)}
            disabled={!activeLayer}
            onPointerDown={(event) => {
              beginOpacity();
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerUp={endOpacity}
            onLostPointerCapture={endOpacity}
            onFocus={beginOpacity}
            onBlur={endOpacity}
            onChange={(event) => activeLayer && state().previewLayerOpacity(activeLayer.id, Number(event.target.value) / 100)}
            aria-label="图层不透明度滑条"
          />
        </div>

        <div className="lh-ws-row">
          <span className="lh-ws-prop-icon" aria-hidden="true" />
          <span className="lh-ws-row-label">混合模式</span>
          <select
            className="lh-ws-select"
            value={activeLayer?.blend ?? 'normal'}
            disabled={!activeLayer}
            onChange={(event) =>
              activeLayer && state().setLayerBlend(activeLayer.id, event.target.value as typeof activeLayer.blend)
            }
          >
            {BLEND_MODES.map((mode) => (
              <option key={mode.id} value={mode.id}>
                {mode.label}
              </option>
            ))}
          </select>
        </div>
      </section>

      <section className="lh-ws-group">
        <div className="lh-ws-info-row">
          <span className="lh-ws-k">文件名称</span>
          <span className="lh-ws-v lh-mono" title={doc.path}>
            {fileName}
          </span>
        </div>
        <div className="lh-ws-info-row">
          <span className="lh-ws-k">画布尺寸</span>
          <span className="lh-ws-v lh-mono">
            {doc.width}×{doc.frameHeight}
          </span>
        </div>
        <div className="lh-ws-wh">
          {dimensions.map((field, index) => (
            <label key={field.short}>
              <span>{field.short}</span>
              <input className="lh-ws-input lh-mono" type="number" min={1} step={1} aria-label={field.title}
                value={field.value} onChange={(event) => field.set(event.currentTarget.value)}
                onBlur={() => commitSize(index)}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter' && event.key !== 'Escape') return;
                  event.preventDefault();
                  if (event.key === 'Escape') skipSizeCommit.current = true;
                  event.currentTarget.blur();
                }} />
            </label>
          ))}
        </div>
        {(doc.width !== doc.frameHeight || !isPowerOfTwo(doc.width) || !isPowerOfTwo(doc.frameHeight)) && (
          <p className="lh-ws-note" role="status">非常规尺寸，导出前请检查边长是否为 2 的幂。</p>
        )}
        <div className="lh-ws-info-row">
          <span className="lh-ws-k">内存占用</span>
          <span className="lh-ws-v lh-mono">{entry ? formatBytes(entry.size) : '—'}</span>
        </div>
      </section>

      <PbrProperties
        key={doc.path}
        path={doc.path}
        onCreateAnimation={animation ? undefined : () => state().createAnimation()}
      />

      {showAnimationProperties && (
        <section className="lh-ws-group lh-ws-anim">
          <h3 className="lh-ws-section-title">动画属性：</h3>
          <div className="lh-ws-anim-state">
            {animation
              ? `${frameCount} 帧`
              : detectedLayout.frameCount > 1
                ? `检测到 ${detectedLayout.frameCount} 帧（尚未创建动画）`
                : '1 静帧'}
            {animation ? <span className="lh-ws-note inline"> · 帧高 {doc.frameHeight}px</span> : null}
          </div>
          {!animation && detectedLayout.frameCount > 1 ? (
            <div className="lh-ws-anim-detect">
              <span>
                {detectedLayout.frameCount} 帧 · 每帧 {doc.width}×
                {detectedLayout.frameHeight}px
              </span>
            </div>
          ) : null}
          {animation && (
            <button type="button" className="lh-ws-wide" onClick={() => void importFromFile()} disabled={importing}>
              {importing ? '读取中…' : '重新读取 ' + metaName}
            </button>
          )}

          <div className="lh-ws-anim-row">
            <button
              type="button"
              className={`lh-ws-toggle ${animation && !animation.playing ? 'active' : ''}`}
              disabled={!animation}
              onClick={() => state().togglePlayback()}
              title={animation?.playing ? '暂停在静帧' : '继续播放动画'}
            >
              静帧
            </button>
            <label className="lh-ws-inline" title="默认帧时长（tick，20 tick = 1 秒）">
              <span>帧速率</span>
              <input
                className="lh-ws-input tiny lh-mono"
                type="number"
                min={1}
                max={200}
                value={animation?.frametime ?? 2}
                disabled={!animation}
                onChange={(event) => state().setFrametime(Number(event.target.value))}
                onWheel={(event) => event.currentTarget.blur()}
              />
            </label>
            <label className="lh-ws-inline" title="单次仅预览一轮；游戏内动画始终循环">
              <span>循环方式</span>
              <select
                className="lh-ws-select tiny"
                value={loopMode}
                disabled={!animation}
                onChange={(event) => useTextureEditorStore.setState({ playOnce: event.target.value === 'once' })}
              >
                <option value="loop">循环</option>
                <option value="once">单次</option>
              </select>
            </label>
          </div>

          <label className="lh-ws-check">
            <input
              type="checkbox"
              checked={Boolean(animation?.interpolate)}
              disabled={!animation}
              onChange={(event) => state().setInterpolate(event.target.checked)}
            />
            帧间插值（interpolate）
          </label>

          {animation ? (
            <div className="lh-ws-frame-new">
              <button
                type="button"
                className="lh-ws-frame-add"
                onClick={() => state().addFrame()}
                title="复制到当前帧后"
              >
                ＋ 新建帧画面
              </button>
              <span className="lh-ws-note">在当前帧后插入一帧，可独立绘制</span>
            </div>
          ) : null}

          <AnimationTimeline doc={doc} frameCount={frameCount} />
        </section>
      )}

      <section className="lh-ws-group">
        <div className="lh-ws-path" title={projectPath ?? undefined}>
          {projectPath ? projectPath.replace(/\\/g, '/') : '未打开项目'}
        </div>
      </section>

      <section className="lh-ws-group">
        <h3 className="lh-ws-section-title">绘制设置</h3>
        <DrawSettings />
      </section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Layers (always visible at the bottom)
// ---------------------------------------------------------------------------

function SidebarLayerThumb({
  layer,
  revision,
  frameY,
  frameHeight,
}: {
  layer: EditorLayer;
  revision: number;
  frameY: number;
  frameHeight: number;
}): React.ReactElement {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    syncLayerCanvas(layer);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(
      layer.canvas,
      0,
      frameY,
      layer.image.width,
      Math.max(1, Math.min(frameHeight, layer.image.height - frameY)),
      0,
      0,
      canvas.width,
      canvas.height,
    );
  }, [layer, revision, layer.thumbVersion, frameY, frameHeight]);

  return (
    <canvas
      ref={canvasRef}
      width={44}
      height={44}
      className={`lh-ws-layer-thumb ${layer.visible ? '' : 'off'}`}
    />
  );
}

function EyeIcon({ off }: { off?: boolean }): React.ReactElement {
  return (
    <svg
      viewBox="0 0 24 24"
      width="20"
      height="20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6-10-6-10-6Z" />
      <circle cx="12" cy="12" r="2.6" />
      {off ? <path d="M4 20 20 4" /> : null}
    </svg>
  );
}

function LayersSection({ doc }: { doc: TextureDoc | null }): React.ReactElement {
  const revision = useTextureEditorStore((s) => s.revision);
  const selectedLayerIds = useTextureEditorStore((s) => s.selectedLayerIds);
  const state = useTextureEditorStore.getState;
  const selected = new Set(selectedLayerIds);
  const [menuOpen, setMenuOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [nameDraft, setNameDraft] = useState('');
  const skipRename = useRef(false);
  const actionsRef = useRef<HTMLDivElement>(null);
  const layersRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const list = layersRef.current;
    const active = list?.querySelector<HTMLElement>('.lh-ws-layer-row.primary');
    if (!list || !active) return;
    const bounds = list.getBoundingClientRect();
    const row = active.getBoundingClientRect();
    if (row.top < bounds.top) list.scrollTop += row.top - bounds.top;
    else if (row.bottom > bounds.bottom) list.scrollTop += row.bottom - bounds.bottom;
  }, [doc, doc?.activeLayerId]);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (event: PointerEvent): void => {
      if (!(event.target instanceof Node)) return;
      if (actionsRef.current?.contains(event.target)) return;
      setMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [menuOpen]);

  const active = doc?.layers.find((layer) => layer.id === doc.activeLayerId) ?? null;
  const ordered = doc ? [...doc.layers].reverse() : [];
  const frameY = doc ? doc.frameIndex * doc.frameHeight : 0;

  const beginRename = (layer: EditorLayer): void => {
    skipRename.current = false;
    setEditingId(layer.id);
    setNameDraft(layer.name);
  };

  const commitRename = (layer: EditorLayer): void => {
    setEditingId(null);
    if (skipRename.current) {
      skipRename.current = false;
      return;
    }
    const trimmed = nameDraft.trim();
    if (trimmed && trimmed !== layer.name) state().renameLayer(layer.id, trimmed);
  };

  return (
    <section className="lh-ws-layers" aria-label="图层">
      <div className="lh-ws-layers-head">
        <span className="lh-ws-layers-title">图层</span>
        <div className="lh-ws-layers-actions" ref={actionsRef}>
          <button
            type="button"
            className="lh-ws-round-btn"
            title="新建图层"
            disabled={!doc}
            onClick={() => state().addLayer()}
          >
            ＋
          </button>
          <button
            type="button"
            className="lh-ws-round-btn"
            title="更多图层操作"
            disabled={!doc || !active}
            onClick={() => setMenuOpen((open) => !open)}
          >
            ⋯
          </button>
          {menuOpen && doc && active ? (
            <div className="lh-ws-menu" role="menu">
              <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); beginRename(active); }}>
                重命名
              </button>
              <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); state().duplicateLayer(); }}>
                复制图层
              </button>
              <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); state().moveLayer(active.id, 1); }}>
                上移图层
              </button>
              <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); state().moveLayer(active.id, -1); }}>
                下移图层
              </button>
              <button
                type="button"
                role="menuitem"
                className="danger"
                disabled={doc.layers.length <= 1}
                onClick={() => { setMenuOpen(false); state().deleteLayer(); }}
              >
                删除图层
              </button>
            </div>
          ) : null}
        </div>
      </div>

      <div ref={layersRef} className="lh-ws-layers-list lh-scroll">
        {!doc || ordered.length === 0 ? (
          <div className="lh-ws-note lh-ws-layers-empty">
            请选择 PNG 贴图。
          </div>
        ) : (
          ordered.map((layer) => (
            <div
              key={layer.id}
              className={`lh-ws-layer-row ${selected.has(layer.id) ? 'active' : ''} ${
                layer.id === doc.activeLayerId ? 'primary' : ''
              }`}
              onClick={(event) => {
                if (event.shiftKey) state().selectLayer(layer.id, { shift: true });
                else if (event.ctrlKey || event.metaKey) state().selectLayer(layer.id, { ctrl: true });
                else state().selectLayer(layer.id);
              }}
              title={layer.name}
            >
              <span className="lh-ws-layer-thumb-wrap">
                <SidebarLayerThumb
                  layer={layer}
                  revision={revision}
                  frameY={frameY}
                  frameHeight={doc.frameHeight}
                />
              </span>
              <div className="lh-ws-layer-main">
                {editingId === layer.id ? (
                  <input
                    autoFocus
                    className="lh-ws-layer-name-input"
                    value={nameDraft}
                    onClick={(event) => event.stopPropagation()}
                    onChange={(event) => setNameDraft(event.target.value)}
                    onBlur={() => commitRename(layer)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        event.currentTarget.blur();
                      }
                      if (event.key === 'Escape') {
                        event.preventDefault();
                        skipRename.current = true;
                        setEditingId(null);
                      }
                    }}
                  />
                ) : (
                  <span
                    className={`lh-ws-layer-name ${layer.visible ? '' : 'off'}`}
                    onDoubleClick={(event) => {
                      event.stopPropagation();
                      beginRename(layer);
                    }}
                  >
                    {layer.name}
                  </span>
                )}
              </div>
              <button
                type="button"
                className={`lh-ws-eye ${layer.visible ? 'on' : 'off'}`}
                title={layer.visible ? '隐藏图层' : '显示图层'}
                aria-label={layer.visible ? '隐藏图层' : '显示图层'}
                onClick={(event) => {
                  event.stopPropagation();
                  state().setLayerVisible(layer.id, !layer.visible);
                }}
              >
                <EyeIcon off={!layer.visible} />
              </button>
            </div>
          ))
        )}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Root
// ---------------------------------------------------------------------------

export function WorkspaceSidebar({ setMaterialProperties }: {
  setMaterialProperties?: (node: HTMLDivElement | null) => void;
}): React.ReactElement {
  const tab = useWorkspaceSidebarStore((s) => s.tab);
  const setTab = useWorkspaceSidebarStore((s) => s.setTab);
  const doc = useTextureEditorStore((s) => s.doc);
  const loadState = useTextureEditorStore((s) => s.loadState);
  const activePath = useProjectStore((s) => s.activePath);
  const activeSource = useProjectStore((s) => s.activeSource);
  const isTexture = /\.png$/i.test(activePath ?? '');
  const activeEditor = useUiStore((s) => s.activeEditor);
  const materialEditor = isMapEditor(activeEditor) && activeSource === 'project';
  useEffect(() => {
    if (materialEditor) setTab('props');
  }, [activeEditor, materialEditor, setTab]);

  if (activeEditor === 'brush') return <BrushWorkspaceSidebar />;

  // Vanilla/reference files are read-only: show a small info card instead of
  // the model/texture sidebars (which read the project source tree).
  if (activePath && activeSource === 'reference') {
    return <ReferenceSidebar path={activePath} />;
  }
  if (activeEditor === 'bedrock-ui') {
    return <aside className="lh-workspace-sidebar bu-side" aria-label="界面元素与属性">
      <div ref={setMaterialProperties} />
    </aside>;
  }

  // Model / blockstate files swap in the dedicated 元素 / 属性 sidebar (图 1/2).
  // Texture files keep the existing 画板 / 属性 + layers panel untouched.
  if (!materialEditor && activePath && isModelWorkspacePath(activePath)) {
    return <ModelWorkspaceSidebar path={activePath} />;
  }

  return (
    <aside className="lh-workspace-sidebar lh-ws-sidebar" aria-label="画板与属性">
      <div className="lh-ws-tabs" role="tablist" aria-label="侧栏面板">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'board'}
          className={`lh-ws-tab ${tab === 'board' ? 'active' : ''}`}
          onClick={() => setTab('board')}
        >
          画板
        </button>
        <span className="lh-ws-tab-sep" aria-hidden="true" />
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'props'}
          className={`lh-ws-tab ${tab === 'props' ? 'active' : ''}`}
          onClick={() => setTab('props')}
        >
          属性
        </button>
        <span className="lh-ws-tab-sep" aria-hidden="true" />
      </div>

      {/*
        The tabs stay pinned; everything below is one draggable split. The upper
        pane keeps its own scroll area (board / properties) and the layers pane
        fills whatever height is left, scrolling its own list.
      */}
      <HorizontalSplit
        className="lh-ws-split"
        storageKey="textureSidebar.layers"
        label="调整画板与图层的高度"
        defaultTop={380}
        minTop={180}
        minBottom={200}
        top={
          <div className="lh-ws-body lh-scroll">
            {materialEditor && tab === 'props' && <div ref={setMaterialProperties} />}
            {!doc ? (
              <div className="lh-ws-empty">
                <div className="lh-ws-empty-mark">▧</div>
                <div className="lh-ws-empty-title">
                  {loadState === 'loading'
                    ? '正在读取贴图…'
                    : activePath && !isTexture
                      ? '当前文件不是贴图'
                      : '未加载贴图'}
                </div>
                <div className="lh-ws-note">
                  {activePath && !isTexture
                    ? '请切换到「模型」或「JSON 表单」。'
                    : '请在文件树中选择 PNG 贴图。'}
                </div>
              </div>
            ) : tab === 'board' ? (
              <BoardPanel />
            ) : (
              <PropsPanel doc={doc} showAnimationProperties={activeEditor === 'animation'} />
            )}
          </div>
        }
        bottom={<LayersSection doc={doc} />}
      />
    </aside>
  );
}

function BrushWorkspaceSidebar(): React.ReactElement {
  const layers = useBrushEditorStore((state) => state.layers);
  const activeLayer = useBrushEditorStore((state) => state.activeLayer);
  const store = useBrushEditorStore.getState;
  const opacity = Math.round((layers[activeLayer]?.opacity ?? 1) * 100);

  return (
    <aside className="lh-workspace-sidebar lh-ws-sidebar" aria-label="画笔属性">
      <div className="lh-ws-tabs">
        <span className="lh-ws-tab active">画笔属性</span>
      </div>
      <HorizontalSplit
        className="lh-ws-split"
        storageKey="brushSidebar.layers"
        label="调整画笔属性与图层的高度"
        defaultTop={275}
        minTop={150}
        minBottom={150}
        top={(
          <div className="lh-ws-body lh-scroll">
            <div className="lh-ws-props">
              <label className="lh-ws-row">
                <span className="lh-ws-row-label">不透明度</span>
                <output>{opacity}%</output>
                <input type="range" className="lh-ws-range" min={0} max={100} value={opacity}
                  disabled={layers.length === 0} onChange={(event) => store().setLayerOpacity(Number(event.target.value) / 100)} />
              </label>
              <BrushProperties />
            </div>
          </div>
        )}
        bottom={(
          <section className="lh-ws-layers" aria-label="画笔图层">
            <div className="lh-ws-layers-head">
              <span className="lh-ws-layers-title">图层</span>
              <button type="button" className="lh-btn sm ghost" title="添加画笔图层" aria-label="添加画笔图层"
                disabled={layers.length === 0} onClick={() => store().addLayer()}>＋</button>
            </div>
            <div className="lh-ws-layers-list lh-scroll">
              {layers.map((layer, index) => (
                <div key={index} className={`lh-ws-layer-row ${index === activeLayer ? 'active' : ''}`}>
                  <button type="button" className="lh-btn sm ghost" aria-pressed={index === activeLayer}
                    onClick={() => store().selectLayer(index)}>图层 {index + 1}</button>
                  <button type="button" className="lh-btn sm ghost" aria-label={layer.visible ? '隐藏图层' : '显示图层'}
                    onClick={() => store().toggleLayer(index)}><EyeIcon off={!layer.visible} /></button>
                </div>
              ))}
            </div>
          </section>
        )}
      />
    </aside>
  );
}
