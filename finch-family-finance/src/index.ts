import * as fs from 'node:fs';
import * as path from 'node:path';
import type * as finch from 'finch';
import { Store } from './store';
import { syncAll, syncClose, guessCode } from './sync';
import type { Db } from './db';
import { attribute, computeMetrics, fmt } from './metrics';
import { monthDiff, rollForward } from './amort';
import { renderBody, renderOnboarding, renderReport, CSS, PANEL_CSS } from './render';
import { ICON_PACK, ICONS, iconRef } from './icons';
import { renderMarket, renderMonth, renderOverview, renderTrack } from './tabs';
import type { Snapshot } from './types';

/** 数据存在小程序私有目录，用户不用选路径。 */
function resolveDir(ctx: finch.MiniToolContext): string {
  return ctx.storagePath;
}

/** HTML 报表仍然输出到用户可读目录，方便直接打开 / 归档。
 *  配置目录建不出来时（换机器、默认值指向别人家目录）退回小程序私有目录，不让工具直接报错。 */
function reportsDir(ctx: finch.MiniToolContext): string {
  const raw = (ctx.settings as unknown as Record<string, unknown> | undefined)?.exportDir;
  const dir = typeof raw === 'string' && raw.trim() ? raw.trim() : '';
  if (dir) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      return dir;
    } catch (e) {
      ctx.logger?.warn?.(`报表目录不可用，改用私有目录：${dir}`, e);
    }
  }
  const fallback = path.join(ctx.storagePath, 'reports');
  fs.mkdirSync(fallback, { recursive: true });
  return fallback;
}

function text(s: string) {
  return { content: [{ type: 'text' as const, text: s }] };
}

function err(s: string) {
  return { content: [{ type: 'text' as const, text: s }], isError: true };
}

function summarize(m: ReturnType<typeof computeMetrics>): string {
  const lines: string[] = [];
  lines.push(`【${m.month}】盘点日 ${m.asOf}`);
  lines.push(`总资产 ${fmt.wan(m.totalAssets)}｜负债 ${fmt.wan(m.totalLiabilities)}｜净资产 ${fmt.wan(m.netWorth)}`);
  lines.push(`负债率 ${fmt.pct(m.debtRatio)}｜灵活资金池 ${fmt.wan(m.liquidPool)}（占净资产 ${fmt.pct((m.liquidPool / m.netWorth) * 100)}）`);
  lines.push('');
  lines.push('资产结构：');
  for (const c of m.byClass) lines.push(`  ${c.label} ${fmt.wan(c.value)}（${fmt.pct(c.pctTotal)}）`);
  lines.push('');
  lines.push(`被动收入合计 ${fmt.wan(m.passive.annual)}/年：`);
  for (const l of m.passive.lines) lines.push(`  ${l.name} ${fmt.wan(l.annual)}${l.note ? `（${l.note}）` : ''}`);
  if (m.coverage) {
    lines.push('');
    lines.push(`覆盖度：仅房贷 ${fmt.x(m.coverage.mortgageX)}｜个人日常 ${fmt.x(m.coverage.personalX)}｜含房贷合计 ${fmt.x(m.coverage.totalX)}`);
  }
  if (m.safety) {
    lines.push('');
    lines.push(
      `房贷安全线：灵活资金可覆盖 ${fmt.years(m.safety.liquidYearsOfMortgage)}，剩余 ${fmt.years(m.safety.remainingYears)}，安全倍数 ${fmt.x(m.safety.safetyMultiple)}`,
    );
    for (const s of m.safety.scenarios) {
      lines.push(`  ${s.label}：缺口 ${fmt.swan(s.annualGap)}，可撑 ${s.years == null ? '不需动用' : fmt.years(s.years)}`);
    }
  }
  lines.push('');
  lines.push('集中度 TOP：');
  for (const t of m.concentration.top.slice(0, 5)) lines.push(`  ${t.name} ${fmt.wan(t.value)}（净资产 ${fmt.pct(t.pctNet)}／可投资 ${fmt.pct(t.pctInvestable)}）`);
  if (m.concentration.tagged.length) {
    lines.push(`标签敞口：${m.concentration.tagged.map((t) => `${t.tag} ${fmt.pct(t.pctNet)}`).join('｜')}`);
  }
  if (m.warnings.length) {
    lines.push('');
    lines.push('⚠ ' + m.warnings.join('；'));
  }
  return lines.join('\n');
}

function buildSeries(store: Store, upto: string) {
  return store
    .readAll()
    .filter((s) => s.month <= upto)
    .map((s) => ({
      month: s.month,
      net: s.assets.reduce((a, x) => a + x.valueCny, 0) - s.liabilities.reduce((a, x) => a + x.principal, 0),
    }));
}

function registerSnapshotTool(ctx: finch.MiniToolContext, hub: PanelHub) {
  ctx.subscriptions.push(
    ctx.tools.register({
      name: 'family_finance_snapshot',
      title: '家庭财务快照',
      description: `家庭月度资产盘点的读写与指标计算。所有金额一律填折算后的人民币 valueCny。
action:
  list     — 列出已有快照月份
  get      — 读取某月快照原文（需要 month）
  metrics  — 输出某月的派生指标：净资产、灵活资金池、被动收入覆盖度、房贷安全线、集中度（需要 month）
  save     — 写入或覆盖某月快照（需要 month、asOf、assets；可选 liabilities、cashflow、passiveOverrides、note、sources）
  patch    — 只替换某月快照里的部分资产（需要 month、assets，按 name 匹配覆盖）；未传的 liabilities / passiveOverrides / cashflow / note 沿用原值，不会被清空
  remove   — 删除某月快照（移入 .trash，需要 month）
  compare  — 对比两个月并做净值变动归因（需要 month、prev）
  validate — 校验一份草稿数据但不落库（参数同 save）
liquidity 口径：liquid=现金/理财/开放式基金，semi=有封闭期的理财，locked=股票、保险、房产。
被动收入：能给年化收益率的资产填 income=true 与 yield；租金、已知分红等固定金额放 passiveOverrides。
产品月度变化：本月发生申购/赎回的资产必须填 inMonth / outMonth，否则归因会把资金搬家当成市场损益；新建仓加 status=new，清仓保留一条并置 valueCny=0 + status=closed + outMonth；能给成本价的填 cost。
现金类按原币记：unit=币种（HKD/USD/USDT…）、qty=原币金额、price=1、fx=这次折算用的汇率，valueCny 填折算后的人民币——valueCny 以你录入时的结果为准，绝不要用今天的 fx_rates 反推覆盖；只知道人民币金额就只填 valueCny，不传 unit/qty/fx。
缺数据就留空并在 note 里说明，不要编造数字。`,
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['list', 'get', 'metrics', 'save', 'patch', 'remove', 'compare', 'validate'] },
          month: { type: 'string', description: 'YYYY-MM' },
          prev: { type: 'string', description: 'compare 用的上月 YYYY-MM' },
          asOf: { type: 'string', description: 'YYYY-MM-DD 实际盘点日' },
          assets: {
            type: 'array',
            description: '资产条目数组',
            items: {
              type: 'object',
              properties: {
                cls: { type: 'string', enum: ['realty', 'equity', 'fixedincome', 'fund', 'insurance', 'cash', 'receivable'] },
                account: { type: 'string' },
                name: { type: 'string' },
                valueCny: { type: 'number', description: '折算人民币市值' },
                liquidity: { type: 'string', enum: ['liquid', 'semi', 'locked'] },
                qty: { type: 'number', description: '数量（股数/份数）；现金类填原币金额' },
                unit: { type: 'string', description: '币种 CNY / HKD / USD / USDT…；现金类填原币种' },
                code: { type: 'string', description: '行情代码，腾讯格式：hk00700 / usNIO / sh600519。股票务必填，否则同步股价只能靠名字猜（很脆）' },
                price: { type: 'number', description: '单价（外币）；现金类固定填 1' },
                fx: { type: 'number', description: '录入时实际使用的汇率（1 单位原币折多少人民币）。现金类建议一起填：只用于展示和对账，valueCny 仍以你填的为准，不会被它的汇率反推重算' },
                inMonth: { type: 'number', description: '本月申购/转入金额，没发生就不填' },
                outMonth: { type: 'number', description: '本月赎回/转出金额，没发生就不填' },
                cost: { type: 'number', description: '持仓成本，填了才能算浮盈' },
                status: { type: 'string', enum: ['new', 'closed'], description: 'new=本月新增建仓，closed=本月清仓' },
                income: { type: 'boolean' },
                yield: { type: 'number', description: '年化收益率小数，如 0.032' },
                tags: { type: 'array', items: { type: 'string' } },
                source: { type: 'string' },
                confirmed: { type: 'boolean' },
              },
              required: ['cls', 'name', 'valueCny', 'liquidity'],
            },
          },
          liabilities: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string' },
                type: { type: 'string', enum: ['mortgage', 'carloan', 'credit', 'other'] },
                principal: { type: 'number' },
                original: { type: 'number', description: '原始贷款额（放款本金），用来算已还本金；不传就不显示这列' },
                rate: { type: 'number' },
                monthly: { type: 'number' },
                paidPeriods: { type: 'number' },
                totalPeriods: { type: 'number', description: '总期数（全期，如房贷 360），不是剩余期数' },
                amort: { type: 'string', enum: ['annuity', 'linear', 'interest-only'], description: '还款方式，缺省等额本息' },
                remainingInterest: { type: 'number' },
              },
              // principal 可以不填：上期有期数参数的分期负债会按还款计划自动推算。
              required: ['name', 'type'],
            },
          },
          cashflow: {
            type: 'object',
            properties: {
              incomeMonthly: { type: 'number' },
              incomeOtherMonthly: { type: 'number' },
              expenseMonthly: { type: 'number' },
              note: { type: 'string' },
              breakdown: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    category: { type: 'string' },
                    amount: { type: 'number' },
                    nature: { type: 'string', enum: ['consumption', 'asset_transfer', 'debt_repay'] },
                    note: { type: 'string' },
                  },
                  required: ['category', 'amount', 'nature'],
                },
              },
            },
          },
          passiveOverrides: {
            type: 'array',
            items: {
              type: 'object',
              properties: { name: { type: 'string' }, annual: { type: 'number' }, note: { type: 'string' } },
              required: ['name', 'annual'],
            },
          },
          note: { type: 'string' },
          sources: { type: 'array', items: { type: 'string' } },
        },
        required: ['action'],
      },
      risk: 'medium',
      async execute(input: Record<string, any>) {
        const store = new Store(resolveDir(ctx));
        const action = String(input.action);
        try {
          if (action === 'list') {
            const months = store.list();
            return text(months.length ? `已有快照：${months.join('、')}` : '还没有任何快照。');
          }
          const month = String(input.month ?? '');
          if (!month) return err('需要 month 参数（YYYY-MM）');

          if (action === 'get') {
            return text(JSON.stringify(store.read(month), null, 2));
          }
          if (action === 'remove') {
            const dest = store.remove(month);
            hub.notify(month);
            return text(`已移除 ${month}，备份在 ${dest}`);
          }
          if (action === 'metrics') {
            const snap = store.read(month);
            return text(summarize(computeMetrics(snap)));
          }
          if (action === 'compare') {
            const prev = store.read(String(input.prev ?? ''));
            const cur = store.read(month);
            const d = attribute(prev, cur);
            const m = computeMetrics(cur);
            const lines = [
              `${prev.month} → ${cur.month}`,
              `净资产变动 ${fmt.syuan(d.netWorth)}（${fmt.pct(d.netWorthPct)}）`,
              `  其中 市场损益 ${fmt.yuan(d.marketPnl)}（已剔除净申购 ${fmt.yuan(d.netSubscription)}）`,
              `  其中 现金流与还本 ${fmt.yuan(d.cashflow)}`,
            ];
            if (!d.hasFlows) {
              lines.push('  ⚠ 本月没填申购/赎回，市场损益里可能混有资产搬家');
            }
            if (d.movements.length) {
              lines.push('', '本月产品变动：');
              const KIND: Record<string, string> = { new: '新增', closed: '清仓', in: '申购', out: '赎回' };
              for (const mv of d.movements) {
                lines.push(`  ${KIND[mv.kind]} ${mv.name}（${mv.account}）${fmt.wan(mv.amount)} → 现值 ${fmt.wan(mv.valueCny)}`);
              }
            }
            if (d.unrealized.length) {
              lines.push('', '单品浮盈（有成本价）：');
              for (const u of d.unrealized.slice(0, 10)) {
                lines.push(`  ${u.name} ${fmt.swan(u.pnl)}（${u.pct >= 0 ? '+' : ''}${u.pct.toFixed(1)}%）`);
              }
            }
            lines.push('', summarize(m));
            return text(lines.join('\n'));
          }

          const draft = {
            month,
            asOf: String(input.asOf ?? `${month}-01`),
            assets: input.assets ?? [],
            liabilities: input.liabilities ?? [],
            cashflow: input.cashflow,
            passiveOverrides: input.passiveOverrides,
            note: input.note,
            sources: input.sources,
          } as Snapshot;

          if (action === 'validate') {
            return text('校验通过，未写入。\n\n' + summarize(computeMetrics(draft)));
          }
          if (action === 'save' || action === 'patch') {
            if (!Array.isArray(input.assets) || input.assets.length === 0) {
              return err('save / patch 需要至少一条 assets');
            }
            let final = draft;
            if (action === 'patch' && store.exists(month)) {
              const old = store.read(month);
              const byName = new Map((input.assets as Snapshot['assets']).map((a) => [a.name, a]));
              const merged = old.assets.map((a) => byName.get(a.name) ?? a);
              const known = new Set(old.assets.map((a) => a.name));
              for (const a of input.assets as Snapshot['assets']) {
                if (!known.has(a.name)) merged.push(a);
              }
              final = {
                ...old,
                ...draft,
                assets: merged,
                // patch 只改传进来的字段，没传的沿用原值。以前 liabilities /
                // passiveOverrides / cashflow 会被 draft 里的空值盖掉：
                // 只改一条资产就能把被动收入覆盖和现金流清空。
                liabilities: Array.isArray(input.liabilities) ? draft.liabilities : old.liabilities,
                passiveOverrides: input.passiveOverrides ?? old.passiveOverrides,
                cashflow: input.cashflow ?? old.cashflow,
                // patch 只改传入的部分，没传 note / sources 就沿用原来的
                note: input.note ?? old.note,
                sources: input.sources ?? old.sources,
              };
            }
            // 分期负债自动滚期：本月没重填的那几笔，按上期参数推到本月。
            // 下个月只报资产不用重报房贷，期数会自动从 108 变 109。
            let rollNotes: string[] = [];
            const prior = store.list().filter((m) => m < final.month);
            if (prior.length) {
              const lastMonth = prior[prior.length - 1];
              const rolled = rollForward(
                store.read(lastMonth).liabilities,
                final.liabilities,
                monthDiff(lastMonth, final.month),
              );
              final = { ...final, liabilities: rolled.liabilities };
              rollNotes = rolled.notes;
            }
            // 推算不回来就直接报错，不能让缺 principal 的负债静默变成 NaN。
            const noPrincipal = final.liabilities.filter((l) => l.principal == null).map((l) => l.name);
            if (noPrincipal.length) {
              return err(`负债缺 principal，且上期没有可推算的期数参数：${noPrincipal.join('、')}`);
            }
            const file = store.write(final);
            hub.notify(final.month);
            return text(
              `已写入 ${file}\n\n` +
                summarize(computeMetrics(final)) +
                (rollNotes.length ? '\n\n期数自动推算：\n' + rollNotes.map((n) => `· ${n}`).join('\n') : ''),
            );
          }
          return err(`未知 action：${action}`);
        } catch (e) {
          return err((e as Error).message);
        }
      },
    }),
  );
}

function registerReportTool(ctx: finch.MiniToolContext) {
  ctx.subscriptions.push(
    ctx.tools.register({
      name: 'family_finance_report',
      title: '家庭财务报表',
      description: `生成家庭财务 HTML 报表并在 Finch 内置浏览器中打开。
action:
  html  — 生成某月报表文件并打开（需要 month）
  path  — 返回某月已生成的报表路径，不重新生成
报表包含：净资产趋势、资产结构、流动性分层、被动收入、覆盖度、房贷安全线、集中度、收支。`,
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['html', 'path'] },
          month: { type: 'string', description: 'YYYY-MM' },
        },
        required: ['action'],
      },
      risk: 'low',
      async execute(input: Record<string, any>) {
        const store = new Store(resolveDir(ctx));
        const month = String(input.month ?? '');
        try {
          const file = path.join(reportsDir(ctx), `家庭财务-${month}.html`);
          if (input.action === 'path') {
            return fs.existsSync(file) ? text(file) : err(`${month} 的报表还没生成`);
          }
          const snap = store.read(month);
          const html = renderReport(computeMetrics(snap), snap, buildSeries(store, month));
          store.ensureDirs();
          fs.writeFileSync(file, html);
          try {
            await ctx.ui.openFilePreview(file);
            return text(`报表已生成并在预览中打开：${file}`);
          } catch {
            return text(`报表已生成（自动打开失败，请手动打开）：${file}`);
          }
        } catch (e) {
          return err((e as Error).message);
        }
      },
    }),
  );
}

/** 行情同步：只在用户明确要求时跑 */
/** 同步用的代码：优先用资产上显式填的 code，没有才按名字猜（guessCode 兜底）。
 *  返回 codes（去重）与 skipped（既没 code 也猜不出来的资产名），
 *  这样调用方能明确区分「没有代码所以没抓」和「抓了但接口没返回」。 */
function codesForSync(db: Db): { codes: string[]; skipped: string[] } {
  const codes: string[] = [];
  const skipped: string[] = [];
  for (const a of db.assetIndex()) {
    if (a.cls !== 'equity') continue;
    const c = (a.code ?? '').trim() || guessCode(a.name);
    if (c) {
      if (!codes.includes(c)) codes.push(c);
    } else {
      skipped.push(a.name);
    }
  }
  return { codes, skipped };
}

/** 股价同步结果的一句话描述：区分 0 个代码 / 请求了但没返回 / 抓到 N 条 */
function describePrices(requested: number, got: number, skipped: string[]): string {
  const skip = skipped.length ? `；${skipped.length} 条股票资产没有行情代码（${skipped.slice(0, 3).join('、')}${skipped.length > 3 ? ' 等' : ''}），已跳过` : '';
  if (!requested) return `股价：没有可同步的代码，这次只同步了汇率${skip}`;
  if (!got) return `股价：请求了 ${requested} 个代码，接口一条都没返回（检查网络或代码格式）${skip}`;
  return `股价：抓到 ${got} 条（请求 ${requested} 个）${skip}`;
}

function registerSyncTool(ctx: finch.MiniToolContext, hub: PanelHub) {
  ctx.subscriptions.push(
    ctx.tools.register({
      name: 'family_finance_sync',
      title: '同步行情',
      description: '同步外部行情到数据库。action: fx=只拉汇率；prices=拉汇率+当下股价；close=拉指定日期的历史收盘价（补录某个月用）；list=看当前库里的汇率与股价。股价代码用腾讯格式（hk00700 / usNIO），不传则自动从股票类资产名里推。汇价影响所有外币资产折算，股价影响持仓估值。',
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['fx', 'prices', 'close', 'list'] },
          codes: { type: 'array', items: { type: 'string' }, description: '腾讯格式行情代码，如 hk00700、usNIO' },
          date: {
            type: 'string',
            description: 'action=close 必填：YYYY-MM-DD，取该日或之前最近一个交易日的收盘价（一般传那个月的 asOf）',
          },
          dividends: {
            type: 'array',
            items: {
              type: 'object',
              properties: { symbol: { type: 'string' }, dps: { type: 'number' }, currency: { type: 'string' }, note: { type: 'string' } },
              required: ['symbol', 'dps'],
            },
            description: '每股年分红，手动更新用',
          },
        },
        required: ['action'],
      },
      risk: 'low',
      async execute(input: Record<string, any>) {
        const store = new Store(resolveDir(ctx));
        const db = store.db;
        const action = String(input.action ?? '');

        if (Array.isArray(input.dividends)) {
          for (const d of input.dividends) {
            db.saveDividend(String(d.symbol), Number(d.dps), String(d.currency ?? 'HKD'), String(d.note ?? ''));
          }
        }

        if (action === 'list') {
          const lines: string[] = [];
          lines.push('汇率：');
          for (const f of db.listFx()) lines.push(`  ${f.pair} ${f.rate}  ${f.date}  (${f.source})`);
          lines.push('股价：');
          for (const p of db.listPrices()) lines.push(`  ${p.symbol} ${p.name} ${p.price} ${p.currency}  ${p.date}  (${p.source})`);
          lines.push('每股分红：');
          for (const d of db.listDividends()) lines.push(`  ${d.symbol} ${d.dps} ${d.currency}${d.note ? `  (${d.note})` : ''}`);
          if (!lines.length) return text('行情表是空的，先跑一次 sync。');
          return text(lines.join('\n'));
        }

        // 历史收盘价：补录某个月时拿真实月末价，不用今天的价回头算。
        if (action === 'close') {
          const date = String(input.date ?? '');
          if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return err('action=close 需要 date（YYYY-MM-DD），一般传那个月的 asOf 或月末');
          const manual = Array.isArray(input.codes) ? input.codes.map(String).filter(Boolean) : [];
          const planned = manual.length ? { codes: manual, skipped: [] as string[] } : codesForSync(db);
          const codes = manual.length ? manual : planned.codes;
          if (!codes.length) return err('没有可取收盘价的代码：传 codes，或先给股票资产补上 code');
          const r = await syncClose(db, codes, date);
          if (r.closes.length) hub.notify('');
          const lines = [`${date} 收盘价：`];
          for (const c of r.closes) lines.push(`  ${c.symbol} ${c.name} ${c.close} ${c.currency}  交易日 ${c.date}  (${c.source})`);
          lines.push(`共 ${r.closes.length} 条（请求 ${codes.length} 个）`);
          if (r.errors.length) lines.push(`⚠ ${r.errors.join('；')}`);
          return text(lines.join('\n'));
        }

        try {
          const manual = Array.isArray(input.codes) ? input.codes.map(String).filter(Boolean) : [];
          const planned = manual.length ? { codes: manual, skipped: [] as string[] } : codesForSync(db);
          const codes = manual.length ? manual : planned.codes;
          const r = action === 'fx' ? { ...(await syncAll(db, [])), prices: [] } : await syncAll(db, codes, []);
          if (r.fx.length || r.prices.length) hub.notify('');
          const lines = [`同步完成 ${r.date}`];
          lines.push(`汇率：${r.fx.length} 条`);
          for (const f of r.fx) lines.push(`  ${f.pair} = ${f.rate}`);
          if (action !== 'fx') lines.push(describePrices(codes.length, r.prices.length, planned.skipped));
          for (const p of r.prices) lines.push(`  ${p.symbol} ${p.name} ${p.price} ${p.currency}`);
          if (r.errors.length) lines.push(`⚠ ${r.errors.join('；')}`);
          return text(lines.join('\n'));
        } catch (e) {
          return err((e as Error).message);
        }
      },
    }),
  );
}

/** 行情最后同步时间：汇率与股价里最新的那个日期 */
function lastMarketSync(db: Db): string {
  const dates = [...db.listFx().map((f) => f.date), ...db.listPrices().map((p) => p.date)].filter(Boolean).sort();
  return dates[dates.length - 1] ?? '';
}

/** 活着的 panel 实例 + 数据变更广播。
 *  工具改完数据就 notify 一次，可见的实例立刻收到；不可见的先记一笔，
 *  等 onDidChangeVisibility 变可见时补一次，省掉白渲染。
 *  postMessage 在导航/切换期间可能临时失败——失败只吞掉，句柄只在 onDidDispose 里移除。 */
function createPanelHub(ctx: finch.MiniToolContext) {
  const live = new Set<finch.AppPanel>();
  const stale = new WeakSet<finch.AppPanel>();

  const push = (panel: finch.AppPanel, month: string) => {
    void panel.postMessage({ type: 'data-changed', month, at: new Date().toISOString() }).catch(() => {
      // 这一条丢了不要紧：下次 notify 或用户切回来时还会再推，不摘句柄
    });
  };

  return {
    attach(panel: finch.AppPanel): void {
      live.add(panel);
      ctx.subscriptions.push(panel.onDidDispose(() => live.delete(panel)));
      ctx.subscriptions.push(
        panel.onDidChangeVisibility((visible: boolean) => {
          if (!visible || !stale.has(panel)) return;
          stale.delete(panel);
          push(panel, '');
        }),
      );
    },
    /** 数据被工具改过（save / patch / remove / 同步行情） */
    notify(month: string): void {
      for (const panel of live) {
        if (!panel.visible) {
          stale.add(panel);
          continue;
        }
        push(panel, month);
      }
    },
  };
}

type PanelHub = ReturnType<typeof createPanelHub>;

function registerPanel(ctx: finch.MiniToolContext, hub: PanelHub) {
  // 隐私遮罩：每个面板实例独立，默认闭眼（不展示具体数值），避免误操作泄露。
  // 图标用本小程序自己注册的 ext:family-finance/eye(-off)，内置 lucide 集合里没有 eye。
  const maskedByPanel = new WeakMap<finch.AppPanel, boolean>();
  const isMasked = (panel: finch.AppPanel) => maskedByPanel.get(panel) ?? true;

  const send = async (panel: finch.AppPanel, month?: string, tab = 'overview', slug?: string) => {
    const store = new Store(resolveDir(ctx));
    const months = store.list();
    if (!months.length) {
      // 空库首屏：给四张能直接用的引导卡片（点击由面板侧写进对话框），
      // 不再只丢一句「先去对话里录入」，同时标记 empty 让面板收起月份选择器、禁用同步。
      await panel.postMessage({
        type: 'data',
        months: [],
        month: '',
        tab,
        slug,
        lastSync: '',
        empty: true,
        masked: isMasked(panel),
        css: PANEL_CSS,
        bodyHtml: renderOnboarding(),
      });
      return;
    }
    const pick = month && months.includes(month) ? month : months[months.length - 1];
    const snap = store.read(pick);
    const m = computeMetrics(snap);
    const netSeries = store.db.monthlyTotals().map((r) => ({ month: r.month, value: r.total - r.liability }));
    const lastSync = lastMarketSync(store.db);

    let bodyHtml: string;
    if (tab === 'month') bodyHtml = renderMonth(store.db, snap);
    else if (tab === 'track') bodyHtml = renderTrack(store.db, pick, slug);
    else if (tab === 'market') bodyHtml = renderMarket(store.db, lastSync);
    else bodyHtml = renderOverview(m, snap, netSeries, store.db);

    await panel.postMessage({
      type: 'data',
      months,
      month: pick,
      tab,
      slug,
      lastSync,
      masked: isMasked(panel),
      css: PANEL_CSS,
      bodyHtml,
    });
  };

  ctx.subscriptions.push(
    ctx.ui.onDidOpenPanel((panel) => {
      hub.attach(panel);
      ctx.subscriptions.push(
        panel.onDidReceiveMessage(async (raw: unknown) => {
          const msg = (raw ?? {}) as { type?: string; itemId?: string; month?: string; tab?: string; slug?: string };
          if (msg.itemId === 'privacy' || msg.type === 'privacy') {
            const next = !isMasked(panel);
            maskedByPanel.set(panel, next);
            await panel.updateToolbarItem('privacy', {
              icon: next ? iconRef('eye-off') : iconRef('eye'),
              tooltip: next ? '当前已隐藏数值，点击显示' : '当前显示数值，点击隐藏',
            });
            await send(panel, msg.month, msg.tab ?? 'overview', msg.slug);
            return;
          }
          if (msg.type === 'sync') {
            const store = new Store(resolveDir(ctx));
            try {
              const { codes, skipped } = codesForSync(store.db);
              const r = await syncAll(store.db, codes, []);
              await send(panel, msg.month, 'market', msg.slug);
              const bad = r.errors.length ? `；${r.errors.length} 项失败` : '';
              await ctx.ui.showToast({
                title: `行情已同步 ${r.date}`,
                description: `汇率 ${r.fx.length} 条，${describePrices(codes.length, r.prices.length, skipped)}${bad}`,
              });
            } catch (e) {
              await ctx.ui.showToast({ title: '同步失败', description: (e as Error).message });
            }
            return;
          }
          if (msg.type === 'ready' || msg.type === 'refresh') {
            await send(panel, msg.month, msg.tab ?? 'overview', msg.slug);
          }
          if (msg.itemId === 'export' || msg.type === 'export') {
            const store = new Store(resolveDir(ctx));
            const months = store.list();
            if (!months.length) return;
            const pick = msg.month && months.includes(msg.month) ? msg.month : months[months.length - 1];
            const snap = store.read(pick);
            const file = path.join(reportsDir(ctx), `家庭财务-${pick}.html`);
            fs.writeFileSync(file, renderReport(computeMetrics(snap), snap, buildSeries(store, pick)));
            // ctx.browser.open 只收 http/https，file:// 会直接报错。本地 HTML 走
            // Finch 原生文件预览（htmlPreview:'browser' 默认就是浏览器渲染），不需要另起本地服务。
            try {
              await ctx.ui.openFilePreview(file, { htmlPreview: 'browser', fullscreen: true });
            } catch (e) {
              await ctx.ui.showToast({ title: '报表已导出', description: `${file}（自动打开失败：${(e as Error).message}）` });
            }
          }
        }),
      );
    }),
  );
}

export function activate(ctx: finch.MiniToolContext): void {
  new Store(resolveDir(ctx)).ensureDirs();
  ctx.subscriptions.push(ctx.icons.register(ICON_PACK, ICONS));
  const hub = createPanelHub(ctx);
  registerSnapshotTool(ctx, hub);
  registerReportTool(ctx);
  registerSyncTool(ctx, hub);
  registerPanel(ctx, hub);
  ctx.logger.info(`家庭财务小程序已启动，数据目录 ${resolveDir(ctx)}`);
}

