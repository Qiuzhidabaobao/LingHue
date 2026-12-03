import { strFromU8, strToU8 } from 'fflate';

// Language-file helpers for the export engine (§4.8).
//
// Java < 1.13 and Bedrock use `key=value` `.lang` files; Java 1.13+ uses a flat
// JSON object. The source project is normally JSON but may contain legacy
// `.lang`, so conversion is bidirectional.

export function isLangAssetPath(candidate: string): boolean {
  return /^assets\/[^/]+\/lang\/[^/]+\.(json|lang)$/i.test(candidate);
}

function langExtension(candidate: string): 'json' | 'lang' | null {
  const match = /\.(json|lang)$/i.exec(candidate);
  if (!match) return null;
  return match[1].toLowerCase() === 'json' ? 'json' : 'lang';
}

function escapeLangValue(value: unknown): string {
  if (typeof value === 'string') return value.replace(/\r\n|\r|\n/g, '\\n');
  if (value === null) return '';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

/** Converts a JSON language object into `key=value` lines. */
export function langJsonToText(value: Record<string, unknown>): string {
  const lines: string[] = [];
  for (const [key, raw] of Object.entries(value)) {
    if (key.length === 0) continue;
    lines.push(`${key}=${escapeLangValue(raw)}`);
  }
  return `${lines.join('\n')}\n`;
}

/** Parses `key=value` lines (supports `#` comments and UTF-8 BOM). */
export function langTextToJson(text: string): Record<string, string> {
  const result: Record<string, string> = {};
  const normalized = text.replace(/^\uFEFF/, '');
  for (const rawLine of normalized.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith('#')) continue;
    const separator = line.indexOf('=');
    if (separator <= 0) continue;
    const key = line.slice(0, separator).trim();
    if (!key) continue;
    const value = line
      .slice(separator + 1)
      .trim()
      .replace(/\\n/g, '\n');
    result[key] = value;
  }
  return result;
}

/**
 * Converts language content to the format implied by the target path.
 * Same-extension pairs are copied byte-for-byte so hand-formatted files keep
 * their original layout.
 */
export function convertLangBytes(sourcePath: string, targetPath: string, data: Uint8Array): Uint8Array {
  const sourceExt = langExtension(sourcePath);
  const targetExt = langExtension(targetPath);
  if (!sourceExt || !targetExt || sourceExt === targetExt) return data;

  if (targetExt === 'lang') {
    const parsed: unknown = JSON.parse(strFromU8(data));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('语言文件 JSON 顶层必须是对象');
    }
    return strToU8(langJsonToText(parsed as Record<string, unknown>));
  }

  // target json, source lang
  return strToU8(`${JSON.stringify(langTextToJson(strFromU8(data)), null, 2)}\n`);
}
