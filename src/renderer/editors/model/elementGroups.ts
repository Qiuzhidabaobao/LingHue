// Element groups (打组) for the model editor.
//
// Groups are *editor metadata*, not model content:
//   - stored in `.linghue/project.json` → `settings.modelGroups[<model path>]`;
//   - never written into the model JSON, the export pack or a snapshot of the
//     pack content;
//   - element *names* reuse the existing `ModelElement.name` field, so renaming
//     an element marks the model dirty and is persisted by the normal save.
//
// Member indices point into `JavaModel.elements`. Elements can be deleted or
// reordered by the editor, so stale indices are filtered whenever groups are
// read and deleting elements rewrites every member index:
//   - a deleted index is removed from all groups (the empty group itself stays);
//   - an index greater than a deleted one moves forward by the number of deleted
//     indices before it.
// `useModelSession.deleteElements` persists that remap through the hook at the
// bottom of this module. Reordering elements (上移 / 下移) is not tracked here yet;
// groups keep their stored member indices in that case.
//
// The pure helpers are free of React / DOM so `tests/elementGroups.test.ts` can
// exercise them in the node vitest environment. Only `readModelGroups` /
// `writeModelGroups` touch the renderer project store.
//
// An element belongs to at most one group: adding it to a group removes it from
// its previous group (see `addElementsToGroup` / `normalizeElementGroups`).

import { create } from 'zustand';
import type { ModelElementGroup, ProjectSettings } from '@shared/types';
import { errorMessage } from '../../api';
import { useProjectStore } from '../../store/projectStore';
import { useUiStore } from '../../store/uiStore';
import { registerDeletedElementsGroupHook, useModelSession } from './session';

/** Base name used for unnamed groups (`组 1`, `组 2`, …). */
const GROUP_NAME_BASE = '组';

/** Settings slice that only the group helpers need (easy to build in tests). */
export type ModelGroupSettings = Pick<ProjectSettings, 'modelGroups'>;

/** New group plus the list it was created in (the id is needed for selection). */
export interface CreatedGroup {
  groups: ModelElementGroup[];
  group: ModelElementGroup;
}

// -- small helpers ----------------------------------------------------------

/** Project-relative POSIX path used as the `modelGroups` key. */
function groupKey(path: string | null | undefined): string {
  return (path ?? '').replace(/\\/g, '/').trim();
}

function cloneGroup(group: ModelElementGroup): ModelElementGroup {
  const clone: ModelElementGroup = {
    id: group.id,
    name: group.name,
    elements: [...group.elements],
  };
  if (group.collapsed === true) clone.collapsed = true;
  return clone;
}

function cloneGroups(groups: readonly ModelElementGroup[] | null | undefined): ModelElementGroup[] {
  return (groups ?? []).map(cloneGroup);
}

/** Module-local counter keeps ids unique inside the same millisecond. */
let groupIdSequence = 0;

function uniqueGroupId(groups: readonly ModelElementGroup[]): string {
  const taken = new Set(groups.map((group) => group.id));
  for (let attempt = 0; attempt < 1000; attempt++) {
    const id = `g-${Date.now().toString(36)}-${(groupIdSequence++).toString(36)}`;
    if (!taken.has(id)) return id;
  }
  return `g-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function isElementIndex(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

/** Free base name: `组 1`, `组 2`, … (skips names already in use). */
export function nextGroupName(
  groups: readonly ModelElementGroup[] | null | undefined,
  ignoreId?: string,
): string {
  const taken = new Set(
    (groups ?? []).filter((group) => group.id !== ignoreId).map((group) => group.name),
  );
  for (let index = 1; index < 1000; index++) {
    const candidate = `${GROUP_NAME_BASE} ${index}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${GROUP_NAME_BASE} ${Date.now()}`;
}

/**
 * Unique group name inside one model: a duplicate becomes `名称 2`, `名称 3`, …
 * An empty base falls back to `nextGroupName`.
 */
function uniqueName(
  groups: readonly ModelElementGroup[] | null | undefined,
  base: string,
  ignoreId?: string,
): string {
  const clean = base.replace(/\s+/g, ' ').trim();
  if (!clean) return nextGroupName(groups, ignoreId);
  const taken = new Set(
    (groups ?? []).filter((group) => group.id !== ignoreId).map((group) => group.name),
  );
  if (!taken.has(clean)) return clean;
  for (let index = 2; index < 1000; index++) {
    const candidate = `${clean} ${index}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${clean} ${Date.now()}`;
}

/** Drops invalid/duplicate member indices and keeps the given order. */
function cleanMembers(indexes: readonly unknown[] | null | undefined): number[] {
  const members: number[] = [];
  for (const index of indexes ?? []) {
    if (!isElementIndex(index)) continue;
    if (members.includes(index)) continue;
    members.push(index);
  }
  return members;
}

// -- pure group helpers -----------------------------------------------------

/**
 * Tolerantly normalizes one model's stored group list.
 *
 * - non-array input → `[]`;
 * - entries that are not objects, have no string id / string name, or reuse an
 *   existing id are ignored;
 * - members must be non-negative integers below `elementCount`, are de-duplicated
 *   and claimed by the first group that lists them (one element = one group);
 * - `collapsed` is reduced to a boolean.
 */
export function normalizeElementGroups(raw: unknown, elementCount: number): ModelElementGroup[] {
  if (!Array.isArray(raw)) return [];
  const limit = Number.isFinite(elementCount) ? Math.max(0, Math.trunc(elementCount)) : 0;
  const groups: ModelElementGroup[] = [];
  const ids = new Set<string>();
  const claimed = new Set<number>();
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const candidate = item as Partial<ModelElementGroup>;
    if (typeof candidate.id !== 'string' || !candidate.id.trim()) continue;
    if (typeof candidate.name !== 'string') continue;
    const id = candidate.id.trim();
    if (ids.has(id)) continue;
    const name = candidate.name.trim() || `${GROUP_NAME_BASE} ${groups.length + 1}`;
    const elements: number[] = [];
    for (const index of Array.isArray(candidate.elements) ? candidate.elements : []) {
      if (!isElementIndex(index) || index >= limit) continue;
      if (claimed.has(index) || elements.includes(index)) continue;
      elements.push(index);
    }
    for (const index of elements) claimed.add(index);
    ids.add(id);
    const group: ModelElementGroup = { id, name, elements };
    if (candidate.collapsed === true) group.collapsed = true;
    groups.push(group);
  }
  return groups;
}

/**
 * Reads (and normalizes) the groups of one model path from a settings object.
 * `settings` may be `null`/`undefined` while no project is open.
 */
export function groupsForModel(
  settings: ModelGroupSettings | null | undefined,
  path: string | null | undefined,
  elementCount: number,
): ModelElementGroup[] {
  const key = groupKey(path);
  if (!key) return [];
  const all = settings?.modelGroups;
  if (!all || typeof all !== 'object') return [];
  return normalizeElementGroups(all[key], elementCount);
}

/** Group that owns `index`, or null when the element is ungrouped. */
export function groupForElement(
  groups: readonly ModelElementGroup[] | null | undefined,
  index: number,
): ModelElementGroup | null {
  if (!isElementIndex(index)) return null;
  for (const group of groups ?? []) {
    if (group.elements.includes(index)) return group;
  }
  return null;
}

/** Group with the given id, or null. */
export function groupById(
  groups: readonly ModelElementGroup[] | null | undefined,
  id: string | null | undefined,
): ModelElementGroup | null {
  if (!id) return null;
  return (groups ?? []).find((group) => group.id === id) ?? null;
}

/** Element indices that belong to no group, in element order. */
export function ungroupedElementIndexes(
  groups: readonly ModelElementGroup[] | null | undefined,
  elementCount: number,
): number[] {
  const count = Number.isFinite(elementCount) ? Math.max(0, Math.trunc(elementCount)) : 0;
  const claimed = new Set<number>();
  for (const group of groups ?? []) {
    for (const index of group.elements) if (isElementIndex(index) && index < count) claimed.add(index);
  }
  const result: number[] = [];
  for (let index = 0; index < count; index++) {
    if (!claimed.has(index)) result.push(index);
  }
  return result;
}

/**
 * Element indices in the order the 元素 list actually renders them:
 * visible groups (collapsed groups are skipped) in stored order with their
 * members, then the trailing ungrouped elements in index order.
 *
 * Group heading rows are not elements and are not included. The result is the
 * authoritative "visible order" for Shift range selection, so a range never
 * crosses a hidden element.
 */
export function orderedElementIndexes(
  groups: readonly ModelElementGroup[] | null | undefined,
  elementCount: number,
): number[] {
  const count = Number.isFinite(elementCount) ? Math.max(0, Math.trunc(elementCount)) : 0;
  const result: number[] = [];
  const seen = new Set<number>();
  for (const group of groups ?? []) {
    if (group.collapsed === true) continue;
    for (const index of group.elements) {
      if (!isElementIndex(index) || index >= count || seen.has(index)) continue;
      seen.add(index);
      result.push(index);
    }
  }
  for (const index of ungroupedElementIndexes(groups, count)) result.push(index);
  return result;
}

/**
 * Creates a group with a unique id + unique name.
 *
 * Members already owned by another group are moved (one element = one group).
 * `members` default to none, which creates an empty group that can receive the
 * currently selected element afterwards.
 */
export function createGroup(
  groups: readonly ModelElementGroup[] | null | undefined,
  name?: string | null,
  members: readonly number[] | null | undefined = [],
): CreatedGroup {
  const current = cloneGroups(groups);
  const memberList = [...cleanMembers(members)].sort((a, b) => a - b);
  const memberSet = new Set(memberList);
  const moved = current.map((group) => ({
    ...group,
    elements: group.elements.filter((index) => !memberSet.has(index)),
  }));
  const group: ModelElementGroup = {
    id: uniqueGroupId(moved),
    name: uniqueName(moved, (name ?? '').trim() || nextGroupName(moved)),
    elements: memberList,
  };
  moved.push(group);
  return { groups: moved, group };
}

/**
 * Renames a group. Blank names are rejected (the old name is kept) and a name
 * already used by another group gets the usual numeric suffix.
 */
export function renameGroup(
  groups: readonly ModelElementGroup[] | null | undefined,
  id: string,
  name: string,
): ModelElementGroup[] {
  const current = cloneGroups(groups);
  const target = current.find((group) => group.id === id);
  if (!target) return current;
  const clean = (name ?? '').trim();
  if (!clean) return current;
  const nextName = uniqueName(current, clean, id);
  if (nextName === target.name) return current;
  return current.map((group) => (group.id === id ? { ...group, name: nextName } : group));
}

/**
 * Adds element indices to a group. Each element is first removed from every
 * other group (one element = one group), duplicates are ignored and the new
 * members are appended in the given order. Unknown group ids are a no-op.
 */
export function addElementsToGroup(
  groups: readonly ModelElementGroup[] | null | undefined,
  id: string,
  indexes: readonly number[] | null | undefined,
): ModelElementGroup[] {
  const current = cloneGroups(groups);
  const target = current.find((group) => group.id === id);
  if (!target) return current;
  const incoming: number[] = [];
  for (const index of cleanMembers(indexes)) {
    if (target.elements.includes(index)) continue;
    incoming.push(index);
  }
  if (incoming.length === 0) return current;
  const moving = new Set(incoming);
  return current.map((group) => {
    if (group.id === id) return { ...group, elements: [...group.elements, ...incoming] };
    return { ...group, elements: group.elements.filter((index) => !moving.has(index)) };
  });
}

/**
 * Removes element indices from whichever groups hold them. The groups
 * themselves stay (an empty group remains visible and can be filled again).
 */
export function removeElementsFromGroup(
  groups: readonly ModelElementGroup[] | null | undefined,
  indexes: readonly number[] | null | undefined,
): ModelElementGroup[] {
  const current = cloneGroups(groups);
  const dropping = new Set(cleanMembers(indexes));
  if (dropping.size === 0) return current;
  return current.map((group) =>
    group.elements.some((index) => dropping.has(index))
      ? { ...group, elements: group.elements.filter((index) => !dropping.has(index)) }
      : group,
  );
}

/**
 * Rewrites every group's member indices after the elements at `removed` were
 * deleted from the model:
 *
 * - a removed index disappears from all groups (the group itself is kept);
 * - an index greater than a removed one moves forward by the number of removed
 *   indices before it (`[1, 3]` with removed `[0]` → `[0, 2]`);
 * - invalid / duplicate `removed` values are ignored and the input groups are
 *   never mutated.
 */
export function remapElementIndexesAfterDelete(
  groups: readonly ModelElementGroup[] | null | undefined,
  removed: readonly number[] | null | undefined,
): ModelElementGroup[] {
  const current = cloneGroups(groups);
  const deleting = [...new Set((removed ?? []).filter(isElementIndex))].sort((a, b) => a - b);
  if (deleting.length === 0) return current;
  const deletingSet = new Set(deleting);
  return current.map((group) => {
    const elements: number[] = [];
    for (const index of group.elements) {
      if (!isElementIndex(index) || deletingSet.has(index)) continue;
      let shift = 0;
      for (const value of deleting) {
        if (value >= index) break;
        shift += 1;
      }
      const next = index - shift;
      // The mapping is injective for surviving indices; the guard only protects
      // against malformed stored groups.
      if (!elements.includes(next)) elements.push(next);
    }
    return { ...group, elements };
  });
}

/**
 * Element indices a group action (新建组 / 加入组 / 删除选中) should use: the
 * visible multi-selection when it holds any valid element, otherwise the primary
 * `selectedElement`. The result is de-duplicated and sorted by element index.
 */
export function groupMembersFromSelection(
  selectedElements: readonly number[] | null | undefined,
  selectedElement: number,
  elementCount: number,
): number[] {
  const count = Number.isFinite(elementCount) ? Math.max(0, Math.trunc(elementCount)) : 0;
  const multi = cleanMembers(selectedElements).filter((index) => index < count);
  if (multi.length > 0) return multi.sort((a, b) => a - b);
  return isElementIndex(selectedElement) && selectedElement < count ? [selectedElement] : [];
}

/** Deletes group *metadata* only; the member elements stay in the model. */
export function deleteGroup(
  groups: readonly ModelElementGroup[] | null | undefined,
  id: string,
): ModelElementGroup[] {
  return cloneGroups(groups).filter((group) => group.id !== id);
}

/** Persistable fold state (false is stored as "absent" to keep project.json tidy). */
export function setGroupCollapsed(
  groups: readonly ModelElementGroup[] | null | undefined,
  id: string,
  collapsed: boolean,
): ModelElementGroup[] {
  return cloneGroups(groups).map((group) => {
    if (group.id !== id) return group;
    if (collapsed) return { ...group, collapsed: true };
    const { collapsed: _collapsed, ...rest } = group;
    return rest;
  });
}

// -- selection state --------------------------------------------------------

interface ElementGroupSelectionState {
  /** Group highlighted in the element list (null = a plain element is selected). */
  selectedGroupId: string | null;
  select(id: string | null): void;
  clear(): void;
}

/**
 * Group selection is UI state, kept next to (not inside) the model session.
 *
 * `useModelSession.selectedElement` stays authoritative for the canvas / faces;
 * a group row simply selects its first element and then this store. The
 * subscription below drops the group highlight as soon as the element selection
 * changes from anywhere else (canvas click, 属性 panel, …). The group row calls
 * `selectElement` *before* `selectGroup`, so the synchronous clear happens first
 * and the group stays highlighted.
 */
export const useElementGroupSelectionStore = create<ElementGroupSelectionState>((set) => ({
  selectedGroupId: null,
  select(id) {
    set({ selectedGroupId: id ?? null });
  },
  clear() {
    set({ selectedGroupId: null });
  },
}));

let lastSelectedElement = useModelSession.getState().selectedElement;
useModelSession.subscribe((state) => {
  if (state.selectedElement === lastSelectedElement) return;
  lastSelectedElement = state.selectedElement;
  // A document load also changes the selection; the sidebar clears the group
  // selection on path change, so skip the noisy clear while loading.
  if (state.loading) return;
  useElementGroupSelectionStore.getState().clear();
});

/** Currently highlighted group inside the given (already normalized) list. */
export function getSelectedGroup(
  groups: readonly ModelElementGroup[] | null | undefined,
): ModelElementGroup | null {
  return groupById(groups, useElementGroupSelectionStore.getState().selectedGroupId);
}

// -- project settings read / write -----------------------------------------

/** Groups of `path` as currently stored in the project settings. */
export function readModelGroups(
  path: string | null | undefined,
  elementCount: number,
): ModelElementGroup[] {
  const settings = useProjectStore.getState().info?.config.settings;
  return groupsForModel(settings, path, elementCount);
}

/** Serializes settings writes so two quick edits cannot use a stale snapshot. */
let groupWriteChain: Promise<unknown> = Promise.resolve();

/**
 * Writes one model's groups to `.linghue/project.json` (only that key changes)
 * and persists immediately. Writes are serialized so two quick group edits
 * cannot overwrite each other with a stale settings snapshot.
 */
export function writeModelGroups(
  path: string | null | undefined,
  groups: readonly ModelElementGroup[],
  elementCount?: number,
): Promise<boolean> {
  const key = groupKey(path);
  if (!key) return Promise.resolve(false);
  // Remember the project so a queued write cannot leak into the next project
  // (the same relative model path may exist there too).
  const projectFile = useProjectStore.getState().info?.filePath ?? null;
  const normalized = normalizeElementGroups(
    groups,
    typeof elementCount === 'number' ? elementCount : Number.MAX_SAFE_INTEGER,
  );
  const task = groupWriteChain.then(() =>
    persistModelGroups(projectFile, key, normalized),
  );
  groupWriteChain = task.catch(() => undefined);
  return task;
}

async function persistModelGroups(
  projectFile: string | null,
  key: string,
  groups: ModelElementGroup[],
): Promise<boolean> {
  const store = useProjectStore.getState();
  const info = store.info;
  if (!info) return false;
  if (projectFile && info.filePath !== projectFile) return false;
  const settings = info.config.settings;
  const all: Record<string, ModelElementGroup[]> = { ...(settings.modelGroups ?? {}) };
  if (groups.length === 0) delete all[key];
  else all[key] = groups;
  try {
    await store.updateConfig({ settings: { ...settings, modelGroups: all } });
    return true;
  } catch (err) {
    useUiStore
      .getState()
      .notify('warning', '元素分组未保存', `project.json 写入失败：${errorMessage(err)}`);
    return false;
  }
}

// `session.ts` cannot import this module directly (this module imports it for the
// group-selection subscription), so the session exposes a registration hook for
// the delete remap. It runs synchronously after the element deletion, while the
// stored group indices still describe the old element list.
//
// Rapid consecutive deletes (holding Delete) must not each read the stale
// project settings, so an in-memory override carries the already-remapped list
// between writes. `writeModelGroups` serializes the actual project.json writes.
const pendingDeletedGroups = new Map<string, ModelElementGroup[]>();

registerDeletedElementsGroupHook((path, removed, elementCount) => {
  const key = groupKey(path);
  if (!key) return;
  // Include the project file: the same relative model path can exist in two
  // projects and a queued write must not leak into the next one.
  const projectFile = useProjectStore.getState().info?.filePath ?? '';
  const cacheKey = `${projectFile}\u0000${key}`;
  const stored = pendingDeletedGroups.get(cacheKey) ?? readModelGroups(path, elementCount);
  if (stored.length === 0) return;
  const deleted = new Set(removed).size;
  const next = remapElementIndexesAfterDelete(stored, removed);
  const nextCount = Math.max(0, elementCount - deleted);
  pendingDeletedGroups.set(cacheKey, next);
  void writeModelGroups(path, next, nextCount).finally(() => {
    // Only drop the override when no newer delete replaced it meanwhile.
    if (pendingDeletedGroups.get(cacheKey) === next) pendingDeletedGroups.delete(cacheKey);
  });
});
