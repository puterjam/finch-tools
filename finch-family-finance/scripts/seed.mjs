// 一次性种子脚本：把某个月的真实盘点写成快照文件。
// 真实数据不在仓库里：读 scripts/data/local.json 的 seed 段（gitignore，只留本机）。
// 用法：node scripts/seed.mjs [数据目录]
import fs from 'node:fs';
import path from 'node:path';
import { loadLocalData, resolveDir } from './lib/local-data.mjs';

const seed = loadLocalData('seed');
if (!seed.snapshot || !seed.rates) {
  console.error('✗ seed 段需要 snapshot 与 rates 两个字段，参考 scripts/data/local.example.json');
  process.exit(1);
}

const ROOT = resolveDir(seed, process.argv[2], '数据目录');
const OUT = path.join(ROOT, 'snapshots');
fs.mkdirSync(OUT, { recursive: true });

fs.writeFileSync(path.join(OUT, `${seed.snapshot.month}.json`), JSON.stringify(seed.snapshot, null, 2) + '\n');
fs.writeFileSync(path.join(ROOT, 'rates.json'), JSON.stringify(seed.rates, null, 2) + '\n');
console.log('seeded:', path.join(OUT, `${seed.snapshot.month}.json`));
