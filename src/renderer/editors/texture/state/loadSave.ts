import type { ProjectSessionInfo } from '@shared/types';
import type { ResourceEdit } from '@shared/resourceTools';
import { animationFromMcmeta, buildMcmeta, serializeMcmeta } from '../core/animation';
import { FLIPBOOK, atlasTile, flipbookEntry, mergeFlipbook, removeFlipbook, parseMetadata, readFlipbook } from '../core/flipbook';
import { encodeSource, decodeSource, fingerprint, type SourceBase } from '../core/sources';
import { api, errorMessage, toBytes } from '../../../api';
import { useProjectStore } from '../../../store/projectStore';
import { useUiStore } from '../../../store/uiStore';
import { isBedrockProject } from '../../../utils/workMode';
import { loadReferenceTexture } from '../../../utils/texture';
import { decodePng, encodePng } from '../../../utils/image';
import {
  createDocument, captureDoc, restoreDoc, imageFromCanvas, renderSheet, type TextureDoc,
} from '../model/document';
import { useTextureEditorStore } from './editorStore';
import { useBrushStore } from './brushStore';
import { editorViews } from '../../editorViews';

type Origin = SourceBase & { root: string; wasAnimated: boolean };
const changes = new WeakMap<TextureDoc, number>();
const origins = new WeakMap<TextureDoc, Origin>();
const drafts = new Map<string, TextureDoc>();
let draftsOwner: string | null = null;
let loadToken = 0;
let referenceToken = 0;
let referenceOwner: { doc: TextureDoc; stamp: unknown } | null = null;
let lastAttempt: { root: string; path: string } | null = null;
let loading: { root: string; path: string; task: Promise<void> } | undefined;
const notify = (...args: Parameters<ReturnType<typeof useUiStore.getState>['notify']>) => useUiStore.getState().notify(...args);
const encoder = new TextEncoder();

// Serialize draft writes and commits. A late autosave must never resurrect a saved draft.
let pending = Promise.resolve();
function enqueue<T>(action: () => Promise<T>): Promise<T> {
  const next = pending.then(action);
  pending = next.then(() => undefined, () => undefined);
  return next;
}

let timer: ReturnType<typeof setTimeout> | null = null;
let scheduled: TextureDoc | null = null;
function cancelDraft(doc: TextureDoc) {
  if (scheduled !== doc) return;
  if (timer) clearTimeout(timer);
  timer = null;
  scheduled = null;
}

function persistDraft(doc: TextureDoc) {
  cancelDraft(doc);
  const origin = origins.get(doc);
  if (!origin || !doc.dirty) return;
  void enqueue(async () => {
    if (!doc.dirty) return;
    await api.project.textureSource(origin.root, doc.path, 'draft', encodeSource(captureDoc(doc), origin));
    // Only evict after the durable copy exists.
    if (origin.root === draftsOwner && drafts.size > 8 && drafts.get(doc.path) === doc) drafts.delete(doc.path);
  }).catch(err => notify('warning', '自动保存草稿失败，请手动保存', errorMessage(err)));
}

useTextureEditorStore.subscribe((state, previous) => {
  if (previous.doc && state.doc !== previous.doc) {
    referenceOwner = null;
    if (scheduled === previous.doc) persistDraft(previous.doc);
  }
  if (!state.doc?.dirty || state.revision === previous.revision) return;
  const doc = state.doc;
  changes.set(doc, (changes.get(doc) ?? 0) + 1);
  // Throttle, rather than continuously postponing recovery while drawing.
  if (scheduled === doc) return;
  scheduled = doc;
  timer = setTimeout(() => persistDraft(doc), 650);
});

function rememberPaint() {
  const state = useTextureEditorStore.getState();
  const root = state.doc && origins.get(state.doc)?.root;
  if (!root || root !== useProjectStore.getState().info?.filePath) return;
  const { color, symmetry, onionOpacity, tilePreview, wrap, showSeams } = state;
  editorViews.set(root, '', { paint: {
    tool: useUiStore.getState().activeTool, brush: useBrushStore.getState().activeBrushId,
    color, symmetry, onionOpacity, tilePreview, wrap, showSeams,
  } });
}

useUiStore.subscribe((s, old) => { if (s.activeTool !== old.activeTool) rememberPaint(); });
useBrushStore.subscribe((s, old) => { if (s.activeBrushId !== old.activeBrushId) rememberPaint(); });
useTextureEditorStore.subscribe((state, old) => {
  const { doc, manualViewport, zoom, pan, selectedLayerIds } = state;
  const root = doc && origins.get(doc)?.root;
  if (!root || !doc) return;
  if (doc !== old.doc || state.color !== old.color || state.symmetry !== old.symmetry ||
      state.tilePreview !== old.tilePreview || state.wrap !== old.wrap || state.showSeams !== old.showSeams ||
      state.onionOpacity !== old.onionOpacity) rememberPaint();
  // A paint stroke can emit hundreds of canvas ticks. Only persist actual view changes.
  if (doc === old.doc && state.revision === old.revision && selectedLayerIds === old.selectedLayerIds &&
      manualViewport === old.manualViewport && zoom === old.zoom && pan === old.pan &&
      !doc.animation?.playing) return;
  editorViews.set(root, doc.path, { texture: {
    width: doc.width, height: doc.height, frameHeight: doc.frameHeight, frame: doc.frameIndex,
    active: doc.activeLayerId, layers: selectedLayerIds.slice(0, 512),
    ...(manualViewport ? { zoom, pan } : {}),
  } });
});

useProjectStore.subscribe((state, old) => {
  const changed = state.info?.filePath !== old.info?.filePath;
  if (changed || state.activePath !== old.activePath || state.activeSource !== old.activeSource) {
    ++loadToken;
    loading = undefined;
  }
  if (changed) {
    editorViews.flush();
    ensureDraftOwner();
    const editor = useTextureEditorStore.getState();
    if (editor.loadState !== 'idle') editor.clearDocument();
  }
});

function ensureDraftOwner(): void {
  const owner = useProjectStore.getState().info?.filePath ?? null;
  if (owner !== draftsOwner) {
    drafts.clear();
    draftsOwner = owner;
  }
}

export function stashCurrentDraft(): void {
  ensureDraftOwner();
  const doc = useTextureEditorStore.getState().doc;
  if (!doc?.dirty || origins.get(doc)?.root !== draftsOwner || drafts.has(doc.path)) return;
  drafts.set(doc.path, doc);
  persistDraft(doc);
}

export function hasDraft(path: string): boolean {
  ensureDraftOwner();
  return drafts.has(path);
}

export function discardDraft(path: string): void {
  ensureDraftOwner();
  const doc = drafts.get(path);
  if (doc) cancelDraft(doc);
  drafts.delete(path);
  const root = draftsOwner;
  if (root) void enqueue(() => api.project.textureSource(root, path, 'draft', null))
    .catch(err => notify('warning', '清除草稿失败', errorMessage(err)));
}

async function readMeta(info: ProjectSessionInfo, path: string) {
  const bedrock = isBedrockProject(info);
  const file = bedrock ? FLIPBOOK : path + '.mcmeta';
  let bytes: Uint8Array | null = null;
  try {
    bytes = toBytes(await api.project.readFile(file));
  } catch (err) {
    if (!/ENOENT/.test(errorMessage(err))) throw err;
  }
  const raw = bytes ? parseMetadata(new TextDecoder().decode(bytes)) : bedrock ? [] : {};
  if (!bedrock && (!raw || typeof raw !== 'object' || Array.isArray(raw))) throw new Error('无效的 .mcmeta 文件。');
  const entry = bedrock ? flipbookEntry(raw, path) : (raw as Record<string, unknown>).animation;
  const hash = entry === undefined ? null : fingerprint(encoder.encode(JSON.stringify(entry)));
  return { raw, hash, file, fullHash: bytes ? fingerprint(bytes) : null };
}

async function readSource(root: string, path: string, kind: 'draft' | 'saved') {
  try {
    const data = await api.project.textureSource(root, path, kind);
    return data && decodeSource(toBytes(data));
  } catch (err) {
    if (useProjectStore.getState().info?.filePath === root) {
      notify('warning', kind === 'draft' ? '草稿未能读取' : '分层原稿未能读取', errorMessage(err));
    }
    return null;
  }
}

export async function loadTexture(path: string, options: { force?: boolean; discard?: boolean } = {}): Promise<void> {
  ensureDraftOwner();
  const { info, activeSource, activePath } = useProjectStore.getState();
  if (!info || activeSource === 'reference' || path !== activePath) return;
  const root = info.filePath;
  const doc = useTextureEditorStore.getState().doc;
  if (!options.force && doc?.path === path && origins.get(doc)?.root === root) return;
  if (!options.discard && loading?.root === root && loading.path === path) return loading.task;
  const token = ++loadToken;
  const task = readTexture(info, path, token, options);
  loading = { root, path, task };
  try { await task; } finally { if (loading?.task === task) loading = undefined; }
}

/** Called by the project watcher. A file change can race with painting, saving or navigation. */
export async function refreshExternalTexture(path: string, hash: string, metaChanged: boolean): Promise<void> {
  const { info, activePath, activeSource } = useProjectStore.getState();
  if (!info || activeSource !== 'project' || activePath !== path) return;
  if (loading) {
    if (loading.path !== path || loading.root !== info.filePath) return;
    const generation = loadToken;
    await loading.task;
    if (generation !== loadToken) return;
  }
  const editor = useTextureEditorStore.getState();
  const { doc } = editor;
  const root = info.filePath;
  if (doc ? doc.path !== path : editor.loadState !== 'error' || lastAttempt?.path !== path || lastAttempt.root !== root) return;
  const origin = doc && origins.get(doc);
  if (doc && origin?.root !== root) return;
  const token = loadToken;
  const current = () => token === loadToken && doc === useTextureEditorStore.getState().doc;
  const warn = () => notify('warning', '磁盘贴图已更改，保留当前编辑与草稿，请核对后再保存', path);
  try {
    await pending;
    if (!current()) return;
    if (origin?.png === hash && (!metaChanged || (await readMeta(info, path)).hash === origin.meta)) return;
    if (!current()) return;
    const draft = doc?.dirty || hasDraft(path) || await api.project.textureSource(root, path, 'draft');
    if (!current()) return;
    if (draft || doc?.dirty || hasDraft(path)) return warn();
    // Leave a healthy document visible until its replacement has decoded successfully.
    await readTexture(info, path, ++loadToken, { external: true });
  } catch (error) {
    if (current()) notify('warning', '无法核对磁盘贴图，已保留当前状态', errorMessage(error));
  }
}

async function readTexture(info: ProjectSessionInfo, path: string, token: number, options: { discard?: boolean; external?: boolean }) {
  const root = info.filePath;
  const store = useTextureEditorStore.getState();
  const live = () => token === loadToken && useProjectStore.getState().activePath === path &&
    useProjectStore.getState().activeSource !== 'reference' && useProjectStore.getState().info?.filePath === root;
  if (store.doc && store.doc.path !== path) stashCurrentDraft();
  lastAttempt = { root, path };
  if (!options.external || !store.doc) store.beginLoad(path);
  try {
    await pending;
    if (!live()) return;
    const memory = drafts.get(path);
    if (memory && !options.discard && !options.external) {
      drafts.delete(path);
      useTextureEditorStore.getState().adoptDocument(memory);
      return;
    }
    const bytes = toBytes(await api.project.readFile(path));
    if (!live()) return;
    const bitmap = await decodePng(bytes);
    if (!live()) { bitmap.close(); return; }
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
    bitmap.close();
    const image = imageFromCanvas(canvas);
    let animation = null;
    let frameHeight: number | undefined;
    const origin: Origin = { root, png: fingerprint(bytes), meta: null, wasAnimated: false };
    try {
      const meta = await readMeta(info, path);
      if (!live()) return;
      origin.meta = meta.hash;
      if (isBedrockProject(info)) {
        animation = readFlipbook(meta.raw, path, image.width, image.height);
        if (animation) frameHeight = image.width;
      } else {
        const parsed = animationFromMcmeta(meta.raw, image.width, image.height);
        animation = parsed?.animation ?? null;
        frameHeight = parsed?.frameHeight;
      }
    } catch (err) {
      if (!live()) return;
      notify('warning', '动画配置无法读取，当前仅显示贴图', errorMessage(err));
    }
    origin.wasAnimated = Boolean(animation);
    const doc = createDocument(path, image, animation, frameHeight);
    const draft = options.discard || options.external ? null : await readSource(root, path, 'draft');
    if (!live()) return;
    const matches = (base: SourceBase) => base.png === origin.png && base.meta === origin.meta;
    if (draft && (matches(draft.base) || window.confirm(
      '磁盘贴图或动画配置已变化。恢复旧草稿后，保存会覆盖磁盘版本。' +
      '\n' + path + '\n确定恢复草稿？取消将打开磁盘版本。'))) {
      restoreDoc(doc, draft.snapshot);
      doc.dirty = true;
      notify('info', '已恢复分层草稿，请核对后保存', path);
    } else {
      const saved = await readSource(root, path, 'saved');
      if (!live()) return;
      if (saved && matches(saved.base) && saved.snapshot.width === image.width && saved.snapshot.height === image.height) {
        restoreDoc(doc, saved.snapshot);
      } else if (saved && saved.base.png === origin.png &&
                 saved.snapshot.width === image.width && saved.snapshot.height === image.height) {
        // External edits to animation timing must not flatten the source layers.
        restoreDoc(doc, { ...saved.snapshot, animation, frameIndex: 0, frameHeight: frameHeight ?? image.height });
      } else if (!draft && saved && saved.snapshot.layers.length > 1 && !options.discard && !options.external &&
          window.confirm('磁盘 PNG 已更改。\n' + path + '\n确定载入旧分层原稿？保存后会替换磁盘 PNG。取消将使用磁盘版本。')) {
        restoreDoc(doc, saved.snapshot);
        doc.dirty = true;
      } else if (saved && !matches(saved.base)) {
        notify('info', '已按磁盘版本打开，未自动套用旧原稿', path);
      }
    }
    if (!live()) return;
    if (options.external && store.doc) {
      if (useTextureEditorStore.getState().doc !== store.doc) return;
      if (store.doc.dirty || hasDraft(path)) {
        notify('warning', '磁盘贴图已更改，保留当前编辑与草稿，请核对后再保存', path);
        return;
      }
    }
    origins.set(doc, origin);
    useTextureEditorStore.getState().adoptDocument(doc);
  } catch (err) {
    if (token !== loadToken) return;
    if (options.external && store.doc) notify('warning', '磁盘贴图读取失败，已保留当前版本', errorMessage(err));
    else useTextureEditorStore.getState().failLoad('读取贴图失败：' + errorMessage(err));
  }
}

export async function refreshReferenceForActive(): Promise<void> {
  const { doc, setReference, setReferenceState } = useTextureEditorStore.getState();
  const info = useProjectStore.getState().info;
  if (!doc || !info?.reference?.available || !info.reference.readable) {
    referenceToken++;
    referenceOwner = null;
    setReference(null);
    setReferenceState('idle');
    return;
  }
  if (referenceOwner?.doc === doc && referenceOwner.stamp === info.reference.importedAt &&
      ['ready', 'loading'].includes(useTextureEditorStore.getState().referenceState)) return;
  referenceOwner = { doc, stamp: info.reference.importedAt };
  const token = ++referenceToken;
  setReferenceState('loading');
  try {
    const reference = await loadReferenceTexture(doc.path);
    if (token !== referenceToken || doc !== useTextureEditorStore.getState().doc) return;
    setReference(imageFromCanvas(reference.canvas));
    setReferenceState('ready');
  } catch {
    if (token !== referenceToken || doc !== useTextureEditorStore.getState().doc) return;
    setReference(null);
    setReferenceState('unavailable');
  }
}

export async function reloadTextureFromDisk(): Promise<void> {
  const doc = useTextureEditorStore.getState().doc;
  if (!doc) return;
  cancelDraft(doc);
  discardDraft(doc.path);
  await loadTexture(doc.path, { force: true, discard: true });
}

async function animationEdit(info: ProjectSessionInfo, doc: TextureDoc, origin: Origin) {
  if (!doc.animation && !origin.wasAnimated) return null;
  const meta = await readMeta(info, doc.path);
  if (meta.hash !== origin.meta) throw new Error('动画配置已在外部修改，请重新读取配置再保存。');
  const bedrock = isBedrockProject(info);
  let updated: unknown;
  if (!doc.animation) {
    // Undoing a previously saved animation must also clear the corresponding metadata.
    if (bedrock) updated = removeFlipbook(meta.raw, doc.path);
    else {
      const { animation: _oldAnimation, ...other } = meta.raw as Record<string, unknown>;
      updated = other;
    }
  } else if (bedrock) {
    if (doc.frameHeight !== doc.width) throw new Error('基岩版动画需要正方形帧，请调整单帧尺寸。');
    const terrain = 'textures/terrain_texture.json';
    const tile = info.files.some(file => file.path === terrain)
      ? atlasTile(parseMetadata(new TextDecoder().decode(toBytes(await api.project.readFile(terrain)))), doc.path) : undefined;
    updated = mergeFlipbook(meta.raw, doc.path, doc.animation, tile);
  } else {
    updated = { ...(meta.raw as object), ...buildMcmeta(doc.animation, doc.frameHeight, doc.width) };
  }
  const entry = bedrock ? flipbookEntry(updated, doc.path) : (updated as Record<string, unknown>).animation;
  return {
    edit: { path: meta.file, expectedHash: meta.fullHash, data: encoder.encode(serializeMcmeta(updated as Record<string, unknown>)) },
    hash: entry === undefined ? null : fingerprint(encoder.encode(JSON.stringify(entry))),
  };
}

export function saveTexture(): Promise<boolean> {
  const doc = useTextureEditorStore.getState().doc;
  const info = useProjectStore.getState().info;
  const origin = doc && origins.get(doc);
  if (!doc || !origin || !info || info.filePath !== origin.root) return Promise.resolve(false);
  cancelDraft(doc);
  return enqueue(async () => {
    try {
      const revision = changes.get(doc);
      const snapshot = captureDoc(doc);
      const sheet = renderSheet(doc);
      const frozen = { ...doc, animation: snapshot.animation };
      const [bytes, metadata] = await Promise.all([encodePng(sheet), animationEdit(info, frozen, origin)]);
      const edits: ResourceEdit[] = [{ path: doc.path, data: bytes, expectedHash: origin.png }];
      if (metadata) edits.push(metadata.edit);
      const next = { png: fingerprint(bytes), meta: metadata ? metadata.hash : origin.meta, wasAnimated: Boolean(snapshot.animation) };
      // Keep a recoverable document even if the process exits between the pack and source writes.
      await api.project.textureSource(origin.root, doc.path, 'draft', encodeSource(snapshot, origin));
      await api.project.applyResourceEdits(origin.root, edits);
      Object.assign(origin, next);
      await api.project.textureSource(origin.root, doc.path, 'saved', encodeSource(snapshot, next));
      await api.project.textureSource(origin.root, doc.path, 'draft', null);
      const state = useTextureEditorStore.getState();
      const unchanged = changes.get(doc) === revision;
      if (state.doc === doc && unchanged) state.markSaved();
      else if (state.doc !== doc && unchanged && drafts.get(doc.path) === doc) {
        doc.dirty = false;
        drafts.delete(doc.path);
      } else if (doc.dirty) persistDraft(doc);
      if (useProjectStore.getState().info?.filePath === origin.root) {
        await useProjectStore.getState().setProgress(doc.path, 'modified');
      }
      if (!unchanged) {
        notify('info', '已保存先前编辑，最新修改仍在草稿中', doc.path);
        return false;
      }
      notify('success', metadata ? '已保存分层原稿和动画配置' : '已保存分层原稿与 PNG', doc.path);
      return true;
    } catch (err) {
      persistDraft(doc);
      notify('error', '保存贴图失败，已保留当前编辑', errorMessage(err));
      return false;
    }
  });
}

export function currentMcmetaText(): string {
  const doc = useTextureEditorStore.getState().doc;
  if (!doc?.animation) return '';
  return JSON.stringify(buildMcmeta(doc.animation, doc.frameHeight, doc.width), null, 2);
}

export async function importAnimationMetaFromDisk(): Promise<{ ok: boolean; error?: string }> {
  const doc = useTextureEditorStore.getState().doc;
  const info = useProjectStore.getState().info;
  if (!doc || !info) return { ok: false, error: '当前没有打开贴图' };
  try {
    const meta = await readMeta(info, doc.path);
    let raw = meta.raw;
    if (isBedrockProject(info)) {
      const animation = readFlipbook(raw, doc.path, doc.width, doc.height);
      if (!animation) throw new Error('未找到此贴图的 flipbook 条目。');
      raw = buildMcmeta(animation, doc.width, doc.width);
    }
    if (useTextureEditorStore.getState().doc !== doc) throw new Error('已切换贴图');
    const result = useTextureEditorStore.getState().applyAnimationMeta(JSON.stringify(raw));
    const origin = origins.get(doc);
    if (result.ok && origin) { origin.meta = meta.hash; origin.wasAnimated = true; }
    return result;
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}
