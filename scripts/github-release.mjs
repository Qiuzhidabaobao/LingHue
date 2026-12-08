/**
 * 创建 GitHub Release 并上传安装包（资产上传不受仓库 100MB 文件限制）。
 *
 * 一次性准备：Fine-grained token（仅本仓库，Contents: Read and write）保存到
 * %LOCALAPPDATA%\linghue-token.txt，或设置 GH_TOKEN。
 *
 * 用法：
 *   node scripts/github-release.mjs --tag v0.1.0 \
 *     --file release/LingHue-0.1.0-win-x64.exe \
 *     --notes-file docs/release-notes-v0.1.0.md \
 *     --checksums release/SHA256SUMS.txt
 */
import { createReadStream, promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const OWNER = process.env.GITHUB_OWNER ?? 'Qiuzhidabaobao';
const REPO = process.env.GITHUB_REPO ?? 'LingHue';
const API = 'https://api.github.com';

const args = process.argv.slice(2);
function valueOf(flag) {
  const index = args.indexOf(flag);
  return index >= 0 ? args[index + 1] : undefined;
}

const tag = valueOf('--tag');
const filePath = valueOf('--file');
const notesFile = valueOf('--notes-file');
const checksumsFile = valueOf('--checksums');
const signedManifest = valueOf('--signed-manifest');
const tokenFileArg = valueOf('--token-file');
const draft = args.includes('--draft');

if (!tag || !filePath) {
  console.error('用法: node scripts/github-release.mjs --tag v0.1.0 --file <安装包> [--notes-file <md>] [--checksums <txt>] [--signed-manifest <json>]');
  process.exit(2);
}

async function readToken() {
  if (process.env.GH_TOKEN) return process.env.GH_TOKEN.trim();
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN.trim();
  const candidates = [
    tokenFileArg,
    process.env.LINGHUE_TOKEN_FILE,
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'linghue-token.txt') : null,
    path.join(os.homedir(), '.linghue-token'),
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      const value = (await fs.readFile(candidate, 'utf8')).trim();
      if (value) return value;
    } catch {
      /* next */
    }
  }
  return null;
}

async function api(method, endpoint, token, body, { allow404 = false } = {}) {
  const response = await fetch(`${API}${endpoint}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'LingHue-publisher',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (response.ok) {
    // DELETE endpoints return 204 with an empty body.
    if (response.status === 204) return null;
    return response.json();
  }
  if (allow404 && response.status === 404) return null;
  throw new Error(`${method} ${endpoint} → ${response.status}: ${(await response.text()).slice(0, 500)}`);
}

async function uploadAsset(uploadUrlTemplate, token, file, assetName) {
  const stat = await fs.stat(file);
  const uploadUrl = `${uploadUrlTemplate.split('{')[0]}?name=${encodeURIComponent(assetName)}`;
  const response = await fetch(uploadUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(stat.size),
      'User-Agent': 'LingHue-publisher',
    },
    body: createReadStream(file),
    duplex: 'half',
  });
  if (!response.ok) {
    throw new Error(`上传 ${assetName} 失败 → ${response.status}: ${(await response.text()).slice(0, 500)}`);
  }
  return response.json();
}

async function main() {
  const token = await readToken();
  if (!token) {
    console.error(
      [
        '缺少 GitHub token（Release 资产上传必须使用 API token；SSH 密钥只能推送代码）。',
        '请创建 Fine-grained token（仅 Qiuzhidabaobao/LingHue，Contents: Read and write），',
        '保存到 %LOCALAPPDATA%\\linghue-token.txt，或设置 GH_TOKEN。',
      ].join('\n'),
    );
    process.exit(2);
  }

  const repo = await api('GET', `/repos/${OWNER}/${REPO}`, token);
  console.log(`repo: ${repo.full_name}`);

  const body = notesFile ? await fs.readFile(notesFile, 'utf8') : `LingHue ${tag}`;
  let release = await api('GET', `/repos/${OWNER}/${REPO}/releases/tags/${tag}`, token, null, { allow404: true });
  if (!release) {
    release = await api('POST', `/repos/${OWNER}/${REPO}/releases`, token, {
      tag_name: tag,
      name: `LingHue ${tag}`,
      body,
      draft,
      prerelease: false,
    });
    console.log(`created release ${release.html_url}`);
  } else {
    console.log(`release exists: ${release.html_url}`);
  }

  const files = [{ path: filePath, name: path.basename(filePath) }];
  if (checksumsFile) files.push({ path: checksumsFile, name: path.basename(checksumsFile) });

  if (signedManifest) files.push({ path: signedManifest, name: 'LingHue-update.json' });

  for (const item of files) {
    const existing = (release.assets ?? []).find((asset) => asset.name === item.name);
    if (existing) {
      await api('DELETE', `/repos/${OWNER}/${REPO}/releases/assets/${existing.id}`, token);
      console.log(`replaced existing asset: ${item.name}`);
    }
    const asset = await uploadAsset(release.upload_url, token, item.path, item.name);
    console.log(`uploaded ${asset.name} (${(asset.size / 1024 / 1024).toFixed(1)} MB)`);
  }

  console.log(`release: ${release.html_url}`);
}

main().catch((error) => {
  console.error(error.message || error);
  process.exit(1);
});
