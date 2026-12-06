import { create } from 'zustand';

/**
 * Shared model-workspace UI state.
 *
 * Kept separate from `useModelSession` because element visibility and the
 * multi-selection are purely visual concerns: they must never dirty the model
 * file or enter undo history.
 *
 * `useModelSession.selectedElement` stays the primary selection that drives the
 * properties panel / 3D viewport. `selectedElements` only adds rows to the
 * highlight and to batch operations, and is kept in visible list order.
 */
interface ModelWorkspaceState {
  /** Indices of elements hidden in the 3D viewport / element list. */
  hiddenElements: number[];
  /** Highlighted element rows; always in the element list's visible order. */
  selectedElements: number[];
  toggleElementVisibility(index: number): void;
  setHiddenElements(indices: number[]): void;
  clearHiddenElements(): void;
  setSelectedElements(indices: number[]): void;
  clearElementSelection(): void;
}

function cleanIndices(indices: readonly number[]): number[] {
  const result: number[] = [];
  for (const index of indices) {
    if (!Number.isInteger(index) || index < 0) continue;
    if (result.includes(index)) continue;
    result.push(index);
  }
  return result;
}

export const useModelWorkspaceStore = create<ModelWorkspaceState>((set) => ({
  hiddenElements: [],
  selectedElements: [],
  toggleElementVisibility(index) {
    set((state) => ({
      hiddenElements: state.hiddenElements.includes(index)
        ? state.hiddenElements.filter((item) => item !== index)
        : [...state.hiddenElements, index],
    }));
  },
  setHiddenElements(indices) {
    set({ hiddenElements: [...new Set(indices)] });
  },
  clearHiddenElements() {
    set({ hiddenElements: [] });
  },
  setSelectedElements(indices) {
    set({ selectedElements: cleanIndices(indices) });
  },
  clearElementSelection() {
    set({ selectedElements: [] });
  },
}));
