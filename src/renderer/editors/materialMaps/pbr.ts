import { zlibSync } from 'fflate';
import type { Edition } from '@shared/types';
import { withVibrantVisuals, type PbrMaterial } from '@shared/resourceTools';
import { parseJsonText } from '@shared/jsonText';
import type { RgbaImage } from '../texture/core/types';
import { DEFAULT_MAP_OPTIONS, generateMap } from './maps';

const textEncoder = new TextEncoder();

function crc32(data: Uint8Array): number {
  let crc = -1;
  for (const value of data) {
    crc ^= value;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ -1) >>> 0;
}

function chunk(name: string, data: Uint8Array): Uint8Array {
  const bytes = new Uint8Array(data.length + 12);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, data.length);
  bytes.set(textEncoder.encode(name), 4);
  bytes.set(data, 8);
  view.setUint32(bytes.length - 4, crc32(bytes.subarray(4, bytes.length - 4)));
  return bytes;
}

/** Encodes exact channel bytes, including RGB data under a zero alpha byte. */
export function encodeMaterialPng(width: number, height: number, channels: 1 | 3 | 4, pixels: Uint8Array): Uint8Array {
  if (pixels.length !== width * height * channels) throw new Error('贴图通道或尺寸不正确');
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header[8] = 8;
  header[9] = channels === 1 ? 0 : channels === 3 ? 2 : 6;
  const rowBytes = width * channels;
  const scanlines = new Uint8Array((rowBytes + 1) * height);
  for (let y = 0; y < height; y++) scanlines.set(pixels.subarray(y * rowBytes, (y + 1) * rowBytes), y * (rowBytes + 1) + 1);
  const signature = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
  const chunks = [signature, chunk('IHDR', header), chunk('IDAT', zlibSync(scanlines)), chunk('IEND', new Uint8Array())];
  const result = new Uint8Array(chunks.reduce((total, item) => total + item.length, 0));
  let offset = 0;
  for (const item of chunks) {
    result.set(item, offset);
    offset += item.length;
  }
  return result;
}

interface MaterialInputs {
  base: RgbaImage;
  normal?: RgbaImage;
  height?: RgbaImage;
  roughness?: RgbaImage;
  metalness?: RgbaImage;
  emission?: RgbaImage;
}

function grayscale(image: RgbaImage, pixel: number): number {
  const i = pixel * 4;
  return Math.round(image.data[i] * 0.2126 + image.data[i + 1] * 0.7152 + image.data[i + 2] * 0.0722);
}

export function materialOutputPaths(path: string, mode: Edition, recipe: PbrMaterial): string[] {
  const stem = path.replace(/\.png$/i, '');
  return mode === 'bedrock'
    ? [stem + '.texture_set.json', stem + '_mer.png', stem + (recipe.surface === 'heightmap' ? '_pbr_height.png' : '_pbr_normal.png'), 'manifest.json']
    : [stem + '_n.png', stem + '_s.png', 'texture.properties'];
}

export function makeMaterialFiles(path: string, mode: Edition, recipe: PbrMaterial, inputs: MaterialInputs): Record<string, Uint8Array> {
  const { base, height: inputHeight, metalness, emission, roughness } = inputs;
  const { width, height } = base;
  for (const [role, image] of Object.entries(inputs)) {
    if (image && (image.width !== width || image.height !== height)) {
      const names: Record<string, string> = { normal: '法线', height: '高度', roughness: '粗糙度', metalness: '金属度', emission: '发光' };
      throw new Error((names[role] ?? role) + '贴图尺寸必须与原图一致：' + width + ' × ' + height);
    }
  }
  const useNormals = mode === 'java' || recipe.surface === 'normal';
  const heights = inputHeight ?? generateMap(base, 'height-map', { ...DEFAULT_MAP_OPTIONS, preserveAlpha: false });
  const normals = useNormals
    ? inputs.normal ?? generateMap(heights, 'normal-map', { ...DEFAULT_MAP_OPTIONS, preserveAlpha: false })
    : undefined;
  const directX = inputs.normal ? recipe.normalY === 'directx' : false;
  const pixels = width * height;
  const outputs = materialOutputPaths(path, mode, recipe);
  const files: Record<string, Uint8Array> = {};

  if (mode === 'bedrock') {
    const [definition, merPath, surfacePath] = outputs;
    const name = (imagePath: string) => imagePath.split('/').at(-1)!.replace(/\.png$/i, '');
    const mer = new Uint8Array(pixels * 3);
    const surface = new Uint8Array(pixels * (normals ? 3 : 1));
    for (let pixel = 0; pixel < pixels; pixel++) {
      const i = pixel * 3;
      mer[i] = metalness ? grayscale(metalness, pixel) : recipe.metalness;
      mer[i + 1] = emission ? grayscale(emission, pixel) : recipe.emission;
      mer[i + 2] = roughness ? grayscale(roughness, pixel) : recipe.roughness;
      if (normals) {
        surface[i] = normals.data[pixel * 4];
        surface[i + 1] = directX ? 255 - normals.data[pixel * 4 + 1] : normals.data[pixel * 4 + 1];
        surface[i + 2] = normals.data[pixel * 4 + 2];
      } else surface[pixel] = grayscale(heights, pixel);
    }
    files[merPath] = encodeMaterialPng(width, height, 3, mer);
    files[surfacePath] = encodeMaterialPng(width, height, normals ? 3 : 1, surface);
    files[definition] = textEncoder.encode(JSON.stringify({
      format_version: '1.16.100',
      'minecraft:texture_set': { color: name(path), [recipe.surface]: name(surfacePath), metalness_emissive_roughness: name(merPath) },
    }, null, 2) + '\n');
    return files;
  }

  const [normalPath, specularPath] = outputs;
  const normal = new Uint8Array(pixels * 4);
  const specular = new Uint8Array(normal.length);
  for (let pixel = 0; pixel < pixels; pixel++) {
    const i = pixel * 4;
    normal[i] = normals!.data[i];
    normal[i + 1] = directX ? normals!.data[i + 1] : 255 - normals!.data[i + 1];
    normal[i + 2] = 255;
    normal[i + 3] = Math.max(1, grayscale(heights, pixel));
    const rough = roughness ? grayscale(roughness, pixel) : recipe.roughness;
    const metal = metalness ? grayscale(metalness, pixel) : recipe.metalness;
    const emit = emission ? grayscale(emission, pixel) : recipe.emission;
    specular[i] = Math.round((1 - Math.sqrt(rough / 255)) * 255);
    specular[i + 1] = metal >= 128 ? 255 : 10;
    specular[i + 2] = 0;
    specular[i + 3] = Math.min(254, emit);
  }
  files[normalPath] = encodeMaterialPng(width, height, 4, normal);
  files[specularPath] = encodeMaterialPng(width, height, 4, specular);
  return files;
}

export function prepareMaterialMetadata(mode: Edition, previous: string): Uint8Array {
  if (mode === 'bedrock') {
    const manifest = parseJsonText(previous) as { header?: { min_engine_version?: unknown }; capabilities?: unknown };
    if (!manifest?.header || typeof manifest.header !== 'object' || Array.isArray(manifest.header)) {
      throw new Error('manifest.json 缺少有效的 header');
    }
    return textEncoder.encode(JSON.stringify(withVibrantVisuals({ ...manifest, header: manifest.header }), null, 2) + '\n');
  }
  const lines = previous.split(/\r?\n/).filter((line) => !/^\s*format(?:\s|[:=])/.test(line));
  while (lines.at(-1) === '') lines.pop();
  lines.push('format=lab-pbr/1.3');
  return textEncoder.encode(lines.join('\n') + '\n');
}
