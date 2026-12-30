import type { AtlasEntry } from '@shared/atlas';
import { atlasFallbackLabel, searchable } from '@shared/atlas';
import { blockEntityTexture } from '@shared/atlasNames';
import type { PlayerBlockGroupDraft } from '@shared/playerBlocks';
import type { FileEntry } from '@shared/types';
import { overlayDirectories, splitOverlayPath, type PackMeta } from '@shared/packmeta';
import { traceJavaAsset } from '@shared/resourceTools';

/** Index by game resource path. Keep the real path on each entry for editing. */
export function effectiveCreatorAtlas(atlas: Map<string, AtlasEntry>, meta: PackMeta, format: number) {
  const overlays = overlayDirectories(meta);
  if (!overlays.length) return atlas;
  const paths = new Set(atlas.keys());
  const active = new Map<string, AtlasEntry>();
  for (const [path, entry] of atlas) {
    const { inner } = splitOverlayPath(path, overlays);
    if (!inner.startsWith('assets/')) { active.set(path, entry); continue; }
    if (active.has(inner)) continue;
    const effective = traceJavaAsset(meta, paths, inner, [format, 0]).effective;
    const chosen = effective && atlas.get(effective);
    if (chosen) active.set(inner, chosen);
  }
  return active;
}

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
  includesReference = false,
): AtlasEntry[][] {
  const flat = new Map<string, AtlasEntry[]>();
  for (const file of atlas.values()) {
    if (!isAtlasDisplayPath(file.path)) continue;
    const group = flat.get(file.group);
    if (group) group.push(file);
    else flat.set(file.group, [file]);
  }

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
        if (!file || (!includesReference && !file.project)) continue;
        seen.add(path);
        if (!(draft.group.includes(':block:') && file.group.includes(':item:'))) consumed.add(file.path);
        if (!entries) {
          entries = [];
          moved.set(draft.group, entries);
        }
        entries.push(file.group === draft.group ? file : { ...file, group: draft.group });
      }
    }
  }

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
  // Vanilla bed, chest and shulker item templates only supply a display
  // transform and particle sprite. Their geometry belongs to a special renderer.
  // Do not expose a second, empty item tile or promote the particle to its skin.
  if (includesReference) {
    for (const [key, files] of groups) {
      const item = /^minecraft:item:([a-z_]+)$/.exec(key);
      if (!item || files.some(file => file.project || !file.reference)) continue;
      const blockKey = 'minecraft:block:' + item[1];
      const skin = blockEntityTexture(blockKey);
      const block = groups.get(blockKey);
      if (!block || !skin || !atlas.has(skin) || !/\/entity\/(bed|chest|shulker)\//.test(skin)) continue;
      if (!files.every(file => file.path === 'assets/minecraft/models/item/' + item[1] + '.json'
        || file.path === 'assets/minecraft/items/' + item[1] + '.json')) continue;
      for (const file of files) {
        if (!block.some(entry => entry.path === file.path)) block.push({ ...file, group: blockKey });
      }
      groups.delete(key);
    }
  }
  const labels = new Map(drafts.map(draft => [draft.group, draft.label]));
  return [...groups.values()].map(entries => {
    const key = entries[0].group;
    const entity = blockEntityTexture(key);
    const special = entity ? atlas.get(entity) : undefined;
    if (special && !entries.some(file => file.path === special.path)) entries.unshift({ ...special, group: key });
    sortAtlasGroup(entries);
    const match = /^([^:]+):block:(.+)$/.exec(key);
    if (!match) {
      if (key.includes(':item:') && !/[\u3400-\u9fff]/.test(entries[0].label)) {
        const localized = entries.find(file => /[\u3400-\u9fff]/.test(file.label));
        if (localized) entries[0] = { ...entries[0], label: localized.label };
      }
      return entries;
    }
    const [, ns, id] = match;
    // A secondary random variant can reference another block's texture. It is
    // a dependency, but must not become the representative texture or title.
    const score = (file: AtlasEntry) => {
      if (!file.path.endsWith('.png')) return 0;
      if (file.path === special?.path) return 10;
      const stem = file.path.split('/').at(-1)!.slice(0, -4);
      const rank = stem === id ? 7 : [id+'_front',id+'_side',id+'_top',id+'_still'].includes(stem) ? 5
        : stem.startsWith(id + '_') ? 3 : 1;
      return rank + Number(file.project);
    };
    entries.sort((a, b) => score(b) - score(a));
    const exact = entries.find(file => file.path.endsWith('/blockstates/' + id + '.json'))
      ?? entries.find(file => file.path.endsWith('/models/block/' + id + '.json'))
      ?? entries.find(file => file.path.endsWith('/textures/block/' + id + '.png'));
    const preferred = [exact?.label, labels.get(key), atlasFallbackLabel(id)].find(label => label && /[\u3400-\u9fff]/.test(label));
    const first = entries[0];
    const label = preferred ?? exact?.label ?? labels.get(key) ?? first.label;
    entries[0] = { ...first, label, id: ns + ':' + id, search: first.search + ' ' + searchable(label) + ' ' + id };
    return entries;
  });
}
