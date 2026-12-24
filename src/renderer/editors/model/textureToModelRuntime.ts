import type { ProjectSessionInfo } from '@shared/types';
import { parseModelText } from '@shared/model/modelFormat';
import { javaAsset } from '@shared/resourceTools';
import { overlayDirectories } from '@shared/packmeta';
import { api, toBytes } from '../../api';
import { useProjectStore } from '../../store/projectStore';
import { decodePng } from '../../utils/image';
import {
  loadPreviewAssetIndex, previewAssetKey, previewIndexScope, readPreviewCache, writePreviewCache,
} from '../preview/previewModels';
import { itemElements, textureModelTarget, type TextureModelTarget } from './textureToModel';

export function waitForModelIndex(stillCurrent: () => boolean): Promise<ProjectSessionInfo | null> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => finish(null, '项目文件索引仍在核对，请在完成后再试。'), 45000);
    function finish(info: ProjectSessionInfo | null, message?: string) {
      clearTimeout(timeout);
      unsubscribe();
      if (message) reject(new Error(message));
      else resolve(info);
    }
    function check() {
      const { info, indexStatus, indexMessage } = useProjectStore.getState();
      if (!stillCurrent() || !info) return finish(null);
      if (indexStatus === 'error') return finish(null, indexMessage || '文件索引核对失败，请重新打开项目。');
      if (!info.partialIndex && !info.indexPending) finish(info);
    }
    const unsubscribe = useProjectStore.subscribe(check);
    check();
  });
}

async function readSprite(path: string) {
  const image = await decodePng(toBytes(await api.project.readFile(path)));
  try {
    const scale = Math.min(1, 64 / Math.max(image.width, image.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    return { width: canvas.width, height: canvas.height, rgba: ctx.getImageData(0,0,canvas.width,canvas.height).data };
  } finally {
    image.close();
  }
}

/** Resolve from the same immutable index as the preview pane. Keep model files
 * untouched and only read sprite pixels when actual geometry was unavailable. */
export async function prepareTextureModel(
  info: ProjectSessionInfo, path: string, preferredId?: string,
): Promise<TextureModelTarget> {
  const scope = previewIndexScope(info, path);
  const key = previewAssetKey(info);
  const cached = await readPreviewCache(scope);
  const index = cached?.key === key ? cached.index : await loadPreviewAssetIndex(info, key, path);
  if (cached?.key !== key) void writePreviewCache(scope, { key, index });

  const target = textureModelTarget(info, path, index, preferredId);
  if (!target.draft) return target;
  if (target.source === 'item' && !info.files.some(file => file.path === path + '.mcmeta')) {
    const mask = await readSprite(path).catch(() => null);
    if (mask) {
      target.model.elements = itemElements(mask);
      if (target.model.elements.length > 1) target.draft.label = target.draft.label.replace('物品薄片', '按物品透明轮廓生成');
    }
  }
  if (target.source === 'reference') {
    const canonical = javaAsset(target.path, overlayDirectories(info.packMeta))?.inner;
    if (canonical && index.models.has(canonical)) {
      // Retain child-only properties such as overrides, which the preview
      // flattener intentionally omits when it combines inherited geometry.
      try {
        const bytes = await api.reference.readFile(canonical);
        const source = parseModelText(new TextDecoder().decode(toBytes(bytes)));
        target.model.extra = source.extra;
        target.model.gui_light = source.gui_light;
      } catch {
        // An already-indexed reference may have gone offline since preview.
      }
    }
  }
  return target;
}
