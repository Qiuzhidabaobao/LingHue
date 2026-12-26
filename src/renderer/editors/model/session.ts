import { askRecovery } from '../../utils/documentRecovery';
import { createRecovery, draftKey } from '../../utils/recoveryStore';
// Editor session for the M7 model / blockstate editor.
//
// The session owns the in-memory document, its undo/redo stack, the selection
// shared by the form + 3D viewport + right sidebar, and the debounced reference
// validation. It deliberately lives inside the model editor (the global store is
// not extended, per the M7 brief).

import { useMemo } from 'react';
import { create } from 'zustand';
import type { MappingEdit } from '@shared/model/faceUv';
import { patchSelectedFaces } from './faceSelection';
import {
  FACE_NAMES,
  type BlockstateFile,
  type FaceName,
  type JavaModel,
  type ModelDocIssue,
  type ModelElement,
  type ModelIssue,
  type ModelTemplateId,
  type Vec3,
  blockstateNameFromPath,
  createModelFromTemplate,
  isModelAssetPath,
  modelNameFromPath,
  modelPathFromName,
  namespaceFromAssetPath,
  normalizeModelRef,
  parseBlockstateJson,
  parseModelJson,
  sanitizeModelName,
  serializeBlockstateWithRaw,
  serializeModel,
  serializeModelWithRaw,
  textureRefToPath,
  validateBlockstateDoc,
  validateModelDoc,
} from '@shared/model/modelFormat';
import type { FileEntry } from '@shared/types';
import { api, toBytes } from '../../api';
import { useProjectStore } from '../../store/projectStore';
import { useUiStore } from '../../store/uiStore';
import { useModelWorkspaceStore } from './state/workspaceStore';
import { editorViews, modelSelection } from '../editorViews';
import { flattenPreviewModels } from '../preview/previewModelChoices';
import { canonicalAssetPath, overlayDirectories } from '@shared/packmeta';
import { writableModelPath, type TextureDraft } from './textureToModel';
import { modelAssetPath } from './textureToModelPaths';

export type ModelDocKind = 'model' | 'blockstate';

export interface DragPreview {
  index: number;
  from: Vec3;
  to: Vec3;
}

export interface ParentLink {
  /** Reference as written in the child model (`block/cube_all`). */
  ref: string;
  /** Project-relative path the reference resolves to. */
  path: string;
  model: JavaModel | null;
}

interface Snapshot {
  selectedElement: number;
  selectedFaces: FaceName[];
  model: JavaModel | null;
  blockstate: BlockstateFile | null;
  rawJson: unknown;
  sourceText: string;
}

export interface CreateModelInput {
  name: string;
  template: ModelTemplateId;
  texture: string;
  texture2?: string;
  /** Exact path used when the active path does not exist inside the project. */
  targetPath?: string | null;
}

export interface ModelSessionState {
  /** In-memory PNG conversion. Never written by a background save. */
  textureDraft: TextureDraft | null;
  /** Separate from the undoable source text, which changes in the JSON pane. */
  diskText: string | null;
  path: string | null;
  kind: ModelDocKind | null;
  namespace: string;
  model: JavaModel | null;
  blockstate: BlockstateFile | null;
  rawJson: unknown;
  sourceText: string;
  loading: boolean;
  saving: boolean;
  error: string | null;
  dirty: boolean;
  lastSavedAt: number | null;

  issues: ModelDocIssue[];
  parents: ParentLink[];
  cycle: boolean;
  /** Texture map of the whole parent chain (used by the 3D preview). */
  effectiveTextures: Record<string, string>;
  /** Own elements, or inherited/synthetic parent geometry for the preview. */
  previewElements: ModelElement[];

  selectedElement: number;
  /** Primary face used by previews and single-face editors. */
  selectedFace: FaceName;
  /** Faces edited together (六面多选). Always contains at least one face. */
  selectedFaces: FaceName[];
  focusNonce: number;

  dragPreview: DragPreview | null;
  dragging: boolean;
  /** Bumped to force a scene rebuild after a cancelled drag. */
  rebuildNonce: number;
  /** Bumped on every successful load so cached textures can be dropped. */
  loadNonce: number;
  /** Bumped when a project texture changed on disk, so the 3D view re-decodes. */
  textureEpoch: number;

  undoDepth: number;
  redoDepth: number;

  createOpen: boolean;
  createTargetPath: string | null;

  load(path: string, options?: { force?: boolean; fromTexture?: { draft: TextureDraft; model: JavaModel } }): Promise<void>;
  reset(): void;
  refreshValidation(): void;
  save(): Promise<boolean>;
  applyJson(text: string): boolean;
  undo(): void;
  redo(): void;
  selectElement(index: number): void;
  selectFace(face: FaceName): void;
  /** Adds/removes one face from the multi-selection (Ctrl/Shift click). */
  toggleFace(face: FaceName): void;
  /** Selects all six faces, or collapses back to the primary face. */
  toggleSelectAllFaces(): void;
  focusIssue(issue: ModelIssue & { elementIndex?: number; face?: FaceName }): void;
  mutateModel(mutator: (draft: JavaModel) => void, historyKey?: string): void;
  mutateBlockstate(mutator: (draft: BlockstateFile) => void, historyKey?: string): void;
  /**
   * Deletes the given element indices in one undoable step and repairs the
   * primary / multi selection plus `settings.modelGroups` member indices.
   * Returns how many elements were actually deleted (0 when nothing matched).
   */
  deleteElements(indexes: number[]): number;
  beginDrag(index: number): void;
  updateDrag(index: number, from: Vec3, to: Vec3): void;
  endDrag(commit: boolean): void;
  openCreateDialog(targetPath?: string | null): void;
  closeCreateDialog(): void;
  createModelFile(input: CreateModelInput): Promise<boolean>;
}

// -- module level editor plumbing (not part of React state) ------------------

let past: Snapshot[] = [];
let future: Snapshot[] = [];
let lastHistoryKey = '';
let lastHistoryAt = 0;
let dragSnapshot: Snapshot | null = null;
let validateTimer: ReturnType<typeof setTimeout> | null = null;
let validateToken = 0;
let loadingPath: string | null = null;
let loadToken = 0;
let checkpoint: ReturnType<typeof createRecovery> | undefined;
let checkpointTimer: ReturnType<typeof setTimeout> | undefined;

function flushModelDraft() {
  clearTimeout(checkpointTimer);
  checkpointTimer = undefined;
  const state = useModelSession.getState();
  if (!checkpoint || !state.dirty || state.loading || state.textureDraft) return;
  try {
    if (state.model) checkpoint.edit(serializeModelWithRaw(state.model, state.rawJson));
    else if (state.blockstate) checkpoint.edit(serializeBlockstateWithRaw(state.blockstate, state.rawJson));
    checkpoint.flush();
  } catch {
    useUiStore.getState().notify('warning', '模型草稿写入失败，请手动保存');
  }
}

function detachCheckpoint() {
  flushModelDraft();
  checkpoint = undefined;
}
let deleteSequence = 0;

/**
 * Group-index maintenance installed by `elementGroups.ts` when that module loads.
 *
 * The dependency direction is one-way (`elementGroups` → `session`), so the
 * session cannot import the group helpers without a module cycle. The group
 * module registers this callback instead; it runs synchronously after the
 * element list was mutated but before the project settings are rewritten.
 */
export type DeletedElementsGroupHook = (
  path: string | null,
  removed: readonly number[],
  elementCount: number,
) => void;

let deletedElementsGroupHook: DeletedElementsGroupHook | null = null;

/** Registers (or clears) the group remap hook; called by `elementGroups.ts`. */
export function registerDeletedElementsGroupHook(
  hook: DeletedElementsGroupHook | null,
): void {
  deletedElementsGroupHook = hook;
}

const parentCache = new Map<string, JavaModel | null>();
const parentPending = new Map<string, Promise<JavaModel | null>>();

const BUILTIN_MODELS = new Set([
  'builtin/generated',
  'builtin/entity',
  'builtin/generated_item',
]);

function cloneData<T>(value: T): T {
  if (typeof structuredClone === 'function') return structuredClone(value);
  return JSON.parse(JSON.stringify(value)) as T;
}

function snapshotOf(state: Snapshot): Snapshot {
  return {
    selectedElement: state.selectedElement,
    selectedFaces: [...state.selectedFaces],
    model: state.model ? cloneData(state.model) : null,
    blockstate: state.blockstate ? cloneData(state.blockstate) : null,
    rawJson: cloneData(state.rawJson),
    sourceText: state.sourceText,
  };
}

function restoreFaceSelection(state: ModelSessionState, snapshot: Snapshot) {
  if (snapshot.selectedElement !== state.selectedElement) return {};
  return { selectedFace: snapshot.selectedFaces[0], selectedFaces: snapshot.selectedFaces };
}

function pushHistory(
  state: Snapshot,
  historyKey?: string,
): void {
  const now = Date.now();
  if (historyKey && historyKey === lastHistoryKey && now - lastHistoryAt < 800) {
    lastHistoryAt = now;
    return;
  }
  past.push(snapshotOf(state));
  if (past.length > 120) past.shift();
  future = [];
  lastHistoryKey = historyKey ?? '';
  lastHistoryAt = now;
}

function clearHistory(): void {
  past = [];
  future = [];
  lastHistoryKey = '';
  lastHistoryAt = 0;
  dragSnapshot = null;
}

/**
 * New index of `index` after the sorted `removed` indices disappear.
 * Returns -1 when `index` itself is removed (or was already invalid).
 */
function indexAfterDelete(index: number, removed: readonly number[]): number {
  if (index < 0) return -1;
  let shift = 0;
  for (const value of removed) {
    if (value === index) return -1;
    if (value > index) break;
    shift += 1;
  }
  return index - shift;
}

// -- project index ----------------------------------------------------------

interface ProjectIndex {
  modelRefs: Set<string>;
  texturePaths: Set<string>;
}

function buildProjectIndex(files: FileEntry[], referenceFiles: FileEntry[] = []): ProjectIndex {
  const modelRefs = new Set<string>();
  const texturePaths = new Set<string>();
  const overlays = overlayDirectories(useProjectStore.getState().info?.packMeta ?? null);
  for (const file of [...files, ...referenceFiles]) {
    const path = canonicalAssetPath(file.path, overlays);
    if (/\.png$/i.test(path)) texturePaths.add(path);
    const match = /^assets\/([^/]+)\/models\/(.+)\.json$/.exec(path);
    if (!match) continue;
    const [, ns, name] = match;
    modelRefs.add(`${ns}:${name}`);
    if (ns === 'minecraft') modelRefs.add(name);
  }
  return { modelRefs, texturePaths };
}

function modelRefExists(index: ProjectIndex, ref: string): boolean {
  const normalized = normalizeModelRef(ref);
  if (BUILTIN_MODELS.has(normalized)) return true;
  return index.modelRefs.has(normalized) || index.modelRefs.has(ref.trim().replace(/\.json$/i, ''));
}

function textureRefExists(index: ProjectIndex, ref: string): boolean {
  const path = textureRefToPath(ref);
  return !!path && index.texturePaths.has(path);
}

/** Resolves a model reference to a pack path (bare refs mean `minecraft:`). */
function modelPathForRef(ref: string): string {
  const clean = ref.trim().replace(/\.json$/i, '');
  if (clean.includes(':')) {
    const [ns, name] = clean.split(':') as [string, string];
    return `assets/${ns}/models/${name}.json`;
  }
  return `assets/minecraft/models/${clean}.json`;
}

async function readModelRef(ref: string): Promise<JavaModel | null> {
  if (parentCache.has(ref)) return parentCache.get(ref) ?? null;
  const pending = parentPending.get(ref);
  if (pending) return pending;
  const generation = loadToken;
  const task = (async () => {
    try {
      const path = modelPathForRef(ref);
      let bytes: Uint8Array;
      try {
        bytes = toBytes(await api.project.readFile(modelAssetPath(path)));
      } catch {
        // Vanilla parent models may only exist in the imported reference pack.
        bytes = toBytes(await api.reference.readFile(path));
      }
      const model = parseModelJson(JSON.parse(new TextDecoder().decode(bytes)));
      if (generation === loadToken) parentCache.set(ref, model);
      return model;
    } catch {
      if (generation === loadToken) parentCache.set(ref, null);
      return null;
    } finally {
      if (generation === loadToken) parentPending.delete(ref);
    }
  })();
  parentPending.set(ref, task);
  return task;
}

interface ChainResult {
  parents: ParentLink[];
  cycle: boolean;
}

async function resolveChain(model: JavaModel): Promise<ChainResult> {
  const parents: ParentLink[] = [];
  const seen = new Set<string>();
  let ref = model.parent;
  while (ref && parents.length < 32) {
    if (seen.has(ref)) return { parents, cycle: true };
    seen.add(ref);
    const loaded = await readModelRef(ref);
    parents.push({ ref, path: modelPathForRef(ref), model: loaded });
    if (!loaded) break;
    ref = loaded.parent;
  }
  return { parents, cycle: false };
}

/** The preview and model editor must see the same inherited or approximate shape.
 * Real project/vanilla parents have already been read by resolveChain. */
function resolvePreviewElements(path: string, model: JavaModel, parents: ParentLink[]): ModelElement[] {
  if (model.elements?.length || !model.parent) return model.elements ?? [];
  const canonical = canonicalAssetPath(path);
  const models = new Map<string, JavaModel>([[canonical, model]]);
  for (const link of parents) {
    if (link.model && !models.has(link.path)) models.set(link.path, link.model);
  }
  return flattenPreviewModels(models).get(canonical)?.elements ?? [];
}

// -- validation -------------------------------------------------------------

async function runValidation(
  get: () => ModelSessionState,
  set: (partial: Partial<ModelSessionState>) => void,
): Promise<void> {
  const state = get();
  if (state.loading || !state.path || (!state.model && !state.blockstate)) return;
  const token = ++validateToken;
  const path = state.path;
  const index = buildProjectIndex(
    useProjectStore.getState().info?.files ?? [],
    useProjectStore.getState().referenceFiles ?? [],
  );
  const issues: ModelDocIssue[] = [];
  let parents: ParentLink[] = [];
  let cycle = false;
  let effectiveTextures: Record<string, string> = {};
  let previewElements: ModelElement[] = [];

  if (state.kind === 'model' && state.model) {
    const chain = await resolveChain(state.model);
    if (token !== validateToken || get().path !== path) return;
    parents = chain.parents;
    cycle = chain.cycle;
    previewElements = resolvePreviewElements(path, state.model, parents);
    const inherited: Record<string, string> = {};
    for (const link of [...parents].reverse()) {
      if (link.model?.textures) Object.assign(inherited, link.model.textures);
    }
    effectiveTextures = { ...inherited, ...(state.model.textures ?? {}) };
    issues.push(
      ...validateModelDoc({
        model: state.model,
        inheritedTextures: inherited,
        modelExists: (ref) => modelRefExists(index, ref),
        textureExists: (ref) => textureRefExists(index, ref),
        chainIncomplete: parents.some((link) => !link.model),
      }),
    );
    for (const link of parents) {
      if (link.model) continue;
      const custom = link.ref.includes(':') && !link.ref.startsWith('minecraft:');
      issues.push({
        code: 'model.chain-missing',
        severity: custom ? 'error' : 'warning',
        parent: link.ref,
        message: custom
          ? `找不到父模型：${link.ref}`
          : `项目中未找到父模型：${link.ref}`,
      });
    }
    if (cycle) {
      issues.push({ code: 'model.parent-cycle', severity: 'error', message: '父模型链出现循环引用，请检查 parent 字段' });
    }
  } else if (state.blockstate) {
    issues.push(...validateBlockstateDoc(state.blockstate, (ref) => modelRefExists(index, ref)));
  }

  set({ issues, parents, cycle, effectiveTextures, previewElements });
  useUiStore.getState().setStatus({
    validation: issues.length === 0 ? '校验通过' : `${issues.length} 个问题`,
  });
}

// -- store ------------------------------------------------------------------

const EMPTY_STATE = {
  textureDraft: null,
  diskText: null,
  path: null,
  kind: null,
  namespace: 'minecraft',
  model: null,
  blockstate: null,
  rawJson: null,
  sourceText: '',
  loading: false,
  saving: false,
  error: null,
  dirty: false,
  lastSavedAt: null,
  issues: [],
  parents: [],
  cycle: false,
  effectiveTextures: {},
  previewElements: [] as ModelElement[],
  selectedElement: -1,
  selectedFace: 'north' as FaceName,
  selectedFaces: ['north'] as FaceName[],
  focusNonce: 0,
  dragPreview: null,
  dragging: false,
  rebuildNonce: 0,
  loadNonce: 0,
  textureEpoch: 0,
  undoDepth: 0,
  redoDepth: 0,
  createOpen: false,
  createTargetPath: null,
};

function stepHistory(from: Snapshot[], to: Snapshot[]): void {
  const snapshot = from.pop();
  if (!snapshot) return;
  const state = useModelSession.getState();
  to.push(snapshotOf(state));
  lastHistoryKey = '';
  lastHistoryAt = 0;
  useModelSession.setState({
    ...restoreFaceSelection(state, snapshot),
    model: snapshot.model,
    blockstate: snapshot.blockstate,
    rawJson: snapshot.rawJson,
    sourceText: snapshot.sourceText,
    dirty: true,
    dragPreview: null,
    dragging: false,
    undoDepth: past.length,
    redoDepth: future.length,
    rebuildNonce: state.rebuildNonce + 1,
    selectedElement:
      snapshot.model?.elements && snapshot.model.elements.length > 0
        ? Math.min(Math.max(state.selectedElement, 0), snapshot.model.elements.length - 1)
        : -1,
  });
  useModelSession.getState().refreshValidation();
}

export const useModelSession = create<ModelSessionState>((set, get) => ({
  ...EMPTY_STATE,

  async load(path, options = {}) {
    const generated = options.fromTexture;
    if (!options.force && !generated && get().path === path && (get().model || get().blockstate)) return;
    if (generated && (generated.draft.path !== path || generated.draft.projectPath !== useProjectStore.getState().info?.filePath)) return;
    if (loadingPath === path) return;
    const pending = get();
    if (pending.textureDraft && pending.dirty) {
      // File-tree and editor switches usually ask before this point. Keep a
      // final guard for keyboard navigation, external refreshes and plugins.
      if (pending.saving || !window.confirm('放弃临时模型的未保存修改并加载其他模型？\n' + pending.path)) {
        const project = useProjectStore.getState();
        if (project.info?.filePath === pending.textureDraft.projectPath && project.activePath !== pending.path) {
          const draft = pending.textureDraft;
          useUiStore.getState().setModelReturnTarget({
            projectPath: draft.projectPath, texturePath: draft.texturePath, modelPath: draft.path,
          });
          project.setActivePath(draft.path, 'project');
          project.updateUiState({ activePath: draft.texturePath, activeEditor: 'texture' });
        }
        return;
      }
    }
    detachCheckpoint();
    const token = ++loadToken;
    ++validateToken;
    loadingPath = null;
    const root = useProjectStore.getState().info?.filePath;
    const kind: ModelDocKind | null = modelNameFromPath(path)
      ? 'model'
      : blockstateNameFromPath(path)
        ? 'blockstate'
        : null;
    if (!kind) {
      set({
        ...EMPTY_STATE,
        path,
        error: '仅支持编辑 assets/<命名空间>/models 或 blockstates 下的 JSON 文件',
        loadNonce: get().loadNonce + 1,
      });
      return;
    }
    loadingPath = path;
    set({ loading: true, error: null, path, kind, textureDraft: null, diskText: null,
      namespace: namespaceFromAssetPath(canonicalAssetPath(path)) ?? 'minecraft' });
    try {
      const bytes = generated
        ? new TextEncoder().encode(serializeModel(generated.model))
        : toBytes(await api.project.readFile(path));
      if (token !== loadToken) return;
      useUiStore.getState().setStatus({
        file: path,
        size: `${bytes.byteLength} B`,
        zoom: '—',
        coords: '—',
      });
      const original = new TextDecoder('utf-8').decode(bytes);
      let text = original;
      if (root && !generated && typeof window !== 'undefined') {
        const warn = () => useUiStore.getState().notify('warning', '模型草稿不可用，请手动保存', path);
        try {
          checkpoint = createRecovery(draftKey(root, path, 'model'), original, window.localStorage, warn);
          text = checkpoint.restore((changed, time) => askRecovery(path, changed, time), true);
        } catch { warn(); }
      }
      let raw: unknown = null;
      let model: JavaModel | null = null;
      let blockstate: BlockstateFile | null = null;
      let error: string | null = null;
      try {
        raw = JSON.parse(text);
        if (kind === 'model') model = parseModelJson(raw);
        else blockstate = parseBlockstateJson(raw);
      } catch (err) {
        error = (err as Error).message;
      }
      clearHistory();
      parentCache.clear();
      parentPending.clear();
      const count = model?.elements?.length ?? 0;
      const { element: selectedElement, faces, selectedElements, hiddenElements } =
        modelSelection(editorViews.get(root, path).model, count);
      const enabled = FACE_NAMES.filter(name => model?.elements?.[selectedElement]?.faces[name]);
      const selectedFaces = faces.filter((name): name is FaceName => enabled.includes(name as FaceName));
      if (!selectedFaces.length) selectedFaces.push(enabled[0] ?? 'north');
      // Apply the workspace and document as one load, before subscriptions start saving it.
      useModelWorkspaceStore.setState({ selectedElements, hiddenElements });
      set({
        loading: false,
        saving: false,
        model,
        blockstate,
        textureDraft: generated?.draft ?? null,
        diskText: generated ? null : original,
        rawJson: model || blockstate ? raw : null,
        sourceText: text,
        error,
        dirty: !error && text !== original,
        lastSavedAt: null,
        selectedElement,
        selectedFace: selectedFaces[0],
        selectedFaces,
        dragPreview: null,
        dragging: false,
        issues: [],
        parents: [],
        cycle: false,
        effectiveTextures: model?.textures ?? {},
        previewElements: model?.elements ?? [],
        undoDepth: 0,
        redoDepth: 0,
        rebuildNonce: get().rebuildNonce + 1,
        loadNonce: get().loadNonce + 1,
        textureEpoch: get().textureEpoch + 1,
      });
      if (model || blockstate) get().refreshValidation();
      else useUiStore.getState().setStatus({ validation: error ? 'JSON 解析失败' : '就绪' });
    } catch (err) {
      if (token !== loadToken) return;
      const message = (err as Error).message;
      clearHistory();
      set({
        loading: false,
        saving: false,
        error: message,
        model: null,
        blockstate: null,
        rawJson: null,
        sourceText: '',
        dirty: false,
        issues: [],
        parents: [],
        cycle: false,
        effectiveTextures: {},
        previewElements: [],
        undoDepth: 0,
        redoDepth: 0,
      });
      useUiStore.getState().setStatus({ validation: '文件读取失败' });
    } finally {
      if (token === loadToken) loadingPath = null;
    }
  },

  reset() {
    detachCheckpoint();
    loadToken += 1;
    loadingPath = null;
    if (validateTimer) {
      clearTimeout(validateTimer);
      validateTimer = null;
    }
    validateToken += 1;
    clearHistory();
    parentCache.clear();
    parentPending.clear();
    set({ ...EMPTY_STATE });
    useModelWorkspaceStore.setState({ selectedElements: [], hiddenElements: [] });
    useUiStore.getState().setStatus({ validation: '就绪' });
  },

  refreshValidation() {
    if (validateTimer) clearTimeout(validateTimer);
    validateTimer = setTimeout(() => {
      validateTimer = null;
      void runValidation(get, set);
    }, 160);
  },

  async save() {
    const state = get();
    const project = useProjectStore.getState();
    const info = project.info;
    if (!state.path || !info || state.saving || state.loading) return false;
    if (!writableModelPath(info, state.path)) {
      set({ error: `路径不在允许写入的 assets/<ns>/models|blockstates/ 下：${state.path}` });
      useUiStore.getState().notify('error', '无法保存模型', '路径不在允许写入的范围');
      return false;
    }
    if (state.kind === 'model' && !state.model) return false;
    if (state.kind === 'blockstate' && !state.blockstate) return false;
    if (state.textureDraft) {
      const draft = state.textureDraft;
      if (draft.projectPath !== info.filePath || draft.path !== state.path || info.partialIndex || info.indexPending ||
          !info.files.some(file => file.path === draft.texturePath)) {
        useUiStore.getState().notify('warning', '请核对原贴图，等待索引完成后再创建');
        return false;
      }
      if (info.files.some(file => file.path.toLowerCase() === draft.path.toLowerCase())) {
        useUiStore.getState().notify('warning', '目标模型已存在，未覆盖文件', draft.path);
        return false;
      }
      if (!window.confirm('在项目中创建以下模型？\n' + draft.path + '\n\n仅创建 JSON，保留原贴图。')) return false;
    }
    const text =
      state.kind === 'model' && state.model
        ? serializeModelWithRaw(state.model, state.rawJson)
        : serializeBlockstateWithRaw(state.blockstate!, state.rawJson);
    const generation = loadToken;
    const savingCheckpoint = checkpoint;
    set({ saving: true, error: null });
    try {
      await api.project.writeFile(state.path, new TextEncoder().encode(text), {
        projectPath: info.filePath,
        original: state.textureDraft ? null : state.diskText,
      });
      if (savingCheckpoint && generation === loadToken) {
        if (get().model !== state.model || get().blockstate !== state.blockstate) flushModelDraft();
        else savingCheckpoint.edit(text);
        savingCheckpoint.saved(text);
      }
      if (generation !== loadToken) return true;
      if (get().path !== state.path) {
        set({ saving: false });
        return true;
      }
      const raw = JSON.parse(text) as unknown;
      const changed = get().model !== state.model || get().blockstate !== state.blockstate || get().sourceText !== state.sourceText;
      set({
        saving: false,
        textureDraft: null,
        diskText: text,
        dirty: changed,
        ...(!changed ? { rawJson: raw, sourceText: text } : {}),
        lastSavedAt: Date.now(),
        undoDepth: past.length,
        redoDepth: future.length,
      });
      if (state.textureDraft && useProjectStore.getState().activePath === state.path) {
        project.updateUiState({ activePath: state.path, activeEditor: 'model' });
      }
      await useProjectStore.getState().setProgress(state.path, 'modified');
      await useProjectStore.getState().refresh();
      useUiStore.getState().notify('success', '模型已保存', state.path);
      get().refreshValidation();
      return true;
    } catch (err) {
      if (generation !== loadToken) return false;
      const message = (err as Error).message;
      set({ saving: false, error: message });
      useUiStore.getState().notify('error', '保存模型失败', message);
      return false;
    }
  },

  applyJson(text) {
    const state = get();
    if (!state.kind) return false;
    try {
      const raw = JSON.parse(text) as unknown;
      if (state.kind === 'model') {
        const next = parseModelJson(raw);
        pushHistory(state, 'json-apply');
        set({
          model: next,
          rawJson: raw,
          sourceText: text,
          dirty: true,
          error: null,
          selectedElement: next.elements && next.elements.length > 0 ? Math.min(Math.max(state.selectedElement, 0), next.elements.length - 1) : -1,
          undoDepth: past.length,
          redoDepth: future.length,
        });
      } else {
        const next = parseBlockstateJson(raw);
        pushHistory(state, 'json-apply');
        set({
          blockstate: next,
          rawJson: raw,
          sourceText: text,
          dirty: true,
          error: null,
          undoDepth: past.length,
          redoDepth: future.length,
        });
      }
      get().refreshValidation();
      return true;
    } catch (err) {
      set({ error: `JSON 无效：${(err as Error).message}` });
      return false;
    }
  },

  undo() { stepHistory(past, future); },
  redo() { stepHistory(future, past); },

  selectElement(index) {
    const state = get();
    if (state.selectedElement !== index) {
      const element = state.model?.elements?.[index];
      const face = element?.faces[state.selectedFace] ? state.selectedFace :
        FACE_NAMES.find(name => element?.faces[name]) ?? 'north';
      set({ selectedElement: index, selectedFace: face, selectedFaces: [face] });
    }
    // `selectedElement` is the primary selection. Any call — including an
    // external one from the 3D viewport / issue list for the already active
    // element — collapses the element multi-selection to just this element.
    // The sidebar sets a Shift/Ctrl range *after* this call, so it still wins.
    const count = get().model?.elements?.length ?? 0;
    useModelWorkspaceStore
      .getState()
      .setSelectedElements(index >= 0 && index < count ? [index] : []);
  },

  selectFace(face) {
    const state = get();
    if (state.selectedFace === face && state.selectedFaces.length === 1 && state.selectedFaces[0] === face) {
      return;
    }
    set({ selectedFace: face, selectedFaces: [face] });
  },

  toggleFace(face) {
    const state = get();
    const element = state.model?.elements?.[state.selectedElement];
    if (!element?.faces[face]) return;
    const current = state.selectedFaces.filter(name => element.faces[name]);
    if (current.includes(face)) {
      // Keep at least one face selected so the preview always has a target.
      if (current.length <= 1) return;
      const next = current.filter((item) => item !== face);
      set({
        selectedFaces: next,
        selectedFace: state.selectedFace === face ? next[0] : state.selectedFace,
      });
      return;
    }
    const next = [...current, face];
    set({ selectedFaces: next, selectedFace: next[0] });
  },

  toggleSelectAllFaces() {
    const state = get();
    const element = state.model?.elements?.[state.selectedElement];
    const enabled = FACE_NAMES.filter(name => element?.faces[name]);
    if (!enabled.length) return;
    const primary = enabled.includes(state.selectedFace) ? state.selectedFace : enabled[0];
    if (enabled.every(name => state.selectedFaces.includes(name))) {
      set({ selectedFace: primary, selectedFaces: [primary] });
      return;
    }
    const next = [primary, ...enabled.filter(name => name !== primary)];
    set({ selectedFace: primary, selectedFaces: next });
  },

  focusIssue(issue) {
    const face = issue.face ?? get().selectedFace;
    const index = issue.elementIndex ?? get().selectedElement;
    set({
      selectedElement: index,
      selectedFace: face,
      selectedFaces: [face],
      focusNonce: get().focusNonce + 1,
    });
    // 问题定位 is an external single-element selection: drop any multi-selection.
    const count = get().model?.elements?.length ?? 0;
    useModelWorkspaceStore
      .getState()
      .setSelectedElements(index >= 0 && index < count ? [index] : []);
  },

  mutateModel(mutator, historyKey) {
    const state = get();
    if (!state.model) return;
    pushHistory(state, historyKey);
    const next = cloneData(state.model);
    mutator(next);
    const element = next.elements?.[state.selectedElement];
    const remaining = state.selectedFaces.filter(name => element?.faces[name]);
    const selection = remaining.length ? remaining : [FACE_NAMES.find(name => element?.faces[name]) ?? 'north'];
    set({
      model: next,
      ...(state.selectedFaces.length > 1 && remaining.length !== state.selectedFaces.length
        ? { selectedFace: selection[0], selectedFaces: selection }
        : {}),
      dirty: true,
      dragPreview: null,
      undoDepth: past.length,
      redoDepth: future.length,
    });
    get().refreshValidation();
  },

  deleteElements(indexes) {
    const state = get();
    const elements = state.model?.elements;
    const elementCount = elements?.length ?? 0;
    if (!elements || elementCount === 0) return 0;
    const removed = [
      ...new Set(
        (Array.isArray(indexes) ? indexes : []).filter(
          (index) => Number.isInteger(index) && index >= 0 && index < elementCount,
        ),
      ),
    ].sort((a, b) => a - b);
    if (removed.length === 0) return 0;

    const removedSet = new Set(removed);
    const remaining = elementCount - removed.length;
    const previousPrimary = state.selectedElement;
    const previousMulti = useModelWorkspaceStore.getState().selectedElements;
    // Surviving elements keep their selection (mapped to the new indices); if the
    // primary / whole selection was deleted, pick the element that slid into the
    // first deleted position (or the new last element).
    let nextPrimary = indexAfterDelete(previousPrimary, removed);
    if (nextPrimary >= remaining) nextPrimary = remaining - 1;
    if (nextPrimary < 0 && remaining > 0) nextPrimary = Math.min(removed[0], remaining - 1);
    const mappedMulti = [
      ...new Set(
        previousMulti
          .map((index) => indexAfterDelete(index, removed))
          .filter((index) => index >= 0 && index < remaining),
      ),
    ];
    const nextMulti = mappedMulti.length > 0 ? mappedMulti : nextPrimary >= 0 ? [nextPrimary] : [];

    // One mutateModel call → one undo entry; the per-call suffix defeats the
    // 800ms history coalescing so two quick deletes stay two undo steps.
    state.mutateModel((draft) => {
      draft.elements = (draft.elements ?? []).filter((_, index) => !removedSet.has(index));
    }, `element-delete-${Date.now().toString(36)}-${++deleteSequence}`);

    set({ selectedElement: nextPrimary });
    useModelWorkspaceStore.getState().setSelectedElements(nextMulti);
    // `elementGroups.ts` remaps `settings.modelGroups[path]` while the stored
    // indices still describe the old list; groups themselves are kept.
    deletedElementsGroupHook?.(state.path, removed, elementCount);
    return removed.length;
  },

  mutateBlockstate(mutator, historyKey) {
    const state = get();
    if (!state.blockstate) return;
    pushHistory(state, historyKey);
    const next = cloneData(state.blockstate);
    mutator(next);
    set({
      blockstate: next,
      dirty: true,
      undoDepth: past.length,
      redoDepth: future.length,
    });
    get().refreshValidation();
  },

  beginDrag() {
    const state = get();
    if (!state.model) return;
    dragSnapshot = snapshotOf(state);
    set({ dragging: true, dragPreview: null });
  },

  updateDrag(index, from, to) {
    set({ dragPreview: { index, from: [...from] as Vec3, to: [...to] as Vec3 } });
  },

  endDrag(commit) {
    const state = get();
    const snapshot = dragSnapshot;
    const preview = state.dragPreview;
    dragSnapshot = null;
    if (!commit || !snapshot || !preview || !state.model) {
      set({ dragging: false, dragPreview: null, rebuildNonce: state.rebuildNonce + 1 });
      return;
    }
    const next = cloneData(state.model);
    const element = next.elements?.[preview.index];
    if (!element) {
      set({ dragging: false, dragPreview: null, rebuildNonce: state.rebuildNonce + 1 });
      return;
    }
    element.from = [...preview.from] as Vec3;
    element.to = [...preview.to] as Vec3;
    past.push(snapshot);
    if (past.length > 120) past.shift();
    future = [];
    lastHistoryKey = '';
    lastHistoryAt = 0;
    set({
      model: next,
      dirty: true,
      dragging: false,
      dragPreview: null,
      undoDepth: past.length,
      redoDepth: future.length,
      rebuildNonce: state.rebuildNonce + 1,
    });
    get().refreshValidation();
  },

  openCreateDialog(targetPath) {
    set({ createOpen: true, createTargetPath: targetPath ?? null });
  },

  closeCreateDialog() {
    set({ createOpen: false, createTargetPath: null });
  },

  async createModelFile(input) {
    const state = get();
    let path = input.targetPath && isModelAssetPath(input.targetPath) ? input.targetPath : '';
    const namespace = path
      ? namespaceFromAssetPath(path) ?? 'minecraft'
      : state.namespace || 'minecraft';
    if (!path) {
      const cleanName = sanitizeModelName(input.name);
      if (!cleanName) {
        set({ error: '模型名称无效' });
        useUiStore.getState().notify('warning', '模型名称无效');
        return false;
      }
      const withFolder = cleanName.includes('/') ? cleanName : `block/${cleanName}`;
      path = modelPathFromName(withFolder, namespace);
    }
    if (!isModelAssetPath(path)) {
      set({ error: `写入路径不在 assets/<ns>/models/ 下：${path}` });
      useUiStore.getState().notify('error', '无法创建模型', path);
      return false;
    }
    const files = useProjectStore.getState().info?.files ?? [];
    if (files.some((file) => file.path === path)) {
      set({ error: `目标文件已存在：${path}` });
      useUiStore.getState().notify('warning', '模型已存在', path);
      return false;
    }
    const model = createModelFromTemplate(input.template, input.texture, input.texture2);
    const text = serializeModel(model);
    try {
      const root = useProjectStore.getState().info?.filePath;
      if (!root) return false;
      await api.project.writeFile(path, new TextEncoder().encode(text), { projectPath: root, original: null });
      await useProjectStore.getState().refresh();
      await useProjectStore.getState().setProgress(path, 'modified');
      useProjectStore.getState().setActivePath(path);
      set({ createOpen: false, createTargetPath: null });
      await get().load(path, { force: true });
      useUiStore.getState().notify('success', '方块模型已创建', path);
      return true;
    } catch (err) {
      const message = (err as Error).message;
      set({ error: message });
      useUiStore.getState().notify('error', '创建模型失败', message);
      return false;
    }
  },
}));

/** Apply one absolute mapping to the selection in a single undo step. */
export function editFaceMapping(edit: MappingEdit, names?: FaceName[], historyKey?: string): void {
  const state = useModelSession.getState();
  const index = state.selectedElement;
  const element = state.model?.elements?.[index];
  if (!element) return;
  const faces = patchSelectedFaces(element, names ?? state.selectedFaces, edit);
  if (!faces) return;
  state.mutateModel(draft => {
    draft.elements![index].faces = faces;
  }, historyKey);
}

/** Selected faces for multi-face editing (六面多选). Never empty. */
export function useSelectedFaces(): FaceName[] {
  return useModelSession((s) => s.selectedFaces);
}

/** Project texture references for pickers. */
export function useProjectTextureNames(): string[] {
  const files = useProjectStore((s) => s.info?.files);
  return useMemo(() => {
    const names = new Set<string>();
    for (const file of files ?? []) {
      const match = /^assets\/([^/]+)\/textures\/(.+)\.png$/i.exec(file.path);
      if (!match) continue;
      const [, ns, name] = match;
      names.add(ns === 'minecraft' ? name : `${ns}:${name}`);
    }
    return [...names].sort((a, b) => a.localeCompare(b));
  }, [files]);
}

function rememberModelSelection() {
  const { model, path, selectedElement, selectedFaces, loading } = useModelSession.getState();
  if (loading || !path || !model) return;
  const { hiddenElements, selectedElements } = useModelWorkspaceStore.getState();
  editorViews.set(useProjectStore.getState().info?.filePath, path, { model: {
    count: model.elements?.length ?? 0,
    element: selectedElement, faces: selectedFaces,
    hidden: hiddenElements.slice(0, 512), selected: selectedElements.slice(0, 512),
  } });
}

if (typeof window !== 'undefined' && window.addEventListener) {
  window.addEventListener('blur', flushModelDraft);
  window.addEventListener('pagehide', flushModelDraft);
}
useModelSession.subscribe((state, old) => {
  if (checkpoint && state.dirty && !state.loading &&
      (state.model !== old.model || state.blockstate !== old.blockstate || state.diskText !== old.diskText)) {
    checkpointTimer ??= setTimeout(flushModelDraft, 1200);
  }
  if (state.selectedElement !== old.selectedElement || state.selectedFaces !== old.selectedFaces ||
      state.model?.elements?.length !== old.model?.elements?.length) rememberModelSelection();
});
useModelWorkspaceStore.subscribe(rememberModelSelection);

// When a texture file changes (e.g. the M2 texture editor saves), drop decoded
// preview textures so the model viewport shows the new pixels.
useProjectStore.subscribe((state, previous) => {
  if (state.info?.filePath !== previous.info?.filePath) {
    editorViews.flush();
    if (useModelSession.getState().path || loadingPath) useModelSession.getState().reset();
    return;
  }
  const before = previous.info?.files;
  const after = state.info?.files;
  if (!before || !after || before === after) return;
  const beforeHashes = new Map<string, string>();
  for (const file of before) {
    if (/\.png(?:\.mcmeta)?$/i.test(file.path)) beforeHashes.set(file.path, file.hash);
  }
  const changed = after.some((file) => {
    if (!/\.png(?:\.mcmeta)?$/i.test(file.path)) return false;
    if (beforeHashes.get(file.path) !== file.hash) return true;
    beforeHashes.delete(file.path);
    return false;
  }) || beforeHashes.size > 0;
  if (changed) {
    useModelSession.setState((current) => ({ textureEpoch: current.textureEpoch + 1 }));
  }
  useModelSession.getState().refreshValidation();
});
