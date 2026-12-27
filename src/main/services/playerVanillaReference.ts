import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { VanillaSourcePreference } from '@shared/types';
import type { FetchLike } from './bedrockVanillaService';
import { ensureOfficialClientJar, findLocalJavaClientJar } from './minecraftService';
import { readJarReferenceEntries } from './referenceService';

/**
 * Read-only vanilla block reference used by player-mode icons.
 *
 * The creator atlas can fall back to a project's imported vanilla reference.
 * Player-mode packs have no project reference, so their texture-only or
 * parent-less blocks previously had to rely on shape inference. This store
 * reads the same official client-jar assets on demand so player icons resolve
 * the same blockstate/model chains as creator icons, without adding a fake
 * pack/candidate to the player's selection or export.
 */

export interface PlayerVanillaReferenceOptions {
  /** Usually the `defaultJavaVersion` preference. */
  preferredVersion: string;
  /** `vanillaSource` preference (`auto` / `local` / `online`). */
  source: VanillaSourcePreference;
  /** `<userData>/minecraft`, where official client jars are cached. */
  cacheDir: string;
  /** Needed only when a jar has to be downloaded. */
  fetchImpl?: FetchLike;
  /** False for deterministic/offline smoke sessions; cached jars still work. */
  allowNetwork?: boolean;
  env?: NodeJS.ProcessEnv;
}

export interface PlayerVanillaReferenceInfo {
  version: string;
}

interface LoadedPlayerReference {
  version: string;
  files: Map<string, Uint8Array>;
  byLower: Map<string, string>;
}

const NAME_JAR = /^vanilla-(.+)\.jar$/i;

function normalizeReferencePath(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().replace(/\\/g, '/').replace(/^\/+/, '').replace(/^\.\/+/, '');
  return normalized.length > 0 ? normalized : null;
}

function sessionKey(options: PlayerVanillaReferenceOptions): string {
  return JSON.stringify([
    path.resolve(options.cacheDir),
    options.preferredVersion,
    options.source,
    options.allowNetwork !== false,
  ]);
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    return (await fs.stat(filePath)).isFile();
  } catch {
    return false;
  }
}

/**
 * Loads client-jar assets lazily and keeps the loaded maps keyed by the actual
 * jar version. A failed request is not cached, so a later player-workspace
 * retry can pick up a newly available local jar after a download.
 */
export class PlayerVanillaReferenceStore {
  private readonly sessions = new Map<string, Promise<LoadedPlayerReference | null>>();
  private readonly loaded = new Map<string, LoadedPlayerReference>();
  private readonly jarLoads = new Map<string, Promise<LoadedPlayerReference | null>>();

  async info(options: PlayerVanillaReferenceOptions): Promise<PlayerVanillaReferenceInfo | null> {
    const ref = await this.ensure(options);
    return ref ? { version: ref.version } : null;
  }

  /** Reads one canonical asset from the version returned by `info`. */
  read(version: string, filePath: unknown): Uint8Array | null {
    if (typeof version !== 'string' || version.length === 0) return null;
    const ref = this.loaded.get(version);
    if (!ref) return null;
    const normalized = normalizeReferencePath(filePath);
    if (!normalized) return null;
    const direct = ref.files.get(normalized);
    if (direct) return direct;
    const actual = ref.byLower.get(normalized.toLowerCase());
    return actual ? (ref.files.get(actual) ?? null) : null;
  }

  private ensure(options: PlayerVanillaReferenceOptions): Promise<LoadedPlayerReference | null> {
    const key = sessionKey(options);
    const existing = this.sessions.get(key);
    if (existing) return existing;
    const request = this.resolve(options)
      .then((ref) => {
        if (ref) this.loaded.set(ref.version, ref);
        else this.sessions.delete(key);
        return ref;
      })
      .catch(() => {
        this.sessions.delete(key);
        return null;
      });
    this.sessions.set(key, request);
    return request;
  }

  private async resolve(options: PlayerVanillaReferenceOptions): Promise<LoadedPlayerReference | null> {
    const cacheDir = path.resolve(options.cacheDir);
    const preferred = options.preferredVersion.trim();
    const candidates: Array<{ jarPath: string; version: string }> = [];
    const seen = new Set<string>();
    const addCandidate = (jarPath: string, version: string): void => {
      const resolved = path.resolve(jarPath);
      const key = `${resolved}\u0000${version}`;
      if (seen.has(key)) return;
      seen.add(key);
      candidates.push({ jarPath: resolved, version });
    };

    if (preferred) {
      const cached = path.join(cacheDir, `vanilla-${preferred}.jar`);
      if (await fileExists(cached)) addCandidate(cached, preferred);
    }

    // Respect `local`: never download. Auto/online may also have a local jar.
    if (options.source !== 'online') {
      const local = await findLocalJavaClientJar(preferred, options.env);
      if (local) addCandidate(local.jarPath, local.version);
    }

    if (options.allowNetwork !== false && options.source !== 'local' && options.fetchImpl) {
      try {
        const ensured = await ensureOfficialClientJar(
          preferred,
          cacheDir,
          options.fetchImpl,
          undefined,
          undefined,
          undefined,
          { source: options.source, env: options.env },
        );
        addCandidate(ensured.jarPath, ensured.version);
      } catch {
        // Fall through to any previously cached jar; icons stay usable offline.
      }
    }

    // Last resort: another version already cached by an earlier download. Block
    // silhouettes are version-tolerant, and this keeps offline players ahead of
    // the old shape inference.
    try {
      const entries = await fs.readdir(cacheDir, { withFileTypes: true });
      const jars: Array<{ jarPath: string; version: string; mtime: number }> = [];
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        const match = NAME_JAR.exec(entry.name);
        if (!match) continue;
        const jarPath = path.join(cacheDir, entry.name);
        try {
          jars.push({ jarPath, version: match[1]!, mtime: (await fs.stat(jarPath)).mtimeMs });
        } catch {
          /* ignore a disappearing cache entry */
        }
      }
      jars.sort((a, b) => b.mtime - a.mtime || b.version.localeCompare(a.version));
      for (const jar of jars) addCandidate(jar.jarPath, jar.version);
    } catch {
      /* cache dir may not exist yet */
    }

    for (const candidate of candidates) {
      const ref = await this.loadJar(candidate.jarPath, candidate.version);
      if (ref) return ref;
    }
    return null;
  }

  private loadJar(jarPath: string, version: string): Promise<LoadedPlayerReference | null> {
    const key = `${path.resolve(jarPath)}\u0000${version}`;
    const existing = this.jarLoads.get(key);
    if (existing) return existing;
    const request = (async () => {
      try {
        const files = await readJarReferenceEntries(jarPath);
        const byLower = new Map<string, string>();
        for (const filePath of files.keys()) byLower.set(filePath.toLowerCase(), filePath);
        return { version, files, byLower } satisfies LoadedPlayerReference;
      } catch {
        // A damaged/incomplete jar must not prevent trying the next candidate.
        this.jarLoads.delete(key);
        return null;
      }
    })();
    this.jarLoads.set(key, request);
    return request;
  }
}

let sharedStore: PlayerVanillaReferenceStore | null = null;

export function getPlayerVanillaReferenceStore(): PlayerVanillaReferenceStore {
  return (sharedStore ??= new PlayerVanillaReferenceStore());
}
