import { promises as fs } from 'node:fs';
import path from 'node:path';
import { assertSafeRelativePath, resolveWithin } from '../utils/fsx';

const BLOCKED = /\.(exe|dll|com|scr|pif|application|gadget|chm|msi|msp|msix|appx|bat|cmd|ps1|psm1|psd1|ps1xml|vbs|vbe|vb|js|jse|mjs|cjs|ts|sh|bash|zsh|fish|py|pyw|rb|pl|php|lua|jar|class|dex|apk|so(?:\.\d+)*|dylib|sys|drv|ocx|cpl|reg|lnk|url|desktop|hta|inf|scf|wsf|wsh|sct|command|app|workflow|mcfunction|mcaddon|html?|svg|wasm)$/i;
const EXPECTED = /\.(png|jpe?g|webp|tga|bmp|gif|dds|ktx2?|json|jsonc|mcmeta|lang|ogg|wav|fsb|mp3|flac|ttf|otf|woff2?|hex|properties|fsh|vsh|glsl|frag|vert|hlsl|material|txt|md|csv|ya?ml)$/i;
const COMMAND_PATH = /(?:^|\/)(?:scripts|functions)(?:\/|$)|^data\//i;
const INVISIBLE = /[\u007f-\u009f\u202a-\u202e\u2066-\u2069]/;

export type PackSecurityWarning = (message: string) => void;

function refuse(file: string, reason: string): never {
  throw new Error('材质包安全检查已阻止操作：' + reason + '（' + JSON.stringify(file) + '）');
}

function checkedRelativePath(file: string): string {
  try {
    return assertSafeRelativePath(file);
  } catch {
    return refuse(file, '路径格式不安全');
  }
}

export async function resolvePackFile(root: string, relative: string): Promise<string> {
  const target = resolveWithin(root, relative);
  let current = root;
  for (const part of relative.split('/')) {
    current = path.join(current, part);
    try {
      const stat = await fs.lstat(current);
      if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile())) {
        refuse(relative, '不允许符号链接、目录联接或特殊文件');
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      break;
    }
  }
  return target;
}

export function assertPackFile(file: string, data?: Uint8Array): void {
  const relative = checkedRelativePath(file);
  if (INVISIBLE.test(relative) || relative.split('/').some((part) => part.endsWith('.'))) {
    refuse(file, '文件名存在隐蔽字符或不安全的路径格式');
  }
  if (BLOCKED.test(relative) || COMMAND_PATH.test(relative)) {
    refuse(file, '包含程序、脚本、指令或可启动文件');
  }
  if (!data) return;
  const [a, b, c, d] = data.subarray(0, 4);
  if ((a === 0x4d && b === 0x5a && data.byteLength >= 64) ||
      (a === 0x7f && b === 0x45 && c === 0x4c && d === 0x46) ||
      (a === 0xca && b === 0xfe && c === 0xba && d === 0xbe) ||
      (a === 0xcf && b === 0xfa && c === 0xed && d === 0xfe) ||
      (a === 0xfe && b === 0xed && c === 0xfa && (d === 0xce || d === 0xcf)) ||
      (a === 0xce && b === 0xfa && c === 0xed && d === 0xfe) ||
      (a === 0x23 && b === 0x21)) {
    refuse(file, '文件内容有程序或脚本特征');
  }
  if (relative.toLowerCase() === 'manifest.json') {
    let manifest: { modules?: unknown[] } | undefined;
    try {
      manifest = JSON.parse(Buffer.from(data).toString('utf8').replace(/^\uFEFF/, ''));
    } catch {
      // The project parser handles malformed JSON.
    }
    if (Array.isArray(manifest?.modules) && manifest.modules.some((module) =>
      module && typeof module === 'object' && 'type' in module &&
      /^(script|javascript|data)$/i.test(String(module.type)),
    )) refuse(file, '基岩清单声明了脚本或行为包模块');
  }
}

export function isIgnoredClientJarEntry(file: string): boolean {
  const normalized = checkedRelativePath(file);
  // A Java client JAR is a source for assets only. Its game classes, metadata
  // and bundled data pack are never imported as editable resources.
  return /^(?:data|META-INF)\//i.test(normalized) ||
    (!/^assets\//i.test(normalized) && /\.class$/i.test(normalized));
}

export function reportUnexpectedPackFiles(files: Iterable<string>, warn?: PackSecurityWarning): void {
  if (!warn) return;
  const examples: string[] = [];
  let count = 0;
  for (const file of files) {
    if (EXPECTED.test(file) || /(?:^|\/)(?:readme|license|licence|changelog|credits)(?:\.[a-z0-9]+)?$/i.test(file)) continue;
    if (examples.length < 5) examples.push(JSON.stringify(file));
    count++;
  }
  if (count) warn('发现 ' + count + ' 个非典型材质包文件，请确认来源。' + examples.join('、'));
}

export async function auditPackDirectory(root: string, warn?: PackSecurityWarning, project = false): Promise<void> {
  const files: string[] = [];
  const stat = await fs.lstat(root);
  if (!stat.isDirectory()) refuse(root, '请选择真实文件夹');
  async function visit(dir: string, prefix: string): Promise<void> {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const relative = prefix + entry.name;
      const absolute = path.join(dir, entry.name);
      checkedRelativePath(relative);
      if (entry.isSymbolicLink()) refuse(relative, '不允许符号链接或目录联接');
      if (project && !prefix && entry.name.toLowerCase() === '.linghue' && entry.isDirectory()) continue;
      if (/^(?:\.git|\.svn|__MACOSX)(?:\/|$)/i.test(relative)) continue;
      if (entry.isDirectory()) {
        await visit(absolute, relative + '/');
      } else if (entry.isFile()) {
        assertPackFile(relative);
        if (relative.toLowerCase() === 'manifest.json') {
          assertPackFile(relative, await fs.readFile(absolute));
        } else {
          const handle = await fs.open(absolute, 'r');
          try {
            const header = Buffer.alloc(64);
            const { bytesRead } = await handle.read(header, 0, header.length, 0);
            assertPackFile(relative, header.subarray(0, bytesRead));
          } finally {
            await handle.close();
          }
        }
        files.push(relative);
      } else {
        refuse(relative, '不支持特殊文件');
      }
    }
  }
  await visit(root, '');
  reportUnexpectedPackFiles(files, warn);
}
