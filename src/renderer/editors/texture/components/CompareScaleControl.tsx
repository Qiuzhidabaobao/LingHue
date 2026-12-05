import { useEffect, useState } from 'react';
import { COMPARE_SCALE_MAX, COMPARE_SCALE_MIN, normalizeCompareScale } from '../core/compare';
import { useTextureEditorStore } from '../state/editorStore';

const MIN_PERCENT = Math.round(COMPARE_SCALE_MIN * 100);
const MAX_PERCENT = Math.round(COMPARE_SCALE_MAX * 100);

/**
 * Side-by-side reference size control: percentage slider + typed percentage +
 * a one-click "same size as the texture" reset. Shared by the property panel
 * and the comparison tab.
 */
export function CompareScaleControl({ disabled = false }: { disabled?: boolean }): React.ReactElement {
  const compareScale = useTextureEditorStore((s) => s.compareScale);
  const setCompareScale = useTextureEditorStore((s) => s.setCompareScale);
  const percent = Math.round(compareScale * 100);
  const [draft, setDraft] = useState(String(percent));

  useEffect(() => {
    setDraft(String(percent));
  }, [percent]);

  const commit = (raw: string): void => {
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed)) {
      setDraft(String(percent));
      return;
    }
    const next = normalizeCompareScale(parsed / 100);
    setCompareScale(next);
    setDraft(String(Math.round(next * 100)));
  };

  return (
    <div className="lh-tex-compare-scale">
      <input
        className="lh-ws-range"
        type="range"
        min={MIN_PERCENT}
        max={MAX_PERCENT}
        step={1}
        value={percent}
        disabled={disabled}
        aria-label="对照大小百分比"
        onChange={(event) => setCompareScale(Number(event.target.value) / 100)}
      />
      <input
        className="lh-tex-compare-percent"
        type="number"
        min={MIN_PERCENT}
        max={MAX_PERCENT}
        step={1}
        value={draft}
        disabled={disabled}
        aria-label="对照大小百分比数值"
        onChange={(event) => {
          const raw = event.target.value;
          setDraft(raw);
          const parsed = Number.parseInt(raw, 10);
          if (Number.isFinite(parsed) && parsed >= MIN_PERCENT && parsed <= MAX_PERCENT) {
            setCompareScale(parsed / 100);
          }
        }}
        onBlur={() => commit(draft)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter') return;
          event.preventDefault();
          commit(draft);
          event.currentTarget.blur();
        }}
      />
      <span className="lh-tex-compare-percent-unit">%</span>
      <button
        type="button"
        className="lh-btn sm"
        disabled={disabled}
        onClick={() => setCompareScale(1)}
        title="对照显示尺寸与当前贴图一致（100%）"
      >
        等大(100%)
      </button>
    </div>
  );
}
