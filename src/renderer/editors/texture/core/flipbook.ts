import { parse, type ParseError } from 'jsonc-parser';
import { parseFlipbookEntry } from '@shared/animation';
import { normalizeSequence, type AnimationState } from './animation';

export const FLIPBOOK = 'textures/flipbook_textures.json';
type Entry = Record<string, unknown>;
const isRecord = (value: unknown): value is Entry => Boolean(value && typeof value === 'object' && !Array.isArray(value));

export function parseMetadata(text: string): unknown {
  const errors: ParseError[] = [];
  const json: unknown = parse(text.replace(/^\uFEFF/, ''), errors, { allowTrailingComma: true });
  if (errors.length) throw new Error('动画配置包含 JSON 错误，请修复后再保存。');
  return json;
}

function indexOfTexture(raw: unknown, path: string) {
  const entries = Array.isArray(raw) ? raw : isRecord(raw) && Array.isArray(raw.flipbook_textures) ? raw.flipbook_textures : null;
  if (!entries) throw new Error('flipbook_textures.json 应是动画条目数组。');
  const matches = entries.flatMap((entry, i) =>
    parseFlipbookEntry(entry)?.path === 'assets/minecraft/' + path ? [i] : []);
  if (matches.length > 1) throw new Error('该贴图存在多个 flipbook 条目，请先合并重复项。');
  return { entries, index: matches[0] ?? -1 };
}

export function flipbookEntry(raw: unknown, path: string): Entry | undefined {
  const { entries, index } = indexOfTexture(raw, path);
  return entries[index];
}

export function removeFlipbook(raw: unknown, path: string): unknown {
  const { entries, index } = indexOfTexture(raw, path);
  if (index < 0) return raw;
  const result = entries.filter((_, i) => i !== index);
  return isRecord(raw) ? { ...raw, flipbook_textures: result } : result;
}

export function readFlipbook(raw: unknown, path: string, width: number, height: number): AnimationState | null {
  const parsed = parseFlipbookEntry(flipbookEntry(raw, path))?.animation;
  if (!parsed) return null;
  if (height % width !== 0) throw new Error('基岩版动画要求正方形帧纵向排列。');
  const frametime = Math.max(1, Math.round(parsed.frametime));
  const sequence = normalizeSequence(parsed.frames, parsed.frameTimes, height / width, frametime);
  return { ...sequence, frametime, playing: false, interpolate: parsed.interpolate };
}

export function atlasTile(raw: unknown, path: string): string | undefined {
  if (!isRecord(raw) || !isRecord(raw.texture_data)) return;
  const matches = (value: unknown): boolean => Array.isArray(value) ? value.some(matches)
    : isRecord(value) ? matches(value.path)
    : typeof value === 'string' && value.replace(/\\/g, '/').replace(/\.png$/i, '') + '.png' === path;
  return Object.entries(raw.texture_data).find(([, entry]) => isRecord(entry) && matches(entry.textures))?.[0];
}

function gcd(a: number, b: number): number {
  while (b) [a, b] = [b, a % b];
  return a;
}

/** Use a shared integral tick divisor to avoid rounding non-uniform frame durations. */
export function mergeFlipbook(raw: unknown, path: string, animation: AnimationState, tile?: string): unknown {
  const { entries, index } = indexOfTexture(raw, path);
  if (index < 0 && !/^textures\/blocks?\//i.test(path) && !tile) {
    throw new Error('此贴图未关联方块图集。请先在 terrain_texture.json 中登记，或使用 textures/blocks 下的方块贴图。');
  }
  const old = entries[index] as Entry | undefined;
  const texture = path.replace(/\.png$/i, '');
  const times = animation.order.map((_, i) => Math.max(1, Math.round(animation.times[i] ?? animation.frametime)));
  const ticks = times.reduce(gcd, 0) || 1;
  if (times.reduce((sum, value) => sum + value / ticks, 0) > 65536) throw new Error('动画时间过长，请缩短各帧时长。');
  const frames = animation.order.flatMap((frame, i) => Array<number>(times[i] / ticks).fill(frame));
  const next = {
    ...old, flipbook_texture: texture,
    atlas_tile: old?.atlas_tile ?? tile ?? texture.split('/').pop(),
    ticks_per_frame: ticks, blend_frames: animation.interpolate, frames,
  };
  const result = entries.slice();
  result[index < 0 ? entries.length : index] = next;
  return isRecord(raw) ? { ...raw, flipbook_textures: result } : result;
}
