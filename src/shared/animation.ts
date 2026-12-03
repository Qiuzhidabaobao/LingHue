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
  frames?: Array<number | { index: number; time?: number }>;
  replicate?: number;
  blend_frames?: boolean;
}

export function toFlipbookEntry(canonicalTexturePath: string, animation: ParsedAnimation): FlipbookEntry {
  const match = /^assets\/([^/]+)\/textures\/(.+)\.png$/i.exec(canonicalTexturePath);
  const relative = match ? match[2] : canonicalTexturePath.replace(/^.*textures\//, '').replace(/\.png$/i, '');
  const entry: FlipbookEntry = {
    flipbook_texture: relative,
    atlas_tile: relative.split('/').pop() ?? relative,
    ticks_per_frame: animation.frametime,
    frames: animation.frames.map((index, i) => {
      const time = animation.frameTimes[i] ?? animation.frametime;
      return time === animation.frametime ? index : { index, time };
    }),
    blend_frames: animation.interpolate,
  };
  return entry;
}

export function parseFlipbookEntry(raw: unknown): { path: string; animation: ParsedAnimation } | null {
  if (!raw || typeof raw !== 'object') return null;
  const entry = raw as Record<string, unknown>;
  const texture = entry.flipbook_texture;
  if (typeof texture !== 'string') return null;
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
    path: `assets/minecraft/textures/${texture}.png`,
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
