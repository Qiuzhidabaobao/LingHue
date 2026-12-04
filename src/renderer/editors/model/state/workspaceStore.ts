import { create } from 'zustand';

/**
 * Shared model-workspace UI state.
 *
 * Kept separate from `useModelSession` because element visibility is a purely
 * visual concern: it must never dirty the model file or enter undo history.
 */
interface ModelWorkspaceState {
  /** Indices of elements hidden in the 3D viewport / element list. */
  hiddenElements: number[];
  toggleElementVisibility(index: number): void;
  setHiddenElements(indices: number[]): void;
  clearHiddenElements(): void;
}

export const useModelWorkspaceStore = create<ModelWorkspaceState>((set) => ({
  hiddenElements: [],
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
}));
