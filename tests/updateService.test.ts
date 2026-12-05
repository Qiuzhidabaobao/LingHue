import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import type { UpdateInfo } from '../src/shared/types';
import {
  compareVersions,
  parseRelease,
  UpdateService,
} from '../src/main/services/updateService';

function releaseFixture(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    tag_name: 'v0.3.0',
    name: 'LingHue v0.3.0',
    html_url: 'https://github.com/Qiuzhidabaobao/LingHue/releases/tag/v0.3.0',
    body: '## 新增\n- 多版本导出',
    published_at: '2026-12-05T00:00:00Z',
    assets: [
      {
        name: 'LingHue-0.3.0-win-x64.exe',
        browser_download_url: 'https://example.com/LingHue-0.3.0-win-x64.exe',
        size: 123456,
      },
      {
        name: 'SHA256SUMS.txt',
        browser_download_url: 'https://example.com/SHA256SUMS.txt',
        size: 128,
      },
    ],
    ...overrides,
  };
}

describe('updateService — version parsing', () => {
  it('比较发布版本与预发布版本', () => {
    expect(compareVersions('0.3.0', '0.2.0')).toBe(1);
    expect(compareVersions('v0.2.0', '0.2.0')).toBe(0);
    expect(compareVersions('0.2.10', '0.2.9')).toBe(1);
    expect(compareVersions('0.3.0', '0.3.0-beta.2')).toBe(1);
    expect(compareVersions('0.3.0-beta.2', '0.3.0-beta.1')).toBe(1);
  });

  it('解析 GitHub Release，挑选 Windows 安装包和校验文件', () => {
    const info = parseRelease(releaseFixture(), '0.2.0');
    expect(info.available).toBe(true);
    expect(info.latestVersion).toBe('0.3.0');
    expect(info.currentVersion).toBe('0.2.0');
    expect(info.asset?.name).toBe('LingHue-0.3.0-win-x64.exe');
    expect(info.checksumAsset?.name).toBe('SHA256SUMS.txt');
    expect(info.notes).toContain('多版本导出');
  });

  it('相同版本不提示更新；缺少版本号时报错', () => {
    expect(parseRelease(releaseFixture({ tag_name: 'v0.2.0' }), '0.2.0').available).toBe(false);
    expect(() => parseRelease({}, '0.2.0')).toThrow('缺少版本号');
  });
});

describe('updateService — preferences + download', () => {
  let root!: string;
  let server!: http.Server;
  let baseUrl!: string;
  const installerBytes = Buffer.from('fake-nsis-installer-payload');
  const sha256 = crypto.createHash('sha256').update(installerBytes).digest('hex');

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'linghue-update-'));
    server = http.createServer((request, response) => {
      if (request.url === '/installer.exe') {
        response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String(installerBytes.length) });
        response.end(installerBytes);
        return;
      }
      if (request.url === '/SHA256SUMS.txt') {
        response.writeHead(200, { 'content-type': 'text/plain' });
        response.end(`${sha256}  LingHue-0.3.0-win-x64.exe\n`);
        return;
      }
      response.writeHead(404);
      response.end('not found');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    baseUrl = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(root, { recursive: true, force: true });
  });

  function info(): UpdateInfo {
    return {
      available: true,
      currentVersion: '0.2.0',
      latestVersion: '0.3.0',
      releaseUrl: 'https://github.com/Qiuzhidabaobao/LingHue/releases/tag/v0.3.0',
      notes: '',
      publishedAt: '2026-12-05T00:00:00Z',
      asset: {
        name: 'LingHue-0.3.0-win-x64.exe',
        url: `${baseUrl}/installer.exe`,
        size: installerBytes.length,
      },
      checksumAsset: { name: 'SHA256SUMS.txt', url: `${baseUrl}/SHA256SUMS.txt`, size: 80 },
      source: 'github',
    };
  }

  it('跳过版本会持久化，并可恢复提醒', async () => {
    const service = new UpdateService(root, '0.2.0');
    await service.load();
    expect(service.shouldOffer(info())).toBe(true);

    await service.skip('0.3.0');
    expect(service.state().preferences.skippedVersion).toBe('0.3.0');
    expect(service.shouldOffer(info())).toBe(false);

    const reloaded = new UpdateService(root, '0.2.0');
    await reloaded.load();
    expect(reloaded.state().preferences.skippedVersion).toBe('0.3.0');

    await reloaded.resetSkip();
    expect(reloaded.state().preferences.skippedVersion).toBeNull();
    expect(reloaded.shouldOffer(info())).toBe(true);
  });

  it('下载安装包并校验 SHA-256', async () => {
    const service = new UpdateService(root, '0.2.0');
    await service.load();
    const seen: number[] = [];
    const result = await service.download(info(), (progress) => seen.push(progress.received));
    expect(result.version).toBe('0.3.0');
    expect(result.sha256).toBe(sha256);
    expect(result.checksumVerified).toBe(true);
    expect(result.bytes).toBe(installerBytes.length);
    expect(await fs.readFile(result.filePath)).toEqual(installerBytes);
    expect(seen.length).toBeGreaterThan(0);
  });

  it('拒绝启动更新目录以外的可执行文件', async () => {
    const service = new UpdateService(root, '0.2.0');
    await service.load();
    const outside = path.join(root, 'evil.exe');
    await fs.writeFile(outside, 'x');
    expect(() => service.install(outside)).toThrow('安装包路径不在更新目录内');
  });

  it('校验不匹配时删除下载文件', async () => {
    const service = new UpdateService(root, '0.2.0');
    await service.load();
    const broken = info();
    const wrongSha = '0'.repeat(64);
    const wrongServer = http.createServer((_request, response) => {
      response.writeHead(200);
      response.end(`${wrongSha}  LingHue-0.3.0-win-x64.exe\n`);
    });
    await new Promise<void>((resolve) => wrongServer.listen(0, '127.0.0.1', resolve));
    const address = wrongServer.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    broken.checksumAsset = { name: 'SHA256SUMS.txt', url: `http://127.0.0.1:${port}/SHA256SUMS.txt`, size: 80 };
    try {
      await expect(service.download(broken)).rejects.toThrow('SHA-256 校验失败');
      const finalPath = path.join(service.downloadDir, 'LingHue-0.3.0-win-x64.exe');
      await expect(fs.stat(finalPath)).rejects.toThrow();
    } finally {
      await new Promise<void>((resolve) => wrongServer.close(() => resolve()));
    }
  });

  it('load refreshes cached update info to the running version', async () => {
    await fs.writeFile(
      path.join(root, 'update-state.json'),
      JSON.stringify({
        version: 1,
        preferences: { autoCheck: true, skippedVersion: null },
        lastCheckedAt: null,
        info: {
          available: true,
          currentVersion: '0.3.0',
          latestVersion: '0.3.0',
          releaseUrl: 'https://github.com/Qiuzhidabaobao/LingHue/releases/tag/v0.3.0',
          notes: '',
          publishedAt: '',
          asset: null,
          checksumAsset: null,
          source: 'cache',
        },
      }),
    );
    const service = new UpdateService(root, '0.4.1.0');
    await service.load();
    expect(service.state().info?.currentVersion).toBe('0.4.1.0');
    expect(service.state().info?.available).toBe(false);
  });

  it('finds a newer installer in the default updates directory', async () => {
    const service = new UpdateService(root, '0.4.1.0');
    await fs.mkdir(service.downloadDir, { recursive: true });
    await fs.writeFile(path.join(service.downloadDir, 'LingHue-0.4.0-win-x64.exe'), 'old');
    await fs.writeFile(path.join(service.downloadDir, 'LingHue-0.4.2-win-x64.exe'), 'new');
    expect(await service.findNewerLocalInstaller()).toMatchObject({ version: '0.4.2' });
  });
});
