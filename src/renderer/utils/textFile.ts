import { api, toBytes } from '../api';

/**
 * Helpers shared by the workspace text / JSON editors. They stay in the
 * renderer (project files are always addressed by their pack-relative path).
 */

export interface TextFileContent {
  text: string;
  /** True when the extension or the first bytes say this is not UTF-8 text. */
  binary: boolean;
  bytes: number;
}

const BINARY_EXTENSIONS =
  /\.(png|jpe?g|gif|webp|bmp|ico|tga|tiff?|psd|jar|zip|gz|7z|rar|ogg|wav|mp3|flac|m4a|nbt|dat|bin|exe|dll|so|dylib|ttf|otf|woff2?|eot|pdf)$/i;

const TEXT_EXTENSIONS =
  /\.(json|mcmeta|lang|txt|md|markdown|properties|cfg|ini|toml|ya?ml|csv|tsv|xml|html?|css|scss|js|mjs|cjs|ts|tsx|jsx|glsl|vert|frag|obj|mtl|mcfunction|mcstructure|snbt)$/i;

export function isJsonPath(path: string | null | undefined): boolean {
  return Boolean(path && /\.json$/i.test(path));
}

export function isJsonLikePath(path: string | null | undefined): boolean {
  return Boolean(path && /\.(json|mcmeta)$/i.test(path));
}

/** Extensions that are never worth decoding into a textarea. */
export function isBinaryPath(path: string | null | undefined): boolean {
  if (!path) return false;
  return BINARY_EXTENSIONS.test(path);
}

/** Files the text editor should open by default (used for hints only). */
export function isTextPath(path: string | null | undefined): boolean {
  if (!path) return false;
  if (TEXT_EXTENSIONS.test(path)) return true;
  return !isBinaryPath(path);
}

function looksBinary(bytes: Uint8Array): boolean {
  const limit = Math.min(bytes.byteLength, 8192);
  for (let index = 0; index < limit; index += 1) {
    if (bytes[index] === 0) return true;
  }
  return false;
}

/**
 * 同一路径的文本写入串行化：切换编辑器时「离开页面自动保存」与新页面读取
 * 可能同时发生，读取必须等前一次写入落盘，否则会读到旧内容再覆盖回去。
 */
const pendingWrites = new Map<string, Promise<void>>();

async function waitForPendingWrite(path: string): Promise<void> {
  const pending = pendingWrites.get(path);
  if (pending) await pending.catch(() => undefined);
}

/** Reads a project file as UTF-8 text, flagging binaries instead of showing mojibake. */
export async function readTextFileContent(path: string): Promise<TextFileContent> {
  await waitForPendingWrite(path);
  const bytes = toBytes(await api.project.readFile(path));
  const binary = isBinaryPath(path) || looksBinary(bytes);
  const text = binary ? '' : new TextDecoder('utf-8').decode(bytes).replace(/^\uFEFF/, '');
  return { text, binary, bytes: bytes.byteLength };
}

/** Writes text back into the project (UTF-8, no BOM added). */
export async function writeTextFileContent(path: string, text: string): Promise<void> {
  const previous = pendingWrites.get(path) ?? Promise.resolve();
  const task = previous
    .catch(() => undefined)
    .then(() => api.project.writeFile(path, new TextEncoder().encode(text)))
    .then(() => undefined);
  pendingWrites.set(path, task);
  try {
    await task;
  } finally {
    if (pendingWrites.get(path) === task) pendingWrites.delete(path);
  }
}

/** Lightweight extension label used in empty / binary hints. */
export function extensionOf(path: string): string {
  const match = /\.([A-Za-z0-9]+)$/.exec(path);
  return match ? match[1].toLowerCase() : '';
}

export function baseName(path: string): string {
  const index = path.lastIndexOf('/');
  return index >= 0 ? path.slice(index + 1) : path;
}
