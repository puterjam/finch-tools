import { build } from 'esbuild';
import { cp, mkdir, rm } from 'node:fs/promises';

await rm('dist', { recursive: true, force: true });
await mkdir('dist/web', { recursive: true });

await Promise.all([
  build({
    entryPoints: ['src/index.ts'],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    outfile: 'dist/index.js',
  }),
  build({
    entryPoints: ['src/web/app.tsx'],
    bundle: true,
    platform: 'browser',
    format: 'iife',
    target: 'chrome120',
    minify: true,
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    outfile: 'dist/web/app.js',
  }),
]);

await Promise.all([
  cp('src/web/index.html', 'dist/web/index.html'),
  cp('src/web/app.css', 'dist/web/app.css'),
]);
