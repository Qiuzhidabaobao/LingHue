import { create } from 'zustand';
import type { PlayerCatalog, PlayerWorkspaceState } from '@shared/player';
import { api, errorMessage } from '../api';
import { notify } from './uiStore';

export interface PlayerStoreState {
  state: PlayerWorkspaceState | null;
  catalog: PlayerCatalog | null;
  loaded: boolean;
  loading: boolean;
  importing: boolean;
  busy: boolean;
  error: string | null;

  /** Initial load; does nothing once the workspace has been loaded or began loading. */
  bootstrap(): Promise<void>;
  /** Retries the workspace fetch without the bootstrap guard. */
  refresh(): Promise<void>;
  /** Imports pack folders/archives (drag-drop, picker) and refreshes the catalog. */
  importPaths(paths: string[]): Promise<void>;
  /** Opens the native picker, then imports the chosen packs. */
  importDialog(kind: 'archive' | 'folder'): Promise<void>;
  /** Mixes one catalog group from a pack, or clears it with null. */
  selectCandidate(groupKey: string, packId: string | null): Promise<void>;
  /**
   * Applies several group selections at once. The cached catalog is patched
   * locally from the returned state so multi-selection stays responsive.
   */
  applySelectionPatch(patch: Record<string, string | string[] | null>): Promise<void>;
  removePack(packId: string): Promise<void>;
  clearWorkspace(): Promise<void>;
}

const REMOTE_ERROR_PREFIX = /^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/;

/** Strips Electron's `Error invoking remote method '…': Error: ` wrapper. */
function stripError(err: unknown): string {
  let message = errorMessage(err).trim();
  while (REMOTE_ERROR_PREFIX.test(message)) message = message.replace(REMOTE_ERROR_PREFIX, '').trim();
  return message || '未知错误';
}

/** Collapses whitespace and limits notification detail length. */
function compactDetail(text: string, max = 300): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  return clean.slice(0, Math.max(1, max - 1)).trimEnd() + '…';
}

function summarizeFailureMessages(messages: string[], maxShown = 3): string {
  if (messages.length === 0) return '未能导入所选材质包';
  const shown = messages.slice(0, maxShown).join('；');
  const extra = messages.length > maxShown ? `；等 ${messages.length} 个失败` : '';
  return compactDetail(shown + extra);
}

function failureText(pack: { message: string; sourcePath: string }): string {
  return pack.message.trim() || pack.sourcePath;
}

/**
 * Mirrors a successful selection patch onto a cached catalog without another
 * catalog fetch. A patched group keeps only requested pack versions that are
 * real candidates; one id sets the source, several ids make a duplicate conflict.
 * Counts match the backend state returned by setSelections.
*/
function patchCatalogSelections(
  catalog: PlayerCatalog,
  state: PlayerWorkspaceState,
  patch: Record<string, string | string[] | null>,
): PlayerCatalog {
  let changed = false;
  const groups = catalog.groups.map((group) => {
    if (!Object.prototype.hasOwnProperty.call(patch, group.group)) return group;
    const requested = patch[group.group];
    const rawIds = Array.isArray(requested) ? requested : requested ? [requested] : [];
    const selectedPackIds: string[] = [];
    for (const id of rawIds) {
      if (typeof id !== 'string' || id === '') continue;
      if (!group.candidates.some((candidate) => candidate.packId === id)) continue;
      if (!selectedPackIds.includes(id)) selectedPackIds.push(id);
    }
    const selectedPackId = selectedPackIds[0] ?? null;
    const previousIds = Array.isArray(group.selectedPackIds)
      ? group.selectedPackIds
      : group.selectedPackId !== null
        ? [group.selectedPackId]
        : [];
    if (
      selectedPackId === group.selectedPackId &&
      previousIds.length === selectedPackIds.length &&
      selectedPackIds.every((id, index) => previousIds[index] === id)
    ) {
      return group;
    }
    changed = true;
    return { ...group, selectedPackId, selectedPackIds };
  });
  let selectedGroupCount = 0;
  let duplicateGroupCount = 0;
  for (const group of groups) {
    if (group.selectedPackId !== null) selectedGroupCount += 1;
    const ids = Array.isArray(group.selectedPackIds)
      ? group.selectedPackIds
      : group.selectedPackId !== null
        ? [group.selectedPackId]
        : [];
    if (ids.length > 1) duplicateGroupCount += 1;
  }
  return {
    ...catalog,
    groups: changed ? groups : catalog.groups,
    selectedGroupCount,
    selectedFileCount: state.selectedFileCount,
    duplicateGroupCount,
  };
}

export const usePlayerStore = create<PlayerStoreState>((set, get) => ({
  state: null,
  catalog: null,
  loaded: false,
  loading: false,
  importing: false,
  busy: false,
  error: null,

  async bootstrap() {
    if (get().loaded || get().loading) return;
    set({ loading: true });
    try {
      const [state, catalog] = await Promise.all([api.player.state(), api.player.catalog()]);
      set({ state, catalog, loaded: true, error: null });
    } catch (err) {
      const detail = stripError(err);
      set({ error: detail, loaded: true });
      notify('error', '读取玩家工作区失败', compactDetail(detail));
    } finally {
      set({ loading: false });
    }
  },

  async refresh() {
    set({ loading: true });
    try {
      const [state, catalog] = await Promise.all([api.player.state(), api.player.catalog()]);
      set({ state, catalog, loaded: true, error: null });
    } catch (err) {
      const detail = stripError(err);
      set({ error: detail });
      notify('error', '读取玩家工作区失败', compactDetail(detail));
    } finally {
      set({ loading: false });
    }
  },

  async importPaths(paths) {
    if (get().importing || paths.length === 0) return;
    set({ importing: true, error: null });
    try {
      const result = await api.player.importPacks({ sourcePaths: paths });
      const catalog = await api.player.catalog();
      set({ state: result.state, catalog, error: null });

      const importedCount = result.imported.length;
      const failures = result.failures;
      const failureMessages = failures.map(failureText);
      if (failures.length === 0) {
        notify(
          'success',
          `已导入 ${importedCount} 个材质包`,
          compactDetail(result.imported.map((pack) => pack.name).join('、'), 160),
        );
      } else if (importedCount > 0) {
        notify(
          'warning',
          `已导入 ${importedCount} 个，${failures.length} 个失败`,
          summarizeFailureMessages(failureMessages),
        );
      } else {
        notify(
          'error',
          '导入材质包失败',
          compactDetail(failureMessages.join('；') || '未能导入所选材质包'),
        );
      }
    } catch (err) {
      const detail = stripError(err);
      set({ error: detail });
      notify('error', '导入材质包失败', compactDetail(detail));
    } finally {
      set({ importing: false });
    }
  },

  async importDialog(kind) {
    try {
      const paths = await api.dialog.openPlayerPacks(kind);
      if (paths.length > 0) await get().importPaths(paths);
    } catch (err) {
      notify('error', '导入材质包失败', compactDetail(stripError(err)));
    }
  },

  async selectCandidate(groupKey, packId) {
    if (get().busy) return;
    set({ busy: true });
    try {
      const state = await api.player.setSelections({ [groupKey]: packId });
      const catalog = await api.player.catalog();
      set({ state, catalog, error: null });
    } catch (err) {
      const detail = stripError(err);
      set({ error: detail });
      notify('error', '更新混搭选择失败', compactDetail(detail));
    } finally {
      set({ busy: false });
    }
  },

  async applySelectionPatch(patch) {
    if (get().busy) return;
    if (Object.keys(patch).length === 0) return;
    set({ busy: true });
    try {
      const state = await api.player.setSelections(patch);
      const cached = get().catalog;
      const catalog =
        cached === null
          ? await api.player.catalog()
          : patchCatalogSelections(cached, state, patch);
      set({ state, catalog, error: null });
    } catch (err) {
      const detail = stripError(err);
      set({ error: detail });
      notify('error', '更新混搭选择失败', compactDetail(detail));
    } finally {
      set({ busy: false });
    }
  },

  async removePack(packId) {
    if (get().busy) return;
    set({ busy: true });
    try {
      const state = await api.player.removePack(packId);
      const catalog = await api.player.catalog();
      set({ state, catalog, error: null });
    } catch (err) {
      const detail = stripError(err);
      set({ error: detail });
      notify('error', '移除材质包失败', compactDetail(detail));
    } finally {
      set({ busy: false });
    }
  },

  async clearWorkspace() {
    if (get().busy) return;
    set({ busy: true });
    try {
      const state = await api.player.clear();
      const catalog = await api.player.catalog();
      set({ state, catalog, error: null });
      notify('info', '玩家工作区已清空');
    } catch (err) {
      const detail = stripError(err);
      set({ error: detail });
      notify('error', '清空玩家工作区失败', compactDetail(detail));
    } finally {
      set({ busy: false });
    }
  },
}));
