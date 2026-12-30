import { parseTree, type Node } from 'jsonc-parser';
import { overlayDirectories, splitOverlayPath } from '@shared/packmeta';
import { javaAsset } from '@shared/resourceTools';
import { parseJsonText } from '@shared/jsonText';
import { strFromU8 } from 'fflate';
import { langTextToJson } from './langFile';
import { readReferenceFile } from './referenceService';
import type { ProjectStore } from './projectStore';
import { localChineseNames } from './localChineseNames';
import { entityTextureLabel, itemVariantLabel } from '@shared/atlasNames';

const LANGUAGE = /(?:^|\/)(?:lang|texts)\/(zh_cn|en_us)\.(?:json|lang)$/i;
const PART_SUFFIX = /(?:_(?:top|bottom|sides?|front|back|end|inner|outer|inventory|open|closed|left|right|upper|lower|on|off|lit|powered|stage|base|frustum|tip|merge|middle|down|up|empty|honey|cast|pulling|occupied|angle|light|north|south|west|east|crafting|still|flow)|_?\d+)$/;
const clean = (value: string): string => value.replace(/§[0-9a-fk-or]/gi, '').replace(/[\r\n\t]+/g, ' ').trim();
const resourceId = (value: string): string => value.includes(':') ? value : 'minecraft:' + value;

function readLanguage(path: string, bytes: Uint8Array): Record<string, unknown> {
  const text = strFromU8(bytes);
  if (/\.lang$/i.test(path)) return langTextToJson(text);
  const value = parseJsonText(text);
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function reportAsset(path: string, overlays: string[]): { namespace: string; type: 'item' | 'block'; id: string } | null {
  const { inner } = splitOverlayPath(path, overlays);
  const java = javaAsset(inner.replace(/\.png\.mcmeta$/i, '.png'), []);
  if (java) {
    const [namespace] = java.id.split(':');
    return { namespace, type: /^items?\//.test(java.asset) ? 'item' : 'block',
      id: java.asset.replace(/^(?:blocks?|items?)\//, '') };
  }
  const item = /^assets\/([^/]+)\/items\/(.+)\.json$/.exec(inner);
  if (item) return { namespace: item[1], type: 'item', id: item[2] };
  const bedrock = /^textures\/(blocks|items)\/(.+)\.png$/.exec(inner);
  if (bedrock) return { namespace: 'minecraft', type: bedrock[1] === 'items' ? 'item' : 'block', id: bedrock[2] };
  return null;
}

function keys(namespace: string, type: 'item' | 'block', id: string): string[] {
  const name = id.replace(/\//g, '.');
  return [`${type}.${namespace}.${name}`, `${type === 'block' ? 'tile' : 'item'}.${namespace}:${id}.name`,
    ...(namespace === 'minecraft' ? [`${type === 'block' ? 'tile' : 'item'}.${id}.name`] : [])];
}

function stringProperties(root: Node, name: string): string[] {
  if (root.type === 'property' && root.children?.[0]?.value === name && root.children[1]?.type === 'string') {
    return [root.children[1].value];
  }
  return (root.children ?? []).flatMap((node) => stringProperties(node, name));
}

export async function resolveChangeReportNames(store: ProjectStore, changed: readonly string[]): Promise<Map<string, string>> {
  const overlays = overlayDirectories(store.packMeta);
  const files = store.listFiles();
  const reference = (await store.loadReferenceManifest())?.files ?? [];
  const zh = await localChineseNames([store.root]);
  const en = new Map<string, string>();
  const localized = new Map<string, Map<string, string>>();
  for (const [entries, original] of [[reference, true], [files, false]] as const) {
    for (const { path } of entries) {
      const locale = LANGUAGE.exec(path)?.[1]?.toLowerCase();
      if (!locale) continue;
      const overlay = original ? null : splitOverlayPath(path, overlays).overlay;
      const group = overlay ? overlay + ':' + locale : '';
      const target = group ? localized.get(group) ?? new Map<string, string>() : locale === 'zh_cn' ? zh : en;
      if (group) localized.set(group, target);
      try {
        const bytes = await (original ? readReferenceFile(store, path) : store.readFile(path));
        for (const [key, value] of Object.entries(readLanguage(path, bytes))) {
          if (typeof value === 'string' && clean(value)) target.set(key, clean(value));
        }
      } catch { /* A malformed language file does not prevent export. */ }
    }
  }

  const modelToNames = new Map<string, Set<string>>();
  const textureToModels = new Map<string, Set<string>>();
  const parentToModels = new Map<string, Set<string>>();
  const record = (map: Map<string, Set<string>>, key: string, value: string): void => {
    const values = map.get(key) ?? new Set<string>();
    values.add(value);
    map.set(key, values);
  };
  if (store.workMode === 'java' && changed.some((path) => reportAsset(path, overlays))) {
    for (const { path } of files) {
      const asset = javaAsset(path, overlays);
      const identity = reportAsset(path, overlays);
      if (!identity || asset?.kind === 'texture') continue;
      try {
        const text = strFromU8(await store.readFile(path)).replace(/^\uFEFF/, '');
        const root = parseTree(text);
        if (!root) continue;
        if (asset?.kind === 'model') {
          const map = root.children?.find((property) => property.children?.[0]?.value === 'textures')?.children?.[1];
          for (const prop of map?.children ?? []) {
            const value = prop.children?.[1]?.value;
            if (typeof value === 'string' && !value.startsWith('#')) record(textureToModels, resourceId(value), asset.id);
          }
          const parent = root.children?.find((property) => property.children?.[0]?.value === 'parent')?.children?.[1]?.value;
          if (typeof parent === 'string') record(parentToModels, resourceId(parent), asset.id);
        } else {
          for (const model of stringProperties(root, 'model')) {
            for (const key of keys(identity.namespace, identity.type, identity.id)) record(modelToNames, resourceId(model), key);
          }
        }
      } catch { /* The resource can still be identified by its conventional ID. */ }
    }
  }

  const names = new Map<string, string>();
  for (const path of changed) {
    const entity = entityTextureLabel(path, zh);
    if (entity) {
      names.set(path, entity);
      continue;
    }
    const identity = reportAsset(path, overlays);
    const overlay = splitOverlayPath(path, overlays).overlay;
    const maps = [overlay ? localized.get(overlay + ':zh_cn') : undefined, zh,
      overlay ? localized.get(overlay + ':en_us') : undefined, en];
    const leaf = path.split('/').at(-1) ?? path;
    const readable = (value: string): string => value.replace(/^.*\//, '').replace(/[_-]+/g, ' ')
      .replace(/\b[a-z]/g, (char) => char.toUpperCase());
    if (!identity) {
      const lang = LANGUAGE.exec(path)?.[1]?.toLowerCase();
      names.set(path, lang === 'zh_cn' ? '简体中文语言文件' : lang === 'en_us' ? '英语（美国）语言文件'
        : leaf === 'pack.png' || leaf === 'pack_icon.png' ? '资源包图标' : readable(leaf.replace(/\.[^.]+$/, '')));
      continue;
    }
    const { namespace, type, id } = identity;
    const direct = keys(namespace, type, id);
    if (namespace === 'minecraft' && type === 'item' && !maps.slice(0, 2).some(map => map?.has(direct[0]))) {
      const variant = itemVariantLabel(id, zh);
      if (variant) { names.set(path, variant); continue; }
    }
    const asset = javaAsset(path.replace(/\.png\.mcmeta$/i, '.png'), overlays);
    const models = [...(asset?.kind === 'texture' ? textureToModels.get(asset.id) ?? [] : asset?.kind === 'model' ? [asset.id] : [])];
    const visited = new Set<string>();
    const linked = new Set<string>();
    for (const model of models) {
      if (visited.has(model)) continue;
      visited.add(model);
      for (const key of modelToNames.get(model) ?? []) linked.add(key);
      for (const child of parentToModels.get(model) ?? []) if (!visited.has(child)) models.push(child);
    }
    const inferred = new Set<string>();
    const base = id.split('/').at(-1)!;
    if (base !== id) for (const key of keys(namespace, type, base)) inferred.add(key);
    inferred.add((type === 'block' ? 'item' : 'block') + '.' + namespace + '.' + base);
    if (base.endsWith('_wall_banner')) inferred.add('block.' + namespace + '.' + base.replace('_wall_banner', '_banner'));
    if (base === 'grass_path') inferred.add('block.' + namespace + '.dirt_path');
    let shorter = id.replace(PART_SUFFIX, '');
    if (base !== id) {
      const stripped = base.replace(PART_SUFFIX, '');
      if (stripped !== base) inferred.add(type + '.' + namespace + '.' + stripped);
    }
    while (shorter !== id) {
      for (const key of keys(namespace, type, shorter)) inferred.add(key);
      const next = shorter.replace(PART_SUFFIX, '');
      if (next === shorter) break;
      shorter = next;
    }
    let found: string[] = [];
    for (const map of maps) {
      if (!map) continue;
      for (const candidates of [direct, inferred, linked]) {
        found = [...new Set([...candidates].flatMap((key) => map.get(key) ?? []))];
        if (found.length) break;
      }
      if (found.length) break;
    }
    names.set(path, found.length ? found.join('、') : `${readable(id)}（未找到游戏译名）`);
  }
  return names;
}
