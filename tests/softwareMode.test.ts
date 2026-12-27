import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { HomePreferences, RecentProjectEntry, SoftwareWorkMode } from '@shared/types';
import {
  DEFAULT_HOME_PREFERENCES,
  HomeService,
  RECENT_PROJECTS_FILE,
} from '@main/services/homeService';

// Temp data lives inside the repository (and is deleted afterwards), matching
// the other HomeService tests so OS temp permissions never matter.
const testsDir = path.dirname(fileURLToPath(import.meta.url));

interface HomeFileShape {
  version: number;
  preferences: HomePreferences;
  recents: RecentProjectEntry[];
  softwareMode?: SoftwareWorkMode;
  softwareModeChosen?: boolean;
}

let tempRoot: string;
let userDataDir: string;
let service: HomeService;

beforeEach(async () => {
  tempRoot = await fs.mkdtemp(path.join(testsDir, '.tmp-software-mode-'));
  userDataDir = path.join(tempRoot, 'user-data');
  service = new HomeService(userDataDir);
});

afterEach(async () => {
  await fs.rm(tempRoot, { recursive: true, force: true });
});

function stateFile(dir = userDataDir): string {
  return path.join(dir, RECENT_PROJECTS_FILE);
}

async function makeProject(name: string): Promise<string> {
  const dir = path.join(tempRoot, 'projects', name);
  await fs.mkdir(dir, { recursive: true });
  return dir;
}

async function writeDisk(file: string, data: unknown): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(data), 'utf8');
}

async function readDisk(dir = userDataDir): Promise<HomeFileShape> {
  return JSON.parse(await fs.readFile(stateFile(dir), 'utf8')) as HomeFileShape;
}

async function freshService(dir = userDataDir, legacyDirs: string[] = []): Promise<HomeService> {
  const next = new HomeService(dir, legacyDirs);
  await next.load();
  return next;
}

function legacyEntry(projectPath: string, name = '旧项目'): RecentProjectEntry {
  return {
    path: projectPath,
    name,
    lastOpenedAt: '2025-01-01T00:00:00.000Z',
    javaVersion: DEFAULT_HOME_PREFERENCES.defaultJavaVersion,
    bedrockVersion: DEFAULT_HOME_PREFERENCES.defaultBedrockVersion,
    packFormat: 46,
    fileCount: 2,
    thumbnail: null,
    available: true,
  };
}

function legacyHome(recents: RecentProjectEntry[] = []): HomeFileShape {
  return {
    version: 1,
    preferences: { ...DEFAULT_HOME_PREFERENCES },
    recents,
  };
}

describe('HomeService — 软件工作模式', () => {
  it('全新安装读取后默认 creator 且需要引导，读取本身不创建状态文件', async () => {
    await service.load();
    expect(service.getSoftwareMode()).toEqual({ mode: 'creator', onboardingRequired: true });
    expect(service.state()).toEqual({ recents: [], preferences: { ...DEFAULT_HOME_PREFERENCES } });
    expect(service.getSoftwareMode()).toEqual({ mode: 'creator', onboardingRequired: true });
    await expect(fs.access(stateFile())).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('setSoftwareMode(player) 持久化并关闭引导，切换回 creator 同样生效', async () => {
    await service.load();
    await expect(service.setSoftwareMode('player')).resolves.toEqual({
      mode: 'player',
      onboardingRequired: false,
    });

    let disk = await readDisk();
    expect(disk.version).toBe(1);
    expect(disk.softwareMode).toBe('player');
    expect(disk.softwareModeChosen).toBe(true);
    expect(disk.preferences).toEqual(DEFAULT_HOME_PREFERENCES);

    let reloaded = await freshService();
    expect(reloaded.getSoftwareMode()).toEqual({ mode: 'player', onboardingRequired: false });

    await expect(service.setSoftwareMode('creator')).resolves.toEqual({
      mode: 'creator',
      onboardingRequired: false,
    });
    disk = await readDisk();
    expect(disk.softwareMode).toBe('creator');
    expect(disk.softwareModeChosen).toBe(true);

    reloaded = await freshService();
    expect(reloaded.getSoftwareMode()).toEqual({ mode: 'creator', onboardingRequired: false });
  });

  it('未显式调用 load 时 setSoftwareMode 也能完成首次选择', async () => {
    const cold = new HomeService(userDataDir);
    await expect(cold.setSoftwareMode('player')).resolves.toEqual({
      mode: 'player',
      onboardingRequired: false,
    });
    expect((await freshService()).getSoftwareMode()).toEqual({
      mode: 'player',
      onboardingRequired: false,
    });
  });

  it('旧版状态文件（无软件模式字段）视为已选择 creator，不要求引导', async () => {
    const project = await makeProject('legacy');
    const legacy = legacyHome([legacyEntry(project)]);
    await writeDisk(stateFile(), legacy);

    const loaded = await freshService();
    expect(loaded.getSoftwareMode()).toEqual({ mode: 'creator', onboardingRequired: false });
    expect(loaded.state().recents.map((entry) => entry.name)).toEqual(['旧项目']);

    await expect(loaded.setSoftwareMode('player')).resolves.toEqual({
      mode: 'player',
      onboardingRequired: false,
    });
    const disk = await readDisk();
    expect(disk.softwareMode).toBe('player');
    expect(disk.softwareModeChosen).toBe(true);
    expect(disk.preferences).toEqual(DEFAULT_HOME_PREFERENCES);
    expect(disk.recents.map((entry) => entry.name)).toEqual(['旧项目']);

    const reloaded = await freshService();
    expect(reloaded.getSoftwareMode()).toEqual({ mode: 'player', onboardingRequired: false });
  });

  it('从旧数据目录迁移旧版文件时保留数据，并把旧文件视为已选择模式', async () => {
    const oldDir = path.join(tempRoot, 'old-profile');
    const newDir = path.join(tempRoot, 'new-profile');
    const project = await makeProject('migrated');
    await writeDisk(stateFile(oldDir), legacyHome([legacyEntry(project, '迁移项目')]));

    const migrated = new HomeService(newDir, [oldDir]);
    await migrated.load();
    expect(migrated.getSoftwareMode()).toEqual({ mode: 'creator', onboardingRequired: false });
    expect(migrated.state().recents.map((entry) => entry.name)).toEqual(['迁移项目']);

    const disk = await readDisk(newDir);
    expect(disk.softwareMode).toBe('creator');
    expect(disk.softwareModeChosen).toBe(true);
    expect(disk.preferences).toEqual(DEFAULT_HOME_PREFERENCES);
    expect(disk.recents.map((entry) => entry.name)).toEqual(['迁移项目']);

    // The legacy file itself is left untouched.
    const old = await readDisk(oldDir);
    expect(old.softwareMode).toBeUndefined();
    expect(old.softwareModeChosen).toBeUndefined();

    await migrated.setSoftwareMode('player');
    expect((await freshService(newDir, [oldDir])).getSoftwareMode()).toEqual({
      mode: 'player',
      onboardingRequired: false,
    });
  });

  it('磁盘上显式 softwareModeChosen:false 时仍要求引导，同时保留已记录的模式', async () => {
    const pending: HomeFileShape = {
      version: 1,
      preferences: { ...DEFAULT_HOME_PREFERENCES },
      recents: [],
      softwareMode: 'player',
      softwareModeChosen: false,
    };
    await writeDisk(stateFile(), pending);

    const loaded = await freshService();
    expect(loaded.getSoftwareMode()).toEqual({ mode: 'player', onboardingRequired: true });

    await expect(loaded.setSoftwareMode('player')).resolves.toEqual({
      mode: 'player',
      onboardingRequired: false,
    });
    const disk = await readDisk();
    expect(disk.softwareMode).toBe('player');
    expect(disk.softwareModeChosen).toBe(true);
  });

  it('缺少 softwareMode 但 softwareModeChosen:false 的文件仍要求引导', async () => {
    const pending: HomeFileShape = {
      version: 1,
      preferences: { ...DEFAULT_HOME_PREFERENCES },
      recents: [],
      softwareModeChosen: false,
    };
    await writeDisk(stateFile(), pending);

    const loaded = await freshService();
    expect(loaded.getSoftwareMode()).toEqual({ mode: 'creator', onboardingRequired: true });
  });

  it('全新安装先记录项目再选择模式：重启后仍需引导，选择后才清除', async () => {
    const project = await makeProject('before-choose');
    await service.record({ path: project, name: '先记录再选择' });
    expect(service.getSoftwareMode()).toEqual({ mode: 'creator', onboardingRequired: true });

    const disk = await readDisk();
    expect(disk.softwareMode).toBe('creator');
    expect(disk.softwareModeChosen).toBe(false);

    const restarted = await freshService();
    expect(restarted.getSoftwareMode()).toEqual({ mode: 'creator', onboardingRequired: true });
    expect(restarted.state().recents.map((entry) => entry.name)).toEqual(['先记录再选择']);

    await restarted.setSoftwareMode('player');
    expect((await freshService()).getSoftwareMode()).toEqual({
      mode: 'player',
      onboardingRequired: false,
    });
  });

  it('非法模式抛出错误，不改变已持久化的内容', async () => {
    await service.setSoftwareMode('player');
    const before = await fs.readFile(stateFile(), 'utf8');

    await expect(
      service.setSoftwareMode('admin' as unknown as SoftwareWorkMode),
    ).rejects.toThrow();
    await expect(service.setSoftwareMode('' as unknown as SoftwareWorkMode)).rejects.toThrow();

    expect(service.getSoftwareMode()).toEqual({ mode: 'player', onboardingRequired: false });
    expect(await fs.readFile(stateFile(), 'utf8')).toBe(before);
    const disk = await readDisk();
    expect(disk.softwareMode).toBe('player');
    expect(disk.softwareModeChosen).toBe(true);
  });

  it('非法模式不会在全新安装中创建状态文件', async () => {
    const cold = new HomeService(userDataDir);
    await expect(cold.setSoftwareMode('bogus' as unknown as SoftwareWorkMode)).rejects.toThrow();
    await expect(fs.access(stateFile())).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('state() 仍只包含 recents 与 preferences，record/setPreferences 保留模式字段', async () => {
    await service.load();
    expect(Object.keys(service.state()).sort()).toEqual(['preferences', 'recents']);
    expect(service.state()).toEqual({ recents: [], preferences: { ...DEFAULT_HOME_PREFERENCES } });

    await service.setSoftwareMode('player');
    const project = await makeProject('shape');
    const recorded = await service.record({ path: project, name: 'Shape' });
    expect(Object.keys(recorded).sort()).toEqual(['preferences', 'recents']);

    let disk = await readDisk();
    expect(disk.softwareMode).toBe('player');
    expect(disk.softwareModeChosen).toBe(true);
    expect(disk.recents).toHaveLength(1);

    const updated = await service.setPreferences({ recentView: 'thumbnails' });
    expect(Object.keys(updated).sort()).toEqual(['preferences', 'recents']);

    disk = await readDisk();
    expect(disk.softwareMode).toBe('player');
    expect(disk.softwareModeChosen).toBe(true);
    expect(disk.preferences.recentView).toBe('thumbnails');
    expect(disk.recents).toHaveLength(1);

    const reloaded = await freshService();
    expect(reloaded.getSoftwareMode()).toEqual({ mode: 'player', onboardingRequired: false });
    expect(reloaded.state()).toEqual({
      recents: reloaded.state().recents,
      preferences: { ...DEFAULT_HOME_PREFERENCES, recentView: 'thumbnails' },
    });
  });
});
