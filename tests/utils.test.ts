import { describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assertSafeRelativePath, resolveWithin, walkFiles, writeFileAtomic } from '@main/utils/fsx';
import { packZip, unpackZip } from '@main/utils/zip';
import { hashBytes, hashFile } from '@main/utils/hash';

describe('path safety', () => {
  it('accepts canonical pack paths', () => {
    expect(assertSafeRelativePath('assets/minecraft/textures/block/stone.png')).toBe(
      'assets/minecraft/textures/block/stone.png',
    );
    expect(assertSafeRelativePath('a\\b\\c.png')).toBe('a/b/c.png');
  });

  it('rejects traversal, absolute and reserved paths', () => {
    for (const bad of ['../x', 'a/../../b', '/etc/passwd', 'C:/x', 'a/b:c', 'con', 'a/con/x', ' trailing', 'a//b', '']) {
      expect(() => assertSafeRelativePath(bad), bad).toThrow();
    }
  });

  it('keeps resolved paths inside the root', () => {
    const root = path.join(os.tmpdir(), 'linghue-root');
    expect(resolveWithin(root, 'a/b.png')).toBe(path.join(root, 'a', 'b.png'));
    expect(() => resolveWithin(root, '../b.png')).toThrow();
  });
});

describe('atomic writes', () => {
  it('writes content and leaves no temp file', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'linghue-atomic-'));
    const target = path.join(dir, 'file.bin');
    await writeFileAtomic(target, new Uint8Array([1, 2, 3]));
    await writeFileAtomic(target, new Uint8Array([4, 5]));
    expect(Array.from(await fs.readFile(target))).toEqual([4, 5]);
    const names = await fs.readdir(dir);
    expect(names).toEqual(['file.bin']);
    await fs.rm(dir, { recursive: true, force: true });
  });
});

describe('zip helpers', () => {
  it('round-trips nested and unicode entries', () => {
    const entries = [
      { path: 'assets/minecraft/textures/block/a.png', data: new Uint8Array([1, 2, 3]) },
      { path: 'project.json', data: new TextEncoder().encode('{"name":"测试包"}') },
      { path: 'snapshots/blobs/abc', data: new Uint8Array(1024).fill(7) },
    ];
    const archive = packZip(entries);
    const unpacked = unpackZip(archive);
    expect([...unpacked.keys()].sort()).toEqual(entries.map((e) => e.path).sort());
    expect(new TextDecoder().decode(unpacked.get('project.json')!)).toBe('{"name":"测试包"}');
    expect(Array.from(unpacked.get('assets/minecraft/textures/block/a.png')!)).toEqual([1, 2, 3]);
  });

  it('throws on corrupt archives', () => {
    expect(() => unpackZip(new Uint8Array([1, 2, 3, 4]))).toThrow();
  });
});

describe('hashing', () => {
  it('hashes bytes and files consistently with blake3', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'linghue-hash-'));
    const file = path.join(dir, 'a.bin');
    const data = new TextEncoder().encode('linghue');
    await fs.writeFile(file, data);
    expect(hashBytes(data)).toBe(await hashFile(file));
    expect(hashBytes(data)).toHaveLength(64);
    expect(hashBytes(data)).not.toBe(hashBytes(new TextEncoder().encode('linghue2')));
    await fs.rm(dir, { recursive: true, force: true });
  });
});

describe('walkFiles', () => {
  it('lists files recursively with POSIX paths', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'linghue-walk-'));
    await fs.mkdir(path.join(dir, 'a', 'b'), { recursive: true });
    await fs.writeFile(path.join(dir, 'a', 'b', 'c.png'), 'x');
    await fs.writeFile(path.join(dir, 'root.txt'), 'y');
    expect(await walkFiles(dir)).toEqual(['a/b/c.png', 'root.txt']);
    await fs.rm(dir, { recursive: true, force: true });
  });
});
