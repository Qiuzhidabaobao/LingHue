import { findNodeAtLocation, parseTree, type Node, type ParseError } from 'jsonc-parser';
import { overlayDirectories, splitOverlayPath } from '@shared/packmeta';
import { javaAsset, type ResourceEdit, type ResourceRenamePreview } from '@shared/resourceTools';
import { hashBytes } from '../utils/hash';
import { walkFiles } from '../utils/fsx';
import type { ProjectStore } from './projectStore';

const encoder = new TextEncoder();

function modelReferences(value: Node | undefined): Node[] {
  if (!value) return [];
  if (value.type === 'array') return (value.children ?? []).flatMap(modelReferences);
  const model = findNodeAtLocation(value, ['model']);
  return model ? [model] : [];
}

function referenceNodes(root: Node, referringKind: string, renamedKind: string): Node[] {
  if (referringKind === 'item-definition' && renamedKind === 'model') {
    const visit = (node: Node): Node[] => node.type === 'property' && node.children?.[0]?.value === 'model'
      && node.children[1]?.type === 'string' ? [node.children[1]] : (node.children ?? []).flatMap(visit);
    return visit(root);
  }
  if (referringKind === 'model') {
    if (renamedKind === 'texture') {
      const textures = findNodeAtLocation(root, ['textures']);
      const elements = findNodeAtLocation(root, ['elements']);
      return [
        ...(textures?.children ?? []).flatMap((property) => property.children?.[1] ? [property.children[1]] : []),
        ...(elements?.children ?? []).flatMap((element) =>
          (findNodeAtLocation(element, ['faces'])?.children ?? []).flatMap((face) => {
            const texture = face.children?.[1] && findNodeAtLocation(face.children[1], ['texture']);
            return texture ? [texture] : [];
          })),
      ];
    }
    const parent = findNodeAtLocation(root, ['parent']);
    const overrides = findNodeAtLocation(root, ['overrides']);
    return [...(parent ? [parent] : []), ...modelReferences(overrides)];
  }
  if (referringKind !== 'blockstate' || renamedKind !== 'model') return [];
  const variants = findNodeAtLocation(root, ['variants']);
  const multipart = findNodeAtLocation(root, ['multipart']);
  return [
    ...(variants?.children ?? []).flatMap((property) => modelReferences(property.children?.[1])),
    ...(multipart?.children ?? []).flatMap((part) => modelReferences(findNodeAtLocation(part, ['apply']))),
  ];
}

export function rewriteJavaReferences(
  text: string,
  referringKind: string,
  renamedKind: string,
  oldId: string,
  newId: string,
): { text: string; count: number } {
  const input = text.replace(/^\uFEFF/, '');
  const bom = input.length === text.length ? '' : '\uFEFF';
  const errors: ParseError[] = [];
  const root = parseTree(input, errors, { allowTrailingComma: true });
  if (!root || errors.length > 0 || root.type !== 'object') throw new Error('JSON 无法解析');
  const matches = referenceNodes(root, referringKind, renamedKind)
    .filter((node) => node.type === 'string' && !String(node.value).startsWith('#'))
    .filter((node) => (node.value.includes(':') ? node.value : 'minecraft:' + node.value) === oldId)
    .sort((left, right) => right.offset - left.offset);
  let updated = input;
  for (const node of matches) {
    const id = node.value.includes(':') || !newId.startsWith('minecraft:') ? newId : newId.slice('minecraft:'.length);
    updated = updated.slice(0, node.offset) + JSON.stringify(id) + updated.slice(node.offset + node.length);
  }
  return { text: bom + updated, count: matches.length };
}

async function scanReferences(store: ProjectStore, files: string[], directories: string[], selected: NonNullable<ReturnType<typeof javaAsset>>, newId: string) {
  const references: ResourceRenamePreview['references'] = [];
  const warnings: string[] = [];
  const changes = new Map<string, { data: Uint8Array; before: string }>();
  for (const path of files) {
    const location = splitOverlayPath(path, directories);
    if (location.overlay && !directories.includes(location.overlay)) continue;
    const kind = javaAsset(path, directories)?.kind
      ?? (/^assets\/[^/]+\/items\/.+\.json$/.test(location.inner) ? 'item-definition' : '');
    if (kind !== 'model' && !(selected.kind === 'model' && (kind === 'blockstate' || kind === 'item-definition'))) continue;
    try {
      const bytes = await store.readFile(path);
      const rewrite = rewriteJavaReferences(Buffer.from(bytes).toString('utf8'), kind, selected.kind, selected.id, newId);
      if (!rewrite.count) continue;
      references.push({ path, count: rewrite.count });
      if (newId !== selected.id) changes.set(path, { data: encoder.encode(rewrite.text), before: hashBytes(bytes) });
    } catch {
      warnings.push('无法检查引用：' + path);
    }
  }
  return { references, warnings, changes };
}

export async function findResourceReferences(store: ProjectStore, path: string) {
  const directories = overlayDirectories(store.packMeta);
  const selected = javaAsset(path, directories);
  if (store.workMode !== 'java' || !selected || selected.kind === 'blockstate' || !store.getFileEntry(path)) {
    throw new Error('请选择项目中的 Java 贴图或模型');
  }
  const { references, warnings } = await scanReferences(store, await walkFiles(store.root), directories, selected, selected.id);
  return { references, warnings };
}

export async function planResourceRename(
  store: ProjectStore,
  from: string,
  newName: string,
): Promise<{ preview: ResourceRenamePreview; edits: ResourceEdit[] }> {
  if (store.workMode !== 'java') throw new Error('联动重命名适用于 Java 材质包');
  const directories = overlayDirectories(store.packMeta);
  const selected = javaAsset(from, directories);
  if (!selected || (selected.kind !== 'texture' && selected.kind !== 'model') || !store.getFileEntry(from)) {
    throw new Error('请选择 Java 贴图或模型');
  }
  const namespace = selected.id.split(':')[0];
  const [targetNamespace, name] = newName.includes(':') ? newName.split(':') : [namespace, newName];
  const token = /^[a-z0-9_.-]+$/;
  const parts = name.replace(/^\.\//, '').split('/');
  if (!token.test(targetNamespace) || targetNamespace.endsWith('.') || newName.split(':').length > 2
    || parts.some((part) => !token.test(part) || part === '.' || part === '..' || part.endsWith('.'))) {
    throw new Error('请填写有效的小写资源名或子目录路径。');
  }
  const targetAsset = newName.includes(':') || name.includes('/') ? parts.join('/')
    : selected.asset.slice(0, selected.asset.lastIndexOf('/') + 1) + name;
  const destinationFor = (source: string): string => {
    const directory = javaAsset(source, directories)?.overlay;
    const layer = directory ? directory + '/' : '';
    const folder = selected.kind === 'texture' ? 'textures' : 'models';
    return `${layer}assets/${targetNamespace}/${folder}/${targetAsset}.${selected.extension}`;
  };
  const to = destinationFor(from);
  if (from === to) throw new Error('新文件名与原文件相同');
  const newId = javaAsset(to, directories)!.id;
  const files = await walkFiles(store.root);
  const paths = new Set(files);
  const names = new Set(files.map((file) => file.toLowerCase()));
  const moves = new Map<string, string>();
  for (const file of files) {
    const asset = javaAsset(file, directories);
    if (asset?.kind !== selected.kind || asset.id !== selected.id) continue;
    const destination = destinationFor(file);
    moves.set(file, destination);
    if (selected.kind === 'texture') {
      if (paths.has(file + '.mcmeta')) moves.set(file + '.mcmeta', destination + '.mcmeta');
      for (const suffix of ['_n.png', '_s.png', '_height.png', '_normal.png', '_parallax.png']) {
        const companion = file.slice(0, -4) + suffix;
        if (paths.has(companion)) moves.set(companion, destination.slice(0, -4) + suffix);
      }
    }
  }
  const { references, warnings, changes: changed } = await scanReferences(store, files, directories, selected, newId);
  for (const destination of moves.values()) {
    if (names.has(destination.toLowerCase())) warnings.push('目标已存在：' + destination);
  }

  const edits: ResourceEdit[] = [];
  const removals: ResourceEdit[] = [];
  for (const [source, destination] of moves) {
    const change = changed.get(source);
    const data = change?.data ?? await store.readFile(source);
    edits.push({ path: destination, data, expectedHash: null });
    removals.push({ path: source, data: null, expectedHash: change?.before ?? hashBytes(data) });
    changed.delete(source);
  }
  for (const [path, change] of changed) edits.push({ path, data: change.data, expectedHash: change.before });
  edits.push(...removals);
  const revision = hashBytes(encoder.encode(JSON.stringify(edits.map((edit) => [
    edit.path,
    edit.expectedHash,
    edit.data && hashBytes(edit.data),
  ]))));
  return { preview: { revision, to, moves: [...moves].map(([from, to]) => ({ from, to })), references, warnings }, edits };
}
