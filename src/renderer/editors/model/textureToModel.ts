import { overlayDirectories, splitOverlayPath } from '@shared/packmeta';
import { javaAsset, traceJavaAsset } from '@shared/resourceTools';
import {
  isBlockstateAssetPath, isModelAssetPath, type JavaModel, type ModelElement,
} from '@shared/model/modelFormat';
import { pruneUnusedTextureSlots, textureRefFromPath } from '@shared/model/textureBinding';
import type { ProjectSessionInfo } from '@shared/types';
import { findPreviewModels, listEditablePreviewModels, type PreviewAssetIndex } from '../preview/previewModelChoices';
import { resolveSceneModel } from '../preview/sceneModels';
import { box } from '../preview/sceneShapes';

export interface TextureDraft {
  path: string;
  projectPath: string;
  texturePath: string;
  label: string;
}

export type TextureModelTarget =
  | { path: string; draft?: undefined }
  | { path: string; draft: TextureDraft; model: JavaModel; source: 'reference' | 'item' | 'shape' };

type Pack = Pick<ProjectSessionInfo, 'filePath' | 'packMeta' | 'packFormat' | 'files' | 'workMode' | 'partialIndex' | 'reference'>
  & Partial<Pick<ProjectSessionInfo, 'directories'>>;

function validSegments(path: string): boolean {
  return path.split('/').every(part => part && part !== '.' && part !== '..' && !part.startsWith('.'));
}

/** Accept only the base pack and overlays declared in this project's pack.mcmeta. */
export function writableModelPath(info: Pick<Pack,'packMeta'>, path: string): boolean {
  if (!validSegments(path) || /[\\:\0]/.test(path)) return false;
  const overlays = overlayDirectories(info.packMeta);
  const { overlay, inner } = splitOverlayPath(path, overlays);
  return (!overlay || overlays.includes(overlay)) && (isModelAssetPath(inner) || isBlockstateAssetPath(inner));
}

const fileLists = new WeakMap<Pack['files'], Set<string>>();
function paths(files: Pack['files']): Set<string> {
  const cached = fileLists.get(files);
  if (cached) return cached;
  const result = new Set(files.map(f => f.path));
  fileLists.set(files, result);
  return result;
}

/** Follow the initiating PNG's exact overlay even when the associated model lives at the base path. */
export function resolveModelAsset(info: Pack, canonical: string, modelPath: string | null, texturePath?: string): string {
  const overlays = overlayDirectories(info.packMeta);
  if (!overlays.length) return canonical;
  const selected = texturePath && javaAsset(texturePath, overlays);
  const existing = paths(info.files);
  if (selected && selected.inner === canonical && existing.has(texturePath!)) return texturePath!;
  const overlay = (selected && selected.overlay) || (modelPath && javaAsset(modelPath, overlays)?.overlay);
  if (overlay && existing.has(overlay + '/' + canonical)) return overlay + '/' + canonical;
  return traceJavaAsset(info.packMeta, existing, canonical, [info.packFormat, 0]).effective ?? canonical;
}

/**
 * Extrude opaque horizontal runs, merging identical runs in adjacent rows.
 * Keep the front/back UVs in the original image and wrap only edge texels
 * around the sides. Animated images use one complete sheet-independent slab.
 */
export function itemElements(mask?: { width: number; height: number; rgba: Uint8ClampedArray }): ModelElement[] {
  type Run = { x: number; y: number; right: number; bottom: number };
  const { width, height, rgba } = mask ?? { width: 1, height: 1, rgba: new Uint8ClampedArray([0,0,0,255]) };
  const runs: Run[] = [];
  if (width < 1 || height < 1 || width > 64 || height > 64 || rgba.length !== width * height * 4) return itemElements();
  let last = new Map<string, Run>();
  for (let y = 0; y < height; y++) {
    const row = new Map<string, Run>();
    const solid = (x: number) => rgba[(y * width + x) * 4 + 3] >= 1;
    for (let x = 0; x < width;) {
      if (!solid(x)) { x++; continue; }
      const start = x;
      while (x < width && solid(x)) x++;
      const key = start + ':' + x;
      const run = last.get(key) ?? { x: start, y, right: x, bottom: y + 1 };
      if (run.y === y) runs.push(run);
      if (runs.length > 256) return itemElements();
      run.bottom = y + 1;
      row.set(key, run);
    }
    last = row;
  }
  if (!runs.length) return itemElements();
  const u = 16 / width;
  const v = 16 / height;
  return runs.map(run => {
    const left = run.x * u, right = run.right * u, top = run.y * v, bottom = run.bottom * v;
    const element = box([left, 16 - bottom, 7.5], [right, 16 - top, 8.5], '#layer0');
    element.faces.south!.uv = [left, top, right, bottom];
    element.faces.north!.uv = [right, top, left, bottom];
    element.faces.west!.uv = [left, top, left + u, bottom];
    element.faces.east!.uv = [right - u, top, right, bottom];
    element.faces.up!.uv = [left, top, right, top + v];
    element.faces.down!.uv = [left, bottom - v, right, bottom];
    return element;
  });
}

function freeModelPath(info: Pack, path: string): string {
  if (!writableModelPath(info, path)) throw new Error('模型路径无效，请检查贴图名和版本目录。');
  const occupied = new Set([...info.files.map(f => f.path), ...(info.directories ?? [])].map(p => p.toLowerCase()));
  if (!occupied.has(path.toLowerCase())) return path;
  const stem = path.slice(0, -5) + '_from_texture';
  let target = stem + '.json';
  for (let index = 2; occupied.has(target.toLowerCase()); index++) target = stem + '_' + index + '.json';
  return target;
}

/** Pure planning only. No file is created until the model editor receives explicit confirmation. */
export function textureModelTarget(
  info: Pack, texturePath: string, index: PreviewAssetIndex, preferredId?: string,
): TextureModelTarget {
  if (info.workMode !== 'java') throw new Error('此功能适用于 Java 版贴图。');
  if (info.partialIndex) throw new Error('项目索引尚未完成，请稍后重试。');
  const asset = javaAsset(texturePath, overlayDirectories(info.packMeta));
  const ref = asset && textureRefFromPath(asset.inner);
  if (!asset || asset.kind !== 'texture' || !ref || !validSegments(texturePath) || !paths(info.files).has(texturePath)) {
    throw new Error('请选择项目中 assets/<命名空间>/textures/ 下的 PNG 贴图。');
  }
  const all = findPreviewModels(index, asset.inner);
  const preferred = preferredId && all.find(choice => choice.id === preferredId);
  const choices = preferred ? [preferred] : all;
  const current = listEditablePreviewModels(choices, index.paths, asset.inner, preferredId)
    .find(entry => paths(info.files).has(entry.path) && writableModelPath(info, entry.path));
  if (current) return { path: current.path };

  const prefix = asset.overlay ? asset.overlay + '/' : '';
  function draft(canonical: string, label: string, model: JavaModel, source: 'reference' | 'shape' | 'item'): TextureModelTarget {
    const path = freeModelPath(info, prefix + canonical);
    return { path, source, model, draft: { path, texturePath, projectPath: info.filePath, label } };
  }

  // A multipart state can contain an unrelated half or a fence post. Reuse
  // the face-level filter to pick only a part actually displaying this PNG.
  const references = new Map<string, string>();
  for (const choice of choices) for (const { path } of choice.parts) {
    if (!index.paths.has(path) && isModelAssetPath(path)) references.set(path, path);
  }
  const reference = listEditablePreviewModels(choices, references, asset.inner, preferredId)[0];
  if (reference) {
    const flat = index.models.get(reference.path)!;
    return draft(reference.path, '参考包几何 · ' + reference.label, structuredClone(flat), 'reference');
  }

  const item = /^items?\//.test(asset.asset);
  const name = asset.asset.replace(/^(?:blocks?|items?)\//, '');
  const targetPath = 'assets/' + asset.id.split(':')[0] + '/models/' + (item ? 'item/' : 'block/') + name + '.json';
  const hint = info.reference?.readable ? '无匹配模型' : '原版包不可用';
  if (item) {
    return draft(targetPath, hint + ' · 物品薄片', {
      textures: { layer0: ref, particle: '#layer0' }, elements: itemElements(), gui_light: 'front', ambientocclusion: false,
    }, 'item');
  }

  const scene = resolveSceneModel(asset.inner, index);
  const elements: ModelElement[] = [];
  const textures = { ...scene.parts[0].model.textures, particle: ref };
  for (const part of scene.parts) {
    const dy = (part.offset?.[1] ?? 0) * 16;
    for (const element of structuredClone(part.model.elements)) {
      element.from[1] += dy;
      element.to[1] += dy;
      if (element.rotation) element.rotation.origin[1] += dy;
      elements.push(element);
    }
  }
  const model: JavaModel = { textures, elements };
  model.textures = pruneUnusedTextureSlots(model);
  return draft(targetPath, hint + ' · 按贴图名称推断形状', model, 'shape');
}
