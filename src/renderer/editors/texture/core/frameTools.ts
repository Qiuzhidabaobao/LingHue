import { defaultEditorAnimation, sequentialOrder, type AnimationState } from './animation';
import { wrapPixel } from './pixels';
import type { DocSnapshot, LayerSnapshot } from './types';
import type { RgbaImage } from './types';

export function checkSheet(width: number, height: number, count: number, layers = 1) {
  if (![width, height, count].every(n => Number.isSafeInteger(n) && n > 0) ||
    count > 1024 || width > 32767 || height * count > 32767 || width * height * count * layers > 16_777_216) {
    throw new Error('帧数或画布过大。最多 1024 帧、总高度 32767 px、所有图层合计 1677 万像素。');
  }
}

export function setOrder(animation: AnimationState, count: number, mode: 'forward' | 'reverse' | 'bounce') {
  const order = sequentialOrder(count);
  if (mode === 'reverse') order.reverse();
  if (mode === 'bounce') order.push(...order.slice(1, -1).reverse());
  const times = order.map(frame => frameTime(animation, frame));
  return { ...animation, playing: false, order, times };
}

function frameTime(anim: AnimationState, frame: number): number {
  return anim.times[anim.order.indexOf(frame)] ?? anim.frametime;
}

function bands(doc: DocSnapshot, layer: LayerSnapshot, order: number[]): RgbaImage {
  const size = doc.width * doc.frameHeight * 4;
  const data = new Uint8ClampedArray(size * order.length);
  for (let i = 0; i < order.length; i++) {
    const offset = order[i] * size;
    data.set(layer.image.data.subarray(offset, offset + size), i * size);
  }
  return { width: doc.width, height: doc.frameHeight * order.length, data };
}

/** Reorder physical frame bands in all layers. Playback positions still refer to the same slots. */
export function moveFrame(doc: DocSnapshot, from: number, to: number): DocSnapshot {
  const count = doc.height / doc.frameHeight;
  const animation = doc.animation!;
  if (![from, to].every(i => Number.isInteger(i) && i >= 0 && i < count)) throw new Error('无效的帧位置。');
  const order = sequentialOrder(count);
  order.splice(to, 0, ...order.splice(from, 1));
  return {
    ...doc, frameIndex: to,
    layers: doc.layers.map(layer => ({ ...layer, image: bands(doc, layer, order) })),
    animation: { ...animation, playing: false, times: animation.order.map(index => frameTime(animation, order[index])) },
  };
}

export function copyFrames(doc: DocSnapshot, indices: number[]): DocSnapshot {
  const animation = doc.animation!;
  return {
    ...doc, frameIndex: 0, height: doc.frameHeight * indices.length,
    layers: doc.layers.map(layer => ({ ...layer, image: bands(doc, layer, indices) })),
    animation: { ...animation, playing: false, order: sequentialOrder(indices.length), times: indices.map(i => frameTime(animation, i)) },
  };
}

export function pasteFrames(doc: DocSnapshot, clip: DocSnapshot): DocSnapshot {
  if (doc.frameHeight !== clip.frameHeight || doc.width !== clip.width ||
      doc.layers.length !== clip.layers.length) throw new Error('粘贴需要相同帧尺寸和图层数量。');
  const active = doc.frameIndex;
  const count = clip.height / doc.frameHeight;
  checkSheet(doc.width, doc.frameHeight, doc.height / doc.frameHeight + count, doc.layers.length);
  const height = doc.height + clip.height;
  const offset = doc.width * doc.frameHeight * (active + 1) * 4;
  const layers = doc.layers.map((layer, index) => {
    const incoming = clip.layers.find(item => item.id === layer.id) ?? clip.layers[index];
    const data = new Uint8ClampedArray(doc.width * height * 4);
    data.set(layer.image.data.subarray(0, offset));
    data.set(incoming.image.data, offset);
    data.set(layer.image.data.subarray(offset), offset + incoming.image.data.length);
    return { ...layer, image: { width: doc.width, height, data } };
  });
  const animation = doc.animation!;
  const order = animation.order.map(i => i > active ? i + count : i);
  const times = animation.times.slice();
  const insertAt = order.includes(active) ? order.indexOf(active) + 1 : order.length;
  order.splice(insertAt, 0, ...sequentialOrder(count).map(i => active + 1 + i));
  times.splice(insertAt, 0, ...clip.animation!.times);
  return { ...doc, height, layers, frameIndex: active + 1, animation: { ...animation, order, times, playing: false } };
}

export type Generator = { type: 'scroll'; x: number; y: number } | { type: 'gradient'; color: string };
/** Generate from the active frame, retaining alpha, hidden layers and blend modes. */
export function generateFrames(doc: DocSnapshot, count: number, generator: Generator): DocSnapshot {
  const { width, frameHeight, frameIndex } = doc;
  checkSheet(width, frameHeight, count, doc.layers.length);
  const height = frameHeight * count;
  const target = generator.type === 'gradient' ? [1, 3, 5].map(i => parseInt(generator.color.slice(i, i + 2), 16)) : [];
  const layers = doc.layers.map(layer => {
    const data = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < count; i++) {
      const t = i / Math.max(count - 1, 1);
      for (let y = 0; y < frameHeight; y++) {
        const sy = generator.type === 'scroll' ? wrapPixel(y - generator.y * i, 0, frameHeight) : y;
        for (let x = 0; x < width; x++) {
          const sx = generator.type === 'scroll' ? wrapPixel(x - generator.x * i, 0, width) : x;
          const source = ((frameIndex * frameHeight + sy) * width + sx) * 4;
          const dest = ((i * frameHeight + y) * width + x) * 4;
          for (let c = 0; c < 3; c++) {
            const value = layer.image.data[source + c];
            data[dest + c] = generator.type === 'gradient' ? Math.round(value + (target[c] - value) * t) : value;
          }
          data[dest + 3] = layer.image.data[source + 3];
        }
      }
    }
    return { ...layer, image: { width, height, data } };
  });
  const animation = defaultEditorAnimation(count, doc.animation?.frametime ?? 2);
  return { ...doc, height, frameIndex: 0, animation, layers };
}

export function importFrames(frames: RgbaImage[], times: number[], id: string): DocSnapshot {
  if (!frames.length) throw new Error('请选择至少一张图片。');
  const { width, height: frameHeight } = frames[0];
  checkSheet(width, frameHeight, frames.length);
  const height = frameHeight * frames.length;
  const data = new Uint8ClampedArray(width * height * 4);
  frames.forEach((frame, i) => {
    if (frame.width !== width || frame.height !== frameHeight) throw new Error('序列中所有 PNG 的尺寸须一致。');
    data.set(frame.data, i * width * frameHeight * 4);
  });
  const animation = defaultEditorAnimation(frames.length);
  animation.times = animation.times.map((time, i) => times[i] ?? time);
  return {
    width, height, frameHeight, frameIndex: 0, activeLayerId: id, animation,
    layers: [{ id, name: '导入动画', image: { width, height, data }, visible: true, opacity: 1, blend: 'normal' }],
  };
}
