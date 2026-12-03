import { create } from 'zustand';
import { buildQueue, type QueueScope } from '../queue/buildQueue';
import { useProjectStore } from './projectStore';
import { useUiStore } from './uiStore';

export type { QueueScope } from '../queue/buildQueue';

interface QueueState {
  queue: string[];
  index: number;
  scope: QueueScope;
  directory: string;
  /** Paths checked in the custom scope (§4.5-1). */
  customSelected: string[];
  /**
   * Builds the draw queue from the current project file list (§4.5-1).
   * `selected` overrides the persisted custom selection for this build.
   */
  build(scope?: QueueScope, directory?: string, selected?: Iterable<string>): void;
  setScope(scope: QueueScope): void;
  setDirectory(directory: string): void;
  setCustomSelected(paths: Iterable<string> | null): void;
  /** Highlights the queue row matching the currently active file, if any. */
  syncIndexToActive(): void;
  open(index: number): void;
  next(): void;
  prev(): void;
  skip(): void;
  current(): string | null;
}

export const useQueueStore = create<QueueState>((set, get) => ({
  queue: [],
  index: 0,
  scope: 'all',
  directory: '',
  customSelected: [],

  build(scope = get().scope, directory = get().directory, selected) {
    const info = useProjectStore.getState().info;
    const customSelected = selected ? [...selected] : get().customSelected;
    const files = buildQueue(info?.files ?? [], info?.config.progress ?? {}, scope, directory, customSelected);
    const active = useProjectStore.getState().activePath;
    const index = active && files.includes(active) ? files.indexOf(active) : 0;
    set({
      queue: files,
      index,
      scope,
      directory,
      customSelected: scope === 'custom' ? customSelected : get().customSelected,
    });
    if (files.length > 0 && !active) get().open(index);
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

  syncIndexToActive() {
    const active = useProjectStore.getState().activePath;
    if (!active) return;
    const position = get().queue.indexOf(active);
    if (position >= 0 && position !== get().index) set({ index: position });
  },

  open(index) {
    const { queue } = get();
    if (index < 0 || index >= queue.length) return;
    set({ index });
    useProjectStore.getState().setActivePath(queue[index]);
    useUiStore.getState().requestPanel('texture');
  },

  next() {
    const { index, queue } = get();
    if (queue.length === 0) {
      get().build();
      return;
    }
    if (index + 1 >= queue.length) {
      useUiStore.getState().notify('info', '队列已到末尾');
      return;
    }
    get().open(index + 1);
  },

  prev() {
    const { index } = get();
    if (index <= 0) return;
    get().open(index - 1);
  },

  skip() {
    const { index, queue } = get();
    if (queue.length === 0) return;
    if (index + 1 >= queue.length) {
      useUiStore.getState().notify('info', '队列已到末尾');
      return;
    }
    get().open(index + 1);
  },

  current() {
    const { queue, index } = get();
    return queue[index] ?? null;
  },
}));
