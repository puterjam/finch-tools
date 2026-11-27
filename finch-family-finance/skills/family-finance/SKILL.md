---
name: family-finance
description: 家庭月度资产盘点的录入与查询指南。当用户要录入、修改、核对某月的家庭资产/负债，问净资产、流动性、被动收入覆盖、房贷安全线，或要导出家庭财务报表时使用。内含 snapshot 的三个工具动作、字段口径（尤其外币原币与汇率）、slug 复用规则和常见坑，避免凭猜测造字段。
metadata:
  version: "0.9.1"
---

# 家庭财务录入指南

三个工具，不要混用：

| 工具 | 用途 |
| --- | --- |
| `family_finance_snapshot` | 读写月度快照（`action`: list / get / metrics / save / patch / remove / compare / validate） |
| `family_finance_sync` | 拉汇率与股价（`action`: fx / prices / close / list），**只在用户明确要求时调用** |
| `family_finance_report` | 生成并打开 HTML 报表（`action`: html / path） |

数据存在 SQLite（小程序私有目录），面板只读展示，改数据只能走这些工具。

## 1. 标准录入流程

1. `family_finance_snapshot action=list` —— 先看已经有哪些月份，别重复建月。
2. `action=get month=YYYY-MM` —— 要改这个月之前先读原文，拿到**现有的 name / account / slug**。
3. 写入：
   - 新月份 → `action=save`（整月覆盖：month、asOf、assets 必填，liabilities / cashflow / passiveOverrides / note / sources 可选）。
   - 已有月份改几条 → `action=patch`（只按 `name` 匹配覆盖传入的资产，其余保持不动）。**不要用 save 整月覆盖**，否则漏掉的资产会被当成不存在。
4. `action=metrics month=YYYY-MM` 复核：净资产、灵活资金池、被动收入覆盖度、房贷安全线、集中度。
5. 拿不准的数据先 `action=validate` 跑一遍草稿（参数同 save，不落库）。

**写完之后不用管面板**：save / patch / remove 和同步行情都会广播一次变更，打开着的面板会自己重渲染当前 tab（保留用户选中的月份、产品和滚动位置），不需要让用户手动切 tab 或点刷新。

- `action=remove month=YYYY-MM` 会把快照移进 `.trash`（可恢复，别当硬删）；
- `action=compare month=YYYY-MM prev=YYYY-MM` 做两个月的净值变动归因；
- `action=metrics` 只读，不会改数据。

## 2. 资产分类（`cls` 只能取这七个）

| `cls` | 放什么 | 常见 `liquidity` |
| --- | --- | --- |
| `realty` | 房产、车位、车等不动产/大件 | `locked` |
| `equity` | 个股（A 股/港股/美股） | `locked` |
| `fund` | 公募基金、私募、指数 ETF | `liquid`（封闭期用 `semi`） |
| `fixedincome` | 固收、债券、银行理财、定存 | 活钱 `liquid`，锁定期 `semi` |
| `insurance` | 保险的现金价值（不是保额） | `locked` |
| `cash` | 活期、定期、外币现金、券商现金 | `liquid` |
| `receivable` | 借出去的钱、应收款 | `semi` |

`liquidity` 只有三个值：`liquid` / `semi` / `locked`（现金理财=灵活，有封闭期的=semi，股票保险房产=locked）。

**负债不进 assets**，走 `liabilities`：`{name, type, principal, original?, rate?, monthly?, paidPeriods?, totalPeriods?, amort?, remainingInterest?}`，`type` 取 `mortgage`（房贷）/ `carloan`（车贷）/ `credit`（信用贷）/ `other`。`principal` 填**当前剩余本金**；放款时的**原始贷款额**填 `original`（面板会多开一列并算出已还掉多少本金，全都没录就不开这列）。

**期数口径**：`totalPeriods` 存**全期**（30 年房贷就是 360），`paidPeriods` 存**已还期数**，剩余期数是两者相减，不要把剩余数填进 `totalPeriods`。`amort` 是还款方式：`annuity`（等额本息，默认）/ `linear`（等额本金）/ `interest-only`（先息后本）。

**分期负债会自动滚期**：只要上期这条负债有 `totalPeriods` + `paidPeriods` + （`rate` 或 `monthly`），保存新月份时：

- 本月完全没提这笔 → 自动按还款计划滚到本月（余额、已还期数、剩余利息都算好），**下个月只报资产不用重报房贷**；
- 本月给了 `principal` 但没给 `paidPeriods` → 余额用你给的，期数自动 +delta；
- 本月连 `principal` 都没给 → 全按推算（所以上期得有期数参数，否则直接报错）。

提前还款、改利率、结清这类变动照实显式传，用户输入永远优先于推算。

## 2.5 每条资产的其它字段

| 字段 | 什么时候填 |
| --- | --- |
| `code` | **股票必填**：行情代码，腾讯格式 `hk00700` / `usNIO` / `sh600519`。同步股价优先用它，没填才按名字猜（很脆） |
| `inMonth` / `outMonth` | 本月有申购/转入 / 赎回/转出时填**人民币金额**；不填视为 0 |
| `status` | `new`=本月新建仓，`closed`=本月清仓（清仓要保留一条 `valueCny: 0` + `outMonth`） |
| `cost` | 持仓成本（人民币），填了才能算单品浮盈 |
| `income` / `yield` | 能产生被动收入时 `income: true`，`yield` 填年化小数 |
| `tags` | 自由标签，如 `["出租"]`、`["流动性存疑"]`，集中度与敞口统计会用 |
| `source` | 数据来源，如 `"screenshot:IMG_1010.png"`、`"示例银行A App"` |
| `confirmed` | 人工核对过填 `true`；AI 抽取但用户没确认的填 `false`（会在概览里提示条数） |

`inMonth`/`outMonth` 不填的后果很直接：归因会把"资金搬家"当成市场损益，所以本月有申赎就必须填。

**股票录入口径**：`code` + `qty`（股数）+ `price`（单价，外币）+ `unit`（币种）必须齐全，**不许把股数写进名字**。

```json
{ "cls": "equity", "account": "示例券商A", "name": "示例股票A", "code": "hk00700",
  "unit": "HKD", "qty": 1000, "price": 100, "fx": 0.85, "valueCny": 85000,
  "liquidity": "locked", "cost": 80000 }
```

反例（不要这么写）：「示例股票A hk00700 1000股」只填一个 lump 的 `valueCny`——名字里塞了股数、`code`/`qty`/`price`/`unit` 全空，抓不到价也没法核对。

## 3. 资产身份：`account` + `name` 就是 slug

- 内部 slug = `` `${account}::${name}` ``（都 trim）。所以**同一个产品跨月必须用同一个 account + name**，改名 = 断链，历史曲线会断。
- 建 slug 的口径：`account` 填机构/归属（示例银行A、示例券商A、个人），`name` 填产品（示例活期、示例指数基金、示例股票A 00700）。
- 写之前先 `action=get` 看已有条目，**能复用就复用**；确实要改名时明确告诉用户这会断开历史。
- 同一机构下的不同币种/账户要分开：`示例银行B / 外币现金 HKD`、`示例银行B / 外币现金 USD` 是两条。

## 4. 原币与汇率（最容易错的一条）

所有金额最终都要给 `valueCny`（折算后的人民币），**一切汇总只认它**。

**现金 / 存款**：按原币记，四个字段一起：
- `unit` = 币种（`CNY` / `HKD` / `USD` / `USDT` …）
- `qty` = **原币金额**（不是人民币）
- `price` = `1`
- `fx` = 这次折算用的汇率（1 单位原币 = ? 人民币）
- `valueCny` = 折算后的人民币

```json
{ "cls": "cash", "account": "示例银行B", "name": "外币现金 HKD", "liquidity": "liquid",
  "unit": "HKD", "qty": 10000, "price": 1, "fx": 0.85, "valueCny": 8500 }
```

**股票**：`qty` × `price` × 汇率 = `valueCny`（`fx` 可省略，只在需要展示时给）。

**铁律：`valueCny` 以录入当时用户给的结果为准，绝不用今天的 `fx_rates` 反推、重算、覆盖历史。** 历史月份的汇率是当年的，改了就对不上账。用户只给人民币金额时，只填 `valueCny`，不要编 `qty`/`fx`。

## 5. 留空规则

拿不到的字段**留空**，并在 `note`（月度备注）或该资产的 `source` 里写清楚缺什么、为什么缺。

- 不许估算（"大概市值 500 万"这种不要写进数字里）。
- 不许编造（没有的账户不要造一条）。
- 只有分类合计、没有逐笔持仓的月份用 `granularity=aggregate`，此时被动收入与集中度不可用是正常的，不要为了凑指标编明细。

## 6. 被动收入与房贷安全线

- **被动收入**：能把收益表达成年化率的资产填 `income: true` + `yield`（小数，如 `0.032` = 3.2%）。房租、已知分红这类固定金额放快照的 `passiveOverrides: [{ name, annual, note? }]`。
- **覆盖度** = 被动收入 ÷ 年支出。年支出来自 `cashflow.expenseMonthly`（月支出合计）；不给就只能是"—"。
- **房贷安全线** = 灵活资金池能覆盖多少年房贷。依赖 `liabilities` 里 `type=mortgage` 的 `principal`、`rate`、`monthly`，缺 `monthly` 会退化成粗估甚至留空。
- **收支**走 `cashflow`：`{incomeMonthly, incomeOtherMonthly, expenseMonthly, breakdown?: [{category, amount, nature, note?}], note?}`；`nature` 只能是 `consumption`（真实消费）/ `asset_transfer`（资产转移，如还信用卡本金）/ `debt_repay`（偿债）——这三者决定支出里哪部分算"花掉了"，归因不对会让结余难看。
- 缺这些字段不会报错，但对应指标会显示 "—"；向用户说明缺什么，不要自己补。

## 7. 行情同步

`family_finance_sync` 会联网抓汇率（Frankfurter，USD/HKD/EUR/JPY）和股价（腾讯行情，代码形如 `hk00700` / `usNIO`）。

- 股价只抓**股票类资产**，优先用资产上的 `code`，没填才按名字兜底猜；
- 工具返回会写明「没有可同步的代码 / 请求了 N 个一条都没返回 / 抓到 N 条」，别把 0 条当成网络坏了；
- **每股分红不联网抓**：只能由 `family_finance_sync` 的 `dividends` 入参人工写入（用户提供或财报口径），同步行情本身不会带出来。

- **历史收盘价走 `action=close` + `date`**：补录或晚录某个月时，别拿今天的股价当那个月的市值。`family_finance_sync action=close date=2026-10-31` 会取该日（或之前最近交易日，周末自动回落）的收盘价：港股/A股走腾讯日 K，美股走 Yahoo 历史。拿返回的收盘价去算 `valueCny`，月结才对得上真实月末。
- 快照存的是**录入时点**的 `qty`/`price`/`fx`/`valueCny`，不会拿今天的价回头改历史；但也别重新 `sync` 完又去 `save` 同一个旧月份，那会把当时的价覆盖掉。

**只在用户明确说"同步行情/更新汇率股价"时调用**。它会覆盖库里的最新行情、影响之后所有外币折算展示，不要为了"数据更准"主动跑。`action=list` 只是看现有数据，安全。

全新库没同步过时 `fx_rates` 是空的——这是正常的，不要当成 bug 去修。录入时用户给的汇率（`fx`）和这里同步的市场汇率是两回事。

## 8. 报表导出

`family_finance_report action=html month=YYYY-MM` 生成 HTML 报表并用 Finch 内置浏览器打开；`action=path` 只返回已生成文件的路径。

- 输出目录取设置里的「报表导出目录」；该目录建不出来（换机器、路径属别人）时自动退回小程序私有目录 `reports/`。
- 文件名固定 `家庭财务-YYYY-MM.html`，同月重跑会覆盖。
- 报表是只读快照，不再连数据库；要更新先改数据再重新生成。

## 9. 三个示例（金额与机构名全是编的占位，照格式换成用户真实数据）

### 例 1：录一个完整月度盘点

```json
// family_finance_snapshot action=save
{
  "month": "2026-11",
  "asOf": "2026-11-27",
  "note": "按示例截图录入；车未估值",
  "sources": ["示例银行A App 截图", "示例券商A 月结单"],
  "assets": [
    { "cls": "realty", "account": "个人", "name": "示例小区 88平", "liquidity": "locked", "valueCny": 8880000 },
    { "cls": "equity", "account": "示例券商A", "name": "示例股票A 00700", "liquidity": "locked",
      "qty": 1000, "unit": "HKD", "price": 340, "valueCny": 289000, "cost": 280000 },
    { "cls": "fund", "account": "示例平台C", "name": "示例指数基金", "liquidity": "liquid",
      "valueCny": 300000, "inMonth": 20000 },
    { "cls": "cash", "account": "示例银行A", "name": "示例活期", "liquidity": "liquid", "valueCny": 500000 },
    { "cls": "cash", "account": "示例银行B", "name": "外币现金 HKD", "liquidity": "liquid",
      "unit": "HKD", "qty": 10000, "price": 1, "fx": 0.85, "valueCny": 8500 }
  ],
  "liabilities": [
    { "name": "示例房贷", "type": "mortgage", "principal": 2000000, "rate": 0.032, "monthly": 10000 }
  ],
  "cashflow": { "incomeMonthly": 30000, "expenseMonthly": 20000 },
  "passiveOverrides": [{ "name": "示例小区房租", "annual": 60000 }]
}
```

### 例 2：只改一条资产的市值

```json
// family_finance_snapshot action=patch month=2026-11
{ "assets": [ { "name": "示例股票A 00700", "cls": "equity", "account": "示例券商A", "liquidity": "locked",
  "qty": 1000, "unit": "HKD", "price": 350, "valueCny": 297500 } ] }
```

patch 按 `name` 匹配，只覆盖这一条；其它资产不动。**负债、被动收入覆盖、收支、note 只要不传就保持原值**（传了 `liabilities` / `passiveOverrides` 则是整体替换，不是追加），所以改资产时别顺手传空数组。**别用 save**。

### 例 3：补一条外币现金

用户在 11 月已经录过，现在要加一笔美元现金：

```json
// family_finance_snapshot action=patch month=2026-11
{ "assets": [ { "cls": "cash", "account": "示例银行B", "name": "外币现金 USD", "liquidity": "liquid",
  "unit": "USD", "qty": 1000, "price": 1, "fx": 6.66, "valueCny": 6660 } ] }
```

`qty` 是原币 1,000 美元，`valueCny` 是用户当时折出来的人民币 6,660；不要用今天 `fx_rates` 里的 USD/CNY 重算。
