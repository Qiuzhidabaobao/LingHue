import type { AnimationState } from '../core/animation';
import {
  animationFromMcmeta,
  buildMcmeta,
  serializeMcmeta,
} from '../core/animation';
import { api, errorMessage, readTextFile } from '../../../api';
import { useProjectStore } from '../../../store/projectStore';
import { useUiStore } from '../../../store/uiStore';
import { projectWorkMode } from '../../../utils/workMode';
import { loadProjectTexture, loadReferenceTexture } from '../../../utils/texture';
import { encodePng } from '../../../utils/image';
import {
  createDocument,
  cloneDocument,
  imageFromCanvas,
  renderSheet,
  type TextureDoc,
} from '../model/document';
import { useTextureEditorStore } from './editorStore';

/**
 * Loading / saving the active texture. Drafts of unsaved documents are kept in
 * memory per project so switching files never silently drops pixel work.
 */

const drafts = new Map<string, TextureDoc>();
const MAX_DRAFTS = 8;
let draftsOwner: string | null = null;
let loadToken = 0;

function rememberDraft(path: string, doc: TextureDoc): void {
  if (drafts.has(path)) {
    drafts.delete(path);
  }
  drafts.set(path, doc);
  while (drafts.size > MAX_DRAFTS) {
    const oldest = drafts.keys().next().value;
    if (oldest === undefined) break;
    drafts.delete(oldest);
  }
}

function ensureDraftOwner(): void {
  const owner = useProjectStore.getState().info?.filePath ?? null;
  if (owner !== draftsOwner) {
    drafts.clear();
    draftsOwner = owner;
  }
}

export function stashCurrentDraft(): void {
  ensureDraftOwner();
  const state = useTextureEditorStore.getState();
  const doc = state.doc;
  if (!doc || !doc.dirty || drafts.has(doc.path)) return;
  rememberDraft(doc.path, cloneDocument(doc));
  useUiStore.getState().notify('warning', '已内存暂存未保存修改', doc.path);
}

export function hasDraft(path: string): boolean {
  ensureDraftOwner();
  return drafts.has(path);
}

export function discardDraft(path: string): void {
  drafts.delete(path);
}

export async function loadTexture(path: string, options: { force?: boolean } = {}): Promise<void> {
  ensureDraftOwner();
  const token = ++loadToken;
  const store = useTextureEditorStore.getState();
  const current = store.doc;
  if (!options.force && current && current.path === path) return;
  if (current && current.dirty && current.path !== path && !drafts.has(current.path)) {
    rememberDraft(current.path, cloneDocument(current));
    useUiStore.getState().notify('warning', '已内存暂存未保存修改', current.path);
  }
  store.beginLoad(path);
  try {
    if (!options.force) {
      const draft = drafts.get(path);
      if (draft) {
        drafts.delete(path);
        if (token !== loadToken) return;
        useTextureEditorStore.getState().adoptDocument(draft);
        useUiStore.getState().notify('info', '已恢复内存暂存的修改', path);
        return;
      }
    } else {
      drafts.delete(path);
    }

    const texture = await loadProjectTexture(path);
    if (token !== loadToken || useProjectStore.getState().activePath !== path) return;
    const image = imageFromCanvas(texture.canvas);

    let animation: AnimationState | null = null;
    let frameHeight: number | undefined;
    try {
      const metaText = (await readTextFile(`${path}.mcmeta`)).replace(/^\uFEFF/, '').trim();
      const parsed = animationFromMcmeta(JSON.parse(metaText), image.width, image.height);
      if (parsed) {
        animation = parsed.animation;
        frameHeight = parsed.frameHeight;
      }
    } catch {
      // No (or unreadable) mcmeta: treat the PNG as a still texture.
    }

    const doc = createDocument(path, image, animation, frameHeight);
    useTextureEditorStore.getState().adoptDocument(doc);
  } catch (err) {
    if (token !== loadToken) return;
    useTextureEditorStore.getState().failLoad(`读取贴图失败：${errorMessage(err)}`);
  }
}

async function loadReferenceImage(path: string, token: number): Promise<void> {
  const info = useProjectStore.getState().info;
  const store = useTextureEditorStore.getState();
  if (!info?.reference?.available || !info.reference.readable) {
    store.setReference(null);
    store.setReferenceState('idle');
    return;
  }
  store.setReferenceState('loading');
  try {
    const reference = await loadReferenceTexture(path);
    if (token !== loadToken) return;
    useTextureEditorStore.getState().setReference(imageFromCanvas(reference.canvas));
    useTextureEditorStore.getState().setReferenceState('ready');
  } catch {
    // §4.5: comparison silently degrades when the vanilla file is missing.
    if (token !== loadToken) return;
    useTextureEditorStore.getState().setReference(null);
    useTextureEditorStore.getState().setReferenceState('unavailable');
  }
}

/** Re-attempts to load the vanilla counterpart (e.g. after importing a pack). */
export async function refreshReferenceForActive(): Promise<void> {
  const doc = useTextureEditorStore.getState().doc;
  if (!doc) return;
  await loadReferenceImage(doc.path, loadToken);
}

export async function reloadTextureFromDisk(): Promise<void> {
  const doc = useTextureEditorStore.getState().doc;
  if (!doc) return;
  drafts.delete(doc.path);
  await loadTexture(doc.path, { force: true });
}

export async function saveTexture(): Promise<boolean> {
  const store = useTextureEditorStore.getState();
  const doc = store.doc;
  if (!doc) return false;
  const workMode = projectWorkMode(useProjectStore.getState().info);
  try {
    const sheet = renderSheet(doc);
    const bytes = await encodePng(sheet);
    await api.project.writeFile(doc.path, bytes);
    if (doc.animation) {
      if (workMode === 'bedrock') {
        // Bedrock animations live in flipbook definitions, not `.mcmeta`; the
        // PNG itself is still written above.
        useUiStore
          .getState()
          .notify(
            'info',
            '基岩模式不写入 .mcmeta',
            '基岩版动画由 flipbook 定义；贴图 PNG 已正常保存。',
          );
      } else {
        const meta = buildMcmeta(doc.animation, doc.frameHeight, doc.width);
        const text = serializeMcmeta(meta);
        await api.project.writeFile(`${doc.path}.mcmeta`, new TextEncoder().encode(text));
      }
    }
    drafts.delete(doc.path);
    useTextureEditorStore.getState().markSaved();
    await useProjectStore.getState().setProgress(doc.path, 'modified');
    await useProjectStore.getState().refresh();
    useUiStore.getState().notify('success', '贴图已写回项目', doc.path);
    return true;
  } catch (err) {
    useUiStore.getState().notify('error', '保存贴图失败', errorMessage(err));
    return false;
  }
}

/** JSON shown by the metadata editor (current in-memory animation). */
export function currentMcmetaText(): string {
  const doc = useTextureEditorStore.getState().doc;
  if (!doc?.animation) return '';
  return JSON.stringify(buildMcmeta(doc.animation, doc.frameHeight, doc.width), null, 2);
}

/** Re-reads `*.mcmeta` from disk and applies it without touching pixels. */
export async function importAnimationMetaFromDisk(): Promise<{ ok: boolean; error?: string }> {
  const doc = useTextureEditorStore.getState().doc;
  if (!doc) return { ok: false, error: '当前没有打开贴图' };
  try {
    const text = (await readTextFile(`${doc.path}.mcmeta`)).replace(/^\uFEFF/, '').trim();
    return useTextureEditorStore.getState().applyAnimationMeta(text);
  } catch (err) {
    return { ok: false, error: `读取 mcmeta 失败：${errorMessage(err)}` };
  }
}
