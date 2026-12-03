// 软件内自绘 HSV 取色器：饱和度/明度方块 + 竖直色相条 + 十六进制输入 + 可选透明度。
// 颜色转换函数放在本文件顶部并导出，测试可以直接引用（不依赖 DOM）。
//
// 透明度说明：showAlpha 为 true 时，alpha 只用于取色器内部的棋盘格预览；
// onChange / onCommit 始终返回 #rrggbb（项目 store 只接受 6 位 HEX）。
// 如果将来需要 #rrggbbaa，可在 emit 处把 alpha 拼到 hex 末尾，但调用方要先支持 8 位。
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import './colorPicker.css';

export interface ColorPickerProps {
  /** 当前颜色，格式为 `#rrggbb`。 */
  value: string;
  /** 拖动 / 输入过程中持续回调，格式为 `#rrggbb`。 */
  onChange(hex: string): void;
  /** 松开指针 / 确认输入时回调（可选），格式为 `#rrggbb`。 */
  onCommit?(hex: string): void;
  /** 是否显示 0–255 透明度滑条（默认 false）。 */
  showAlpha?: boolean;
  className?: string;
}

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

export interface Hsv {
  /** 色相 0–360（360 视同 0）。 */
  h: number;
  /** 饱和度 0–1。 */
  s: number;
  /** 明度 0–1。 */
  v: number;
}

/** 常用 MC 风格预设色（16 色，一行 8 个）。 */
export const COLOR_PICKER_PRESETS: readonly string[] = [
  '#ffffff',
  '#d8d8d8',
  '#a0a0a0',
  '#5a5a5a',
  '#1d1d1d',
  '#000000',
  '#e2686c',
  '#e2b455',
  '#6cc07d',
  '#4a90d9',
  '#8b5cf6',
  '#2f9e8f',
  '#b06b4a',
  '#f2c94c',
  '#3a6ea5',
  '#c74fd1',
];

const HEX_PATTERN = /^#?([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function clamp01(value: number): number {
  return clamp(value, 0, 1);
}

/** 把任意色相折算到 [0, 360)，负数和超过 360 的值都能安全处理。 */
export function wrapHue(hue: number): number {
  if (!Number.isFinite(hue)) return 0;
  const wrapped = hue % 360;
  return wrapped < 0 ? wrapped + 360 : wrapped;
}

/** 解析 `#rgb` / `#rrggbb` / `#rrggbbaa`（`#` 可省略，也接受 `0x` 前缀）；非法返回 null。 */
function parseHex(input: string): Rgb | null {
  if (typeof input !== 'string') return null;
  const match = HEX_PATTERN.exec(input.trim().replace(/^0x/i, ''));
  if (!match) return null;
  let digits = match[1].toLowerCase();
  if (digits.length === 3) {
    digits = digits
      .split('')
      .map((char) => char + char)
      .join('');
  }
  // 8 位时丢弃 alpha 通道：本组件的对外颜色契约是 #rrggbb。
  digits = digits.slice(0, 6);
  return {
    r: Number.parseInt(digits.slice(0, 2), 16),
    g: Number.parseInt(digits.slice(2, 4), 16),
    b: Number.parseInt(digits.slice(4, 6), 16),
  };
}

export function hexToRgb(hex: string): Rgb | null {
  return parseHex(hex);
}

/** 把 RGB 三个通道（允许越界/小数）规范化为小写 `#rrggbb`。 */
export function rgbToHex(r: number, g: number, b: number): string {
  const channel = (value: number): string =>
    Math.round(clamp(value, 0, 255)).toString(16).padStart(2, '0');
  return `#${channel(r)}${channel(g)}${channel(b)}`;
}

export function rgbToHsv(r: number, g: number, b: number): Hsv {
  const red = clamp(r, 0, 255) / 255;
  const green = clamp(g, 0, 255) / 255;
  const blue = clamp(b, 0, 255) / 255;
  const max = Math.max(red, green, blue);
  const min = Math.min(red, green, blue);
  const delta = max - min;

  let hue = 0;
  if (delta > 0) {
    if (max === red) hue = ((green - blue) / delta) % 6;
    else if (max === green) hue = (blue - red) / delta + 2;
    else hue = (red - green) / delta + 4;
    hue *= 60;
    if (hue < 0) hue += 360;
  }

  return {
    h: wrapHue(hue),
    s: max === 0 ? 0 : delta / max,
    v: max,
  };
}

export function hsvToRgb(h: number, s: number, v: number): Rgb {
  const hue = wrapHue(h);
  const saturation = clamp01(s);
  const value = clamp01(v);
  const chroma = value * saturation;
  const sector = hue / 60;
  const second = chroma * (1 - Math.abs((sector % 2) - 1));
  const offset = value - chroma;

  let red = 0;
  let green = 0;
  let blue = 0;
  switch (Math.floor(sector) % 6) {
    case 0:
      red = chroma;
      green = second;
      break;
    case 1:
      red = second;
      green = chroma;
      break;
    case 2:
      green = chroma;
      blue = second;
      break;
    case 3:
      green = second;
      blue = chroma;
      break;
    case 4:
      red = second;
      blue = chroma;
      break;
    default:
      red = chroma;
      blue = second;
      break;
  }

  return {
    r: Math.round((red + offset) * 255),
    g: Math.round((green + offset) * 255),
    b: Math.round((blue + offset) * 255),
  };
}

/** 非法输入返回黑色，调用方可用 normalizeHexInput 获得回退值。 */
export function hexToHsv(hex: string): Hsv {
  const rgb = parseHex(hex);
  if (!rgb) return { h: 0, s: 0, v: 0 };
  return rgbToHsv(rgb.r, rgb.g, rgb.b);
}

export function hsvToHex(h: number, s: number, v: number): string {
  const rgb = hsvToRgb(h, s, v);
  return rgbToHex(rgb.r, rgb.g, rgb.b);
}

/**
 * 规范化十六进制输入：支持 `#abc` / `#aabbcc` / 不带 `#` / `0x` 前缀。
 * 非法输入回退到 fallback（fallback 也非法时回退到黑色），不会抛错。
 */
export function normalizeHexInput(input: string, fallback: string): string {
  const parsed = parseHex(input) ?? parseHex(fallback);
  if (!parsed) return '#000000';
  return rgbToHex(parsed.r, parsed.g, parsed.b);
}

/** 阻止拖拽时选中文本 / 触发原生拖放。 */
function beginPointerDrag(event: ReactPointerEvent<HTMLElement>): boolean {
  if (event.button !== 0) return false;
  event.preventDefault();
  event.currentTarget.focus();
  event.currentTarget.setPointerCapture?.(event.pointerId);
  return true;
}

export function ColorPicker({
  value,
  onChange,
  onCommit,
  showAlpha = false,
  className,
}: ColorPickerProps): React.ReactElement {
  const initialHex = normalizeHexInput(value, '#000000');
  const [hsv, setHsv] = useState<Hsv>(() => hexToHsv(initialHex));
  const [alpha, setAlpha] = useState(255);
  // 旧色（对比色块右侧）在挂载时定格，行为接近 PS 的取色器。
  const [previousHex] = useState(initialHex);
  const [hexDraft, setHexDraft] = useState(initialHex);

  const hsvRef = useRef(hsv);
  const latestHexRef = useRef(initialHex);
  const dragRef = useRef<'sv' | 'hue' | null>(null);
  const svRef = useRef<HTMLDivElement>(null);
  const hueRef = useRef<HTMLDivElement>(null);
  const hexInputRef = useRef<HTMLInputElement>(null);

  const rgb = hsvToRgb(hsv.h, hsv.s, hsv.v);
  const hex = rgbToHex(rgb.r, rgb.g, rgb.b);

  // 受控同步：外部 value 变化时更新内部 HSV；如果变化来自本组件的 onChange，
  // 派生出的 hex 与 value 相同，直接跳过，避免循环回调。
  useEffect(() => {
    const normalized = normalizeHexInput(value, '#000000');
    const current = hsvToHex(hsvRef.current.h, hsvRef.current.s, hsvRef.current.v);
    if (normalized !== current) {
      const next = hexToHsv(normalized);
      hsvRef.current = next;
      setHsv(next);
    }
    latestHexRef.current = normalized;
    setHexDraft((draft) => (hexInputRef.current === document.activeElement ? draft : normalized));
  }, [value]);

  /** 统一出口：更新内部状态并通知外部。 */
  const emitHsv = (patch: Partial<Hsv>, commit = false): void => {
    const next: Hsv = {
      h: wrapHue(patch.h ?? hsvRef.current.h),
      s: clamp01(patch.s ?? hsvRef.current.s),
      v: clamp01(patch.v ?? hsvRef.current.v),
    };
    hsvRef.current = next;
    setHsv(next);
    const nextHex = hsvToHex(next.h, next.s, next.v);
    latestHexRef.current = nextHex;
    setHexDraft(nextHex);
    onChange(nextHex);
    if (commit) onCommit?.(nextHex);
  };

  const svFromPoint = (clientX: number, clientY: number): void => {
    const element = svRef.current;
    if (!element) return;
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    emitHsv({
      s: clamp01((clientX - rect.left) / rect.width),
      v: 1 - clamp01((clientY - rect.top) / rect.height),
    });
  };

  const hueFromPoint = (clientX: number, clientY: number): void => {
    const element = hueRef.current;
    if (!element) return;
    const rect = element.getBoundingClientRect();
    if (rect.height <= 0) return;
    emitHsv({ h: clamp01((clientY - rect.top) / rect.height) * 360 });
  };

  const endDrag = (): void => {
    if (!dragRef.current) return;
    dragRef.current = null;
    onCommit?.(latestHexRef.current);
  };

  const onSvPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!beginPointerDrag(event)) return;
    dragRef.current = 'sv';
    svFromPoint(event.clientX, event.clientY);
  };

  const onHuePointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!beginPointerDrag(event)) return;
    dragRef.current = 'hue';
    hueFromPoint(event.clientX, event.clientY);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (dragRef.current === 'sv') svFromPoint(event.clientX, event.clientY);
    else if (dragRef.current === 'hue') hueFromPoint(event.clientX, event.clientY);
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!dragRef.current) return;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // 指针可能已被系统取消，忽略即可。
    }
    endDrag();
  };

  const onSvKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    const step = event.shiftKey ? 0.05 : 0.01;
    const current = hsvRef.current;
    let next: Partial<Hsv> | null = null;
    if (event.key === 'ArrowLeft') next = { s: current.s - step };
    else if (event.key === 'ArrowRight') next = { s: current.s + step };
    else if (event.key === 'ArrowUp') next = { v: current.v + step };
    else if (event.key === 'ArrowDown') next = { v: current.v - step };
    if (!next) return;
    event.preventDefault();
    emitHsv(next, true);
  };

  const onHueKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    const step = event.shiftKey ? 10 : 2;
    const current = hsvRef.current;
    let next: number | null = null;
    if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') next = current.h - step;
    else if (event.key === 'ArrowDown' || event.key === 'ArrowRight') next = current.h + step;
    if (next === null) return;
    event.preventDefault();
    emitHsv({ h: next }, true);
  };

  const applyHexDraft = (): void => {
    const normalized = normalizeHexInput(hexDraft, latestHexRef.current);
    const next = hexToHsv(normalized);
    hsvRef.current = next;
    setHsv(next);
    setHexDraft(normalized);
    latestHexRef.current = normalized;
    onChange(normalized);
    onCommit?.(normalized);
  };

  const svStyle: React.CSSProperties = {
    background: [
      'linear-gradient(to top, #000, rgba(0, 0, 0, 0))',
      `linear-gradient(to right, #fff, hsl(${hsv.h} 100% 50%))`,
    ].join(', '),
  };

  const alphaRatio = alpha / 255;

  return (
    <div className={['lh-colorpicker', className].filter(Boolean).join(' ')} role="group" aria-label="颜色选择器">
      <div className="lh-cp-top">
        <div
          ref={svRef}
          className="lh-cp-sv"
          style={svStyle}
          role="slider"
          tabIndex={0}
          aria-label="饱和度与明度"
          aria-valuetext={`饱和度 ${Math.round(hsv.s * 100)}%，明度 ${Math.round(hsv.v * 100)}%`}
          onPointerDown={onSvPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onKeyDown={onSvKeyDown}
        >
          <span
            className="lh-cp-sv-cursor"
            style={{ left: `${hsv.s * 100}%`, top: `${(1 - hsv.v) * 100}%` }}
          />
        </div>
        <div
          ref={hueRef}
          className="lh-cp-hue"
          role="slider"
          tabIndex={0}
          aria-label="色相"
          aria-valuemin={0}
          aria-valuemax={360}
          aria-valuenow={Math.round(hsv.h)}
          onPointerDown={onHuePointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onKeyDown={onHueKeyDown}
        >
          <span className="lh-cp-hue-cursor" style={{ top: `${(hsv.h / 360) * 100}%` }} />
        </div>
      </div>

      {showAlpha ? (
        <div className="lh-cp-alpha-row">
          <span className="lh-cp-label">透明度</span>
          <div className="lh-cp-alpha-track">
            <span
              className="lh-cp-alpha-gradient"
              style={{ background: `linear-gradient(to right, rgba(0, 0, 0, 0), ${hex})` }}
            />
            <input
              type="range"
              className="lh-cp-alpha-range"
              min={0}
              max={255}
              step={1}
              value={alpha}
              aria-label="透明度"
              onChange={(event) => setAlpha(clamp(Number(event.target.value), 0, 255))}
              onPointerUp={() => onCommit?.(latestHexRef.current)}
            />
          </div>
          <span className="lh-mono lh-cp-alpha-value">{alpha}</span>
        </div>
      ) : null}

      <div className="lh-cp-bottom">
        <div className="lh-cp-compare" aria-label="新颜色与原颜色对比">
          <div className="lh-cp-swatch" title={`新颜色 ${hex}`}>
            <span
              className="lh-cp-swatch-fill"
              style={{ background: hex, opacity: showAlpha ? alphaRatio : 1 }}
            />
          </div>
          <div className="lh-cp-swatch" title={`原颜色 ${previousHex}`}>
            <span className="lh-cp-swatch-fill" style={{ background: previousHex }} />
          </div>
        </div>
        <div className="lh-cp-hex-row">
          <input
            ref={hexInputRef}
            className="lh-mono lh-cp-hex-input"
            value={hexDraft}
            spellCheck={false}
            aria-label="十六进制颜色"
            title="支持 #RGB / #RRGGBB，回车或失焦确认"
            onChange={(event) => setHexDraft(event.target.value)}
            onBlur={applyHexDraft}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                applyHexDraft();
              }
            }}
          />
        </div>
      </div>

      <div className="lh-cp-presets" aria-label="预设色板">
        {COLOR_PICKER_PRESETS.map((preset) => (
          <button
            key={preset}
            type="button"
            className="lh-cp-preset"
            style={{ background: preset }}
            title={preset}
            aria-label={`选择预设色 ${preset}`}
            onClick={() => emitHsv(hexToHsv(preset), true)}
          />
        ))}
      </div>
    </div>
  );
}
