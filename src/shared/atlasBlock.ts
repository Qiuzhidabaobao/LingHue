// Pure helpers for rendering isometric block previews from grouped atlas files.
//
// This module is shared by the creator and player workspaces, so it must stay
// free of Node.js, Electron and DOM imports.

export interface AtlasBlockFaces<T> {
  top: T;
  front: T;
  right: T;
}

/** Alternate textures that should not stand in for the primary block faces. */
const OVERLAY_SUFFIX = /_(?:overlay|snow|emissive)$/i;

/** Face suffixes that name the three visible faces of the isometric preview. */
const TOP_SUFFIX = /_(?:top|end)$/;
const FRONT_SUFFIX = /_front$/;
const SIDE_SUFFIX = /_side$/;

/** Basename of a texture path without its `.png` extension, or null for non-PNG entries. */
function pngStem(path: string): string | null {
  const slash = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  const name = slash === -1 ? path : path.slice(slash + 1);
  if (!/\.png$/i.test(name)) return null;
  return name.slice(0, -4);
}

/**
 * Base resource id of a group: the part after the last ':' (dropping the namespace and
 * the group kind), with a leading 'block:'/'item:' segment removed when callers pass
 * a bare group key such as 'block:oak_log'.
 */
function blockBaseId(groupId: string): string {
  const tail = groupId.slice(groupId.lastIndexOf(':') + 1);
  return tail.replace(/^(?:block|item):/, '');
}

function isOverlayVariant(stem: string, base: string): boolean {
  // The texture literally named like the group base stays primary even when the
  // base id itself ends with an overlay word (for example 'powder_snow').
  return stem !== base && OVERLAY_SUFFIX.test(stem);
}

interface FaceCandidate<T> {
  file: T;
  stem: string;
}

/**
 * Choose the three visible face textures for an isometric block preview from a group's files (PNG entries are treated as textures; non-PNG entries are ignored).
 * @param files group files in display order; may include JSON/texture entries and project/reference duplicates
 * @param groupId the grouped resource id, e.g. 'minecraft:oak_log' or 'minecraft:block:oak_log'
 */
export function pickBlockFaces<T extends { path: string }>(
  files: readonly T[],
  groupId: string,
): AtlasBlockFaces<T> | null {
  const candidates: FaceCandidate<T>[] = [];
  for (const file of files) {
    const stem = pngStem(file.path);
    if (stem !== null) candidates.push({ file, stem });
  }
  if (candidates.length === 0) return null;

  const base = blockBaseId(groupId);
  const primary = candidates.filter((candidate) => !isOverlayVariant(candidate.stem, base));
  // Groups that only ship overlay textures still get a silhouette rather than nothing.
  const pool = primary.length > 0 ? primary : candidates;

  const exact = (suffix: string): FaceCandidate<T> | undefined =>
    pool.find((candidate) => candidate.stem === base + suffix);
  const ending = (pattern: RegExp): FaceCandidate<T> | undefined =>
    pool.find((candidate) => pattern.test(candidate.stem));

  const baseMatch = pool.find((candidate) => candidate.stem === base);
  const main = baseMatch ?? pool[0];
  /** The primary texture named exactly like the base counts as that face when the base id already carries the face suffix. */
  const baseFace = (pattern: RegExp): FaceCandidate<T> | undefined =>
    pattern.test(base) ? baseMatch : undefined;

  const top =
    exact('_top') ??
    exact('_end') ??
    baseFace(TOP_SUFFIX) ??
    ending(TOP_SUFFIX) ??
    main;

  const front =
    exact('_front') ??
    baseFace(FRONT_SUFFIX) ??
    ending(FRONT_SUFFIX) ??
    exact('_side') ??
    baseFace(SIDE_SUFFIX) ??
    ending(SIDE_SUFFIX) ??
    main;

  const right =
    exact('_side') ??
    baseFace(SIDE_SUFFIX) ??
    ending(SIDE_SUFFIX) ??
    exact('_front') ??
    baseFace(FRONT_SUFFIX) ??
    ending(FRONT_SUFFIX) ??
    front;

  return { top: top.file, front: front.file, right: right.file };
}
