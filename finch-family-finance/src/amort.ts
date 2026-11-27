import type { Liability } from './types';

/** 还款方式。等额本息是默认，也是绝大多数房贷的形态。 */
export type AmortKind = 'annuity' | 'linear' | 'interest-only';

/** 库里 rate 存的是年利率小数（0.035 = 3.5%），换算成月利率。 */
export function monthlyRate(annual?: number): number {
  return (annual ?? 0) / 12;
}

/** 等额本息月供：P·i·(1+i)^n / ((1+i)^n − 1)。i=0 时退化成均分本金。 */
export function annuityPayment(principal: number, i: number, n: number): number {
  if (n <= 0) return principal;
  if (i === 0) return principal / n;
  const f = Math.pow(1 + i, n);
  return (principal * i * f) / (f - 1);
}

/** 等额本息已还 k 期后的剩余本金：P·(1+i)^k − m·((1+i)^k − 1)/i。 */
export function annuityBalance(principal: number, i: number, k: number, payment: number): number {
  if (k <= 0) return principal;
  if (i === 0) return principal - payment * k;
  const f = Math.pow(1 + i, k);
  return principal * f - payment * ((f - 1) / i);
}

/** 带期数、利率或月供的负债才能推算——纯信用贷、信用卡账单没有期数，推不了。 */
export function isProjectable(l: Liability): boolean {
  return !!l.totalPeriods && l.paidPeriods != null && !!(l.rate || l.monthly);
}

/** 剩余期数：总期数 − 已还期数，下限 0。 */
export function remainingPeriods(l: Liability): number | undefined {
  if (!l.totalPeriods || l.paidPeriods == null) return undefined;
  return Math.max(0, l.totalPeriods - l.paidPeriods);
}

/** 剩余利息：等额本息下 = 月供 × 剩余期数 − 剩余本金；推不出来就返回原值。 */
export function remainingInterest(l: Liability): number | undefined {
  const left = remainingPeriods(l);
  if (left == null || left === 0) return 0;
  const i = monthlyRate(l.rate);
  const pay = l.monthly ?? (l.rate ? annuityPayment(l.principal, i, left) : l.principal / left);
  if (l.amort === 'interest-only') return pay * left;
  const est = pay * left - l.principal;
  return est > 0 ? est : l.remainingInterest;
}

/** YYYY-MM 相减：2026-11 → 2026-12 是 1。 */
export function monthDiff(from: string, to: string): number {
  const a = Number(from.slice(0, 4)) * 12 + Number(from.slice(5, 7));
  const b = Number(to.slice(0, 4)) * 12 + Number(to.slice(5, 7));
  return b - a;
}

/**
 * 保存新月份时把上期分期负债自动滚到本月。用户输入永远优先，只在它缺位时补：
 *  • 本月完全没提这笔分期负债 → 按上期参数滚 delta 期后补上（下个月不用重填房贷）；
 *  • 给了余额但没给期数 → 余额用用户的，期数自动补；
 *  • 余额也没给 → 全按还款计划推算。
 */
export function rollForward(
  prev: Liability[] | undefined,
  next: Liability[],
  delta: number,
): { liabilities: Liability[]; notes: string[] } {
  const notes: string[] = [];
  if (!prev?.length || delta <= 0) return { liabilities: next, notes };
  const out = [...next];
  const byName = new Map(out.map((l) => [l.name, l]));
  for (const p of prev) {
    if (!isProjectable(p)) continue;
    const rolled = advanceLiability(p, delta);
    const cur = byName.get(p.name);
    if (!cur) {
      out.push(rolled);
      notes.push(
        `${p.name}：本月未提及，自动滚 ${delta} 期 → 本金 ${rolled.principal.toFixed(2)}，已还 ${rolled.paidPeriods}/${rolled.totalPeriods} 期`,
      );
      continue;
    }
    if (cur.principal == null) {
      Object.assign(cur, rolled);
      notes.push(
        `${p.name}：本金未填，按还款计划推算为 ${rolled.principal.toFixed(2)}，已还 ${rolled.paidPeriods}/${rolled.totalPeriods} 期`,
      );
    } else if (cur.paidPeriods == null && rolled.paidPeriods != null) {
      cur.paidPeriods = rolled.paidPeriods;
      notes.push(`${p.name}：期数未填，自动补为已还 ${rolled.paidPeriods}/${rolled.totalPeriods} 期`);
    }
    if (cur.remainingInterest == null && rolled.remainingInterest != null) {
      cur.remainingInterest = rolled.remainingInterest;
    }
  }
  return { liabilities: out, notes };
}

/** 把一笔负债往后推 delta 个月：余额按还款方式滚动，已还期数 +delta（不超过总期数）。
 *  下个月盘点时不用再手填房贷余额，就是靠这个。 */
export function advanceLiability(prev: Liability, delta: number): Liability {
  if (delta <= 0 || !isProjectable(prev)) return prev;
  const left = remainingPeriods(prev) ?? 0;
  const k = Math.min(delta, left);
  if (k === 0) return { ...prev, principal: 0, paidPeriods: prev.totalPeriods, remainingInterest: 0 };

  const i = monthlyRate(prev.rate);
  const pay = prev.monthly ?? (prev.rate ? annuityPayment(prev.principal, i, left) : prev.principal / left);
  let balance: number;
  if (prev.amort === 'interest-only') {
    balance = prev.principal;
  } else if (prev.amort === 'linear') {
    balance = prev.principal - (prev.principal / left) * k;
  } else {
    balance = annuityBalance(prev.principal, i, k, pay);
  }
  balance = Math.max(0, balance);

  const paid = (prev.paidPeriods ?? 0) + k;
  const next: Liability = {
    ...prev,
    principal: Math.round(balance * 100) / 100,
    paidPeriods: paid,
    monthly: Math.round(pay * 100) / 100,
  };
  const leftNow = Math.max(0, (prev.totalPeriods ?? 0) - paid);
  next.remainingInterest =
    prev.amort === 'interest-only' ? pay * leftNow : Math.max(0, Math.round((pay * leftNow - balance) * 100) / 100);
  return next;
}
