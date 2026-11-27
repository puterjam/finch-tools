#!/usr/bin/env node
/**
 * 包内隐私门槛：fapp 会随 npm 包分发到别人机器上，包里任何一处能对上
 * 「这台机器上那个人」的信息都不该发出去。
 *
 * 扫的对象：会被打进去的东西（dist/、src/、skills/、package.json、README.md）
 * 加上仓库里的 scripts/——数据已经全部挪进本地文件，scripts/ 再命中就是错。三类规则见 scripts/lib/privacy-scan.mjs：
 *   1. 家目录绝对路径里的用户名（通用规则，写在入库代码里）
 *   2. 真实机构 / 持仓名   ┐ 从本地黑名单 scripts/privacy-blocklist.local.json 读
 *   3. 真实金额            ┘ 不硬编码在入库文件里（否则等于把要防的东西提交一次）
 *
 * 黑名单缺失或为空时直接失败——扫不了真实数据的「通过」是假通过。
 *
 * 想扫「能不能 push」，用 npm run check:repo（扫 git 跟踪的全部文件）。
 *
 * 用法：
 *   node scripts/check-privacy.mjs                    扫仓库里的可分发文件
 *   node scripts/check-privacy.mjs --root <dir>       扫一个已解开的包目录（如 tarball 解压结果）
 *   node scripts/check-privacy.mjs --blocklist <path> 指定另一份黑名单（测试用）
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildRules,
  failNoBlocklist,
  loadBlocklist,
  printRuleCounts,
  report,
  scanFiles,
  walkFiles,
} from './lib/privacy-scan.mjs';

const PKG = fileURLToPath(new URL('..', import.meta.url));
const argv = process.argv.slice(2);
const flag = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const ROOT = flag('--root') || PKG;
const BARE = ROOT !== PKG;
const BLOCKLIST_PATH = flag('--blocklist') || join(PKG, 'scripts/privacy-blocklist.local.json');

/* ---------- 黑名单 ---------- */
let blocklist;
try {
  blocklist = loadBlocklist(BLOCKLIST_PATH);
} catch (e) {
  console.error(`✗ ${e.message}`);
  process.exit(1);
}
if (!blocklist || blocklist.empty) {
  if (blocklist?.empty) console.error('  黑名单文件存在，但 institutions / amounts 都是空的。');
  failNoBlocklist(BLOCKLIST_PATH);
}
const rules = buildRules(blocklist);

/* ---------- 扫描范围：会被打进包的文件 + 仓库里的 scripts/ ---------- */
// scripts/ 不进 fapp，但它们也在 git 里，而数据已经全部搬到本地文件了，
// 所以这里命中就是错，跟包内一样拦（早先只打印提醒会让人以为可以不管）。
// 只有两个"本来就该装真实数据"的本地文件除外：本地黑名单与本地数据。
const TARGETS = ['dist', 'src', 'skills', 'package.json', 'README.md'];
const LOCAL_ONLY = ['privacy-blocklist', join('data', 'local.json')];
const scriptFiles = BARE
  ? []
  : walkFiles(join(PKG, 'scripts')).filter((f) => !LOCAL_ONLY.some((p) => f.includes(p)));
const files = [...TARGETS.flatMap((t) => walkFiles(join(ROOT, t))), ...scriptFiles];
if (files.length === 0) {
  console.error(`✗ ${ROOT} 里没扫到任何可分发文件，检查一下路径`);
  process.exit(1);
}

const hits = scanFiles(files, rules, ROOT);

/* ---------- files 白名单 ---------- */
const EXPECTED = ['dist/', 'icon.png', 'README.md', 'skills/'];
const whitelistProblems = [];
if (!BARE) {
  const pkg = JSON.parse(readFileSync(join(PKG, 'package.json'), 'utf8'));
  const declared = [...(pkg.files ?? [])].sort();
  if (JSON.stringify(declared) !== JSON.stringify([...EXPECTED].sort())) {
    whitelistProblems.push(
      `files 白名单与 fapp 清单不一致：实际 ${JSON.stringify(declared)}，应为 ${JSON.stringify([...EXPECTED].sort())}`,
    );
  }
  for (const f of EXPECTED) {
    if (!existsSync(join(PKG, f))) whitelistProblems.push(`files 里声明了 ${f}，但仓库里没有这个文件/目录`);
  }
}

/* ---------- 输出 ---------- */
console.log(`扫描范围：${BARE ? ROOT : 'package（dist/ src/ skills/ package.json README.md）+ scripts/（本地数据与本地黑名单除外）'}`);
console.log(`文件数：${files.length}`);
console.log(
  `黑名单：本地 ${blocklist.institutions.length} 个机构/持仓名 + ${blocklist.amounts.length} 个金额 + ${blocklist.names?.length ?? 0} 个人名` +
    `（${relative(PKG, blocklist.file)}，不入库）`,
);
printRuleCounts(hits, rules);

const clean = report(hits, rules);
if (whitelistProblems.length) {
  console.error('\n清单问题：');
  for (const p of whitelistProblems) console.error(`  ✗ ${p}`);
}

if (!clean || whitelistProblems.length) process.exit(1);
console.log(
  BARE
    ? '✓ 未发现泄漏'
    : '✓ 未发现泄漏；files 白名单与 fapp 清单一致（package.json + dist/ + skills/ + icon.png + 脱敏后的 README.md）',
);
