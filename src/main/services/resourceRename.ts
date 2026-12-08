import { findNodeAtLocation, parseTree, type Node, type ParseError } from 'jsonc-parser';
import { overlayDirectories } from '@shared/packmeta';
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
  if (referringKind === 'model') {
    if (renamedKind === 'texture') {
      const textures = findNodeAtLocation(root, ['textures']);
      return (textures?.children ?? []).flatMap((property) => property.children?.[1] ? [property.children[1]] : []);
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
    const id = node.value.includes(':') ? newId : newId.slice(newId.indexOf(':') + 1);
    updated = updated.slice(0, node.offset) + JSON.stringify(id) + updated.slice(node.offset + node.length);
  }
  return { text: bom + updated, count: matches.length };
}

export async function planResourceRename(
  store: ProjectStore,
  from: string,
  newName: string,
): Promise<{ preview: ResourceRenamePreview; edits: ResourceEdit[] }> {
  if (store.workMode !== 'java') throw new Error('联动重命名适用于 Java 材质包');
  const directories = overlayDirectories(store.packMeta);
  const selected = javaAsset(from, directories);
  if (!selected || !/^(?:block|blocks)\//.test(selected.asset) ||
      (selected.kind !== 'texture' && selected.kind !== 'model') || !store.getFileEntry(from)) {
    throw new Error('请选择 Java 方块贴图或方块模型');
  }
  if (!/^[a-z0-9_-]+$/.test(newName)) throw new Error('新文件名只能包含小写字母、数字、下划线和连字符');
  const to = from.slice(0, from.lastIndexOf('/') + 1) + newName + '.' + selected.extension;
  if (from === to) throw new Error('新文件名与原文件相同');
  const newId = javaAsset(to, directories)!.id;
  const files = await walkFiles(store.root);
  const paths = new Set(files);
  const names = new Set(files.map((file) => file.toLowerCase()));
  const moves = new Map<string, string>();
  for (const file of files) {
    const asset = javaAsset(file, directories);
    if (asset?.kind !== selected.kind || asset.id !== selected.id) continue;
    const destination = file.slice(0, file.lastIndexOf('/') + 1) + newName + '.' + selected.extension;
    moves.set(file, destination);
    if (selected.kind === 'texture') {
      if (paths.has(file + '.mcmeta')) moves.set(file + '.mcmeta', destination + '.mcmeta');
      for (const suffix of ['_n.png', '_s.png', '_height.png', '_normal.png', '_parallax.png']) {
        const companion = file.slice(0, -4) + suffix;
        if (paths.has(companion)) moves.set(companion, destination.slice(0, -4) + suffix);
      }
    }
  }
  const warnings: string[] = [];
  for (const destination of moves.values()) {
    if (names.has(destination.toLowerCase())) warnings.push('目标已存在：' + destination);
  }

  const references: ResourceRenamePreview['references'] = [];
  const changed = new Map<string, { data: Uint8Array; before: string }>();
  for (const path of files) {
    const asset = javaAsset(path, directories);
    if (!asset || (asset.kind !== 'model' && (asset.kind !== 'blockstate' || selected.kind !== 'model'))) continue;
    const bytes = await store.readFile(path);
    try {
      const rewrite = rewriteJavaReferences(Buffer.from(bytes).toString('utf8'), asset.kind, selected.kind, selected.id, newId);
      if (!rewrite.count) continue;
      references.push({ path, count: rewrite.count });
      changed.set(path, { data: encoder.encode(rewrite.text), before: hashBytes(bytes) });
    } catch {
      warnings.push('无法检查引用：' + path);
    }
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
