// 隐私扫描的公共部分：两处门槛（check-privacy 扫包、check-repo 扫 git 跟踪的文件）
// 用同一套规则，避免一处改了另一处漏。
//
// 真实机构名/金额不写在这里（这是入库文件），从本地黑名单读：
//   scripts/privacy-blocklist.local.json（已 .gitignore），模板是 .example。
import fs from 'node:fs';
import path from 'node:path';

export const TEXT_EXT = new Set([
  '.js', '.mjs', '.cjs', '.ts', '.tsx', '.json', '.md', '.html', '.css', '.svg', '.txt', '.yml', '.yaml', '.sh',
]);

/** 读本地黑名单；文件不存在返回 null。 */
export function loadBlocklist(file) {
  if (!fs.existsSync(file)) return null;
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    const err = new Error(`${file} 不是合法 JSON：${e.message}`);
    err.fatal = true;
    throw err;
  }
  const norm = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.trim()) : []);
  const institutions = norm(data.institutions);
  const amounts = norm(data.amounts);
  const names = norm(data.names);
  if (!institutions.length && !amounts.length && !names.length) return { institutions, amounts, names, file, empty: true };
  return { institutions, amounts, names, file, empty: false };
}

// 一眼是假占位的家目录名（文档示例、测试夹具），不算泄漏。
// 只放明确不是人名的占位符——真实用户名必须命中。
const PLACEHOLDER_HOMES = new Set([
  'me', 'you', 'user', 'username', 'yourname', 'name', 'someone', 'example', 'demo', 'foo', 'bar', 'test', 'tester',
]);

const HOME_RE = /\/(?:Users|home)\/([A-Za-z0-9._-]+)/g;

/** 命中一个"不是占位符"的家目录用户名就返回它。 */
function realHomeUser(line) {
  HOME_RE.lastIndex = 0;
  for (const m of line.matchAll(HOME_RE)) {
    if (!PLACEHOLDER_HOMES.has(m[1].toLowerCase())) return m[0];
  }
  return undefined;
}

/** 三类规则：家目录路径是通用的，写在代码里；另外两类来自本地黑名单。 */
export function buildRules(blocklist) {
  const rules = [
    {
      id: 'path',
      label: '家目录绝对路径里的用户名',
      test: realHomeUser,
      hint: '用相对路径、空默认值，或 os.homedir() / ctx.storagePath（/Users/me、/home/user 这类占位符不算）',
    },
  ];
  if (blocklist?.institutions.length) {
    rules.push({
      id: 'org',
      label: '真实机构 / 持仓名',
      test: (line) => blocklist.institutions.find((name) => line.includes(name)),
      hint: '换成「示例银行A / 示例券商A / 示例股票A」这种一眼是假的占位',
    });
  }
  if (blocklist?.amounts.length) {
    rules.push({
      id: 'amount',
      label: '真实金额',
      test: (line) => blocklist.amounts.find((v) => line.includes(v)),
      hint: '换整数好认的假数（8880000、10000、0.85 这类）',
    });
  }
  if (blocklist?.names.length) {
    rules.push({
      id: 'name',
      label: '真实人名',
      test: (line) => blocklist.names.find((n) => line.includes(n)),
      hint: '文档里改成「用户」这种中性称呼，测试里的名字换成「张三」这种通用占位名',
    });
  }
  return rules;
}

/** 逐文件逐行扫；同一行同一类只记一次。 */
export function scanFiles(files, rules, baseDir) {
  const hits = [];
  for (const file of files) {
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      continue; // 二进制 / 读不动就跳过
    }
    if (text.includes('\u0000')) continue;
    const lines = text.split('\n');
    for (const rule of rules) {
      lines.forEach((line, i) => {
        const sample = rule.test(line);
        if (sample) hits.push({ rule, file: path.relative(baseDir, file) || file, lineNo: i + 1, sample });
      });
    }
  }
  return hits;
}

export function walkFiles(entry, out = []) {
  if (!fs.existsSync(entry)) return out;
  const st = fs.statSync(entry);
  if (st.isFile()) {
    if (TEXT_EXT.has(path.extname(entry).toLowerCase())) out.push(entry);
    return out;
  }
  for (const name of fs.readdirSync(entry)) out = walkFiles(path.join(entry, name), out);
  return out;
}

/** 统一打印命中，返回是否干净。 */
export function report(hits, rules, label = '发现不该发出去的内容：') {
  if (!hits.length) return true;
  console.error(`\n${label}`);
  for (const h of hits) {
    console.error(`  ✗ ${h.rule.label} @ ${h.file}:${h.lineNo}  「${h.sample}」`);
    console.error(`      → ${h.rule.hint}`);
  }
  return false;
}

export function printRuleCounts(hits, rules) {
  for (const rule of rules) {
    const n = hits.filter((h) => h.rule.id === rule.id).length;
    console.log(`  ${n === 0 ? '✓' : '✗'} ${rule.label.padEnd(12, '　')} ${n} 命中`);
  }
}

/** 黑名单缺失/为空时的统一报错文案。 */
export function failNoBlocklist(file) {
  console.error(`✗ 未配置黑名单，跳过真实数据扫描：${file}`);
  console.error('  真实机构名与金额不能写进入库文件，只能放本机。复制模板再填：');
  console.error('    cp scripts/privacy-blocklist.example.json scripts/privacy-blocklist.local.json');
  console.error('  该文件已在 .gitignore 里，不会入库、也不会进 npm 包。');
  process.exit(1);
}
