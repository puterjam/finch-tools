// Skill 与代码的一致性校验：SKILL.md 里的 action 名、字段名、枚举值必须和
// src/types.ts + 工具 inputSchema 完全对得上，防止它飘成第二份假文档
// （finch.json 双份 manifest 就是这么坑过一次的）。
//
// 用法：node scripts/check-skill.mjs        # 不一致时退出码 1
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

const typesSrc = read('src/types.ts');
const indexSrc = read('src/index.ts');
const skillPath = 'skills/family-finance/SKILL.md';
const skill = read(skillPath);

const problems = [];
const ok = [];
function check(name, cond, detail = '') {
  if (cond) ok.push(name);
  else problems.push(`${name}${detail ? ` — ${detail}` : ''}`);
}

/* ---------- 1. 从源码里取真实定义 ---------- */

/** 取 `export type X = 'a' | 'b'` 这类联合里所有字面量 */
function unionValues(name) {
  const m = typesSrc.match(new RegExp(`export type ${name}\\s*=([\\s\\S]*?);`));
  if (!m) return [];
  return [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
}

/** 取某个工具 inputSchema 里 action 的 enum */
function actionEnum(tool) {
  const start = indexSrc.indexOf(`name: '${tool}'`);
  if (start < 0) return [];
  const next = indexSrc.indexOf('ctx.tools.register', start + 10);
  const seg = indexSrc.slice(start, next > 0 ? next : undefined);
  const m = seg.match(/action: \{[^}]*enum: \[([^\]]*)\]/);
  return m ? [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]) : [];
}

/** 取 schema 里某个区块下的字段名（跳过 items/properties/type 这类结构键） */
const STRUCT = new Set(['items', 'properties', 'type', 'enum', 'required', 'description']);
function fieldsIn(slice) {
  return [...slice.matchAll(/^\s{10,}(\w+): \{/gm)].map((m) => m[1]).filter((f) => !STRUCT.has(f));
}

function block(from, to) {
  const a = indexSrc.indexOf(from);
  const b = to ? indexSrc.indexOf(to, a + from.length) : -1;
  return a < 0 ? '' : indexSrc.slice(a, b > 0 ? b : a + 4000);
}

/** Liability 的 type 是内联联合，单独抓一下 */
function liabilityTypes() {
  const m = typesSrc.match(/export interface Liability[\s\S]*?type:\s*([^;]+);/);
  return m ? [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]) : [];
}

const classes = unionValues('AssetClass');
const liquidity = unionValues('Liquidity');
const expNature = unionValues('ExpenseNature');
const liabType = liabilityTypes();

const assetFields = [...new Set(fieldsIn(block('assets: {\n            type:', 'liabilities: {')))];
const liabFields = [...new Set(fieldsIn(block('liabilities: {\n            type:', 'cashflow: {')))];
const snapshotFields = ['action', 'month', 'prev', 'asOf', 'assets', 'liabilities', 'cashflow', 'passiveOverrides', 'note', 'sources'];

const snapshotActions = actionEnum('family_finance_snapshot');
const syncActions = actionEnum('family_finance_sync');
const reportActions = actionEnum('family_finance_report');
const allActions = new Set([...snapshotActions, ...syncActions, ...reportActions]);

/* ---------- 2. 校验 Skill 内容 ---------- */

check('AssetClass 七个值都在 Skill 里列出', classes.length === 7 && classes.every((c) => skill.includes(`\`${c}\``)), classes.join(' / '));
check('liquidity 三个值都在 Skill 里', liquidity.length === 3 && liquidity.every((v) => skill.includes(`\`${v}\``)), liquidity.join(' / '));
check('负债 type 四个值都在 Skill 里', liabType.length === 4 && liabType.every((v) => skill.includes(`\`${v}\``)), liabType.join(' / '));
check('expense nature 三个值都在 Skill 里', expNature.length === 3 && expNature.every((v) => skill.includes(`\`${v}\``)), expNature.join(' / '));

const missingAssetFields = assetFields.filter((f) => !skill.includes(f));
check('资产字段一个不漏地出现在 Skill 里', missingAssetFields.length === 0, `缺 ${missingAssetFields.join(', ')}`);
const missingLiabFields = liabFields.filter((f) => !skill.includes(f));
check('负债字段一个不漏地出现在 Skill 里', missingLiabFields.length === 0, `缺 ${missingLiabFields.join(', ')}`);
const missingSnap = snapshotFields.filter((f) => !skill.includes(f));
check('快照顶层参数都在 Skill 里', missingSnap.length === 0, `缺 ${missingSnap.join(', ')}`);

// 三个工具的 action 名：Skill 里出现的 action=xxx 必须是真实存在的 action
const usedActions = [...new Set([...skill.matchAll(/action=(\w+)/g)].map((m) => m[1]))];
const badActions = usedActions.filter((a) => !allActions.has(a));
check('Skill 里每个 action=xxx 都是真 action', badActions.length === 0, `不认识 ${badActions.join(', ')}`);
check('snapshot 的 8 个 action 都在 Skill 里讲过', snapshotActions.every((a) => usedActions.includes(a)), `缺 ${snapshotActions.filter((a) => !usedActions.includes(a)).join(', ')}`);
check('sync 的 action 至少覆盖 fx/prices/list', ['fx', 'prices', 'list'].every((a) => skill.includes(a)));
check('report 的 action 覆盖 html/path', ['html', 'path'].every((a) => reportActions.includes(a) && skill.includes(a)));

// 三个工具名都要点到
check('三个工具名都在 Skill 里', ['family_finance_snapshot', 'family_finance_sync', 'family_finance_report'].every((t) => skill.includes(t)));

// JSON 示例里的字段不能是编出来的
const allowed = new Set([
  'month', 'asOf', 'note', 'sources', 'prev', 'action',
  'assets', 'liabilities', 'cashflow', 'passiveOverrides', 'breakdown',
  ...assetFields, ...liabFields,
  'incomeMonthly', 'incomeOtherMonthly', 'expenseMonthly',
  'category', 'amount', 'nature', 'annual', 'name',
]);
const jsonBlocks = [...skill.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => m[1]);
const unknownKeys = new Set();
for (const blockText of jsonBlocks) {
  for (const m of blockText.matchAll(/^\s*"(\w+)":/gm)) {
    if (!allowed.has(m[1])) unknownKeys.add(m[1]);
  }
}
check('JSON 示例只用真实字段名', unknownKeys.size === 0, `多出 ${[...unknownKeys].join(', ')}`);
check('至少给了 3 个 JSON 例子', jsonBlocks.length >= 3, `实际 ${jsonBlocks.length}`);

// 头部的 name 要和目录名一致
const fm = skill.match(/^---\n([\s\S]*?)\n---/);
check('有 frontmatter', !!fm);
let fmName = '';
if (fm) {
  fmName = (fm[1].match(/^name:\s*(.+)$/m) || [])[1]?.trim();
  const desc = (fm[1].match(/^description:\s*(.+)$/m) || [])[1]?.trim();
  check('frontmatter 的 name 与目录同名', fmName === 'family-finance', `实际 ${fmName}`);
  check('frontmatter 有 description', !!desc && desc.length > 30);
}

// 面板点击卡片时用的 token 前缀必须和 skill 名一致（render.ts 的 SKILL_ID）
const renderSrc = read('src/render.ts');
const skillId = (renderSrc.match(/export const SKILL_ID = '([^']+)'/) || [])[1];
check('render.ts 声明了 SKILL_ID', !!skillId);
check('SKILL_ID 与 frontmatter name 一致', skillId === fmName, `SKILL_ID=${skillId} / name=${fmName}`);

// Composer 的行内 skill token 规则：行首或空白后的 /name，名字限 [A-Za-z0-9._-]，后面跟空白或结束
const TOKEN_RE = /(?:^|\s)\/([A-Za-z0-9][A-Za-z0-9._-]*)(?=\s|$)/;
const sample = `/${skillId} 帮我录入 2026-11 的固定资产：房子 xx 小区 133 平。`;
const m = sample.match(TOKEN_RE);
check('点击时拼的 /<skill> 能被 Composer 解析成 token', !!m && m[1] === skillId, `解析到 ${m ? m[1] : '无'}`);
check('dashboard 用 data-skill 拼 token', read('src/dashboard.html').includes("'/' + skill + ' '"));


/* ---------- 3. 输出 ---------- */
for (const line of ok) console.log(`  ✓ ${line}`);
if (problems.length) {
  console.error('\nSkill 与代码不一致：');
  for (const p of problems) console.error(`  ✗ ${p}`);
  process.exit(1);
}
console.log(`\n${ok.length} 项校验通过：${skillPath} 与 src/types.ts / 工具 inputSchema 一致。`);
