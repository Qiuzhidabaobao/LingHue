import type { LingHueApi } from '../preload/api';
import type { Edition, WorkModeSwitchResult } from '@shared/types';

/** Typed access to the preload bridge. */
export const api: LingHueApi = window.api;

/**
 * Switches the open project between Java and Bedrock authoring modes.
 * Thin typed wrapper over `api.project.switchWorkMode`; the preload forwards it
 * to `IPC.projectSwitchWorkMode` and the main process opens the mirror project.
 */
export function switchWorkMode(mode: Edition, activePath?: string): Promise<WorkModeSwitchResult> {
  return api.project.switchWorkMode(mode, activePath);
}

/** Electron IPC may deliver Buffers as Uint8Array; normalize defensively. */
export function toBytes(value: ArrayBuffer | Uint8Array | number[]): Uint8Array {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  return new Uint8Array(value);
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

export async function readTextFile(path: string): Promise<string> {
  const bytes = toBytes(await api.project.readFile(path));
  return new TextDecoder('utf-8').decode(bytes);
}

export function baseName(path: string): string {
  const index = path.lastIndexOf('/');
  return index >= 0 ? path.slice(index + 1) : path;
}

export function dirName(path: string): string {
  const index = path.lastIndexOf('/');
  return index >= 0 ? path.slice(0, index) : '';
}

export function joinPath(...parts: string[]): string {
  return parts.filter(Boolean).join('/');
}
