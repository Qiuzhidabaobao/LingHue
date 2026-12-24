import { useEffect, useRef, useState } from 'react';
import { api, errorMessage } from '../../../api';
import { useProjectStore } from '../../../store/projectStore';
import { useUiStore } from '../../../store/uiStore';
import { captureDoc, imageFromCanvas, nextLayerId, renderSheet, type DocSnapshot } from '../model/document';
import { checkSheet, copyFrames, generateFrames, importFrames, moveFrame, pasteFrames, setOrder } from '../core/frameTools';
import { encodeGif } from '../core/gif';
import type { RgbaImage } from '../core/types';
import { useTextureEditorStore } from '../state/editorStore';

const editor = useTextureEditorStore.getState;
let clipboard: DocSnapshot | null = null;

async function decodeFrames(files: File[]) {
  const frames: RgbaImage[] = [];
  const times: number[] = [];
  const canvas = document.createElement('canvas');
  const add = (image: CanvasImageSource, width: number, height: number, count: number, time: number) => {
    checkSheet(width, height, count);
    if (frames.length && (width !== canvas.width || height !== canvas.height)) throw new Error('所有帧的尺寸须一致。');
    canvas.width = width;
    canvas.height = height;
    canvas.getContext('2d', { willReadFrequently: true })!.drawImage(image, 0, 0);
    frames.push(imageFromCanvas(canvas));
    times.push(time);
  };
  if (files.length === 1 && /\.gif$/i.test(files[0].name)) {
    const decoder = new ImageDecoder({ type: 'image/gif', data: await files[0].arrayBuffer(), preferAnimation: true });
    try {
      await decoder.tracks.ready;
      const count = decoder.tracks.selectedTrack?.frameCount ?? 0;
      for (let i = 0; i < count; i++) {
        const { image } = await decoder.decode({ frameIndex: i });
        try {
          add(image, image.displayWidth, image.displayHeight, count, Math.max(1, Math.round((image.duration ?? 100000) / 50000)));
        } finally {
          image.close();
        }
      }
    } finally {
      decoder.close();
    }
  } else {
    if (!files.every(f => /\.png$/i.test(f.name))) throw new Error('请选择单个 GIF 或一组 PNG。');
    for (const file of files.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))) {
      const bitmap = await createImageBitmap(file);
      try {
        add(bitmap, bitmap.width, bitmap.height, files.length, 2);
      } finally {
        bitmap.close();
      }
    }
  }
  return importFrames(frames, times, nextLayerId());
}

export function FrameImport() {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const bedrock = useProjectStore(s => s.info?.workMode === 'bedrock');

  const load = async (files: File[]) => {
    const { doc, revision } = editor();
    if (!doc || !files.length) return;
    setBusy(true);
    try {
      const next = await decodeFrames(files);
      if (bedrock && next.width !== next.frameHeight) throw new Error('基岩版动画需要正方形帧。');
      if (doc !== editor().doc || editor().revision !== revision) throw new Error('当前文档已变化，请重新导入。');
      if (!window.confirm('导入 ' + next.height / next.frameHeight + ' 帧（' + next.width + '×' + next.frameHeight +
        '），替换当前贴图的图层和帧？可撤销。PNG 按文件名排序，GIF 时长取整为 1/20 秒。')) return;
      editor().editFrames('导入动画', () => next);
    } catch (err) {
      useUiStore.getState().notify('error', '导入动画失败', errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return <>
    <button className="lh-btn sm" disabled={busy} onClick={() => input.current?.click()}>{busy ? '读取中…' : '导入 GIF / PNG 序列'}</button>
    <input hidden type="file" ref={input} multiple accept=".gif,.png" onChange={e => {
      const files = Array.from(e.target.files ?? []);
      e.target.value = '';
      void load(files);
    }} />
  </>;
}

export function FrameStrip(): React.ReactElement | null {
  const doc = useTextureEditorStore(s => s.doc);
  useTextureEditorStore(s => s.canvasTick);
  const opacity = useTextureEditorStore(s => s.onionOpacity);
  const bedrock = useProjectStore(s => s.info?.workMode === 'bedrock');
  const [selected, setSelected] = useState<number[]>([]);
  const [more, setMore] = useState(false);
  const [count, setCount] = useState(8);
  const [x, setX] = useState(1);
  const [y, setY] = useState(0);
  const [color, setColor] = useState('#ff8a35');
  const [ticks, setTicks] = useState(2);
  const drag = useRef<number | null>(null);
  const animation = doc?.animation;
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => setSelected([]), [doc, doc?.height, doc?.frameHeight]);
  useEffect(() => {
    if (!doc || !strip.current) return;
    const list = strip.current;
    const frame = list.children[doc.frameIndex] as HTMLElement | undefined;
    if (!frame) return;
    const bounds = list.getBoundingClientRect();
    const button = frame.getBoundingClientRect();
    if (button.left < bounds.left) list.scrollLeft += button.left - bounds.left;
    else if (button.right > bounds.right) list.scrollLeft += button.right - bounds.right;
  }, [doc, doc?.frameIndex]);
  if (!doc || !animation) return null;
  const frameCount = doc.height / doc.frameHeight;
  const active = doc.frameIndex;
  const range = selected.length && selected.includes(active) ? selected.filter(i => i < frameCount) : [active];
  const duration = animation.times[animation.order.indexOf(active)] ?? animation.frametime;
  const notify = useUiStore.getState().notify;
  const edit = (label: string, fn: (snapshot: DocSnapshot) => DocSnapshot) => {
    try {
      editor().editFrames(label, fn);
      setSelected([]);
    } catch (err) {
      notify('warning', label + '失败', errorMessage(err));
    }
  };
  const generate = (type: 'scroll' | 'gradient') => {
    if (!window.confirm('从当前帧生成 ' + count + ' 帧并替换动画？保留图层，可撤销。')) return;
    edit('生成动画', source => generateFrames(source, count, type === 'scroll' ? { type, x, y } : { type, color }));
  };
  const saveGif = async () => {
    try {
      const bytes = encodeGif(imageFromCanvas(renderSheet(doc)), doc.frameHeight, animation);
      const name = doc.path.split('/').pop()!.replace(/\.png$/i, '.gif');
      const saved = await api.dialog.saveTextureGif(name, bytes);
      if (saved) notify('success', '已导出 GIF 动画预览', saved);
    } catch (err) {
      notify('error', '导出 GIF 失败', errorMessage(err));
    }
  };
  const num = (v: string, min: number, max: number) => Math.min(max, Math.max(min, Math.round(Number(v) || 0)));
  return (
    <div className="lh-tex-frame-strip">
      <div className="lh-tex-frame-controls">
        <button className="lh-btn sm icon" title="上一帧" onClick={() => editor().stepFrame(-1)}>◀</button>
        <button className={'lh-btn sm ' + (animation.playing ? 'active' : '')}
          title="播放或暂停 (P)" onClick={() => { setSelected([]); editor().togglePlayback(); }}>
          {animation.playing ? '暂停' : '播放'}
        </button>
        <button className="lh-btn sm icon" title="下一帧" onClick={() => editor().stepFrame(1)}>▶</button>
        <span className="lh-tex-frame-index lh-mono">{active + 1} / {frameCount}</span>
        <label className="lh-tex-inline-field">
          本帧
          <input type="number" min={1} max={200} value={duration}
            onChange={e => editor().setFrameDuration(active, Number(e.target.value))} title="20 tick = 1 秒" /> tick
        </label>
        <button className="lh-btn sm" onClick={() => editor().addFrame()} title="复制到当前帧后">＋ 帧</button>
        <button className="lh-btn sm" onClick={() => editor().deleteFrame()} disabled={frameCount <= 1}>− 帧</button>
        <label className="lh-tex-inline-field" title="暂停时半透明叠加前后帧">
          <input type="checkbox" checked={opacity > 0}
            onChange={e => useTextureEditorStore.setState({ onionOpacity: e.target.checked ? 0.25 : 0 })} />洋葱皮
        </label>
        {opacity > 0 && <input type="range" aria-label="洋葱皮透明度" min={5} max={75} step={5}
          style={{width:70}} value={opacity * 100} onChange={e => useTextureEditorStore.setState({ onionOpacity: +e.target.value / 100 })}/>}
        <button className="lh-btn sm" aria-expanded={more} onClick={() => setMore(!more)}>{more ? '收起工具' : '帧工具与导入导出'}</button>
        <span className="lh-hint">保存时同步{bedrock ? '基岩版 flipbook' : ' .mcmeta'}</span>
      </div>
      {more && <>
        <div className="lh-tex-frame-controls">
          {([['forward', '正序'], ['reverse', '倒序'], ['bounce', '往返']] as const).map(([mode, label]) =>
            <button key={mode} className="lh-btn sm" onClick={() => edit(label + '播放', s => ({
              ...s, frameIndex: mode === 'reverse' ? frameCount - 1 : 0, animation: setOrder(animation, frameCount, mode),
            }))}>{label}</button>)}
          <button className="lh-btn sm" onClick={() => {
            clipboard = copyFrames(captureDoc(doc), range);
            notify('info', '已复制 ' + range.length + ' 帧');
          }}>复制选中帧</button>
          <button className="lh-btn sm" onClick={() => {
            if (clipboard) edit('粘贴动画帧', src => pasteFrames(src, clipboard!));
            else notify('info', '请先复制动画帧');
          }}>粘贴到帧后</button>
          <label className="lh-tex-inline-field">时长<input type="number" min={1} max={200} value={ticks}
            onChange={e => setTicks(num(e.target.value, 1, 200))} />tick</label>
          <button className="lh-btn sm" onClick={() => edit('批量修改帧时长', s => ({ ...s, animation: {
            ...animation, playing: false, times: animation.order.map((i, p) => range.includes(i) ? ticks : animation.times[p]),
          }}))}>应用到 {range.length} 帧</button>
          <button className="lh-btn sm" onClick={() => setSelected(Array.from({length:frameCount}, (_, i) => i))}>全选</button>
        </div>
        <div className="lh-tex-frame-controls">
          <label className="lh-tex-inline-field">生成<input type="number" min={2} max={1024} value={count}
            onChange={e => setCount(num(e.target.value, 2, 1024))} />帧</label>
          <label className="lh-tex-inline-field">每帧 X<input type="number" value={x} onChange={e => setX(num(e.target.value,-4096,4096))} /></label>
          <label className="lh-tex-inline-field">Y<input type="number" value={y} onChange={e => setY(num(e.target.value,-4096,4096))} />px</label>
          <button className="lh-btn sm" onClick={() => generate('scroll')}>滚动纹理</button>
          <input type="color" aria-label="渐变目标色" value={color} onChange={e => setColor(e.target.value)} />
          <button className="lh-btn sm" onClick={() => generate('gradient')}>渐变到此色</button>
          <FrameImport />
          <button className="lh-btn sm" title="GIF 最多 255 种不透明色，不支持半透明" onClick={() => void saveGif()}>导出 GIF 预览</button>
        </div>
      </>}
      <div ref={strip} className="lh-tex-frame-list lh-scroll">
        {Array.from({ length: frameCount }, (_, index) => (
          <button key={index} draggable type="button"
            className={'lh-tex-frame ' + (range.includes(index) ? 'active' : '')}
            style={index === active ? { boxShadow:'inset 0 -2px currentColor' } : undefined}
            onDragStart={e => { drag.current = index; e.dataTransfer.setData('application/x-lh-frame', String(index)); }}
            onDragOver={e => { if (drag.current !== null) e.preventDefault(); }}
            onDragEnd={() => { drag.current = null; }}
            onDrop={e => {
              e.preventDefault();
              e.stopPropagation();
              const from = drag.current;
              drag.current = null;
              if (from !== null && from !== index) edit('调整帧顺序', s => moveFrame(s, from, index));
            }}
            onClick={e => {
              let next = [index];
              if (e.shiftKey) next = Array.from({ length: Math.abs(active-index) + 1 }, (_, i) => Math.min(index,active) + i);
              else if (e.ctrlKey || e.metaKey) next = range.includes(index) && range.length > 1
                ? range.filter(i => i !== index) : [...new Set([...range, index])].sort((a,b) => a-b);
              setSelected(next);
              editor().selectFrame(next.includes(index) ? index : next[0]);
            }}
            title={'第 ' + (index + 1) + ' 帧 · 拖动排序 · Ctrl 多选 · Shift 连选'}
          >{index + 1}</button>
        ))}
      </div>
      {more && <span className="lh-hint" style={{ overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>
        播放顺序　{animation.order.slice(0,48).map(i => i + 1).join(' → ')}{animation.order.length > 48 ? ' …' : ''}
      </span>}
    </div>
  );
}
