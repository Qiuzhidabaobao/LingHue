import { build } from 'esbuild';
import path from 'node:path';

const root = process.cwd();

/** Shared esbuild options for the Electron main/preload bundles. */
export function mainBuildOptions(dev) {
  return {
    entryPoints: [path.join(root, 'src/main/index.ts')],
    outfile: path.join(root, 'dist/main/index.js'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    sourcemap: dev ? 'inline' : false,
    minify: !dev,
    external: ['electron'],
    // Bundle the parser's ESM entry so esbuild can resolve its internal imports.
    alias: { 'jsonc-parser': 'jsonc-parser/lib/esm/main.js' },
    logLevel: 'info',
    define: { 'process.env.NODE_ENV': JSON.stringify(dev ? 'development' : 'production') },
  };
}

export function preloadBuildOptions(dev) {
  return {
    entryPoints: [path.join(root, 'src/preload/index.ts')],
    outfile: path.join(root, 'dist/preload/index.js'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    sourcemap: dev ? 'inline' : false,
    minify: !dev,
    external: ['electron'],
    logLevel: 'info',
  };
}

export async function buildMain(dev = false) {
  await build(mainBuildOptions(dev));
  await build(preloadBuildOptions(dev));
}
