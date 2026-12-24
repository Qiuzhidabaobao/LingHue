import { copyRegion, createImage, writeRegion } from '../texture/core/pixels';
import type { RgbaImage } from '../texture/core/types';

export type FontJson = Record<string, unknown> & { providers: unknown[] };
export const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

export function fontData(raw: unknown): FontJson {
  if (!record(raw) || !Array.isArray(raw.providers)) throw Error('字体配置缺少 providers 数组。');
  return raw as FontJson;
}

export function fontPaths(namespace: string, font: string, sheet: string) {
  const valid = (part: string) => /^[a-z0-9_.-]+$/.test(part) && part !== '.' && part !== '..';
  if (!valid(namespace) || !font.split('/').every(valid) || !sheet.split('/').every(valid)) {
    throw Error('命名空间和名称可使用小写字母、数字、点、横线及下划线。');
  }
  return {
    json: 'assets/' + namespace + '/font/' + font + '.json',
    png: 'assets/' + namespace + '/textures/font/' + sheet + '.png',
    file: namespace + ':font/' + sheet + '.png',
  };
}

export function codepoint(input: string): string {
  const match = /^U\+([0-9a-f]{1,6})$/i.exec(input.trim());
  const char = match && parseInt(match[1],16) <= 0x10ffff ? String.fromCodePoint(parseInt(match[1],16)) : input;
  if ([...char].length !== 1 || /[\u0000-\u001f\ud800-\udfff]/u.test(char)) throw Error('请输入单个字符或码位（如 U+E000）。');
  return char;
}

export function readGlyphs(sheet: RgbaImage, chars: unknown) {
  if (!Array.isArray(chars) || !chars.length || !chars.every(row => typeof row === 'string')) throw Error('字符表无效。');
  const rows = chars.map(row => Array.from(row as string));
  const columns = rows[0].length;
  const size = sheet.width / columns;
  if (!rows.every(row => row.length === columns) || !Number.isInteger(size) || size < 1 || size > 128 ||
      sheet.height / rows.length !== size || rows.length * columns > 1024) {
    throw Error('最多 1024 个正方形字格，边长 1–128 px。');
  }
  const glyphs = new Map<string, RgbaImage>();
  rows.forEach((row,y) => row.forEach((char,x) => {
    if (char === '\0') return;
    if (glyphs.has(char)) throw Error('字表含重复字符，已停止载入。');
    glyphs.set(char, { width:size, height:size, data:copyRegion(sheet,{x:x*size,y:y*size,w:size,h:size}) });
  }));
  if (!glyphs.size) throw Error('未找到有效字符。');
  return { size, glyphs, columns };
}

export function buildFont(json: FontJson, file: string, glyphs: Map<string, RgbaImage>, columns: number, height: number, ascent: number) {
  if (!glyphs.size || glyphs.size > 1024) throw Error('请输入 1–1024 个字符。');
  if (!Number.isInteger(height) || height < 1 || height > 128 || !Number.isInteger(ascent) || ascent > height) {
    throw Error('显示高度需为 1–128，基线不能大于显示高度。');
  }
  const size = glyphs.values().next().value!.width;
  const cols = Math.min(glyphs.size, columns);
  if (!Number.isInteger(cols) || cols < 1 || cols > 128 || cols * size > 8192 || Math.ceil(glyphs.size / cols) * size > 8192) {
    throw Error('字表过大，请更改每行字数或减小字格。');
  }
  const sheet = createImage(size * cols, size * Math.ceil(glyphs.size / cols));
  const chars: string[] = [];
  let i = 0;
  for (const [char, image] of glyphs) {
    if (image.width !== size || image.height !== size) throw Error('字格尺寸不一致。');
    const x = i % cols, y = Math.floor(i / cols);
    if (!x) chars.push('');
    chars[y] += codepoint(char);
    writeRegion(sheet, { x:x*size, y:y*size, w:size,h:size }, image.data);
    i++;
  }
  if (i % cols) chars[chars.length - 1] += '\0'.repeat(cols - i % cols);
  const providers = [...json.providers];
  const matches = providers.flatMap((p,i) => record(p) && p.type === 'bitmap' && p.file === file ? [i] : []);
  if (matches.length > 1) throw Error('多个字体条目共享该图集，请使用其他名称。');
  const provider = { type:'bitmap', file, height, ascent, chars };
  if (!matches.length) providers.unshift(provider);
  else providers[matches[0]] = { ...(providers[matches[0]] as object), ...provider };
  return { sheet, json:{ ...json, providers } };
}
