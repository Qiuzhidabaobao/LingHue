import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installPackToResourcePacks } from '@main/services/hotInstall';

let tempRoot: string;

beforeEach(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'linghue-hot-'));
});

afterEach(async () => {
  await fs.rm(tempRoot, { recursive: true, force: true });
});

async function makePack(name: string): Promise<string> {
  const project = path.join(tempRoot, name);
  await fs.mkdir(path.join(project, 'assets', 'minecraft', 'textures', 'block'), { recursive: true });
  await fs.mkdir(path.join(project, '.linghue'), { recursive: true });
  await fs.writeFile(path.join(project, 'pack.mcmeta'), JSON.stringify({ pack: { pack_format: 46 } }));
  await fs.writeFile(path.join(project, 'assets', 'minecraft', 'textures', 'block', 'a.png'), new Uint8Array([1]));
  await fs.writeFile(path.join(project, '.linghue', 'project.json'), '{}');
  return project;
}

describe('hot install（热测试）', () => {
  it('creates a directory junction to the project', async () => {
    const project = await makePack('HotPack');
    const packsDir = path.join(tempRoot, 'resourcepacks');
    const result = await installPackToResourcePacks(project, packsDir, 'junction');

    expect(result.ok).toBe(true);
    expect(result.mode).toBe('junction');
    expect(result.targetPath).toBe(path.join(packsDir, 'HotPack'));
    const stat = await fs.lstat(result.targetPath);
    expect(stat.isSymbolicLink()).toBe(true);

    // The game reads the project through the link: new files show up immediately.
    await fs.writeFile(path.join(project, 'assets', 'minecraft', 'textures', 'block', 'b.png'), new Uint8Array([2]));
    expect(await fs.readFile(path.join(result.targetPath, 'assets', 'minecraft', 'textures', 'block', 'b.png'))).toEqual(
      Buffer.from([2]),
    );
  });

  it('reuses the junction on repeated installs', async () => {
    const project = await makePack('HotPack2');
    const packsDir = path.join(tempRoot, 'resourcepacks');
    await installPackToResourcePacks(project, packsDir, 'junction');
    const second = await installPackToResourcePacks(project, packsDir, 'junction');
    expect(second.ok).toBe(true);
    expect(second.message).toContain('目录联接有效');
    expect((await fs.lstat(second.targetPath)).isSymbolicLink()).toBe(true);
  });

  it('repairs a dangling junction', async () => {
    const project = await makePack('RepairPack');
    const packsDir = path.join(tempRoot, 'resourcepacks');
    const target = path.join(packsDir, 'RepairPack');
    const removedProject = path.join(tempRoot, 'RemovedPack');
    await fs.mkdir(packsDir);
    await fs.mkdir(removedProject);
    await fs.symlink(removedProject, target, 'junction');
    await fs.rmdir(removedProject);

    const result = await installPackToResourcePacks(project, packsDir, 'junction');

    expect(result.message).toContain('已创建目录联接');
    expect(await fs.realpath(target)).toBe(await fs.realpath(project));
  });

  it('copies the pack without .linghue', async () => {
    const project = await makePack('CopyPack');
    const packsDir = path.join(tempRoot, 'resourcepacks');
    const result = await installPackToResourcePacks(project, packsDir, 'copy');

    expect(result.mode).toBe('copy');
    expect(await fs.readFile(path.join(result.targetPath, 'pack.mcmeta'), 'utf8')).toContain('pack_format');
    expect(await fs.readFile(path.join(result.targetPath, 'assets', 'minecraft', 'textures', 'block', 'a.png'))).toEqual(
      Buffer.from([1]),
    );
    await expect(fs.access(path.join(result.targetPath, '.linghue'))).rejects.toThrow();
  });

  it('removes deleted and renamed files from the managed copy, preserving unrelated files', async () => {
    const project = await makePack('SyncPack');
    const packsDir = path.join(tempRoot, 'resourcepacks');
    const texture = 'assets/minecraft/textures/block/a.png';
    const removed = 'assets/minecraft/textures/block/removed.png';
    await fs.writeFile(path.join(project, removed), new Uint8Array([2]));
    const initial = await installPackToResourcePacks(project, packsDir, 'copy');
    await fs.writeFile(path.join(initial.targetPath, 'manual.txt'), 'keep me');
    await fs.rename(path.join(project, texture), path.join(project, 'assets/minecraft/textures/block/b.png'));
    await fs.unlink(path.join(project, removed));

    await installPackToResourcePacks(project, packsDir, 'copy');

    await expect(fs.access(path.join(initial.targetPath, texture))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.access(path.join(initial.targetPath, removed))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await fs.readFile(path.join(initial.targetPath, 'assets/minecraft/textures/block/b.png'))).toEqual(Buffer.from([1]));
    expect(await fs.readFile(path.join(initial.targetPath, 'manual.txt'), 'utf8')).toBe('keep me');
  });

  it('refuses to overwrite a real folder with a junction', async () => {
    const project = await makePack('ConflictPack');
    const packsDir = path.join(tempRoot, 'resourcepacks');
    const existing = path.join(packsDir, 'ConflictPack');
    await fs.mkdir(existing, { recursive: true });
    await fs.writeFile(path.join(existing, 'important.txt'), 'keep me');

    await expect(installPackToResourcePacks(project, packsDir, 'junction')).rejects.toThrow(/已存在/);
    expect(await fs.readFile(path.join(existing, 'important.txt'), 'utf8')).toBe('keep me');
  });
});
