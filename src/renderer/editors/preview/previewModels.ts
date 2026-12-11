import type { FileEntry, ProjectSessionInfo } from '@shared/types';
import { overlayDirectories } from '@shared/packmeta';
import { javaAsset, traceJavaAsset } from '@shared/resourceTools';
import { parseBlockstateText, parseModelText, type BlockstateFile, type FlatModel } from '@shared/model/modelFormat';
import { listEditablePreviewModels, findPreviewModels, flattenPreviewModels, type EditablePreviewModel } from './previewModelChoices';
import { api, toBytes } from '../../api';

export interface PreviewAssetIndex {
  models: Map<string, FlatModel>;
  states: Map<string, BlockstateFile>;
  paths: Map<string, string>;
}

async function readJsonAssets<T>(
  paths: Map<string, FileEntry>,
  start: (path: string) => boolean,
  read: (file: FileEntry) => Promise<Uint8Array>,
  parse: (text: string) => T,
): Promise<Map<string, T>> {
  const result = new Map<string, T>();
  const queue = [...paths].filter(([canonical]) => start(canonical));
  const decoder = new TextDecoder();
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(16, queue.length) }, async () => {
    while (next < queue.length) {
      const [canonical, file] = queue[next++];
      try {
        result.set(canonical, parse(decoder.decode(await read(file))));
      } catch {
        // A malformed or missing resource should not hide other matching models.
      }
    }
  }));
  return result;
}

interface CachedPreviewIndex {
  key: string;
  index: PreviewAssetIndex;
}

let lastIndex: { key: string; result: Promise<PreviewAssetIndex> } | undefined;

export function previewIndexScope(info: ProjectSessionInfo, texturePath: string): string {
  const overlay = javaAsset(texturePath, overlayDirectories(info.packMeta))?.overlay ?? '';
  return JSON.stringify([info.filePath, info.workMode, overlay]);
}

function openPreviewCache(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('LingHue-preview-models', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('indexes');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function readPreviewCache(scope: string): Promise<CachedPreviewIndex | undefined> {
  let db: IDBDatabase | undefined;
  try {
    db = await openPreviewCache();
    const request = db.transaction('indexes', 'readonly').objectStore('indexes').get(scope);
    return await new Promise<CachedPreviewIndex | undefined>((resolve, reject) => {
      request.onsuccess = () => {
        const entry = request.result as CachedPreviewIndex | undefined;
        resolve(entry && typeof entry.key === 'string' && entry.index?.models instanceof Map
          && entry.index.states instanceof Map && entry.index.paths instanceof Map ? entry : undefined);
      };
      request.onerror = () => reject(request.error);
    });
  } catch {
    return undefined;
  } finally {
    db?.close();
  }
}

export async function writePreviewCache(scope: string, entry: CachedPreviewIndex): Promise<void> {
  let db: IDBDatabase | undefined;
  try {
    db = await openPreviewCache();
    const transaction = db.transaction('indexes', 'readwrite');
    await new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
      transaction.objectStore('indexes').put(entry, scope);
    });
  } catch {
    // The in-memory preview still works if persistent storage is unavailable.
  } finally {
    db?.close();
  }
}

export function previewAssetKey(info: ProjectSessionInfo): string {
  return JSON.stringify([
    info.filePath, info.packFormat, info.packMeta.overlays, info.reference?.sourcePath, info.reference?.importedAt, info.reference?.fileCount, info.reference?.readable,
    info.files.filter((file) => /\/(models|blockstates)\/.+\.json$/i.test(file.path)).map(({ path, hash }) => [path, hash]),
    info.files.filter((file) => /\/textures\/.+\.png$/i.test(file.path)).map(({ path }) => path),
  ]);
}

export function loadPreviewAssetIndex(info: ProjectSessionInfo, key: string, texturePath: string): Promise<PreviewAssetIndex> {
  const overlays = overlayDirectories(info.packMeta);
  const selectedOverlay = javaAsset(texturePath, overlays)?.overlay;
  key += '\n' + (selectedOverlay ?? '');
  if (lastIndex?.key === key) return lastIndex.result;
  const result = (async () => {
    const referenceFiles = info.reference?.readable ? await api.reference.listFiles() : [];
    const projectFiles = new Map(info.files.map((file) => [file.path, file]));
    const existing = new Set(projectFiles.keys());
    const project = new Map<string, FileEntry>();
    for (const file of info.files) {
      const asset = javaAsset(file.path, overlays);
      if (!asset || project.has(asset.inner)) continue;
      const localOverlay = selectedOverlay && projectFiles.get(selectedOverlay + '/' + asset.inner);
      const effective = traceJavaAsset(info.packMeta, existing, asset.inner, [info.packFormat, 0]).effective;
      const chosen = localOverlay || (effective ? projectFiles.get(effective) : undefined);
      if (chosen) project.set(asset.inner, chosen);
    }
    const active = new Map(referenceFiles.filter((file) => javaAsset(file.path)).map((file) => [file.path, file]));
    const referenceEntries = new Set(active.values());
    for (const [canonical, file] of project) active.set(canonical, file);
    const read = async (file: FileEntry): Promise<Uint8Array> => toBytes(
      await (referenceEntries.has(file) ? api.reference.readFile(file.path) : api.project.readFile(file.path)),
    );
    const [models, states] = await Promise.all([
      readJsonAssets(active, (file) => file.includes('/models/'), read, parseModelText),
      readJsonAssets(active, (file) => file.includes('/blockstates/'), read, parseBlockstateText),
    ]);
    return { models: flattenPreviewModels(models), states, paths: new Map([...project].map(([path, asset]) => [path, asset.path])) };
  })();
  lastIndex = { key, result };
  void result.catch(() => {
    if (lastIndex?.result === result) lastIndex = undefined;
  });
  return result;
}

export async function resolveEditableTextureModels(info: ProjectSessionInfo, texturePath: string, preferredId?: string): Promise<EditablePreviewModel[]> {
  if (info.workMode !== 'java') return [];
  const asset = javaAsset(texturePath, overlayDirectories(info.packMeta));
  if (asset?.kind !== 'texture') return [];
  const scope = previewIndexScope(info, texturePath);
  const key = previewAssetKey(info);
  const cached = await readPreviewCache(scope);
  const index = cached?.key === key ? cached.index : await loadPreviewAssetIndex(info, key, texturePath);
  if (cached?.key !== key) void writePreviewCache(scope, { key, index });
  return listEditablePreviewModels(findPreviewModels(index, asset.inner), index.paths, asset.inner, preferredId);
}
