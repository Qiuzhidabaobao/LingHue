// Pure helpers for the optional "change report" TXT written next to an export.
//
// The report is compared against the project's latest snapshot manifest (the
// single rolling baseline) and only lists added / modified files. Everything in
// this module is deterministic so the exact text format can be unit tested.

import type { FileEntry } from '../types';
import { versionedPackName } from '../packVersion';

export type ChangeCategory = 'texture' | 'model' | 'blockstate' | 'other';

const TEXTURE_PATH = /^(?:[^/]+\/)?(?:assets\/[^/]+\/)?textures\/.+\.png(?:\.mcmeta)?$/i;
const MODEL_PATH = /^(?:[^/]+\/)?(?:assets\/[^/]+\/)?(?:models|items)\/.+\.json$/i;
const BLOCKSTATE_PATH = /^(?:[^/]+\/)?assets\/[^/]+\/blockstates\/.+\.json$/i;
const INTERNAL_PATH = /^\.linghue\//i;

/** Canonical POSIX project-relative path (backslashes removed, no `./`). */
export function normalizeReportPath(path: string): string {
  return path
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '')
    .replace(/\/{2,}/g, '/');
}

/**
 * `pack.mcmeta` is generated metadata whose hash changes on every version bump;
 * listing it in every report would be noise. Internal `.linghue/` paths are
 * never project assets either.
 */
export function isChangeReportPath(path: string): boolean {
  const normalized = normalizeReportPath(path);
  if (!normalized) return false;
  if (INTERNAL_PATH.test(normalized)) return false;
  return normalized.toLowerCase() !== 'pack.mcmeta';
}

/** Buckets a project path into the TXT report categories. */
export function classifyChangePath(path: string): ChangeCategory {
  const normalized = normalizeReportPath(path);
  if (TEXTURE_PATH.test(normalized)) return 'texture';
  if (MODEL_PATH.test(normalized)) return 'model';
  if (BLOCKSTATE_PATH.test(normalized)) return 'blockstate';
  return 'other';
}

export interface ChangeSet {
  added: string[];
  modified: string[];
}

function uniqueSorted(paths: Iterable<string>): string[] {
  const set = new Set<string>();
  for (const path of paths) {
    const normalized = normalizeReportPath(path);
    if (!normalized || !isChangeReportPath(normalized)) continue;
    set.add(normalized);
  }
  return [...set].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * Compares current project files against the latest snapshot files.
 *
 * - no baseline (project has no snapshot yet) → every project file is `added`,
 *   which is the most useful "this is what the pack ships" starting point;
 * - same path + same hash → unchanged (not listed);
 * - same path + different hash → `modified`;
 * - path only in the baseline → deleted (reports only cover added/modified).
 */
export function compareProjectFiles(
  current: readonly FileEntry[],
  baseline: readonly FileEntry[] | null | undefined,
): ChangeSet {
  const before = new Map<string, string>();
  for (const file of baseline ?? []) {
    before.set(normalizeReportPath(file.path), file.hash);
  }
  const added: string[] = [];
  const modified: string[] = [];
  const seen = new Set<string>();
  for (const file of current) {
    const path = normalizeReportPath(file.path);
    if (!isChangeReportPath(path) || seen.has(path)) continue;
    seen.add(path);
    const previousHash = before.get(path);
    if (previousHash === undefined) added.push(path);
    else if (previousHash !== file.hash) modified.push(path);
  }
  return { added: uniqueSorted(added), modified: uniqueSorted(modified) };
}

function pad(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

/** Local `YYYY-MM-DD HH:mm` timestamp used by the header and the file name. */
export function formatReportTimestamp(value: string | number | Date | null | undefined): string {
  const date = value === null || value === undefined || value === '' ? new Date() : new Date(value);
  const safe = Number.isNaN(date.getTime()) ? new Date() : date;
  return `${safe.getFullYear()}-${pad(safe.getMonth() + 1)}-${pad(safe.getDate())} ${pad(
    safe.getHours(),
  )}:${pad(safe.getMinutes())}`;
}

export interface ChangeReportData {
  projectName: string;
  packVersion: string;
  /** Project `updatedAt` (ISO) or a Date; defaults to now. */
  updatedAt?: string | number | Date | null;
  added?: readonly string[];
  modified?: readonly string[];
  displayNames?: ReadonlyMap<string, string>;
}

function nameLines(paths: readonly string[], displayNames?: ReadonlyMap<string, string>): string[] {
  return [...new Set(paths.map((path) => displayNames?.get(path) ?? path))].map((name) => `- ${name}`);
}

function buildKindBlock(title: '新增' | '修改', paths: readonly string[], displayNames?: ReadonlyMap<string, string>): string[] {
  const sections: Array<[string, string[]]> = [
    [`${title}的贴图：`, paths.filter((path) => classifyChangePath(path) === 'texture')],
    [`${title}的模型：`, paths.filter((path) => classifyChangePath(path) === 'model')],
    [`${title}的 blockstate：`, paths.filter((path) => classifyChangePath(path) === 'blockstate')],
  ];
  const lines = [`${title}：`];
  let first = true;
  for (const [heading, list] of sections) {
    if (list.length === 0) continue;
    if (!first) lines.push('');
    lines.push(heading, ...nameLines(list, displayNames));
    first = false;
  }
  return lines;
}

/**
 * Renders the change report exactly like the export UI documents:
 *
 *   <项目名称>-<版本号>-<更新时间>
 *   新增：
 *   新增的贴图：
 *   - assets/…/a.png
 *
 *   新增的模型：
 *   - assets/…/a.json
 *
 *   修改：
 *   …
 *
 *   其他：
 *   - assets/…/lang/zh_cn.json
 */
export function buildChangeReport(data: ChangeReportData): string {
  const projectName = (data.projectName ?? '').replace(/[\r\n]+/g, ' ').trim() || '未命名项目';
  const packVersion = (data.packVersion ?? '').replace(/[\r\n]+/g, ' ').trim() || 'v1.0';
  const added = uniqueSorted(data.added ?? []);
  const modified = uniqueSorted(data.modified ?? []);
  const others = uniqueSorted(
    [...added, ...modified].filter((path) => classifyChangePath(path) === 'other'),
  );

  const blocks: string[][] = [];
  if (added.length > 0) blocks.push(buildKindBlock('新增', added, data.displayNames));
  if (modified.length > 0) blocks.push(buildKindBlock('修改', modified, data.displayNames));
  if (others.length > 0) blocks.push(['其他：', ...nameLines(others, data.displayNames)]);

  const lines = [`${versionedPackName(projectName, packVersion)}-${formatReportTimestamp(data.updatedAt)}`];
  for (const block of blocks) {
    if (lines.length > 1) lines.push('');
    lines.push(...block);
  }
  return `${lines.join('\r\n')}\r\n`;
}

/** Windows-safe file-name segment (illegal characters, trailing dots, length). */
export function sanitizeReportFileNameSegment(value: string, fallback: string): string {
  const cleaned = (value ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 80)
    .trim();
  return cleaned || fallback;
}

/** Suggested `<项目名称>-<版本号>-<更新时间>.txt` (already Windows-safe). */
export function buildChangeReportFileName(
  projectName: string,
  packVersion: string,
  updatedAt?: string | number | Date | null,
): string {
  const name = sanitizeReportFileNameSegment(projectName, 'LingHue');
  const version = sanitizeReportFileNameSegment(packVersion, 'v1.0');
  // `HH:mm` contains `:`, which Windows forbids in a file name.
  const stamp = formatReportTimestamp(updatedAt).replace(/:/g, '-');
  return `${versionedPackName(name, version)}-${stamp}.txt`;
}

/** Prepends `-2`, `-3`, … before `.txt` (used when the name is taken). */
export function withReportNameSuffix(fileName: string, index: number): string {
  if (index <= 0) return fileName;
  const match = /^(.*?)(\.[^.]+)$/.exec(fileName);
  if (!match) return `${fileName}-${index + 1}`;
  return `${match[1]}-${index + 1}${match[2]}`;
}
