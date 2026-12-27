import type { AtlasEntry } from '@shared/atlas';
import type { PlayerBlockGroupDraft } from '@shared/playerBlocks';
import type { FileEntry } from '@shared/types';

/** Same display filter the flat atlas grouping used. */
const DISPLAY_PATH = /\.png$|\/(?:models|blockstates|items)\/.+\.json$/i;
/** CEM/GeckoLib model files that belong to an entity-texture draft group. */
const ENTITY_MODEL_PATH = /\.(?:jem|jpm|geo\.json)$/i;

export function isAtlasDisplayPath(path: string): boolean {
  return DISPLAY_PATH.test(path);
}

/** Draft-only additions: display content plus the entity models attached to it. */
export function isAtlasEntityModelPath(path: string): boolean {
  return ENTITY_MODEL_PATH.test(path);
}

function isDraftAtlasPath(path: string): boolean {
  return isAtlasDisplayPath(path) || isAtlasEntityModelPath(path);
}

/** PNG-first, project-first, matching the flat atlas group order. */
export function compareAtlasEntries(a: AtlasEntry, b: AtlasEntry): number {
  return (
    Number(b.path.endsWith('.png')) - Number(a.path.endsWith('.png')) ||
    Number(b.project) - Number(a.project)
  );
}

export function sortAtlasGroup(group: AtlasEntry[]): AtlasEntry[] {
  return group.sort(compareAtlasEntries);
}

/**
 * Identity of the project block/entity grouping inputs, in the same shape as
 * the useAtlas key: root, file count and paths/hashes of the files the
 * analyzer reads.
 */
export function projectBlockAnalysisKey(
  root: string | undefined,
  files: readonly FileEntry[],
): string {
  if (!root || files.length === 0) return '';
  return JSON.stringify([
    root,
    files.length,
    files
      .filter(
        (file) =>
          /\/(?:lang|models|blockstates)\//i.test(file.path) ||
          /\.png(?:\.mcmeta)?$/i.test(file.path) ||
          /\.(?:jem|jpm)$/i.test(file.path) ||
          /\.geo\.json$/i.test(file.path),
      )
      .map((file) => `${file.path}@${file.hash}`),
  ]);
}

/**
 * Merges analyzer drafts with the remaining flat grouping.
 *
 * Project entries listed by a draft move out of their old flat group into the
 * draft's group key; a file shared by several drafts appears in each of them.
 * Reference-only entries stay where they were, and a draft key equal to a
 * remaining group key simply adds to that group.
 */
export function buildCreatorAtlasGroups(
  atlas: ReadonlyMap<string, AtlasEntry>,
  drafts: readonly PlayerBlockGroupDraft[],
): AtlasEntry[][] {
  const flat = new Map<string, AtlasEntry[]>();
  for (const file of atlas.values()) {
    if (!isAtlasDisplayPath(file.path)) continue;
    const group = flat.get(file.group);
    if (group) group.push(file);
    else flat.set(file.group, [file]);
  }
  if (drafts.length === 0) return [...flat.values()].map(sortAtlasGroup);

  const consumed = new Set<string>();
  const moved = new Map<string, AtlasEntry[]>();
  for (const draft of drafts) {
    if (!draft || typeof draft.group !== 'string' || draft.group.length === 0) continue;
    const seen = new Set<string>();
    let entries: AtlasEntry[] | undefined;
    for (const pack of draft.packs ?? []) {
      for (const path of pack.files ?? []) {
        // Entity model files are draft-only: they never form flat groups, and
        // are only pulled into a group when its draft explicitly lists them.
        if (seen.has(path) || !isDraftAtlasPath(path)) continue;
        const file = atlas.get(path);
        // Only project entries are consumed: a stale draft must never pull a
        // reference-only entry out of the reference grouping.
        if (!file || !file.project) continue;
        seen.add(path);
        consumed.add(path);
        if (!entries) {
          entries = [];
          moved.set(draft.group, entries);
        }
        entries.push(file.group === draft.group ? file : { ...file, group: draft.group });
      }
    }
  }
  if (consumed.size === 0) return [...flat.values()].map(sortAtlasGroup);

  const groups = new Map<string, AtlasEntry[]>();
  for (const [key, files] of flat) {
    const rest = files.filter((file) => !consumed.has(file.path));
    if (rest.length > 0) groups.set(key, rest);
  }
  for (const [key, files] of moved) {
    const existing = groups.get(key);
    if (existing) existing.push(...files);
    else groups.set(key, [...files]);
  }
  return [...groups.values()].map(sortAtlasGroup);
}
