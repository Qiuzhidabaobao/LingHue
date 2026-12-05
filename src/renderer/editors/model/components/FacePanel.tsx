// Model face editing UI shared by the 元素 and 属性 sidebar pages.
//
// Parts:
//  - `FaceMultiSelect` – six-face selector with Ctrl/Shift multi-select.
//  - `FaceTexturePicker` – texture preview with a draggable marquee; dragging a
//    box writes the UV rect to every selected face (pixel-accurate).
//  - `FaceTextureActions` – mirror / delete / auto UV / clear UV / rotate UV.
//
// Numeric texture / tint / cull fields and the delete checkbox live in the
// independent 面属性 panel (`FacePropertyTable.tsx`).

import { useEffect, useRef, useState } from 'react';
import {
  FACE_NAMES,
  type FaceName,
  type JavaModel,
  type ModelElement,
  type ModelFace,
  type Vec4,
  defaultFaceUv,
  resolveFaceTexture,
} from '@shared/model/modelFormat';
import {
  clampUv,
  normalizeUv,
  textureFrameSize,
  type TextureFrameSize,
} from '@shared/model/faceUv';
import {
  useModelSession,
  useProjectTextureNames,
  useSelectedFaces,
} from '../session';
import { useTextureUrl } from './FaceTexturePreview';
import { openTextureInEditor } from './TextureThumb';

/** Design order: 北 南 东 西 顶 底 (matches the workspace mock). */
export const FACE_LABELS: Record<FaceName, string> = {
  north: '北',
  south: '南',
  east: '东',
  west: '西',
  up: '顶',
  down: '底',
};

/** Per-face preview size in the texture picker. */
const PICKER_MAX_SIZE = 232;

interface FaceEntry {
  name: FaceName;
  face: ModelFace;
}

function activeFaces(element: ModelElement | null, selected: FaceName[]): FaceEntry[] {
  if (!element) return [];
  const entries: FaceEntry[] = [];
  for (const name of selected) {
    const face = element.faces[name];
    if (face) entries.push({ name, face });
  }
  return entries;
}

function faceUv(element: ModelElement, entry: FaceEntry): Vec4 {
  return entry.face.uv ?? defaultFaceUv(entry.name, element.from, element.to);
}

// ---------------------------------------------------------------------------
// Six-face multi selector
// ---------------------------------------------------------------------------

export function FaceMultiSelect(): React.ReactElement {
  const element = useModelSession((s) => s.model?.elements?.[s.selectedElement] ?? null);
  const selectedFaces = useSelectedFaces();
  const selectFace = useModelSession((s) => s.selectFace);
  const toggleFace = useModelSession((s) => s.toggleFace);
  const toggleAll = useModelSession((s) => s.toggleSelectAllFaces);
  const allSelected = selectedFaces.length === FACE_NAMES.length;

  return (
    <div className="lh-mws-face-row" role="group" aria-label="面方向（可多选）">
      {FACE_NAMES.map((faceName) => {
        const on = selectedFaces.includes(faceName);
        const enabled = Boolean(element?.faces[faceName]);
        return (
          <button
            key={faceName}
            type="button"
            aria-pressed={on}
            className={`lh-mws-face-chip${on ? ' is-active' : ''}${enabled ? '' : ' is-missing'}`}
            title={`${FACE_LABELS[faceName]}面（${enabled ? '已启用' : '未启用'}）· Ctrl / Shift 点击多选`}
            onClick={(event) => {
              if (event.ctrlKey || event.metaKey || event.shiftKey) toggleFace(faceName);
              else selectFace(faceName);
            }}
          >
            {FACE_LABELS[faceName]}
            {enabled ? null : <i className="lh-mws-face-mark" aria-hidden="true" />}
          </button>
        );
      })}
      <button
        type="button"
        className={`lh-mws-face-all${allSelected ? ' is-active' : ''}`}
        title={allSelected ? '取消全选（保留主选面）' : '选中全部 6 个面一起调整'}
        aria-pressed={allSelected}
        onClick={toggleAll}
      >
        {allSelected ? '取消' : '全选'}
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Texture marquee picker
// ---------------------------------------------------------------------------

type Corner = 'nw' | 'ne' | 'sw' | 'se';

interface CornerPoint {
  corner: Corner;
  x: number;
  y: number;
}

interface DragState {
  /** The opposite corner stays fixed while dragging. */
  anchor: [number, number];
  pointerId: number;
}

function cornerAt(uv: Vec4, point: [number, number]): CornerPoint | null {
  const rect = normalizeUv(uv);
  const corners: CornerPoint[] = [
    { corner: 'nw', x: rect.x, y: rect.y },
    { corner: 'ne', x: rect.x + rect.width, y: rect.y },
    { corner: 'sw', x: rect.x, y: rect.y + rect.height },
    { corner: 'se', x: rect.x + rect.width, y: rect.y + rect.height },
  ];
  let best: CornerPoint | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const corner of corners) {
    const distance = Math.hypot(point[0] - corner.x, point[1] - corner.y);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = corner;
    }
  }
  // Handle size shrinks for tiny selections so the whole box stays draggable.
  const threshold = Math.max(0.9, Math.min(2.2, Math.min(rect.width, rect.height) * 0.4));
  return bestDistance <= threshold ? best : null;
}

function oppositeCorner(uv: Vec4, corner: Corner): [number, number] {
  const rect = normalizeUv(uv);
  switch (corner) {
    case 'nw':
      return [rect.x + rect.width, rect.y + rect.height];
    case 'ne':
      return [rect.x, rect.y + rect.height];
    case 'sw':
      return [rect.x + rect.width, rect.y];
    case 'se':
    default:
      return [rect.x, rect.y];
  }
}

/**
 * Big texture preview with a marquee box. Dragging draws the region that will be
 * mapped onto the selected face(s); corners resize an existing box.
 */
export function FaceTexturePicker(): React.ReactElement {
  const model = useModelSession((s) => s.model);
  const selectedElement = useModelSession((s) => s.selectedElement);
  const selectedFace = useModelSession((s) => s.selectedFace);
  const selectedFaces = useSelectedFaces();
  const effectiveTextures = useModelSession((s) => s.effectiveTextures);
  const textureEpoch = useModelSession((s) => s.textureEpoch);
  const mutateModel = useModelSession((s) => s.mutateModel);

  const element = model?.elements?.[selectedElement] ?? null;
  const selectedEntries = activeFaces(element, selectedFaces);
  // Fall back to the first enabled selected face if the primary one was deleted.
  const primaryEntry =
    selectedEntries.find((entry) => entry.name === selectedFace) ?? selectedEntries[0] ?? null;
  const primary = primaryEntry?.face ?? null;
  const resolved = primary ? resolveFaceTexture(primary.texture, effectiveTextures) : null;
  const { url, state } = useTextureUrl(resolved, textureEpoch);

  const [natural, setNatural] = useState<{ url: string; width: number; height: number } | null>(null);
  const [draft, setDraft] = useState<Vec4 | null>(null);
  const draftRef = useRef<Vec4 | null>(null);
  const dragRef = useRef<DragState | null>(null);

  useEffect(() => {
    // A new blob URL gets a fresh selection; its dimensions arrive via onLoad.
    setDraft(null);
    draftRef.current = null;
  }, [url]);

  useEffect(() => {
    // Switching faces keeps the decoded image, but drops the in-progress box.
    setDraft(null);
    draftRef.current = null;
  }, [selectedFace, selectedElement]);

  const naturalSize = natural && natural.url === url ? natural : null;
  const frame: TextureFrameSize | null = naturalSize
    ? textureFrameSize(naturalSize.width, naturalSize.height)
    : null;
  const appliedUv: Vec4 | null =
    element && primaryEntry ? faceUv(element, primaryEntry) : null;
  const displayUv = draft ?? appliedUv;
  const selection = displayUv ? normalizeUv(displayUv) : null;

  const updateDraft = (value: Vec4 | null): void => {
    draftRef.current = value;
    setDraft(value);
  };

  const pointFromEvent = (event: React.PointerEvent<HTMLDivElement>): [number, number] | null => {
    if (!frame) return null;
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const rawU = clampUv(((event.clientX - rect.left) / rect.width) * 16);
    const rawV = clampUv(((event.clientY - rect.top) / rect.height) * 16);
    // Snap to the nearest texture pixel so the UV quad maps exactly.
    const u = (Math.round((rawU / 16) * frame.frameWidth) / frame.frameWidth) * 16;
    const v = (Math.round((rawV / 16) * frame.frameHeight) / frame.frameHeight) * 16;
    return [clampUv(u), clampUv(v)];
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0 || !frame || !primary) return;
    const point = pointFromEvent(event);
    if (!point) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const current = displayUv;
    const corner = current ? cornerAt(current, point) : null;
    if (current && corner) {
      dragRef.current = {
        anchor: oppositeCorner(current, corner.corner),
        pointerId: event.pointerId,
      };
    } else {
      dragRef.current = { anchor: point, pointerId: event.pointerId };
      updateDraft([point[0], point[1], point[0], point[1]]);
    }
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const point = pointFromEvent(event);
    if (!point) return;
    const [ax, ay] = drag.anchor;
    updateDraft([
      Math.min(ax, point[0]),
      Math.min(ay, point[1]),
      Math.max(ax, point[0]),
      Math.max(ay, point[1]),
    ]);
  };

  const endDrag = (event: React.PointerEvent<HTMLDivElement>, commit: boolean): void => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    const uv = draftRef.current;
    updateDraft(null);
    if (!commit || !uv) return;
    const rect = normalizeUv(uv);
    // A plain click should not shrink the selection to a zero-sized box.
    if (rect.width < 0.25 || rect.height < 0.25) return;
    const faces = useModelSession.getState().selectedFaces;
    mutateModel(
      (draftModel) => {
        const target = draftModel.elements?.[selectedElement];
        if (!target) return;
        for (const name of faces) {
          const face = target.faces[name];
          if (face) face.uv = [uv[0], uv[1], uv[2], uv[3]];
        }
      },
      `sidebar-face-marquee-${selectedElement}-${selectedFace}-${Date.now()}`,
    );
  };

  const ratio = frame ? frame.frameWidth / frame.frameHeight : 1;
  const frameStyle: React.CSSProperties = {
    aspectRatio: `${frame ? frame.frameWidth : 1} / ${frame ? frame.frameHeight : 1}`,
    maxWidth: `${Math.round(PICKER_MAX_SIZE * Math.min(1, ratio))}px`,
  };
  const imageStyle: React.CSSProperties =
    frame && naturalSize
      ? {
          width: `${(naturalSize.width / frame.frameWidth) * 100}%`,
          height: `${(naturalSize.height / frame.frameHeight) * 100}%`,
        }
      : { width: '100%', height: '100%' };

  return (
    <div className="lh-mws-picker">
      <div className="lh-mws-pick-head">
        <span className="lh-mws-pick-title">贴图选区</span>
        <span className="lh-mws-pick-meta" title={resolved ?? undefined}>
          {frame && naturalSize
            ? `${resolved ?? '贴图'} · ${naturalSize.width}×${naturalSize.height} · ${frame.frameCount} 帧${
                frame.frameCount > 1 ? '（显示第 1 帧）' : ''
              }`
            : resolved
              ? '读取贴图…'
              : '无贴图'}
        </span>
        <button
          type="button"
          className="lh-mws-icon-btn"
          disabled={!resolved}
          title="在贴图编辑器中打开"
          onClick={() => {
            if (resolved) openTextureInEditor(resolved);
          }}
        >
          ↗
        </button>
      </div>

      <div className={`lh-mws-pick-stage${url ? ' is-ready' : ''}`}>
        <div
          className="lh-mws-pick-frame"
          style={frameStyle}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={(event) => endDrag(event, true)}
          onPointerCancel={(event) => endDrag(event, false)}
          role="img"
          aria-label="贴图选区：拖拽框选要映射到当前面的区域"
        >
          {url ? (
            <img
              src={url}
              alt={resolved ?? '面贴图'}
              draggable={false}
              style={{ ...imageStyle, opacity: naturalSize ? 1 : 0 }}
              onLoad={(event) => {
                const image = event.currentTarget;
                if (image.naturalWidth > 0 && image.naturalHeight > 0 && url) {
                  setNatural({ url, width: image.naturalWidth, height: image.naturalHeight });
                }
              }}
            />
          ) : state === 'loading' ? (
            <span className="lh-mws-pick-note">读取贴图…</span>
          ) : state === 'missing' ? (
            <span className="lh-mws-pick-note">贴图缺失</span>
          ) : (
            <span className="lh-mws-pick-note">无贴图</span>
          )}
          {url ? <div className="lh-mws-pick-grid" aria-hidden="true" /> : null}
          {selection && frame ? (
            <div
              className={`lh-mws-pick-sel${draft ? ' is-dragging' : ''}`}
              style={{
                left: `${(selection.x / 16) * 100}%`,
                top: `${(selection.y / 16) * 100}%`,
                width: `${(selection.width / 16) * 100}%`,
                height: `${(selection.height / 16) * 100}%`,
              }}
            >
              {(['nw', 'ne', 'sw', 'se'] as const).map((corner) => (
                <span key={corner} className={`lh-mws-pick-handle is-${corner}`} aria-hidden="true" />
              ))}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 贴图 panel — icon toolbar (mirror / delete / auto / clear / rotate UV)
// ---------------------------------------------------------------------------

const ACTION_ICON_PROPS = {
  width: 15,
  height: 15,
  viewBox: '0 0 16 16',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.4,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
} as const;

function MirrorHorizontalIcon(): React.ReactElement {
  return (
    <svg {...ACTION_ICON_PROPS} aria-hidden="true">
      <path d="M8 2.5v11" strokeDasharray="2 2" />
      <path d="M2 5.5 4.5 8 2 10.5M14 5.5 11.5 8 14 10.5" />
      <path d="M2 8h4.5M14 8H9.5" />
    </svg>
  );
}

function MirrorVerticalIcon(): React.ReactElement {
  return (
    <svg {...ACTION_ICON_PROPS} aria-hidden="true">
      <path d="M2.5 8h11" strokeDasharray="2 2" />
      <path d="M5.5 2 8 4.5 10.5 2M5.5 14 8 11.5 10.5 14" />
      <path d="M8 2v4.5M8 14V9.5" />
    </svg>
  );
}

function DeleteFaceIcon(): React.ReactElement {
  return (
    <svg {...ACTION_ICON_PROPS} aria-hidden="true">
      <path d="M2.5 4.5h11M6 4.5V3h4v1.5M4 4.5l.7 8.2h6.6L12 4.5" />
      <path d="M6.5 7v3.5M9.5 7v3.5" />
    </svg>
  );
}

function AutoUvIcon(): React.ReactElement {
  return (
    <svg {...ACTION_ICON_PROPS} aria-hidden="true">
      <rect x="2.5" y="2.5" width="11" height="11" rx="1" />
      <path d="M2.5 8h11M8 2.5v11" strokeDasharray="2 1.5" />
      <path d="M5 5.2h2M9 10.8h2" />
    </svg>
  );
}

function ClearUvIcon(): React.ReactElement {
  return (
    <svg {...ACTION_ICON_PROPS} aria-hidden="true">
      <path d="M2.5 13h11" />
      <path d="m4 10.5 6-6 1.5 1.5-6 6H4zM8 12h3" />
    </svg>
  );
}

function RotateUvIcon(): React.ReactElement {
  return (
    <svg {...ACTION_ICON_PROPS} aria-hidden="true">
      <path d="M3 8a5 5 0 1 0 1.6-3.7" />
      <path d="M3 3.2v3h3" />
    </svg>
  );
}

/**
 * The 贴图 panel is intentionally self-contained: the six face chips, the
 * texture marquee and this toolbar. Numeric UV / tint / cull / delete controls
 * live in 面属性, so the two panels do not duplicate each other.
 */
export function FaceTextureActions(): React.ReactElement {
  const model = useModelSession((s) => s.model);
  const selectedElement = useModelSession((s) => s.selectedElement);
  const selectedFace = useModelSession((s) => s.selectedFace);
  const selectedFaces = useSelectedFaces();
  const mutateModel = useModelSession((s) => s.mutateModel);

  const element = model?.elements?.[selectedElement] ?? null;
  const entries = activeFaces(element, selectedFaces);
  const primary = entries.find((entry) => entry.name === selectedFace) ?? entries[0] ?? null;
  const rotation = primary?.face.rotation ?? 0;
  const disabled = entries.length === 0;

  const patchFaces = (mutator: (face: ModelFace, name: FaceName, element: ModelElement) => void, suffix: string): void => {
    if (!element || entries.length === 0) return;
    mutateModel((draftModel) => {
      const target = draftModel.elements?.[selectedElement];
      if (!target) return;
      for (const name of selectedFaces) {
        const face = target.faces[name];
        if (face) mutator(face, name, target);
      }
    }, `sidebar-face-${suffix}-${selectedElement}-${selectedFaces.join('-')}`);
  };

  const mirror = (axis: 'horizontal' | 'vertical'): void => {
    patchFaces((face, name, target) => {
      const uv = face.uv ?? defaultFaceUv(name, target.from, target.to);
      face.uv =
        axis === 'horizontal'
          ? [uv[2], uv[1], uv[0], uv[3]]
          : [uv[0], uv[3], uv[2], uv[1]];
    }, `mirror-${axis}`);
  };

  const deleteFaces = (): void => {
    if (!element) return;
    mutateModel((draftModel) => {
      const target = draftModel.elements?.[selectedElement];
      if (!target) return;
      for (const name of selectedFaces) delete target.faces[name];
    }, `face-delete-${selectedElement}-${selectedFaces.join('-')}`);
  };

  const autoUv = (): void => {
    patchFaces((face, name, target) => {
      face.uv = defaultFaceUv(name, target.from, target.to);
    }, 'auto-uv');
  };

  const clearUv = (): void => {
    patchFaces((face) => {
      delete face.uv;
    }, 'clear-uv');
  };

  const rotateUv = (value: number): void => {
    patchFaces((face) => {
      if (value === 0) delete face.rotation;
      else face.rotation = value as 90 | 180 | 270;
    }, 'rotate-uv');
  };

  return (
    <div className="lh-mws-face-actions" role="toolbar" aria-label="贴图操作">
      <button
        type="button"
        className="lh-mws-face-action"
        disabled={disabled}
        title="横向镜像 UV（左右翻转）"
        aria-label="横向镜像 UV"
        onClick={() => mirror('horizontal')}
      >
        <MirrorHorizontalIcon />
      </button>
      <button
        type="button"
        className="lh-mws-face-action"
        disabled={disabled}
        title="竖向镜像 UV（上下翻转）"
        aria-label="竖向镜像 UV"
        onClick={() => mirror('vertical')}
      >
        <MirrorVerticalIcon />
      </button>
      <button
        type="button"
        className="lh-mws-face-action is-danger"
        disabled={disabled}
        title="删除选中面（可在面属性中重新启用）"
        aria-label="删除选中面"
        onClick={deleteFaces}
      >
        <DeleteFaceIcon />
      </button>
      <span className="lh-mws-face-action-sep" aria-hidden="true" />
      <button
        type="button"
        className="lh-mws-face-action"
        disabled={disabled}
        title="自动 UV（按元素尺寸推导）"
        aria-label="自动 UV"
        onClick={autoUv}
      >
        <AutoUvIcon />
      </button>
      <button
        type="button"
        className="lh-mws-face-action"
        disabled={disabled}
        title="清除 UV（交给游戏自动推导）"
        aria-label="清除 UV"
        onClick={clearUv}
      >
        <ClearUvIcon />
      </button>
      <label className={`lh-mws-uv-rotate${disabled ? ' is-disabled' : ''}`} title="旋转选中面的 UV">
        <RotateUvIcon />
        <input
          type="range"
          min={0}
          max={270}
          step={90}
          value={rotation}
          disabled={disabled}
          aria-label="旋转 UV"
          onChange={(event) => rotateUv(Number(event.target.value))}
        />
        <span className="lh-mws-uv-rotate-value lh-mono">{rotation}°</span>
      </label>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Composed section (贴图 panel)
// ---------------------------------------------------------------------------

export function FacePanel(): React.ReactElement {
  const element = useModelSession((s) => s.model?.elements?.[s.selectedElement] ?? null);

  if (!element) {
    return (
      <div className="lh-mws-facepanel">
        <div className="lh-mws-empty-inline">在元素列表中选择一个元素，即可框选贴图并编辑面属性。</div>
      </div>
    );
  }

  return (
    <div className="lh-mws-facepanel">
      <FaceMultiSelect />
      <FaceTexturePicker />
      <FaceTextureActions />
    </div>
  );
}
