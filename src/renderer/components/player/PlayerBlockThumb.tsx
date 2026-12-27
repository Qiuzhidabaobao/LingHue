import { useEffect, useMemo, useState } from 'react';
import { pickBlockFaces } from '@shared/atlasBlock';
import type { PlayerCatalogCandidate } from '@shared/player';
import { createPlayerThumbnailCache, type PlayerThumbFile } from '../../utils/playerThumbnails';
import { BlockPreview, type BlockPreviewFaces } from '../atlas/BlockPreview';

/** Dedicated cache for the three block-face textures of player cards. */
const blockFaceCache = createPlayerThumbnailCache(512);

const EMPTY_FACES: BlockPreviewFaces = { top: null, front: null, right: null };

type FaceName = 'top' | 'front' | 'right';
const FACE_NAMES: readonly FaceName[] = ['top', 'front', 'right'];

interface FaceFiles {
  top: PlayerThumbFile;
  front: PlayerThumbFile;
  right: PlayerThumbFile;
}

function faceCacheKey(file: PlayerThumbFile): string {
  return `${file.packId}@${file.hash}:${file.path}`;
}

/** Identity of the chosen face files; changes make stale URLs ineligible. */
function facesKey(faces: FaceFiles | null): string {
  if (faces === null) return '';
  return FACE_NAMES.map((name) => faceCacheKey(faces[name])).join('\n');
}

/** URLs already available synchronously; missing faces stay blank until loaded. */
function seedFaces(faces: FaceFiles | null): BlockPreviewFaces {
  if (faces === null) return EMPTY_FACES;
  const seeded: BlockPreviewFaces = {};
  for (const name of FACE_NAMES) {
    const url = blockFaceCache.get(faces[name]);
    if (url !== null) seeded[name] = url;
  }
  return seeded;
}

export interface PlayerBlockThumbProps {
  candidate: PlayerCatalogCandidate;
  groupId: string;
  className?: string;
}

/**
 * Isometric block preview for one player candidate. The shared face rules pick
 * the top/front/right textures, which are loaded through a dedicated face cache
 * larger than the single-thumbnail cache; a candidate without PNG textures still
 * renders the neutral cube silhouette.
 */
export function PlayerBlockThumb({
  candidate,
  groupId,
  className,
}: PlayerBlockThumbProps): React.ReactElement {
  const faces = useMemo<FaceFiles | null>(() => {
    const picked = pickBlockFaces(candidate.files, groupId);
    if (picked === null) return null;
    const toFile = (file: { path: string; hash: string }): PlayerThumbFile => ({
      packId: candidate.packId,
      path: file.path,
      hash: file.hash,
    });
    return {
      top: toFile(picked.top),
      front: toFile(picked.front),
      right: toFile(picked.right),
    };
  }, [candidate.packId, candidate.files, groupId]);

  const key = facesKey(faces);
  const [resolved, setResolved] = useState<{ key: string; urls: BlockPreviewFaces }>(() => ({
    key,
    urls: seedFaces(faces),
  }));

  useEffect(() => {
    setResolved({ key, urls: seedFaces(faces) });
    if (faces === null) return;
    const missing = FACE_NAMES.filter((name) => blockFaceCache.get(faces[name]) === null);
    if (missing.length === 0) return;
    let cancelled = false;
    void Promise.all(
      missing.map(async (name) => ({
        name,
        url: await blockFaceCache.load(faces[name]),
      })),
    ).then((loaded) => {
      if (cancelled) return;
      setResolved((previous) => {
        if (previous.key !== key) return previous;
        const urls: BlockPreviewFaces = { ...seedFaces(faces) };
        for (const { name, url } of loaded) {
          if (url !== null) urls[name] = url;
        }
        return { key, urls };
      });
    });
    return () => {
      cancelled = true;
    };
  }, [faces, key]);

  // A face-set change renders the synchronously seeded URLs before the effect
  // stores the new key, so cards never show the previous block's textures.
  const urls = resolved.key === key ? resolved.urls : seedFaces(faces);
  return <BlockPreview faces={urls} className={className} />;
}
