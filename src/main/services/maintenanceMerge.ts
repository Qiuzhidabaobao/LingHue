import path from 'node:path';
import { mergeWarnings, resourceKind, type MaintenanceRequest, type MaintenanceResult, type MergePlan, type MergeRow } from '@shared/maintenance';
import { parseJsonText } from '@shared/jsonText';
import { frameCountForSprite, parseAnimationMeta } from '@shared/animation';
import type { Edition, FileEntry } from '@shared/types';
import { hashBytes } from '../utils/hash';
import { MAX_ARCHIVE_BYTES } from '../utils/zip';
import { applyMaintenanceBatches, checkRevision, revision, type MaintenanceBatch } from './maintenanceBackup';
import { readMaintenancePack, type PackFiles } from './maintenanceSource';
import { readPngSize } from './pngInfo';
import type { ProjectStore } from './projectStore';

function describeReferences(file: string, pack: PackFiles, known: Set<string>, edition: Edition) {
  const dependencies = new Set<string>();
  const warnings: string[] = [];
  const add = (name: string) => {
    if (known.has(name)) dependencies.add(name);
    else warnings.push('未在项目或合并包中找到 ' + name + '，请核对原版资源');
  };
  const ref = (value: unknown, folder: 'textures' | 'models') => {
    if (typeof value !== 'string' || !value || value.startsWith('#')) return;
    const [ns, id] = value.includes(':') ? value.split(':') : ['minecraft', value];
    if (id.startsWith('builtin/')) return;
    add('assets/' + ns + '/' + folder + '/' + id + (folder === 'textures' ? '.png' : '.json'));
  };
  function findModels(node: unknown) {
    if (!node || typeof node !== 'object') return;
    for (const [key, value] of Object.entries(node)) {
      if (key === 'model' && typeof value === 'string') ref(value, 'models');
      else findModels(value);
    }
  }
  const json = () => parseJsonText(Buffer.from(pack.get(file)!).toString('utf8')) as Record<string, unknown>;
  try {
    if (edition === 'java' && resourceKind(file) === 'model') {
      const obj = json();
      ref(obj.parent, 'models');
      for (const value of Object.values(obj.textures ?? {})) ref(value, 'textures');
      findModels(obj);
    } else if (/\.png\.mcmeta$/i.test(file)) {
      const source = file.slice(0, -7);
      add(source);
      const meta = parseAnimationMeta(json());
      const bytes = pack.get(source);
      const size = bytes && readPngSize(bytes);
      if (meta && size) {
        const frames = frameCountForSprite(size.width, size.height, meta);
        if (size.height % (meta.frameHeight ?? size.width) !== 0 ||
          meta.frames.some(f => !Number.isInteger(f) || f < 0 || f >= frames)) warnings.push('动画帧与对应贴图尺寸不匹配');
      }
    } else if (/\.png$/i.test(file) && known.has(file + '.mcmeta')) {
      add(file + '.mcmeta');
      if (!pack.has(file + '.mcmeta')) warnings.push('本包没有同名动画配置，请确认是否沿用其他来源');
    } else if (file === 'textures/flipbook_textures.json') {
      const definitions: unknown = json();
      if (Array.isArray(definitions)) for (const entry of definitions) {
        if (typeof entry?.flipbook_texture === 'string') add(entry.flipbook_texture.replace(/\.png$/, '') + '.png');
      }
    }
  } catch { warnings.push('文件无法解析，请检查模型引用或动画配置'); }
  return { dependencies: [...dependencies], warnings };
}

export function planMerge(packs: PackFiles[], project: FileEntry[], edition: Edition, skipped: number[] = []): MergePlan {
  const current = new Map(project.map(f => [f.path, f.hash]));
  const all = new Map(project.map(f => [f.path.toLowerCase(), f.path]));
  const names = new Set<string>();
  for (const pack of packs) for (const file of pack.keys()) {
    const matching = all.get(file.toLowerCase());
    if (matching && matching !== file) throw Error('请先统一文件名大小写 ' + matching + ' / ' + file);
    all.set(file.toLowerCase(), file);
    names.add(file);
  }
  const known = new Set(all.values());
  const rows: MergeRow[] = [];
  for (const file of names) {
    const existing = current.get(file) ?? null;
    const candidates: MergeRow['candidates'] = [];
    packs.forEach((pack, index) => {
      const bytes = pack.get(file);
      if (!bytes) return;
      candidates.push({ index, hash: hashBytes(bytes), size: bytes.length, ...describeReferences(file, pack, known, edition) });
    });
    const hashes = new Set(candidates.map(c => c.hash));
    if (existing) hashes.add(existing);
    const status = hashes.size > 1 ? 'conflict' : existing ? 'same' : 'added';
    rows.push({ path: file, current: existing, candidates, status });
  }
  const order = { conflict: 0, added: 1, same: 2 };
  rows.sort((a, b) => order[a.status] - order[b.status] || a.path.localeCompare(b.path));
  return { rows, skipped, revision: revision(rows) };
}

type MergeRequest = Extract<MaintenanceRequest, { type: 'scanMerge' | 'merge' }>;
export async function maintainMerge(store: ProjectStore, request: MergeRequest): Promise<MergePlan | MaintenanceResult> {
  if (request.sources.length < 1 || request.sources.length > 12) throw Error('请添加 1–12 个同版本类型的来源包。');
  const packs: PackFiles[] = [];
  const skipped: number[] = [];
  let total = 0;
  for (const source of request.sources) {
    if (!path.relative(store.root, source.file)) throw Error('不能将当前项目作为自己的合并来源。');
    const pack = await readMaintenancePack(source.file, store.workMode);
    total += pack.total;
    if (total > MAX_ARCHIVE_BYTES) throw Error('来源资源合计超过 500 MB，请分批处理。');
    packs.push(pack.contents);
    skipped.push(pack.skipped);
  }
  const plan = planMerge(packs, await store.scanSnapshotFiles(), store.workMode, skipped);
  if (request.type === 'scanMerge') return plan;
  checkRevision(request.revision, plan.revision);
  const selected = new Map(request.choices.map(c => [c.path, c.index]));
  if (!selected.size || selected.size !== request.choices.length) throw Error('请选择每个文件的唯一来源。');
  const warnings = mergeWarnings(plan, selected);
  const batch: MaintenanceBatch = { store, edits: [], label: '多包合并', details: [] };
  const used = new Set<number>();
  const rows = new Map(plan.rows.map(row => [row.path, row]));
  for (const [file, index] of selected) {
    const item = rows.get(file);
    const bytes = packs[index]?.get(file);
    const candidate = item?.candidates.find(c => c.index === index);
    if (!item || !bytes || !candidate) throw Error('找不到所选文件，请重新扫描 ' + file);
    if (item.current === candidate.hash) continue;
    used.add(index);
    batch.edits.push({ path: file, expectedHash: item.current, data: bytes });
    batch.details.push('来源 ' + (index + 1) + ' · ' + file);
  }
  if (!batch.edits.length) throw Error('所选文件与当前项目一致，无需写入。');
  const notes: string[] = [];
  for (const index of used) {
    const source = request.sources[index];
    notes.push('来源 ' + (index + 1) + ' · ' + source.file + ' · 作者 ' + (source.author?.trim() || '未填写') +
      ' · 许可 ' + (source.license?.trim() || '待确认'));
  }
  batch.details.unshift(...notes);
  await applyMaintenanceBatches([batch]);
  return { message: '已合并 ' + batch.edits.length + ' 项。来源和许可已保存在本项目维护记录中。',
    warnings: [...warnings].map(([p, msg]) => p + ' · ' + msg.join('、')) };
}
