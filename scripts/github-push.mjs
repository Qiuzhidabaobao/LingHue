/**
 * 用 GitHub Git Data API 发布当前源码（无需安装 Git）。
 *
 * 一次性准备：
 *   1. GitHub → Settings → Developer settings → Personal access tokens →
 *      Fine-grained tokens → 只授权 Qiuzhidabaobao/LingHue，权限 Contents: Read and write；
 *   2. 把 token 写进 %LOCALAPPDATA%\linghue-token.txt（单行，仓库外）。
 *
 * 用法：
 *   node scripts/github-push.mjs                     # 提交并推送，提交信息 = release: v<package.version>
 *   node scripts/github-push.mjs --dry-run           # 只列出会新增/修改/删除的文件（无需 token）
 *   node scripts/github-push.mjs --message "..."     # 自定义提交信息
 *   node scripts/github-push.mjs --token-file "%LOCALAPPDATA%\linghue-token.txt"
 *
 * 也可以用环境变量 GH_TOKEN 提供 token（优先级最高）。
 * token 只存在于本进程内存中，不会写进任何文件或提交。
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';

const OWNER = process.env.GITHUB_OWNER ?? 'Qiuzhidabaobao';
const REPO = process.env.GITHUB_REPO ?? 'LingHue';
const BRANCH = process.env.GITHUB_BRANCH ?? 'main';
const API = 'https://api.github.com';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const messageArg = valueOf('--message');
const bodyArg = valueOf('--body');
const tokenFileArg = valueOf('--token-file');

function valueOf(flag) {
  const index = args.indexOf(flag);
  return index >= 0 ? args[index + 1] : undefined;
}

const root = path.resolve(process.cwd());
const EXCLUDE_TOP = new Set([
  'node_modules',
  'dist',
  'release',
  'artifacts',
  '.tmp',
  '.git',
  'coverage',
  '.vite',
]);

function tokenPathCandidates() {
  return [
    tokenFileArg,
    process.env.LINGHUE_TOKEN_FILE,
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'linghue-token.txt') : null,
    path.join(os.homedir(), '.linghue-token'),
  ].filter(Boolean);
}

async function readToken() {
  if (process.env.GH_TOKEN) return process.env.GH_TOKEN.trim();
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN.trim();
  for (const candidate of tokenPathCandidates()) {
    try {
      const value = (await fs.readFile(candidate, 'utf8')).trim();
      if (value) return value;
    } catch {
      /* try next */
    }
  }
  return null;
}

async function api(method, endpoint, body, token, { allow404 = false } = {}) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const response = await fetch(`${API}${endpoint}`, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'LingHue-publisher',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (response.ok) return response.json();
    // An empty repository reports 409 "Git Repository is empty" for ref lookups.
    if (allow404 && (response.status === 404 || response.status === 409)) return null;
    const text = await response.text();
    if (response.status >= 500 && attempt < 4) {
      await new Promise((resolve) => setTimeout(resolve, 1200 * (attempt + 1)));
      continue;
    }
    throw new Error(`${method} ${endpoint} → ${response.status}: ${text.slice(0, 500)}`);
  }
  throw new Error(`${method} ${endpoint} failed after retries`);
}

async function walk(dir, prefix = '') {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (!prefix && EXCLUDE_TOP.has(entry.name)) continue;
    if (entry.name.endsWith('.log')) continue;
    const absolute = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await walk(absolute, rel)));
    else if (entry.isFile()) files.push({ rel, absolute });
  }
  return files;
}

function gitBlobSha(buffer) {
  return crypto.createHash('sha1').update(`blob ${buffer.length}\0`).update(buffer).digest('hex');
}

async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}

async function main() {
  const token = await readToken();
  if (!token && !dryRun) {
    console.error(
      [
        '缺少 GitHub token。',
        '请创建 Fine-grained token（仅 Qiuzhidabaobao/LingHue，Contents: Read and write），',
        '保存到 %LOCALAPPDATA%\\linghue-token.txt，或设置 GH_TOKEN 环境变量。',
        '也可以先运行 --dry-run 查看将要提交的改动。',
      ].join('\n'),
    );
    process.exit(2);
  }

  const repo = await api('GET', `/repos/${OWNER}/${REPO}`, null, token);
  console.log(`repo: ${repo.full_name} (default branch: ${repo.default_branch})`);

  const ref = await api('GET', `/repos/${OWNER}/${REPO}/git/ref/heads/${BRANCH}`, null, token, {
    allow404: true,
  });
  let parentSha = ref?.object?.sha ?? null;
  let remoteTree = new Map();
  if (parentSha) {
    const commit = await api('GET', `/repos/${OWNER}/${REPO}/git/commits/${parentSha}`, null, token);
    const tree = await api(
      'GET',
      `/repos/${OWNER}/${REPO}/git/trees/${commit.tree.sha}?recursive=1`,
      null,
      token,
    );
    for (const entry of tree.tree ?? []) {
      if (entry.type === 'blob') remoteTree.set(entry.path, entry.sha);
    }
    console.log(`current head: ${parentSha.slice(0, 7)} (${remoteTree.size} files)`);
  } else {
    console.log('current head: (empty repository)');
  }

  const files = await walk(root);
  const localTree = new Map();
  const contents = new Map();
  let oversized = 0;
  for (const file of files) {
    const buffer = await fs.readFile(file.absolute);
    if (buffer.length > 95 * 1024 * 1024) {
      console.error(`文件超过 GitHub 100MB 限制：${file.rel}`);
      oversized += 1;
    }
    const rel = file.rel.replace(/\\/g, '/');
    localTree.set(rel, gitBlobSha(buffer));
    contents.set(rel, buffer);
  }
  if (oversized > 0) process.exit(1);

  const added = [];
  const modified = [];
  for (const [rel, sha] of localTree) {
    if (!remoteTree.has(rel)) added.push(rel);
    else if (remoteTree.get(rel) !== sha) modified.push(rel);
  }
  const deleted = [...remoteTree.keys()].filter((rel) => !localTree.has(rel)).sort();

  console.log(`files: ${localTree.size} (新增 ${added.length} / 修改 ${modified.length} / 删除 ${deleted.length})`);
  for (const rel of added.slice(0, 20)) console.log(`  + ${rel}`);
  for (const rel of modified.slice(0, 20)) console.log(`  ~ ${rel}`);
  for (const rel of deleted.slice(0, 20)) console.log(`  - ${rel}`);
  if (added.length + modified.length + deleted.length > 60) {
    console.log(`  …（其余 ${added.length + modified.length + deleted.length - 60} 项省略）`);
  }

  if (dryRun) {
    console.log('dry-run：未上传任何内容。');
    return;
  }

  const packageJson = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
  const message = messageArg ?? `release: v${packageJson.version}`;
  const body =
    bodyArg ??
    [
      `版本：v${packageJson.version}`,
      `变更：新增 ${added.length} / 修改 ${modified.length} / 删除 ${deleted.length} 个文件`,
      `测试：见 CHANGELOG.md`,
    ].join('\n');

  const user = await api('GET', '/user', null, token);
  const author = {
    name: user.name || user.login,
    email: `${user.id}+${user.login}@users.noreply.github.com`,
    date: new Date().toISOString(),
  };

  // Reuse blob SHAs whose content is unchanged to keep the push fast.
  const treeEntries = [];
  let uploaded = 0;
  const ordered = [...localTree.keys()].sort();
  await mapLimit(ordered, 6, async (rel, index) => {
    let sha = localTree.get(rel);
    if (!remoteTree.has(rel) || remoteTree.get(rel) !== sha) {
      const created = await api('POST', `/repos/${OWNER}/${REPO}/git/blobs`, {
        content: contents.get(rel).toString('base64'),
        encoding: 'base64',
      }, token);
      sha = created.sha;
      uploaded += 1;
      if (uploaded % 20 === 0) console.log(`  uploaded ${uploaded} blobs…`);
    }
    treeEntries.push({ path: rel, mode: '100644', type: 'blob', sha });
    void index;
  });

  const tree = await api('POST', `/repos/${OWNER}/${REPO}/git/trees`, { tree: treeEntries }, token);
  const commit = await api(
    'POST',
    `/repos/${OWNER}/${REPO}/git/commits`,
    { message: `${message}\n\n${body}`, tree: tree.sha, parents: parentSha ? [parentSha] : [], author, committer: author },
    token,
  );
  if (parentSha) {
    await api('PATCH', `/repos/${OWNER}/${REPO}/git/refs/heads/${BRANCH}`, { sha: commit.sha, force: false }, token);
  } else {
    await api('POST', `/repos/${OWNER}/${REPO}/git/refs`, { ref: `refs/heads/${BRANCH}`, sha: commit.sha }, token);
  }

  console.log(`✔ pushed ${uploaded} changed blobs, commit ${commit.sha.slice(0, 7)} → ${BRANCH}`);
  console.log(`  https://github.com/${OWNER}/${REPO}/commit/${commit.sha}`);
}

main().catch((error) => {
  console.error(error.message || error);
  process.exit(1);
});
