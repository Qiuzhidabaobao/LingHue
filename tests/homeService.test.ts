import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { HomePreferences, RecentProjectEntry } from '@shared/types';
import {
  DEFAULT_HOME_PREFERENCES,
  HomeService,
  MAX_RECENT_PROJECTS,
  RECENT_PROJECTS_FILE,
} from '@main/services/homeService';

// Temp data lives inside the repository (and is deleted afterwards) so the
// tests never depend on an OS temp directory being writable.
const testsDir = path.dirname(fileURLToPath(import.meta.url));

interface HomeFileShape {
  version: number;
  preferences: HomePreferences;
  recents: RecentProjectEntry[];
}

let tempRoot: string;
let service: HomeService;

beforeEach(async () => {
  tempRoot = await fs.mkdtemp(path.join(testsDir, '.tmp-home-'));
  service = new HomeService(path.join(tempRoot, 'user-data'));
});

afterEach(async () => {
  await fs.rm(tempRoot, { recursive: true, force: true });
});

function stateFile(): string {
  return path.join(tempRoot, 'user-data', RECENT_PROJECTS_FILE);
}

async function makeProject(name: string): Promise<string> {
  const dir = path.join(tempRoot, 'projects', name);
  await fs.mkdir(dir, { recursive: true });
  return dir;
}

async function readDisk(): Promise<HomeFileShape> {
  return JSON.parse(await fs.readFile(stateFile(), 'utf8')) as HomeFileShape;
}

async function freshService(): Promise<HomeService> {
  const next = new HomeService(path.join(tempRoot, 'user-data'));
  await next.load();
  return next;
}

function entryAt(serviceState: ReturnType<HomeService['state']>, name: string): RecentProjectEntry | undefined {
  return serviceState.recents.find((entry) => entry.name === name);
}

describe('HomeService — 启动页数据（默认值 / 记录）', () => {
  it('文件不存在时使用默认偏好和空列表，且不写盘', async () => {
    await service.load();
    expect(service.state()).toEqual({
      recents: [],
      preferences: { ...DEFAULT_HOME_PREFERENCES },
    });
    await expect(fs.access(stateFile())).rejects.toMatchObject({ code: 'ENOENT' });
    expect(service.statePath).toBe(stateFile());
  });

  it('record 置顶、去重并落盘', async () => {
    const alpha = await makeProject('alpha');
    const beta = await makeProject('beta');

    await service.record({ path: alpha, name: 'Alpha' });
    await service.record({ path: beta, name: 'Beta' });
    expect(service.state().recents.map((entry) => entry.name)).toEqual(['Beta', 'Alpha']);

    const state = await service.record({
      path: alpha,
      name: 'Alpha 改名',
      javaVersion: '1.20.6',
      bedrockVersion: '1.20.80',
      packFormat: 32,
      fileCount: 7,
      thumbnail: 'data:image/png;base64,AAAA',
    });
    expect(state.recents).toHaveLength(2);
    expect(state.recents[0]).toMatchObject({
      path: alpha,
      name: 'Alpha 改名',
      javaVersion: '1.20.6',
      bedrockVersion: '1.20.80',
      packFormat: 32,
      fileCount: 7,
      thumbnail: 'data:image/png;base64,AAAA',
      available: true,
    });
    expect(state.recents[1].path).toBe(beta);

    const disk = await readDisk();
    expect(disk.version).toBe(1);
    expect(disk.preferences).toEqual(DEFAULT_HOME_PREFERENCES);
    expect(disk.recents.map((entry) => entry.name)).toEqual(['Alpha 改名', 'Beta']);

    const reloaded = await freshService();
    expect(reloaded.state().recents.map((entry) => entry.name)).toEqual(['Alpha 改名', 'Beta']);
  });

  it('record 缺省字段回退到默认偏好', async () => {
    const project = await makeProject('defaults');
    const state = await service.record({ path: project, name: 'Defaults' });
    expect(state.recents[0]).toMatchObject({
      javaVersion: DEFAULT_HOME_PREFERENCES.defaultJavaVersion,
      bedrockVersion: DEFAULT_HOME_PREFERENCES.defaultBedrockVersion,
      packFormat: null,
      fileCount: 0,
      thumbnail: null,
    });
  });

  it.runIf(process.platform === 'win32')('Windows 上按解析路径忽略大小写去重', async () => {
    const dir = await makeProject('CaseSensitive');
    const variant = dir.replace('CaseSensitive', 'casesensitive');
    expect(variant).not.toBe(dir);

    await service.record({ path: dir, name: '原名' });
    const state = await service.record({ path: variant, name: '改大小写' });
    expect(state.recents).toHaveLength(1);
    expect(state.recents[0].name).toBe('改大小写');
    expect(state.recents[0].path).toBe(variant);
  });

  it(`最多保留 ${MAX_RECENT_PROJECTS} 条，最近打开的排在最前`, async () => {
    const count = MAX_RECENT_PROJECTS + 6;
    for (let index = 0; index < count; index++) {
      const dir = await makeProject(`p${index}`);
      await service.record({ path: dir, name: `P${index}` });
    }
    const state = service.state();
    expect(state.recents).toHaveLength(MAX_RECENT_PROJECTS);
    expect(state.recents[0].name).toBe(`P${count - 1}`);
    expect(state.recents.some((entry) => entry.name === 'P0')).toBe(false);
    expect((await readDisk()).recents).toHaveLength(MAX_RECENT_PROJECTS);
  });

  it('并发 record 不会互相覆盖（串行化写盘）', async () => {
    const dirs = await Promise.all([makeProject('c0'), makeProject('c1'), makeProject('c2')]);
    await Promise.all(dirs.map((dir, index) => service.record({ path: dir, name: `C${index}` })));

    const state = service.state();
    expect(state.recents).toHaveLength(3);
    expect(new Set(state.recents.map((entry) => entry.name))).toEqual(new Set(['C0', 'C1', 'C2']));
    expect((await readDisk()).recents).toHaveLength(3);
  });
});

describe('HomeService — 删除与偏好', () => {
  it('removeRecent 移除指定项目并持久化，未知路径无副作用', async () => {
    const alpha = await makeProject('alpha');
    const beta = await makeProject('beta');
    await service.record({ path: alpha, name: 'Alpha' });
    await service.record({ path: beta, name: 'Beta' });

    const state = await service.removeRecent(alpha);
    expect(state.recents.map((entry) => entry.name)).toEqual(['Beta']);
    expect((await readDisk()).recents.map((entry) => entry.name)).toEqual(['Beta']);

    const unchanged = await service.removeRecent(path.join(tempRoot, 'missing'));
    expect(unchanged.recents.map((entry) => entry.name)).toEqual(['Beta']);

    const reloaded = await freshService();
    expect(reloaded.state().recents.map((entry) => entry.name)).toEqual(['Beta']);
  });

  it('clearRecents 清空列表但保留偏好', async () => {
    await service.setPreferences({ recentView: 'thumbnails' });
    const project = await makeProject('clear');
    await service.record({ path: project, name: 'Clear' });

    const state = await service.clearRecents();
    expect(state.recents).toEqual([]);
    expect(state.preferences.recentView).toBe('thumbnails');
    expect((await readDisk()).recents).toEqual([]);

    const reloaded = await freshService();
    expect(reloaded.state()).toEqual({
      recents: [],
      preferences: { ...DEFAULT_HOME_PREFERENCES, recentView: 'thumbnails' },
    });
  });

  it('setPreferences 校验 recentView、忽略未知与非法字段', async () => {
    await service.load();
    const updated = await service.setPreferences({
      defaultJavaVersion: '1.21.1',
      defaultBedrockVersion: '1.21.40',
      recentView: 'thumbnails',
    });
    expect(updated.preferences).toEqual({
      defaultJavaVersion: '1.21.1',
      defaultBedrockVersion: '1.21.40',
      recentView: 'thumbnails',
      vanillaSource: 'auto',
    });

    const ignored = await service.setPreferences({
      recentView: 'grid',
      defaultJavaVersion: '   ',
      defaultBedrockVersion: 42,
      somethingUnknown: 'x',
    } as unknown as Partial<HomePreferences>);
    expect(ignored.preferences).toEqual({
      defaultJavaVersion: '1.21.1',
      defaultBedrockVersion: '1.21.40',
      recentView: 'thumbnails',
      vanillaSource: 'auto',
    });
    expect('somethingUnknown' in ignored.preferences).toBe(false);

    const reloaded = await freshService();
    expect(reloaded.state().preferences).toEqual(ignored.preferences);
  });

  it('setPreferences 接受 auto/local/online 并忽略非法原版来源', async () => {
    await service.load();
    const online = await service.setPreferences({ vanillaSource: 'online' });
    expect(online.preferences.vanillaSource).toBe('online');
    const local = await service.setPreferences({ vanillaSource: 'local' });
    expect(local.preferences.vanillaSource).toBe('local');
    const invalid = await service.setPreferences({
      vanillaSource: 'bogus',
    } as unknown as Partial<HomePreferences>);
    expect(invalid.preferences.vanillaSource).toBe('local');
  });
});

describe('HomeService — 损坏文件与 available', () => {
  it('损坏 JSON 回退默认值，再次写入后修复文件', async () => {
    await fs.mkdir(path.dirname(stateFile()), { recursive: true });
    await fs.writeFile(stateFile(), '{ this is not json', 'utf8');

    await service.load();
    expect(service.state()).toEqual({
      recents: [],
      preferences: { ...DEFAULT_HOME_PREFERENCES },
    });

    const project = await makeProject('repair');
    await service.record({ path: project, name: 'Repair' });
    const disk = await readDisk();
    expect(disk.version).toBe(1);
    expect(disk.preferences).toEqual(DEFAULT_HOME_PREFERENCES);
    expect(disk.recents).toHaveLength(1);
  });

  it('结构非法时逐项回退（错误 recentView、recents 非数组）', async () => {
    await fs.mkdir(path.dirname(stateFile()), { recursive: true });
    await fs.writeFile(
      stateFile(),
      JSON.stringify({ version: 1, preferences: { recentView: 'bogus' }, recents: 'nope' }),
      'utf8',
    );
    const corrupted = await freshService();
    expect(corrupted.state()).toEqual({
      recents: [],
      preferences: {
        ...DEFAULT_HOME_PREFERENCES,
        recentView: 'table',
      },
    });
  });

  it('state 按 lastOpenedAt 倒序并按磁盘存在性计算 available', async () => {
    const alive = await makeProject('alive');
    const gone = path.join(tempRoot, 'projects', 'gone');
    const disk: HomeFileShape = {
      version: 1,
      preferences: { ...DEFAULT_HOME_PREFERENCES, recentView: 'thumbnails' },
      recents: [
        {
          path: alive,
          name: 'Alive',
          lastOpenedAt: '2026-01-01T00:00:00.000Z',
          javaVersion: '1.21.4',
          bedrockVersion: '1.21.0',
          packFormat: 46,
          fileCount: 3,
          thumbnail: null,
          available: true,
        },
        {
          path: gone,
          name: 'Gone',
          lastOpenedAt: '2026-02-01T00:00:00.000Z',
          javaVersion: '1.21.4',
          bedrockVersion: '1.21.0',
          packFormat: 46,
          fileCount: 0,
          thumbnail: null,
          available: true,
        },
      ],
    };
    await fs.mkdir(path.dirname(stateFile()), { recursive: true });
    await fs.writeFile(stateFile(), JSON.stringify(disk), 'utf8');

    const loaded = await freshService();
    let state = loaded.state();
    expect(state.recents.map((entry) => entry.name)).toEqual(['Gone', 'Alive']);
    expect(entryAt(state, 'Alive')?.available).toBe(true);
    expect(entryAt(state, 'Gone')?.available).toBe(false);
    expect(state.preferences.recentView).toBe('thumbnails');

    // `available` is recomputed from disk on every read, not cached.
    await fs.rm(alive, { recursive: true, force: true });
    state = loaded.state();
    expect(entryAt(state, 'Alive')?.available).toBe(false);
  });
});

it('recovers the old profile list and keeps intentional removal on the next launch', async () => {
  const oldDir = path.join(tempRoot, 'old-profile');
  const newDir = path.join(tempRoot, 'new-profile');
  const project = await makeProject('原来的项目');
  const oldProfile = new HomeService(oldDir);
  await oldProfile.record({ path: project, name: '原来的项目' });

  const migrated = new HomeService(newDir, [oldDir]);
  await migrated.load();
  expect(migrated.state().recents).toMatchObject([{ path: project, available: true }]);
  await migrated.clearRecents();

  const restarted = new HomeService(newDir, [oldDir]);
  await restarted.load();
  expect(restarted.state().recents).toEqual([]);
  expect(oldProfile.state().recents).toHaveLength(1);
});
