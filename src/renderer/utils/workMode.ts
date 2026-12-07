// Shared Java / Bedrock authoring-mode helpers for the renderer.
//
// `ProjectSessionInfo.workMode` is the authoritative value. Older sessions /
// projects created before the work-mode feature keep `workMode`/`config.workMode`
// absent and must behave exactly like a Java project.

import type { Edition, ProjectSessionInfo } from '@shared/types';

/** Resolves the session's authoring mode, defaulting to Java for old projects. */
export function projectWorkMode(info: ProjectSessionInfo | null | undefined): Edition {
  return info?.workMode ?? info?.config.workMode ?? 'java';
}

/** True when the session is a natively edited Bedrock resource pack. */
export function isBedrockProject(info: ProjectSessionInfo | null | undefined): boolean {
  return projectWorkMode(info) === 'bedrock';
}
