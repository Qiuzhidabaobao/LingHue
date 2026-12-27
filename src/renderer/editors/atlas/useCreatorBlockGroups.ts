import { useEffect, useMemo, useState } from 'react';
import { analyzePlayerBlocks, type PlayerBlockGroupDraft } from '@shared/playerBlocks';
import type { FileEntry } from '@shared/types';
import { api, toBytes } from '../../api';
import { projectBlockAnalysisKey } from './creatorAtlasGroups';

/** Pack id used only inside the analyzer; it never leaves this module. */
const PROJECT_PACK_ID = 'project';
const PROJECT_PACK_NAME = '项目';
const EMPTY_FILES: readonly FileEntry[] = [];
const EMPTY_DRAFTS: readonly PlayerBlockGroupDraft[] = [];
const TEXT_CACHE_LIMIT = 2048;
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

function readProjectText(root: string, path: string, hash: string): Promise<string | null> {
  const cacheKey = `${root}\u0000${path}\u0000${hash}`;
  const cached = textReads.get(cacheKey);
  if (cached) {
    // Refresh recency for the bounded LRU.
    textReads.delete(cacheKey);
    textReads.set(cacheKey, cached);
    return cached;
  }
  const pending = api.project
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
 * Analyzes the project's own files for block/entity groups. Reference files are
 * deliberately never analyzed: the reference import can be huge, and its
 * content stays on the flat grouping.
 */
export function useCreatorBlockAnalysis(
  root: string | undefined,
  files: readonly FileEntry[] | undefined,
): readonly PlayerBlockGroupDraft[] {
  const list = files ?? EMPTY_FILES;
  const key = useMemo(() => projectBlockAnalysisKey(root, list), [root, list]);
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
      lastAnalysis = {
        key,
        promise: analyzePlayerBlocks(
          [{ info: { id: PROJECT_PACK_ID, name: PROJECT_PACK_NAME }, files: list }],
          (packId, filePath) => {
            if (packId !== PROJECT_PACK_ID) return Promise.resolve(null);
            const hash = hashes.get(filePath);
            if (hash === undefined) return Promise.resolve(null);
            return readProjectText(root, filePath, hash);
          },
        ).then((analysis) => analysis.groups),
      };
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
  }, [key, root, list]);

  // Before the first result arrives (or while a changed project is being
  // re-analyzed), keep showing the previous result for this same project.
  if (!root || list.length === 0 || !snapshot || snapshot.root !== root) return EMPTY_DRAFTS;
  return snapshot.groups;
}
