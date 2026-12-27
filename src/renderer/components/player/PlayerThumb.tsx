import { useEffect, useState } from 'react';
import { playerThumbnailCache } from '../../utils/playerThumbnails';
import type { PlayerThumbFile } from '../../utils/playerThumbnails';

export type { PlayerThumbFile };

export interface PlayerThumbProps {
  file: PlayerThumbFile | null;
  alt?: string;
}

/** Pack texture thumbnail backed by the shared object-URL cache. */
export function PlayerThumb({ file, alt }: PlayerThumbProps): React.ReactElement {
  const [url, setUrl] = useState<string | null>(() => (file ? playerThumbnailCache.get(file) : null));
  const packId = file?.packId ?? null;
  const path = file?.path ?? null;
  const hash = file?.hash ?? null;

  useEffect(() => {
    if (packId === null || path === null || hash === null) {
      setUrl(null);
      return;
    }
    const current = { packId, path, hash };
    const seeded = playerThumbnailCache.get(current);
    setUrl(seeded);
    if (seeded) return;
    let cancelled = false;
    void playerThumbnailCache.load(current).then((next) => {
      if (!cancelled) setUrl(next);
    });
    return () => {
      cancelled = true;
    };
  }, [packId, path, hash]);

  if (!file || !url) {
    return (
      <span className="lh-player-thumb-empty" aria-hidden="true">
        ▧
      </span>
    );
  }
  return <img className="lh-player-thumb" alt={alt ?? ''} src={url} draggable={false} />;
}
