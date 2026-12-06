import { useEffect, useState } from 'react';
import { normalizeHex } from '../core/palette';
import { normalizeGradientAngle } from '../core/gradient';
import { useTextureEditorStore } from '../state/editorStore';
import { useUiStore } from '../../../store/uiStore';

/**
 * Gradient fill settings, rendered on the canvas board (top-right overlay).
 * Only visible while the gradient tool is active; the solid fill tool keeps the
 * existing one-click behaviour and hides this panel.
 */
export function GradientPanel(): React.ReactElement | null {
  const activeTool = useUiStore((s) => s.activeTool);
  const setActiveTool = useUiStore((s) => s.setActiveTool);
  const gradient = useTextureEditorStore((s) => s.gradient);
  const setGradient = useTextureEditorStore((s) => s.setGradient);
  const state = useTextureEditorStore.getState;

  if (activeTool !== 'gradient') return null;

  const cssAngle = (normalizeGradientAngle(gradient.angle) + 90) % 360;

  return (
    <div
      className="lh-tex-gradient-panel"
      role="dialog"
      aria-label="渐变填充设置"
      onPointerDown={(event) => event.stopPropagation()}
      onWheel={(event) => event.stopPropagation()}
    >
      <div className="lh-tex-gradient-head">
        <span className="lh-tex-gradient-title">渐变填充</span>
        <div className="lh-tex-gradient-modes" role="group" aria-label="填充模式">
          <button
            type="button"
            className="lh-tex-gradient-mode"
            onClick={() => setActiveTool('fill')}
            title="切换为纯色填充 (G)"
          >
            纯色
          </button>
          <button
            type="button"
            className="lh-tex-gradient-mode active"
            onClick={() => setActiveTool('gradient')}
            aria-pressed="true"
            title="渐变填充 (Shift+G)"
          >
            渐变
          </button>
        </div>
      </div>

      <GradientColorField
        label="起点"
        value={gradient.from}
        onChange={(hex) => setGradient({ from: hex })}
      />
      <GradientColorField
        label="终点"
        value={gradient.to}
        onChange={(hex) => setGradient({ to: hex })}
      />

      <div className="lh-tex-gradient-row">
        <span className="lh-tex-gradient-label">角度</span>
        <input
          className="lh-ws-range"
          type="range"
          min={0}
          max={359}
          step={1}
          value={Math.round(gradient.angle)}
          onChange={(event) => setGradient({ angle: Number(event.target.value) })}
          aria-label="渐变角度"
        />
        <input
          className="lh-tex-gradient-number"
          type="number"
          min={0}
          max={359}
          step={1}
          value={Math.round(gradient.angle)}
          onChange={(event) => {
            const value = Number(event.target.value);
            if (Number.isFinite(value)) setGradient({ angle: value });
          }}
          aria-label="渐变角度数值"
        />
        <span className="lh-tex-gradient-unit">°</span>
      </div>

      <div
        className="lh-tex-gradient-preview"
        style={{ backgroundImage: `linear-gradient(${cssAngle}deg, ${gradient.from}, ${gradient.to})` }}
        aria-hidden="true"
      />

      <div className="lh-tex-gradient-actions">
        <button
          type="button"
          className="lh-btn sm"
          title="交换起点与终点颜色"
          onClick={() => setGradient({ from: gradient.to, to: gradient.from })}
        >
          反转
        </button>
        <button
          type="button"
          className="lh-btn sm"
          title="按当前角度填充选区（没有选区时填充整个当前帧）"
          onClick={() => state().gradientByAngle()}
        >
          按角度填充
        </button>
      </div>

      <div className="lh-tex-gradient-hint">
        在画布上拖动：起点为第一色、终点为第二色；单击则按上方角度填充选区 / 当前帧。
      </div>
    </div>
  );
}

function GradientColorField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange(hex: string): void;
}): React.ReactElement {
  const [draft, setDraft] = useState(value);

  useEffect(() => {
    setDraft(value);
  }, [value]);

  const commit = (): void => {
    const normalized = normalizeHex(draft);
    if (!normalized) {
      setDraft(value);
      return;
    }
    if (normalized !== value) onChange(normalized);
  };

  return (
    <label className="lh-tex-gradient-row">
      <span className="lh-tex-gradient-label">{label}</span>
      <input
        className="lh-tex-gradient-color"
        type="color"
        value={normalizeHex(value) ?? '#000000'}
        onChange={(event) => onChange(event.target.value)}
        aria-label={`${label}颜色`}
      />
      <input
        className="lh-tex-gradient-hex"
        type="text"
        value={draft}
        maxLength={7}
        spellCheck={false}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key !== 'Enter') return;
          event.preventDefault();
          commit();
          event.currentTarget.blur();
        }}
        aria-label={`${label}颜色 HEX`}
      />
    </label>
  );
}
