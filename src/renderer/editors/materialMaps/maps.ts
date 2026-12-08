import type { RgbaImage } from '../texture/core/types';

export const MAP_TABS = [
  { id: 'height-map', label: '高度图', suffix: '_height' },
  { id: 'normal-map', label: '法线贴图', suffix: '_normal' },
  { id: 'parallax-map', label: '视差贴图', suffix: '_parallax' },
] as const;

export type MapEditorId = (typeof MAP_TABS)[number]['id'];
export type HeightChannel = 'luminance' | 'red' | 'green' | 'blue' | 'alpha';

export interface MapOptions {
  channel: HeightChannel;
  invert: boolean;
  preserveAlpha: boolean;
  contrast: number;
  offset: number;
  strength: number;
  depth: number;
  flipGreen: boolean;
  wrap: boolean;
}

export const DEFAULT_MAP_OPTIONS: MapOptions = {
  channel: 'luminance',
  invert: false,
  preserveAlpha: true,
  contrast: 1,
  offset: 0,
  strength: 2,
  depth: 1,
  flipGreen: false,
  wrap: false,
};

export function isMapEditor(id: string): id is MapEditorId {
  return MAP_TABS.some((tab) => tab.id === id);
}

export function outputPath(source: string, id: MapEditorId): string {
  const suffix = MAP_TABS.find((tab) => tab.id === id)!.suffix;
  return source.replace(/\.png$/i, '') + suffix + '.png';
}

function clamp(value: number, max = 1): number {
  return Math.max(0, Math.min(max, value));
}

const CHANNEL_OFFSETS = { red: 0, green: 1, blue: 2, alpha: 3 } as const;

function heightValues(source: RgbaImage, options: MapOptions): Float32Array {
  const heights = new Float32Array(source.width * source.height);
  const { data } = source;
  for (let pixel = 0; pixel < heights.length; pixel++) {
    const i = pixel * 4;
    const value = options.channel === 'luminance'
      ? (data[i] * 0.2126 + data[i + 1] * 0.7152 + data[i + 2] * 0.0722) / 255
      : data[i + CHANNEL_OFFSETS[options.channel]] / 255;
    const height = options.invert ? 1 - value : value;
    heights[pixel] = clamp((height - 0.5) * options.contrast + 0.5 + options.offset);
  }
  return heights;
}

/** Generates a standalone grayscale height/depth map or a tangent-space RGB normal map. */
export function generateMap(source: RgbaImage, id: MapEditorId, options: MapOptions): RgbaImage {
  const { width, height, data: input } = source;
  const values = heightValues(source, options);
  const data = new Uint8ClampedArray(input.length);

  if (id !== 'normal-map') {
    const depthScale = id === 'parallax-map' ? options.depth : 1;
    for (let pixel = 0; pixel < values.length; pixel++) {
      const i = pixel * 4;
      const gray = clamp(0.5 + (values[pixel] - 0.5) * depthScale) * 255;
      data[i] = data[i + 1] = data[i + 2] = gray;
      data[i + 3] = options.preserveAlpha ? input[i + 3] : 255;
    }
    return { width, height, data };
  }

  const greenDirection = options.flipGreen ? -1 : 1;
  const sample = (neighbor: number, center: number): number =>
    options.preserveAlpha && input[neighbor * 4 + 3] === 0 ? values[center] : values[neighbor];
  for (let y = 0; y < height; y++) {
    const top = y === 0 ? (options.wrap ? height - 1 : 0) : y - 1;
    const bottom = y === height - 1 ? (options.wrap ? 0 : height - 1) : y + 1;
    for (let x = 0; x < width; x++) {
      const left = x === 0 ? (options.wrap ? width - 1 : 0) : x - 1;
      const right = x === width - 1 ? (options.wrap ? 0 : width - 1) : x + 1;
      const pixel = y * width + x;
      const nx = (sample(y * width + left, pixel) - sample(y * width + right, pixel)) * options.strength;
      const ny = (sample(bottom * width + x, pixel) - sample(top * width + x, pixel)) * options.strength * greenDirection;
      const inverseLength = 1 / Math.hypot(nx, ny, 1);
      const i = pixel * 4;
      data[i] = (nx * inverseLength + 1) * 127.5;
      data[i + 1] = (ny * inverseLength + 1) * 127.5;
      data[i + 2] = (inverseLength + 1) * 127.5;
      data[i + 3] = options.preserveAlpha ? input[i + 3] : 255;
    }
  }
  return { width, height, data };
}

/** Shows how the depth map shifts the source texture with a tilted horizontal view. */
export function previewParallax(source: RgbaImage, map: RgbaImage, tilt: number): RgbaImage {
  const { width, height } = source;
  const data = new Uint8ClampedArray(source.data.length);
  const scale = tilt * width * 0.12;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const target = (y * width + x) * 4;
      const depth = (1 - map.data[target] / 255) * (map.data[target + 3] / 255);
      const sampleX = Math.round(clamp(x - depth * scale, width - 1));
      const sample = (y * width + sampleX) * 4;
      data[target] = source.data[sample];
      data[target + 1] = source.data[sample + 1];
      data[target + 2] = source.data[sample + 2];
      data[target + 3] = source.data[sample + 3];
    }
  }
  return { width, height, data };
}
