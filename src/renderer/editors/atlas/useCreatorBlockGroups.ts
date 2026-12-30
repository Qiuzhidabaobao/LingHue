import { useEffect, useMemo, useState } from 'react';
import { analyzePlayerBlocks, type PlayerBlockGroupDraft } from '@shared/playerBlocks';
import type { FileEntry } from '@shared/types';
import type { AtlasEntry } from '@shared/atlas';
import { api, toBytes } from '../../api';
import { projectBlockAnalysisKey } from './creatorAtlasGroups';

/** Pack id used only inside the analyzer; it never leaves this module. */
const PROJECT_PACK_ID = 'project';
const PROJECT_PACK_NAME = '项目';
const EMPTY_FILES: readonly FileEntry[] = [];
const EMPTY_DRAFTS: readonly PlayerBlockGroupDraft[] = [];
const TEXT_CACHE_LIMIT = 6144;
const decoder = new TextDecoder('utf-8');

interface AnalysisSnapshot {
  root: string;
  key: string;
  groups: readonly PlayerBlockGroupDraft[];
}

/** Last analyzer run, shared across mounts like useAtlas's name cache. */
let lastAnalysis: { key: string; promise: Promise<PlayerBlockGroupDraft[]> } | undefined;

/** Project text reads keyed by root+path+hash; failures are cached as null. */
const textReads = new Map<string, Promise<string | null>>();

function readProjectText(root: string, path: string, hash: string, reference: boolean): Promise<string | null> {
  const cacheKey = `${root}\u0000${path}\u0000${hash}\u0000${reference}`;
  const cached = textReads.get(cacheKey);
  if (cached) {
    // Refresh recency for the bounded LRU.
    textReads.delete(cacheKey);
    textReads.set(cacheKey, cached);
    return cached;
  }
  const pending = (reference ? api.reference : api.project)
    .readFile(path)
    .then((value) => decoder.decode(toBytes(value)))
    .catch(() => null);
  textReads.set(cacheKey, pending);
  for (const oldest of textReads.keys()) {
    if (textReads.size <= TEXT_CACHE_LIMIT) break;
    textReads.delete(oldest);
  }
  return pending;
}

/**
 * Analyze the effective Java resources together so a texture-only override can
 * inherit the original blockstate and its parent models.
 */
export function useCreatorBlockAnalysis(
  root: string | undefined,
  files: readonly FileEntry[] | undefined,
  active?: ReadonlyMap<string, AtlasEntry>,
): readonly PlayerBlockGroupDraft[] {
  const list = files ?? EMPTY_FILES;
  const key = useMemo(() => projectBlockAnalysisKey(root, list) + (active && list.length
    ? JSON.stringify(list.map(file => {
      const entry = active.get(file.path);
      return entry?.project ? entry.path : null;
    })) : ''), [root, list, active]);
  const [snapshot, setSnapshot] = useState<AnalysisSnapshot | null>(null);

  useEffect(() => {
    if (!root || list.length === 0 || !key) {
      setSnapshot((previous) =>
        previous && previous.root === (root ?? '') && previous.key === '' && previous.groups.length === 0
          ? previous
          : { root: root ?? '', key: '', groups: EMPTY_DRAFTS },
      );
      return;
    }
    let live = true;
    if (lastAnalysis?.key !== key) {
      const hashes = new Map(list.map((file) => [file.path, file.hash] as const));
      const load = (filePath: string) => {
        const hash = hashes.get(filePath);
        if (hash === undefined) return Promise.resolve(null);
        const entry = active?.get(filePath);
        return readProjectText(root, entry?.path ?? filePath, hash, entry?.project === false);
      };
      // Warm reference JSON in small batches. The analyzer can use the same
      // promises immediately and still controls which project files it reads.
      const warm = async () => {
        const paths = list.filter(f => active?.get(f.path)?.project === false
          && /\/(?:blockstates|models\/block)\/.+\.json$/i.test(f.path));
        for (let i = 0; i < paths.length && lastAnalysis?.key === key; i += 8) {
          await Promise.all(paths.slice(i, i + 8).map(f => load(f.path)));
        }
      };
      lastAnalysis = {
        key,
        promise: analyzePlayerBlocks(
          [{ info: { id: PROJECT_PACK_ID, name: PROJECT_PACK_NAME }, files: list }],
          (packId, filePath) => {
            if (packId !== PROJECT_PACK_ID) return Promise.resolve(null);
            return load(filePath);
          },
        ).then((analysis) => analysis.groups),
      };
      void warm().catch(() => undefined);
    }
    const pending = lastAnalysis.promise;
    pending.then(
      (groups) => {
        if (!live) return;
        setSnapshot((previous) =>
          previous && previous.root === root && previous.key === key && previous.groups === groups
            ? previous
            : { root, key, groups },
        );
      },
      () => {
        if (!live) return;
        if (lastAnalysis?.key === key) lastAnalysis = undefined;
        // A failed analysis falls back to the flat grouping instead of blanks.
        setSnapshot((previous) =>
          previous && previous.root === root && previous.key === key && previous.groups.length === 0
            ? previous
            : { root, key, groups: EMPTY_DRAFTS },
        );
      },
    );
    return () => {
      live = false;
    };
  }, [key, root, list, active]);

  // Before the first result arrives (or while a changed project is being
  // re-analyzed), keep showing the previous result for this same project.
  if (!root || list.length === 0 || !snapshot || snapshot.root !== root) return EMPTY_DRAFTS;
  return snapshot.groups;
}
