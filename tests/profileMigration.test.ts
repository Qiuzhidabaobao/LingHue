import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('electron', () => ({ app: { getPath: () => path.join(os.tmpdir(), 'linghue-test-profile') } }));

it('禁止安装目录本身和上下级，允许同名前缀的独立目录', async () => {
  const { overlapsInstallation, changeDataDirectory } = await import('../src/main/services/dataDir');
  const root = path.dirname(process.execPath);
  expect(overlapsInstallation(root)).toBe(true);
  expect(overlapsInstallation(path.dirname(root))).toBe(true);
  expect(overlapsInstallation(path.join(root, '..data'))).toBe(true);
  expect(overlapsInstallation(root + '-data')).toBe(false);
  await expect(changeDataDirectory(root)).rejects.toThrow('安装目录');
});

describe.runIf(process.platform === 'win32')('Windows 旧版卸载前的数据迁移', () => {
  let base: string, profile: string, install: string, pointer: string, script: string;
  beforeEach(async () => {
    base = await fs.mkdtemp(path.join(os.tmpdir(), 'linghue-迁移-'));
    profile = path.join(base, '用户', 'LingHue');
    pointer = path.join(profile, 'data-location.json');
    install = path.join(base, '程序 [旧版]');
    script = path.join(base, 'protect-profile.ps1');
    await fs.copyFile('build/protect-profile.ps1', script);
    await fs.mkdir(profile, { recursive: true });
    await fs.mkdir(install);
    await fs.writeFile(pointer, '\uFEFF' + JSON.stringify({ dataDir: install }));
  });
  afterEach(async () => { await fs.rm(base, { recursive: true, force: true }); });

  function run(target = install, previous = '', installer = '') {
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned',
      '-File', script, '-Profile', profile, '-Install', target, '-OldInstall', previous, '-OldUserInstall', '',
      '-Installer', installer],
    { windowsHide: true, stdio: 'pipe' });
  }
  const readDir = async (file = pointer) => JSON.parse(await fs.readFile(file, 'utf8')).dataDir as string;

  it('复制项目记录、设置和缓存，跳过程序文件，不覆盖默认目录，重复安装不再迁移', async () => {
    await fs.writeFile(path.join(profile, 'recent-projects.json'), 'legacy');
    await fs.writeFile(path.join(install, 'LingHue.exe'), 'runtime');
    await fs.mkdir(path.join(install, 'resources'));
    await fs.mkdir(path.join(install, '我的项目'));
    const entries = [{ path: path.join(install, '我的项目') }, { path: path.join(base, '外部项目') }];
    await fs.writeFile(path.join(install, 'recent-projects.json'), JSON.stringify({ recents: entries }));
    for (const dir of ['Local Storage', 'minecraft', 'updates']) {
      await fs.mkdir(path.join(install, dir));
      await fs.writeFile(path.join(install, dir, 'test'), 'data');
    }
    run();
    const dest = await readDir();
    expect(dest.startsWith(profile + '-Data-')).toBe(true);
    expect(await fs.readFile(path.join(profile, 'recent-projects.json'), 'utf8')).toBe('legacy');
    expect(await fs.readdir(dest)).not.toContain('LingHue.exe');
    expect(await fs.readdir(dest)).not.toContain('resources');
    const copy = JSON.parse(await fs.readFile(path.join(dest, 'recent-projects.json'), 'utf8'));
    expect(copy.recents).toEqual([{ path: path.join(dest, '我的项目') }, entries[1]]);
    for (const dir of ['Local Storage', 'minecraft', 'updates']) {
      expect(await fs.readFile(path.join(dest, dir, 'test'), 'utf8')).toBe('data');
    }
    run();
    expect(await readDir()).toBe(dest);
  });

  it('更换安装位置也会先保护旧目录内的子目录', async () => {
    const child = path.join(install, '用户资料');
    await fs.mkdir(child);
    await fs.writeFile(path.join(child, 'update-state.json'), '{}');
    await fs.writeFile(pointer, JSON.stringify({ dataDir: child }));
    run(path.join(base, '新程序'), install);
    expect(await readDir()).not.toBe(child);
    expect(await fs.readFile(path.join(await readDir(), 'update-state.json'), 'utf8')).toBe('{}');
  });

  it('安装包在旧软件目录中时，交给迁移后内容相同的副本继续更新', async () => {
    const name = 'LingHue-0.7.1-win-x64.exe';
    const file = path.join(install, 'updates', name);
    await fs.mkdir(path.dirname(file));
    await fs.writeFile(file, 'test-only');
    run(install, install, file);
    const copy = path.join(await readDir(), 'updates', name);
    expect(await fs.readFile(path.join(base, 'relocated.ini'), 'utf16le')).toContain('path=' + copy);
    expect(await fs.readFile(copy, 'utf8')).toBe('test-only');
  });

  it('旧版装在默认数据目录时，连同引导配置一起移出', async () => {
    await fs.unlink(pointer);
    await fs.writeFile(path.join(profile, 'window-state.json'), '{}');
    run(profile);
    const dest = await readDir(path.join(profile + '-Profile', 'data-location.json'));
    expect(await fs.readFile(path.join(dest, 'window-state.json'), 'utf8')).toBe('{}');
  });

  it('目录联接导致复制不安全时停止，旧配置和原数据保持不变', async () => {
    const old = await fs.readFile(pointer);
    await fs.writeFile(path.join(install, 'update-state.json'), 'original');
    await fs.symlink(profile, path.join(install, 'linked'), 'junction');
    expect(() => run()).toThrow();
    expect(await fs.readFile(pointer)).toEqual(old);
    expect(await fs.readFile(path.join(install, 'update-state.json'), 'utf8')).toBe('original');
  });
});
