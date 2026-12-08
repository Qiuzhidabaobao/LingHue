import { describe, expect, it } from 'vitest';
import { DEFAULT_MAP_OPTIONS, generateMap, outputPath, previewParallax } from '../src/renderer/editors/materialMaps/maps';
import type { Rgba, RgbaImage } from '../src/renderer/editors/texture/core/types';

function image(width: number, ...pixels: Rgba[]): RgbaImage {
  return { width, height: pixels.length / width, data: new Uint8ClampedArray(pixels.flat()) };
}

function pixel(result: RgbaImage, index: number): number[] {
  return Array.from(result.data.subarray(index * 4, index * 4 + 4));
}

describe('material map generation', () => {
  it('honors channel, inversion and source transparency in height maps', () => {
    const source = image(2, [32, 200, 64, 255], [128, 64, 0, 80]);
    const map = generateMap(source, 'height-map', { ...DEFAULT_MAP_OPTIONS, channel: 'red', invert: true });
    expect(pixel(map, 0)).toEqual([223, 223, 223, 255]);
    expect(pixel(map, 1)).toEqual([127, 127, 127, 80]);
  });

  it('emits flat normals for a flat height or transparent neighbor and flips the Y direction', () => {
    const transparentEdge = image(2, [255, 255, 255, 0], [0, 0, 0, 255]);
    expect(pixel(generateMap(transparentEdge, 'normal-map', DEFAULT_MAP_OPTIONS), 1)).toEqual([128, 128, 255, 255]);
    const source = image(1, [0, 0, 0, 255], [255, 255, 255, 255]);
    const directX = generateMap(source, 'normal-map', { ...DEFAULT_MAP_OPTIONS, flipGreen: true });
    const openGL = generateMap(source, 'normal-map', DEFAULT_MAP_OPTIONS);
    expect(pixel(openGL, 0)[1]).toBeGreaterThan(128);
    expect(pixel(directX, 0)[1]).toBeLessThan(128);
    expect(pixel(directX, 0)[2]).toEqual(pixel(openGL, 0)[2]);
  });

  it('adjusts depth independently and uses the depth map to shift preview pixels', () => {
    const source = image(5, [0, 0, 0, 255], [20, 20, 20, 255], [40, 40, 40, 255], [80, 80, 80, 255], [255, 255, 255, 255]);
    const flat = generateMap(source, 'parallax-map', { ...DEFAULT_MAP_OPTIONS, depth: 0 });
    expect(pixel(flat, 0)).toEqual([128, 128, 128, 255]);
    expect(pixel(flat, 4)).toEqual([128, 128, 128, 255]);
    const active = generateMap(source, 'parallax-map', DEFAULT_MAP_OPTIONS);
    expect(pixel(previewParallax(source, active, 1), 1)).toEqual(pixel(source, 0));
    expect(previewParallax(source, active, 0)).toEqual(source);
  });

  it('keeps generated texture names separate in the source directory', () => {
    expect(outputPath('assets/minecraft/textures/block/stone.PNG', 'height-map')).toBe('assets/minecraft/textures/block/stone_height.png');
    expect(outputPath('textures/blocks/stone.png', 'normal-map')).toBe('textures/blocks/stone_normal.png');
    expect(outputPath('textures/blocks/stone.png', 'parallax-map')).toBe('textures/blocks/stone_parallax.png');
  });
});
