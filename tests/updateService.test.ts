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
        name: 'LingHue-update.json',
        browser_download_url: 'https://example.com/LingHue-update.json',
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
    expect(info.checksumAsset?.name).toBe('LingHue-update.json');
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
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  const publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const releaseBase = 'https://github.com/Qiuzhidabaobao/LingHue/releases/download/v0.3.0';
  let signedManifest: string;

  function manifest(digest = sha256, key = privateKey) {
    const payload = JSON.stringify({
      product: 'Qiuzhidabaobao/LingHue',
      name: 'LingHue-0.3.0-win-x64.exe',
      version: '0.3.0',
      sha256: digest,
    });
    return JSON.stringify({ payload, signature: crypto.sign(null, Buffer.from(payload), key).toString('base64') });
  }

  function createService() {
    return new UpdateService(root, '0.2.0', (url, options) =>
      fetch(url.replace(releaseBase, baseUrl), options), publicPem);
  }

  beforeEach(async () => {
    signedManifest = manifest();
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'linghue-update-'));
    server = http.createServer((request, response) => {
      if (request.url === '/installer.exe') {
        response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String(installerBytes.length) });
        response.end(installerBytes);
        return;
      }
      if (request.url === '/LingHue-update.json') {
        response.writeHead(200, { 'content-type': 'text/plain' });
        response.end(signedManifest);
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
        url: `${releaseBase}/installer.exe`,
        size: installerBytes.length,
      },
      checksumAsset: { name: 'LingHue-update.json', url: `${releaseBase}/LingHue-update.json`, size: 80 },
      source: 'github',
    };
  }

  it('跳过版本会持久化，并可恢复提醒', async () => {
    const service = createService();
    await service.load();
    expect(service.shouldOffer(info())).toBe(true);

    await service.skip('0.3.0');
    expect(service.state().preferences.skippedVersion).toBe('0.3.0');
    expect(service.shouldOffer(info())).toBe(false);

    const reloaded = createService();
    await reloaded.load();
    expect(reloaded.state().preferences.skippedVersion).toBe('0.3.0');

    await reloaded.resetSkip();
    expect(reloaded.state().preferences.skippedVersion).toBeNull();
    expect(reloaded.shouldOffer(info())).toBe(true);
  });

  it('下载安装包并校验 SHA-256', async () => {
    const service = createService();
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
    const service = createService();
    await service.load();
    const outside = path.join(root, 'evil.exe');
    await fs.writeFile(outside, 'x');
    await expect(service.install(outside)).rejects.toThrow('安装包路径不在更新目录内');
  });

  it('校验不匹配时删除下载文件', async () => {
    const service = createService();
    await service.load();
    signedManifest = manifest('0'.repeat(64));
    await expect(service.download(info())).rejects.toThrow('SHA-256 校验失败');
    expect(await fs.readdir(service.downloadDir)).toEqual([]);
  });

  it('公钥尚未配置时拒绝自动更新', async () => {
    const service = new UpdateService(root, '0.2.0', fetch, '');
    await expect(service.download(info())).rejects.toThrow('尚未配置发布公钥');
    expect(await service.findNewerLocalInstaller()).toBeNull();
  });

  it('拒绝缺失签名和其他密钥的签名', async () => {
    const service = createService();
    await expect(service.download({ ...info(), checksumAsset: null })).rejects.toThrow('缺少签名清单');
    signedManifest = manifest(sha256, crypto.generateKeyPairSync('ed25519').privateKey);
    await expect(service.download(info())).rejects.toThrow('更新签名验证失败');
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

  it('只发现签名有效且内容完整的本地更新，并遵守自动更新设置', async () => {
    const service = createService();
    await fs.mkdir(service.downloadDir, { recursive: true });
    await fs.writeFile(path.join(service.downloadDir, 'LingHue-9.0.0-win-x64.exe'), 'unsigned');
    expect(await service.findNewerLocalInstaller()).toBeNull();

    const downloaded = await service.download(info());
    expect(await service.findNewerLocalInstaller()).toEqual({ version: '0.3.0', filePath: downloaded.filePath });
    await service.setPreferences({ autoCheck: false });
    expect(await service.findNewerLocalInstaller()).toBeNull();
    await service.setPreferences({ autoCheck: true });
    await fs.writeFile(downloaded.filePath, 'modified');
    expect(await service.findNewerLocalInstaller()).toBeNull();
    await expect(service.install(downloaded.filePath)).rejects.toThrow('SHA-256 校验失败');
  });
});
