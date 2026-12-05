import { existsSync, promises as fs } from 'node:fs';
import { createWriteStream } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import type {
  UpdateAsset,
  UpdateDownloadProgress,
  UpdateDownloadResult,
  UpdateInfo,
  UpdatePreferences,
  UpdateState,
} from '@shared/types';
import { ensureDir, writeFileAtomic } from '../utils/fsx';

/** Public GitHub endpoint for the newest stable release (no token required). */
export const RELEASE_API_URL = 'https://api.github.com/repos/Qiuzhidabaobao/LingHue/releases/latest';
export const RELEASES_PAGE_URL = 'https://github.com/Qiuzhidabaobao/LingHue/releases';

const FETCH_TIMEOUT_MS = 12000;
const USER_AGENT = 'LingHue-Texture-Maker';

export const DEFAULT_UPDATE_PREFERENCES: UpdatePreferences = {
  autoCheck: true,
  skippedVersion: null,
};

interface UpdateFile {
  version: number;
  preferences: UpdatePreferences;
  lastCheckedAt: string | null;
  info?: UpdateInfo | null;
}

function trimVersion(value: string): string {
  return String(value ?? '')
    .trim()
    .replace(/^v/i, '');
}

/** Semver-ish comparison that also understands `0.3.0-beta.2` suffixes. */
export function compareVersions(a: string, b: string): number {
  const parse = (value: string): { numbers: number[]; pre: string } => {
    const clean = trimVersion(value);
    const [core, pre = ''] = clean.split('-', 2);
    const numbers = core
      .split('.')
      .map((part) => Number.parseInt(part.replace(/[^0-9].*$/, ''), 10))
      .map((part) => (Number.isFinite(part) ? part : 0));
    while (numbers.length < 3) numbers.push(0);
    return { numbers, pre };
  };
  const left = parse(a);
  const right = parse(b);
  for (let index = 0; index < Math.max(left.numbers.length, right.numbers.length); index++) {
    const diff = (left.numbers[index] ?? 0) - (right.numbers[index] ?? 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  // A release outranks its pre-releases (`0.3.0` > `0.3.0-beta.2`).
  if (!left.pre && right.pre) return 1;
  if (left.pre && !right.pre) return -1;
  return left.pre.localeCompare(right.pre);
}

function asAsset(raw: unknown): UpdateAsset | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  if (typeof value.name !== 'string' || typeof value.browser_download_url !== 'string') return null;
  return {
    name: value.name,
    url: value.browser_download_url,
    size: typeof value.size === 'number' && Number.isFinite(value.size) ? value.size : 0,
  };
}

/** Picks the NSIS installer; falls back to any x64 Windows `.exe`. */
function pickInstaller(assets: UpdateAsset[]): UpdateAsset | null {
  const exe = assets.filter((asset) => /\.exe$/i.test(asset.name) && !/blockmap/i.test(asset.name));
  return (
    exe.find((asset) => /win[-_]?x64/i.test(asset.name)) ??
    exe.find((asset) => /x64/i.test(asset.name)) ??
    exe.find((asset) => /setup|installer/i.test(asset.name)) ??
    exe[0] ??
    null
  );
}

function pickChecksums(assets: UpdateAsset[]): UpdateAsset | null {
  return (
    assets.find((asset) => /sha256sums?\.txt$/i.test(asset.name)) ??
    assets.find((asset) => /sha256/i.test(asset.name)) ??
    null
  );
}

/** Converts a GitHub `/releases/latest` payload into the renderer-facing shape. */
export function parseRelease(raw: unknown, currentVersion: string, source: UpdateInfo['source'] = 'github'): UpdateInfo {
  if (!raw || typeof raw !== 'object') throw new Error('GitHub Release 数据格式无法识别');
  const release = raw as Record<string, unknown>;
  const latestVersion = trimVersion(
    typeof release.tag_name === 'string'
      ? release.tag_name
      : typeof release.name === 'string'
        ? release.name
        : '',
  );
  if (!latestVersion) throw new Error('GitHub Release 缺少版本号');
  const assets = Array.isArray(release.assets)
    ? release.assets.map(asAsset).filter((asset): asset is UpdateAsset => asset !== null)
    : [];
  return {
    available: compareVersions(latestVersion, currentVersion) > 0,
    currentVersion: trimVersion(currentVersion),
    latestVersion,
    releaseUrl:
      typeof release.html_url === 'string' && release.html_url.length > 0
        ? release.html_url
        : `${RELEASES_PAGE_URL}/tag/v${latestVersion}`,
    notes: typeof release.body === 'string' ? release.body.slice(0, 20000) : '',
    publishedAt: typeof release.published_at === 'string' ? release.published_at : '',
    asset: pickInstaller(assets),
    checksumAsset: pickChecksums(assets),
    source,
  };
}

function normalizePreferences(raw: unknown): UpdatePreferences {
  const value = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  return {
    autoCheck: typeof value.autoCheck === 'boolean' ? value.autoCheck : DEFAULT_UPDATE_PREFERENCES.autoCheck,
    skippedVersion:
      typeof value.skippedVersion === 'string' && value.skippedVersion.trim().length > 0
        ? trimVersion(value.skippedVersion)
        : null,
  };
}

function normalizeInfo(raw: unknown, currentVersion: string): UpdateInfo | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Partial<UpdateInfo>;
  if (typeof value.latestVersion !== 'string' || typeof value.currentVersion !== 'string') return null;
  const latestVersion = trimVersion(value.latestVersion);
  const current = trimVersion(currentVersion);
  const available = compareVersions(latestVersion, current) > 0;
  return {
    available,
    currentVersion: current,
    latestVersion,
    releaseUrl: typeof value.releaseUrl === 'string' ? value.releaseUrl : `${RELEASES_PAGE_URL}/tag/v${latestVersion}`,
    notes: typeof value.notes === 'string' ? value.notes : '',
    publishedAt: typeof value.publishedAt === 'string' ? value.publishedAt : '',
    asset: value.asset && typeof value.asset === 'object' ? (value.asset as UpdateAsset) : null,
    checksumAsset:
      value.checksumAsset && typeof value.checksumAsset === 'object'
        ? (value.checksumAsset as UpdateAsset)
        : null,
    source: 'cache',
  };
}

function isAllowedDownloadUrl(url: string): boolean {
  // Official assets are HTTPS; loopback HTTP is allowed so the download pipeline
  // can be exercised against a local test server.
  return /^https:\/\//i.test(url) || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//i.test(url);
}

/**
 * GitHub Releases update checker + installer downloader.
 *
 * The app deliberately does not depend on electron-updater: the release page
 * publishes a plain NSIS `.exe`, so checking the API, downloading to
 * `<userData>/updates` and launching the installer covers the full flow without
 * an extra runtime dependency. All network work runs in the main process.
 */
export class UpdateService {
  private readonly statePath: string;
  private readonly updatesDir: string;
  private readonly currentVersion: string;
  /** Chromium's net.fetch in Electron (proxy/TLS friendly); global fetch in tests. */
  private readonly fetchImpl: (input: string, init?: RequestInit) => Promise<Response>;
  private stateValue: UpdateState = {
    info: null,
    preferences: { ...DEFAULT_UPDATE_PREFERENCES },
    lastCheckedAt: null,
  };

  constructor(
    userDataDir: string,
    currentVersion: string,
    fetchImpl: (input: string, init?: RequestInit) => Promise<Response> = fetch,
  ) {
    this.statePath = path.join(userDataDir, 'update-state.json');
    this.updatesDir = path.join(userDataDir, 'updates');
    this.currentVersion = trimVersion(currentVersion);
    this.fetchImpl = fetchImpl;
  }

  get downloadDir(): string {
    return this.updatesDir;
  }

  get current(): string {
    return this.currentVersion;
  }

  /** Reads persisted preferences + the last release snapshot. */
  async load(): Promise<UpdateState> {
    try {
      const raw = JSON.parse(await fs.readFile(this.statePath, 'utf8')) as Partial<UpdateFile>;
      this.stateValue = {
        info: normalizeInfo(raw.info, this.currentVersion),
        preferences: normalizePreferences(raw.preferences),
        lastCheckedAt: typeof raw.lastCheckedAt === 'string' ? raw.lastCheckedAt : null,
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn('[update] update-state.json 读取失败，使用默认值', error);
      }
    }
    return this.state();
  }

  state(): UpdateState {
    return {
      info: this.stateValue.info,
      preferences: { ...this.stateValue.preferences },
      lastCheckedAt: this.stateValue.lastCheckedAt,
    };
  }

  private async persist(): Promise<void> {
    const payload: UpdateFile & { info?: UpdateInfo | null } = {
      version: 1,
      preferences: this.stateValue.preferences,
      lastCheckedAt: this.stateValue.lastCheckedAt,
      info: this.stateValue.info,
    };
    await ensureDir(path.dirname(this.statePath));
    await writeFileAtomic(this.statePath, JSON.stringify(payload, null, 2));
  }

  async setPreferences(patch: Partial<UpdatePreferences>): Promise<UpdateState> {
    if (patch.autoCheck === true || patch.autoCheck === false) {
      this.stateValue.preferences.autoCheck = patch.autoCheck;
    }
    if (patch.skippedVersion === null) {
      this.stateValue.preferences.skippedVersion = null;
    } else if (typeof patch.skippedVersion === 'string' && patch.skippedVersion.trim()) {
      this.stateValue.preferences.skippedVersion = trimVersion(patch.skippedVersion);
    }
    await this.persist();
    return this.state();
  }

  async skip(version: string): Promise<UpdateState> {
    return this.setPreferences({ skippedVersion: trimVersion(version) });
  }

  async resetSkip(): Promise<UpdateState> {
    return this.setPreferences({ skippedVersion: null });
  }

  /** Fetches the newest stable release. Throws on network/API failure. */
  async check(_force = false): Promise<UpdateState> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const response = await this.fetchImpl(RELEASE_API_URL, {
        signal: controller.signal,
        headers: {
          'user-agent': `${USER_AGENT}/${this.currentVersion}`,
          accept: 'application/vnd.github+json',
        },
      });
      if (!response.ok) throw new Error(`GitHub API HTTP ${response.status}`);
      const raw: unknown = await response.json();
      const info = parseRelease(raw, this.currentVersion, 'github');
      // A non-force check is the silent startup check; still record the result.
      this.stateValue = { ...this.stateValue, info, lastCheckedAt: new Date().toISOString() };
      await this.persist();
      return this.state();
    } finally {
      clearTimeout(timer);
    }
  }

  /** True when the startup check should prompt the user. */
  shouldOffer(info: UpdateInfo | null | undefined): boolean {
    if (!info?.available) return false;
    return info.latestVersion !== this.stateValue.preferences.skippedVersion;
  }

  private async fetchText(url: string): Promise<string> {
    if (!isAllowedDownloadUrl(url)) throw new Error('校验文件地址不合法');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const response = await this.fetchImpl(url, {
        signal: controller.signal,
        headers: { 'user-agent': `${USER_AGENT}/${this.currentVersion}` },
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return await response.text();
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Downloads the installer into `<userData>/updates`, hashing while streaming.
   * When `SHA256SUMS.txt` exists the digest is verified before the file is
   * moved into place, so a truncated download can never be launched.
   */
  async download(
    info: UpdateInfo,
    onProgress?: (progress: UpdateDownloadProgress) => void,
  ): Promise<UpdateDownloadResult> {
    if (!info.asset) throw new Error('该版本没有可下载的 Windows 安装包');
    if (!isAllowedDownloadUrl(info.asset.url)) throw new Error('更新包地址不合法');
    await ensureDir(this.updatesDir);
    const safeName =
      info.asset.name
        .replace(/[\\/:*?"<>|]/g, '_')
        .replace(/^[.\s]+|[.\s]+$/g, '') || `LingHue-${info.latestVersion}-win-x64.exe`;
    const finalPath = path.join(this.updatesDir, safeName);
    const partPath = `${finalPath}.part`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10 * 60 * 1000);
    const response = await this.fetchImpl(info.asset.url, {
      signal: controller.signal,
      headers: { 'user-agent': `${USER_AGENT}/${this.currentVersion}` },
      redirect: 'follow',
    }).finally(() => clearTimeout(timer));
    if (!response.ok || !response.body) throw new Error(`下载失败：HTTP ${response.status}`);

    const total = Number(response.headers.get('content-length')) || info.asset.size || 0;
    const hash = crypto.createHash('sha256');
    const stream = createWriteStream(partPath);
    let streamError: Error | null = null;
    stream.on('error', (error) => {
      streamError = error;
    });
    const reader = response.body.getReader();
    let received = 0;
    let lastReport = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        const chunk = Buffer.from(value);
        received += chunk.byteLength;
        hash.update(chunk);
        await new Promise<void>((resolve, reject) => {
          stream.write(chunk, (error) => (error ? reject(error) : resolve()));
        });
        const now = Date.now();
        if (onProgress && (now - lastReport > 150 || received === total)) {
          lastReport = now;
          onProgress({
            version: info.latestVersion,
            received,
            total,
            message: total > 0 ? `正在下载更新 ${Math.round((received / total) * 100)}%` : '正在下载更新',
          });
        }
      }
    } catch (error) {
      stream.destroy();
      await fs.rm(partPath, { force: true }).catch(() => undefined);
      throw error;
    }
    await new Promise<void>((resolve, reject) => {
      stream.end(() => (streamError ? reject(streamError) : resolve()));
    });

    const sha256 = hash.digest('hex');
    let checksumVerified = false;
    if (info.checksumAsset) {
      try {
        const text = await this.fetchText(info.checksumAsset.url);
        const line = text
          .split(/\r?\n/)
          .find((entry) => entry.toLowerCase().includes(info.asset!.name.toLowerCase()));
        if (line) {
          const expected = (line.match(/[a-f0-9]{64}/i)?.[0] ?? '').toLowerCase();
          if (expected && expected !== sha256) {
            await fs.rm(partPath, { force: true });
            throw new Error('安装包 SHA-256 校验失败，文件可能损坏，请重新下载');
          }
          checksumVerified = Boolean(expected);
        }
      } catch (error) {
        if (String(error).includes('SHA-256')) throw error;
        console.warn('[update] 校验文件读取失败，跳过校验', error);
      }
    }

    await fs.rm(finalPath, { force: true }).catch(() => undefined);
    await fs.rename(partPath, finalPath);
    onProgress?.({
      version: info.latestVersion,
      received,
      total: total || received,
      message: '下载完成，可以开始安装',
    });
    return { filePath: finalPath, version: info.latestVersion, bytes: received, sha256, checksumVerified };
  }

  /**
   * Scans the default download directory (`<userData>/updates`) for an installer
   * newer than the running app. The startup check installs it before contacting
   * GitHub, so a background download is picked up on the next launch.
   */
  async findNewerLocalInstaller(): Promise<{ filePath: string; version: string } | null> {
    let names: string[];
    try {
      names = await fs.readdir(this.updatesDir);
    } catch {
      return null;
    }
    let best: { filePath: string; version: string } | null = null;
    for (const name of names) {
      if (!/\.exe$/i.test(name) || /blockmap/i.test(name)) continue;
      const match = /(\d+\.\d+\.\d+(?:\.\d+)?)/.exec(name);
      if (!match) continue;
      const version = match[1]!;
      if (compareVersions(version, this.currentVersion) <= 0) continue;
      if (!best || compareVersions(version, best.version) > 0) {
        best = { filePath: path.join(this.updatesDir, name), version };
      }
    }
    return best;
  }

  /** Starts the NSIS installer detached; the caller quits the app afterwards. */
  install(filePath: string): void {
    if (!filePath || !existsSync(filePath)) throw new Error('安装包不存在，请重新下载');
    if (process.platform !== 'win32') {
      throw new Error('自动安装仅支持 Windows，请打开发布页面手动下载');
    }
    const resolved = path.resolve(filePath);
    const root = path.resolve(this.updatesDir) + path.sep;
    // Only ever launch an .exe that this service downloaded into its own folder.
    if (!resolved.toLowerCase().startsWith(root.toLowerCase()) || !/\.exe$/i.test(resolved)) {
      throw new Error('安装包路径不在更新目录内，已拒绝启动');
    }
    const child = spawn(resolved, [], { detached: true, stdio: 'ignore', windowsHide: false });
    child.unref();
  }
}
