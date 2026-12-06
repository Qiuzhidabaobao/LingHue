import { useEffect, useRef, useState } from 'react';
import { BLEND_MODES, syncLayerCanvas, type EditorLayer } from '../model/document';
import { useTextureEditorStore } from '../state/editorStore';

function LayerThumb({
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
  return <canvas ref={canvasRef} width={28} height={28} className="lh-tex-layer-thumb" />;
}

export function LayerPanel(): React.ReactElement | null {
  const doc = useTextureEditorStore((s) => s.doc);
  const revision = useTextureEditorStore((s) => s.revision);
  const selectedLayerIds = useTextureEditorStore((s) => s.selectedLayerIds);
  const state = useTextureEditorStore.getState;
  const active = doc?.layers.find((layer) => layer.id === doc.activeLayerId) ?? null;
  const selected = new Set(selectedLayerIds);
  const [nameDraft, setNameDraft] = useState('');
  const opacityBefore = useRef<number | null>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const cancelRename = useRef(false);

  useEffect(() => {
    setNameDraft(active?.name ?? '');
    cancelRename.current = false;
  }, [active?.id, active?.name]);

  if (!doc) return null;
  const ordered = [...doc.layers].reverse();
  const frameY = doc.frameIndex * doc.frameHeight;

  const commitName = (): void => {
    if (!active) return;
    if (cancelRename.current) {
      cancelRename.current = false;
      setNameDraft(active.name);
      return;
    }
    if (nameDraft.trim() && nameDraft.trim() !== active.name) {
      state().renameLayer(active.id, nameDraft);
    } else {
      setNameDraft(active.name);
    }
  };

  const beginOpacity = (): void => {
    opacityBefore.current = active?.opacity ?? null;
  };

  const endOpacity = (): void => {
    if (!active || opacityBefore.current === null) return;
    state().commitLayerOpacity(active.id, opacityBefore.current);
    opacityBefore.current = null;
  };

  return (
    <div className="lh-tex-panel">
      <div className="lh-tex-panel-actions">
        <button className="lh-btn sm" onClick={() => state().addLayer()} title="在当前图层上方新建图层">
          ＋ 新建
        </button>
        <button className="lh-btn sm" onClick={() => state().duplicateLayer()} disabled={!active}>
          复制
        </button>
        <button
          className="lh-btn sm"
          onClick={() => state().deleteLayer()}
          disabled={doc.layers.length <= 1}
          title="删除当前图层"
        >
          删除
        </button>
        <button
          className="lh-btn sm icon"
          title="上移图层（更靠前）"
          disabled={!active}
          onClick={() => active && state().moveLayer(active.id, 1)}
        >
          ↑
        </button>
        <button
          className="lh-btn sm icon"
          title="下移图层（更靠后）"
          disabled={!active}
          onClick={() => active && state().moveLayer(active.id, -1)}
        >
          ↓
        </button>
      </div>

      <div className="lh-tex-layer-list">
        {ordered.map((layer) => (
          <div
            key={layer.id}
            className={`lh-layer-row ${selected.has(layer.id) ? 'selected' : ''} ${
              layer.id === doc.activeLayerId ? 'primary' : ''
            }`}
            onClick={(event) => {
              if (event.shiftKey) state().selectLayer(layer.id, { shift: true });
              else if (event.ctrlKey || event.metaKey) state().selectLayer(layer.id, { ctrl: true });
              else state().selectLayer(layer.id);
            }}
            title={layer.name}
          >
            <button
              className={`lh-tex-eye ${layer.visible ? 'on' : ''}`}
              title={layer.visible ? '隐藏图层' : '显示图层'}
              onClick={(event) => {
                event.stopPropagation();
                state().setLayerVisible(layer.id, !layer.visible);
              }}
            >
              {layer.visible ? '●' : '○'}
            </button>
            <LayerThumb
              layer={layer}
              revision={revision}
              frameY={frameY}
              frameHeight={doc.frameHeight}
            />
            <span className="lh-layer-name">{layer.name}</span>
            <span className="lh-tex-layer-opacity lh-mono">{Math.round(layer.opacity * 100)}%</span>
          </div>
        ))}
      </div>

      {active ? (
        <div className="lh-tex-layer-detail">
          <div className="lh-field">
            <span>图层名称</span>
            <input
              ref={nameInput}
              value={nameDraft}
              onChange={(event) => setNameDraft(event.target.value)}
              onBlur={commitName}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  nameInput.current?.blur();
                }
                if (event.key === 'Escape') {
                  cancelRename.current = true;
                  setNameDraft(active.name);
                  nameInput.current?.blur();
                }
              }}
            />
          </div>
          <div className="lh-row">
            <label>不透明度</label>
            <input
              type="range"
              min={0}
              max={100}
              value={Math.round(active.opacity * 100)}
              onPointerDown={(event) => {
                beginOpacity();
                event.currentTarget.setPointerCapture(event.pointerId);
              }}
              onPointerUp={endOpacity}
              onLostPointerCapture={endOpacity}
              onFocus={beginOpacity}
              onBlur={endOpacity}
              onChange={(event) => state().previewLayerOpacity(active.id, Number(event.target.value) / 100)}
            />
            <span className="lh-mono">{Math.round(active.opacity * 100)}%</span>
          </div>
          <div className="lh-row">
            <label>混合模式</label>
            <select
              value={active.blend}
              onChange={(event) => state().setLayerBlend(active.id, event.target.value as typeof active.blend)}
            >
              {BLEND_MODES.map((mode) => (
                <option key={mode.id} value={mode.id}>
                  {mode.label}
                </option>
              ))}
            </select>
          </div>
        </div>
      ) : null}

      <div className="lh-hint">
        普通点击单选；Shift 连选、Ctrl 多选。绘制与单层设置作用于主选中图层，
        移动 / 旋转 / 缩放作用于全部选中图层。画布按可见图层合成显示，写回项目时合并为一张 PNG。
        撤销覆盖像素与图层操作，最多 80 步。
      </div>
    </div>
  );
}
