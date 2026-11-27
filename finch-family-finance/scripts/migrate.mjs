// 把 snapshots/*.json 一次性导入 SQLite。可重复执行（按 month 覆盖）。
// 用法：node scripts/migrate.mjs [源目录] [db目录]
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { Db } from '../dist/db.js';
import { loadLocalData, resolveDir } from './lib/local-data.mjs';

// 源目录是个人路径，不入库：读 scripts/data/local.json 的 migrate 段（gitignore）
const migrate = loadLocalData('migrate');
const SRC = resolveDir(migrate, process.argv[2], '快照源目录');
const DBDIR = process.argv[3] || path.join(os.homedir(), '.finch/extension-data/finch-family-finance');

const snapDir = path.join(SRC, 'snapshots');
if (!fs.existsSync(snapDir)) {
  console.error(`找不到快照目录：${snapDir}`);
  process.exit(1);
}

const db = new Db(DBDIR);
const files = fs.readdirSync(snapDir).filter((f) => /^\d{4}-\d{2}\.json$/.test(f)).sort();

let ok = 0;
let fail = 0;
for (const f of files) {
  const month = f.replace('.json', '');
  try {
    const snap = JSON.parse(fs.readFileSync(path.join(snapDir, f), 'utf8'));
    db.writeSnapshot(snap);
    ok++;
  } catch (e) {
    fail++;
    console.error(`✖ ${month}: ${e.message}`);
  }
}

// 顺带把 rates.json 的汇率与分红灌进去
const ratesFile = path.join(SRC, 'rates.json');
if (fs.existsSync(ratesFile)) {
  const r = JSON.parse(fs.readFileSync(ratesFile, 'utf8'));
  const date = r.updatedAt || new Date().toISOString().slice(0, 10);
  if (r.HKD) db.saveFx(date, 'HKD/CNY', r.HKD, 'rates.json');
  if (r.USD) db.saveFx(date, 'USD/CNY', r.USD, 'rates.json');
  for (const [sym, dps] of Object.entries(r.dividends ?? {})) {
    db.saveDividend(sym, Number(dps), 'HKD', 'rates.json');
  }
}

db.setMeta('migratedAt', new Date().toISOString());
db.setMeta('migratedFrom', snapDir);

console.log(`导入完成：${ok} 个月成功，${fail} 个失败`);
console.log(`数据库：${db.file}`);
const totals = db.monthlyTotals();
console.log(`月份数 ${totals.length}，${totals[0]?.month} → ${totals[totals.length - 1]?.month}`);
const idx = db.assetIndex();
console.log(`资产条目 ${idx.length} 条（去重后）`);
console.log(`最新月 ${totals[totals.length - 1]?.month} 总资产 ${(totals[totals.length - 1]?.total / 10000).toFixed(1)} 万`);
db.close();
