#!/usr/bin/env node
/**
 * 仓库隐私闸门：这才是「能不能 push」的检查。
 *
 * check:privacy 只看会被打进 npm 包的那几处，可真正 push 上去的是 git 里所有
 * 跟踪的文件——scripts/、README、SKILL.md、src/、还有别的包。这里用
 * `git ls-files` 拿全量清单逐个扫，规则和 check:privacy 完全同一套
 * （scripts/lib/privacy-scan.mjs），命中就非零退出。
 *
 * 另外把本包 dist/ 也算进来：它被 .gitignore 掉、不在 ls-files 里，但会被打进包。
 *
 * 黑名单缺失时直接失败——没有名单就没法判断，静默放行等于没闸门。
 *
 * 用法：
 *   node scripts/check-repo.mjs            扫整个仓库（推荐，配合 .githooks/pre-push）
 *   node scripts/check-repo.mjs --list     只列要扫的文件数，不扫
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, relative, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  TEXT_EXT,
  buildRules,
  failNoBlocklist,
  loadBlocklist,
  printRuleCounts,
  report,
  scanFiles,
  walkFiles,
} from './lib/privacy-scan.mjs';

const PKG = fileURLToPath(new URL('..', import.meta.url));
const BLOCKLIST_PATH = process.env.FAMILY_FINANCE_BLOCKLIST || join(PKG, 'scripts/privacy-blocklist.local.json');

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });
// 仓库根要先拿到：在子目录里跑 `git ls-files` 只会列出该子目录下的文件，
// 那样这份闸门就只看得到本包，等于漏掉整个仓库。
const REPO = git(PKG, 'rev-parse', '--show-toplevel').trim();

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

/* ---------- 清单：git 跟踪的全部文件 + 本包会打进 dist 的产物 ---------- */
const tracked = git(REPO, 'ls-files')
  .split('\n')
  .filter(Boolean)
  .map((p) => join(REPO, p));

// 还没 add 的新文件也要算进去：它们下一次 commit 就会进仓库，闸门不能等进了才看
const pending = git(REPO, 'ls-files', '--others', '--exclude-standard')
  .split('\n')
  .filter(Boolean)
  .map((p) => join(REPO, p));

const shippedDist = walkFiles(join(PKG, 'dist'));
const byExt = (f) => TEXT_EXT.has(extname(f).toLowerCase());
const files = [...new Set([...tracked, ...pending])].filter(byExt);
const distOnly = shippedDist.filter((f) => !tracked.includes(f) && !pending.includes(f));
files.push(...distOnly.filter(byExt));

if (process.argv.includes('--list')) {
  console.log(`仓库：${REPO}`);
  console.log(`要扫 ${files.length} 个文件（跟踪 ${tracked.length} / 待提交 ${pending.length} / dist ${shippedDist.length}）`);
  process.exit(0);
}
if (!existsSync(join(REPO, '.git'))) {
  console.error(`✗ ${REPO} 看起来不是仓库根，检查一下`);
  process.exit(1);
}

const hits = scanFiles(files, rules, REPO);

console.log(`仓库：${REPO}`);
console.log(
  `扫描：git 跟踪的 ${tracked.filter(byExt).length} 个文本文件 + 待提交的新文件 ${pending.filter(byExt).length} 个` +
    ` + 本包 dist 产物 ${distOnly.filter(byExt).length} 个（未入库但会打进包）`,
);
console.log(
  `黑名单：本地 ${blocklist.institutions.length} 个机构/持仓名 + ${blocklist.amounts.length} 个金额 + ${blocklist.names?.length ?? 0} 个人名` +
    `（${relative(REPO, blocklist.file)}，不入库）`,
);
printRuleCounts(hits, rules);

if (!report(hits, rules, '这些文件不该进仓库（会被 push 出去）：')) process.exit(1);
console.log('✓ 未发现泄漏：跟踪的文件和 dist 产物都干净');
