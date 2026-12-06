import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  chooseManifestEntry,
  ensureOfficialClientJar,
  findLocalJavaClientJar,
  parseClientDownload,
  parseVersionManifest,
} from '../src/main/services/minecraftService';

const MANIFEST = {
  latest: { release: '1.21.4', snapshot: '1.21.5-pre1' },
  versions: [
    { id: '1.21.4', type: 'release', url: 'https://example.invalid/1.21.4.json' },
    { id: '1.21.3', type: 'release', url: 'https://example.invalid/1.21.3.json' },
    { id: '1.21.5-pre1', type: 'snapshot', url: 'https://example.invalid/snap.json' },
  ],
};

describe('minecraftService — official metadata', () => {
  it('finds a locally installed Java client jar before downloading', async () => {
    const gameDir = await fs.mkdtemp(path.join(os.tmpdir(), 'linghue-java-game-'));
    const versionDir = path.join(gameDir, 'versions', '1.21.4');
    await fs.mkdir(versionDir, { recursive: true });
    await fs.writeFile(path.join(versionDir, '1.21.4.jar'), Buffer.alloc(1024 * 1024 + 1));
    const local = await findLocalJavaClientJar('1.21.4', { LINGHUE_JAVA_GAME_DIR: gameDir });
    expect(local?.version).toBe('1.21.4');
    expect(local?.local).toBe(true);

    let fetched = 0;
    const result = await ensureOfficialClientJar(
      '1.21.4',
      path.join(gameDir, 'cache'),
      async () => {
        fetched += 1;
        throw new Error('network must not be used');
      },
      undefined,
      undefined,
      undefined,
      { source: 'auto', env: { LINGHUE_JAVA_GAME_DIR: gameDir } },
    );
    expect(result.local).toBe(true);
    expect(fetched).toBe(0);
  });

  it('local-only mode fails clearly when no local Java jar exists', async () => {
    const gameDir = await fs.mkdtemp(path.join(os.tmpdir(), 'linghue-java-game-'));
    await expect(
      ensureOfficialClientJar(
        '1.21.4',
        path.join(gameDir, 'cache'),
        async () => {
          throw new Error('network must not be used');
        },
        undefined,
        undefined,
        undefined,
        { source: 'local', env: { LINGHUE_JAVA_GAME_DIR: gameDir } },
      ),
    ).rejects.toThrow('本机没有找到');
  });

  it('parses the official manifest and prefers the target version', () => {
    const manifest = parseVersionManifest(MANIFEST);
    expect(manifest.latestRelease).toBe('1.21.4');
    expect(chooseManifestEntry(manifest, '1.21.3').id).toBe('1.21.3');
    expect(chooseManifestEntry(manifest, '1.18.2').id).toBe('1.21.4');
    expect(chooseManifestEntry(manifest, '').id).toBe('1.21.4');
  });

  it('reads downloads.client from a version JSON', () => {
    const client = parseClientDownload(
      {
        downloads: {
          client: {
            url: 'https://piston-data.mojang.com/v1/objects/abc/client.jar',
            sha1: 'ABCDEF',
            size: 123,
          },
        },
      },
      '1.21.4',
    );
    expect(client.version).toBe('1.21.4');
    expect(client.sha1).toBe('abcdef');
    expect(client.size).toBe(123);
    expect(() => parseClientDownload({}, '1.21.4')).toThrow('没有客户端 jar');
  });
});

describe('minecraftService — official download cache', () => {
  let root!: string;
  let server!: http.Server;
  let baseUrl!: string;
  const jarBytes = Buffer.from('official-client-jar-payload');
  const sha1 = crypto.createHash('sha1').update(jarBytes).digest('hex');
  let manifestRequests = 0;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'linghue-mc-official-'));
    server = http.createServer((request, response) => {
      if (request.url === '/manifest.json') {
        manifestRequests += 1;
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify({
            latest: { release: '1.21.4' },
            versions: [{ id: '1.21.4', type: 'release', url: `${baseUrl}/version.json` }],
          }),
        );
        return;
      }
      if (request.url === '/version.json') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify({
            downloads: {
              client: { url: `${baseUrl}/client.jar`, sha1, size: jarBytes.length },
            },
          }),
        );
        return;
      }
      if (request.url === '/client.jar') {
        response.writeHead(200, {
          'content-type': 'application/java-archive',
          'content-length': String(jarBytes.length),
        });
        response.end(jarBytes);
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

  it('downloads the client jar, verifies SHA-1 and reuses the cache', async () => {
    const cacheDir = path.join(root, 'cache');
    const progress: string[] = [];
    const first = await ensureOfficialClientJar(
      '1.21.4',
      cacheDir,
      (input, init) => fetch(input, init),
      (item) => progress.push(item.message),
      () => undefined,
      [`${baseUrl}/manifest.json`],
    );
    expect(first.version).toBe('1.21.4');
    expect(first.cached).toBe(false);
    expect(first.jarPath).toBe(path.join(cacheDir, 'vanilla-1.21.4.jar'));
    expect(await fs.readFile(first.jarPath)).toEqual(jarBytes);
    expect(progress.length).toBeGreaterThan(0);

    const requestsBefore = manifestRequests;
    const second = await ensureOfficialClientJar(
      '1.21.4',
      cacheDir,
      (input, init) => fetch(input, init),
      undefined,
      undefined,
      [`${baseUrl}/manifest.json`],
    );
    expect(second.cached).toBe(true);
    expect(manifestRequests).toBe(requestsBefore + 1);
  });
});
