// Shared texture actions for the model workspace.
//
// Historically the texture dialogs owned `bindTextureToOpenModel`; round 2 also
// needs it for drag & drop / Ctrl+V, so the logic lives here and the dialogs
// import it. The hook at the bottom wires the model panel (and the right model
// sidebar) to internal asset drags, OS file drops and the in-app asset
// clipboard without duplicating binding rules.

import { createElement, useCallback, useEffect, useRef, useState } from 'react';
import {
  FACE_NAMES,
  type FaceName,
  type ModelElement,
  modelNameFromPath,
  parseModelJson,
} from '@shared/model/modelFormat';
import { bindTextureToModel, textureRefFromPath } from '@shared/model/textureBinding';
import { api, errorMessage, readTextFile } from '../../api';
import {
  useAssetClipboardStore,
  type CopiedAsset,
} from '../../store/clipboardStore';
import { useProjectStore } from '../../store/projectStore';
import { useUiStore, type NotificationKind } from '../../store/uiStore';
import { matchesShortcut } from '../../shortcuts';
import {
  ASSET_DRAG_MIME,
  acceptDrop,
  droppedFiles,
  hasOsFileDrag,
  readAssetDrag,
} from '../../utils/assetTransfer';
import {
  canPasteElementInto,
  elementClipboardWins,
  pasteClipboardInto,
  useElementClipboardStore,
  type CopiedItem,
  type PasteClipboardResult,
} from './elementClipboard';
import {
  createGroup,
  getSelectedGroup,
  readModelGroups,
  useElementGroupSelectionStore,
  writeModelGroups,
} from './elementGroups';
import { useModelSession } from './session';
import { patchSelectedFaces } from './faceSelection';
import { cloneElementsWithTextureSlots, mergeTextureSlots } from './textureSlotMerge';

/** Unique per drop, so two merges of the same source are separate undo steps. */
let modelMergeSequence = 0;
let modelImplantSequence = 0;

export interface TextureBindingOutcome {
  slot: string;
  boundFaces: FaceName[];
  createdSlot: boolean;
}

/** Per-drop overrides: used by the 贴图 area drop target (single face / all selected). */
export interface TextureAttachOptions {
  /** Faces to replace instead of `useModelSession.selectedFaces`. */
  faces?: readonly FaceName[];
  /** Element to bind instead of `useModelSession.selectedElement` (null = none). */
  elementIndex?: number | null;
}

/** Bare refs / blockstate paths decide `assets/<namespace>` defaults. */
function modelAssetPath(): string | null {
  const session = useModelSession.getState();
  if (session.path) return session.path;
  return useProjectStore.getState().activePath;
}

function namespaceFor(path: string | null): string {
  return /assets\/([^/]+)\//.exec(path ?? '')?.[1] ?? useModelSession.getState().namespace ?? 'minecraft';
}

function isItemModel(path: string | null): boolean {
  return /\/models\/item\//.test(path ?? '');
}

/** True for `assets/<ns>/models|blockstates/**.json`. */
function isModelLikePath(path: string | null): boolean {
  return !!path && /\/(?:models|blockstates)\/.+\.json$/i.test(path.replace(/\\/g, '/'));
}

/**
 * Binds a freshly created/imported PNG into the open model document: adds (or
 * reuses) a texture slot, points the selected faces at `#<slot>` and persists
 * the model JSON. One `mutateModel` call keeps slot + face changes in a single
 * undo step.
 *
 * Returns null when no model is loaded (blockstate / no editor), so the texture
 * keeps the legacy stand-alone behaviour.
 */
export async function bindTextureToOpenModel(
  target: string,
  notify: (kind: NotificationKind, text: string, detail?: string) => void,
  options: TextureAttachOptions = {},
): Promise<TextureBindingOutcome | null> {
  const session = useModelSession.getState();
  const model = session.model;
  if (!model) return null;
  const ref = textureRefFromPath(target);
  if (!ref) return null;
  const elementIndex = options.elementIndex !== undefined ? options.elementIndex
    : session.selectedElement >= 0 ? session.selectedElement : null;
  const binding = bindTextureToModel(model, ref, {
    elementIndex,
    faces: options.faces ?? session.selectedFaces,
  });
  // Keep slot allocation and pruning from the shared binder, but only bind
  // the texture in this editor. Copying UVs is a separate explicit action.
  if (elementIndex !== null && binding.elements && model.elements?.[elementIndex]) {
    const element = model.elements[elementIndex];
    const faces = patchSelectedFaces(element, binding.boundFaces, { texture: '#' + binding.slot });
    if (!faces) binding.elements = null;
    else binding.elements[elementIndex] = { ...element, faces };
  }
  if (binding.createdSlot || binding.elements) {
    session.mutateModel((draft) => {
      draft.textures = binding.textures;
      if (binding.elements) draft.elements = binding.elements;
    }, `texture-bind-${target}`);
    // Keep generated models in memory until the user explicitly creates one.
    if (!session.textureDraft && !(await useModelSession.getState().save())) {
      notify('warning', '模型未保存', '已保留贴图绑定，请手动保存');
    }
  }
  return { slot: binding.slot, boundFaces: binding.boundFaces, createdSlot: binding.createdSlot };
}

/** Notification suffix with the slot number (and bound-face count). */
export function textureBindingNote(outcome: TextureBindingOutcome | null): string {
  if (!outcome || !outcome.slot) return '';
  const faces = outcome.boundFaces.length > 0 ? `，已绑定 ${outcome.boundFaces.length} 个面` : '';
  return `（槽位 #${outcome.slot}${faces}）`;
}

/**
 * Adds an existing project texture to the open model's texture library and
 * binds it to the selected faces (round 1 dialog behaviour, reused by drop and
 * paste). Returns null when nothing could be bound.
 */
export async function addTextureToOpenModel(
  target: string,
  notify: (kind: NotificationKind, text: string, detail?: string) => void = useUiStore.getState().notify,
  options: TextureAttachOptions = {},
): Promise<TextureBindingOutcome | null> {
  const ref = textureRefFromPath(target);
  if (!ref) {
    notify('warning', '无法加入贴图库', `该文件不是 assets/<命名空间>/textures 下的 PNG：${target}`);
    return null;
  }
  if (!useModelSession.getState().model) {
    notify('warning', '当前没有打开的模型', target);
    return null;
  }
  const outcome = await bindTextureToOpenModel(target, notify, options);
  if (!outcome) return null;
  notify('success', `已加入贴图库${textureBindingNote(outcome)}`, target);
  return outcome;
}

/**
 * Drop target helper for the sidebar 贴图 area: bind the dropped PNG to the
 * currently selected element's face(s), replacing the existing material.
 *
 * - dropping on a selected chip targets the group, an unselected chip targets only itself;
 * - otherwise every enabled face in the current multi-selection is replaced;
 * - no element / no enabled face is a visible Chinese warning, never a silent
 *   no-op.
 */
async function attachTextureToSelectedFace(
  target: string,
  face: FaceName | null,
): Promise<void> {
  const notify = useUiStore.getState().notify;
  const session = useModelSession.getState();
  if (session.kind !== 'model' || !session.model) {
    notify('warning', '当前没有打开的模型', '请先打开方块模型');
    return;
  }
  const element = session.model.elements?.[session.selectedElement];
  if (session.selectedElement < 0 || !element) {
    notify('warning', '请先选中一个元素', '贴图将绑定到选中面');
    return;
  }
  let faces: FaceName[];
  if (face) {
    if (!element.faces[face]) {
      notify('warning', '该面未启用', `无法把贴图附着到 ${face} 面：该元素没有这个面`);
      return;
    }
    faces = session.selectedFaces.includes(face) ? session.selectedFaces : [face];
  } else {
    faces = session.selectedFaces.filter((name) => Boolean(element.faces[name]));
  }
  if (faces.length === 0) {
    notify('warning', '没有可附着的面', '请选择已启用的面');
    return;
  }
  await addTextureToOpenModel(target, notify, { faces });
}

/**
 * Drag a model onto the model workspace while another model is open: append all
 * of its elements to the current model and merge its texture slots (slot names
 * that collide with a different texture are renamed and the cloned elements'
 * `#slot` references rewritten).
 *
 * This is one in-memory edit (`mutateModel` exactly once) → exactly one undo
 * entry: Ctrl+Z restores both the previous elements and the previous textures.
 * Nothing is written to disk here; the document is only marked dirty, so the
 * user decides when to save.
 */
export async function mergeModelAssetIntoCurrent(sourcePath: string): Promise<boolean> {
  const normalized = sourcePath.replace(/\\/g, '/');
  const notify = useUiStore.getState().notify;
  const activePath = useProjectStore.getState().activePath;
  const initial = useModelSession.getState();
  // Empty model operation area (workspace is showing another file) or no current
  // model → open only. Opening a file is not an edit: no history, no write.
  if (!initial.path || !initial.model || activePath !== initial.path) return openModelAsset(normalized);
  if (initial.path === normalized) {
    notify('info', '该模型已经在编辑器中打开', normalized);
    return true;
  }
  if (!/\/models\/.+\.json$/i.test(normalized) || !/\/(?:models|blockstates)\//.test(normalized)) {
    notify('warning', '只能把模型 JSON 合并到当前模型', normalized);
    return false;
  }
  let source;
  try {
    source = parseModelJson(JSON.parse(await readTextFile(normalized)));
  } catch (error) {
    notify('error', '读取源模型失败', `${normalized}：${errorMessage(error)}`);
    return false;
  }
  const sourceElements = source.elements ?? [];
  if (sourceElements.length === 0) {
    notify('warning', '源模型没有可复制的元素', '请检查父模型');
    return false;
  }
  // Re-read after the async file read: a model switch must not receive the merge.
  const session = useModelSession.getState();
  if (!session.model || session.path !== initial.path) {
    notify('info', '当前模型已切换，已取消合并', normalized);
    return false;
  }
  const { textures, slotMap } = mergeTextureSlots(session.model.textures, source.textures);
  const clone = cloneElementsWithTextureSlots(sourceElements, slotMap);
  const firstNew = session.model.elements?.length ?? 0;
  // One mutateModel call → one undo entry. The sequence keeps the history key
  // unique, so pushHistory's 800ms coalescing cannot fold this merge into the
  // previous edit.
  session.mutateModel((draft) => {
    draft.textures = textures;
    draft.elements = [...(draft.elements ?? []), ...clone];
  }, `model-merge-${normalized}#${++modelMergeSequence}`);
  // Selection only — it must not add another history entry.
  session.selectElement(firstNew);
  notify(
    'success',
    `已从 ${normalized} 合并 ${clone.length} 个元素`,
    'Ctrl+Z 撤销',
  );
  return true;
}

/**
 * Drop a model onto the texture canvas: bring its texture slots into the model
 * that is currently open (textures only, no elements) and switch to the model
 * editor. With no open model the dragged model is simply opened.
 *
 * Like the element merge, this only edits the in-memory document: one undo
 * entry, no save. Ctrl+Z restores the previous texture map.
 */
export async function implantModelTexturesIntoCurrent(sourcePath: string): Promise<boolean> {
  const normalized = sourcePath.replace(/\\/g, '/');
  const notify = useUiStore.getState().notify;
  const initial = useModelSession.getState();
  if (!initial.path || !initial.model) return openModelAsset(normalized);
  if (initial.path === normalized) {
    useUiStore.getState().openEditor('model');
    notify('info', '该模型已经在编辑器中打开', normalized);
    return true;
  }
  let source;
  try {
    source = parseModelJson(JSON.parse(await readTextFile(normalized)));
  } catch (error) {
    notify('error', '读取源模型失败', `${normalized}：${errorMessage(error)}`);
    return false;
  }
  // Re-read after the async file read: a model switch must not receive the slots.
  const session = useModelSession.getState();
  if (!session.model || session.path !== initial.path) {
    notify('info', '当前模型已切换，已取消植入贴图', normalized);
    return false;
  }
  const { textures, added } = mergeTextureSlots(session.model.textures, source.textures);
  if (added.length > 0) {
    // Memory only + one undo entry. `modelImplantSequence` keeps the history key
    // unique so consecutive drops never coalesce into one 800ms undo step.
    session.mutateModel((draft) => {
      draft.textures = textures;
    }, `model-implant-textures-${normalized}#${++modelImplantSequence}`);
  }
  // The texture tab may be active: switch the workspace back to the model file
  // that received the slots, otherwise ModelEditor mounts against the PNG path.
  useProjectStore.getState().setActivePath(session.path);
  useUiStore.getState().openEditor('model');
  notify(
    added.length > 0 ? 'success' : 'info',
    added.length > 0 ? `已把 ${normalized} 的贴图植入当前模型` : '没有新的贴图槽位可植入',
    added.length > 0
      ? `新增 ${added.length} 个贴图槽位 · Ctrl+Z 撤销`
      : `当前模型已包含 ${normalized} 的全部贴图槽位`,
  );
  return true;
}

/** Opens an internal project model / blockstate in the workspace. */
export function openModelAsset(path: string): boolean {
  const normalized = path.replace(/\\/g, '/');
  if (!isModelLikePath(normalized)) {
    useUiStore.getState().notify('warning', '无法打开该文件', `不是模型或 blockstate JSON：${normalized}`);
    return false;
  }
  const inProject = (useProjectStore.getState().info?.files ?? []).some((file) => file.path === normalized);
  if (!inProject) {
    useUiStore.getState().notify('warning', '模型不在项目内', normalized);
    return false;
  }
  useProjectStore.getState().setActivePath(normalized);
  useUiStore.getState().openEditor('model');
  return true;
}

// ---------------------------------------------------------------------------
// Element clipboard (复制 / 粘贴元素，支持跨模型文件)
// ---------------------------------------------------------------------------

/** Toast / tooltip name for a clipboard item's source model. */
function elementSourceLabel(copied: CopiedItem): string {
  return copied.label?.trim() || modelNameFromPath(copied.sourcePath) || copied.sourcePath || '当前模型';
}

/** Source path + display label of the model currently open in the editor. */
function currentModelSource(): { sourcePath: string; label: string } {
  const session = useModelSession.getState();
  const sourcePath = session.path ?? useProjectStore.getState().activePath ?? '';
  return { sourcePath, label: modelNameFromPath(sourcePath) ?? '' };
}

/**
 * Copies `model.elements[index]` (default: the selected element) into the
 * element clipboard. Returns false when there is no element to copy, so the
 * Ctrl+C handler can leave the OS copy behaviour untouched.
 */
export function copyModelElement(index?: number): boolean {
  const session = useModelSession.getState();
  const target = index ?? session.selectedElement;
  const element = session.model?.elements?.[target];
  if (!element || target < 0) return false;
  const { sourcePath, label } = currentModelSource();
  const copied = useElementClipboardStore.getState().copyElement(element, sourcePath, label);
  if (!copied) return false;
  useUiStore.getState().notify(
    'success',
    `已复制元素（来自 ${elementSourceLabel(copied)}）`,
    sourcePath || undefined,
  );
  return true;
}

/**
 * Copies a whole element group: every member element in the group's stored
 * order, plus the group name. Pasting (see `pasteModelElement`) appends all of
 * them and recreates the group in the target model.
 */
export function copyModelGroup(groupId: string | null | undefined): boolean {
  const session = useModelSession.getState();
  const elements = session.model?.elements;
  if (!session.path || !elements) return false;
  const groups = readModelGroups(session.path, elements.length);
  const group = groups.find((item) => item.id === groupId);
  if (!group) return false;
  const members = group.elements
    .map((index) => elements[index])
    .filter((element): element is ModelElement => Boolean(element));
  if (members.length === 0) {
    useUiStore.getState().notify(
      'warning',
      `组「${group.name}」没有可复制的元素`,
      '先给该组加入元素，或改复制单个元素',
    );
    return false;
  }
  const { sourcePath, label } = currentModelSource();
  const copied = useElementClipboardStore
    .getState()
    .copyGroup(members, group.name, sourcePath, label);
  if (!copied) return false;
  useUiStore.getState().notify(
    'success',
    `已复制组「${copied.name}」（${members.length} 个元素）`,
    sourcePath || undefined,
  );
  return true;
}

/** Ctrl+C target: the selected element (kept for the sidebar row buttons). */
export function copySelectedElement(): boolean {
  return copyModelElement();
}

/**
 * Ctrl+C target: the highlighted element group when the element list has one
 * selected, otherwise the selected element. Both branches fill the same
 * clipboard, so Ctrl+V / the 「粘贴」 button stay content-agnostic.
 */
export function copyModelSelection(): boolean {
  const session = useModelSession.getState();
  const elementCount = session.model?.elements?.length ?? 0;
  const groups = session.path ? readModelGroups(session.path, elementCount) : [];
  const group = getSelectedGroup(groups);
  if (group) return copyModelGroup(group.id);
  return copySelectedElement();
}

/** Unique history key per paste, so consecutive pastes are separate undo steps. */
let pasteSequence = 0;

/**
 * Appends the element clipboard content (one element, or every element of a
 * copied group) to the current model document.
 *
 * - one `mutateModel` call → one undo entry (`element-paste-<n>`) and `dirty`;
 * - deep-clones the clipboard content, so pasting twice yields independent
 *   elements and the clipboard itself is never edited;
 * - a group paste also creates a same-named group in the target model (renamed
 *   `名称 2` when the name is taken there) and stores it in the project settings;
 * - selects the first new element and notifies, but never saves the model.
 *
 * Returns false (with a warning toast) when the clipboard is empty or the
 * current document cannot own elements (blockstate / parent-only model).
 */
export function pasteModelElement(): boolean {
  const session = useModelSession.getState();
  const copied = useElementClipboardStore.getState().copied;
  if (!copied) {
    useUiStore.getState().notify(
      'warning',
      '剪贴板里没有元素或组',
      '先按 Ctrl+C 复制元素或组',
    );
    return false;
  }
  if (session.kind !== 'model' || !session.model) {
    useUiStore.getState().notify(
      'warning',
      '当前文件不能粘贴元素',
      '请切换到方块模型后粘贴',
    );
    return false;
  }
  if (!canPasteElementInto(session.model)) {
    useUiStore.getState().notify(
      'warning',
      '该模型没有 elements',
      '请先点击「＋」新增元素',
    );
    return false;
  }
  const plan: { result: PasteClipboardResult | null } = { result: null };
  session.mutateModel((draft) => {
    plan.result = pasteClipboardInto(draft, copied);
  }, `element-paste-${++pasteSequence}`);
  const pasted = plan.result;
  if (!pasted) return false;
  const firstIndex = pasted.indexes[0] ?? -1;
  useModelSession.getState().selectElement(firstIndex);
  const source = elementSourceLabel(copied);
  if (copied.kind === 'group' && pasted.groupName) {
    const target = useModelSession.getState();
    const elementCount = target.model?.elements?.length ?? 0;
    const created = createGroup(
      readModelGroups(target.path, elementCount),
      pasted.groupName,
      pasted.indexes,
    );
    void writeModelGroups(target.path, created.groups, elementCount);
    useUiStore.getState().notify(
      'success',
      `已粘贴组「${created.group.name}」（${pasted.indexes.length} 个元素）`,
      `来自 ${source} · 已选中 #${firstIndex + 1}`,
    );
    return true;
  }
  useUiStore.getState().notify(
    'success',
    '已粘贴元素',
    `来自 ${source} · 已选中 #${firstIndex + 1}`,
  );
  return true;
}

// The element / group clipboard survives model-file switches (cross-file paste)
// but is dropped when another project is opened / the project is closed.
let clipboardProject: string | null = useProjectStore.getState().info?.filePath ?? null;
useProjectStore.subscribe((state) => {
  const next = state.info?.filePath ?? null;
  if (next === clipboardProject) return;
  clipboardProject = next;
  useElementClipboardStore.getState().clear();
  useElementGroupSelectionStore.getState().clear();
});

// ---------------------------------------------------------------------------
// OS file imports (drop)
// ---------------------------------------------------------------------------

/** `my texture.png` → `mytexture`; only `[a-zA-Z0-9_.-]` survives. */
function safeAssetBaseName(fileName: string): string {
  const base = fileName
    .replace(/\.[^.]+$/, '')
    .replace(/[^a-zA-Z0-9_.-]/g, '')
    .slice(0, 64);
  return base || 'texture';
}

/** First free `folder/<base>[-N]<extension>` (case-insensitive). */
function uniqueAssetTarget(
  files: ReadonlyArray<{ path: string }>,
  folder: string,
  base: string,
  extension: string,
): string {
  const existing = new Set(files.map((file) => file.path.toLowerCase()));
  for (let index = 0; index < 1000; index++) {
    const suffix = index === 0 ? '' : `-${index}`;
    const target = `${folder}/${base}${suffix}${extension}`;
    if (!existing.has(target.toLowerCase())) return target;
  }
  return `${folder}/${base}-${Date.now()}${extension}`;
}

async function importOsPng(file: File): Promise<string> {
  const targetPath = modelAssetPath();
  const folder = `assets/${namespaceFor(targetPath)}/textures/${isItemModel(targetPath) ? 'item' : 'block'}`;
  const target = uniqueAssetTarget(
    useProjectStore.getState().info?.files ?? [],
    folder,
    safeAssetBaseName(file.name),
    '.png',
  );
  await api.project.writeFile(target, new Uint8Array(await file.arrayBuffer()));
  await useProjectStore.getState().refresh();
  return target;
}

async function importOsModel(file: File): Promise<string> {
  const text = (await file.text()).replace(/^\uFEFF/, '');
  // Fail before writing when the file is not valid JSON.
  JSON.parse(text);
  const targetPath = modelAssetPath();
  const target = uniqueAssetTarget(
    useProjectStore.getState().info?.files ?? [],
    `assets/${namespaceFor(targetPath)}/models/block`,
    safeAssetBaseName(file.name),
    '.json',
  );
  await api.project.writeFile(target, new TextEncoder().encode(text));
  await useProjectStore.getState().refresh();
  return target;
}

// ---------------------------------------------------------------------------
// Drop / paste handling
// ---------------------------------------------------------------------------

function isTextEntryTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

interface ModelDropTarget {
  /** True when the pointer is over the sidebar 贴图 area (data-model-texture-drop). */
  textureArea: boolean;
  /** Specific face chip under the pointer, if any. */
  face: FaceName | null;
}

const EMPTY_DROP_TARGET: ModelDropTarget = { textureArea: false, face: null };

/** Reads the `贴图` area / per-face drop target markers from the event target. */
function dropTargetOf(target: EventTarget | null): ModelDropTarget {
  if (!(target instanceof Element)) return EMPTY_DROP_TARGET;
  const textureArea = Boolean(target.closest('[data-model-texture-drop]'));
  const rawFace = target.closest('[data-face-name]')?.getAttribute('data-face-name') ?? null;
  const face =
    rawFace && FACE_NAMES.includes(rawFace as FaceName) ? (rawFace as FaceName) : null;
  return { textureArea, face: textureArea ? face : null };
}

async function handleClipboardAsset(asset: CopiedAsset): Promise<void> {
  if (asset.kind === 'model') {
    // Same semantics as a model drop: merge into the open model, or just open
    // the file when the workspace has no current model. Never saves.
    await mergeModelAssetIntoCurrent(asset.path);
    return;
  }
  await addTextureToOpenModel(asset.path);
}

async function handleDrop(
  dataTransfer: DataTransfer | null,
  dropTarget: ModelDropTarget = EMPTY_DROP_TARGET,
): Promise<void> {
  const asset = readAssetDrag(dataTransfer);
  if (asset) {
    if (asset.kind === 'model') {
      // Project model asset → merge into the current model (open when empty).
      await mergeModelAssetIntoCurrent(asset.path);
      return;
    }
    if (dropTarget.textureArea) {
      // 贴图区：直接附着/替换当前面；旧槽位由 bindTextureToModel 清理。
      await attachTextureToSelectedFace(asset.path, dropTarget.face);
    } else {
      await addTextureToOpenModel(asset.path);
    }
    return;
  }

  const files = droppedFiles(dataTransfer);
  for (const file of files) {
    try {
      if (/\.png$/i.test(file.name)) {
        // importOsPng runs once per dropped file; the binding below is the only
        // one, so the texture is never added twice.
        const target = await importOsPng(file);
        if (dropTarget.textureArea) {
          await attachTextureToSelectedFace(target, dropTarget.face);
        } else {
          await addTextureToOpenModel(target);
        }
      } else if (/\.json$/i.test(file.name)) {
        const target = await importOsModel(file);
        openModelAsset(target);
      } else {
        useUiStore.getState().notify('warning', '不支持拖入该文件类型', file.name);
      }
    } catch (err) {
      useUiStore.getState().notify('error', '拖入文件失败', `${file.name}：${errorMessage(err)}`);
    }
  }
}

/** True when a drag carries an internal asset payload or OS files. */
function dragHasAsset(dataTransfer: DataTransfer | null): boolean {
  if (!dataTransfer) return false;
  if (hasOsFileDrag(dataTransfer)) return true;
  return Array.from(dataTransfer.types ?? []).includes(ASSET_DRAG_MIME);
}

export interface ModelAssetDropHandlers {
  onDragEnter(event: React.DragEvent<HTMLElement>): void;
  onDragOver(event: React.DragEvent<HTMLElement>): void;
  onDragLeave(event: React.DragEvent<HTMLElement>): void;
  onDrop(event: React.DragEvent<HTMLElement>): void;
}

export interface ModelAssetDrop {
  /** True while a supported drag hovers the host element. */
  dragging: boolean;
  /** True while the drag hovers the sidebar 贴图 area (face attach target). */
  overTexture: boolean;
  /** Attach to the host element (`ModelEditor` root / model sidebar). */
  dropProps: ModelAssetDropHandlers;
  /** Highlight layer rendered inside the host element. */
  overlay: React.ReactNode;
}

/**
 * Drag & drop + Ctrl+C / Ctrl+V target shared by the model panel root and the
 * right model sidebar.
 *
 * - internal texture: add to the texture library + bind the selected faces;
 * - internal model: merge its elements + texture slots into the current model
 *   (open it when the workspace has no current model). One undoable in-memory
 *   edit — never saved here;
 * - OS PNG: import under the model namespace, then bind;
 * - OS JSON: import as `assets/<ns>/models/block/<name>.json`, then open;
 * - Ctrl+C: copy the selected group (when the element list highlights one), else
 *   the selected element into the element clipboard;
 * - Ctrl+V: paste the newest clipboard — element / group (incl. across model
 *   files, a group recreates its grouping in the target) when the element
 *   clipboard was filled last, otherwise the in-app asset clipboard (a model
 *   asset follows the same merge / open rules as a model drop).
 */
export function useModelAssetDrop(): ModelAssetDrop {
  const [dragging, setDragging] = useState(false);
  const [overTexture, setOverTexture] = useState(false);
  const depthRef = useRef(0);
  const overTextureRef = useRef(false);

  /** Tracks whether the current drag hovers the sidebar 贴图 drop target. */
  const updateOverTexture = useCallback((event: React.DragEvent<HTMLElement>): void => {
    const next =
      event.target instanceof Element && Boolean(event.target.closest('[data-model-texture-drop]'));
    if (next === overTextureRef.current) return;
    overTextureRef.current = next;
    setOverTexture(next);
  }, []);

  const onDragEnter = useCallback(
    (event: React.DragEvent<HTMLElement>): void => {
      if (!dragHasAsset(event.dataTransfer)) return;
      event.preventDefault();
      depthRef.current += 1;
      setDragging(true);
      updateOverTexture(event);
    },
    [updateOverTexture],
  );

  const onDragOver = useCallback(
    (event: React.DragEvent<HTMLElement>): void => {
      if (!dragHasAsset(event.dataTransfer)) return;
      event.preventDefault();
      acceptDrop(event.dataTransfer);
      updateOverTexture(event);
    },
    [updateOverTexture],
  );

  const onDragLeave = useCallback((event: React.DragEvent<HTMLElement>): void => {
    event.preventDefault();
    depthRef.current = Math.max(0, depthRef.current - 1);
    if (depthRef.current === 0) {
      setDragging(false);
      overTextureRef.current = false;
      setOverTexture(false);
    }
  }, []);

  const onDrop = useCallback((event: React.DragEvent<HTMLElement>): void => {
    if (!dragHasAsset(event.dataTransfer)) return;
    event.preventDefault();
    const target = dropTargetOf(event.target);
    depthRef.current = 0;
    overTextureRef.current = false;
    setDragging(false);
    setOverTexture(false);
    void handleDrop(event.dataTransfer, target);
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      // The panel root and the model sidebar both mount this hook; the first
      // handler claims the shortcut, the second sees `defaultPrevented`.
      if (event.defaultPrevented) return;
      // Element copy/paste use the user-customisable shortcut registry.
      const copyAction = matchesShortcut(event, 'model.copyElement');
      const pasteAction = matchesShortcut(event, 'model.pasteElement');
      if (!copyAction && !pasteAction) return;
      if (useUiStore.getState().activeEditor !== 'model') return;
      // Only a model / blockstate document makes the model panel meaningful.
      if (!isModelLikePath(useProjectStore.getState().activePath)) return;
      if (isTextEntryTarget(event.target)) return;
      // Never steal the tree's own copy / paste shortcuts.
      if (
        event.target instanceof HTMLElement &&
        event.target.closest('.lh-project-tree, .lh-tree-embedded, .lh-tex-editor')
      ) {
        return;
      }
      // Do not copy / paste into an open dialog (import / create / settings…).
      if (document.querySelector('.lh-modal-backdrop')) return;

      if (copyAction) {
        // No selected element / group → keep the system copy (e.g. selected text).
        if (!copyModelSelection()) return;
        event.preventDefault();
        return;
      }

      // Paste: whichever clipboard was filled last wins. Copying a texture in
      // the project tree (asset clipboard) therefore still pastes the texture,
      // while copying a model element / group pastes that content — even across
      // files. Elements and groups share the same `copiedAt` clock.
      const copied = useElementClipboardStore.getState().copied;
      const asset = useAssetClipboardStore.getState().asset;
      if (copied && elementClipboardWins(copied.copiedAt, asset?.copiedAt)) {
        event.preventDefault();
        pasteModelElement();
        return;
      }
      if (!asset) return;
      event.preventDefault();
      void handleClipboardAsset(asset);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  return {
    dragging,
    overTexture,
    dropProps: { onDragEnter, onDragOver, onDragLeave, onDrop },
    // The sidebar 贴图 area draws its own compact hint + outline; the full-panel
    // overlay would hide it, so it is only shown outside that target.
    overlay:
      dragging && !overTexture
        ? createElement(
            'div',
            { className: 'lh-mmodel-drop-overlay', 'aria-hidden': true },
            createElement(
              'span',
              { className: 'lh-mmodel-drop-overlay-text' },
              '松开添加贴图或合并模型 · Ctrl+Z 撤销',
            ),
          )
        : null,
  };
}
