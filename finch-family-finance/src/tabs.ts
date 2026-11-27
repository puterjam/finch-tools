// 面板四个 tab 的服务端渲染：概览 / 月度明细 / 单品跟踪 / 行情。
import { CLASS_LABELS, CLASS_ORDER, LIQUIDITY_LABELS, NATURE_LABELS } from './types';
import type { AssetClass, Snapshot } from './types';
import { attribute, computeMetrics, fmt, type Metrics } from './metrics';
import { CLASS_COLORS, coverageCard, emptyState, healthCard, heroStats, kpiCard, liquidityCard, multiLineChart, netWorthDualChart, origTip, passiveTable, pieChart, safetyCard, section, dataNotes } from './render';
import { CLASS_ICON, inlineIcon } from './icons';
import type { Db } from './db';

const CLASS_COLOR = CLASS_COLORS;

export interface SeriesPoint {
  month: string;
  value: number;
}

/** 每个资产分类的月度合计，用于分类趋势多线图。
 *  只看逐笔明细的月份：历史汇总月把股票/理财/基金/保险合成一条「金融投资」，
 *  混在一张图里会在末尾出现假断崖。 */
export function classSeries(db: Db): { label: string; color: string; points: SeriesPoint[] }[] {
  const detailed = new Set(db.detailedMonths());
  const out: { label: string; color: string; points: SeriesPoint[] }[] = [];
  for (const cls of CLASS_ORDER) {
    const rows = db.classTotals(cls).filter((r) => detailed.has(r.month));
    if (rows.length < 2) continue;
    out.push({ label: CLASS_LABELS[cls], color: CLASS_COLOR[cls], points: rows.map((r) => ({ month: r.month, value: r.value })) });
  }
  return out;
}

/** 历史汇总口径的大类走势：覆盖全部 47 个月。
 *  汇总月只拆到房产 / 金融投资合计 / 现金三档，所以上面的股票线其实是
 *  股票+理财+基金+保险的合计，不能和逐笔明细的分类混在一张图里。 */
export function aggregateSeries(db: Db): { label: string; color: string; points: SeriesPoint[] }[] {
  const agg = new Set(db.aggregateMonths());
  const alias: Record<string, string> = { equity: '金融投资（股/基/理/保合计）' };
  const out: { label: string; color: string; points: SeriesPoint[] }[] = [];
  for (const cls of CLASS_ORDER) {
    const rows = db.classTotals(cls).filter((r) => agg.has(r.month));
    if (rows.length < 2) continue;
    out.push({ label: alias[cls] ?? CLASS_LABELS[cls], color: CLASS_COLOR[cls], points: rows.map((r) => ({ month: r.month, value: r.value })) });
  }
  return out;
}

/** 同比收益率：净资产相对 12 个月前的变化率 */
export function yoySeries(points: SeriesPoint[]): SeriesPoint[] {
  const out: SeriesPoint[] = [];
  for (let i = 12; i < points.length; i++) {
    const prev = points[i - 12].value;
    if (!prev) continue;
    out.push({ month: points[i].month, value: ((points[i].value - prev) / prev) * 100 });
  }
  return out;
}

function healthItems(m: Metrics): { label: string; value: string; ok: boolean; warn?: boolean; detail: string }[] {
  const items: { label: string; value: string; ok: boolean; warn?: boolean; detail: string }[] = [];
  const dr = m.debtRatio;
  items.push({
    label: '负债率',
    value: fmt.pct(dr),
    ok: dr < 20,
    warn: dr >= 20 && dr < 40,
    detail: '负债 ÷ 总资产，<20% 为稳健',
  });
  const years = m.safety?.liquidYearsOfMortgage ?? null;
  const rem = m.mortgage?.remainingYears ?? null;
  items.push({
    label: '房贷安全线',
    value: years == null ? '—' : `${years.toFixed(1)} 年`,
    ok: years != null && rem != null && years >= rem,
    warn: years != null && rem != null && years >= rem * 0.6,
    detail: rem == null ? '无月供数据' : `灵活资金可覆盖 vs 剩余 ${rem.toFixed(1)} 年`,
  });
  const rx = m.concentration.realtyPctNet;
  items.push({
    label: '不动产集中度',
    value: fmt.pct(rx),
    ok: rx < 50,
    warn: rx >= 50 && rx < 65,
    detail: '占净资产比例，过高说明流动性偏弱',
  });
  const top = m.concentration.top[0];
  items.push({
    label: '单一标的集中度',
    value: top ? fmt.pct(top.pctNet) : '—',
    ok: !top || top.pctNet < 25,
    warn: !!top && top.pctNet >= 25 && top.pctNet < 40,
    detail: top ? `${top.name} 占净资产` : '无持仓',
  });
  const cx = m.coverage?.totalX ?? null;
  items.push({
    label: '被动收入覆盖度',
    value: cx == null ? '—' : `${cx.toFixed(2)}x`,
    ok: cx != null && cx >= 1,
    warn: cx != null && cx >= 0.6,
    detail: '被动收入 ÷（个人日常 + 房贷）',
  });
  const liq = m.totalAssets ? (m.liquidPool / m.totalAssets) * 100 : 0;
  items.push({
    label: '灵活资金占比',
    value: fmt.pct(liq),
    ok: liq >= 15,
    warn: liq >= 8 && liq < 15,
    detail: `灵活资金池 ${fmt.wan(m.liquidPool)}，随时可动用`,
  });
  return items;
}

export function renderOverview(m: Metrics, snap: Snapshot, netSeries: SeriesPoint[], db: Db): string {
  const cls = m.byClass.filter((c) => c.value > 0);
  const yoy = yoySeries(netSeries);
  const detailedCount = db.detailedMonths().length;
  const aggSeries = aggregateSeries(db);
  const classTrends = classSeries(db);
  return `
${heroStats(m)}
${dataNotes(m.warnings)}
${section('资产健康度', healthCard(healthItems(m)), '六项关键风险指标')}
${section('净资产趋势与同比收益率', netWorthDualChart(netSeries, yoy), `${netSeries.length} 个月`)}
<div class="two">
${section('资产负债比', pieChart([
    { label: '净资产', value: m.netWorth, color: '#10b981' },
    { label: '负债', value: m.totalLiabilities, color: '#ef4444' },
  ], { donut: true, minH: 380 }), '净资产与负债构成')}
${section('总资产结构', pieChart(cls.map((c) => ({ label: c.label, value: c.value, color: CLASS_COLOR[c.cls] })), { donut: true, minH: 380 }), '按资产类别')}
</div>
${section('大类走势', aggSeries.length ? multiLineChart(aggSeries) : emptyState('暂无可用的历史汇总走势。'), `历史汇总口径 · 覆盖 ${aggSeries[0]?.points.length ?? 0} 个月`)}
${section('分类走势', classTrends.length ? multiLineChart(classTrends) : emptyState(`逐笔明细不足两个月。历史月份只记到分类合计，逐笔明细从 ${snap.month} 开始积累。`, '细分趋势待形成'), `逐笔明细口径 · ${detailedCount} 个月`)}
${section('流动性分层', liquidityCard(m), `灵活资金池 ${fmt.wan(m.liquidPool)}`)}
`;
}

/** 月度明细：逐条资产 + 与上月对比 */
export function renderMonth(db: Db, snap: Snapshot): string {
  const m = computeMetrics(snap);
  const months = db.listMonths();
  const i = months.indexOf(snap.month);
  const prev = i > 0 ? db.readSnapshot(months[i - 1]) : undefined;
  const prevMap = new Map((prev?.assets ?? []).map((a) => [`${a.account}::${a.name}`, a]));

  const rows = snap.assets
    .map((a) => {
      const p = prevMap.get(`${a.account}::${a.name}`);
      const delta = p ? a.valueCny - p.valueCny : null;
      const flow = (a.inMonth ?? 0) - (a.outMonth ?? 0);
      const market = delta != null ? delta - flow : null;
      return { a, p, delta, flow, market };
    })
    .sort((x, y) => y.a.valueCny - x.a.valueCny);

  const body = rows
    .map(({ a, delta, flow, market }) => {
      const cls = (n: number | null) => (n == null ? '' : n >= 0 ? 'pos' : 'neg');
      const cell = (n: number | null) => (n == null ? '<span class="muted">—</span>' : `<span class="${cls(n)}">${fmt.syuan(n)}</span>`);
      return `<tr>
<td>${esc(CLASS_LABELS[a.cls])}</td>
<td>${esc(a.name)}${a.status === 'new' ? ' <b class="pos">新</b>' : a.status === 'closed' ? ' <b class="neg">清</b>' : ''}</td>
<td class="n">${esc(a.account)}</td>
<td class="n"${origTip(a)}>${fmt.yuan(a.valueCny)}</td>
<td class="n">${cell(delta)}</td>
<td class="n">${flow ? cell(flow) : '<span class="muted">—</span>'}</td>
<td class="n">${cell(market)}</td>
</tr>`;
    })
    .join('');

  const liab = snap.liabilities
    .map((l) => `<tr><td>${esc(l.name)}</td><td class="n">${fmt.yuan(l.principal)}</td><td class="n">${l.rate ? fmt.pct(l.rate * 100) : '—'}</td><td class="n">${l.monthly ? fmt.yuan(l.monthly) : '—'}</td></tr>`)
    .join('');

  const cf = snap.cashflow;
  // 五个大数（总资产/总负债/净资产/灵活资金池/被动收入）概览 tab 已经摆过一遍，
  // 月度明细不重复：这里每条资产都有市值与环比，合计再摆一次只是占掉首屏。
  return `
${dataNotes(m.warnings)}
${section('资产明细', `<div class="table-wrap"><table class="det"><thead><tr><th>类型</th><th>项目</th><th class="n">账户</th><th class="n">市值</th><th class="n">环比</th><th class="n">净申赎</th><th class="n">市场损益</th></tr></thead>
<tbody>${body}</tbody></table></div>`, `${snap.month} · ${snap.assets.length} 条${prev ? ' · 含环比' : ' · 无上月可比'}`)}
<div class="two">
${section('负债', `<div class="table-wrap"><table class="det"><thead><tr><th>项目</th><th class="n">本金</th><th class="n">利率</th><th class="n">月供</th></tr></thead><tbody>${liab}</tbody></table></div>`, '本金、利率与月供')}
${section('被动收入', passiveTable(m), `${fmt.wan(m.passive.annual)}/年`)}
</div>
${section('覆盖度与安全线', coverageCard(m) + safetyCard(m), '被动收入覆盖与房贷压力测试')}
${cf?.breakdown?.length ? section('收支', cfBreakdown(cf), '按收支性质汇总') : ''}
${snap.note ? `<p class="muted">${esc(snap.note)}</p>` : ''}
`;
}

function cfBreakdown(cf: NonNullable<Snapshot['cashflow']>): string {
  const groups = new Map<string, number>();
  for (const it of cf.breakdown ?? []) groups.set(it.nature, (groups.get(it.nature) ?? 0) + it.amount);
  return [...groups.entries()]
    .map(([n, v]) => `<div class="row"><span class="lbl">${esc(NATURE_LABELS[n as keyof typeof NATURE_LABELS] ?? n)}</span><span class="val">${fmt.yuan(v)}</span></div>`)
    .join('');
}

/** 单品跟踪：左栏产品列表（月份由顶栏选择器控制），右栏单品详情 */
export function renderTrack(db: Db, month: string, slug?: string): string {
  const months = db.listMonths();
  const pickMonth = months.includes(month) ? month : months[months.length - 1];
  const list = db.monthAssets(pickMonth);

  // 选中项：优先用传入的 slug，否则取当月市值最高的一条
  const sel = list.find((a) => a.slug === slug) ?? list.slice().sort((a, b) => b.valueCny - a.valueCny)[0];

  // 左栏：按分类分组，组内按市值降序
  const byCls = new Map<string, typeof list>();
  for (const a of list) {
    if (!byCls.has(a.cls)) byCls.set(a.cls, []);
    byCls.get(a.cls)!.push(a);
  }
  const groups = [...byCls.entries()]
    .sort((x, y) => CLASS_ORDER.indexOf(x[0] as AssetClass) - CLASS_ORDER.indexOf(y[0] as AssetClass))
    .map(([cls, items]) => {
      const sum = items.reduce((s, a) => s + a.valueCny, 0);
      const rows = items
        .slice()
        .sort((a, b) => b.valueCny - a.valueCny)
        .map(
          (a) =>
            `<div class="apick${a.slug === sel?.slug ? ' on' : ''}" data-slug="${esc(a.slug)}" role="button" tabindex="0"${a.slug === sel?.slug ? ' aria-current="true"' : ''}>` +
            `<span class="an">${esc(a.name)}</span><span class="av"${origTip(a)}>${fmt.wan(a.valueCny)}</span></div>`,
        )
        .join('');
      return `<div class="agrp">` +
        `<div class="agh" style="color:${CLASS_COLOR[cls] ?? 'var(--fg2)'}">` +
        `<span class="agh-l">${inlineIcon(CLASS_ICON[cls] ?? '', 'agh-ic')}${esc(CLASS_LABELS[cls as AssetClass] ?? cls)}</span>` +
        `<b>${fmt.wan(sum)}</b></div>${rows}</div>`;
    })
    .join('');

  // 窄态由详情标题行最左侧那颗 ☰ 展开（宽态左栏常驻、按钮不出现），
  // 两态是同一份 DOM，只靠 .split 上的 wide / collapsed 两个 class 切样式。
  // 两片淡出带：宽态贴在列表滚动口上下沿（sticky，跟着容器不跟着内容），
  // 渐变从列表自己的底色淡到透明，盖在内容上面——不裁切元素，所以不会透出底下的东西。
  const left = `<div class="tdrop"><div class="alist" id="asset-list">` +
    `<div class="alist-fade alist-fade-t" aria-hidden="true"></div>` +
    `${groups || emptyState('本月没有资产记录。', '本月无资产')}` +
    `<div class="alist-fade alist-fade-b" aria-hidden="true"></div>` +
    `</div></div>`;
  const caption = `${pickMonth} · ${list.length} 项`;

  if (!sel) return `<div class="split" data-caption="${esc(caption)}">${left}<div class="tright">${emptyState('从左侧选择一个产品查看历史走势。', '选择产品')}</div></div>`;

  // 右栏：详情只看到选定月份为止，方便回看历史某个月
  const all = db.assetHistory(sel.slug);
  const hist = all.filter((h) => h.month <= pickMonth);
  const first = hist[0]?.valueCny ?? 0;
  const last = hist[hist.length - 1]?.valueCny ?? 0;
  const cost = hist.filter((h) => h.cost).pop()?.cost;
  const prevMonth = hist.length > 1 ? hist[hist.length - 2].valueCny : null;
  const mom = prevMonth == null ? null : last - prevMonth;

  const rows = hist
    .map((h, i) => {
      const prev = i > 0 ? hist[i - 1].valueCny : null;
      const delta = prev == null ? null : h.valueCny - prev;
      const flow = (h.inMonth ?? 0) - (h.outMonth ?? 0);
      return `<tr><td>${esc(h.month)}</td><td class="n">${fmt.yuan(h.valueCny)}</td><td class="n">${delta == null ? '—' : `<span class="${delta >= 0 ? 'pos' : 'neg'}">${fmt.syuan(delta)}</span>`}</td><td class="n">${flow ? `<span class="${flow >= 0 ? 'pos' : 'neg'}">${fmt.syuan(flow)}</span>` : '—'}</td><td class="n">${h.status ? esc(h.status) : '—'}</td></tr>`;
    })
    .reverse()
    .join('');

  const total = last - first;
  // 标题行独立成一行：窄态的展开按钮在它的最左侧（色点之前），浮层也从这一行下面展开。
  // 按钮里叠两颗图标：收起时默认是三条杠菜单（打开列表），展开后换成 chevron-down 指向下，靠 CSS 交叉淡入淡出。
  const head = `<div class="tname-row">` +
    `<button type="button" class="fbtn ghost sm track-toggle" id="trackbtn" hidden aria-controls="asset-list" aria-expanded="false" title="产品列表">${inlineIcon('menu', 'tt-menu')}${inlineIcon('chevron-down', 'tt-chev')}</button>` +
    `<div class="tname"><span class="dot" style="background:${CLASS_COLOR[sel.cls] ?? '#3b82f6'}"></span>${esc(sel.name)}<span class="muted">${esc(sel.account ?? '')}</span></div>` +
    `</div>`;
  const right = `<div class="tright">
<div class="grid">
${kpiCard('当月', fmt.wan(last), pickMonth)}
${kpiCard('环比', mom == null ? '—' : fmt.swan(mom), prevMonth == null ? '无上月数据' : `上月 ${fmt.wan(prevMonth)}`, mom == null ? '' : mom >= 0 ? 'good' : 'bad')}
${kpiCard('区间变动', fmt.swan(total), `自 ${esc(hist[0]?.month ?? '')} 首次记录`)}
${cost ? kpiCard('成本价', fmt.wan(cost), `浮盈 ${fmt.wan(last - cost)}`, last >= cost ? 'good' : 'bad') : ''}
</div>
${hist.length > 1 ? section('市值走势', multiLineChart([{ label: sel.name, color: CLASS_COLOR[sel.cls] ?? '#3b82f6', points: hist.map((h) => ({ month: h.month, value: h.valueCny })) }]), `${hist.length} 个月`) : ''}
${section('逐月记录', `<div class="table-wrap"><table class="det"><thead><tr><th>月份</th><th class="n">市值</th><th class="n">环比</th><th class="n">净申赎</th><th class="n">状态</th></tr></thead><tbody>${rows}</tbody></table></div>`, `截至 ${pickMonth} · 共 ${hist.length} 个月`)}
</div>`;

  return `<div class="split" data-caption="${esc(caption)}">${head}${left}${right}</div>`;
}

/** 行情：汇率、股价、分红 */
export function renderMarket(db: Db, lastSync?: string): string {
  const fx = db.listFx();
  const px = db.listPrices();
  const dv = db.listDividends();
  // 一条都没有时不要摆三张空表：行情要靠资产数据才有意义，先说清楚先做什么
  if (!fx.length && !px.length && !dv.length) {
    return emptyState(
      lastSync
        ? '这次同步没有取回任何汇率或股价，检查网络后点右上角「同步行情」重试。'
        : '汇率用来折算外币资产、股价用来校验持仓估值，都要先有资产数据才有意义：先录入一个月的资产快照，再点右上角「同步行情」。股价只对填了行情代码（hk00700 / usNIO）的股票生效；分红不联网抓，需要人工或财报录入。',
      '还没有行情数据',
    );
  }
  return `
${section('汇率', `<div class="table-wrap"><table class="det"><thead><tr><th>币种对</th><th class="n">汇率</th><th>日期</th><th>来源</th></tr></thead><tbody>
${fx.map((f) => `<tr><td>${esc(f.pair)}</td><td class="n">${f.rate}</td><td>${esc(f.date)}</td><td>${esc(f.source)}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">还没有汇率数据</td></tr>'}
</tbody></table></div>`, '影响所有外币资产折算')}
${section('股票行情', `<div class="table-wrap"><table class="det"><thead><tr><th>代码</th><th>名称</th><th class="n">现价</th><th>币种</th><th>日期</th><th>来源</th></tr></thead><tbody>
${px.map((p) => `<tr><td>${esc(p.symbol)}</td><td>${esc(p.name)}</td><td class="n">${p.price}</td><td>${esc(p.currency)}</td><td>${esc(p.date)}</td><td>${esc(p.source)}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">还没有股价。同步只抓填了行情代码（hk00700 / usNIO）的股票——先把代码补进资产，再点「同步行情」</td></tr>'}
</tbody></table></div>`, lastSync ? `最后同步 ${esc(lastSync)}` : '影响持仓估值')}
${section('每股年分红', `<div class="table-wrap"><table class="det"><thead><tr><th>标的</th><th class="n">每股</th><th>币种</th><th>备注</th></tr></thead><tbody>
${dv.map((d) => `<tr><td>${esc(d.symbol)}</td><td class="n">${d.dps}</td><td>${esc(d.currency)}</td><td>${esc(d.note)}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">未录入。分红是人工/财报口径，同步行情不会带出来</td></tr>'}
</tbody></table></div>`, '人工维护，不联网抓')}
`;
}

function esc(s: unknown): string {
  return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}

export type { Snapshot };
