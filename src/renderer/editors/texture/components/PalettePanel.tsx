import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ColorPicker } from '../../../components/ui/ColorPicker';
import { normalizeHex } from '../core/palette';
import { useTextureEditorStore } from '../state/editorStore';
import { useCurrentTexturePalette } from './useCurrentTexturePalette';
import { useUiStore } from '../../../store/uiStore';

/** 取色浮层的估算尺寸，用于把浮层夹在视口内。 */
const PICKER_WIDTH = 244;
const PICKER_HEIGHT = 384;
const PICKER_MARGIN = 8;

export function PalettePanel(): React.ReactElement {
  const color = useTextureEditorStore((s) => s.color);
  const palette = useTextureEditorStore((s) => s.palette);
  const recent = useTextureEditorStore((s) => s.recent);
  const { colors, canExtract } = useCurrentTexturePalette();
  const state = useTextureEditorStore.getState;
  const notify = useUiStore((s) => s.notify);
  const [hexDraft, setHexDraft] = useState(color);
  const [textOpen, setTextOpen] = useState(false);
  const [text, setText] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerPos, setPickerPos] = useState<{ left: number; top: number } | null>(null);
  const colorButtonRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setHexDraft(color);
  }, [color]);

  useEffect(() => {
    if (!pickerOpen) return;
    const isInside = (target: EventTarget | null): boolean => {
      if (!(target instanceof Node)) return false;
      return Boolean(
        popoverRef.current?.contains(target) || colorButtonRef.current?.contains(target),
      );
    };
    const onPointerDown = (event: PointerEvent): void => {
      if (!isInside(event.target)) setPickerOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setPickerOpen(false);
    };
    const close = (): void => setPickerOpen(false);
    const onScroll = (event: Event): void => {
      // 浮层内部滚动（例如窗口很矮时）不应关闭浮层。
      if (event.target instanceof Node && popoverRef.current?.contains(event.target)) return;
      close();
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [pickerOpen]);

  const openPicker = (): void => {
    const rect = colorButtonRef.current?.getBoundingClientRect();
    let left = rect ? rect.left : PICKER_MARGIN;
    let top = rect ? rect.bottom + 6 : PICKER_MARGIN;
    left = Math.max(
      PICKER_MARGIN,
      Math.min(left, window.innerWidth - PICKER_WIDTH - PICKER_MARGIN),
    );
    if (rect && top + PICKER_HEIGHT > window.innerHeight - PICKER_MARGIN) {
      top = Math.max(PICKER_MARGIN, rect.top - PICKER_HEIGHT - 6);
    }
    setPickerPos({ left, top });
    setPickerOpen(true);
  };

  const togglePicker = (): void => {
    if (pickerOpen) setPickerOpen(false);
    else openPicker();
  };

  const applyHex = (): void => {
    const normalized = normalizeHex(hexDraft);
    if (!normalized) {
      notify('warning', '颜色格式无效', '请输入 #RGB 或 #RRGGBB');
      setHexDraft(color);
      return;
    }
    state().setColor(normalized);
    setHexDraft(normalized);
  };

  const toggleText = (): void => {
    if (!textOpen) setText(state().exportPaletteText());
    setTextOpen(!textOpen);
  };

  const copyText = async (value: string): Promise<void> => {
    try {
      if (!navigator.clipboard) throw new Error('剪贴板 API 不可用');
      await navigator.clipboard.writeText(value);
      notify('success', '文本已复制');
    } catch {
      notify('warning', '复制失败，请手动选择文本复制');
    }
  };

  return (
    <div className="lh-tex-panel">
      <div className="lh-tex-current-color">
        <button
          ref={colorButtonRef}
          type="button"
          className={pickerOpen ? 'lh-tex-color-button open' : 'lh-tex-color-button'}
          onClick={togglePicker}
          title="前景色（点击打开取色器）"
          aria-label={`前景色 ${color}，点击打开取色器`}
          aria-haspopup="dialog"
          aria-expanded={pickerOpen}
        >
          <span className="lh-tex-color-chip" style={{ background: color }} />
        </button>
        <input
          className="lh-mono"
          value={hexDraft}
          onChange={(event) => setHexDraft(event.target.value)}
          onBlur={applyHex}
          onKeyDown={(event) => {
            if (event.key === 'Enter') applyHex();
          }}
          aria-label="前景色十六进制"
        />
        <button className="lh-btn sm" onClick={() => state().addPaletteColor(color)} title="把当前色加入色板">
          加入色板
        </button>
      </div>

      <div className="lh-tex-subtitle">最近使用</div>
      {recent.length === 0 ? (
        <div className="lh-hint">绘制或取色后，最近使用的颜色会出现在这里（保存到项目设置）。</div>
      ) : (
        <div className="lh-swatch-grid">
          {recent.map((hex) => (
            <button
              key={hex}
              className="lh-swatch"
              style={{ background: hex }}
              title={hex}
              onClick={() => state().setColor(hex)}
            />
          ))}
        </div>
      )}

      <div className="lh-tex-subtitle">
        色板
        <span className="lh-hint">{palette.length > 0 ? `${palette.length} 色` : ''}</span>
      </div>
      {palette.length === 0 ? (
        <div className="lh-hint">色板为空。可加入当前色，或从剪贴板 / 文本导入。</div>
      ) : (
        <div className="lh-swatch-grid">
          {palette.map((hex) => (
            <button
              key={hex}
              className="lh-swatch"
              style={{ background: hex }}
              title={`${hex}（右键移除）`}
              onClick={() => state().setColor(hex)}
              onContextMenu={(event) => {
                event.preventDefault();
                state().removePaletteColor(hex);
              }}
            />
          ))}
        </div>
      )}

      <div className="lh-tex-panel-actions wrap">
        <button className="lh-btn sm" onClick={() => state().removePaletteColor(color)} title="从色板移除当前色">
          移除当前色
        </button>
        <button className="lh-btn sm" onClick={() => void state().copyPaletteToClipboard()}>
          复制色板
        </button>
        <button className="lh-btn sm" onClick={() => void state().importPaletteFromClipboard()}>
          剪贴板导入
        </button>
        <button className="lh-btn sm" onClick={toggleText}>
          {textOpen ? '收起文本' : '文本 / JSON'}
        </button>
        <button
          className="lh-btn sm"
          onClick={() => state().clearPalette()}
          disabled={palette.length === 0}
          title="清空色板"
        >
          清空
        </button>
      </div>

      <div className="lh-tex-subtitle">当前贴图色板
        <button className="lh-btn sm" disabled={!canExtract} onClick={() => state().extractPalette()}>提取</button>
      </div>
      {colors?.length ? <div className="lh-swatch-grid">{colors.map((hex) => <button key={hex}
        className="lh-swatch" style={{ background: hex }} title={hex} aria-label={hex}
        onClick={() => state().setColor(hex)} />)}</div>
        : <div className="lh-hint">{colors ? '当前贴图没有可提取的颜色。' : '点击「提取」查看当前贴图的颜色。'}</div>}

      {textOpen ? (
        <div className="lh-field">
          <textarea
            rows={7}
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder={'#6cc07d\n#e2b455\n或 ["#6cc07d", "#e2b455"]'}
          />
          <div className="lh-tex-panel-actions">
            <button className="lh-btn sm primary" onClick={() => state().importPalette(text)}>
              应用文本
            </button>
            <button className="lh-btn sm" onClick={() => setText(state().exportPaletteText())}>
              载入当前色板
            </button>
            <button
              className="lh-btn sm"
              onClick={() => void copyText(text)}
            >
              复制文本
            </button>
          </div>
          <div className="lh-hint">每行一个 HEX，也支持逗号分隔或 JSON 数组。导入结果保存到项目设置。</div>
        </div>
      ) : null}

      <div className="lh-hint">
        色板与最近色保存在项目设置（settings.palette / settings.recentColors），切换贴图后仍保留。
      </div>

      {pickerOpen && pickerPos
        ? createPortal(
            <div
              ref={popoverRef}
              className="lh-tex-color-popover"
              style={{ left: pickerPos.left, top: pickerPos.top }}
              role="dialog"
              aria-label="取色器"
            >
              <ColorPicker
                value={color}
                onChange={(hex) => state().setColor(hex)}
                showAlpha
              />
              <div className="lh-tex-color-popover-hint">拖动取色 · 点击外部或按 Esc 关闭</div>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
