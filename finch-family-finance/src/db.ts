// SQLite 数据层。跑在 Finch 主进程（Electron 42 / Node 24），用内置 node:sqlite。
// 数据库文件放在小程序私有存储目录 ctx.storagePath，用户不用选路径。
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Asset, Cashflow, Liability, PassiveOverride, Rates, Snapshot } from './types';

const SCHEMA = `
PRAGMA journal_mode = WAL;

CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS snapshots (
  month             TEXT PRIMARY KEY,
  asOf              TEXT NOT NULL,
  granularity       TEXT NOT NULL DEFAULT 'detailed',
  note              TEXT,
  sources           TEXT,
  cashflow          TEXT,
  passiveOverrides  TEXT,
  updated_at        TEXT NOT NULL
);

-- 资产主表：跨月身份靠 slug 锚定，改名会断链，所以 slug 由 account+name 生成后尽量稳定
CREATE TABLE IF NOT EXISTS assets (
  id     INTEGER PRIMARY KEY AUTOINCREMENT,
  slug   TEXT NOT NULL UNIQUE,
  cls    TEXT NOT NULL,
  account TEXT NOT NULL DEFAULT '',
  name   TEXT NOT NULL,
  code   TEXT,
  first_month TEXT,
  last_month  TEXT
);

-- 月度值：一条资产一个月的快照，(month, slug) 唯一
CREATE TABLE IF NOT EXISTS asset_values (
  month    TEXT NOT NULL,
  slug     TEXT NOT NULL,
  valueCny REAL NOT NULL,
  qty      REAL,
  unit     TEXT,
  price    REAL,
  fx       REAL,
  inMonth  REAL,
  outMonth REAL,
  cost     REAL,
  status   TEXT,
  liquidity TEXT NOT NULL,
  income   INTEGER,
  yield    REAL,
  tags     TEXT,
  source   TEXT,
  confirmed INTEGER,
  PRIMARY KEY (month, slug)
);
CREATE INDEX IF NOT EXISTS idx_av_month ON asset_values(month);
CREATE INDEX IF NOT EXISTS idx_av_slug  ON asset_values(slug);

CREATE TABLE IF NOT EXISTS liabilities (
  month     TEXT NOT NULL,
  name      TEXT NOT NULL,
  type      TEXT NOT NULL,
  principal REAL NOT NULL,
  rate      REAL,
  monthly   REAL,
  paidPeriods   INTEGER,
  totalPeriods  INTEGER,
  remainingInterest REAL,
  confirmed INTEGER,
  PRIMARY KEY (month, name)
);

CREATE TABLE IF NOT EXISTS fx_rates (
  date     TEXT NOT NULL,
  pair     TEXT NOT NULL,
  rate     REAL NOT NULL,
  source   TEXT,
  PRIMARY KEY (date, pair)
);

CREATE TABLE IF NOT EXISTS prices (
  date     TEXT NOT NULL,
  symbol   TEXT NOT NULL,
  name     TEXT,
  currency TEXT,
  price    REAL NOT NULL,
  source   TEXT,
  PRIMARY KEY (date, symbol)
);

CREATE TABLE IF NOT EXISTS dividends (
  symbol   TEXT NOT NULL,
  dps      REAL NOT NULL,
  currency TEXT,
  note     TEXT,
  updated_at TEXT,
  PRIMARY KEY (symbol)
);
`;

/** account+name → 稳定 slug */
export function slugOf(account: string, name: string): string {
  return `${(account || '').trim()}::${name.trim()}`;
}

function splitSlug(slug: string): { account: string; name: string } {
  const i = slug.indexOf('::');
  return i < 0 ? { account: '', name: slug } : { account: slug.slice(0, i), name: slug.slice(i + 2) };
}

export class Db {
  private db: DatabaseSync;
  readonly file: string;

  constructor(readonly dir: string) {
    fs.mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, 'family.db');
    this.db = new DatabaseSync(this.file);
    this.db.exec(SCHEMA);
    // CREATE TABLE IF NOT EXISTS 不会给已存在的库补列：老库在这里逐条加新字段
    this.ensureColumns('asset_values', { fx: 'REAL' });
    this.ensureColumns('assets', { code: 'TEXT' });
    // 负债的还款方式：老库没这一列，期数推算是后加的，缺列时补上。
    this.ensureColumns('liabilities', { amort: 'TEXT', original: 'REAL' });
  }

  /** 幂等补列：PRAGMA 里没有才 ALTER，加过的库再启动是空操作 */
  private ensureColumns(table: string, cols: Record<string, string>): void {
    const info = this.all<{ name: string }>(`PRAGMA table_info(${table})`);
    const have = new Set(info.map((c) => c.name));
    for (const [name, type] of Object.entries(cols)) {
      if (!have.has(name)) this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
    }
  }

  close(): void {
    this.db.close();
  }

  /** node:sqlite 的返回类型是宽 Record，统一在这里收口成行类型 */
  private all<T>(sql: string, ...params: (string | number | null)[]): T[] {
    return this.db.prepare(sql).all(...params) as unknown as T[];
  }
  private get<T>(sql: string, ...params: (string | number | null)[]): T | undefined {
    return this.db.prepare(sql).get(...params) as unknown as T | undefined;
  }

  // ---------- 元信息 ----------
  setMeta(key: string, value: string): void {
    this.db.prepare('INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, value);
  }
  getMeta(key: string): string | undefined {
    const r = this.db.prepare('SELECT value FROM meta WHERE key=?').get(key) as { value: string } | undefined;
    return r?.value;
  }

  // ---------- 快照 ----------
  listMonths(): string[] {
    return this.all<{ month: string }>('SELECT month FROM snapshots ORDER BY month').map((r) => r.month);
  }

  exists(month: string): boolean {
    return !!this.get('SELECT 1 FROM snapshots WHERE month=?', month);
  }

  readSnapshot(month: string): Snapshot | undefined {
    const s = this.get<{
      month: string;
      asOf: string;
      granularity: string;
      note: string | null;
      sources: string | null;
      cashflow: string | null;
      passiveOverrides: string | null;
    }>(
      'SELECT month, asOf, granularity, note, sources, cashflow, passiveOverrides FROM snapshots WHERE month=?',
      month,
    );
    if (!s) return undefined;

    const rows = this.all<RawAssetRow>(
      `SELECT av.*, a.cls, a.account, a.name FROM asset_values av
       JOIN assets a ON a.slug = av.slug WHERE av.month=? ORDER BY a.cls, a.account, a.name`,
      month,
    );

    const liabs = this.all<RawLiabRow>('SELECT * FROM liabilities WHERE month=? ORDER BY type, name', month);

    return {
      month: s.month,
      asOf: s.asOf,
      granularity: s.granularity as Snapshot['granularity'],
      note: s.note ?? undefined,
      sources: s.sources ? (JSON.parse(s.sources) as string[]) : undefined,
      cashflow: s.cashflow ? (JSON.parse(s.cashflow) as Cashflow) : undefined,
      passiveOverrides: s.passiveOverrides ? (JSON.parse(s.passiveOverrides) as PassiveOverride[]) : undefined,
      assets: rows.map(fromRow),
      liabilities: liabs.map((l) => ({
        name: l.name,
        type: l.type as Liability['type'],
        principal: l.principal,
        original: l.original ?? undefined,
        rate: l.rate ?? undefined,
        monthly: l.monthly ?? undefined,
        paidPeriods: l.paidPeriods ?? undefined,
        totalPeriods: l.totalPeriods ?? undefined,
        amort: (l.amort ?? undefined) as Liability['amort'],
        remainingInterest: l.remainingInterest ?? undefined,
        confirmed: l.confirmed == null ? undefined : !!l.confirmed,
      })),
    };
  }

  /** 整月覆盖写入：快照头 + 资产 + 负债，一个事务 */
  writeSnapshot(snap: Snapshot): void {
    this.db.exec('BEGIN');
    try {
      this.db
        .prepare(
          `INSERT INTO snapshots(month,asOf,granularity,note,sources,cashflow,passiveOverrides,updated_at)
           VALUES(?,?,?,?,?,?,?,datetime('now'))
           ON CONFLICT(month) DO UPDATE SET asOf=excluded.asOf, granularity=excluded.granularity,
             note=excluded.note, sources=excluded.sources, cashflow=excluded.cashflow,
             passiveOverrides=excluded.passiveOverrides, updated_at=excluded.updated_at`,
        )
        .run(
          snap.month,
          snap.asOf,
          snap.granularity ?? 'detailed',
          snap.note ?? null,
          snap.sources ? JSON.stringify(snap.sources) : null,
          snap.cashflow ? JSON.stringify(snap.cashflow) : null,
          snap.passiveOverrides ? JSON.stringify(snap.passiveOverrides) : null,
        );

      this.db.prepare('DELETE FROM asset_values WHERE month=?').run(snap.month);
      const upsertAsset = this.db.prepare(
        `INSERT INTO assets(slug,cls,account,name,code,first_month,last_month) VALUES(?,?,?,?,?,?,?)
         ON CONFLICT(slug) DO UPDATE SET cls=excluded.cls, account=excluded.account, name=excluded.name,
           code=COALESCE(NULLIF(excluded.code,''), code),
           last_month=MAX(COALESCE(last_month,''),excluded.last_month),
           first_month=MIN(COALESCE(first_month,''),excluded.first_month)`,
      );
      const insVal = this.db.prepare(
        `INSERT INTO asset_values(month,slug,valueCny,qty,unit,price,fx,inMonth,outMonth,cost,status,liquidity,income,yield,tags,source,confirmed)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      );
      for (const a of snap.assets) {
        const slug = slugOf(a.account, a.name);
        upsertAsset.run(slug, a.cls, a.account ?? '', a.name, a.code ?? '', snap.month, snap.month);
        insVal.run(
          snap.month,
          slug,
          a.valueCny,
          a.qty ?? null,
          a.unit ?? null,
          a.price ?? null,
          a.fx ?? null,
          a.inMonth ?? null,
          a.outMonth ?? null,
          a.cost ?? null,
          a.status ?? null,
          a.liquidity,
          a.income == null ? null : a.income ? 1 : 0,
          a.yield ?? null,
          a.tags ? JSON.stringify(a.tags) : null,
          a.source ?? null,
          a.confirmed == null ? null : a.confirmed ? 1 : 0,
        );
      }

      this.db.prepare('DELETE FROM liabilities WHERE month=?').run(snap.month);
      const insLiab = this.db.prepare(
        `INSERT INTO liabilities(month,name,type,principal,original,rate,monthly,paidPeriods,totalPeriods,remainingInterest,confirmed,amort)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
      );
      for (const l of snap.liabilities) {
        insLiab.run(
          snap.month,
          l.name,
          l.type,
          l.principal,
          l.original ?? null,
          l.rate ?? null,
          l.monthly ?? null,
          l.paidPeriods ?? null,
          l.totalPeriods ?? null,
          l.remainingInterest ?? null,
          l.confirmed == null ? null : l.confirmed ? 1 : 0,
          l.amort ?? null,
        );
      }
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  removeSnapshot(month: string): void {
    this.db.exec('BEGIN');
    try {
      this.db.prepare('DELETE FROM asset_values WHERE month=?').run(month);
      this.db.prepare('DELETE FROM liabilities WHERE month=?').run(month);
      this.db.prepare('DELETE FROM snapshots WHERE month=?').run(month);
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  // ---------- 单品跟踪 ----------
  /** 某个资产的所有月度值，用于跟踪曲线 */
  assetHistory(slug: string): { month: string; valueCny: number; inMonth: number | null; outMonth: number | null; cost: number | null; status: string | null }[] {
    return this.all(
      'SELECT month, valueCny, inMonth, outMonth, cost, status FROM asset_values WHERE slug=? ORDER BY month',
      slug,
    );
  }

  /** 某月的全部资产（含分类），单品跟踪左栏用 */
  monthAssets(month: string): { slug: string; cls: string; account: string; name: string; valueCny: number; qty?: number; unit?: string; price?: number; fx?: number }[] {
    return this.all(
      `SELECT av.slug, a.cls, a.account, a.name, av.valueCny, av.qty, av.unit, av.price, av.fx FROM asset_values av
       JOIN assets a ON a.slug = av.slug WHERE av.month = ?
       ORDER BY a.cls, a.account, a.name`,
      month,
    ) as { slug: string; cls: string; account: string; name: string; valueCny: number; qty?: number; unit?: string; price?: number; fx?: number }[];
  }

  /** 资产清单 + 最新值，用于跟踪页选择 */
  assetIndex(): { slug: string; cls: string; account: string; name: string; code?: string; latest: number; months: number }[] {
    return this.all(
      `SELECT a.slug, a.cls, a.account, a.name, a.code,
              (SELECT valueCny FROM asset_values v WHERE v.slug=a.slug ORDER BY month DESC LIMIT 1) AS latest,
              (SELECT COUNT(*) FROM asset_values v WHERE v.slug=a.slug) AS months
       FROM assets a ORDER BY a.cls, a.account, a.name`,
    );
  }

  /** 某资产跨月的分类合计（用于趋势图分线） */
  monthlyTotals(): { month: string; total: number; liability: number }[] {
    return this.all(
      `SELECT s.month,
              COALESCE((SELECT SUM(valueCny) FROM asset_values v WHERE v.month=s.month),0) AS total,
              COALESCE((SELECT SUM(principal) FROM liabilities l WHERE l.month=s.month),0) AS liability
       FROM snapshots s ORDER BY s.month`,
    );
  }

  /** 逐笔明细的月份列表（排除历史汇总回填） */
  detailedMonths(): string[] {
    return this.all<{ month: string }>("SELECT month FROM snapshots WHERE granularity <> 'aggregate' ORDER BY month").map((r) => r.month);
  }

  /** 历史汇总回填的月份（只有分类合计，无逐笔持仓） */
  aggregateMonths(): string[] {
    return this.all<{ month: string }>("SELECT month FROM snapshots WHERE granularity = 'aggregate' ORDER BY month").map((r) => r.month);
  }

  /** 某个分类的逐月合计，用于分类趋势线 */
  classTotals(cls: string): { month: string; value: number }[] {
    return this.all(
      `SELECT av.month, SUM(av.valueCny) AS value FROM asset_values av
       JOIN assets a ON a.slug = av.slug WHERE a.cls=? GROUP BY av.month ORDER BY av.month`,
      cls,
    );
  }

  // ---------- 行情 ----------
  saveFx(date: string, pair: string, rate: number, source: string): void {
    this.db
      .prepare('INSERT INTO fx_rates(date,pair,rate,source) VALUES(?,?,?,?) ON CONFLICT(date,pair) DO UPDATE SET rate=excluded.rate, source=excluded.source')
      .run(date, pair, rate, source);
  }
  latestFx(pair: string): { date: string; rate: number } | undefined {
    return this.get('SELECT date, rate FROM fx_rates WHERE pair=? ORDER BY date DESC LIMIT 1', pair);
  }
  listFx(): { date: string; pair: string; rate: number; source: string }[] {
    return this.all('SELECT date,pair,rate,source FROM fx_rates ORDER BY pair, date DESC LIMIT 60');
  }

  savePrice(date: string, symbol: string, name: string, currency: string, price: number, source: string): void {
    this.db
      .prepare('INSERT INTO prices(date,symbol,name,currency,price,source) VALUES(?,?,?,?,?,?) ON CONFLICT(date,symbol) DO UPDATE SET price=excluded.price, source=excluded.source, name=excluded.name')
      .run(date, symbol, name, currency, price, source);
  }
  latestPrice(symbol: string): { date: string; price: number; name: string } | undefined {
    return this.get('SELECT date, price, name FROM prices WHERE symbol=? ORDER BY date DESC LIMIT 1', symbol);
  }
  listPrices(): { date: string; symbol: string; name: string; currency: string; price: number; source: string }[] {
    return this.all(
      `SELECT p.date,p.symbol,p.name,p.currency,p.price,p.source FROM prices p
       JOIN (SELECT symbol, MAX(date) d FROM prices GROUP BY symbol) m ON m.symbol=p.symbol AND m.d=p.date
       ORDER BY p.symbol`,
    );
  }

  saveDividend(symbol: string, dps: number, currency: string, note: string): void {
    this.db
      .prepare("INSERT INTO dividends(symbol,dps,currency,note,updated_at) VALUES(?,?,?,?,datetime('now')) ON CONFLICT(symbol) DO UPDATE SET dps=excluded.dps, currency=excluded.currency, note=excluded.note, updated_at=excluded.updated_at")
      .run(symbol, dps, currency, note);
  }
  listDividends(): { symbol: string; dps: number; currency: string; note: string }[] {
    return this.all('SELECT symbol,dps,currency,note FROM dividends ORDER BY symbol');
  }

  /** 供报表用的当前汇率表 */
  readRates(): Rates {
    const hkd = this.latestFx('HKD/CNY');
    const usd = this.latestFx('USD/CNY');
    const div: Record<string, number> = {};
    for (const d of this.listDividends()) div[d.symbol] = d.dps;
    return {
      HKD: hkd?.rate,
      USD: usd?.rate,
      dividends: Object.keys(div).length ? div : undefined,
      updatedAt: hkd?.date ?? usd?.date,
    };
  }
}

interface RawAssetRow {
  cls: string;
  account: string;
  name: string;
  valueCny: number;
  qty: number | null;
  unit: string | null;
  price: number | null;
  fx: number | null;
  inMonth: number | null;
  outMonth: number | null;
  cost: number | null;
  status: string | null;
  liquidity: string;
  income: number | null;
  yield: number | null;
  tags: string | null;
  source: string | null;
  confirmed: number | null;
}

interface RawLiabRow {
  name: string;
  type: string;
  principal: number;
  original: number | null;
  rate: number | null;
  monthly: number | null;
  paidPeriods: number | null;
  totalPeriods: number | null;
  remainingInterest: number | null;
  amort: string | null;
  confirmed: number | null;
}

function fromRow(r: RawAssetRow): Asset {
  const { account, name } = splitSlug(`${r.account}::${r.name}`);
  return {
    cls: r.cls as Asset['cls'],
    account: account ?? r.account,
    name: name ?? r.name,
    valueCny: r.valueCny,
    qty: r.qty ?? undefined,
    unit: r.unit ?? undefined,
    price: r.price ?? undefined,
    fx: r.fx ?? undefined,
    inMonth: r.inMonth ?? undefined,
    outMonth: r.outMonth ?? undefined,
    cost: r.cost ?? undefined,
    status: (r.status as Asset['status']) ?? undefined,
    liquidity: r.liquidity as Asset['liquidity'],
    income: r.income == null ? undefined : !!r.income,
    yield: r.yield ?? undefined,
    tags: r.tags ? (JSON.parse(r.tags) as string[]) : undefined,
    source: r.source ?? undefined,
    confirmed: r.confirmed == null ? undefined : !!r.confirmed,
  };
}
