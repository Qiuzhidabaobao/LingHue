import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LogService } from '../src/main/services/logService';

describe('LogService', () => {
  let root!: string;
  let service!: LogService;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'linghue-logs-'));
    service = new LogService(root);
    await service.init();
    // Keep test output clean; writes do not depend on console capture.
    service.detachConsole();
  });

  afterEach(async () => {
    service.detachConsole();
    await fs.rm(root, { recursive: true, force: true });
  });

  it('写入日志文件、按最新排序并读取内容', async () => {
    service.info('app', '启动');
    service.warn('export', '警告', '细节行 1\n细节行 2');
    service.error('update', '下载失败');
    service.write({ level: 'error', scope: 'renderer', message: '渲染错误', detail: 'stack' });

    const files = await service.list();
    expect(files).toHaveLength(1);
    expect(files[0]!.name).toMatch(/^linghue-\d{4}-\d{2}-\d{2}\.log$/);
    expect(files[0]!.size).toBeGreaterThan(0);

    const read = await service.read(files[0]!.name);
    expect(read.content).toContain('[INF] [app] 启动');
    expect(read.content).toContain('[WRN] [export] 警告');
    expect(read.content).toContain('    细节行 1');
    expect(read.content).toContain('    细节行 2');
    expect(read.content).toContain('[ERR] [update] 下载失败');
    expect(read.content).toContain('[renderer:renderer] 渲染错误');
    expect(read.truncated).toBe(false);
  });

  it('maxLines 只返回最新若干行并标记截断', async () => {
    for (let index = 0; index < 20; index++) service.info('test', `第 ${index} 行`);
    const name = (await service.list())[0]!.name;
    const read = await service.read(name, 5);
    expect(read.truncated).toBe(true);
    expect(read.totalLines).toBe(20);
    expect(read.content.split('\n')).toHaveLength(5);
    expect(read.content).toContain('第 19 行');
    expect(read.content).not.toContain('第 0 行');
  });

  it('拒绝路径穿越并支持清空', async () => {
    service.info('test', 'hello');
    await expect(service.read('../secret.log')).rejects.toThrow('日志文件名非法');
    expect(await service.clear()).toBe(1);
    expect(await service.list()).toHaveLength(0);
  });

  it('清理超过保留期的旧日志', async () => {
    service.info('test', 'today');
    const oldName = 'linghue-2020-01-01.log';
    await fs.writeFile(path.join(service.directory, oldName), 'old\n', 'utf8');
    const removed = await service.prune(new Date('2026-12-04T00:00:00.000Z'));
    expect(removed).toBe(1);
    const names = (await service.list()).map((file) => file.name);
    expect(names).not.toContain(oldName);
    expect(names.some((name) => name.startsWith('linghue-2026-'))).toBe(true);
  });
});
