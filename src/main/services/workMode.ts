import path from 'node:path';
import type {
  Edition,
  ExportTarget,
  ProjectConfig,
  ProjectUiState,
  VersionData,
} from '@shared/types';
import { mapExportPath } from '@shared/export/pathMap';
import { ProjectStore, PROJECT_INTERNAL_DIR, defaultProjectUiState } from './projectStore';
import { materializeExportToFolder } from './exportEngine';
import { convertLangBytes, isLangAssetPath } from './langFile';
import {
  assertSafeRelativePath,
  ensureDir,
  pathExists,
  removeDir,
  resolveWithin,
  writeFileAtomic,
} from '../utils/fsx';
import { jsonToBytes } from '../utils/zip';

// 工作模式（Java / 基岩）切换使用「镜像项目」：
//
//   MyPack/                                  ← 原项目（Java 或基岩，永不原地改写）
//   ├── pack.mcmeta / manifest.json
//   └── .linghue/
//       └── work-modes/
//           ├── bedrock/                     ← 切到基岩时生成的完整基岩包项目
//           │   ├── manifest.json
//           │   ├── textures/
//           │   ├── texts/
//           │   └── .linghue/project.json    （workMode=bedrock, modePairPath=原项目）
//           └── java/                        ← 基岩项目切到 Java 时的完整 Java 包项目
//
// 镜像项目只单向同步「贴图 / 语言 / 包图标」回原项目；模型、图集等由导出/生成
// 步骤重新产生，不做反向写入。

/** `.linghue/` 下存放工作模式镜像的目录名。 */
export const WORK_MODES_DIR = 'work-modes';

/** 找不到 Java 版本数据时的兜底 pack_format（1.21.4）。 */
const FALLBACK_JAVA_PACK_FORMAT = 46;

/** 导出会生成、切回 Java 时不能当作贴图搬过去的基岩文件。 */
const BEDROCK_GENERATED_FILES = new Set(
  [
    'manifest.json',
    'blocks.json',
    'terrain_texture.json',
    'item_texture.json',
    'flipbook_textures.json',
    'textures_list.json',
    'textures/terrain_texture.json',
    'textures/item_texture.json',
    'textures/flipbook_textures.json',
    'textures/textures_list.json',
  ].map((item) => item.toLowerCase()),
);

export interface WorkModeSwitchOutcome {
  /** 切换后应继续使用的 store（可能是新打开的原项目 / 镜像项目）。 */
  store: ProjectStore;
  /** 转换过程中产生的非致命提示（D9 丢弃、无法映射的文件等）。 */
  warnings: string[];
}

/** `<root>/.linghue/work-modes` 的绝对路径。 */
export function workModesRoot(root: string): string {
  return path.resolve(root, PROJECT_INTERNAL_DIR, WORK_MODES_DIR);
}

/**
 * 镜像项目根：`<root>/.linghue/work-modes/<target>`。
 *
 * 路径必须通过 `assertSafeRelativePath` / `resolveWithin` 校验，并确认最终目录
 * 仍位于 `.linghue/work-modes` 之下（防止任何路径逃逸）。
 */
export function mirrorRootFor(root: string, target: Edition): string {
  const relative = `${PROJECT_INTERNAL_DIR}/${WORK_MODES_DIR}/${target}`;
  assertSafeRelativePath(relative);
  const resolved = resolveWithin(root, relative);
  const modesRoot = workModesRoot(root);
  if (resolved !== modesRoot && !resolved.startsWith(`${modesRoot}${path.sep}`)) {
    throw new Error(`镜像目录不在 .linghue/work-modes 下：${resolved}`);
  }
  return resolved;
}

/** 目标 Java 版本：优先项目配置里的导出目标，其次版本表里最新的 Java 版本。 */
function resolveJavaTargetVersion(store: ProjectStore, versions: VersionData): string {
  const configured = store.config.settings.exportTargets.find((entry) => entry.edition === 'java')?.version;
  if (configured) return configured;
  const sorted = [...versions.java].sort((a, b) => a.order - b.order);
  return sorted[sorted.length - 1]?.id ?? '1.21.4';
}

/** 目标基岩版本：优先项目配置里的导出目标，其次版本表里最新的基岩版本。 */
function resolveBedrockTargetVersion(store: ProjectStore, versions: VersionData): string {
  const configured = store.config.settings.exportTargets.find((entry) => entry.edition === 'bedrock')?.version;
  if (configured) return configured;
  const sorted = [...versions.bedrock].sort((a, b) => a.order - b.order);
  return sorted[sorted.length - 1]?.id ?? '1.21.0';
}

function isLangLike(candidate: string): boolean {
  return /\.(json|lang)$/i.test(candidate);
}

/**
 * 基岩包相对路径 → Java 材质包相对路径（不支持的文件返回 null）。
 *
 *  - `textures/blocks/x.png`        → `assets/minecraft/textures/block/x.png`
 *  - `textures/items/x.png`         → `assets/minecraft/textures/item/x.png`
 *  - `textures/<ns>/blocks/x.png`   → `assets/<ns>/textures/block/x.png`
 *  - 其它 `textures/**`             → `assets/minecraft/textures/**`
 *  - `texts/xx_YY.lang`             → `assets/minecraft/lang/xx_yy.json`
 *  - `texts/<ns>/xx_YY.lang`        → `assets/<ns>/lang/xx_yy.json`
 *  - `sounds/**`                    → `assets/minecraft/sounds/**`
 *  - `pack_icon.png`                → `pack.png`
 *
 * 模型 / 图集 / manifest 等由调用方单独判定为「跳过」。
 */
export function reverseBedrockPath(candidate: string): string | null {
  const normalized = candidate.replace(/\\/g, '/');
  if (normalized === 'pack_icon.png' || normalized === 'pack.png') return 'pack.png';

  const texture = /^textures\/(.+)$/i.exec(normalized);
  if (texture) {
    const segments = texture[1]!.split('/');
    if (segments.length >= 2 && (segments[0] === 'blocks' || segments[0] === 'items')) {
      const folder = segments[0] === 'blocks' ? 'block' : 'item';
      return `assets/minecraft/textures/${folder}/${segments.slice(1).join('/')}`;
    }
    if (segments.length >= 3 && (segments[1] === 'blocks' || segments[1] === 'items')) {
      const namespace = segments[0]!;
      const folder = segments[1] === 'blocks' ? 'block' : 'item';
      return `assets/${namespace}/textures/${folder}/${segments.slice(2).join('/')}`;
    }
    return `assets/minecraft/textures/${segments.join('/')}`;
  }

  const text = /^texts\/(?:([^/]+)\/)?([a-z]{2,3}_[a-z0-9]{2,4})\.lang$/i.exec(normalized);
  if (text) {
    const namespace = text[1] ?? 'minecraft';
    const lang = text[2]!.toLowerCase();
    return `assets/${namespace}/lang/${lang}.json`;
  }

  if (/^sounds\//i.test(normalized)) return `assets/minecraft/${normalized}`;
  return null;
}

/**
 * 一个路径从 `from` 模式映射到 `to` 模式（不可映射时返回 null）。
 *
 * Java→基岩复用导出引擎的 `mapExportPath`（含原版贴图改名规则）；
 * 基岩→Java 使用 `reverseBedrockPath`。
 */
function mapWorkPath(
  candidate: string,
  from: Edition,
  to: Edition,
  versions: VersionData,
): string | null {
  if (from === to) return candidate.replace(/\\/g, '/');
  if (to === 'java') return reverseBedrockPath(candidate);
  const mapped = mapExportPath(candidate, {
    edition: 'bedrock',
    versionId: resolveBedrockVersionId(versions),
    versions,
  });
  if (mapped.dropped) return null;
  return mapped.path;
}

/** `mapExportPath` 的基岩分支不读 versionId，给一个稳定值即可。 */
function resolveBedrockVersionId(versions: VersionData): string {
  const sorted = [...versions.bedrock].sort((a, b) => a.order - b.order);
  return sorted[sorted.length - 1]?.id ?? '1.21.0';
}

/** 同步回写只处理贴图 / 语言 / 包图标；模型与图集 JSON 不反向写。 */
function isSyncableSource(candidate: string, mode: Edition): boolean {
  const normalized = candidate.replace(/\\/g, '/');
  if (normalized === 'pack.png' || normalized === 'pack_icon.png') return true;
  if (mode === 'java') {
    return /^assets\/[^/]+\/textures\/.+\.(png|tga)$/i.test(normalized) || isLangAssetPath(normalized);
  }
  return /^textures\/.+\.(png|tga)$/i.test(normalized) || /^texts\/.+\.lang$/i.test(normalized);
}

async function writeMirrorFile(root: string, relativePath: string, data: Uint8Array): Promise<void> {
  const safe = assertSafeRelativePath(relativePath);
  const absolute = resolveWithin(root, safe);
  await ensureDir(path.dirname(absolute));
  await writeFileAtomic(absolute, data);
}

/**
 * 挑选切换后应聚焦的文件：路径映射成功且目标项目里存在就用它，否则回落到
 * 第一个 PNG，再否则第一个文件。都不存在时为 null。
 */
function pickActivePath(
  target: ProjectStore,
  map: (candidate: string) => string | null,
  activePath: string | undefined,
): string | null {
  const files = target.listFiles();
  const has = (candidate: string): boolean => files.some((file) => file.path === candidate);
  if (activePath) {
    const mapped = map(activePath);
    if (mapped && has(mapped)) return mapped;
  }
  const firstPng = files.find((file) => /\.png$/i.test(file.path));
  return firstPng?.path ?? files[0]?.path ?? null;
}

async function applyActivePath(target: ProjectStore, activePath: string | null): Promise<void> {
  const uiState: ProjectUiState = {
    ...defaultProjectUiState(),
    ...(target.config.uiState ?? {}),
    activePath,
    activeSource: 'project',
  };
  // uiState-only 更新不会改写 pack.mcmeta，只落盘 config。
  await target.updateConfig({ uiState });
}

/**
 * 把镜像项目里可映射的贴图 / 语言 / 包图标写回原项目。
 *
 * 只做「文件写回」，不打开原项目；模型、图集等 JSON 由切换后的导出/生成流程
 * 重新产生，避免把目标格式内容写进另一个格式的项目。
 */
async function syncSupportedFiles(
  mirror: ProjectStore,
  pairRoot: string,
  target: Edition,
  versions: VersionData,
): Promise<string[]> {
  const warnings: string[] = [];
  const from = mirror.workMode;
  for (const file of mirror.listFiles()) {
    const relative = file.path.replace(/\\/g, '/');
    if (!isSyncableSource(relative, from)) continue;
    const mapped = mapWorkPath(relative, from, target, versions);
    if (!mapped) continue;
    let data: Uint8Array;
    try {
      data = await mirror.readFile(file.path);
    } catch (error) {
      warnings.push(`读取 ${relative} 失败，已跳过同步：${(error as Error).message}`);
      continue;
    }
    if (isLangLike(relative) && isLangLike(mapped)) {
      try {
        data = convertLangBytes(relative, mapped, data);
      } catch (error) {
        warnings.push(`语言文件 ${relative} 转换失败，已按原格式同步：${(error as Error).message}`);
      }
    }
    try {
      await writeMirrorFile(pairRoot, mapped, data);
    } catch (error) {
      warnings.push(`同步 ${relative} → ${mapped} 失败：${(error as Error).message}`);
    }
  }
  return warnings;
}

/**
 * 基岩工作模式 → Java 镜像：遍历基岩项目根，按目录规则还原为 Java 材质包。
 *
 * D9：基岩 `models/` 没有 Java 对应能力，直接跳过并提示；基岩图集 /
 * manifest 会在 Java 导出时重新生成，同样不搬运。
 */
async function materializeJavaFromBedrock(
  store: ProjectStore,
  mirrorRoot: string,
  javaTarget: string,
  versions: VersionData,
): Promise<string[]> {
  const warnings: string[] = [];
  const skippedGenerated: string[] = [];
  const skippedModels: string[] = [];
  const unmapped: string[] = [];
  let written = 0;

  for (const file of store.listFiles()) {
    const relative = file.path.replace(/\\/g, '/');
    if (relative === PROJECT_INTERNAL_DIR || relative.startsWith(`${PROJECT_INTERNAL_DIR}/`)) continue;
    if (/^models\//i.test(relative)) {
      skippedModels.push(relative);
      continue;
    }
    if (BEDROCK_GENERATED_FILES.has(relative.toLowerCase())) {
      skippedGenerated.push(relative);
      continue;
    }
    const target = reverseBedrockPath(relative);
    if (!target) {
      unmapped.push(relative);
      continue;
    }
    let data = await store.readFile(file.path);
    if (isLangLike(relative) && isLangLike(target)) {
      // 基岩 .lang → Java .json（内容转换，而不是只改扩展名）。
      try {
        data = convertLangBytes(relative, target, data);
      } catch (error) {
        warnings.push(`语言文件 ${relative} 转换为 ${target} 失败，已按原格式写入：${(error as Error).message}`);
      }
    }
    await writeMirrorFile(mirrorRoot, target, data);
    written += 1;
  }

  const packFormat =
    versions.java.find((entry) => entry.id === javaTarget)?.packFormat ?? FALLBACK_JAVA_PACK_FORMAT;
  const description =
    store.config.java.description?.trim() ||
    store.config.description?.trim() ||
    `${store.config.name} — made with LingHue`;
  await writeMirrorFile(
    mirrorRoot,
    'pack.mcmeta',
    jsonToBytes({ pack: { pack_format: packFormat, description } }),
  );
  // 即使没有任何贴图也留下标准 Java 骨架，方便直接继续创作。
  await ensureDir(path.join(mirrorRoot, 'assets', 'minecraft', 'textures'));

  if (skippedModels.length > 0) {
    warnings.push(
      `基岩版 models/ 没有 Java 对应能力（D9），已跳过 ${skippedModels.length} 个模型文件：${summarize(skippedModels)}`,
    );
  }
  if (skippedGenerated.length > 0) {
    warnings.push(
      `基岩版 manifest / 图集由 Java 导出时重新生成，已跳过 ${skippedGenerated.length} 个文件：${summarize(skippedGenerated)}`,
    );
  }
  if (unmapped.length > 0) {
    warnings.push(`无法映射到 Java 的基岩文件已跳过 ${unmapped.length} 个：${summarize(unmapped)}`);
  }
  if (written === 0) warnings.push('基岩项目里没有可转换为 Java 的贴图 / 语言 / 声音文件，已生成空的 Java 材质包骨架');
  return warnings;
}

/** 警告里的文件列表最多展示 12 个，避免长列表淹没对话框。 */
function summarize(values: string[]): string {
  return `${values.slice(0, 12).join('、')}${values.length > 12 ? ` …（共 ${values.length} 个）` : ''}`;
}

function cloneConfig(config: ProjectConfig): ProjectConfig {
  return JSON.parse(JSON.stringify(config)) as ProjectConfig;
}

/** 删除旧镜像目录并返回新镜像根（严格限制在 `.linghue/work-modes` 内）。 */
async function prepareMirrorRoot(root: string, target: Edition): Promise<string> {
  const mirrorRoot = mirrorRootFor(root, target);
  await ensureDir(workModesRoot(root));
  // 只有该镜像目录会被删除，原项目内容不受影响。
  await removeDir(mirrorRoot);
  return mirrorRoot;
}

/** 把镜像配置写入 `<mirrorRoot>/.linghue/project.json`。 */
async function writeMirrorConfig(
  mirrorRoot: string,
  source: ProjectStore,
  target: Edition,
): Promise<void> {
  const config = cloneConfig(source.config);
  config.workMode = target;
  config.modePairPath = path.resolve(source.root);
  // 名称保持原项目名称，时间戳保留创建时间、刷新更新时间。
  config.name = source.config.name;
  config.createdAt = source.config.createdAt;
  config.updatedAt = new Date().toISOString();
  config.uiState = {
    ...defaultProjectUiState(),
    ...(config.uiState ?? {}),
    activePath: null,
    activeSource: 'project',
  };
  await ensureDir(path.join(mirrorRoot, PROJECT_INTERNAL_DIR));
  await writeFileAtomic(path.join(mirrorRoot, PROJECT_INTERNAL_DIR, 'project.json'), jsonToBytes(config));
}

/**
 * 原项目 → 镜像项目：总是重新生成镜像（覆盖旧镜像），保证原项目的最新修改
 * 进入镜像，然后打开镜像。
 */
async function switchToMirror(
  store: ProjectStore,
  target: Edition,
  activePath: string | undefined,
  versions: VersionData,
): Promise<WorkModeSwitchOutcome> {
  const sourceRoot = store.root;
  const sourceMode = store.workMode;
  const mirrorRoot = await prepareMirrorRoot(sourceRoot, target);

  const warnings: string[] = [];
  if (target === 'bedrock') {
    const targetVersion = resolveBedrockTargetVersion(store, versions);
    const exportTarget: ExportTarget = { edition: 'bedrock', version: targetVersion };
    const result = await materializeExportToFolder(store, exportTarget, versions, mirrorRoot);
    warnings.push(...result.warnings);
  } else {
    const javaTarget = resolveJavaTargetVersion(store, versions);
    warnings.push(...(await materializeJavaFromBedrock(store, mirrorRoot, javaTarget, versions)));
  }

  await writeMirrorConfig(mirrorRoot, store, target);
  const mirror = await ProjectStore.open(mirrorRoot);
  const desired = pickActivePath(
    mirror,
    (candidate) => mapWorkPath(candidate, sourceMode, target, versions),
    activePath,
  );
  await applyActivePath(mirror, desired);
  return { store: mirror, warnings };
}

/**
 * 镜像项目 → 原项目：先把镜像里支持的贴图 / 语言 / 包图标同步回原项目，再打开
 * 原项目（不重新生成原项目）。
 */
async function switchToOrigin(
  mirror: ProjectStore,
  pairRoot: string,
  target: Edition,
  activePath: string | undefined,
  versions: VersionData,
): Promise<WorkModeSwitchOutcome> {
  if (!(await pathExists(pairRoot))) {
    throw new Error(`镜像项目对应的原项目不存在：${pairRoot}`);
  }
  const sourceMode = mirror.workMode;
  const warnings = await syncSupportedFiles(mirror, pairRoot, target, versions);
  const origin = await ProjectStore.open(pairRoot);
  if (origin.workMode !== target) {
    // 原项目磁盘内容与预期不一致（例如被外部改动过）：仍然打开它，只提示。
    warnings.push(
      `原项目实际工作模式为 ${origin.workMode}，与目标 ${target} 不一致；已按磁盘实际内容打开`,
    );
  }
  const desired = pickActivePath(
    origin,
    (candidate) => mapWorkPath(candidate, sourceMode, target, versions),
    activePath,
  );
  await applyActivePath(origin, desired);
  return { store: origin, warnings };
}

/**
 * 切换项目工作模式（Java / 基岩）。
 *
 * - 已在目标模式：原样返回，不产生任何文件变化。
 * - 当前是镜像项目：目标就是原项目 → 同步贴图/语言/图标后打开原项目。
 * - 当前是原项目：在 `.linghue/work-modes/<target>` 重新生成镜像并打开。
 */
export async function switchProjectWorkMode(
  store: ProjectStore,
  target: Edition,
  activePath: string | undefined,
  versions: VersionData,
): Promise<WorkModeSwitchOutcome> {
  const mode: Edition = target === 'bedrock' ? 'bedrock' : 'java';
  if (store.workMode === mode) return { store, warnings: [] };
  const pairPath = store.config.modePairPath;
  if (typeof pairPath === 'string' && pairPath.trim().length > 0) {
    return switchToOrigin(store, path.resolve(pairPath), mode, activePath, versions);
  }
  return switchToMirror(store, mode, activePath, versions);
}
