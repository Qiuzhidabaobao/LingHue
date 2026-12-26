import { buildDrawQueueBoardItems, type DrawQueueBoardItem, type QueueProgressMap } from './drawQueue';
import type { FileEntry } from './types';

export function resourceCategory(path: string): string | undefined {
  const relative = path.toLowerCase().replace(/^assets\/[^/]+\//, '');
  const [folder, kind] = relative.split('/');
  if (!kind || relative.endsWith('.mcmeta')) return;
  if (folder === 'textures') {
    if (!/\.(png|tga|jpe?g)$/.test(relative)) return;
    switch (kind) {
      case 'blocks': case 'block': return '方块';
      case 'items': case 'item': return '物品';
      case 'entity': case 'entities': case 'mob': return '生物与实体';
      case 'gui': case 'ui': return '界面贴图';
      case 'particle': case 'particles': return '粒子';
      default: return '其他贴图';
    }
  }
  switch (folder) {
    case 'models': return '模型';
    case 'blockstates': return '方块状态';
    case 'texts': case 'lang': return '语言';
    case 'sounds': return '音效';
    case 'ui': return '界面文件';
    default: return;
  }
}

export function projectProgress(files: readonly FileEntry[], reference: readonly FileEntry[], marks: QueueProgressMap) {
  const categories = new Map<string, string>();
  for (const source of [files, reference]) {
    for (const {path} of source) {
      const category = resourceCategory(path);
      if (category) categories.set(path, category);
    }
  }
  const items = buildDrawQueueBoardItems([...categories.keys()], files, reference, marks);
  const groups = new Map<string, DrawQueueBoardItem[]>([['全部', items]]);
  for (const item of items) {
    const name = categories.get(item.path)!;
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name)!.push(item);
  }
  return Array.from(groups, ([name, rows]) => {
    let finished = 0, vanilla = 0;
    for (const row of rows) {
      if (row.state === 'finished') finished++;
      if (row.state === 'vanilla') vanilla++;
    }
    const remaining = rows.length - finished - vanilla;
    return {name, rows, finished, vanilla, remaining,
      percent: rows.length ? Math.round(1000 * (finished + vanilla) / rows.length) / 10 : 0};
  });
}
