import type { FileEntry, ProjectSessionInfo } from '@shared/types';
import { overlayDirectories } from '@shared/packmeta';
import { javaAsset, traceJavaAsset } from '@shared/resourceTools';
import { parseBlockstateText, parseModelText, type BlockstateFile, type JavaModel } from '@shared/model/modelFormat';
import { listEditablePreviewModels, findPreviewModels, flattenPreviewModels, type EditablePreviewModel, type PreviewAssetIndex } from './previewModelChoices';
import { api, toBytes } from '../../api';

export type { PreviewAssetIndex } from './previewModelChoices';

type Parsed<T> = Map<string,{signature:string;value:T}>;
let parsedCache: {project:string; models:Parsed<JavaModel>; states:Parsed<BlockstateFile>} | undefined;

async function readJsonAssets<T>(
  paths: Map<string, FileEntry>,
  start: (path: string) => boolean,
  read: (file: FileEntry) => Promise<Uint8Array>,
  parse: (text: string) => T,
  concurrency: number,
  signatures: Map<FileEntry,string>,
  cache: Parsed<T>,
): Promise<Map<string, T>> {
  const result = new Map<string, T>();
  const queue: [string,FileEntry][] = [];
  for (const [canonical,file] of paths) {
    if (!start(canonical)) continue;
    const cached=cache.get(canonical);
    if (cached && file.hash && cached.signature===signatures.get(file)) result.set(canonical,cached.value);
    else queue.push([canonical,file]);
  }
  for (const canonical of cache.keys()) if (!paths.has(canonical)) cache.delete(canonical);
  const decoder = new TextDecoder();
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
    while (next < queue.length) {
      const [canonical, file] = queue[next++];
      // Let input and paints run between batches, even when the bridge resolves from memory.
      if (next > concurrency && next % 32 < concurrency) await new Promise(resolve => setTimeout(resolve, 0));
      try {
        const value = parse(decoder.decode(await read(file)));
        result.set(canonical,value);
        cache.set(canonical,{signature:signatures.get(file)!,value});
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

let memoryCache: { scope: string; entry: CachedPreviewIndex } | undefined;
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
  if (memoryCache?.scope === scope) return memoryCache.entry;
  let db: IDBDatabase | undefined;
  try {
    db = await openPreviewCache();
    const request = db.transaction('indexes', 'readonly').objectStore('indexes').get(scope);
    return await new Promise<CachedPreviewIndex | undefined>((resolve, reject) => {
      request.onsuccess = () => {
        const entry = request.result as CachedPreviewIndex | undefined;
        if (!entry || typeof entry.key !== 'string' || !(entry.index?.models instanceof Map)
          || !(entry.index.states instanceof Map) || !(entry.index.paths instanceof Map)
          || !(entry.index.assets instanceof Set)) { resolve(undefined); return; }
        memoryCache = { scope, entry };
        resolve(entry);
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
  memoryCache = { scope, entry };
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
    3, info.filePath, info.packFormat, info.packMeta.overlays, info.reference?.sourcePath, info.reference?.importedAt, info.reference?.fileCount, info.reference?.readable,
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
    const referenceFiles = info.reference?.readable ? await api.reference.listFiles().catch(()=>[]) : [];
    const projectId=JSON.stringify([info.filePath,info.reference?.sourcePath,info.reference?.importedAt]);
    if (parsedCache?.project!==projectId) parsedCache={project:projectId,models:new Map(),states:new Map()};
    const projectFiles = new Map(info.files.map((file) => [file.path, file]));
    const existing = new Set(projectFiles.keys());
    const project = new Map<string, FileEntry>();
    for (const file of info.files) {
      const asset = javaAsset(file.path, overlays);
      if (!asset || project.has(asset.inner)) continue;
      const localOverlay = selectedOverlay && projectFiles.get(selectedOverlay + '/' + asset.inner);
      const effective = overlays.length ? traceJavaAsset(info.packMeta, existing, asset.inner, [info.packFormat, 0]).effective : asset.inner;
      const chosen = localOverlay || (effective ? projectFiles.get(effective) : undefined);
      if (chosen) project.set(asset.inner, chosen);
    }
    const active = new Map(referenceFiles.filter((file) => javaAsset(file.path)).map((file) => [file.path, file]));
    const referenceEntries = new Set(active.values());
    for (const [canonical, file] of project) active.set(canonical, file);
    const read = async (file: FileEntry): Promise<Uint8Array> => toBytes(
      await (referenceEntries.has(file) ? api.reference.readFile(file.path) : api.project.readFile(file.path)),
    );
    // Keep parsed inputs across small edits. A changed parent still re-flattens its children below.
    const signatures=new Map<FileEntry,string>();
    for (const file of active.values()) if (file.path.endsWith('.json')) {
      signatures.set(file,JSON.stringify([referenceEntries.has(file),file.path,file.hash]));
    }
    const [models, states] = await Promise.all([
      readJsonAssets(active, file=>/^assets\/[^/]+\/models\//.test(file), read, parseModelText, 4, signatures, parsedCache.models),
      readJsonAssets(active, file=>/^assets\/[^/]+\/blockstates\//.test(file), read, parseBlockstateText, 2, signatures, parsedCache.states),
    ]);
    return { models: flattenPreviewModels(models), states, assets: new Set([...active.keys()].filter(path => path.endsWith('.png'))), paths: new Map([...project].map(([path, asset]) => [path, asset.path])) };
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
