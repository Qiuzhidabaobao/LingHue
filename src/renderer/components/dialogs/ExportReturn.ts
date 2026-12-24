import { create } from 'zustand';
import type { ExportMode, ExportTarget } from '@shared/types';
export interface PendingExport {
  project: string;
  variant: 'single' | 'multi';
  targets: ExportTarget[];
  mode: ExportMode;
  outputDir: string;
  multiKeys: Set<string>;
  includeChangeReport: boolean;
  versionQuery: string;
}
// Only hold interrupted exports. Cancel and successful completion clear the draft.
export const useExportReturn = create<{pending?:PendingExport}>(()=>({}));
