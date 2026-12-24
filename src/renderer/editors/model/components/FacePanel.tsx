// Model face editing UI shared by the 元素 and 属性 sidebar pages.
//
// Parts:
//  - `FaceMultiSelect` – six-face selector with Ctrl/Shift multi-select.
//  - `FaceTexturePicker` – texture preview with a draggable marquee; dragging a
//    box writes the UV rect to every selected face (pixel-accurate), dragging
//    inside an existing box moves it, and its edges and corners resize it.
//  - `FaceTextureActions` – mirror / delete / auto UV / clear UV / rotate UV.
//
// Numeric texture / tint / cull fields and the delete checkbox live in the
// independent 面属性 panel (`FacePropertyTable.tsx`).

import { useEffect, useRef, useState } from 'react';
import {
  FACE_NAMES,
  type FaceName,
  type ModelElement,
  type ModelFace,
  type Vec4,
  defaultFaceUv,
  resolveFaceTexture,
} from '@shared/model/modelFormat';
import {
  clampUv,
  normalizeUv,
  resizeUv,
  textureFrameSize,
  translateUv,
  MIN_UV_GRIP_SIZE,
  uvHitTest,
  UV_HANDLES,
  type UvHandle,
  type TextureFrameSize,
} from '@shared/model/faceUv';
import {
  useModelSession,
  editFaceMapping,
  useSelectedFaces,
} from '../session';
import { useTextureUrl } from './FaceTexturePreview';
import { openTextureInEditor } from './TextureThumb';
import { primaryMapping, type SyncField } from '../faceSelection';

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
  const enabledFaces = FACE_NAMES.filter(name => element?.faces[name]);
  const allSelected = enabledFaces.length > 1 && enabledFaces.every(name => selectedFaces.includes(name));

  return (
    <><div className="lh-mws-face-row" role="group" aria-label="面方向（可多选）">
      {FACE_NAMES.map((faceName) => {
        const on = selectedFaces.includes(faceName);
        const enabled = Boolean(element?.faces[faceName]);
        return (
          <button
            key={faceName}
            type="button"
            aria-pressed={on}
            data-face-name={faceName}
            className={`lh-mws-face-chip${on ? ' is-active' : ''}${enabled ? '' : ' is-missing'}${selectedFaces.length > 1 && faceName === selectedFaces[0] ? ' is-primary' : ''}`}
            title={enabled ? `${FACE_LABELS[faceName]}面 · Ctrl / Shift 多选` : '该面未启用，可在面属性中恢复'}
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
        disabled={enabledFaces.length < 2}
        title={allSelected ? '仅保留主面选中' : '全选已启用的面'}
        aria-pressed={allSelected}
        onClick={toggleAll}
      >
        {allSelected ? '取消' : '全选'}
      </button>
    </div>
    {element && selectedFaces.length > 1 && (
      <div className="lh-mws-face-row" role="group" aria-label="将主面属性复制到其他选中面">
        {([['texture','同步贴图'],['uv','同步 UV'],['both','全部同步']] as [SyncField,string][]).map(([field,label]) =>
          <button key={field} type="button" className="lh-btn sm" style={{ flex: 1, paddingInline: 3 }}
            title={`将${FACE_LABELS[selectedFaces[0]]}面的${field === 'texture' ? '贴图' : field === 'uv' ? 'UV 和旋转' : '贴图、UV 和旋转'}复制给其他选中面，可撤销`}
            onClick={()=>editFaceMapping(primaryMapping(element,selectedFaces[0],field),selectedFaces.slice(1))}>
            {label}
          </button>)}
      </div>
    )}</>
  );
}

// ---------------------------------------------------------------------------
// Texture marquee picker
// ---------------------------------------------------------------------------

type DragState = { pointerId: number } & (
  | { mode: 'create'; anchor: [number, number] }
  | { mode: 'resize'; start: [number, number]; startUv: Vec4; handle: UvHandle }
  | { mode: 'move'; start: [number, number]; startUv: Vec4 }
);

const HANDLE_CURSORS: Record<UvHandle, string> = {
  nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize',
  n: 'ns-resize', s: 'ns-resize', w: 'ew-resize', e: 'ew-resize',
};

export function FaceTexturePicker(): React.ReactElement {
  const model = useModelSession((s) => s.model);
  const selectedElement = useModelSession((s) => s.selectedElement);
  const selectedFace = useModelSession((s) => s.selectedFace);
  const selectedFaces = useSelectedFaces();
  const effectiveTextures = useModelSession((s) => s.effectiveTextures);
  const textureEpoch = useModelSession((s) => s.textureEpoch);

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
  const [cursor, setCursorState] = useState('crosshair');
  const draftRef = useRef<Vec4 | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const cursorRef = useRef('crosshair');

  /** Hover changes should not re-render the picker unless the cursor changes. */
  const setCursor = (next: string): void => {
    if (cursorRef.current === next) return;
    cursorRef.current = next;
    setCursorState(next);
  };

  useEffect(() => {
    dragRef.current = null;
    draftRef.current = null;
    setDraft(null);
    setCursor('crosshair');
  }, [url, selectedFaces, selectedElement, model]);

  useEffect(() => {
    const cancel = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !dragRef.current) return;
      event.preventDefault();
      event.stopPropagation();
      dragRef.current = null;
      updateDraft(null);
      setCursor('crosshair');
    };
    window.addEventListener('keydown', cancel, true);
    return () => window.removeEventListener('keydown', cancel, true);
  }, []);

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

  const pointFromEvent = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!frame) return null;
    const host = event.currentTarget;
    const rect = host.getBoundingClientRect();
    const width = host.clientWidth;
    const height = host.clientHeight;
    if (!width || !height) return null;
    const u = ((event.clientX - rect.left - host.clientLeft) / width) * 16;
    const v = ((event.clientY - rect.top - host.clientTop) / height) * 16;
    const raw: [number, number] = [u, v];
    const snap = (value: number, size: number) => Math.round(value * size / 16) * 16 / size;
    const point: [number, number] = [clampUv(snap(u, frame.frameWidth)), clampUv(snap(v, frame.frameHeight))];
    const action = appliedUv && !event.altKey ? uvHitTest(appliedUv, raw, width, height) : 'create';
    const cursor = action === 'move' ? 'move' : action === 'create' ? 'crosshair' : HANDLE_CURSORS[action];
    return { point, raw, action, cursor };
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0 || dragRef.current || !appliedUv) return;
    const hit = pointFromEvent(event);
    if (!hit) return;
    event.preventDefault();
    const { pointerId } = event;
    event.currentTarget.setPointerCapture(pointerId);
    setCursor(hit.cursor);
    if (hit.action === 'create') {
      dragRef.current = { mode: 'create', anchor: hit.point, pointerId };
    } else if (hit.action === 'move') {
      dragRef.current = { mode: 'move', start: hit.raw, startUv: appliedUv, pointerId };
    } else {
      dragRef.current = { mode: 'resize', start: hit.raw, startUv: appliedUv, handle: hit.action, pointerId };
    }
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current;
    const hit = pointFromEvent(event);
    if (!hit || !frame) return;
    if (!drag) {
      setCursor(hit.cursor);
      return;
    }
    if (drag.pointerId !== event.pointerId) return;
    const { point } = hit;
    if (drag.mode !== 'create') {
      const dx = hit.raw[0] - drag.start[0];
      const dy = hit.raw[1] - drag.start[1];
      updateDraft(drag.mode === 'resize'
        ? resizeUv(drag.startUv, drag.handle, [dx, dy], frame)
        : translateUv(drag.startUv,
            Math.round(dx * frame.frameWidth / 16) * 16 / frame.frameWidth,
            Math.round(dy * frame.frameHeight / 16) * 16 / frame.frameHeight));
      return;
    }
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
    setCursor('crosshair');
    if (!commit || !uv || uv[0] === uv[2] || uv[1] === uv[3]) return;
    if (appliedUv && uv.every((value, i) => value === appliedUv[i])) return;
    editFaceMapping({ uv });
  };

  const ratio = frame ? frame.frameWidth / frame.frameHeight : 1;
  const frameStyle: React.CSSProperties = {
    aspectRatio: `${frame ? frame.frameWidth : 1} / ${frame ? frame.frameHeight : 1}`,
    maxWidth: `calc(clamp(152px, 100cqh - 140px, ${PICKER_MAX_SIZE}px) * ${Math.min(1, ratio)})`,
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
          // Drop marker: `useModelAssetDrop` reads the closest `[data-face-name]`
          // and binds the dropped texture to exactly this displayed face. With a
          // multi-face selection the UV area edits every selected face, so the
          // marker is omitted and the drop applies to the whole selection.
          data-face-name={
            selectedFaces.length === 1 && primaryEntry ? primaryEntry.name : undefined
          }
          style={{ ...frameStyle, cursor }}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={(event) => endDrag(event, true)}
          onPointerCancel={(event) => endDrag(event, false)}
          onLostPointerCapture={(event) => endDrag(event, false)}
          onPointerLeave={() => {
            if (!dragRef.current) setCursor('crosshair');
          }}
          onDoubleClick={() => {
            // Round 2 M1: double-click enters the texture painter for this face.
            if (resolved) openTextureInEditor(resolved);
          }}
          role="img"
          aria-label="贴图选区，拖动四边或四角调整范围，框内拖动平移"
          title="拖边缩放 · 框内平移 · Alt 重画 · Esc 取消 · 双击编辑"
        >
          {url ? (
            <div className="lh-mws-pick-image"><img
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
            /></div>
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
              <div className="lh-mws-pick-grips" aria-hidden="true"
                style={{ minWidth: MIN_UV_GRIP_SIZE, minHeight: MIN_UV_GRIP_SIZE }}>
                {UV_HANDLES.map(handle => (
                  <span key={handle} className={`lh-mws-pick-handle is-${handle}`} />
                ))}
              </div>
            </div>
          ) : null}
        </div>
      </div>
      {frame && selection && primaryEntry && (
        <div className="lh-mws-pick-status">
          <span>{selectedEntries.length > 1
            ? `主面 · ${FACE_LABELS[primaryEntry.name]}　已选 ${selectedEntries.length} 面`
            : 'Alt 拖动重画选区'}</span>
          <span className="lh-mono" title="选区左上角坐标和宽高（像素）">
            {Math.round(selection.x * frame.frameWidth / 16)}, {Math.round(selection.y * frame.frameHeight / 16)}
            {' · '}{Math.round(selection.width * frame.frameWidth / 16)}×{Math.round(selection.height * frame.frameHeight / 16)} px
          </span>
        </div>
      )}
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

  const mirror = (axis: 'horizontal' | 'vertical'): void => {
    if (!element || !primary) return;
    const [u, v, u2, v2] = faceUv(element, primary);
    editFaceMapping({ uv: axis === 'horizontal' ? [u2, v, u, v2] : [u, v2, u2, v] });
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
    if (element && primary) editFaceMapping({ uv: defaultFaceUv(primary.name, element.from, element.to) });
  };

  const clearUv = (): void => {
    // Implicit UVs differ by face, so reset a group to the whole sprite.
    editFaceMapping({ uv: entries.length > 1 ? [0, 0, 16, 16] : null });
  };

  const rotateUv = (value: number): void => {
    editFaceMapping({ rotation: value as ModelFace['rotation'] }, selectedFaces,
      `rotate-uv-${selectedElement}-${selectedFaces.join('-')}`);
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
        title={entries.length > 1 ? '按主面尺寸同步 UV' : '按元素尺寸生成 UV'}
        aria-label="自动 UV"
        onClick={autoUv}
      >
        <AutoUvIcon />
      </button>
      <button
        type="button"
        className="lh-mws-face-action"
        disabled={disabled}
        title={entries.length > 1 ? '将选中面的 UV 重置为整张贴图' : '清除 UV（交给游戏自动推导）'}
        aria-label={entries.length > 1 ? '重置为整张贴图' : '清除 UV'}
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
        <div className="lh-mws-empty-inline">选择元素后编辑贴图和面属性。</div>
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
