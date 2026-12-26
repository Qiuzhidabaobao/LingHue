export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Mojang 官方 samples / 资源包 JSON 常带 `//` 或块注释（例如
 * `// Do not copy this file directly ...`），标准 `JSON.parse` 会直接失败。
 * 这里在字符串外剥离注释后再解析；字符串里的 `http://` 不会被误伤。
 */
export function parseJsonText(text: string): unknown {
  const source = text.replace(/^\uFEFF/, '');
  let output = '';
  let inString = false;
  let escaped = false;
  for (let index = 0; index < source.length; index++) {
    const char = source[index]!;
    const next = source[index + 1];
    if (inString) {
      output += char;
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      output += char;
      continue;
    }
    if (char === '/' && next === '/') {
      while (index < source.length && source[index] !== '\n') index++;
      output += '\n';
      continue;
    }
    if (char === '/' && next === '*') {
      index += 2;
      while (index < source.length && !(source[index] === '*' && source[index + 1] === '/')) index++;
      index += 1;
      continue;
    }
    output += char;
  }
  return JSON.parse(output) as unknown;
}
