import { createHash } from 'node:crypto';
import { lstatSync, promises as fs } from 'node:fs';
import path from 'node:path';

const activeRestores = new Set<string>();

function transactionPath(root: string): string {
  const normalized = process.platform === 'win32' ? root.toLowerCase() : root;
  const key = createHash('sha256').update(normalized).digest('hex').slice(0, 24);
  return path.join(path.dirname(root), '.linghue-restore-pending-' + key);
}

async function isDirectory(dir: string): Promise<boolean> {
  const stat = await fs.lstat(dir).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (stat && !stat.isDirectory()) throw new Error('快照目录必须是普通文件夹：' + dir);
  return stat !== null;
}

/** Keeps an interrupted project selectable in the recent-project list. */
export function hasInterruptedRestore(root: string): boolean {
  const transaction = transactionPath(root);
  if (activeRestores.has(transaction)) return false;
  return Boolean(
    lstatSync(transaction, { throwIfNoEntry: false })?.isDirectory() &&
    lstatSync(path.join(transaction, 'original'), { throwIfNoEntry: false })?.isDirectory(),
  );
}

/** A crash between the two renames leaves the complete original here. */
export async function recoverInterruptedRestore(root: string): Promise<void> {
  if (await isDirectory(root)) return;
  const transaction = transactionPath(root);
  if (activeRestores.has(transaction) || !(await isDirectory(transaction))) return;
  const original = path.join(transaction, 'original');
  if (await isDirectory(original)) await fs.rename(original, root);
}

async function archivePreviousProject(root: string, transaction: string): Promise<void> {
  const original = path.join(transaction, 'original');
  if (!(await isDirectory(original))) return;
  const backup = await fs.mkdtemp(path.join(path.dirname(root), '.linghue-snapshot-backup-'));
  try {
    await fs.rename(original, path.join(backup, path.basename(root)));
  } catch (error) {
    await fs.rmdir(backup).catch(() => undefined);
    throw error;
  }
}

/** Prepares a complete replacement before moving the live tree out of the way. */
export async function replaceProjectDirectory(
  root: string,
  prepare: (staging: string) => Promise<void>,
): Promise<void> {
  const parent = path.dirname(root);
  if (parent === root) throw new Error('无法在磁盘根目录恢复快照');
  const transaction = transactionPath(root);
  if (activeRestores.has(transaction)) throw new Error('该项目正在恢复快照');
  activeRestores.add(transaction);
  try {
    await swapProject(root, transaction, prepare);
  } finally {
    activeRestores.delete(transaction);
  }
}

async function swapProject(
  root: string,
  transaction: string,
  prepare: (staging: string) => Promise<void>,
): Promise<void> {
  const staging = path.join(transaction, 'staging');
  const original = path.join(transaction, 'original');
  if (await isDirectory(transaction)) {
    // Finish archiving a backup left by an earlier successful restore.
    if (!(await isDirectory(root))) throw new Error('项目需要重新打开以恢复上次中断的快照操作');
    await archivePreviousProject(root, transaction);
    await fs.rm(staging, { recursive: true, force: true });
    await fs.rmdir(transaction);
  }
  await fs.mkdir(transaction, { mode: 0o700 });

  let keepOriginal = false;
  try {
    await fs.mkdir(staging);
    await prepare(staging);
    await fs.rename(root, original);
    keepOriginal = true;
    try {
      await fs.rename(staging, root);
    } catch (error) {
      try {
        await fs.rename(original, root);
        keepOriginal = false;
      } catch {
        throw new Error('快照恢复已中断，原项目保存在 ' + original, { cause: error });
      }
      throw error;
    }
    // A failure to relocate the backup leaves it intact in the transaction directory.
    try {
      await archivePreviousProject(root, transaction);
      keepOriginal = false;
    } catch {
      // Retried the next time the project is restored.
    }
  } finally {
    if (!keepOriginal) await fs.rm(transaction, { recursive: true, force: true }).catch(() => undefined);
  }
}
