import { app, BrowserWindow, clipboard, dialog, ipcMain, net, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { IPC, type IpcChannel } from '@shared/ipcChannels';
import { versionedPackName } from '@shared/packVersion';
import { QQ_GROUP } from '@shared/appMeta';
import type { MaintenanceRequest } from '@shared/maintenance';
import { listMaintenanceHistory, undoMaintenance } from './services/maintenanceBackup';
import { maintainSync } from './services/maintenanceSync';
import { maintainUpgrade } from './services/maintenanceUpgrade';
import { maintainMerge } from './services/maintenanceMerge';
import { analyzePackSize } from './services/maintenanceSize';
import { textureSource } from './services/textureSources';
import { ProjectMonitor } from './services/projectMonitor';
import { GameLogTail } from './services/gameLogTail';
import { readJavaModelLayer } from './services/javaModelLayers';
import { resolveChangeReportNames } from './services/changeReportNames';
import { readVanillaUi } from './services/vanillaUi';
import { APP_VERSION } from '@shared/appVersion';
import type {
  PlayerExportProgress,
  PlayerExportRequest,
  PlayerExportResult,
  PlayerImportRequest,
} from '@shared/player';
import type {
  AppEvent,
  BatchExportRequest,
  BrushExportRequest,
  BrushImportResult,
  CreateProjectOptions,
  Edition,
  ExportMode,
  ExportRequest,
  ExportTarget,
  HomePreferences,
  HotInstallResult,
  LogWriteRequest,
  PackImportRequest,
  ProgressState,
  ProjectConfig,
  QqGroupResult,
  ReferenceSourceKind,
  SaveFileOptions,
  SoftwareWorkMode,
  UpdateDownloadResult,
  UpdateInfo,
  UpdatePreferences,
  ValidationIssue,
  WorkModeSwitchResult,
} from '@shared/types';
import type { PackFormatRange, PackMeta } from '@shared/packmeta';
import { withSupportedFormats } from '@shared/packmeta';
import { ProjectStore } from './services/projectStore';
import * as snapshots from './services/snapshotService';
import * as reference from './services/referenceService';
import * as exportEngine from './services/exportEngine';
import type { ExportContext } from './services/exportEngine';
import {
  ensureWorkModeStore,
  ensureWorkModeWorkspace,
  switchProjectWorkMode,
} from './services/workMode';
import { loadBedrockVanillaIndex, compareBedrockVersions } from './services/bedrockVanillaService';
import {
  getVanillaEntityModelProvider,
  vanillaEntityModelsCacheDir,
} from './services/vanillaEntityModels';
import { getPlayerVanillaReferenceStore } from './services/playerVanillaReference';
import { isTrustedRenderer } from './window';
import { assertPackFile } from './services/packSecurity';
import { findResourceReferences, planResourceRename } from './services/resourceRename';
import type { ResourceEdit } from '@shared/resourceTools';
import { importPack } from './services/packImporter';
import { installPackToResourcePacks } from './services/hotInstall';
import { VersionService } from './services/versionService';
import { HomeService } from './services/homeService';
import { PlayerWorkspaceService } from './services/playerWorkspace';
import { exportPlayerPack } from './services/playerExport';
import { LogService } from './services/logService';
import { UpdateService } from './services/updateService';
import { ensureOfficialClientJar } from './services/minecraftService';
import { DEFAULT_USER_DATA_DIR, changeDataDirectory, consumeDataDirWarning, hasExplicitUserDataDir, isSameDataPath } from './services/dataDir';
import { flushWindowState } from './services/windowState';
import { pathExists, writeFileAtomic } from './utils/fsx';
import { packThumbnail } from './utils/thumbnail';

/**
 * Flushes window geometry and relaunches with the exact same command line.
 * The delay lets the renderer receive the IPC result / warning toast first.
 */
function scheduleRelaunch(delayMs: number): void {
  setTimeout(() => {
    try {
      flushWindowState();
    } catch (err) {
      console.warn('[app] 重启前保存窗口状态失败', err);
    }
    app.relaunch({ args: process.argv.slice(1) });
    app.exit(0);
  }, delayMs);
}

/** Default `resourcepacks` folder of the vanilla launcher, if present. */
function detectResourcePacksDir(): string | null {
  const candidates = [
    path.join(app.getPath('appData'), '.minecraft'),
    path.join(app.getPath('home'), '.minecraft'),
  ];
  for (const minecraftDir of candidates) {
    try {
      if (!fs.existsSync(minecraftDir)) continue;
      const packs = path.join(minecraftDir, 'resourcepacks');
      // The game creates this folder on first launch; we can create it on install.
      return packs;
    } catch {
      /* ignore */
    }
  }
  return null;
}

/** Windows process names used by the classic and NT QQ clients. */
function detectQqRunning(): Promise<boolean> {
  if (process.platform !== 'win32') return Promise.resolve(false);
  return new Promise((resolve) => {
    execFile(
      'tasklist',
      ['/FO', 'CSV', '/NH'],
      { windowsHide: true, timeout: 3000, maxBuffer: 2 * 1024 * 1024 },
      (error, stdout) => {
        if (error) {
          resolve(false);
          return;
        }
        resolve(/\b(?:QQ|QQNT|QQProtect|QQScLauncher)\.exe\b/i.test(stdout));
      },
    );
  });
}

/**
 * Opens the QQ group card when QQ is running; otherwise copies the group number
 * so the renderer can tell the user to search for it manually.
 */
async function joinQqGroup(): Promise<QqGroupResult> {
  const running = await detectQqRunning();
  if (running) {
    const url = `mqqapi://card/show_pslcard?src_type=internal&version=1&uin=${QQ_GROUP}&card_type=group&source=qrcode`;
    try {
      await shell.openExternal(url);
      return { group: QQ_GROUP, running: true, opened: true, copied: false };
    } catch (err) {
      console.warn('[qq] 打开 QQ 加群页失败，改为复制群号', err);
    }
  }
  clipboard.writeText(QQ_GROUP);
  return { group: QQ_GROUP, running, opened: false, copied: true };
}

let store: ProjectStore | null = null;
let versionService: VersionService | null = null;
let homeService: HomeService | null = null;
let playerWorkspaceService: PlayerWorkspaceService | null = null;
let logService: LogService | null = null;
let updateService: UpdateService | null = null;
let autoReferenceToken = 0;
let getWindow: () => BrowserWindow | null = () => null;
const detachers: Array<() => void> = [];

export function getVersionService(): VersionService {
  if (!versionService) throw new Error('版本服务尚未初始化');
  return versionService;
}

export function getHomeService(): HomeService {
  if (!homeService) throw new Error('启动页服务尚未初始化');
  return homeService;
}

export function getPlayerWorkspaceService(): PlayerWorkspaceService {
  if (!playerWorkspaceService) throw new Error('玩家工作区服务尚未初始化');
  return playerWorkspaceService;
}

export function getLogService(): LogService {
  if (!logService) throw new Error('日志服务尚未初始化');
  return logService;
}

export function getUpdateService(): UpdateService {
  if (!updateService) throw new Error('更新服务尚未初始化');
  return updateService;
}

/**
 * 导出基岩版包前，读取/刷新 Mojang 官方原版索引。
 *
 * 索引只包含“键 → 路径”的映射 JSON，不缓存任何原版 PNG；失败时静默回退到
 * 内置命名表，导出本身不会因为网络问题失败。
 */
async function getBedrockExportContext(targets: ExportTarget[]): Promise<ExportContext> {
  if (!targets.some((target) => target.edition === 'bedrock')) return {};
  const allowNetwork = process.env.LINGHUE_SMOKE !== '1';
  const bedrockVersions = targets
    .filter((target) => target.edition === 'bedrock')
    .map((target) => target.version)
    .sort(compareBedrockVersions);
  const preference = getHomeService().state().preferences.vanillaSource;
  const result = await loadBedrockVanillaIndex({
    cacheDir: path.join(app.getPath('userData'), 'bedrock-vanilla'),
    fetchImpl: allowNetwork ? (input, init) => net.fetch(input, init) : undefined,
    allowNetwork,
    source: preference,
    minVersion: bedrockVersions[bedrockVersions.length - 1],
  });
  return {
    bedrockVanilla: {
      index: result.index,
      source: result.source,
      updated: result.updated,
      previousVersion: result.previousVersion,
      diff: result.diff,
      error: result.error,
    },
  };
}

export async function initServices(): Promise<void> {
  const userDataDir = app.getPath('userData');
  ProjectStore.setIndexCacheDirectory(path.join(userDataDir, 'file-index-cache'));
  logService = new LogService(userDataDir);
  await logService.init();
  logService.info('app', `LingHue ${APP_VERSION} 启动`, `Electron ${process.versions.electron} · ${process.platform}`);
  const dataDirWarning = consumeDataDirWarning();
  if (dataDirWarning) {
    logService.warn('dataDir', '数据目录引导失败，已回退', dataDirWarning);
  }
  logService.info('dataDir', `当前数据目录：${userDataDir}`);
  versionService = new VersionService(userDataDir);
  await versionService.load();
  homeService = new HomeService(userDataDir, hasExplicitUserDataDir() ? [] : [DEFAULT_USER_DATA_DIR]);
  await homeService.load();
  playerWorkspaceService = new PlayerWorkspaceService(path.join(userDataDir, 'player-workspace'));
  await playerWorkspaceService.load();
  updateService = new UpdateService(userDataDir, APP_VERSION, (input, init) => net.fetch(input, init));
  await updateService.load();
}

/**
 * Refreshes the version/adapter table in the background (at most once per six
 * hours). Keeps future Mojang format changes flowing without a manual click in
 * Settings, while a failed fetch stays silent.
 */
export async function refreshVersionDataInBackground(): Promise<void> {
  if (!versionService) return;
  const updatedAt = Date.parse(versionService.data.updatedAt);
  if (Number.isFinite(updatedAt) && Date.now() - updatedAt < 6 * 60 * 60 * 1000) return;
  try {
    const result = await versionService.update(false);
    if (result.updated) emit({ type: 'versions:updated', source: result.source });
  } catch (error) {
    getLogService().warn('versions', '后台版本/适配规则更新失败', String(error));
  }
}

let pendingUpdate: UpdateDownloadResult | null = null;
let activeDownload: Promise<UpdateDownloadResult> | null = null;
let installing = false;

function canInstallUpdates(): boolean {
  return app.isPackaged && process.platform === 'win32' && process.env.LINGHUE_SMOKE !== '1';
}

/** Recover a verified download after an interrupted exit, before users can start editing. */
export async function resumeUpdateBeforeLaunch(): Promise<boolean> {
  if (!canInstallUpdates()) return false;
  try {
    const service = getUpdateService();
    const local = await service.findNewerLocalInstaller();
    if (!local) return false;
    await service.install(local.filePath, true);
    return true;
  } catch (error) {
    getLogService().warn('update', '无法完成上次更新，继续启动', String(error));
    return false;
  }
}

export function hasUpdateOnQuit(): boolean {
  return !!pendingUpdate && !installing && canInstallUpdates();
}

export async function applyPendingUpdate(restart: boolean): Promise<void> {
  if (!pendingUpdate || installing || !canInstallUpdates()) throw new Error('没有可安装的 Windows 更新');
  installing = true;
  try {
    await getUpdateService().install(pendingUpdate.filePath, restart);
    pendingUpdate = null;
  } catch (error) {
    installing = false;
    getLogService().error('update', '无法安装已下载的更新', String(error));
    throw error;
  }
}

function stageUpdate(info: UpdateInfo): Promise<UpdateDownloadResult> {
  if (activeDownload) return activeDownload;
  if (pendingUpdate) return Promise.resolve(pendingUpdate);
  const service = getUpdateService();
  const release = service.state().info;
  if (!release?.available || release.latestVersion !== info.latestVersion) throw new Error('请重新检查更新');
  if (!canInstallUpdates()) throw new Error('请使用 Windows 安装版进行自动更新');
  getLogService().info('update', '后台下载 v' + release.latestVersion);
  activeDownload = service.download(release, progress => emit({ type: 'update:progress', progress }))
    .then(result => {
      pendingUpdate = result;
      getLogService().info('update', '发布签名和文件摘要已验证，等待重启', result.sha256);
      emit({ type: 'update:downloaded', result });
      return result;
    }).catch(error => {
      const message = error instanceof Error ? error.message : String(error);
      getLogService().error('update', '下载更新失败', message);
      emit({ type: 'update:error', message });
      throw error;
    }).finally(() => { activeDownload = null; });
  return activeDownload;
}

export async function runStartupUpdateCheck(): Promise<void> {
  if (!updateService || !canInstallUpdates() || pendingUpdate || activeDownload) return;
  const state = updateService.state();
  if (!state.preferences.autoCheck) return;
  try {
    const next = await updateService.check();
    const info = next.info;
    if (info?.available && updateService.state().preferences.autoCheck && updateService.shouldOffer(info)) {
      getLogService().info('update', `发现新版本 v${info.latestVersion}（当前 v${info.currentVersion}）`);
      emit({ type: 'update:available', info });
      if (info.asset && info.checksumAsset) await stageUpdate(info);
    } else if (info?.available) {
      getLogService().info('update', `发现新版本 v${info.latestVersion}，但用户已跳过该版本`);
    } else {
      getLogService().info('update', `已是最新版本 v${info?.latestVersion ?? APP_VERSION}`);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    getLogService().warn('update', '启动时检查更新失败（已忽略）', message);
  }
}

function reportPackWarning(message: string): void {
  getLogService().warn('project', '材质包安全提醒', message);
  emit({ type: 'pack:security-warning', message });
}

function emit(event: AppEvent): void {
  const win = getWindow();
  if (win && !win.isDestroyed()) win.webContents.send(IPC.event, event);
}

function requireStore(): ProjectStore {
  if (!store) throw new Error('尚未打开项目');
  return store;
}

function detachStoreEvents(): void {
  while (detachers.length) {
    const off = detachers.pop();
    try {
      off?.();
    } catch {
      /* ignore */
    }
  }
}

let monitor: ProjectMonitor | undefined;

async function verifyProject(current: ProjectStore): Promise<void> {
  if (store !== current) throw Error('项目已切换，请重试');
  if (monitor) await monitor.verify();
  else if (current.indexCheckPending) await current.reconcileIndex();
  if (current.indexCheckPending || current.partialIndex || store !== current) {
    throw Error('项目文件尚未核对完毕，请重试。');
  }
}

function attachStoreEvents(target: ProjectStore, reopening = false): void {
  detachStoreEvents();
  const check = new ProjectMonitor(target, event => {
    if (store === target) emit(event);
  }, () => {
    if (reopening && store === target) {
      void recordSession(target);
      // A mirror is prepared on demand when the user changes edition. Opening
      // an existing Java pack never needs to inspect its entire Bedrock mirror.
    }
  });
  monitor = check;
  const win = getWindow();
  const onFocus = () => check.focus();
  win?.on('focus', onFocus);
  detachers.push(() => {
    win?.removeListener('focus', onFocus);
    check.close();
    if (monitor === check) monitor = undefined;
  });
  check.start();
  detachers.push(target.on('changed', () => emit({ type: 'project:changed' })));
  detachers.push(target.on('autosaved', (at) => emit({ type: 'project:autosaved', at: String(at) })));
  detachers.push(target.on('save-failed', (message) => emit({ type: 'project:save-failed', message: String(message) })));
  updateWindowTitle(target);
}

function updateWindowTitle(target: ProjectStore | null): void {
  const win = getWindow();
  if (!win) return;
  if (!target) {
    win.setTitle('灵织绘梦 · 材质工坊 — LingHue');
    return;
  }
  const dirty = target.dirty ? ' •' : '';
  win.setTitle(`${target.config.name}${dirty} — 灵织绘梦 · 材质工坊`);
}

async function openWorkspace(folder: string) {
  const resolved = path.resolve(folder);
  if (store && path.relative(store.filePath, resolved) === '') {
    return store.sessionInfo({fast: true});
  }
  const incoming = await ProjectStore.open(resolved, {onPackWarning: reportPackWarning, deferIndexCheck: true});
  try {
    const info = await incoming.sessionInfo({fast: true});
    await closeCurrent();
    store = incoming;
    attachStoreEvents(incoming, true);
    scheduleMinecraftReference(incoming);
    return info;
  } catch (error) {
    await incoming.close();
    throw error;
  }
}

async function closeCurrent(): Promise<void> {
  detachStoreEvents();
  if (store) {
    const closing = store;
    store = null;
    await closing.close();
  }
}

/**
 * Adds the currently open project to the launch page's recent list. Failure is
 * logged only: a broken recent list must never block opening a project.
 */
async function recordSession(target: ProjectStore): Promise<void> {
  try {
    const info = target;
    // 工作模式镜像只是原项目的派生视图：不要把 `.linghue/work-modes/...`
    // 作为独立项目塞进启动页最近列表，避免出现难以理解的重复条目。
    if (info.config.modePairPath) return;
    const prefs = getHomeService().state().preferences;
    const exportTargets = info.config.settings.exportTargets;
    const javaVersion =
      exportTargets.find((entry) => entry.edition === 'java')?.version ?? prefs.defaultJavaVersion;
    const bedrockVersion =
      exportTargets.find((entry) => entry.edition === 'bedrock')?.version ?? prefs.defaultBedrockVersion;
    await getHomeService().record({
      path: info.filePath,
      name: info.config.name,
      javaVersion,
      bedrockVersion,
      packFormat: info.packFormat,
      fileCount: info.listFiles().length,
      thumbnail: packThumbnail(info.filePath),
    });
  } catch (err) {
    console.error('[home] 记录最近项目失败：', err);
  }
}

/**
 * 打开 / 新建 / 导入 / 另存为时准备另一模式的工作目录。
 *
 * 只创建 `.linghue/work-modes/<target>` 目录、配置与转换记录，不转换内容；
 * 失败仅记日志：工作目录建不出来不能阻止项目本身打开。
 */
async function prepareWorkModeWorkspace(target: ProjectStore): Promise<void> {
  try {
    const info = await ensureWorkModeWorkspace(target, getVersionService().data);
    getLogService().info(
      'work-mode',
      `工作模式工作目录就绪：${info.target} ${info.record.status}`,
      info.path,
    );
  } catch (error) {
    getLogService().warn(
      'work-mode',
      '准备工作模式工作目录失败',
      error instanceof Error ? error.message : String(error),
    );
  }
}

interface ResolvedExportStore {
  store: ProjectStore;
  /** 为导出临时打开 / 转换出的派生 store；为 true 时调用方负责关闭。 */
  owned: boolean;
  /** 复用 / 转换产生的非致命提示（源已变化、D9 跳过等）。 */
  warnings: string[];
}

/**
 * 解析导出目标模式实际要用的 store。
 *
 * - 当前已是目标模式：直接用当前 store（不拥有，不关闭）；
 * - 否则复用 / 转换目标模式工作目录，返回的 store 需要调用方关闭。
 */
async function resolveExportStore(
  current: ProjectStore,
  edition: Edition,
  exportContext?: ExportContext,
): Promise<ResolvedExportStore> {
  await verifyProject(current);
  if (current.workMode === edition) {
    return { store: current, owned: false, warnings: [] };
  }
  const result = await ensureWorkModeStore(
    current,
    edition,
    getVersionService().data,
    exportContext,
  );
  const log = getLogService();
  log.info(
    'work-mode',
    `导出${result.reused ? '复用' : '生成'} ${edition} 工作目录`,
    result.store.filePath,
  );
  for (const warning of result.warnings) log.warn('work-mode', warning);
  return { store: result.store, owned: result.store !== current, warnings: result.warnings };
}

interface ExportStoreResolution {
  storeFor: (target: ExportTarget) => ProjectStore | undefined;
  /** 关闭所有 owned 的派生 store；当前项目 store 永不关闭。 */
  closeOwned: () => Promise<void>;
  /** 所有目标模式解析时的提示（去重）。 */
  warnings: string[];
}

/** 关闭导出过程中临时打开的工作目录 store（失败只记日志）。 */
async function closeDerivedStores(stores: readonly ProjectStore[]): Promise<void> {
  for (const derived of stores) {
    try {
      await derived.close();
    } catch (error) {
      getLogService().warn(
        'work-mode',
        '关闭导出用工作目录失败',
        error instanceof Error ? error.message : String(error),
      );
    }
  }
}

/**
 * 为一次校验 / 批量导出预解析所有目标模式的 store：同一个 edition 只解析一次。
 * 解析失败时先关闭已打开的派生 store，再把错误抛给 IPC / UI。
 */
async function resolveExportStores(
  current: ProjectStore,
  editions: readonly Edition[],
  exportContext?: ExportContext,
): Promise<ExportStoreResolution> {
  const stores = new Map<Edition, ProjectStore>();
  const owned: ProjectStore[] = [];
  const warnings: string[] = [];
  try {
    for (const edition of new Set(editions)) {
      const resolved = await resolveExportStore(current, edition, exportContext);
      stores.set(edition, resolved.store);
      if (resolved.owned) owned.push(resolved.store);
      warnings.push(...resolved.warnings);
    }
  } catch (error) {
    await closeDerivedStores(owned);
    throw error;
  }
  return {
    storeFor: (target) => stores.get(target.edition),
    closeOwned: () => closeDerivedStores(owned),
    warnings: [...new Set(warnings)],
  };
}

const activeInvocations = new Set<Promise<unknown>>();
let exclusiveInvocation: Promise<unknown> | null = null;

// Register every request through the same sender checks and project-operation queue.
function handle<T>(channel: IpcChannel, fn: (...args: never[]) => Promise<T>, exclusive = false): void {
  ipcMain.handle(channel, async (event: Electron.IpcMainInvokeEvent, ...args: unknown[]): Promise<T> => {
    if (!isTrustedRenderer(event, getWindow())) throw new Error('调用来源未经授权');
    while (exclusiveInvocation) await exclusiveInvocation.catch(() => undefined);

    const run = async (): Promise<T> => {
      if (!isTrustedRenderer(event, getWindow())) throw new Error('调用来源未经授权');
      updateWindowTitle(store);
      return (fn as unknown as (...a: unknown[]) => Promise<T>)(...args);
    };
    const invocation = exclusive ? Promise.allSettled(activeInvocations).then(run) : run();
    if (exclusive) exclusiveInvocation = invocation;
    else activeInvocations.add(invocation);
    try {
      return await invocation;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      // Optional files (e.g. `*.png.mcmeta`) are probed with read-file; ENOENT is
      // a normal answer for those, so keep the log clean.
      if (!/ENOENT/.test(message)) console.error('[ipc]', message);
      throw new Error(message);
    } finally {
      if (exclusiveInvocation === invocation) exclusiveInvocation = null;
      activeInvocations.delete(invocation);
    }
  });
}

/**
 * Normalizes the new-project dialog's compatibility range. Both bounds must be
 * finite numbers; anything else is treated as "no explicit range".
 */
function normalizeSupportedFormats(
  value: CreateProjectOptions['supportedFormats'],
): PackFormatRange | null {
  if (!value || typeof value !== 'object') return null;
  const { min, max } = value;
  if (typeof min !== 'number' || !Number.isFinite(min)) return null;
  if (typeof max !== 'number' || !Number.isFinite(max)) return null;
  return { min: Math.min(min, max), max: Math.max(min, max) };
}

/**
 * After a project is opened, pull the official vanilla client jar from Mojang's
 * download hosts in the background. The project session returns immediately;
 * the jar is cached in `<userData>/minecraft` so later projects reuse it.
 */
function scheduleMinecraftReference(target: ProjectStore): void {
  // 基岩工作模式的项目不是 Java 材质包，原版 jar 参考对它没有意义：跳过。
  if (target.workMode === 'bedrock') return;
  // Screenshot smoke runs must stay deterministic and offline.
  if (process.env.LINGHUE_SMOKE === '1') return;
  const token = ++autoReferenceToken;
  setTimeout(() => {
    void (async () => {
      let started = false;
      try {
        if (token !== autoReferenceToken || store !== target) return;
        if (await target.referenceSummary()) return;
        const preferred =
          target.config.settings.exportTargets.find((entry) => entry.edition === 'java')?.version ?? '';
        const cacheDir = path.join(app.getPath('userData'), 'minecraft');
        const source = getHomeService().state().preferences.vanillaSource;
        const jar = await ensureOfficialClientJar(
          preferred,
          cacheDir,
          (input, init) => net.fetch(input, init),
          (progress) => {
            if (token !== autoReferenceToken || store !== target) return;
            emit({
              type: 'reference:auto-progress',
              received: progress.received,
              total: progress.total,
              message: progress.message,
            });
          },
          (version, origin) => {
            if (started || token !== autoReferenceToken || store !== target) return;
            started = true;
            getLogService().info(
              'reference',
              `${origin === 'local' ? '从本机 Java 客户端' : '从 Mojang 官方源'}获取 Minecraft ${version} 原版资源`,
              cacheDir,
            );
            emit({
              type: 'reference:auto-start',
              version,
              sourcePath: origin === 'local' ? '本机 Java 客户端' : 'Mojang 官方下载源',
            });
          },
          undefined,
          { source, env: process.env },
        );
        while (exclusiveInvocation) await exclusiveInvocation.catch(() => undefined);
        if (token !== autoReferenceToken || store !== target) return;
        const importing = reference.importReference(target, 'jar', jar.jarPath, reportPackWarning);
        activeInvocations.add(importing);
        const summary = await importing.finally(() => activeInvocations.delete(importing));
        if (token !== autoReferenceToken || store !== target) return;
        getLogService().info(
          'reference',
          `官方原版资源已导入：Minecraft ${jar.version} · ${summary.fileCount} 个文件`,
          jar.jarPath,
        );
        emit({ type: 'reference:auto-done', fileCount: summary.fileCount, version: jar.version });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        getLogService().warn('reference', '从 Mojang 官方源导入原版资源失败', message);
        if (token === autoReferenceToken && store === target) {
          emit({ type: 'reference:auto-error', message });
        }
      }
    })();
  }, 600);
}

export function registerIpc(windowGetter: () => BrowserWindow | null): void {
  getWindow = windowGetter;

  handle(IPC.appInfo, async () => ({
    appVersion: APP_VERSION,
    electron: process.versions.electron,
    chromium: process.versions.chrome,
    node: process.versions.node,
    platform: process.platform,
    userDataPath: app.getPath('userData'),
    defaultUserDataPath: DEFAULT_USER_DATA_DIR,
    customDataDir: !isSameDataPath(app.getPath('userData'), DEFAULT_USER_DATA_DIR),
    appName: '灵织绘梦 · 材质工坊',
    documentsPath: app.getPath('documents'),
    minecraftResourcePacksDir: detectResourcePacksDir(),
    logsPath: getLogService().directory,
  }));

  handle(IPC.appJoinQqGroup, async () => joinQqGroup());

  handle(IPC.appSetDataDir, async (target: string | null) => {
    // Persist the latest window geometry first so the migration copies it.
    flushWindowState();
    const result = await changeDataDirectory(target);
    const unchanged = isSameDataPath(result.dataDir, app.getPath('userData'));
    const log = getLogService();
    if (unchanged) {
      log.info('dataDir', '数据位置未变化，无需重启', result.dataDir);
      return result;
    }
    log.info(
      'dataDir',
      `数据位置已切换：${result.dataDir}`,
      `复制 ${result.copied.length} 项${result.failed.length > 0 ? `；失败 ${result.failed.length} 项：${result.failed.join('、')}` : ''}`,
    );
    if (!result.applied) {
      // Locked files must never silently switch the app to a half-migrated
      // folder: the old location stays active and the renderer lists what failed.
      log.warn(
        'dataDir',
        '部分数据未能复制（文件可能被占用），数据位置未切换',
        result.failed.join('、'),
      );
      return result;
    }
    // Give IPC a moment to deliver the result before the relaunch cuts it off.
    scheduleRelaunch(900);
    return result;
  });

  handle(IPC.dialogOpenProject, async () => {
    const win = getWindow();
    const result = await dialog.showOpenDialog(win!, {
      title: '打开材质包项目（选择 pack 文件夹）',
      properties: ['openDirectory'],
    });
    return result.canceled || !result.filePaths[0] ? null : result.filePaths[0];
  });

  handle(IPC.dialogChooseDirectory, async (title?: string) => {
    const win = getWindow();
    const result = await dialog.showOpenDialog(win!, {
      title: title ?? '选择文件夹',
      properties: ['openDirectory', 'createDirectory'],
    });
    return result.canceled || !result.filePaths[0] ? null : result.filePaths[0];
  });

  handle(IPC.dialogOpenImage, async (defaultPath?: string) => {
    const win = getWindow();
    const result = await dialog.showOpenDialog(win!, {
      title: '选择贴图',
      defaultPath: defaultPath || undefined,
      properties: ['openFile'],
      filters: [{ name: 'PNG 贴图', extensions: ['png'] }],
    });
    return result.canceled || !result.filePaths[0] ? null : result.filePaths[0];
  });

  handle(IPC.dialogOpenLegacy, async () => {
    const win = getWindow();
    const result = await dialog.showOpenDialog(win!, {
      title: '打开旧版 .mcproj 项目（会转换为材质包文件夹）',
      properties: ['openFile'],
      filters: [{ name: 'LingHue 旧版项目', extensions: ['mcproj'] }],
    });
    return result.canceled || !result.filePaths[0] ? null : result.filePaths[0];
  });

  handle(IPC.dialogOpenPack, async (kind: 'zip' | 'jar') => {
    const win = getWindow();
    const result = await dialog.showOpenDialog(win!, {
      title: kind === 'jar' ? '选择 Minecraft jar 或材质包压缩包' : '选择 ZIP 或 MCPACK 材质包',
      properties: ['openFile'],
      filters: [{ name: kind === 'jar' ? 'jar / zip' : 'zip / mcpack', extensions: kind === 'jar' ? ['zip','jar'] : ['zip', 'mcpack'] }],
    });
    return result.canceled || !result.filePaths[0] ? null : result.filePaths[0];
  });

  handle(IPC.dialogOpenAsset, async (kind: ReferenceSourceKind) => {
    const win = getWindow();
    if (kind === 'folder') {
      const result = await dialog.showOpenDialog(win!, {
        title: '选择解包后的资源包文件夹',
        properties: ['openDirectory'],
      });
      return result.canceled || !result.filePaths[0] ? null : result.filePaths[0];
    }
    const extensions = kind === 'jar' ? ['jar', 'zip'] : ['zip', 'jar', 'mcpack'];
    const result = await dialog.showOpenDialog(win!, {
      title: kind === 'jar' ? '选择原版 jar 或资源包' : '选择资源包 zip',
      properties: ['openFile'],
      filters: [{ name: kind === 'jar' ? 'Minecraft jar / 资源包' : '资源包', extensions }],
    });
    return result.canceled || !result.filePaths[0] ? null : result.filePaths[0];
  });

  handle(IPC.dialogOpenPlayerPacks, async (kind: 'archive' | 'folder') => {
    if (kind !== 'archive' && kind !== 'folder') throw new Error(`无效的材质包选择类型：${String(kind)}`);
    const win = getWindow();
    if (kind === 'folder') {
      const result = await dialog.showOpenDialog(win!, {
        title: '选择材质包文件夹（可多选）',
        properties: ['openDirectory', 'multiSelections'],
      });
      return result.canceled ? [] : result.filePaths;
    }
    const result = await dialog.showOpenDialog(win!, {
      title: '选择 Java 材质包 ZIP（可多选）',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: '材质包', extensions: ['zip'] }],
    });
    return result.canceled ? [] : result.filePaths;
  });

  handle(IPC.dialogSaveFile, async (options: SaveFileOptions) => {
    const win = getWindow();
    const result = await dialog.showSaveDialog(win!, {
      title: options.title ?? '保存文件',
      defaultPath: options.defaultPath,
      filters: options.filters,
    });
    return result.canceled || !result.filePath ? null : result.filePath;
  });

  handle(IPC.brushExport, async (request: BrushExportRequest) => {
    const win = getWindow();
    const result = await dialog.showSaveDialog(win!, {
      title: '导出画笔',
      defaultPath: request.defaultName,
      filters: [
        { name: 'LingHue 画笔库', extensions: ['lhbrush'] },
        { name: 'JSON', extensions: ['json'] },
      ],
    });
    if (result.canceled || !result.filePath) return null;
    // The brush library is plain JSON text; write it straight to the path the
    // user picked (outside the project root, so project.writeFile cannot help).
    await writeFileAtomic(result.filePath, request.data);
    return result.filePath;
  });

  handle(IPC.brushImport, async (): Promise<BrushImportResult | null> => {
    const win = getWindow();
    const result = await dialog.showOpenDialog(win!, {
      title: '导入画笔',
      properties: ['openFile'],
      filters: [{ name: 'LingHue 画笔库', extensions: ['lhbrush', 'json'] }],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    const filePath = result.filePaths[0];
    const data = await fs.promises.readFile(filePath, 'utf8');
    return { path: filePath, data };
  });

  handle(IPC.projectCreate, async (dirPath: string, name: string, options: CreateProjectOptions = {}) => {
    await closeCurrent();
    const prefs = getHomeService().state().preferences;
    const workMode: Edition = options.workMode === 'bedrock' ? 'bedrock' : 'java';
    const javaVersion = options.javaVersion?.trim() || prefs.defaultJavaVersion;
    const bedrockVersion = options.bedrockVersion?.trim() || prefs.defaultBedrockVersion;
    const packFormat = getVersionService().findJava(javaVersion)?.packFormat ?? 46;

    // 新建项目时把描述传给 create，基岩项目直接写进 manifest.json。
    const description = options.description?.trim() ?? '';
    const packDescription = description || `${name} — made with LingHue`;
    store = await ProjectStore.create(dirPath, name, packFormat, {
      workMode,
      description,
      bedrockVersion,
    });

    const exportTargets = [
      { edition: 'java' as const, version: javaVersion },
      { edition: 'bedrock' as const, version: bedrockVersion },
    ];

    if (workMode === 'bedrock') {
      // 基岩项目没有 pack.mcmeta：只把描述 / 工作模式 / 导出目标写进 config。
      await store.updateConfig({
        description,
        workMode: 'bedrock',
        settings: { ...store.config.settings, exportTargets },
      });
    } else {
      // New projects start with the launch-page target versions so the first
      // export matches what the user picked on the welcome screen, and keep the
      // description the user typed in the dialog.
      await store.updateConfig({
        description,
        workMode: 'java',
        java: { description: packDescription },
        settings: { ...store.config.settings, exportTargets },
      });

      // An explicit compatibility range is written to pack.mcmeta together with
      // the effective description; without a range nothing is added.
      const supportedFormats = normalizeSupportedFormats(options.supportedFormats);
      if (supportedFormats || description) {
        const meta = withSupportedFormats(store.packMeta, supportedFormats);
        await store.updatePackMeta({
          ...meta,
          pack: { ...meta.pack, description: packDescription },
        });
      }
    }

    store.markClean();
    // 导出目标已写入 config：现在准备另一模式的工作目录（失败不阻止新建）。
    await prepareWorkModeWorkspace(store);
    attachStoreEvents(store);
    await recordSession(store);
    scheduleMinecraftReference(store);
    return store.sessionInfo();
  });

  handle(IPC.projectOpen, async (dirPath: string) => openWorkspace(dirPath), true);

  handle(IPC.projectSwitchWorkMode, async (mode: Edition, activePath?: string): Promise<WorkModeSwitchResult> => {
    const current = requireStore();
    const target: Edition = mode === 'bedrock' ? 'bedrock' : 'java';
    if (current.workMode === target) {
      // 同模式：不重新打开项目，避免丢掉当前编辑状态。
      return {
        path: current.filePath,
        mode: current.workMode,
        info: await current.sessionInfo(),
        warnings: [],
      };
    }
    await verifyProject(current);
    const result = await switchProjectWorkMode(current, target, activePath, getVersionService().data);
    await closeCurrent();
    store = result.store;
    attachStoreEvents(store);
    await recordSession(store);
    scheduleMinecraftReference(store);
    getLogService().info(
      'project',
      `工作模式已切换：${target} → ${store.filePath}`,
      result.warnings.length > 0 ? result.warnings.join('\n') : undefined,
    );
    return {
      path: store.filePath,
      mode: store.workMode,
      info: await store.sessionInfo(),
      warnings: result.warnings,
    };
  });

  handle(IPC.projectImport, async (request: PackImportRequest) => {
    const previous = store;
    const source = request.kind === 'drop' ? { ...request, destination: app.getPath('documents') } : request;
    const imported = await importPack(source, (progress) => {
      emit({ type: 'reference:progress', done: progress.done, total: progress.total, message: progress.message });
    }, reportPackWarning);
    await prepareWorkModeWorkspace(imported);
    if (store !== previous) {
      await imported.close();
      throw new Error('当前项目已切换，导入的项目保存在 ' + imported.filePath);
    }
    await closeCurrent();
    store = imported;
    attachStoreEvents(store);
    await recordSession(store);
    scheduleMinecraftReference(store);
    return store.sessionInfo();
  });

  handle(IPC.projectHotInstall, async (mode: 'junction' | 'copy', resourcePacksDir?: string): Promise<HotInstallResult> => {
    const current = requireStore();
    await verifyProject(current);
    const root = resourcePacksDir ? path.resolve(resourcePacksDir) : detectResourcePacksDir();
    if (!root) {
      throw new Error('未找到 .minecraft/resourcepacks 目录，请手动选择资源包文件夹');
    }
    return installPackToResourcePacks(current.filePath, root, mode);
  });

  handle(IPC.projectClose, async () => {
    await closeCurrent();
    updateWindowTitle(null);
  }, true);

  handle(IPC.projectSave, async () => {
    const current = requireStore();
    await current.save();
    updateWindowTitle(current);
    return current.sessionInfo();
  });

  handle(IPC.projectSaveAs, async (filePath: string) => {
    const current = requireStore();
    await verifyProject(current);
    await current.saveAs(filePath);
    attachStoreEvents(current);
    // SaveAs 会清掉 work-modes：重新登记 pending 工作目录。
    await prepareWorkModeWorkspace(current);
    updateWindowTitle(current);
    await recordSession(current);
    return current.sessionInfo();
  });

  handle(IPC.projectInfo, async () => (store ? store.sessionInfo() : null));

  handle(IPC.projectListFiles, async () => requireStore().listFiles());

  handle(IPC.projectReadFile, async (relPath: string) => {
    const data = await requireStore().readFile(relPath);
    return data;
  });

  const tails = new WeakMap<ProjectStore, GameLogTail>();
  handle(IPC.selectGameLog, async (root: string) => {
    const current = requireStore();
    if (root !== current.root) throw Error('项目已切换');
    const result = await dialog.showOpenDialog(getWindow()!, {
      title: '跟踪游戏日志 · 只读取选择后新增的内容', properties: ['openFile'],
      filters: [{ name: '游戏日志', extensions: ['log', 'txt'] }],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    const tail = new GameLogTail(result.filePaths[0]);
    await tail.start();
    tails.set(current, tail);
    return path.basename(result.filePaths[0]);
  });
  handle(IPC.pollGameLog, async (root: string) => {
    const current = requireStore();
    if (root !== current.root) throw Error('项目已切换');
    return tails.get(current)?.poll() ?? '';
  });
  handle(IPC.textureSource, async (root: string, file: string, kind: 'saved' | 'draft', data?: Uint8Array | null) =>
    textureSource(requireStore(), root, file, kind, data), true);
  handle(IPC.assetNames, async (root: string) => {
    const current = requireStore();
    if (root !== current.root) throw Error('项目已切换');
    const paths = new Set([...current.listFiles(), ...await reference.listReferenceFiles(current)].map(f => f.path));
    return Object.fromEntries(await resolveChangeReportNames(current, [...paths]));
  });
  handle(IPC.saveTextureGif, async (name: string, data: Uint8Array) => {
    if (!(data instanceof Uint8Array) || !/^GIF8[79]a/.test(Buffer.from(data.subarray(0, 6)).toString('ascii'))) throw Error('GIF 数据无效');
    const result = await dialog.showSaveDialog(getWindow()!, {
      title: '导出 GIF 动画', defaultPath: path.basename(name), filters: [{ name: 'GIF', extensions: ['gif'] }],
    });
    if (result.canceled || !result.filePath) return null;
    if (!/\.gif$/i.test(result.filePath)) throw Error('请选择 .gif 文件');
    await writeFileAtomic(result.filePath, data);
    return result.filePath;
  });

  handle(IPC.vanillaUi, async (file: string, refresh?: boolean) => {
    if (requireStore().workMode !== 'bedrock') throw Error('请先切换到基岩版项目');
    return readVanillaUi(file, {
      source: getHomeService().state().preferences.vanillaSource,
      cache: path.join(app.getPath('userData'), 'bedrock-ui'),
      fetch: process.env.LINGHUE_SMOKE === '1' ? undefined : (url, init) => net.fetch(url, init),
      refresh,
    });
  });

  handle(IPC.projectWriteFile, async (relPath: string, data: Uint8Array, guard?: import('@shared/types').TextWriteGuard) => {
    const current = requireStore();
    const entry = await current.writeFile(relPath, new Uint8Array(data), guard);
    updateWindowTitle(current);
    return entry;
  });

  handle(IPC.projectImportFile, async (sourcePath: string, targetPath: string) => {
    if (!/\.png$/i.test(sourcePath)) throw new Error('只能导入 .png 贴图');
    const current = requireStore();
    const data = new Uint8Array(await fs.promises.readFile(sourcePath));
    const entry = await current.writeFile(targetPath, data);
    await current.setProgress(targetPath, 'modified');
    updateWindowTitle(current);
    return entry;
  });

  handle(IPC.projectDeleteFile, async (relPath: string) => {
    const current = requireStore();
    await current.deleteFile(relPath);
    updateWindowTitle(current);
  });

  handle(IPC.projectRenameFile, async (from: string, to: string) => requireStore().renameFile(from, to));

  handle(IPC.maintenance, async (root: string, request: MaintenanceRequest) => {
    const current = requireStore();
    if (root !== current.root) throw Error('项目已切换，请重新扫描。');
    if (request.type !== 'pick' && request.type !== 'official') await verifyProject(current);
    switch (request.type) {
      case 'pick': {
        const folder = request.kind === 'folder';
        const result = await dialog.showOpenDialog(getWindow()!, {
          title: folder ? '选择材质包根目录' : '选择资源包或客户端文件',
          properties: [folder ? 'openDirectory' : 'openFile', ...(request.multiple ? ['multiSelections' as const] : [])],
          filters: folder ? undefined : [{ name: '材质包 / 客户端', extensions: ['zip', 'jar', 'mcpack'] }],
        });
        return result.canceled ? [] : result.filePaths;
      }
      case 'official': {
        if (current.workMode !== 'java' || !getVersionService().data.java.some(v => v.id === request.version)) {
          throw Error('请选择有效的 Java 版本。');
        }
        const source = process.env.LINGHUE_SMOKE === '1' ? 'local' : getHomeService().state().preferences.vanillaSource;
        const result = await ensureOfficialClientJar(request.version, path.join(app.getPath('userData'), 'minecraft'),
          (input, init) => net.fetch(input, init), undefined, undefined, undefined, { source, env: process.env });
        if (result.version !== request.version) throw Error('未找到指定客户端 ' + request.version + '，请手动选择文件。');
        return result.jarPath;
      }
      case 'scanSync':
      case 'sync': {
        const version = current.config.settings.exportTargets.find(t => t.edition === 'bedrock')?.version ?? '1.21.0';
        return maintainSync(current, request, getVersionService().data,
          await getBedrockExportContext([{ edition: 'bedrock', version }]));
      }
      case 'scanMerge':
      case 'merge': return maintainMerge(current, request);
      case 'scanUpgrade':
      case 'upgrade': return maintainUpgrade(current, request);
      case 'size': return analyzePackSize(current);
      case 'history': return listMaintenanceHistory(current);
      case 'undo': return undoMaintenance(current, request.id);
      default: throw Error('未知的资源维护操作。');
    }
  }, true);

  handle(IPC.projectResourceEdits, async (root: string, edits: ResourceEdit[]) => {
    const current = requireStore();
    if (root !== current.root) throw new Error('项目已切换');
    await current.applyResourceEdits(edits);
  }, true);
  handle(IPC.projectResourceRenamePreview, async (root: string, from: string, name: string) => {
    const current = requireStore();
    if (root !== current.root) throw new Error('项目已切换');
    await verifyProject(current);
    return (await planResourceRename(current, from, name)).preview;
  });
  handle(IPC.projectResourceRename, async (root: string, from: string, name: string, revision: string) => {
    const current = requireStore();
    if (root !== current.root) throw new Error('项目已切换');
    await verifyProject(current);
    const { preview, edits } = await planResourceRename(current, from, name);
    if (preview.revision !== revision || preview.warnings.length) throw new Error('引用或目标文件已变化，请重新检查');
    await current.applyResourceRename(edits, preview.moves);
    return preview.to;
  }, true);
  handle(IPC.projectResourceReferences, async (root: string, path: string) => {
    const current = requireStore();
    if (root !== current.root) throw new Error('项目已切换');
    await verifyProject(current);
    return findResourceReferences(current, path);
  });
  handle(IPC.projectResourceRenameUndo, async (root: string) => {
    const current = requireStore();
    if (root !== current.root) throw new Error('项目已切换');
    await verifyProject(current);
    return current.undoResourceRename();
  }, true);
  handle(IPC.projectResourceRenameUndoPaths, async (root: string) => {
    const current = requireStore();
    if (root !== current.root) throw new Error('项目已切换');
    return current.resourceRenameUndoPaths();
  });

  handle(IPC.projectUpdateConfig, async (patch: Partial<ProjectConfig>) => {
    const current = requireStore();
    const previousJava = current.config.settings.exportTargets.find((t) => t.edition === 'java')?.version;
    const config = await current.updateConfig(patch);
    const nextJava = config.settings.exportTargets.find((t) => t.edition === 'java')?.version;
    if (nextJava && nextJava !== previousJava && current.workMode === 'java') {
      // Keep the on-disk pack.mcmeta valid so F3+T picks the pack up after a
      // target-version switch (hot testing relies on this). 基岩项目没有
      // pack.mcmeta，跳过同步。
      const entry = getVersionService().findJava(nextJava);
      if (entry) {
        await current.syncPackFormat(entry.packFormat, entry.packFormatMinor);
        return current.config;
      }
    }
    return config;
  });

  handle(IPC.projectUpdatePackMeta, async (meta: PackMeta) => {
    const current = requireStore();
    await current.updatePackMeta(meta);
    return current.sessionInfo();
  });

  handle(IPC.projectCreateFolder, async (relPath: string) => {
    const current = requireStore();
    await current.createFolder(relPath);
    getLogService().info('project', `新建文件夹：${relPath}`);
    return current.sessionInfo();
  });

  handle(IPC.projectSetProgress, async (relPath: string, state: ProgressState) => requireStore().setProgress(relPath, state));

  handle(IPC.projectSetProgressBulk, async (entries: Array<{ path: string; state: ProgressState }>) => requireStore().setProgressBulk(entries));

  handle(IPC.snapshotCreate, async (note?: string, onlyIfChanged = false) => {
    const current = requireStore();
    await verifyProject(current);
    const meta = await snapshots.createSnapshot(current, note ?? '', onlyIfChanged);
    if (!meta) return null;
    getLogService().info(
      'snapshot',
      `快照已创建：${meta.id}`,
      `${meta.fileCount} 个文件 · ${meta.totalBytes} 字节${meta.note ? ` · ${meta.note}` : ''}`,
    );
    updateWindowTitle(store);
    return meta;
  });

  handle(IPC.snapshotList, async () => snapshots.listSnapshots(requireStore()));

  handle(IPC.snapshotDiff, async (snapshotId: string) => {
    const current = requireStore();
    await verifyProject(current);
    return snapshots.diffSnapshot(current, snapshotId);
  });

  handle(IPC.snapshotRestoreAll, async (snapshotId: string) => {
    const current = requireStore();
    await verifyProject(current);
    await snapshots.restoreAll(current, snapshotId);
    updateWindowTitle(current);
    return current.sessionInfo();
  }, true);

  handle(IPC.snapshotRestoreFile, async (snapshotId: string, relPath: string) => snapshots.restoreFile(requireStore(), snapshotId, relPath));

  handle(IPC.snapshotReadFile, async (snapshotId: string, relPath: string) => snapshots.readSnapshotFile(requireStore(), snapshotId, relPath));

  handle(IPC.snapshotDelete, async (snapshotId: string) => snapshots.deleteSnapshot(requireStore(), snapshotId));

  handle(IPC.snapshotExportReport, async (snapshotId: string, format: 'csv' | 'html') => {
    const current = requireStore();
    const win = getWindow();
    const result = await dialog.showSaveDialog(win!, {
      title: '导出差异报告',
      defaultPath: path.join(
        app.getPath('documents'),
        `${current.config.name}-diff-${snapshotId}.${format}`,
      ),
      filters: [{ name: format.toUpperCase(), extensions: [format] }],
    });
    if (result.canceled || !result.filePath) return { outputPath: null, written: false };
    await verifyProject(current);
    await snapshots.exportReport(current, snapshotId, format, result.filePath);
    return { outputPath: result.filePath, written: true };
  });

  handle(IPC.exportValidate, async (targets: ExportTarget[], mode: ExportMode) => {
    const current = requireStore();
    // 工作模式下导出到另一模式：按目标模式解析 store，校验语义与导出保持一致。
    // 先取基岩原版索引，第一次生成工作目录时也能用上动态索引。
    const context = await getBedrockExportContext(targets);
    const resolution = await resolveExportStores(
      current,
      targets.map((target) => target.edition),
      context,
    );
    try {
      const validation = await exportEngine.validateExport(
        current,
        targets,
        mode,
        getVersionService().data,
        context,
        resolution.storeFor,
      );
      if (resolution.warnings.length > 0) {
        const warnings: ValidationIssue[] = resolution.warnings.map((message) => ({
          severity: 'warning',
          code: 'work-mode.workspace',
          message,
        }));
        validation.issues = [...validation.issues, ...warnings];
      }
      return validation;
    } finally {
      await resolution.closeOwned();
    }
  });

  handle(IPC.exportRun, async (request: ExportRequest) => {
    const current = requireStore();
    const win = getWindow();
    let outputPath = request.outputPath;
    if (!outputPath) {
      const prefix = versionedPackName(current.config.name, current.config.packVersion);
      const suffix = `${prefix}-${request.target.edition}-${request.target.version}`;
      const extension = exportEngine.exportArchiveExtension(request.target.edition);
      const filter =
        request.target.edition === 'bedrock'
          ? { name: 'Minecraft 基岩版资源包', extensions: ['mcpack'] }
          : { name: 'ZIP', extensions: ['zip'] };
      const result = await dialog.showSaveDialog(win!, {
        title: '导出材质包',
        defaultPath: path.join(app.getPath('documents'), `${suffix}.${extension}`),
        filters: [filter],
      });
      if (result.canceled || !result.filePath) throw new Error('已取消导出');
      outputPath = result.filePath;
    }
    // 默认文件名仍沿用当前项目的名称 / 包版本；实际打包用目标模式的工作目录 store。
    const context = await getBedrockExportContext([request.target]);
    const resolved = await resolveExportStore(current, request.target.edition, context);
    try {
      const result = await exportEngine.runExport(resolved.store, {
        ...request, outputPath, snapshotBaselineId: resolved.store === current ? request.snapshotBaselineId : undefined,
      }, getVersionService().data, (progress) => {
        emit({
          type: 'export:progress',
          target: request.target,
          done: progress.done,
          total: progress.total,
          message: progress.message,
        });
      }, context);
      getLogService().info(
        'export',
        `导出完成：${request.target.edition} ${request.target.version} → ${result.outputPath}`,
        `${result.fileCount} 个文件 · ${result.bytes} 字节`,
      );
      if (result.changeReportPath) {
        getLogService().info('export', `变更说明已生成：${result.changeReportPath}`);
      }
      if (result.changeReportError) {
        getLogService().warn('export', `变更说明生成失败：${result.changeReportError}`, result.outputPath);
      }
      for (const message of resolved.warnings) {
        result.issues.push({ severity: 'warning', code: 'work-mode.workspace', message });
      }
      return result;
    } finally {
      // 只关闭为导出临时打开 / 转换出的派生 store；当前项目 store 永不关闭。
      if (resolved.owned) await resolved.store.close().catch(() => undefined);
    }
  });

  handle(IPC.exportBatchRun, async (request: BatchExportRequest) => {
    const current = requireStore();
    const log = getLogService();
    log.info(
      'export',
      `开始多版本导出：${request.targets.length} 个目标 → ${request.outputDir}`,
      request.targets.map((target) => `${target.edition} ${target.version}`).join('\n'),
    );
    // 预解析每个目标模式的 store（同一模式只解析一次），变更说明仍由主 store 生成。
    const context = await getBedrockExportContext(request.targets);
    const resolution = await resolveExportStores(
      current,
      request.targets.map((target) => target.edition),
      context,
    );
    try {
      const result = await exportEngine.runBatchExport(
        current,
        request,
        getVersionService().data,
        (target, progress) => {
          emit({
            type: 'export:progress',
            target,
            done: progress.done,
            total: progress.total,
            message: progress.message,
          });
        },
        context,
        resolution.storeFor,
      );
      log.info(
        'export',
        `多版本导出完成：成功 ${result.results.length} / 失败 ${result.failures.length}`,
        [
          ...result.results.map(
            (item) => `${item.target.edition} ${item.target.version} → ${item.outputPath}（${item.fileCount} 个文件）`,
          ),
          ...result.failures.map((item) => `${item.target.edition} ${item.target.version} 失败：${item.message}`),
        ].join('\n'),
      );
      if (result.changeReportPath) {
        log.info('export', `变更说明已生成：${result.changeReportPath}`);
      }
      if (result.changeReportError) {
        log.warn('export', `变更说明生成失败：${result.changeReportError}`, result.outputDir);
      }
      for (const message of resolution.warnings) {
        for (const item of result.results) {
          item.issues.push({ severity: 'warning', code: 'work-mode.workspace', message });
        }
      }
      return result;
    } finally {
      await resolution.closeOwned();
    }
  });

  // -- diagnostics log -------------------------------------------------------

  handle(IPC.logsList, async () => getLogService().list());

  handle(IPC.logsRead, async (name: string, maxLines?: number) => getLogService().read(name, maxLines));

  handle(IPC.logsClear, async () => {
    const removed = await getLogService().clear();
    return { removed };
  });

  handle(IPC.logsOpenDir, async () => {
    const dir = getLogService().directory;
    await shell.openPath(dir);
  });

  handle(IPC.logsWrite, async (request: LogWriteRequest) => {
    getLogService().write(request);
  });

  // -- application updates ---------------------------------------------------

  handle(IPC.updateState, async () => getUpdateService().state());

  handle(IPC.updateCheck, async () => {
    const service = getUpdateService();
    const next = await service.check(true);
    getLogService().info(
      'update',
      next.info?.available
        ? `手动检查：发现 v${next.info.latestVersion}`
        : `手动检查：已是最新版本 v${service.current}`,
    );
    return next;
  });

  handle(IPC.updateSetPreferences, async (patch: Partial<UpdatePreferences>) => getUpdateService().setPreferences(patch));

  handle(IPC.updateSkip, async (version: string) => {
    getLogService().info('update', `用户跳过版本 v${version}`);
    return getUpdateService().skip(version);
  });

  handle(IPC.updateResetSkip, async () => getUpdateService().resetSkip());

  handle(IPC.updateDownload, async (info: UpdateInfo) => stageUpdate(info));

  handle(IPC.updateInstall, async (filePath: string) => {
    if (pendingUpdate?.filePath !== filePath) throw new Error('请选择已验证的更新');
    await applyPendingUpdate(true);
    app.quit();
    return true;
  });

  handle(IPC.updateOpenRelease, async (url: string) => {
    const target = /^https:\/\/github\.com\/Qiuzhidabaobao\/LingHue\//i.test(url)
      ? url
      : 'https://github.com/Qiuzhidabaobao/LingHue/releases';
    await shell.openExternal(target);
  });

  handle(IPC.referenceImport, async (kind: ReferenceSourceKind, sourcePath: string) => {
    const current = requireStore();
    await reference.importReference(current, kind, sourcePath, reportPackWarning);
    return current.sessionInfo();
  });

  handle(IPC.referenceClear, async () => {
    const current = requireStore();
    await reference.clearReference(current);
    return current.sessionInfo();
  });

  handle(IPC.referenceReadFile, async (relPath: string) => reference.readReferenceFile(requireStore(), relPath));

  handle(IPC.referenceListFiles, async () => reference.listReferenceFiles(requireStore()));

  handle(IPC.referenceCopyToProject, async (paths: string[], options?: { overwrite?: boolean }) => {
    const current = requireStore();
    await verifyProject(current);
    return reference.copyReferenceToProject(current, paths, options);
  }, true);

  handle(IPC.versionsGet, async () => getVersionService().data);

  handle(IPC.versionsUpdate, async (force?: boolean) => {
    const result = await getVersionService().update(force);
    if (result.updated) emit({ type: 'versions:updated', source: result.source });
    return result;
  });

  handle(IPC.homeGet, async () => getHomeService().state());

  handle(IPC.homeSetPreferences, async (patch: Partial<HomePreferences>) => getHomeService().setPreferences(patch ?? {}));

  handle(IPC.homeRemoveRecent, async (target: string) => getHomeService().removeRecent(target));

  handle(IPC.homeClearRecents, async () => getHomeService().clearRecents());

  handle(IPC.homeGetSoftwareMode, async () => getHomeService().getSoftwareMode());

  handle(IPC.homeSetSoftwareMode, async (mode: SoftwareWorkMode) => {
    const state = await getHomeService().setSoftwareMode(mode);
    const label = state.mode === 'player' ? '玩家模式' : '创作者模式';
    getLogService().info('app', `软件模式已切换为${label}`);
    return state;
  });

  handle(IPC.playerState, async () => {
    const service = getPlayerWorkspaceService();
    await service.load();
    return service.state();
  });

  handle(IPC.playerImportPacks, async (request: PlayerImportRequest) => {
    const service = getPlayerWorkspaceService();
    const result = await service.importPacks(request, reportPackWarning, (progress) => {
      emit({ type: 'player:import-progress', progress });
    });
    const log = getLogService();
    log.info(
      'player',
      `玩家材质包导入：成功 ${result.imported.length} 个，失败 ${result.failures.length} 个`,
    );
    for (const failure of result.failures) {
      log.warn('player', `玩家材质包导入失败：${failure.sourcePath}`, failure.message);
    }
    return result;
  }, true);

  handle(IPC.playerCatalog, async () => getPlayerWorkspaceService().catalog());

  handle(
    IPC.playerSetSelections,
    async (patch: Record<string, string | string[] | null>) =>
      getPlayerWorkspaceService().setSelections(patch),
    true,
  );

  handle(
    IPC.playerRemovePack,
    async (packId: string) => getPlayerWorkspaceService().removePack(packId),
    true,
  );

  handle(IPC.playerClear, async () => getPlayerWorkspaceService().clear(), true);

  handle(IPC.playerReadFile, async (packId: string, relPath: string) =>
    getPlayerWorkspaceService().readFile(packId, relPath),
  );

  // 原版实体模型回退只依赖官方源与磁盘缓存，无需加载玩家工作区，创作者模式同样可用。
  handle(IPC.playerVanillaEntityModel, async (name: string) =>
    typeof name === 'string' && name.startsWith('minecraft:') ? readJavaModelLayer(app.getPath('userData'), name) :
    getVanillaEntityModelProvider({
      cacheDir: vanillaEntityModelsCacheDir(app.getPath('userData')),
      fetchImpl: (input, init) => net.fetch(input, init),
    }).get(name),
  );

  // 玩家方块图标没有项目「原版参考」，复用同一份官方 Java 客户端缓存补齐父模型与贴图。
  handle(IPC.playerVanillaReferenceInfo, async () => {
    const preferences = getHomeService().state().preferences;
    return getPlayerVanillaReferenceStore().info({
      preferredVersion: preferences.defaultJavaVersion,
      source: preferences.vanillaSource,
      cacheDir: path.join(app.getPath('userData'), 'minecraft'),
      fetchImpl: (input, init) => net.fetch(input, init),
      allowNetwork: process.env.LINGHUE_SMOKE !== '1',
      env: process.env,
    });
  });

  handle(IPC.playerVanillaReferenceFile, async (version: string, filePath: string) =>
    getPlayerVanillaReferenceStore().read(version, filePath),
  );

  handle(IPC.playerExportDefaults, async () =>
    getPlayerWorkspaceService().exportDefaults(getVersionService().data),
  );

  handle(IPC.playerExport, async (request: PlayerExportRequest): Promise<PlayerExportResult | null> => {
    const service = getPlayerWorkspaceService();
    const report = (progress: PlayerExportProgress): void => {
      emit({ type: 'player:export-progress', progress });
    };
    let outputDir = typeof request?.outputDir === 'string' ? request.outputDir.trim() : '';
    if (!outputDir) {
      const win = getWindow();
      report({
        phase: 'preparing',
        message: '请选择导出文件夹…',
        completed: 0,
        total: 0,
        percent: 0,
      });
      const picked = await dialog.showOpenDialog(win!, {
        title: '选择玩家材质包导出文件夹',
        properties: ['openDirectory', 'createDirectory'],
      });
      if (picked.canceled || !picked.filePaths[0]) {
        report({
          phase: 'canceled',
          message: '已取消导出',
          completed: 0,
          total: 0,
          percent: 0,
        });
        return null;
      }
      outputDir = picked.filePaths[0];
    }
    const result = await exportPlayerPack(
      service,
      { ...request, outputDir },
      getVersionService().data,
      report,
    );
    getLogService().info(
      'player',
      `玩家材质包已导出：${result.zipFileName}`,
      result.outputPath,
    );
    return result;
  }, true);

  handle(IPC.shellOpenPath, async (target: string) => {
    const stat = await fs.promises.lstat(target);
    if (!stat.isDirectory()) {
      if (!stat.isFile() || !/.txt$/i.test(target)) {
        throw new Error('材质包安全检查已阻止系统打开：仅支持目录和 TXT 报告');
      }
      assertPackFile(path.basename(target), await fs.promises.readFile(target));
    }
    await shell.openPath(target);
  });

  handle(IPC.shellOpenExternal, async (url: string) => {
    if (!/^https?:\/\//i.test(url)) throw new Error('只允许打开 http(s) 链接');
    await shell.openExternal(url);
  });

  handle(IPC.shellShowItem, async (target: string) => {
    if (await pathExists(target)) shell.showItemInFolder(target);
  });

  handle(IPC.appOpenPath, async (targetPath: string) => openWorkspace(targetPath), true);
}

export async function closeStoreOnQuit(): Promise<void> {
  await closeCurrent();
}
