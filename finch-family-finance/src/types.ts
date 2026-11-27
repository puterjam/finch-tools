export type AssetClass =
  | 'realty'
  | 'equity'
  | 'fixedincome'
  | 'fund'
  | 'insurance'
  | 'cash'
  | 'receivable';

export type Liquidity = 'liquid' | 'semi' | 'locked';

export interface Asset {
  /** 资产类别 */
  cls: AssetClass;
  /** 账户 / 机构 */
  account: string;
  /** 项目名称 */
  name: string;
  /** 数量（股数、份数等），可省略；现金类这里放原币金额 */
  qty?: number;
  /** 计价币种 CNY / HKD / USD / USDT…；现金类必填原币种 */
  unit?: string;
  /** 行情代码（腾讯格式：hk00700 / usNIO / sh600519），同步股价时优先用它；
   *  没填才按名字猜。股票录入口径要求填这个。 */
  code?: string;
  /** 单价（外币）；现金类固定为 1 */
  price?: number;
  /**
   * 录入时实际使用的汇率（1 单位原币折多少人民币）。
   * 只给展示与对账用，valueCny 永远以录入时填的值为准，绝不按这个汇率重算。
   */
  fx?: number;
  /** 折算人民币市值，必填 —— 一切汇总以此为准 */
  valueCny: number;
  /** 本月申购 / 转入金额（人民币），不填视为 0 */
  inMonth?: number;
  /** 本月赎回 / 转出金额（人民币），不填视为 0 */
  outMonth?: number;
  /** 持仓成本（人民币），填了才能算单品浮盈 */
  cost?: number;
  /** 本月产品变动：new=新增建仓，closed=本月清仓（closed 的 valueCny 填 0） */
  status?: 'new' | 'closed';
  /** 流动性口径：liquid=灵活 / semi=半流动 / locked=不灵活 */
  liquidity: Liquidity;
  /** 是否计入被动收入 */
  income?: boolean;
  /** 年化收益率，income=true 时用于测算 */
  yield?: number;
  /** 标签，如「雇主关联」「单一标的」 */
  tags?: string[];
  /** 数据来源，如 screenshot:IMG_1010.png */
  source?: string;
  /** AI 抽取是否已人工确认 */
  confirmed?: boolean;
}

export interface Liability {
  name: string;
  type: 'mortgage' | 'carloan' | 'credit' | 'other';
  /** 本金余额 */
  principal: number;
  /** 原始贷款额（放款当天的本金），用来算已还掉多少本金；不传就不显示这一列 */
  original?: number;
  /** 年利率 */
  rate?: number;
  /** 月供 */
  monthly?: number;
  /** 已还期数 */
  paidPeriods?: number;
  /** 总期数：存全期（如房贷 360），不是剩余期数；剩余由 totalPeriods − paidPeriods 算 */
  totalPeriods?: number;
  /** 还款方式，缺省等额本息。下月自动推算余额靠它选公式。 */
  amort?: 'annuity' | 'linear' | 'interest-only';
  /** 剩余利息 */
  remainingInterest?: number;
  source?: string;
  confirmed?: boolean;
}

export type ExpenseNature = 'consumption' | 'asset_transfer' | 'debt_repay';

export interface ExpenseItem {
  category: string;
  amount: number;
  nature: ExpenseNature;
  note?: string;
}

export interface Cashflow {
  /** 税后月收入 */
  incomeMonthly?: number;
  /** 公积金等其它月收入 */
  incomeOtherMonthly?: number;
  /** 月支出合计 */
  expenseMonthly?: number;
  /** 支出分类明细 */
  breakdown?: ExpenseItem[];
  /** 统计口径说明 */
  note?: string;
}

export interface PassiveOverride {
  name: string;
  annual: number;
  note?: string;
}

export interface Snapshot {
  /** YYYY-MM */
  month: string;
  /** YYYY-MM-DD，实际盘点日 */
  asOf: string;
  /** detailed=逐笔明细（默认）；aggregate=只有分类汇总，历史回填用 */
  granularity?: 'detailed' | 'aggregate';
  assets: Asset[];
  liabilities: Liability[];
  cashflow?: Cashflow;
  /** 无法用 yield 表达的收益，如租金、已知的年度分红 */
  passiveOverrides?: PassiveOverride[];
  note?: string;
  /** 本月数据来源摘要 */
  sources?: string[];
}

export interface Rates {
  HKD?: number;
  USD?: number;
  /** 每股年分红，按标的名索引 */
  dividends?: Record<string, number>;
  updatedAt?: string;
}

export const CLASS_LABELS: Record<AssetClass, string> = {
  realty: '不动产',
  equity: '股票',
  fixedincome: '固收/理财',
  fund: '基金/私募',
  insurance: '保险',
  cash: '现金存款',
  receivable: '债权',
};

export const CLASS_ORDER: AssetClass[] = [
  'realty',
  'equity',
  'fixedincome',
  'fund',
  'insurance',
  'cash',
  'receivable',
];

export const LIQUIDITY_LABELS: Record<Liquidity, string> = {
  liquid: '灵活',
  semi: '半流动',
  locked: '不灵活',
};

export const NATURE_LABELS: Record<ExpenseNature, string> = {
  consumption: '真实消费',
  asset_transfer: '资产转移',
  debt_repay: '偿债',
};
