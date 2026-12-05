// Paste helpers shared by the Ctrl+V shortcut and the canvas drop target.
//
// The editor store creates the new layer and writes its pixels (one undo
// step); this module only turns project paths / OS files into RGBA images and
// reports whether the pasted image is larger than the editable frame.

import { fileToRgbaImage, readProjectTextureImage } from '../../../utils/textureAsset';
import type { RgbaImage } from '../core/types';
import { useTextureEditorStore } from './editorStore';

export interface PasteTextureResult {
  ok: boolean;
  width: number;
  height: number;
  /** True when the source size differs from the editable frame size. */
  clipped: boolean;
  error?: string;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** True when the image does not exactly match the current frame. */
function differsFromFrame(width: number, height: number): boolean {
  const doc = useTextureEditorStore.getState().doc;
  if (!doc) return false;
  const frameHeight = doc.animation ? doc.frameHeight : doc.height;
  return width !== doc.width || height !== frameHeight;
}

/** Pastes an already-decoded image into a new layer (one undo step). */
export function pasteImageLocally(image: RgbaImage, label?: string): PasteTextureResult {
  const { width, height } = image;
  const clipped = differsFromFrame(width, height);
  const ok = useTextureEditorStore.getState().pasteImage(image, label);
  if (!ok) {
    return {
      ok: false,
      width,
      height,
      clipped,
      error: '没有可粘贴的像素（图像为空或全透明），或当前没有打开贴图',
    };
  }
  return { ok: true, width, height, clipped };
}

/** Reads a project PNG (internal resource drag / Ctrl+V) and pastes it. */
export async function pasteTextureFromPath(path: string): Promise<PasteTextureResult> {
  try {
    const image = await readProjectTextureImage(path);
    return pasteImageLocally(image);
  } catch (err) {
    return {
      ok: false,
      width: 0,
      height: 0,
      clipped: false,
      error: `无法读取贴图：${errorMessage(err)}`,
    };
  }
}

/** Decodes an OS file (Explorer drag) and pastes it. */
export async function pasteTextureFromFile(file: File): Promise<PasteTextureResult> {
  try {
    const image = await fileToRgbaImage(file);
    return pasteImageLocally(image);
  } catch (err) {
    return {
      ok: false,
      width: 0,
      height: 0,
      clipped: false,
      error: `无法读取 PNG：${errorMessage(err)}`,
    };
  }
}
