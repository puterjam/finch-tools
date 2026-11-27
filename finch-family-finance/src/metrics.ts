import type { Asset, AssetClass, Liability, Snapshot } from './types';
import { CLASS_LABELS, CLASS_ORDER } from './types';

const r2 = (n: number) => Math.round(n * 100) / 100;

export interface ClassTotal {
  cls: AssetClass;
  label: string;
  value: number;
  pctTotal: number;
  pctNet: number;
}

export interface ConcentrationItem {
  name: string;
  value: number;
  pctNet: number;
  pctInvestable: number;
}

export interface PassiveLine {
  name: string;
  annual: number;
  note?: string;
}

export interface Metrics {
  month: string;
  asOf: string;

  totalAssets: number;
  totalLiabilities: number;
  netWorth: number;
  remainingInterest: number;

  /** 灵活资金池：liquidity === liquid 之和 */
  liquidPool: number;
  semiPool: number;
  lockedPool: number;
  /** 可投资资产 = 总资产 − 不动产 − 债权 */
  investable: number;

  byClass: ClassTotal[];
  byLiquidity: { liquid: number; semi: number; locked: number };

  debtRatio: number;
  liquidToDebt: number;

  passive: { lines: PassiveLine[]; annual: number };

  concentration: {
    top: ConcentrationItem[];
    tagged: { tag: string; value: number; pctNet: number }[];
    realtyPctNet: number;
  };

  mortgage: {
    name: string;
    principal: number;
    rate: number;
    monthly: number;
    annual: number;
    remainingPeriods: number;
    remainingYears: number;
    remainingInterest: number;
  } | null;

  coverage: {
    annualExpense: number;
    mortgageAnnual: number;
    personalAnnual: number;
    mortgageX: number | null;
    personalX: number | null;
    totalX: number | null;
    gap: number | null;
  } | null;

  safety: {
    liquidYearsOfMortgage: number | null;
    remainingYears: number | null;
    safetyMultiple: number | null;
    /** 被动收入归零时，灵活资金可撑年数 */
    zeroPassiveYears: number | null;
    scenarios: { label: string; annualGap: number; years: number | null }[];
  } | null;

  warnings: string[];
}

function sumAssets(a: Asset[], f: (x: Asset) => boolean): number {
  return a.filter(f).reduce((s, x) => s + (x.valueCny || 0), 0);
}

export function computeMetrics(snap: Snapshot): Metrics {
  const warnings: string[] = [];
  const assets = snap.assets ?? [];
  const liabs = snap.liabilities ?? [];

  const totalAssets = assets.reduce((s, x) => s + (x.valueCny || 0), 0);
  const totalLiabilities = liabs.reduce((s, x) => s + (x.principal || 0), 0);
  const netWorth = totalAssets - totalLiabilities;
  const remainingInterest = liabs.reduce((s, x) => s + (x.remainingInterest || 0), 0);

  const liquidPool = sumAssets(assets, (x) => x.liquidity === 'liquid');
  const semiPool = sumAssets(assets, (x) => x.liquidity === 'semi');
  const lockedPool = sumAssets(assets, (x) => x.liquidity === 'locked');
  const investable = totalAssets - sumAssets(assets, (x) => x.cls === 'realty' || x.cls === 'receivable');

  const byClass: ClassTotal[] = CLASS_ORDER.map((cls) => {
    const value = sumAssets(assets, (x) => x.cls === cls);
    return {
      cls,
      label: CLASS_LABELS[cls],
      value,
      pctTotal: totalAssets ? (value / totalAssets) * 100 : 0,
      pctNet: netWorth ? (value / netWorth) * 100 : 0,
    };
  }).filter((c) => c.value !== 0);

  // ---- 被动收入 ----
  const lines: PassiveLine[] = [];
  const byIncome = new Map<string, { sum: number; yield: number }>();
  for (const a of assets) {
    if (!a.income || !a.yield) continue;
    const key = `${a.cls}`;
    const cur = byIncome.get(key) ?? { sum: 0, yield: 0 };
    cur.sum += (a.valueCny || 0) * a.yield;
    cur.yield += a.yield;
    byIncome.set(key, cur);
  }
  for (const [cls, v] of byIncome) {
    lines.push({
      name: `${CLASS_LABELS[cls as AssetClass]}（按持仓收益率测算）`,
      annual: v.sum,
    });
  }
  for (const o of snap.passiveOverrides ?? []) {
    lines.push({ name: o.name, annual: o.annual, note: o.note });
  }
  const passiveAnnual = lines.reduce((s, l) => s + l.annual, 0);

  // ---- 集中度 ----
  const named = new Map<string, number>();
  for (const a of assets) {
    if (a.cls === 'realty' || a.cls === 'cash') continue;
    named.set(a.name, (named.get(a.name) ?? 0) + (a.valueCny || 0));
  }
  const top: ConcentrationItem[] = [...named.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([name, value]) => ({
      name,
      value,
      pctNet: netWorth ? (value / netWorth) * 100 : 0,
      pctInvestable: investable ? (value / investable) * 100 : 0,
    }));

  const tagMap = new Map<string, number>();
  for (const a of assets) {
    for (const t of a.tags ?? []) {
      tagMap.set(t, (tagMap.get(t) ?? 0) + (a.valueCny || 0));
    }
  }
  const tagged = [...tagMap.entries()]
    .map(([tag, value]) => ({ tag, value, pctNet: netWorth ? (value / netWorth) * 100 : 0 }))
    .sort((a, b) => b.value - a.value);

  const realtyValue = sumAssets(assets, (x) => x.cls === 'realty');

  // ---- 房贷 ----
  const mort = liabs.find((x) => x.type === 'mortgage' && (x.principal || 0) > 0);
  let mortgage: Metrics['mortgage'] = null;
  if (mort && mort.monthly && mort.monthly > 0) {
    const remainingPeriods = estimateRemainingPeriods(mort);
    mortgage = {
      name: mort.name,
      principal: mort.principal || 0,
      rate: mort.rate || 0,
      monthly: mort.monthly,
      annual: mort.monthly * 12,
      remainingPeriods,
      remainingYears: remainingPeriods / 12,
      remainingInterest: mort.remainingInterest || 0,
    };
  } else if (mort && snap.granularity !== 'aggregate') {
    warnings.push('房贷没填月供，安全线暂时算不出来');
  }

  // ---- 覆盖度与安全线 ----
  let coverage: Metrics['coverage'] = null;
  let safety: Metrics['safety'] = null;

  const cf = snap.cashflow;
  if (cf?.expenseMonthly) {
    const annualExpense = cf.expenseMonthly * 12;
    const mortgageAnnual = mortgage?.annual ?? 0;
    const personalAnnual = Math.max(0, annualExpense - mortgageAnnual);
    coverage = {
      annualExpense,
      mortgageAnnual,
      personalAnnual,
      mortgageX: mortgageAnnual ? passiveAnnual / mortgageAnnual : null,
      personalX: personalAnnual ? passiveAnnual / personalAnnual : null,
      totalX: annualExpense ? passiveAnnual / annualExpense : null,
      gap: annualExpense ? passiveAnnual - annualExpense : null,
    };
  }

  if (mortgage) {
    const liquidYears = mortgage.annual ? liquidPool / mortgage.annual : null;
    const safetyMultiple = liquidYears ? liquidYears / mortgage.remainingYears : null;
    const annualExpense = cf?.expenseMonthly ? cf.expenseMonthly * 12 : null;
    const zeroPassiveYears = annualExpense ? liquidPool / annualExpense : null;

    const scenarios: { label: string; annualGap: number; years: number | null }[] = [];
    const outflow = mortgage.annual + (cf?.expenseMonthly ? cf.expenseMonthly * 12 - mortgage.annual : 0);
    for (const [label, factor] of [
      ['被动收入正常', 1],
      ['被动收入打 7 折', 0.7],
      ['被动收入归零', 0],
    ] as const) {
      const gap = passiveAnnual * factor - (mortgage.annual + (cf?.expenseMonthly ? 0 : 0));
      const shortfall = Math.max(0, -gap);
      scenarios.push({
        label: `${label}（仅覆盖房贷）`,
        annualGap: gap,
        years: shortfall > 0 ? liquidPool / shortfall : null,
      });
    }
    safety = {
      liquidYearsOfMortgage: liquidYears,
      remainingYears: mortgage.remainingYears,
      safetyMultiple,
      zeroPassiveYears,
      scenarios,
    };
    void outflow;
  }

  // ---- 校验 ----
  if (snap.granularity === 'aggregate') {
    warnings.push('历史汇总快照：只有分类合计，无逐笔持仓，被动收入与集中度不可用');
  }
  const unconfirmed = assets.filter((a) => a.confirmed === false).length;
  if (unconfirmed) warnings.push(`${unconfirmed} 条资产记录还没人工确认`);
  if (!assets.length) warnings.push('本月没有资产记录');
  if (!liabs.length) warnings.push('本月没有负债记录');
  const realtyPctNet = netWorth ? (realtyValue / netWorth) * 100 : 0;
  if (snap.granularity !== 'aggregate') {
    for (const c of top) {
      if (c.pctNet > 25) warnings.push(`单一标的「${c.name}」占净资产 ${c.pctNet.toFixed(1)}%，超过 25% 阈值`);
    }
    if (realtyPctNet > 60) warnings.push(`不动产占净资产 ${realtyPctNet.toFixed(1)}%，集中度偏高`);
  }

  return {
    month: snap.month,
    asOf: snap.asOf,
    totalAssets,
    totalLiabilities,
    netWorth,
    remainingInterest,
    liquidPool,
    semiPool,
    lockedPool,
    investable,
    byClass,
    byLiquidity: { liquid: liquidPool, semi: semiPool, locked: lockedPool },
    debtRatio: totalAssets ? (totalLiabilities / totalAssets) * 100 : 0,
    liquidToDebt: totalLiabilities ? liquidPool / totalLiabilities : 0,
    passive: { lines, annual: passiveAnnual },
    concentration: { top, tagged, realtyPctNet },
    mortgage,
    coverage,
    safety,
    warnings,
  };
}

/** 用月供 + 利率 + 余额反推剩余期数：n = -ln(1 - P·i/M) / ln(1+i) */
export function estimateRemainingPeriods(l: Liability): number {
  if (!l.monthly || l.monthly <= 0 || !l.principal) return 0;
  if (l.totalPeriods && l.paidPeriods != null && l.totalPeriods > l.paidPeriods) {
    return l.totalPeriods - l.paidPeriods;
  }
  const i = (l.rate || 0) / 12;
  if (i <= 0) return Math.ceil(l.principal / l.monthly);
  const k = 1 - (l.principal * i) / l.monthly;
  if (k <= 0) return Infinity;
  return Math.ceil(-Math.log(k) / Math.log(1 + i));
}

export interface Delta {
  netWorth: number;
  netWorthPct: number;
  marketPnl: number;
  cashflow: number;
  /** 本月资产净申购（inMonth - outMonth 汇总） */
  netSubscription: number;
  /** 归因是否用了真实申赎数据 */
  hasFlows: boolean;
  fx: number;
  other: number;
  /** 本月产品变动清单 */
  movements: {
    name: string;
    account: string;
    kind: 'new' | 'closed' | 'in' | 'out';
    amount: number;
    valueCny: number;
  }[];
  /** 有成本价的单品浮盈，按金额绝对值排序 */
  unrealized: { name: string; valueCny: number; cost: number; pnl: number; pct: number }[];
}

/** 净值变动归因：市场损益 / 净现金流 / 汇率 / 其它 */
export function attribute(prev: Snapshot, cur: Snapshot): Delta {
  const prevNet = prev.assets.reduce((s, x) => s + x.valueCny, 0) - prev.liabilities.reduce((s, x) => s + x.principal, 0);
  const curNet = cur.assets.reduce((s, x) => s + x.valueCny, 0) - cur.liabilities.reduce((s, x) => s + x.principal, 0);
  const delta = curNet - prevNet;

  // 负债本金减少视为现金流入资产（还款本金）
  const debtDown =
    prev.liabilities.reduce((s, x) => s + x.principal, 0) - cur.liabilities.reduce((s, x) => s + x.principal, 0);
  const income = (cur.cashflow?.incomeMonthly ?? 0) + (cur.cashflow?.incomeOtherMonthly ?? 0);
  const expense = cur.cashflow?.expenseMonthly ?? 0;
  const cashflow = income - expense + debtDown;

  // 资产间搬家（赎回 A 买入 B）在单品层面会相互抵消，但必须从市场损益里剔掉
  const netSubscription = cur.assets.reduce((s, a) => s + (a.inMonth ?? 0) - (a.outMonth ?? 0), 0);
  const hasFlows = cur.assets.some((a) => (a.inMonth ?? 0) > 0 || (a.outMonth ?? 0) > 0);
  const marketPnl = delta - cashflow - netSubscription;

  const movements: Delta['movements'] = [];
  for (const a of cur.assets) {
    if (a.status === 'new') movements.push({ name: a.name, account: a.account, kind: 'new', amount: a.inMonth ?? a.valueCny, valueCny: a.valueCny });
    else if (a.status === 'closed') movements.push({ name: a.name, account: a.account, kind: 'closed', amount: a.outMonth ?? 0, valueCny: a.valueCny });
    else {
      if ((a.inMonth ?? 0) > 0) movements.push({ name: a.name, account: a.account, kind: 'in', amount: a.inMonth!, valueCny: a.valueCny });
      if ((a.outMonth ?? 0) > 0) movements.push({ name: a.name, account: a.account, kind: 'out', amount: a.outMonth!, valueCny: a.valueCny });
    }
  }

  const unrealized = cur.assets
    .filter((a) => a.cost && a.cost > 0)
    .map((a) => ({
      name: a.name,
      valueCny: a.valueCny,
      cost: a.cost!,
      pnl: a.valueCny - a.cost!,
      pct: ((a.valueCny - a.cost!) / a.cost!) * 100,
    }))
    .sort((x, y) => Math.abs(y.pnl) - Math.abs(x.pnl));

  return {
    netWorth: delta,
    netWorthPct: prevNet ? (delta / prevNet) * 100 : 0,
    marketPnl,
    cashflow,
    netSubscription,
    hasFlows,
    fx: 0,
    other: 0,
    movements,
    unrealized,
  };
}

/** 手写千分位：Electron 内置 Intl 可能不带完整 ICU，toLocaleString 的分组不可靠 */
function group(intStr: string): string {
  return intStr.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function fix(n: number, dec: number): string {
  const s = Math.abs(n).toFixed(dec);
  const dot = s.indexOf('.');
  return dot < 0 ? group(s) : `${group(s.slice(0, dot))}.${s.slice(dot + 1)}`;
}

export const fmt = {
  /** 以万为单位：带千分位与货币单位，如 ￥1,234.5 万 */
  wan(n: number): string {
    return `${n < 0 ? '-' : ''}￥${fix(n / 10000, 1)} 万`;
  },
  /** 元为单位：带 ¥ 前缀与千分位 */
  yuan(n: number): string {
    return `${n < 0 ? '-¥' : '¥'}${fix(n, 2)}`;
  },
  /** 带符号的万，用于环比 / 区间变动 */
  swan(n: number): string {
    return n >= 0 ? `+${fmt.wan(n)}` : fmt.wan(n);
  },
  /** 带符号的元 */
  syuan(n: number): string {
    return n >= 0 ? `+${fmt.yuan(n)}` : fmt.yuan(n);
  },
  pct(n: number | null | undefined): string {
    if (n == null || !isFinite(n)) return '—';
    return `${n.toFixed(1)}%`;
  },
  /** 原币金额：千分位 + 两位小数，不带货币符号（符号由币种另给） */
  amount(n: number): string {
    return `${n < 0 ? '-' : ''}${fix(n, 2)}`;
  },
  /** 汇率：最多 6 位小数，去掉末尾的 0（0.8498 / 6.662 / 0.849834） */
  rate(n: number | null | undefined): string {
    if (n == null || !isFinite(n)) return '—';
    const s = n.toFixed(6).replace(/0+$/, '').replace(/\.$/, '');
    return s;
  },
  x(n: number | null | undefined): string {
    if (n == null || !isFinite(n)) return '—';
    return `${n.toFixed(2)}x`;
  },
  years(n: number | null | undefined): string {
    if (n == null || !isFinite(n)) return '∞';
    return `${n.toFixed(1)} 年`;
  },
};

export { r2 };
