import { afterEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ProjectStore, defaultProjectConfig, normalizeConfig } from '../src/main/services/projectStore';
import type { DrawQueue } from '@shared/types';

const tempDirs: string[] = [];
const stores: ProjectStore[] = [];

afterEach(async () => {
  while (stores.length > 0) await stores.pop()!.close();
  while (tempDirs.length > 0) await fs.rm(tempDirs.pop()!, { recursive: true, force: true });
});

async function newProject(): Promise<{ store: ProjectStore; root: string }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'linghue-queue-'));
  tempDirs.push(dir);
  const root = path.join(dir, 'Pack');
  const store = await ProjectStore.create(root, 'Queue Pack');
  stores.push(store);
  return { store, root };
}

const DRAW_QUEUE: DrawQueue = {
  items: ['assets/minecraft/textures/block/a.png', 'assets/minecraft/textures/block/b.png'],
  index: 1,
  createdAt: '2026-12-05T06:00:00.000Z',
  compareFolder: 'textures',
  visibleInTree: false,
  source: {
    kind: 'reference',
    referencePath: 'C:/vanilla.jar',
    referenceImportedAt: '2026-12-01T00:00:00.000Z',
    folder: 'textures',
    scope: 'all',
  },
};

describe('draw queue project persistence', () => {
  it('stores exactly one queue inside .linghue/project.json', async () => {
    const { store, root } = await newProject();
    await store.updateConfig({ drawQueue: DRAW_QUEUE });

    const configPath = path.join(root, '.linghue', 'project.json');
    const onDisk = JSON.parse(await fs.readFile(configPath, 'utf8')) as {
      drawQueue?: DrawQueue;
    };
    expect(onDisk.drawQueue).toMatchObject({
      items: DRAW_QUEUE.items,
      index: 1,
      compareFolder: 'textures',
      visibleInTree: false,
      createdAt: DRAW_QUEUE.createdAt,
    });

    // Only the project config holds the queue: no second queue file.
    const internalFiles = await fs.readdir(path.join(root, '.linghue'));
    expect(internalFiles.filter((name) => /queue/i.test(name))).toEqual([]);

    // Reopening restores the same queue and index (no regeneration).
    const reopened = await ProjectStore.open(root);
    stores.push(reopened);
    expect(reopened.config.drawQueue?.items).toEqual(DRAW_QUEUE.items);
    expect(reopened.config.drawQueue?.index).toBe(1);
    expect(reopened.config.drawQueue?.visibleInTree).toBe(false);
    expect(reopened.config.drawQueue?.source.kind).toBe('reference');
  });

  it('index / visibility updates rewrite the same queue instead of appending', async () => {
    const { store, root } = await newProject();
    await store.updateConfig({ drawQueue: DRAW_QUEUE });
    await store.updateConfig({
      drawQueue: { ...DRAW_QUEUE, index: 0, visibleInTree: true },
    });
    const info = await store.sessionInfo();
    expect(info.config.drawQueue?.items).toEqual(DRAW_QUEUE.items);
    expect(info.config.drawQueue?.index).toBe(0);
    expect(info.config.drawQueue?.visibleInTree).toBe(true);

    const onDisk = JSON.parse(
      await fs.readFile(path.join(root, '.linghue', 'project.json'), 'utf8'),
    ) as { drawQueue?: DrawQueue };
    expect(onDisk.drawQueue?.items).toEqual(DRAW_QUEUE.items);
  });

  it('normalizes an invalid persisted queue when opening a project', () => {
    const base = defaultProjectConfig('P');
    expect(normalizeConfig({ ...base, drawQueue: undefined }).drawQueue).toBeUndefined();

    const normalized = normalizeConfig({
      ...base,
      drawQueue: {
        ...DRAW_QUEUE,
        index: 99,
        compareFolder: 'Textures',
        items: [DRAW_QUEUE.items[0]!, DRAW_QUEUE.items[0]!, ''],
      },
    });
    expect(normalized.drawQueue).toMatchObject({
      items: [DRAW_QUEUE.items[0]],
      index: 0,
      compareFolder: 'textures',
    });
  });
});
