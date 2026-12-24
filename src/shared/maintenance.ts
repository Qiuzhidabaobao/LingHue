import type { Edition } from './types';

export type SyncState = 'same' | 'java' | 'bedrock' | 'conflict' | 'independent' | 'unsupported';
export type SyncChoice = Edition | 'independent' | 'reconnect';
export interface SyncBaseline {
  java: string;
  bedrock: string;
  javaHash: string | null;
  bedrockHash: string | null;
  independent?: boolean;
}
export interface SyncRow extends SyncBaseline {
  state: SyncState;
  note?: string;
}
export interface SyncPlan {
  revision: string;
  rows: SyncRow[];
  warnings: string[];
}
export interface PackSource {
  file: string;
  license?: string;
  author?: string;
}
export type ResourceKind = 'texture' | 'model' | 'animation' | 'ui' | 'language' | 'other';
export const RESOURCE_NAMES: Record<ResourceKind, string> = {
  texture: '贴图', model: '模型与状态', animation: '动画', ui: '界面', language: '语言', other: '其他',
};
export function resourceKind(name: string): ResourceKind {
  if (/(?:\.png\.mcmeta|\/flipbook_textures\.json)$|(?:^|\/)animations?\//i.test(name)) return 'animation';
  if (/(?:^|\/)(?:ui|gui)\//i.test(name)) return 'ui';
  if (/(?:^|\/)(?:models|blockstates|items)\//i.test(name) && /\.json$/i.test(name)) return 'model';
  if (/(?:^|\/)(?:lang|texts)\//i.test(name)) return 'language';
  if (/\.(?:png|tga|jpe?g|webp)$/i.test(name)) return 'texture';
  return 'other';
}
export type UpgradeStatus = 'added' | 'removed' | 'changed' | 'moved';
export interface UpgradeRow {
  path: string;
  previous?: string;
  status: UpgradeStatus;
  note: string;
  canCopy: boolean;
  canQueue: boolean;
  inProject: boolean;
}
export interface UpgradePlan {
  revision: string;
  rows: UpgradeRow[];
  oldCount: number;
  newCount: number;
}
export interface MergeRow {
  path: string;
  status: 'added' | 'conflict' | 'same';
  current: string | null;
  candidates: Array<{ index: number; hash: string; size: number; warnings: string[]; dependencies: string[] }>;
}
export interface MergePlan {
  revision: string;
  rows: MergeRow[];
  skipped: number[];
}
export interface MaintenanceHistory {
  id: string;
  at: string;
  label: string;
  count: number;
  details: string[];
  undone?: boolean;
}
export interface SizeReport {
  totalBytes: number;
  repeatedBytes: number;
  unreadable: number;
  hasReference: boolean;
  groups: number;
  rows: Array<{ path: string; size: number; hash: string; copies: number; reason: string }>;
}
export interface MaintenanceResult {
  message: string;
  warnings?: string[];
  referenceChanged?: boolean;
}
export type MaintenanceRequest =
  | { type: 'pick'; kind: 'folder' | 'archive'; multiple: boolean }
  | { type: 'official'; version: string }
  | { type: 'scanSync' }
  | { type: 'sync'; revision: string; choices: Array<{ java: string; choice: SyncChoice }> }
  | { type: 'scanMerge'; sources: PackSource[] }
  | { type: 'merge'; sources: PackSource[]; revision: string; choices: Array<{ path: string; index: number }> }
  | { type: 'scanUpgrade'; before: string; after: string }
  | { type: 'upgrade'; before: string; after: string; revision: string; operation: 'copy' | 'queue'; paths: string[] }
  | { type: 'size' }
  | { type: 'history' }
  | { type: 'undo'; id: string };
export type MaintenanceResponse<T extends MaintenanceRequest> =
  T extends { type: 'pick' } ? string[] :
  T extends { type: 'official' } ? string :
  T extends { type: 'scanSync' } ? SyncPlan :
  T extends { type: 'scanMerge' } ? MergePlan :
  T extends { type: 'scanUpgrade' } ? UpgradePlan :
  T extends { type: 'size' } ? SizeReport :
  T extends { type: 'history' } ? MaintenanceHistory[] :
  MaintenanceResult;
export type MaintenanceApi = <T extends MaintenanceRequest>(root: string, request: T) => Promise<MaintenanceResponse<T>>;

export function syncState(base: SyncBaseline | undefined, java: string | null, bedrock: string | null): SyncState {
  if (base?.independent) return 'independent';
  if (java === bedrock) return 'same';
  if (!base) return !java ? 'bedrock' : !bedrock ? 'java' : 'conflict';
  const left = java !== base.javaHash;
  const right = bedrock !== base.bedrockHash;
  if (left && right) return 'conflict';
  if (!left && !right) return 'same';
  // A missing file must never cause automatic deletion of the remaining copy.
  if (!java || !bedrock) return 'conflict';
  return left ? 'java' : 'bedrock';
}

export function mergeWarnings(plan: MergePlan, selected: ReadonlyMap<string, number>): Map<string, string[]> {
  const warnings = new Map<string, string[]>();
  const rows = new Map(plan.rows.map(row => [row.path, row]));
  for (const [path, index] of selected) {
    const item = rows.get(path)?.candidates.find(c => c.index === index);
    if (!item) continue;
    const notes = [...item.warnings];
    for (const dependency of item.dependencies) {
      const row = rows.get(dependency);
      if (!row) continue;
      const take = selected.get(dependency);
      const expected = row.candidates.find(c => c.index === index);
      const actual = take === undefined ? row.current : row.candidates.find(c => c.index === take)?.hash;
      if (!actual) notes.push('尚未选入关联文件 ' + dependency);
      else if (expected && expected.hash !== actual) notes.push('关联文件来自不同版本 ' + dependency);
    }
    if (notes.length) warnings.set(path, [...new Set(notes)]);
  }
  return warnings;
}
