// 行情同步：汇率走 Frankfurter（欧央行，免 key），股价走腾讯行情（Yahoo 兜底）。
// 只在用户明确要求同步时调用，不自动跑。
import type { Db } from './db';

const UA = { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36' };

async function get(url: string, ms = 12000): Promise<string> {
  const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.text();
}

export interface SyncResult {
  fx: { pair: string; rate: number; date: string }[];
  prices: { symbol: string; name: string; price: number; currency: string; source: string }[];
  errors: string[];
  date: string;
}

/** 欧央行参考汇率，一次拿全 CNY 交叉盘 */
export async function fetchFx(db: Db): Promise<SyncResult['fx']> {
  const raw = await get('https://api.frankfurter.app/latest?base=CNY&symbols=USD,HKD,EUR,JPY');
  const j = JSON.parse(raw) as { date: string; rates: Record<string, number> };
  const out: SyncResult['fx'] = [];
  for (const [cur, per] of Object.entries(j.rates)) {
    // 接口给的是 1 CNY = per CUR，取倒数得到 1 CUR = ? CNY
    const rate = Number((1 / per).toFixed(6));
    db.saveFx(j.date, `${cur}/CNY`, rate, 'frankfurter');
    out.push({ pair: `${cur}/CNY`, rate, date: j.date });
  }
  return out;
}

/** 腾讯行情：hk00700 / usNIO 这类代码，GBK 编码，~ 分隔，第 1 名 第 3 现价 */
async function fetchTencent(codes: string[]): Promise<SyncResult['prices']> {
  const buf = await fetch(`https://qt.gtimg.cn/q=${codes.join(',')}`, {
    headers: UA,
    signal: AbortSignal.timeout(12000),
  }).then((r) => r.arrayBuffer());
  const text = new TextDecoder('gbk').decode(buf);
  const out: SyncResult['prices'] = [];
  for (const line of text.split(';')) {
    const m = line.match(/v_(\w+)="([^"]*)"/);
    if (!m) continue;
    const f = m[2].split('~');
    if (f.length < 35 || !f[3]) continue;
    const price = Number(f[3]);
    if (!price) continue;
    out.push({
      symbol: m[1],
      name: f[1],
      price,
      currency: m[1].startsWith('hk') ? 'HKD' : 'USD',
      source: 'tencent',
    });
  }
  return out;
}

/** Yahoo 兜底：0700.HK / NIO */
async function fetchYahoo(symbols: string[]): Promise<SyncResult['prices']> {
  const out: SyncResult['prices'] = [];
  for (const sym of symbols) {
    try {
      const j = JSON.parse(
        await get(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?range=1d&interval=1d`, 8000),
      ) as { chart?: { result?: { meta?: { regularMarketPrice?: number; currency?: string; symbol?: string } }[] } };
      const meta = j.chart?.result?.[0]?.meta;
      if (!meta?.regularMarketPrice) continue;
      out.push({
        symbol: sym,
        name: meta.symbol ?? sym,
        price: meta.regularMarketPrice,
        currency: meta.currency ?? 'USD',
        source: 'yahoo',
      });
    } catch {
      /* 单个失败不影响其它 */
    }
  }
  return out;
}

/**
 * 同步全部：汇率 + 传入的股票代码。
 * codes 用腾讯格式（hk00700 / usNIO）；yahooFallback 用 Yahoo 格式（0700.HK）。
 */
export async function syncAll(db: Db, codes: string[], yahooFallback: string[] = []): Promise<SyncResult> {
  const errors: string[] = [];
  const res: SyncResult = { fx: [], prices: [], errors, date: new Date().toISOString().slice(0, 10) };

  try {
    res.fx = await fetchFx(db);
  } catch (e) {
    errors.push(`汇率失败：${(e as Error).message}`);
  }

  let prices: SyncResult['prices'] = [];
  if (codes.length) {
    try {
      prices = await fetchTencent(codes);
    } catch (e) {
      errors.push(`腾讯行情失败：${(e as Error).message}`);
    }
  }
  // 腾讯没返回的，用 Yahoo 补
  const missing = yahooFallback.filter((_, i) => !prices.some((p) => p.symbol === yahooFallback[i]));
  if (missing.length) {
    const extra = await fetchYahoo(missing);
    prices = prices.concat(extra);
  }

  for (const p of prices) db.savePrice(res.date, p.symbol, p.name, p.currency, p.price, p.source);
  res.prices = prices;
  return res;
}

/** 从资产名里猜腾讯行情代码（只在资产没有显式 `code` 时兜底）。
 *  认这两种写法：
 *    - 显式带市场前缀：hk00700 / usNIO / sh600519 / sz000001（大小写都行）
 *    - 独立的 4-5 位数字：「示例股票 0700 300股」→ hk00700
 *  不再要求「名字必须以数字结尾」，也不再维护美股白名单（那个列表追不完，
 *  且「usNIO」这种写法里 \bNIO\b 根本匹配不上）。 */
export function guessCode(name: string): string | undefined {
  const s = String(name ?? '');
  const explicit = s.match(/(?:^|[^0-9a-z])(hk|us|sh|sz)\s*([0-9a-z.]{2,8})(?![0-9a-z])/i);
  if (explicit) return `${explicit[1].toLowerCase()}${explicit[2].toUpperCase()}`;
  const hk = s.match(/(?<![0-9a-z.])(\d{4,5})(?![0-9a-z.])/i);
  if (hk) return `hk${hk[1].padStart(5, '0')}`;
  return undefined;
}
