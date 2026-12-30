import { promises as fs } from 'node:fs';
import path from 'node:path';
import { isRecord } from '@shared/jsonText';

// Data only. The desktop app never executes a JAR supplied by a resource pack.
const version = 'java-1.21.4';
let cache: { file: string; layers: Promise<Record<string, unknown>> } | undefined;

export async function readJavaModelLayer(userData: string, name: string) {
  if (!/^minecraft:[a-z0-9_/]+#[a-z0-9_]+$/.test(name) || name.length > 100) return null;
  const file = path.join(userData, 'vanilla-entity-models', version + '.json');
  if (!cache || cache.file !== file) {
    const layers = fs.stat(file).then(async stat => {
      if (!stat.isFile() || stat.size > 24 * 1024 * 1024) return {};
      const parsed: unknown = JSON.parse(await fs.readFile(file, 'utf8'));
      return isRecord(parsed) ? parsed : {};
    }).catch(() => ({}));
    cache = { file, layers };
  }
  const layer = (await cache.layers)[name];
  return isRecord(layer) ? { version, text: JSON.stringify(layer) } : null;
}
