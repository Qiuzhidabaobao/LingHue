import { api, toBytes } from '../api';
import { bytesToObjectUrl } from './image';

export function createThumbnailCache(limit = Infinity) {
  const cached = new Map<string, string>();
  const pending = new Map<string, Promise<string | null>>();

  return {
    get(key: string): string | null {
      return cached.get(key) ?? null;
    },
    async load(key: string, path: string, source: 'project' | 'reference'): Promise<string | null> {
      const url = cached.get(key);
      if (url) return url;
      const existing = pending.get(key);
      if (existing) return existing;

      const request = (async () => {
        try {
          const bytes = await (source === 'project' ? api.project.readFile(path) : api.reference.readFile(path));
          const result = bytesToObjectUrl(toBytes(bytes));
          if (cached.size >= limit) {
            const oldest = cached.keys().next().value!;
            URL.revokeObjectURL(cached.get(oldest)!);
            cached.delete(oldest);
          }
          cached.set(key, result);
          return result;
        } catch {
          return null;
        }
      })();
      pending.set(key, request);
      try {
        return await request;
      } finally {
        pending.delete(key);
      }
    },
  };
}
