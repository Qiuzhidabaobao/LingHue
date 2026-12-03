/** Launches the built app, optionally seeds a demo project, captures a screenshot and exits. */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';

const require = createRequire(import.meta.url);
const electronPath = require('electron');
const outDir = path.join(process.cwd(), 'artifacts');
fs.mkdirSync(outDir, { recursive: true });

const args = process.argv.slice(2);
const demo = args.includes('--demo');
const shotArg = args.find((arg) => !arg.startsWith('--'));
const shot = shotArg ? path.resolve(shotArg) : path.join(outDir, demo ? 'smoke-demo.png' : 'smoke.png');
// A running installed copy holds the single-instance lock for the default
// profile, so smoke runs use an isolated user-data dir.
const profileDir = path.join(outDir, '.smoke-profile');
fs.mkdirSync(profileDir, { recursive: true });

// Never accept a stale screenshot from a previous run as a success.
fs.rmSync(shot, { force: true });

const env = { ...process.env, NODE_ENV: 'production', LINGHUE_SMOKE: '1' };
// The harness exports ELECTRON_RUN_AS_NODE=1, which would run Electron as plain
// Node and crash on `app.requestSingleInstanceLock`.
delete env.ELECTRON_RUN_AS_NODE;

const electronArgs = ['.', '--smoke-shot', shot, `--user-data-dir=${profileDir}`];
if (demo) electronArgs.push('--smoke-demo');
if (args.includes('--multi')) electronArgs.push('--smoke-multi');

const proc = spawn(electronPath, electronArgs, {
  cwd: process.cwd(),
  env,
  stdio: 'inherit',
});

const timeout = setTimeout(() => {
  console.error('Smoke test timed out');
  proc.kill();
  process.exit(1);
}, 90000);

proc.on('exit', (code) => {
  clearTimeout(timeout);
  if (fs.existsSync(shot)) {
    console.log(`Screenshot written: ${shot}`);
    process.exit(code ?? 0);
  }
  console.error('No screenshot produced');
  process.exit(code ?? 1);
});
