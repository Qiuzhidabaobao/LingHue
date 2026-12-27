import { app, BrowserWindow, Menu, dialog } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { registerIpc, closeStoreOnQuit, initServices, refreshVersionDataInBackground, runStartupUpdateCheck,
  applyPendingUpdate, getUpdateService, hasUpdateOnQuit, resumeUpdateBeforeLaunch } from './ipc';
import { createMainWindow } from './window';
import { applyConfiguredDataDir } from './services/dataDir';
import { flushWindowState } from './services/windowState';
import { IPC } from '@shared/ipcChannels';
import { APP_VERSION } from '@shared/appVersion';
import type { AppEvent } from '@shared/types';

/**
 * Apply the persisted data-directory pointer before anything else: the single
 * instance lock, `app.whenReady()` and every service read `app.getPath('userData')`.
 * `dataDir.ts` captured the *default* userData path while it was imported above,
 * so calling this here (after imports, before the lock) is the last safe point.
 */
try {
  console.log('[main] 使用数据目录', applyConfiguredDataDir());
} catch (error) {
  console.error('[dataDir]', error);
  dialog.showErrorBox('数据迁移未完成', '为保护原有数据，已停止启动和更新。请关闭其他灵织绘梦窗口，检查磁盘空间和文件权限后重试。');
  app.exit(1);
}

const devServerUrl = process.env.VITE_DEV_SERVER_URL;

let mainWindow: BrowserWindow | null = null;
const smokeIndex = process.argv.indexOf('--smoke-shot');
const smokeShotPath = smokeIndex >= 0 ? process.argv[smokeIndex + 1] : null;
const smokeDemo = process.argv.includes('--smoke-demo');
const smokeMulti = process.argv.includes('--smoke-multi');

/** CLI target: a `.mcproj`, or a resource-pack/project folder. */
function findOpenTarget(): string | null {
  for (const arg of process.argv.slice(1)) {
    if (!arg || arg.startsWith('-')) continue;
    try {
      const stat = fs.statSync(arg);
      if (stat.isFile() && /\.mcproj$/i.test(arg)) return path.resolve(arg);
      if (stat.isDirectory()) {
        // Java 包（pack.mcmeta / assets）或基岩包（manifest.json + textures|texts）。
        const isPack =
          fs.existsSync(path.join(arg, 'pack.mcmeta')) ||
          fs.existsSync(path.join(arg, 'assets')) ||
          (fs.existsSync(path.join(arg, 'manifest.json')) &&
            (fs.existsSync(path.join(arg, 'textures')) || fs.existsSync(path.join(arg, 'texts'))));
        if (isPack || fs.existsSync(path.join(arg, '.linghue'))) return path.resolve(arg);
      }
    } catch {
      /* not a path */
    }
  }
  return null;
}

const openTarget = findOpenTarget();

function sendMenu(command: Extract<AppEvent, { type: 'menu' }>['command']): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(IPC.event, { type: 'menu', command } satisfies AppEvent);
  }
}

function buildMenu(): void {
  // Only macOS gets a native menu bar (top-of-screen). On Windows/Linux the
  // renderer draws its own menu buttons, and a registered application menu
  // would appear as a native bar that Alt can reveal by accident, so clear it.
  if (process.platform !== 'darwin') {
    Menu.setApplicationMenu(null);
    return;
  }
  // Customisable shortcuts are handled entirely by the renderer registry
  // (src/renderer/shortcuts/actions.ts). Registering native accelerators here
  // would keep the baked-in key working after the user rebinds it and could
  // double-fire the action. The menu items themselves remain clickable.
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: '文件',
      submenu: [
        { label: '新建材质包项目…', click: () => sendMenu('new-project') },
        { label: '打开材质包文件夹…', click: () => sendMenu('open-project') },
        { label: '导入材质包（zip / mcpack / jar）…', click: () => sendMenu('import-pack') },
        { type: 'separator' },
        { label: '保存', click: () => sendMenu('save') },
        { label: '另存为…', click: () => sendMenu('save-as') },
        { type: 'separator' },
        { label: '关闭项目', click: () => sendMenu('close-project') },
        { type: 'separator' },
        { role: 'quit', label: '退出' },
      ],
    },
    {
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '复制' },
        { role: 'paste', label: '粘贴' },
      ],
    },
    {
      label: '项目',
      submenu: [
        { label: '打快照…', click: () => sendMenu('snapshot') },
        { label: '热测试（链接到 resourcepacks）…', click: () => sendMenu('hot-reload') },
        { label: '导出材质包…', click: () => sendMenu('export') },
      ],
    },
    {
      label: '视图',
      submenu: [
        { role: 'reload', label: '重新载入' },
        { role: 'forceReload', label: '强制重新载入' },
        { role: 'toggleDevTools', label: '开发者工具' },
        { type: 'separator' },
        { role: 'resetZoom', label: '重置缩放' },
        { role: 'zoomIn', label: '放大' },
        { role: 'zoomOut', label: '缩小' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '全屏' },
      ],
    },
    {
      label: '帮助',
      submenu: [
        {
          label: '检查更新…',
          click: () => sendMenu('check-update'),
        },
        {
          label: '关于 灵织绘梦 · 材质工坊',
          click: () => {
            void dialog.showMessageBox({
              type: 'info',
              title: '关于',
              message: '灵织绘梦 · 材质工坊 (LingHue)',
              detail: `版本 ${APP_VERSION}`,
              buttons: ['确定'],
            });
          },
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/** Renderer-side script that seeds a demo project through the public IPC API. */
function demoScript(projectPath: string): string {
  return `(async () => {
    const api = window.api;
    const canvas = document.createElement('canvas');
    canvas.width = 16; canvas.height = 16;
    const ctx = canvas.getContext('2d');
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) {
        const edge = x === 0 || y === 0 || x === 15 || y === 15;
        const shade = ((x * 7 + y * 11) % 5) * 6;
        ctx.fillStyle = edge ? '#3f8f6b' : 'rgb(' + (74 + shade) + ',' + (140 + shade) + ',' + (86 + shade) + ')';
        ctx.fillRect(x, y, 1, 1);
      }
    }
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const enc = (value) => new TextEncoder().encode(JSON.stringify(value, null, 2));
    await api.project.create(${JSON.stringify(projectPath)}, '示例材质包');
    await api.project.writeFile('assets/minecraft/textures/block/demo_block.png', bytes);
    await api.project.writeFile('assets/minecraft/textures/block/demo_block_top.png', bytes);
    await api.project.writeFile('assets/minecraft/models/block/demo_block.json', enc({ parent: 'block/cube_all', textures: { all: 'block/demo_block' } }));
    await api.project.writeFile('assets/minecraft/blockstates/demo_block.json', enc({ variants: { '': { model: 'block/demo_block' } } }));
    await api.project.writeFile('assets/minecraft/lang/zh_cn.json', enc({ 'block.linghue.demo_block': '示例方块' }));
    await api.project.writeFile('assets/minecraft/textures/block/demo_block.png.mcmeta', enc({ animation: { frametime: 4, frames: [0, 0] } }));
    // Version overlay + supported_formats, mirroring real multi-version packs.
    await api.project.writeFile('1.21.2/assets/minecraft/textures/block/demo_overlay.png', bytes);
    await api.project.writeFile('pack.mcmeta', enc({
      pack: { pack_format: 46, supported_formats: [16, 1024], description: '示例材质包 — LingHue' },
      overlays: { entries: [{ directory: '1.21.2', formats: [37, 1024] }] },
    }));
    await api.project.setProgressBulk([
      { path: 'assets/minecraft/textures/block/demo_block.png', state: 'modified' },
      { path: 'assets/minecraft/textures/block/demo_block_top.png', state: 'vanilla' },
    ]);
    await api.snapshot.create('示例快照');
    return true;
  })()`;
}

/** Diagnostic mode: exercises the welcome-screen IPC calls and prints renderer logs. */
async function runUiProbe(win: BrowserWindow): Promise<void> {
  win.webContents.on('console-message' as never, (...args: unknown[]) => {
    const detail = args.find((arg) => typeof arg === 'object' && arg !== null && 'message' in (arg as object));
    const message =
      detail && typeof detail === 'object' && 'message' in detail
        ? String((detail as { message: unknown }).message)
        : args.filter((arg) => typeof arg === 'string').join(' ');
    console.log('[renderer]', message);
  });
  await new Promise<void>((resolve) => {
    if (!win.webContents.isLoading()) resolve();
    else win.webContents.once('did-finish-load', () => resolve());
  });
  await new Promise((resolve) => setTimeout(resolve, 1200));
  try {
    const result = await win.webContents.executeJavaScript(
      `(async () => {
        const out = { info: null, documentsPath: null, dialog: null, error: null, version: null };
        try {
          const info = await window.api.app.info();
          out.info = info.appName;
          out.version = info.appVersion;
        } catch (error) { out.error = 'app.info: ' + error.message; }
        try {
          const probe = await Promise.race([
            window.api.dialog.newProject('探测项目'),
            new Promise((resolve) => setTimeout(() => resolve('TIMEOUT'), 2500)),
          ]);
          out.dialog = probe;
        } catch (error) { out.error = 'dialog.newProject: ' + error.message; }
        return out;
      })()`,
      true,
    );
    console.log('[probe]', JSON.stringify(result));
  } catch (error) {
    console.error('[probe] failed', error);
  } finally {
    app.quit();
  }
}

async function captureSmokeShot(win: BrowserWindow, target: string, demo: boolean): Promise<void> {
  try {
    await new Promise<void>((resolve) => {
      if (!win.webContents.isLoading()) resolve();
      else win.webContents.once('did-finish-load', () => resolve());
    });
    // The renderer mounts its software-mode hook after load and only renders
    // creator content once the mode store and first-run dialog have settled.
    // On a fresh profile, persist the creator choice so the dialog cannot
    // blank out the UI the smoke shots capture. Never fail the smoke on timeout.
    const softwareMode = await win.webContents.executeJavaScript(
      `(async () => {
        const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
        const store = () => window.__linghue?.softwareMode;
        let state = store()?.getState?.();
        const loadDeadline = Date.now() + 6000;
        while (!state?.loaded && Date.now() < loadDeadline) {
          await sleep(100);
          state = store()?.getState?.();
        }
        if (!state?.loaded) return null;
        if (state.onboardingRequired) {
          await store().getState().setMode('creator');
          const settleDeadline = Date.now() + 6000;
          while (Date.now() < settleDeadline) {
            state = store()?.getState?.();
            if (!state?.onboardingRequired) break;
            await sleep(100);
          }
          if (state?.onboardingRequired) return null;
        }
        return { mode: state.mode, onboardingRequired: state.onboardingRequired };
      })()`,
      true,
    );
    console.log(`[smoke] software-mode=${JSON.stringify(softwareMode)}`);
    if (demo) {
      const projectPath = path.join(app.getPath('temp'), `linghue-demo-${Date.now()}`, '示例材质包');
      fs.mkdirSync(path.dirname(projectPath), { recursive: true });
      await win.webContents.executeJavaScript(demoScript(projectPath), true);
      await new Promise((resolve) => setTimeout(resolve, 300));
      win.webContents.reload();
      await new Promise<void>((resolve) => win.webContents.once('did-finish-load', () => resolve()));
    } else {
      // Regression guard: dockview's empty-state overlay used to sit above the
      // welcome screen and swallow clicks (reported by the user).
      let clickable = true;
      let playerUi: boolean | null = null;
      if (!openTarget) {
        const welcome = await win.webContents.executeJavaScript(
          `(async () => {
            const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
            const mode = window.__linghue?.softwareMode?.getState?.().mode ?? 'creator';
            if (mode === 'player') {
              const deadline = Date.now() + 3000;
              let visible = false;
              while (Date.now() < deadline) {
                visible = Boolean(document.querySelector('.lh-player-welcome-page, .lh-player-workspace-page, .lh-player-state-page'));
                if (visible) break;
                await sleep(100);
              }
              return { clickable: true, playerUi: visible };
            }
            const deadline = Date.now() + 3000;
            while (Date.now() < deadline) {
              const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === '新建项目');
              if (b) {
                const r = b.getBoundingClientRect();
                const el = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
                return { clickable: Boolean(el && (el === b || b.contains(el))), playerUi: null };
              }
              await sleep(100);
            }
            return { clickable: false, playerUi: null };
          })()`,
          true,
        );
        clickable = welcome.clickable === true;
        playerUi = welcome.playerUi;
      }
      console.log(`[smoke] welcome-clickable=${String(clickable)}`);
      if (playerUi !== null) console.log(`[smoke] player-mode-ui=${String(playerUi)}`);
      if (clickable !== true) process.exitCode = 1;
    }
    const shoot = async (suffix: string): Promise<void> => {
      const image = await win.webContents.capturePage();
      const output = suffix ? target.replace(/\.png$/i, `${suffix}.png`) : target;
      fs.mkdirSync(path.dirname(output), { recursive: true });
      fs.writeFileSync(output, image.toPNG());
      console.log(`[smoke] screenshot saved to ${output}`);
    };

    if (smokeMulti && demo) {
      await new Promise((resolve) => setTimeout(resolve, 2400));
      await shoot('');
      await win.webContents.executeJavaScript(
        `[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '缩略图')?.click(); true`,
        true,
      );
      await new Promise((resolve) => setTimeout(resolve, 1400));
      await shoot('-gallery');
      await win.webContents.executeJavaScript(
        `[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '列表')?.click(); true`,
        true,
      );
      await new Promise((resolve) => setTimeout(resolve, 500));
      await win.webContents.executeJavaScript(
        `window.__linghue?.setActivePath('assets/minecraft/blockstates/demo_block.json');
         window.__linghue?.openPanel('model'); true`,
        true,
      );
      await new Promise((resolve) => setTimeout(resolve, 1500));
      await shoot('-blockstate');
      await win.webContents.executeJavaScript(
        `window.__linghue?.setActivePath('assets/minecraft/models/block/demo_block.json'); window.__linghue?.openPanel('model'); true`,
        true,
      );
      await new Promise((resolve) => setTimeout(resolve, 1800));
      await shoot('-model');
      await win.webContents.executeJavaScript(`window.__linghue?.openPanel('queue'); true`, true);
      await new Promise((resolve) => setTimeout(resolve, 1200));
      await shoot('-queue');
      await win.webContents.executeJavaScript(`window.__linghue?.openPanel('diff'); true`, true);
      await new Promise((resolve) => setTimeout(resolve, 1600));
      await shoot('-diff');

      // End-to-end: run the real export pipeline through IPC and open the dialog.
      const e2eDir = path.join(path.dirname(target), 'e2e');
      fs.mkdirSync(e2eDir, { recursive: true });
      const exportScript = `(async () => {
        const api = window.api;
        const dir = ${JSON.stringify(e2eDir.replace(/\\/g, '/'))};
        const results = [];
        for (const t of [{ edition: 'java', version: '1.21.4' }, { edition: 'bedrock', version: '1.21.0' }]) {
          results.push(await api.exportPack.run({ target: t, mode: 'full', outputPath: dir + '/' + t.edition + '.zip' }));
        }
        return results.map((r) => ({ path: r.outputPath, files: r.fileCount, bytes: r.bytes }));
      })()`;
      const exported = await win.webContents.executeJavaScript(exportScript, true);
      console.log('[smoke] export', JSON.stringify(exported));
      await win.webContents.executeJavaScript(`window.__linghue?.setDialog('export', true); true`, true);
      await new Promise((resolve) => setTimeout(resolve, 2600));
      await shoot('-export');
      await win.webContents.executeJavaScript(
        `[...document.querySelectorAll('.lh-modal button')].find((b) => b.textContent.trim() === '多版本批量')?.click(); true`,
        true,
      );
      await new Promise((resolve) => setTimeout(resolve, 1600));
      await shoot('-export-multi');

      // File actions: new-file dialog and the tree context menu.
      await win.webContents.executeJavaScript(
        `window.__linghue?.setDialog('export', false);
         document.querySelector('.lh-sidebar-header button[title^="新建文件"]')?.click();
         true`,
        true,
      );
      await new Promise((resolve) => setTimeout(resolve, 900));
      await shoot('-newfile');
      await win.webContents.executeJavaScript(
        `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
         const rows = document.querySelectorAll('.lh-tree-row');
         rows[rows.length - 1]?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 220, clientY: 420 }));
         true`,
        true,
      );
      await new Promise((resolve) => setTimeout(resolve, 800));
      await shoot('-menu');

      await win.webContents.executeJavaScript(
        `document.body.click();
         window.__linghue?.setDialog('hotReload', true); true`,
        true,
      );
      await new Promise((resolve) => setTimeout(resolve, 900));
      await shoot('-hot');
      await win.webContents.executeJavaScript(
        `window.__linghue?.setDialog('hotReload', false);
         window.__linghue?.setDialog('importPack', true); true`,
        true,
      );
      await new Promise((resolve) => setTimeout(resolve, 900));
      await shoot('-import');
      await win.webContents.executeJavaScript(
        `window.__linghue?.setDialog('importPack', false);
         window.__linghue?.setDialog('newProject', true); true`,
        true,
      );
      await new Promise((resolve) => setTimeout(resolve, 900));
      await shoot('-newproject');
      await win.webContents.executeJavaScript(
        `window.__linghue?.setDialog('newProject', false);
         window.__linghue?.setDialog('settings', true); true`,
        true,
      );
      await new Promise((resolve) => setTimeout(resolve, 900));
      await win.webContents.executeJavaScript(
        `[...document.querySelectorAll('.lh-tab')].find((tab) => tab.textContent.trim() === '外观')?.click(); true`,
        true,
      );
      await new Promise((resolve) => setTimeout(resolve, 700));
      await shoot('-appearance');
      await win.webContents.executeJavaScript(
        `[...document.querySelectorAll('.lh-tab')].find((tab) => tab.textContent.trim() === '关于')?.click(); true`,
        true,
      );
      await new Promise((resolve) => setTimeout(resolve, 700));
      await shoot('-about');
      await win.webContents.executeJavaScript(
        `[...document.querySelectorAll('.lh-tab')].find((tab) => tab.textContent.trim() === '更新')?.click(); true`,
        true,
      );
      await new Promise((resolve) => setTimeout(resolve, 900));
      await shoot('-updates');
      await win.webContents.executeJavaScript(
        `[...document.querySelectorAll('.lh-tab')].find((tab) => tab.textContent.trim() === '日志')?.click(); true`,
        true,
      );
      await new Promise((resolve) => setTimeout(resolve, 1000));
      await shoot('-logs');

      // Project-scoped settings (version compatibility now lives here).
      await win.webContents.executeJavaScript(
        `window.__linghue?.setDialog('settings', false);
         window.__linghue?.setDialog('projectSettings', true); true`,
        true,
      );
      await new Promise((resolve) => setTimeout(resolve, 900));
      await win.webContents.executeJavaScript(
        `[...document.querySelectorAll('.lh-tab')].find((tab) => tab.textContent.trim() === '版本兼容')?.click(); true`,
        true,
      );
      await new Promise((resolve) => setTimeout(resolve, 700));
      await shoot('-compat');
      await win.webContents.executeJavaScript(
        `window.__linghue?.setDialog('projectSettings', false);
         window.__linghue?.setActivePath('assets/minecraft/textures/block/demo_block.png');
         window.__linghue?.openPanel('texture');
         true`,
        true,
      );
      await new Promise((resolve) => setTimeout(resolve, 900));
      await win.webContents.executeJavaScript(
        `[...document.querySelectorAll('.lh-tab')].find((tab) => tab.textContent.trim() === '色板')?.click(); true`,
        true,
      );
      await new Promise((resolve) => setTimeout(resolve, 800));
      await win.webContents.executeJavaScript(
        `document.querySelector('.lh-tex-color-button')?.click(); true`,
        true,
      );
      await new Promise((resolve) => setTimeout(resolve, 800));
      await shoot('-picker');

      // Continuous 3×3 texture view and JSON "new config item" form.
      await win.webContents.executeJavaScript(
        `document.body.click();
         window.__linghue?.setActivePath('assets/minecraft/textures/block/demo_block.png');
         window.__linghue?.openPanel('texture');
         document.querySelector('.lh-tex-rail-btn[aria-label="连续贴图视图"]')?.click();
         true`,
        true,
      );
      await new Promise((resolve) => setTimeout(resolve, 1000));
      await shoot('-tile');
      await win.webContents.executeJavaScript(
        `window.__linghue?.setActivePath('assets/minecraft/blockstates/demo_block.json'); true`,
        true,
      );
      await new Promise((resolve) => setTimeout(resolve, 900));
      await win.webContents.executeJavaScript(
        `[...document.querySelectorAll('.lh-json-addkey-btn')][0]?.click(); true`,
        true,
      );
      await new Promise((resolve) => setTimeout(resolve, 500));
      await shoot('-json-add');
      await win.webContents.executeJavaScript(
        `(async () => {
           await window.api.project.createFolder('smoke_empty_folder/assets/minecraft/textures');
           await window.__linghue?.store.getState().refresh();
           return true;
         })()`,
        true,
      );
      await new Promise((resolve) => setTimeout(resolve, 700));
      await shoot('-folders');
      await win.webContents.executeJavaScript(
        `document.querySelector('.lh-tree-mini-btn[title="新建文件夹…"]')?.click(); true`,
        true,
      );
      await new Promise((resolve) => setTimeout(resolve, 700));
      await shoot('-newfolder');
      await win.webContents.executeJavaScript(
        `document.querySelector('.lh-modal-close')?.click(); true`,
        true,
      );
      await new Promise((resolve) => setTimeout(resolve, 400));

      // pack.mcmeta opens in the JSON form editor.
      await win.webContents.executeJavaScript(
        `window.__linghue?.setActivePath('pack.mcmeta'); true`,
        true,
      );
      await new Promise((resolve) => setTimeout(resolve, 800));
      await shoot('-packmcmeta');

      // Snapshot dialog and the update prompt
      // with synthetic data: both are otherwise unreachable in a smoke run.
      await win.webContents.executeJavaScript(
        `window.__linghue?.setDialog('snapshot', true); true`,
        true,
      );
      await new Promise((resolve) => setTimeout(resolve, 900));
      await shoot('-snapshot');
      await win.webContents.executeJavaScript(
        `window.__linghue?.setDialog('snapshot', false);
         const u = window.__linghue?.update?.getState();
         u?.handleEvent({ type: 'update:available', info: {
           available: true,
           currentVersion: '0.2.0',
           latestVersion: '0.3.0',
           releaseUrl: 'https://github.com/Qiuzhidabaobao/LingHue/releases',
           notes: '## 新增\\n- 多版本批量导出\\n- 设置页日志系统\\n- 启动时检查更新',
           publishedAt: new Date().toISOString(),
           asset: { name: 'LingHue-0.3.0-win-x64.exe', url: 'https://example.com/LingHue-0.3.0-win-x64.exe', size: 113324153 },
           checksumAsset: { name: 'SHA256SUMS.txt', url: 'https://example.com/SHA256SUMS.txt', size: 93 },
           source: 'github'
         }});
         true`,
        true,
      );
      await new Promise((resolve) => setTimeout(resolve, 900));
      await shoot('-update');
      const themeProbe = await win.webContents.executeJavaScript(
        `(() => {
           try {
             const u = window.__linghue?.update?.getState();
             u?.closeDialog();
             const ui = window.__linghue?.ui?.getState();
             ui?.setBackground('#f3efe6');
             ui?.setAccent('#63a8e8');
             return {
               open: window.__linghue?.update?.getState().open,
               background: window.__linghue?.ui?.getState().background,
               theme: document.documentElement.dataset.theme,
               cssBg: getComputedStyle(document.documentElement).getPropertyValue('--lh-app-bg'),
               rowClass: document.querySelector('.lh-tree-row.selected')?.className,
               rowBg: document.querySelector('.lh-tree-row.selected')
                 ? getComputedStyle(document.querySelector('.lh-tree-row.selected')).backgroundColor
                 : null,
               rowColor: document.querySelector('.lh-tree-row.selected')
                 ? getComputedStyle(document.querySelector('.lh-tree-row.selected')).color
                 : null,
             };
           } catch (error) {
             return { error: String(error) };
           }
         })()`,
        true,
      );
      console.log('[smoke] theme', JSON.stringify(themeProbe));
      await new Promise((resolve) => setTimeout(resolve, 900));
      await shoot('-light');
      await win.webContents.executeJavaScript(
        `window.__linghue?.ui?.getState().setBackground('#07131d');
         window.__linghue?.ui?.getState().setAccent('#6cc07d');
         true`,
        true,
      );
      return;
    }

    await new Promise((resolve) => setTimeout(resolve, 2600));
    await shoot('');
    await win.webContents.executeJavaScript(
      `window.__linghue?.ui?.getState().setBackground('#f3efe6');
       window.__linghue?.ui?.getState().setAccent('#63a8e8'); true`,
      true,
    );
    await new Promise((resolve) => setTimeout(resolve, 700));
    await shoot('-launch-light');
    await win.webContents.executeJavaScript(
      `window.__linghue?.ui?.getState().setBackground('#07131d');
       window.__linghue?.ui?.getState().setAccent('#6cc07d'); true`,
      true,
    );
  } catch (err) {
    console.error('[smoke] capture failed', err);
    process.exitCode = 1;
  } finally {
    app.quit();
  }
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    const candidate = argv.find((arg) => arg.endsWith('.mcproj'));
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
    if (candidate) {
      mainWindow?.webContents.send(IPC.event, { type: 'menu', command: 'open-project', filePath: candidate });
    }
  });

  app.whenReady().then(async () => {
    await initServices();
    if (!smokeShotPath && await resumeUpdateBeforeLaunch()) {
      app.quit();
      return;
    }
    registerIpc(() => mainWindow);
    // Windows/Linux use the self-drawn UI; the native menu bar would pop up
    // when Alt is pressed (see buildMenu, which only registers on macOS).
    buildMenu();
    mainWindow = createMainWindow({ devServerUrl });
    mainWindow.on('closed', () => {
      mainWindow = null;
    });
    // Support opening a .mcproj or a resource-pack folder from the CLI.
    mainWindow.webContents.once('did-finish-load', () => {
      if (app.isPackaged && !smokeShotPath) {
        void getUpdateService().cleanupInstalledUpdates().catch(error => console.warn('[update]', error));
      }
      if (openTarget && mainWindow) {
        setTimeout(() => {
          mainWindow?.webContents.send(IPC.event, {
            type: 'menu',
            command: 'open-project',
            filePath: openTarget,
          } satisfies AppEvent);
        }, 350);
      }
      // Startup update check (silent on failure). Runs after the first paint so
      // it never delays the launch page.
      setTimeout(() => {
        if (!smokeShotPath) void runStartupUpdateCheck();
      }, 2200);
      // Keep future version/adaptation rules current without a manual action.
      setTimeout(() => {
        if (!smokeShotPath) void refreshVersionDataInBackground();
      }, 4200);
    });
    if (process.argv.includes('--probe-ui')) void runUiProbe(mainWindow);
    if (smokeShotPath) void captureSmokeShot(mainWindow, path.resolve(smokeShotPath), smokeDemo);
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        mainWindow = createMainWindow({ devServerUrl });
      }
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('before-quit', () => {
    // Persist the latest window geometry even when the close event is skipped.
    flushWindowState();
  });

  // Wait until the windows really closed. Cancelling a close must not launch NSIS.
  let closing = false;
  let closed = false;
  app.on('will-quit', event => {
    if (closed) return;
    event.preventDefault();
    if (closing) return;
    closing = true;
    void closeStoreOnQuit().catch(error => console.warn('[project]', error)).then(async () => {
      if (hasUpdateOnQuit()) await applyPendingUpdate(false);
    }).catch(error => console.warn('[update]', error)).finally(() => {
      closed = true;
      // Resume after Electron has finished cancelling the first will-quit event.
      setImmediate(() => app.quit());
    });
  });
}

process.on('uncaughtException', (err) => {
  console.error('[main] uncaught exception', err);
});
process.on('unhandledRejection', (err) => {
  console.error('[main] unhandled rejection', err);
});
