import { create } from 'zustand';
import type { DrawQueue, DrawQueueScope, DrawQueueSource } from '@shared/types';
import {
  DEFAULT_COMPARE_FOLDER,
  buildDrawQueue,
  clampQueueIndex,
  normalizeCompareFolder,
} from '@shared/drawQueue';
import { errorMessage } from '../api';
import { openEditorForPath } from '../utils/openFile';
import { useProjectStore } from './projectStore';
import { useUiStore } from './uiStore';

/** Modern alias used by the persisted queue format. */
export type QueueScope = DrawQueueScope;

interface QueueState {
  /** Queue item paths (project-relative POSIX), in draw order. */
  queue: string[];
  index: number;
  scope: QueueScope;
  directory: string;
  /** Paths checked in the custom scope (§4.5-1). */
  customSelected: string[];
  /** Reference folder the persisted queue was generated from. */
  compareFolder: string;
  /** Whether the file tree shows the `绘制进度 NN%` row. */
  visibleInTree: boolean;
  createdAt: string | null;
  source: DrawQueueSource | null;
  /**
   * Regenerates the queue from the imported reference pack (or project files),
   * replaces the persisted queue and returns the generated item count.
   */
  build(scope?: QueueScope, directory?: string, selected?: Iterable<string>): number;
  setScope(scope: QueueScope): void;
  setDirectory(directory: string): void;
  setCustomSelected(paths: Iterable<string> | null): void;
  setCompareFolder(folder: string): void;
  /** Hides/shows the file-tree progress row (persisted). */
  setVisibleInTree(visible: boolean): void;
  /** Highlights the queue row matching the currently active file, if any. */
  syncIndexToActive(): void;
  open(index: number): void;
  next(): void;
  prev(): void;
  skip(): void;
  current(): string | null;
}

let persistTimer: ReturnType<typeof setTimeout> | null = null;
let openToken = 0;
let boundProject: string | null = null;
let boundCreatedAt: string | null = null;

function notify(kind: 'info' | 'success' | 'warning' | 'error', text: string, detail?: string): void {
  useUiStore.getState().notify(kind, text, detail);
}

/** Opens a project path in the editor that fits its file type. */
function revealProjectPath(path: string): void {
  const project = useProjectStore.getState();
  project.setActivePath(path, 'project');
  useUiStore.getState().setFileView('project');
  openEditorForPath(path);
}

function snapshotQueue(): DrawQueue | null {
  const state = useQueueStore.getState();
  if (!state.createdAt) return null;
  return {
    items: [...state.queue],
    index: state.index,
    createdAt: state.createdAt,
    compareFolder: state.compareFolder,
    visibleInTree: state.visibleInTree,
    source: state.source ?? {
      kind: 'project',
      folder: state.compareFolder,
      scope: state.scope,
    },
  };
}

/**
 * Writes the current queue into `.linghue/project.json` (single copy: the
 * project config's `drawQueue`). Generation and visibility changes save
 * immediately; index moves are debounced.
 */
export async function flushDrawQueue(): Promise<boolean> {
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  const data = snapshotQueue();
  if (!data) return true;
  if (!useProjectStore.getState().info) return true;
  // Guard the project subscription against re-reading what we are writing.
  boundCreatedAt = data.createdAt;
  try {
    await useProjectStore.getState().setDrawQueue(data);
    return true;
  } catch (err) {
    notify('error', '保存绘制队列失败', errorMessage(err));
    return false;
  }
}

function scheduleSave(delay = 400): void {
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    persistTimer = null;
    void flushDrawQueue();
  }, delay);
}

function applySavedQueue(saved: DrawQueue | undefined): void {
  const queue = saved?.items ?? [];
  boundCreatedAt = saved?.createdAt ?? null;
  useQueueStore.setState((state) => ({
    queue,
    index: clampQueueIndex(saved?.index ?? 0, queue.length),
    compareFolder: saved?.compareFolder ?? DEFAULT_COMPARE_FOLDER,
    visibleInTree: saved?.visibleInTree ?? true,
    createdAt: saved?.createdAt ?? null,
    source: saved?.source ?? null,
    scope: saved?.source?.scope ?? 'all',
    directory: saved?.source?.directory ?? '',
    customSelected: saved ? state.customSelected : [],
  }));
}

/**
 * Hydrates the in-memory queue from the project config: on project open / switch
 * and when another code path updates the persisted queue. Re-entering the board
 * therefore restores the saved queue and index instead of rebuilding it.
 */
export function syncQueueFromProject(): void {
  const info = useProjectStore.getState().info;
  const project = info?.filePath ?? null;
  if (project !== boundProject) {
    boundProject = project;
    applySavedQueue(info?.config.drawQueue);
    return;
  }
  const saved = info?.config.drawQueue;
  if (saved && saved.createdAt !== boundCreatedAt) {
    applySavedQueue(saved);
  } else if (!saved && boundCreatedAt !== null) {
    applySavedQueue(undefined);
  }
}

export const useQueueStore = create<QueueState>((set, get) => ({
  queue: [],
  index: 0,
  scope: 'all',
  directory: '',
  customSelected: [],
  compareFolder: DEFAULT_COMPARE_FOLDER,
  visibleInTree: true,
  createdAt: null,
  source: null,

  build(scope = get().scope, directory = get().directory, selected) {
    const project = useProjectStore.getState();
    const info = project.info;
    const customSelected = selected ? [...selected] : get().customSelected;
    const reference = info?.reference;
    const result = buildDrawQueue({
      projectFiles: info?.files ?? [],
      referenceFiles: project.referenceFiles,
      progress: info?.config.progress ?? {},
      compareFolder: get().compareFolder,
      scope,
      directory,
      customSelected,
    });
    const active = project.activePath;
    const activeIndex = active ? result.items.indexOf(active) : -1;
    const createdAt = new Date().toISOString();
    const source: DrawQueueSource = {
      kind: result.usedReference ? 'reference' : 'project',
      folder: get().compareFolder,
      scope,
    };
    if (result.usedReference && reference?.sourcePath) source.referencePath = reference.sourcePath;
    if (result.usedReference && reference?.importedAt) source.referenceImportedAt = reference.importedAt;
    if (scope === 'directory' && directory) source.directory = directory;

    set((state) => ({
      queue: result.items,
      index: activeIndex >= 0 ? activeIndex : 0,
      scope,
      directory,
      customSelected: scope === 'custom' ? customSelected : state.customSelected,
      createdAt,
      source,
      // The first queue is visible; later regenerations keep the user's choice.
      visibleInTree: state.queue.length === 0 ? true : state.visibleInTree,
    }));
    boundCreatedAt = createdAt;
    void flushDrawQueue();
    return result.items.length;
  },

  setScope(scope) {
    set({ scope });
  },

  setDirectory(directory) {
    set({ directory });
  },

  setCustomSelected(paths) {
    set({ customSelected: paths ? [...paths] : [] });
  },

  setCompareFolder(folder) {
    set({ compareFolder: normalizeCompareFolder(folder) });
  },

  setVisibleInTree(visible) {
    set({ visibleInTree: visible });
    void flushDrawQueue();
  },

  syncIndexToActive() {
    const active = useProjectStore.getState().activePath;
    if (!active) return;
    const position = get().queue.indexOf(active);
    if (position >= 0 && position !== get().index) {
      set({ index: position });
      scheduleSave();
    }
  },

  open(index) {
    const state = get();
    if (index < 0 || index >= state.queue.length) return;
    set({ index });
    const path = state.queue[index]!;
    const token = ++openToken;
    const project = useProjectStore.getState();
    const inProject = (project.info?.files ?? []).some((file) => file.path === path);
    if (inProject) {
      revealProjectPath(path);
      scheduleSave();
      return;
    }

    const inReference = project.referenceFiles.some((file) => file.path === path);
    if (!inReference) {
      // Stale queue entry (file removed from both trees): keep it selectable but
      // tell the author instead of opening an empty editor.
      project.setActivePath(path, 'project');
      openEditorForPath(path);
      notify('warning', '队列项不在项目或原版包中', path);
      scheduleSave();
      return;
    }

    // Reference-only item: materialise it into the project with the existing
    // reference-copy flow so it can be drawn. The reference pack itself is never
    // written to.
    void (async () => {
      const result = await project.copyReference([path], { overwrite: false });
      if (token !== openToken) return;
      const nowInProject = Boolean(
        useProjectStore.getState().info?.files.some((file) => file.path === path),
      );
      if (result && nowInProject) {
        revealProjectPath(path);
        return;
      }
      // Copy failed / declined: show the read-only vanilla file instead.
      project.setActivePath(path, 'reference');
      useUiStore.getState().setFileView('reference');
      useUiStore.getState().openEditor('reference');
      notify('warning', '该文件只在原版包中', `${path}\n可回到绘制队列点「从原版新建当前贴图」重试。`);
    })();
    scheduleSave();
  },

  next() {
    const { index, queue } = get();
    if (queue.length === 0) {
      notify('info', '还没有绘制队列', '在绘制队列中选择范围并生成');
      return;
    }
    if (index + 1 >= queue.length) {
      notify('info', '队列已到末尾');
      return;
    }
    get().open(index + 1);
  },

  prev() {
    const { index, queue } = get();
    if (queue.length === 0) {
      notify('info', '还没有绘制队列', '在绘制队列中选择范围并生成');
      return;
    }
    if (index <= 0) {
      notify('info', '已经是队列第一项');
      return;
    }
    get().open(index - 1);
  },

  skip() {
    const { index, queue } = get();
    if (queue.length === 0) {
      notify('info', '还没有绘制队列', '在绘制队列中选择范围并生成');
      return;
    }
    if (index + 1 >= queue.length) {
      notify('info', '队列已到末尾');
      return;
    }
    get().open(index + 1);
  },

  current() {
    const { queue, index } = get();
    return queue[index] ?? null;
  },
}));

// Keep the in-memory queue in sync with the persisted project config.
useProjectStore.subscribe(syncQueueFromProject);
// Hydrate immediately when this module initialises after a project is already open.
syncQueueFromProject();
