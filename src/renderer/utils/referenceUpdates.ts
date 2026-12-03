import { blockstateNameFromPath, modelNameFromPath, texturePathToRef } from '@shared/model/modelFormat';

export interface ReferenceUpdate {
  path: string;
  text: string;
}

/**
 * Pure reference rewriter used after a texture/model/blockstate rename (§4.7-3).
 * Only known reference fields are touched, so hand-written JSON stays intact.
 */
export function computeReferenceUpdates(
  files: Array<{ path: string; text: string }>,
  fromPath: string,
  toPath: string,
): ReferenceUpdate[] {
  const updates: ReferenceUpdate[] = [];
  const fromModel = modelNameFromPath(fromPath);
  const toModel = modelNameFromPath(toPath);
  const fromBlockstate = blockstateNameFromPath(fromPath);
  const toBlockstate = blockstateNameFromPath(toPath);
  const fromTexture = texturePathToRef(fromPath);
  const toTexture = texturePathToRef(toPath);

  for (const file of files) {
    if (file.path === fromPath) continue;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(file.text) as Record<string, unknown>;
    } catch {
      continue;
    }
    let changed = false;

    // Model file: parent link and texture slot references.
    if (modelNameFromPath(file.path)) {
      if (fromModel && toModel && (parsed.parent === fromModel || parsed.parent === `minecraft:${fromModel}`)) {
        parsed.parent = toModel;
        changed = true;
      }
      if (fromTexture && toTexture) {
        const textures = parsed.textures as Record<string, unknown> | undefined;
        if (textures && typeof textures === 'object') {
          for (const [slot, value] of Object.entries(textures)) {
            if (value === fromTexture || value === `minecraft:${fromTexture}`) {
              textures[slot] = toTexture;
              changed = true;
            }
          }
        }
      }
    }

    // Blockstate: variant / multipart model references (also when a model renamed).
    if (blockstateNameFromPath(file.path) && fromModel && toModel) {
      const replaceVariant = (value: unknown): void => {
        if (!value || typeof value !== 'object') return;
        const variant = value as Record<string, unknown>;
        if (variant.model === fromModel || variant.model === `minecraft:${fromModel}`) {
          variant.model = toModel;
          changed = true;
        }
      };
      const variants = parsed.variants as Record<string, unknown> | undefined;
      if (variants && typeof variants === 'object') {
        for (const value of Object.values(variants)) {
          if (Array.isArray(value)) value.forEach(replaceVariant);
          else replaceVariant(value);
        }
      }
      const multipart = parsed.multipart as Array<Record<string, unknown>> | undefined;
      if (Array.isArray(multipart)) {
        for (const entry of multipart) {
          if (Array.isArray(entry.apply)) entry.apply.forEach(replaceVariant);
          else replaceVariant(entry.apply);
        }
      }
    }

    if (changed) updates.push({ path: file.path, text: `${JSON.stringify(parsed, null, 2)}\n` });
  }

  void fromBlockstate;
  void toBlockstate;
  return updates;
}
