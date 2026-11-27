// 从资产表的「按月总计」回填历史快照。
// 该表只有几个分类合计（房产 / 金融投资 / 现金 / 负债本金），所以回填出来的
// 快照 granularity = aggregate，只用于趋势与结构，不算被动收入。
//
// 真实数据不在仓库里：读 scripts/data/local.json 的 backfill 段（gitignore，只留本机）。
// 用法：node scripts/backfill.mjs [数据目录]
import fs from 'node:fs';
import path from 'node:path';
import { loadLocalData, resolveDir } from './lib/local-data.mjs';

const backfill = loadLocalData('backfill');
const ROWS = backfill.rows;
if (!Array.isArray(ROWS) || ROWS.length === 0) {
  console.error('✗ backfill.rows 需要是 [标签, 房产, 金融投资, 现金, 负债本金, 备注] 的数组，参考 scripts/data/local.example.json');
  process.exit(1);
}
const SOURCES = backfill.sources ?? ['本地资产表 · 按月总计'];

const ROOT = resolveDir(backfill, process.argv[2], '数据目录');
const OUT = path.join(ROOT, 'snapshots');
fs.mkdirSync(OUT, { recursive: true });

/** 把 "2023-01-03" / "2.27" / "6月底(预计)" 归一化成 YYYY-MM。
 *  原表只在 1 月行写年份，所以月份回绕（当前月 <= 上一行月）即跨年。 */
function normalize(label, cursor) {
  const ym = label.match(/^(\d{4})-(\d{2})/);
  if (ym) return { year: +ym[1], month: +ym[2] };
  const md = label.match(/^(\d{1,2})(?:\.|[^\d]|$)/);
  if (md) {
    const m = +md[1];
    const year = m <= cursor.month ? cursor.year + 1 : cursor.year;
    return { year, month: m };
  }
  throw new Error(`无法解析月份标签：${label}`);
}

let cursor = { year: 2023, month: 1 };
let written = 0;
let skipped = 0;

// 先清掉旧的 aggregate 快照，避免年份修正后残留错文件
for (const f of fs.readdirSync(OUT)) {
  if (!/^\d{4}-\d{2}\.json$/.test(f)) continue;
  const p = path.join(OUT, f);
  const j = JSON.parse(fs.readFileSync(p, 'utf8'));
  if (j.granularity === 'aggregate') {
    const trash = path.join(ROOT, '.trash');
    fs.mkdirSync(trash, { recursive: true });
    fs.renameSync(p, path.join(trash, `${f}-${Date.now()}`));
  }
}

for (const [label, realty, fin, cash, debt, note] of ROWS) {
  const cur = normalize(label, cursor);
  cursor = cur;
  const month = `${cur.year}-${String(cur.month).padStart(2, '0')}`;
  const file = path.join(OUT, `${month}.json`);

  if (fs.existsSync(file)) {
    skipped++;
    continue;
  }

  const lastDay = new Date(cur.year, cur.month, 0).getDate();
  const snap = {
    month,
    asOf: `${month}-${String(lastDay).padStart(2, '0')}`,
    granularity: 'aggregate',
    note: note ? `历史回填：${note}` : '历史回填',
    sources: SOURCES,
    assets: [
      { cls: 'realty', account: '汇总', name: '固定资产（房产）', valueCny: realty, liquidity: 'locked', confirmed: true },
      { cls: 'equity', account: '汇总', name: '金融投资（股/基/理/保）', valueCny: fin, liquidity: 'locked', confirmed: true },
      { cls: 'cash', account: '汇总', name: '现金（税后）', valueCny: cash, liquidity: 'liquid', confirmed: true },
    ],
    liabilities: debt
      ? [
          {
            name: '房贷（含车贷，早期）',
            type: 'mortgage',
            principal: debt,
            confirmed: true,
          },
        ]
      : [],
  };

  fs.writeFileSync(file, JSON.stringify(snap, null, 2) + '\n');
  written++;
}

console.log(`回填完成：写入 ${written} 个月，跳过已存在 ${skipped} 个月`);
console.log(`目录：${OUT}`);
