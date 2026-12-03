import { createServer } from 'vite';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import esbuild from 'esbuild';
import path from 'node:path';
import { buildMain, mainBuildOptions, preloadBuildOptions } from './build-main.mjs';

const require = createRequire(import.meta.url);
const electronPath = require('electron');

let electronProc = null;
let restarting = false;
let ready = false;
let startCount = 0;

function startElectron(url) {
  if (electronProc) {
    restarting = true;
    electronProc.kill();
  }
  const env = { ...process.env, VITE_DEV_SERVER_URL: url, NODE_ENV: 'development' };
  delete env.ELECTRON_RUN_AS_NODE;
  electronProc = spawn(electronPath, [path.join(process.cwd(), 'dist/main/index.js')], {
    env,
    stdio: 'inherit',
  });
  startCount += 1;
  const isFirst = startCount === 1;
  electronProc.on('exit', (code) => {
    if (restarting) {
      restarting = false;
      return;
    }
    if (code !== 0 && code !== null) console.error(`Electron exited with code ${code}`);
    if (!isFirst) return;
    shutdown(code ?? 0);
  });
}

async function shutdown(code) {
  try {
    await ctxMain.dispose();
    await ctxPreload.dispose();
    await server.close();
  } catch {
    /* ignore */
  }
  if (electronProc && electronProc.exitCode === null) electronProc.kill();
  process.exit(code);
}

const server = await createServer({ server: { port: 5273, strictPort: true } });
await server.listen();
const url = server.resolvedUrls?.local?.[0] ?? 'http://localhost:5273/';
console.log(`Vite dev server: ${url}`);

await buildMain(true);

let timer = null;
function scheduleRestart() {
  if (!ready) return;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    console.log('[dev] main process changed, restarting Electron…');
    startElectron(url);
  }, 300);
}

const ctxMain = await esbuild.context({
  ...mainBuildOptions(true),
  plugins: [{ name: 'restart', setup: (b) => b.onEnd((r) => r.errors.length === 0 && scheduleRestart()) }],
});
const ctxPreload = await esbuild.context({
  ...preloadBuildOptions(true),
  plugins: [{ name: 'restart', setup: (b) => b.onEnd((r) => r.errors.length === 0 && scheduleRestart()) }],
});

await ctxMain.watch();
await ctxPreload.watch();
ready = true;
startElectron(url);

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
