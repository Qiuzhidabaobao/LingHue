import { build as viteBuild } from 'vite';
import { buildMain } from './build-main.mjs';

async function run() {
  await buildMain(false);
  await viteBuild({ logLevel: 'info' });
  console.log('\nBuild complete: dist/main, dist/preload, dist/renderer');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
