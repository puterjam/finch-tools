// 开发脚本的本地数据加载器。
//
// 真实资产（机构名、逐条金额、房贷、收入）不入库：git 里只有一份明显是假的
// scripts/data/local.example.json，真数据放 scripts/data/local.json（已 gitignore）。
// 读不到真文件时明确报错并给出复制命令——绝不静默用占位数据跑一遍。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const PKG = fileURLToPath(new URL('../..', import.meta.url));
export const LOCAL_DATA = process.env.FAMILY_FINANCE_DATA || path.join(PKG, 'scripts/data/local.json');
export const EXAMPLE_DATA = path.join(PKG, 'scripts/data/local.example.json');

const rel = (p) => path.relative(process.cwd(), p) || p;

/** 读本地数据文件的某一段；缺文件/缺段直接退出，不猜。 */
export function loadLocalData(section) {
  if (!fs.existsSync(LOCAL_DATA)) {
    console.error(`✗ 缺少本地数据文件：${LOCAL_DATA}`);
    console.error('  真实资产/账户数据不入库（已在 .gitignore 里），只留在本机。先复制模板再填：');
    console.error('    cp scripts/data/local.example.json scripts/data/local.json');
    console.error('  模板里全是明显假的占位数据，字段结构与真文件一致，照着换成你在用的数据即可。');
    process.exit(1);
  }
  let json;
  try {
    json = JSON.parse(fs.readFileSync(LOCAL_DATA, 'utf8'));
  } catch (e) {
    console.error(`✗ ${LOCAL_DATA} 不是合法 JSON：${e.message}`);
    process.exit(1);
  }
  const part = json[section];
  if (!part || typeof part !== 'object') {
    console.error(`✗ ${LOCAL_DATA} 里缺 "${section}" 段，参考 ${rel(EXAMPLE_DATA)} 的结构补齐。`);
    process.exit(1);
  }
  return part;
}

/** 数据目录：命令行参数 > 本地文件里的 dir > 小程序扩展数据目录。 */
export function resolveDir(section, cliArg, fallbackLabel) {
  const raw = cliArg || section.dir || path.join(os.homedir(), '.finch/extension-data/finch-family-finance');
  const dir = raw.startsWith('~/') ? path.join(os.homedir(), raw.slice(2)) : raw;
  if (!cliArg && !section.dir) {
    console.log(`${fallbackLabel}：${dir}（来自默认扩展数据目录；要换写在本地数据的 dir 里）`);
  }
  return dir;
}
