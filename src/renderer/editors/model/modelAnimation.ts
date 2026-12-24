import type { Texture } from 'three';
import { type modelAnimation, MS_PER_TICK } from '../preview/previewMath';

type Listener = () => void;
const players = new WeakMap<Texture, (notify: Listener) => () => void>();

/** Both preview panes can share a texture. Run its clock only while in use. */
export function attachAnimation(texture: Texture, ctx: CanvasRenderingContext2D, sheet: ImageBitmap,
  plan: NonNullable<ReturnType<typeof modelAnimation>>): void {
  const { w, h, columns } = plan;
  const draw = (i: number) => ctx.drawImage(sheet, i % columns * w, Math.floor(i / columns) * h, w, h, 0, 0, w, h);
  const listeners = new Set<Listener>();
  let last = plan.sample(0);
  draw(last.frame);
  if (!plan.playing) {
    sheet.close();
    return;
  }
  const start = performance.now();
  const update = () => {
    const current = plan.sample(Math.floor((performance.now() - start) / MS_PER_TICK));
    if (current.frame === last.frame && current.blend === last.blend &&
        (!current.blend || current.next === last.next)) return;
    last = current;
    ctx.clearRect(0, 0, w, h);
    ctx.save();
    ctx.globalAlpha = 1 - current.blend;
    draw(current.frame);
    if (current.blend) {
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = current.blend;
      draw(current.next);
    }
    ctx.restore();
    texture.needsUpdate = true;
    listeners.forEach(notify => notify());
  };
  let timer: number | undefined;
  players.set(texture, notify => {
    if (!listeners.size) timer = window.setInterval(update, MS_PER_TICK);
    listeners.add(notify);
    return () => {
      listeners.delete(notify);
      if (!listeners.size) window.clearInterval(timer);
    };
  });
  texture.addEventListener('dispose', () => {
    window.clearInterval(timer);
    listeners.clear();
    players.delete(texture);
    sheet.close();
  });
}

export function watchModelAnimations(textures: Iterable<Texture | null>, invalidate: Listener): () => void {
  const stop: Listener[] = [];
  for (const texture of new Set(textures)) {
    const subscribe = texture && players.get(texture);
    if (subscribe) stop.push(subscribe(invalidate));
  }
  return () => stop.forEach(unsubscribe => unsubscribe());
}
