import { watch, type FSWatcher } from 'node:fs';
import type { ProjectStore } from './projectStore';
import type { AppEvent } from '@shared/types';

export function isPackChange(filename: string | null): boolean {
  if (!filename) return true;
  const value = filename.replace(/\\/g, '/');
  return !/(?:^|\/)\.linghue(?:\/|$)/i.test(value) &&
    !/(?:^|\/)(?:Thumbs\.db|desktop\.ini|\.DS_Store)$|\.tmp$/i.test(value);
}

type Target = Pick<ProjectStore, 'root'|'indexCheckPending'|'partialIndex'|'reconcileIndex'>;

/** A single checker per open session. Heavy scans never own the IPC dispatch lock.
 * Events seen during a check are coalesced into one follow-up pass. */
export class ProjectMonitor {
  private timer?: ReturnType<typeof setTimeout>;
  private observer?: FSWatcher;
  private checking?: Promise<void>;
  private changed = false;
  private closed = false;
  private lastCheck = 0;
  private first = true;
  private readonly root: string;

  constructor(
    private target: Target,
    private emit: (event: AppEvent) => void,
    private ready: () => void,
  ) { this.root = target.root; }

  start() {
    this.timer = setTimeout(() => {
      if (this.closed) return;
      this.observe();
      void this.verify().catch(() => { /* The error is shown in the workspace. */ });
    }, 160);
  }

  private observe() {
    if (this.observer || this.closed || process.platform === 'linux') return;
    try {
      this.observer = watch(this.root, {recursive: true, persistent: false}, (_, name) => {
        if (isPackChange(name)) this.schedule();
      });
      this.observer.on('error', () => {
        this.observer?.close();
        this.observer = undefined;
        this.schedule();
      });
    } catch { /* Changes are still checked when the window regains focus. */ }
  }

  focus() {
    if (!this.observer) this.observe();
    if (!this.checking && Date.now() - this.lastCheck > 10000) this.schedule(320);
  }

  schedule(delay = 850) {
    if (this.closed) return;
    this.changed = true;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { void this.verify().catch(() => undefined); }, delay);
  }

  /** Consumers of the whole package must wait for a trustworthy index. */
  async verify(): Promise<void> {
    while (!this.closed) {
      if (this.checking) { await this.checking; continue; }
      if (!this.first && !this.changed && !this.target.indexCheckPending) return;
      clearTimeout(this.timer);
      const force = this.changed;
      this.changed = false;
      this.checking = this.check(force).finally(() => {this.checking = undefined;});
      await this.checking;
      if (!this.changed) break;
    }
    if (this.closed || this.target.root !== this.root) throw Error('项目已切换，请重新操作。');
  }

  private async check(force: boolean) {
    if (this.first) this.observe();
    const partial = this.target.partialIndex;
    const needsCheck = force || this.target.indexCheckPending;
    const start = performance.now();
    const report = (state: 'checking'|'ready'|'error', changed = false, message?: string) => {
      if (!this.closed && this.target.root === this.root) {
        this.emit({type:'project:index', root:this.root, state, changed, message});
      }
    };
    try {
      if (needsCheck) {
        report('checking');
        const result = await this.target.reconcileIndex(force);
        if (this.closed || result.cancelled || this.target.root !== this.root) throw Error('项目已切换');
        report('ready', partial || result.changed);
        if (process.env.LINGHUE_SMOKE === '1') {
          console.info('[project:check]', JSON.stringify({...result, ms:Math.round(performance.now()-start)}));
        }
      }
      this.lastCheck = Date.now();
      if (this.first && !this.closed) { this.first = false; this.ready(); }
    } catch (error) {
      this.changed = true;
      report('error', false, error instanceof Error ? error.message : String(error));
      throw error;
    }
  }

  close() {
    this.closed = true;
    clearTimeout(this.timer);
    this.observer?.close();
  }
}
