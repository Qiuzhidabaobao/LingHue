/**
 * Ensures the Electron binary exists after `npm install`.
 * Newer npm versions gate dependency install scripts, so the download that
 * electron's own postinstall would do can be skipped.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const electronDist = path.join(process.cwd(), 'node_modules', 'electron', 'dist');
const installed = fs.existsSync(electronDist) && fs.readdirSync(electronDist).length > 0;

if (installed) {
  console.log('[postinstall] Electron binary present');
  process.exit(0);
}

console.log('[postinstall] Electron binary missing, running its installer…');
const result = spawnSync(process.execPath, [path.join('node_modules', 'electron', 'install.js')], {
  stdio: 'inherit',
  env: {
    ...process.env,
    ELECTRON_MIRROR: process.env.ELECTRON_MIRROR ?? 'https://npmmirror.com/mirrors/electron/',
  },
});

if (result.status !== 0) {
  console.warn(
    '[postinstall] Electron download failed. Run `node node_modules/electron/install.js` manually (可以设置 ELECTRON_MIRROR 使用镜像)。',
  );
}
