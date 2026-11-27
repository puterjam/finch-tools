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

/** 历史收盘价：补录某个月时，取该日（或之前最近一个交易日）的收盘价，
 *  而不是现在的价。月结偏差就是这么来的——录入时点 ≠ 月末时点。 */
export interface CloseResult {
  symbol: string;
  name: string;
  close: number;
  currency: string;
  /** 实际取到的那个交易日，和请求的日期不一定相同（周末 / 停牌） */
  date: string;
  source: string;
}

/** 腾讯日 K：港股返回 day，A 股带 qfq 时返回 qfqday，两个都接。 */
async function fetchTencentClose(code: string, date: string): Promise<CloseResult> {
  const start = `${date.slice(0, 7)}-01`;
  const j = JSON.parse(
    await get(`https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${code},day,${start},${date},40,qfq`),
  ) as { data?: Record<string, { day?: string[][]; qfqday?: string[][] }> };
  const node = j.data?.[code];
  const rows = (node?.qfqday ?? node?.day ?? []).filter((r) => r[0] <= date);
  const last = rows[rows.length - 1];
  if (!last) throw new Error('日 K 没有该日或之前的数据');
  return {
    symbol: code,
    name: code,
    close: Number(last[2]),
    currency: code.startsWith('hk') ? 'HKD' : 'CNY',
    date: last[0],
    source: 'tencent-kline',
  };
}

/** 美股腾讯日 K 要带交易所后缀（usNIO.N），我们存的是 usNIO，所以美股走 Yahoo 历史。 */
async function fetchYahooClose(code: string, date: string): Promise<CloseResult> {
  const sym = code.replace(/^us/i, '');
  const p2 = Math.floor(new Date(`${date}T23:59:59Z`).getTime() / 1000) + 86400;
  const p1 = p2 - 60 * 86400;
  const j = JSON.parse(
    await get(
      `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?period1=${p1}&period2=${p2}&interval=1d`,
      10000,
    ),
  ) as {
    chart?: {
      result?: { meta?: { currency?: string; symbol?: string }; timestamp?: number[]; indicators?: { quote?: { close?: (number | null)[] }[] } }[];
    };
  };
  const r = j.chart?.result?.[0];
  const ts = r?.timestamp ?? [];
  const closes = r?.indicators?.quote?.[0]?.close ?? [];
  let idx = -1;
  for (let i = 0; i < ts.length; i++) {
    if (new Date(ts[i] * 1000).toISOString().slice(0, 10) <= date) idx = i;
  }
  const close = idx >= 0 ? closes[idx] : null;
  if (!close) throw new Error('Yahoo 没有该日或之前的数据');
  return {
    symbol: code,
    name: r?.meta?.symbol ?? sym,
    close,
    currency: r?.meta?.currency ?? 'USD',
    date: new Date(ts[idx] * 1000).toISOString().slice(0, 10),
    source: 'yahoo-history',
  };
}

/** 按代码前缀选数据源，逐个取历史收盘价；取到的写进 prices 表（按实际交易日）。 */
export async function syncClose(
  db: Db,
  codes: string[],
  date: string,
): Promise<{ closes: CloseResult[]; errors: string[] }> {
  const closes: CloseResult[] = [];
  const errors: string[] = [];
  for (const code of codes) {
    try {
      const r = /^us/i.test(code) ? await fetchYahooClose(code, date) : await fetchTencentClose(code, date);
      db.savePrice(r.date, r.symbol, r.name, r.currency, r.close, r.source);
      closes.push(r);
    } catch (e) {
      errors.push(`${code} 取 ${date} 收盘价失败：${(e as Error).message}`);
    }
  }
  return { closes, errors };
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
