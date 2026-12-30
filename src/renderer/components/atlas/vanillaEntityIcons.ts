// Shared resolution and cache layer for official vanilla mob-model icons.
// The player and creator atlas thumbnails both use the shared entity icon
// engine; this module keeps IPC/download traffic to one fetch per official
// model stem per session and wraps the pack/project source for the engine.

import { api } from '../../api';
import { bakeJavaLayers, companionSheet, type LayerMesh, javaLayerIds } from './javaModelLayers';
import { specialPreviewGeometry, specialPreviewKind } from './specialEntityPreview';
import { vanillaEntityModelCandidates, vanillaEntityModelTextureSize } from '@shared/vanillaEntityModels';
import { vanillaPose } from './vanillaPose';
import {
  renderEntityModelIcon,
  type EntityIconSource,
  type EntityIconSpec,
} from './entityModelIcons';
import {
  vanillaEntityIconCacheKey,
  vanillaEntityModelPath,
  type VanillaEntityIconScope,
} from './vanillaEntityIconKeys';

/** A resolved official Bedrock entity geometry document. */
export interface VanillaEntityModel {
  /** Official model file stem, e.g. `pig`. */
  name: string;
  /** Official bedrock-samples version the geometry came from. */
  version: string;
  /** Geometry JSON text passed to the entity engine. */
  text: string;
}

/**
 * Successful models are cached for the session. Failed fetches are shared for
 * this short window so a burst of cards does not repeat a failing request, but
 * a later mount can retry instead of being stuck with the failure forever.
 */
const FAILURE_TTL_MS = 10_000;

const resolvedModels = new Map<string, VanillaEntityModel>();
const failedAt = new Map<string, number>();
const pendingModels = new Map<string, Promise<VanillaEntityModel | null>>();

async function fetchVanillaEntityModel(name: string): Promise<VanillaEntityModel | null> {
  const preview = specialPreviewGeometry(name);
  if (preview) return { name, version: 'local-1', text: preview };
  try {
    const result = await api.player.vanillaEntityModel(name);
    if (!result || typeof result.text !== 'string' || result.text.trim().length === 0) return null;
    return {
      name,
      version: typeof result.version === 'string' ? result.version : '',
      text: vanillaPose(name, result.text, name === 'witch' && result.text.includes(':geometry.villager')
        ? (await resolveVanillaEntityModel('villager'))?.text : undefined),
    };
  } catch {
    return null;
  }
}

/** Resolve one official model stem; concurrent callers share one IPC request. */
export function resolveVanillaEntityModel(name: string): Promise<VanillaEntityModel | null> {
  const cached = resolvedModels.get(name);
  if (cached) return Promise.resolve(cached);
  const inFlight = pendingModels.get(name);
  if (inFlight) return inFlight;
  const failed = failedAt.get(name);
  if (failed !== undefined && Date.now() - failed < FAILURE_TTL_MS) return Promise.resolve(null);
  const request = fetchVanillaEntityModel(name)
    .then((model) => {
      if (model) {
        resolvedModels.set(name, model);
        failedAt.delete(name);
      } else {
        failedAt.set(name, Date.now());
      }
      return model;
    })
    .finally(() => {
      pendingModels.delete(name);
    });
  pendingModels.set(name, request);
  return request;
}

/** Tries the mapped official model candidates in order and returns the first hit. */
export async function resolveVanillaEntityModelCandidates(
  candidates: readonly string[],
): Promise<VanillaEntityModel | null> {
  for (const name of candidates) {
    const model = await resolveVanillaEntityModel(name);
    if (model) return model;
  }
  return null;
}

/**
 * Wraps a pack/project source so the engine's read of the virtual model path
 * returns the fetched official geometry; every other text read (CEM parts and
 * other dependencies) and every image read is delegated to the base source.
 */
export function vanillaEntityIconSource(
  source: EntityIconSource,
  modelPath: string,
  modelText: string,
): EntityIconSource {
  return {
    readText: (path) => (path === modelPath ? Promise.resolve(modelText) : source.readText(path)),
    readImage: (path) => source.readImage(path),
  };
}

export interface VanillaEntityIconRenderRequest {
  scope: VanillaEntityIconScope;
  /** Synchronous pack/root/group/file identity used to guard against stale icons. */
  identityKey: string;
  /** Entity spec with the group's files and textures; only modelPath/modelKind are replaced. */
  spec: EntityIconSpec;
  /** Official model names from vanillaEntityIconCandidates, best first. */
  candidates: readonly string[];
}

/**
 * Renders the first available official model with the group's own textures.
 * Resolves to null when no candidate resolves or the engine cannot render it;
 * callers keep their existing flat fallback in that case.
 */
export async function renderVanillaEntityIcon(
  source: EntityIconSource,
  request: VanillaEntityIconRenderRequest,
): Promise<string | null> {
  if (request.candidates.length === 0) return null;
  const paths = request.spec.texturePaths ?? [];
  const primaryId = request.candidates[0];
  const sheet = paths.find(path => specialPreviewKind(path) === primaryId ||
    vanillaEntityModelCandidates([path]).includes(primaryId)) ?? paths[0];
  if (sheet) {
    const baked = await javaEntityMesh(sheet, request.spec.groupId);
    if (baked) {
      const key = vanillaEntityIconCacheKey(request.scope, request.identityKey,
        javaLayerIds(sheet, request.spec.groupId).join('+') + ':' + sheet, 'java-1.21.4');
      const companion = companionSheet(sheet);
      const other = companion && await javaEntityMesh(companion, request.spec.groupId);
      return renderEntityModelIcon(source, { ...request.spec, baked, texturePaths: [sheet],
        companion: other && companion ? {path: companion, mesh: other} : undefined }, key);
    }
  }
  const model = await resolveVanillaEntityModelCandidates(request.candidates.filter(name => !name.startsWith('java:')));
  if (!model) return null;
  const matching = paths.filter(path => specialPreviewKind(path) === model.name ||
    vanillaEntityModelCandidates([path]).includes(model.name));
  const primary = matching[0] ?? paths[0] ?? '';
  const variant = model.name === 'tropical_fish' ? (/tropical_b\.png$/i.test(primary) ? 'tropicalfish_b' : 'tropicalfish_a')
    : model.name === 'sheep' && !/_fur\.png$/i.test(primary) ? 'sheep.sheared'
    : model.name;
  const modelPath = vanillaEntityModelPath(model.name);
  const spec: EntityIconSpec = {
    ...request.spec,
    modelPath,
    modelKind: 'geckolib',
    geometryName: variant,
    texturePaths: matching.length ? matching : paths,
    textureSize: vanillaEntityModelTextureSize(model.name),
  };
  const cacheKey = vanillaEntityIconCacheKey(
    request.scope,
    request.identityKey,
    model.name,
    model.version,
  );
  return renderEntityModelIcon(
    vanillaEntityIconSource(source, modelPath, model.text),
    spec,
    cacheKey,
  );
}

const layerCache = new Map<string,Promise<string | null>>();
export async function javaEntityMesh(path: string, group = ''): Promise<LayerMesh | null> {
  const layers = javaLayerIds(path,group);
  if (!layers.length) return null;
  try {

    const sources: [string,string][] = [];
    for (const id of layers) {
      if (!layerCache.has(id)) {
        const name = 'minecraft:' + id + (id.includes('#') ? '' : '#main');
        const read = api.player.vanillaEntityModel(name).then(result => result?.version === 'java-1.21.4' ? result.text : null);
        layerCache.set(id,read);
      }
      const text = await layerCache.get(id);
      if (!text) return null;
      sources.push([id,text]);
    }
    return bakeJavaLayers(sources);
  } catch { return null; }
}
