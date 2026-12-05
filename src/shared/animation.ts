// `*.png.mcmeta` animation helpers shared by the texture editor, preview and
// the export engine (§4.3 animation / §4.8 flipbook).

export interface AnimationFrameRef {
  index: number;
  time?: number;
}

export interface AnimationDefinition {
  frametime?: number;
  interpolate?: boolean;
  width?: number;
  height?: number;
  frames?: Array<number | AnimationFrameRef>;
}

export interface ParsedAnimation {
  frametime: number;
  interpolate: boolean;
  frames: number[];
  /** Per-frame duration in ticks (20 ticks = 1s). */
  frameTimes: number[];
  frameWidth?: number;
  frameHeight?: number;
}

export function animationMetaPath(texturePath: string): string {
  return `${texturePath}.mcmeta`;
}

export function isAnimationMeta(raw: unknown): boolean {
  return Boolean(raw && typeof raw === 'object' && 'animation' in (raw as Record<string, unknown>));
}

export function parseAnimationMeta(raw: unknown): ParsedAnimation | null {
  if (!raw || typeof raw !== 'object') return null;
  const meta = raw as Record<string, unknown>;
  if (meta.animation === undefined) return null;
  const animation = (meta.animation ?? {}) as AnimationDefinition;
  const frametime = typeof animation.frametime === 'number' && animation.frametime > 0 ? animation.frametime : 1;
  const interpolate = animation.interpolate === true;
  const frames: number[] = [];
  const frameTimes: number[] = [];
  if (Array.isArray(animation.frames) && animation.frames.length > 0) {
    for (const frame of animation.frames) {
      if (typeof frame === 'number') {
        frames.push(frame);
        frameTimes.push(frametime);
      } else if (frame && typeof frame === 'object' && typeof frame.index === 'number') {
        frames.push(frame.index);
        frameTimes.push(typeof frame.time === 'number' && frame.time > 0 ? frame.time : frametime);
      }
    }
  }
  return {
    frametime,
    interpolate,
    frames,
    frameTimes,
    frameWidth: animation.width,
    frameHeight: animation.height,
  };
}

/** Number of stacked frames in the sheet given the sprite width. */
export function frameCountForSprite(spriteWidth: number, spriteHeight: number, animation: ParsedAnimation): number {
  const frameHeight = animation.frameHeight ?? spriteWidth;
  if (frameHeight <= 0) return 1;
  return Math.max(1, Math.round(spriteHeight / frameHeight));
}

export function defaultAnimation(frameCount: number): ParsedAnimation {
  return {
    frametime: 2,
    interpolate: false,
    frames: Array.from({ length: frameCount }, (_, i) => i),
    frameTimes: Array.from({ length: frameCount }, () => 2),
  };
}

export function buildAnimationMeta(animation: ParsedAnimation, extra: Record<string, unknown> = {}): Record<string, unknown> {
  const uniformDuration = animation.frameTimes.every((t) => t === animation.frameTimes[0]);
  const usesDefaultOrder = animation.frames.every((index, i) => index === i);

  let frames: Array<number | AnimationFrameRef>;
  if (uniformDuration && usesDefaultOrder) {
    frames = animation.frames;
  } else {
    frames = animation.frames.map((index, i) => {
      const time = animation.frameTimes[i] ?? animation.frametime;
      return time === animation.frametime ? index : { index, time };
    });
  }

  const animationMeta: Record<string, unknown> = {};
  if (!uniformDuration || animation.frametime !== 2) animationMeta.frametime = animation.frametime;
  if (uniformDuration && animation.frametime === 2) animationMeta.frametime = 2;
  if (animation.interpolate) animationMeta.interpolate = true;
  if (animation.frameWidth) animationMeta.width = animation.frameWidth;
  if (animation.frameHeight) animationMeta.height = animation.frameHeight;
  animationMeta.frames = frames;
  return { ...extra, animation: animationMeta };
}

/**
 * Bedrock flipbook entry (§4.8). Built-in textures are addressed without the
 * `textures/` prefix; `texturePath` is a canonical Java path.
 */
export interface FlipbookEntry {
  flipbook_texture: string;
  atlas_tile?: string;
  ticks_per_frame?: number;
  /**
   * 基岩 flipbook 只接受帧索引整数数组。Java 的逐帧时长没有对应字段，
   * 导出时通过重复索引近似（见 `toBedrockFlipbookFrames`）。
   */
  frames?: number[];
  replicate?: number;
  blend_frames?: boolean;
}

/**
 * Java 的逐帧 `{ index, time }` 在基岩 flipbook 里没有等价字段：只能把
 * 该帧索引重复若干次来拉长停留时间（`time / frametime` 四舍五入）。
 */
export function toBedrockFlipbookFrames(animation: ParsedAnimation): number[] {
  const base = bedrockFrameBase(animation);
  const frames: number[] = [];
  for (let position = 0; position < animation.frames.length; position++) {
    const index = Math.max(0, Math.trunc(animation.frames[position]!));
    const time = animation.frameTimes[position] ?? animation.frametime;
    const repeats = Math.max(1, Math.round(time / base));
    for (let repeat = 0; repeat < repeats; repeat++) frames.push(index);
  }
  return frames;
}

/**
 * 基岩的 `ticks_per_frame` 是全局基准；Java 某帧可以比 frametime 更短。
 * 取所有正帧时长与 frametime 的最小值，才能让短帧不被放慢。
 */
function bedrockFrameBase(animation: ParsedAnimation): number {
  const candidates = [animation.frametime, ...animation.frameTimes].filter(
    (time) => Number.isFinite(time) && time > 0,
  );
  return Math.max(1, Math.round(Math.min(...candidates)));
}

export function toFlipbookEntry(canonicalTexturePath: string, animation: ParsedAnimation): FlipbookEntry {
  const match = /^assets\/([^/]+)\/textures\/(.+)\.png$/i.exec(canonicalTexturePath);
  const namespace = match?.[1] ?? 'minecraft';
  let relative = match ? match[2]! : canonicalTexturePath.replace(/^.*textures\//, '').replace(/\.png$/i, '');
  // Bedrock 的 flipbook_texture 是 `textures/blocks|x/...`，而 Java 源路径是
  // `textures/block|item/...`；这里直接输出可用的基岩路径，避免调用方再猜。
  if (relative.startsWith('block/')) relative = `blocks/${relative.slice('block/'.length)}`;
  else if (relative.startsWith('item/')) relative = `items/${relative.slice('item/'.length)}`;
  const prefix = namespace === 'minecraft' ? '' : `${namespace}/`;
  const frames = toBedrockFlipbookFrames(animation);
  const entry: FlipbookEntry = {
    flipbook_texture: `textures/${prefix}${relative}`,
    atlas_tile: relative.split('/').pop() ?? relative,
    ticks_per_frame: bedrockFrameBase(animation),
    blend_frames: animation.interpolate,
  };
  // Java 允许只写 frametime 不写 frames（表示按整张图的帧序播放）；此时必须
  // 省略 frames，写空数组会让基岩版没有可播放的帧。
  if (frames.length > 0) entry.frames = frames;
  return entry;
}

export function parseFlipbookEntry(raw: unknown): { path: string; animation: ParsedAnimation } | null {
  if (!raw || typeof raw !== 'object') return null;
  const entry = raw as Record<string, unknown>;
  const texture = entry.flipbook_texture;
  if (typeof texture !== 'string') return null;
  let path = texture.trim().replace(/\\/g, '/').replace(/\.png$/i, '');
  if (!path.startsWith('textures/')) {
    if (path.startsWith('blocks/') || path.startsWith('items/')) path = `textures/${path}`;
    else if (path.startsWith('block/')) path = `textures/blocks/${path.slice('block/'.length)}`;
    else if (path.startsWith('item/')) path = `textures/items/${path.slice('item/'.length)}`;
    else path = `textures/${path}`;
  }
  const frametime = typeof entry.ticks_per_frame === 'number' ? entry.ticks_per_frame : 1;
  const frames: number[] = [];
  const frameTimes: number[] = [];
  if (Array.isArray(entry.frames)) {
    for (const frame of entry.frames) {
      if (typeof frame === 'number') {
        frames.push(frame);
        frameTimes.push(frametime);
      } else if (frame && typeof frame === 'object') {
        const ref = frame as { index?: number; time?: number };
        if (typeof ref.index === 'number') {
          frames.push(ref.index);
          frameTimes.push(typeof ref.time === 'number' ? ref.time : frametime);
        }
      }
    }
  }
  return {
    path: `assets/minecraft/${path}.png`,
    animation: {
      frametime,
      interpolate: entry.blend_frames === true,
      frames,
      frameTimes,
    },
  };
}

/** Converts the hex colour used by the editor into RGBA bytes. */
export function hexToRgba(hex: string, alpha = 255): [number, number, number, number] {
  const clean = hex.replace('#', '').trim();
  const value = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  const int = Number.parseInt(value.slice(0, 6), 16);
  return [(int >> 16) & 255, (int >> 8) & 255, int & 255, alpha];
}

export function rgbaToHex(r: number, g: number, b: number): string {
  return `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}
