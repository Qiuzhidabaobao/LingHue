import { api, toBytes } from '../api';
import { bytesToObjectUrl } from './image';

/** Identifies one PNG file of an imported player pack. */
export interface PlayerThumbFile {
  packId: string;
  path: string;
  hash: string;
}

/** Object-URL cache surface shared by thumbnails and block previews. */
export interface PlayerThumbnailCache {
  get(file: PlayerThumbFile): string | null;
  load(file: PlayerThumbFile): Promise<string | null>;
}

/**
 * Creates an object-URL cache for player pack PNGs. URLs are keyed by pack id,
 * content hash and path, so editing/re-importing a pack never serves a stale
 * image. `limit` bounds how many URLs the cache keeps in memory.
 */
export function createPlayerThumbnailCache(limit = 192): PlayerThumbnailCache {
  const requested = Number.isFinite(limit) ? Math.floor(limit) : 192;
  const maxEntries = Math.max(1, requested);
  const cached = new Map<string, string>();
  const pending = new Map<string, Promise<string | null>>();

  function cacheKey(file: PlayerThumbFile): string {
    return `${file.packId}@${file.hash}:${file.path}`;
  }

  function remember(key: string, url: string): string {
    const existing = cached.get(key);
    if (existing) {
      if (existing !== url) URL.revokeObjectURL(url);
      return existing;
    }
    while (cached.size >= maxEntries) {
      const oldest = cached.keys().next().value;
      if (oldest === undefined) break;
      const oldestUrl = cached.get(oldest);
      cached.delete(oldest);
      if (oldestUrl) URL.revokeObjectURL(oldestUrl);
    }
    cached.set(key, url);
    return url;
  }

  return {
    get(file: PlayerThumbFile): string | null {
      return cached.get(cacheKey(file)) ?? null;
    },

    async load(file: PlayerThumbFile): Promise<string | null> {
      const key = cacheKey(file);
      const existing = cached.get(key);
      if (existing) return existing;
      const inFlight = pending.get(key);
      if (inFlight) return inFlight;

      const request = (async () => {
        try {
          const url = bytesToObjectUrl(toBytes(await api.player.readFile(file.packId, file.path)));
          return remember(key, url);
        } catch {
          return null;
        }
      })();
      pending.set(key, request);
      try {
        return await request;
      } finally {
        // Failures are not cached, so a later load can retry the read.
        if (pending.get(key) === request) pending.delete(key);
      }
    },
  };
}

/** Shared single-thumbnail cache used by PlayerThumb. */
export const playerThumbnailCache = createPlayerThumbnailCache(192);
