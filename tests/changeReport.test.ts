import { afterEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FileEntry } from '@shared/types';
import {
  buildChangeReport,
  buildChangeReportFileName,
  classifyChangePath,
  compareProjectFiles,
  formatReportTimestamp,
  isChangeReportPath,
  normalizeReportPath,
  sanitizeReportFileNameSegment,
  withReportNameSuffix,
} from '../src/shared/export/changeReport';
import { ProjectStore } from '../src/main/services/projectStore';
import { runBatchExport, runExport } from '../src/main/services/exportEngine';
import { BUILTIN_VERSION_DATA } from '../src/shared/data/versions';

// 1×1 fully transparent PNG (valid signature + IHDR: width=1, height=1).
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

const tempDirs: string[] = [];
const stores: ProjectStore[] = [];

afterEach(async () => {
  while (stores.length > 0) await stores.pop()!.close();
  while (tempDirs.length > 0) await fs.rm(tempDirs.pop()!, { recursive: true, force: true });
});

function file(path: string, hash: string, size = 1): FileEntry {
  return { path, hash, size };
}

const TEXTURE = 'assets/minecraft/textures/block/a.png';
const TEXTURE_2 = 'assets/minecraft/textures/block/b.png';
const MODEL = 'assets/minecraft/models/block/a.json';
const BLOCKSTATE = 'assets/minecraft/blockstates/a.json';
const LANG = 'assets/minecraft/lang/en_us.json';
const PACK_MCMETA = 'pack.mcmeta';

describe('change report helpers', () => {
  it('formats the report timestamp as local YYYY-MM-DD HH:mm', () => {
    expect(formatReportTimestamp(new Date(2026, 0, 2, 3, 4))).toBe('2026-01-02 03:04');
    expect(formatReportTimestamp(new Date(2026, 11, 31, 23, 59))).toBe('2026-12-31 23:59');
    expect(formatReportTimestamp('not-a-date')).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  });

  it('classifies textures, models, blockstates and other files', () => {
    expect(classifyChangePath(TEXTURE)).toBe('texture');
    expect(classifyChangePath(MODEL)).toBe('model');
    expect(classifyChangePath(BLOCKSTATE)).toBe('blockstate');
    expect(classifyChangePath(LANG)).toBe('other');
    expect(classifyChangePath(PACK_MCMETA)).toBe('other');
    // Windows separators are normalized first.
    expect(classifyChangePath('assets\\minecraft\\textures\\block\\a.png')).toBe('texture');
  });

  it('keeps project paths POSIX and skips generated pack.mcmeta', () => {
    expect(normalizeReportPath('assets\\minecraft\\textures\\a.png')).toBe('assets/minecraft/textures/a.png');
    expect(isChangeReportPath(PACK_MCMETA)).toBe(false);
    expect(isChangeReportPath('.linghue/project.json')).toBe(false);
    expect(isChangeReportPath(TEXTURE)).toBe(true);
  });

  it('compares against the latest snapshot manifest', () => {
    const current = [
      file(TEXTURE, 'same'),
      file(TEXTURE_2, 'new'),
      file(LANG, 'changed'),
      file(PACK_MCMETA, 'new-meta'),
    ];
    const baseline = [file(TEXTURE, 'same'), file(LANG, 'old'), file('assets/minecraft/textures/gone.png', 'x')];
    expect(compareProjectFiles(current, baseline)).toEqual({
      added: [TEXTURE_2],
      modified: [LANG],
    });
  });

  it('treats every project file as added without a snapshot baseline', () => {
    const current = [file(TEXTURE, 'a'), file(MODEL, 'b'), file(PACK_MCMETA, 'c')];
    expect(compareProjectFiles(current, null)).toEqual({
      added: [MODEL, TEXTURE],
      modified: [],
    });
  });

  it('包名中的版本在报告标题和文件名中只出现一次', () => {
    const projectName = '方块卡通 v2.5.2';
    const updatedAt = new Date(2026, 11, 5, 15, 4);
    const text = buildChangeReport({ projectName, packVersion: 'v2.5.2', updatedAt, added: [], modified: [] });
    expect(text.split('\r\n')[0]).toBe('方块卡通 v2.5.2-2026-12-05 15:04');
    expect(buildChangeReportFileName(projectName, 'v2.5.2', updatedAt)).toBe('方块卡通 v2.5.2-2026-12-05 15-04.txt');
  });

  it('renders the documented TXT structure', () => {
    const text = buildChangeReport({
      projectName: '灵织绘梦',
      packVersion: 'v1.2',
      updatedAt: new Date(2026, 11, 5, 15, 4),
      added: [TEXTURE_2, TEXTURE, MODEL],
      modified: [BLOCKSTATE, LANG],
    });
    expect(text).toBe(
      [
        '灵织绘梦-v1.2-2026-12-05 15:04',
        '新增：',
        '新增的贴图：',
        `- ${TEXTURE}`,
        `- ${TEXTURE_2}`,
        '',
        '新增的模型：',
        `- ${MODEL}`,
        '',
        '修改：',
        '修改的 blockstate：',
        `- ${BLOCKSTATE}`,
        '',
        '其他：',
        `- ${LANG}`,
        '',
      ].join('\r\n'),
    );
  });

  it('omits empty categories but keeps blank-line separation', () => {
    const text = buildChangeReport({
      projectName: 'Pack',
      packVersion: 'v1.0',
      updatedAt: new Date(2026, 0, 1, 0, 0),
      added: [TEXTURE],
      modified: [MODEL],
    });
    expect(text).toBe(
      ['Pack-v1.0-2026-01-01 00:00', '新增：', '新增的贴图：', `- ${TEXTURE}`, '', '修改：', '修改的模型：', `- ${MODEL}`, ''].join(
        '\r\n',
      ),
    );
  });

  it('sanitizes Windows-illegal characters in the file name', () => {
    expect(sanitizeReportFileNameSegment('My:Pack?*', 'LingHue')).toBe('MyPack');
    expect(sanitizeReportFileNameSegment('   ', 'LingHue')).toBe('LingHue');
    expect(buildChangeReportFileName('My:Pack', 'v1/0', new Date(2026, 0, 2, 3, 4))).toBe(
      'MyPack-v10-2026-01-02 03-04.txt',
    );
    expect(withReportNameSuffix('Pack-v1.0-2026-01-02 03-04.txt', 1)).toBe(
      'Pack-v1.0-2026-01-02 03-04-2.txt',
    );
  });
});

async function newProject(): Promise<{ store: ProjectStore; dir: string }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'linghue-report-'));
  tempDirs.push(dir);
  const store = await ProjectStore.create(path.join(dir, 'Test Pack'), 'Test Pack');
  stores.push(store);
  return { store, dir };
}

async function seed(store: ProjectStore): Promise<void> {
  await store.writeFile(TEXTURE, PNG_1X1);
  await store.writeFile(TEXTURE_2, PNG_1X1);
  await store.writeFile(
    MODEL,
    new TextEncoder().encode(JSON.stringify({ parent: 'block/cube_all', textures: { all: 'block/a' } })),
  );
  await store.writeFile(
    BLOCKSTATE,
    new TextEncoder().encode(JSON.stringify({ variants: { '': { model: 'block/a' } } })),
  );
  await store.writeFile(LANG, new TextEncoder().encode(JSON.stringify({
    'block.minecraft.a': 'First Block', 'block.minecraft.b': 'Second Block',
  })));
}

async function listTxt(dir: string): Promise<string[]> {
  return (await fs.readdir(dir)).filter((name) => name.endsWith('.txt')).sort();
}

describe('export change report', () => {
  it('writes one TXT next to a single export archive', async () => {
    const { store, dir } = await newProject();
    await seed(store);
    const outputDir = path.join(dir, 'out');
    await fs.mkdir(outputDir, { recursive: true });
    const result = await runExport(
      store,
      {
        target: { edition: 'java', version: '1.21.4' },
        mode: 'full',
        outputPath: path.join(outputDir, 'pack.zip'),
        includeChangeReport: true,
      },
      BUILTIN_VERSION_DATA,
    );

    expect(result.changeReportPath).toBeTruthy();
    expect(path.dirname(result.changeReportPath!)).toBe(outputDir);
    const text = await fs.readFile(result.changeReportPath!, 'utf8');
    expect(text.startsWith('Test Pack-v1.0-')).toBe(true);
    expect(text).toContain('新增：');
    expect(text).toContain('新增的贴图：');
    expect(text).toContain('- First Block');
    expect(text).toContain('新增的模型：');
    expect(text).not.toContain(MODEL);
    expect(text).toContain('新增的 blockstate：');
    expect(text).not.toContain(BLOCKSTATE);
    expect(text).toContain('其他：');
    expect(text).toContain('- 英语（美国）语言文件');
    expect(text).not.toContain(TEXTURE);
    expect(text).not.toContain(PACK_MCMETA);
    expect(await listTxt(outputDir)).toHaveLength(1);
  });

  it('does not write a report unless requested', async () => {
    const { store, dir } = await newProject();
    await seed(store);
    const outputDir = path.join(dir, 'out');
    await fs.mkdir(outputDir, { recursive: true });
    const result = await runExport(
      store,
      {
        target: { edition: 'java', version: '1.21.4' },
        mode: 'full',
        outputPath: path.join(outputDir, 'pack.zip'),
      },
      BUILTIN_VERSION_DATA,
    );
    expect(result.changeReportPath).toBeNull();
    expect(await listTxt(outputDir)).toHaveLength(0);
  });

  it('groups different texture files under the translated in-game name', async () => {
    const { store, dir } = await newProject();
    const lower = 'assets/minecraft/textures/block/acacia_door_bottom.png';
    const upper = 'assets/minecraft/textures/block/acacia_door_top.png';
    await store.writeFile(lower, PNG_1X1);
    await store.writeFile(upper, PNG_1X1);
    await store.writeFile('assets/minecraft/lang/zh_cn.json', new TextEncoder().encode(JSON.stringify({
      'block.minecraft.acacia_door': '金合欢木门',
    })));
    const output = path.join(dir, 'translated.zip');
    const result = await runExport(store, {
      target: { edition: 'java', version: '1.21.4' }, mode: 'full', outputPath: output, includeChangeReport: true,
      changeReportBaseline: { added: [upper, lower], modified: [] },
    }, BUILTIN_VERSION_DATA);
    const text = await fs.readFile(result.changeReportPath!, 'utf8');
    expect(text.split(/\r?\n/).filter((line) => line.startsWith('- '))).toEqual(['- 金合欢木门']);
  });

  it('uses a precomputed baseline when the export dialog took an auto snapshot', async () => {
    const { store, dir } = await newProject();
    await seed(store);
    const outputDir = path.join(dir, 'out-baseline');
    await fs.mkdir(outputDir, { recursive: true });
    const result = await runExport(
      store,
      {
        target: { edition: 'java', version: '1.21.4' },
        mode: 'full',
        outputPath: path.join(outputDir, 'pack.zip'),
        includeChangeReport: true,
        changeReportBaseline: { added: [TEXTURE_2], modified: [LANG, PACK_MCMETA] },
      },
      BUILTIN_VERSION_DATA,
    );
    const text = await fs.readFile(result.changeReportPath!, 'utf8');
    const lines = text.split(/\r?\n/);
    expect(text).toContain('新增：');
    expect(lines).toContain('- Second Block');
    expect(text).toContain('其他：');
    expect(lines).toContain('- 英语（美国）语言文件');
    // Baseline paths still go through the report filters.
    expect(text).not.toContain(PACK_MCMETA);
    // Files that exist in the project but are not in the baseline are omitted.
    expect(lines).not.toContain('- First Block');
  });

  it('writes one deduplicated TXT per batch output folder', async () => {
    const { store, dir } = await newProject();
    await seed(store);
    const outputDir = path.join(dir, 'batch');
    const request = {
      targets: [
        { edition: 'java' as const, version: '1.21.4' },
        { edition: 'java' as const, version: '1.21.1' },
      ],
      mode: 'full' as const,
      outputDir,
      includeChangeReport: true,
    };
    const first = await runBatchExport(store, request, BUILTIN_VERSION_DATA);
    expect(first.results).toHaveLength(2);
    expect(first.changeReportPath).toBeTruthy();
    expect(await listTxt(outputDir)).toHaveLength(1);

    // Same project state exported again into the same folder: identical content
    // is reused instead of writing a second TXT.
    const second = await runBatchExport(store, request, BUILTIN_VERSION_DATA);
    expect(second.changeReportPath).toBe(first.changeReportPath);
    expect(await listTxt(outputDir)).toHaveLength(1);
  });
});
