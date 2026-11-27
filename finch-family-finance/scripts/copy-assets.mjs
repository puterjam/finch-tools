import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

/** 把 src/dashboard.html 拷到 dist，并把 PANEL_CSS 内联进 <style id="shared-css">。
 *
 *  以前这里只是 copyFileSync，样式靠宿主在首帧之后 postMessage 回来再塞进 #shared-css，
 *  于是每次开面板都会先闪一帧没样式的 tab 条。CSS 是构建期就能确定的静态字符串，
 *  没有理由等运行时——构建时直接内联，首帧就是终态。
 *  运行时那条 msg.css 仍然保留（同样写 #shared-css），内容一致，只是兜底。 */

const root = path.resolve(import.meta.dirname, '..');
const from = path.join(root, 'src', 'dashboard.html');
const to = path.join(root, 'dist', 'dashboard.html');
const TAG = '<style id="shared-css"></style>';

// render.ts 不依赖 finch 运行时，可以单独 bundle 出来取 PANEL_CSS。
const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'panel-css-')), 'render.mjs');
try {
  await build({
    entryPoints: [path.join(root, 'src', 'render.ts')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    loader: { '.css': 'text' },
    outfile: tmp,
    logLevel: 'silent',
  });
  const mod = await import(pathToFileURL(tmp).href);
  const css = mod.PANEL_CSS;
  if (typeof css !== 'string' || css.length < 1000) {
    throw new Error(`PANEL_CSS 看着不对（长度 ${css?.length}），拒绝内联`);
  }
  if (css.includes('</style')) throw new Error('PANEL_CSS 里出现 </style，不能内联');

  const html = fs.readFileSync(from, 'utf8');
  if (!html.includes(TAG)) throw new Error('src/dashboard.html 里找不到 <style id="shared-css">');

  fs.mkdirSync(path.dirname(to), { recursive: true });
  // 用函数形式替换：CSS 里的 $ 在 String.replace 里有特殊含义，直接传字符串会被当引用。
  fs.writeFileSync(to, html.replace(TAG, () => `<style id="shared-css">${css}</style>`));
  console.log(`copied dashboard.html -> ${to}（内联 PANEL_CSS ${(css.length / 1024).toFixed(1)} KB）`);
} finally {
  fs.rmSync(path.dirname(tmp), { recursive: true, force: true });
}
