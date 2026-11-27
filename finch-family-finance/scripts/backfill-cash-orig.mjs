// 一次性回填：给某个月的现金类补上「原币金额 + 币种 + 录入汇率」。
// 数据来自资产表「家庭资产负债表 - 总资产详情」里「价格(指导价/外币)」列 + 同一行的「价值」列。
// 口径与股票一致：unit=币种、qty=原币金额、price=1、fx=本次折算用的汇率。
// valueCny 一律不动；fx 取 valueCny ÷ qty（就是这份表当时用的汇率），
// 绝不拿 fx_rates 反推覆盖；和当天市场汇率对不上的行会在报告里单独列出来。
//
// 真实数据不在仓库里：读 scripts/data/local.json 的 backfillCashOrig 段（gitignore，只留本机）。
// 用法：node scripts/backfill-cash-orig.mjs [数据目录]
//   默认 ~/.finch/extension-data/finch-family-finance
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { loadLocalData, resolveDir } from './lib/local-data.mjs';

const section = loadLocalData('backfillCashOrig');
const ROWS = section.rows;
if (!Array.isArray(ROWS) || ROWS.length === 0) {
  console.error('✗ backfillCashOrig.rows 需要是 [{slug, unit, qty, note}] 的数组，参考 scripts/data/local.example.json');
  process.exit(1);
}
const MONTH = section.month;
if (!MONTH) {
  console.error('✗ backfillCashOrig.month 必须写明（如 "2026-11"），不会猜');
  process.exit(1);
}

const DIR = resolveDir(section, process.argv[2], '数据库目录');
const FILE = path.join(DIR, 'family.db');

if (!fs.existsSync(FILE)) {
  console.error(`找不到数据库：${FILE}`);
  process.exit(1);
}

// 先备份，回填失败也能退回去
const backupDir = path.join(DIR, 'backup');
fs.mkdirSync(backupDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const backup = path.join(backupDir, `family-before-orig-${stamp}.db`);
fs.copyFileSync(FILE, backup);

const db = new DatabaseSync(FILE);
db.exec('PRAGMA journal_mode = WAL;');

// 老库补 fx 列（和小程序启动时的迁移同一件事）
const cols = db.prepare('PRAGMA table_info(asset_values)').all().map((c) => c.name);
if (!cols.includes('fx')) db.exec('ALTER TABLE asset_values ADD COLUMN fx REAL');

/** 最近一条某币种对人民币的汇率（只用来做对账，不参与写入） */
function marketRate(unit) {
  if (unit === 'CNY') return 1;
  const row = db.prepare('SELECT rate FROM fx_rates WHERE pair = ? ORDER BY date DESC LIMIT 1').get(`${unit}/CNY`);
  return row ? row.rate : null;
}

const read = db.prepare('SELECT valueCny, qty, unit, price, fx FROM asset_values WHERE month = ? AND slug = ?');
const write = db.prepare(
  'UPDATE asset_values SET qty = ?, unit = ?, price = 1, fx = ? WHERE month = ? AND slug = ?',
);

const report = [];
let updated = 0;
for (const row of ROWS) {
  const before = read.get(MONTH, row.slug);
  if (!before) {
    report.push({ ...row, missing: true });
    continue;
  }
  const valueCny = before.valueCny;
  const fx = row.qty ? valueCny / row.qty : null; // 表格里实际用的汇率
  write.run(row.qty, row.unit, fx, MONTH, row.slug);
  const after = read.get(MONTH, row.slug);
  if (Math.abs(after.valueCny - valueCny) > 1e-9) throw new Error(`${row.slug} 的 valueCny 被改动了，已中止`);
  updated++;
  const market = marketRate(row.unit);
  report.push({
    ...row,
    valueCny,
    fx,
    product: fx == null ? null : row.qty * fx,
    diff: fx == null ? null : row.qty * fx - valueCny,
    market,
    deviate: market && fx ? fx / market - 1 : null,
  });
}
db.close();

const n2 = (n) => (n == null ? '—' : n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const pct = (n) => (n == null ? '—' : `${(n * 100).toFixed(2)}%`);

console.log(`数据库：${FILE}`);
console.log(`备份：  ${backup}`);
console.log(`回填：  ${MONTH} 现金类 ${updated}/${ROWS.length} 条\n`);
console.log('项目'.padEnd(22), '币种'.padEnd(5), '原币金额'.padStart(16), '汇率'.padStart(11), '原币×汇率'.padStart(16), 'valueCny'.padStart(14), '差额'.padStart(9), '市场汇率'.padStart(10), '偏差');
const problems = [];
for (const r of report) {
  if (r.missing) {
    console.log(`${r.slug.padEnd(22)} 库里没有这条（${MONTH}），跳过`);
    problems.push(`${r.slug}：库里没有这条记录`);
    continue;
  }
  const off = r.deviate != null && Math.abs(r.deviate) > 0.01;
  console.log(
    r.slug.padEnd(22),
    r.unit.padEnd(5),
    n2(r.qty).padStart(16),
    (r.fx == null ? '—' : r.fx.toFixed(6)).padStart(11),
    n2(r.product).padStart(16),
    n2(r.valueCny).padStart(14),
    n2(r.diff).padStart(9),
    (r.market == null ? '—' : r.market.toFixed(6)).padStart(10),
    off ? `✗ ${pct(r.deviate)}` : '✓',
  );
  if (off) problems.push(`${r.slug}：表里 ${r.unit} ${n2(r.qty)} 折 ${n2(r.valueCny)}，反推汇率 ${r.fx.toFixed(6)}，与当天市场汇率 ${r.market.toFixed(6)} 差 ${pct(r.deviate)}——两者大概率不是同一笔，原样保留，需要人工确认`);
}

console.log('\n对不上的（没有硬凑，原样保留表里的数字）：');
if (problems.length) problems.forEach((p) => console.log('  ✗ ' + p));
else console.log('  无');
