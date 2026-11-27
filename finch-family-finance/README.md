# 家庭财务 · Finch 小程序

月度家庭资产盘点。AI 负责录入，面板和报表只读。

## 存储

数据在 **SQLite**，文件位于小程序私有目录，用户不用选路径：

```
~/.finch/extension-data/finch-family-finance/family.db
```

用 Node 内置 `node:sqlite`（Electron 42 / Node 24），无原生依赖。

### 表结构

| 表 | 内容 |
|---|---|
| `snapshots` | 每月一行：盘点日、粒度、备注、来源、收支、被动收入覆盖项 |
| `assets` | 资产主表，跨月身份靠 `slug`（`account::name`）锚定 |
| `asset_values` | `(month, slug)` 唯一，一条资产一个月的市值 + 申赎 + 成本 |
| `liabilities` | 每月负债明细 |
| `fx_rates` | 汇率历史，按 `(date, pair)` |
| `prices` | 股价历史，按 `(date, symbol)` |
| `dividends` | 每股年分红 |
| `meta` | 迁移时间等杂项 |

历史 2023-01 → 2026-10 共 46 个月由 `scripts/backfill.mjs` 从 Excel「按月总计」回填，`granularity = aggregate`（只有分类合计，无逐笔持仓）。2026-11 起为 `detailed`。

## 面板四个 tab

- **概览** — KPI、资产健康度、净资产趋势、同比收益率、资产负债比饼图、资产结构饼图、分类走势、流动性分层
- **月度明细** — 选月份看逐条资产，带环比、净申赎、市场损益三列；负债、被动收入、覆盖度、安全线
- **资产详情**（0.7.6 前叫「单品跟踪」）— 两栏。左栏：月份选择器 + 按分类分组的产品列表（组头带分类小计，项上带市值）；右栏：选中单品的详情卡片、月度曲线、逐月记录（环比 / 净申赎 / 建仓清仓标记）
- **行情** — 汇率、股价、分红的当前值与来源

面板只读，数据全部由对话里的 AI 通过工具写入。

## 工具

| 工具 | 说明 |
|---|---|
| `family_finance_snapshot` | list / get / metrics / save / patch / remove / compare / validate |
| `family_finance_report` | 生成 HTML 报表 |
| `family_finance_sync` | fx / prices / list —— 同步汇率与股价，只在明确要求时跑 |

## 关键字段口径

- `valueCny` —— 一切汇总以此为准，外币先折算
- `liquidity` —— `liquid` 现金/理财/开放式基金，`semi` 有封闭期，`locked` 股票/保险/房产。**灵活资金池按这个算，不是按现金算**
- `income` + `yield` —— 计入被动收入测算
- `cashflow.breakdown[].nature` —— `consumption` 真花掉 / `asset_transfer` 保险趸缴这类资产搬家 / `debt_repay` 房贷本金
- `inMonth` / `outMonth` —— 本月申购与赎回。**归因靠它**：`市场损益 = 净值变动 − 现金流 − 净申购`
- `cost` —— 持仓成本，填了才能算单品浮盈
- `status` —— `new` 本月建仓；`closed` 本月清仓（保留条目，`valueCny=0` + `outMonth`）
- `confirmed` —— AI 抽取默认 false，人工确认才置 true

## 行情源

- 汇率：Frankfurter（欧央行，免 key），存 `fx_rates`
- 股价：腾讯行情 `qt.gtimg.cn`（免 key，港股美股都支持），Yahoo 兜底，存 `prices`
- 境内理财 / 私募 / 保险无公开行情，只能人工报

同步不会自动发生。说「同步行情」才拉。

汇率以实时源为准。早期 `rates.json` 里的固定值（USD 7.4）已废弃并移入
`.trash/json-2026-11-27/`，库里 `source='rates.json'` 的旧行已删除，避免
`latestFx` 挑到日期更新但不准的旧值。美元敞口很小（美元现金合计不到 1 万），汇率口径对总资产影响可忽略。

## 开发

```bash
cd ~/finchnest/finch-tools/finch-family-finance
npm install
cp scripts/data/local.example.json scripts/data/local.json   # 一次性：填自己的真实数据（不入库）
node scripts/backfill.mjs                 # 回填历史汇总快照
node scripts/migrate.mjs                  # JSON → SQLite（一次性，源文件已归档）
npm run typecheck
npm run build
npx @finchtoys/minitools doctor .
```

### 数据与隐私闸门

真实资产（机构名、逐条金额、房贷、收入）**一律不进 git**，只留在本机：

| 文件 | 内容 | 在 git 里？ |
| --- | --- | --- |
| `scripts/data/local.json` | 开发脚本用的真实数据（seed / backfill / 现金原币 / migrate 源目录） | 否，已 gitignore |
| `scripts/data/local.example.json` | 同结构的**假**占位数据 + 字段说明 | 是 |
| `scripts/privacy-blocklist.local.json` | 真实机构名与金额清单（闸门用） | 否，已 gitignore |
| `scripts/privacy-blocklist.example.json` | 空模板 + 说明 | 是 |

脚本读不到本地文件会直接报错让你去复制模板，不会拿占位数据静默跑一遍。两道闸门：

```bash
npm run check:privacy   # 扫包内（dist/ src/ skills/ package.json README.md）**和** scripts/
npm run check:repo      # 扫 git 跟踪的全部文件（git ls-files）+ 本包 dist，这才是"能不能 push"
```

数据已经全部搬进本地文件，所以 `scripts/` 再出现真实数据同样算失败（只有 `scripts/data/local.json` 与 `scripts/privacy-blocklist.local.json` 这两个本地文件除外）。两者用同一套规则（`scripts/lib/privacy-scan.mjs`）：家目录绝对路径里的用户名、真实机构/持仓名、真实金额；`/Users/me`、`/home/user` 这类占位符不算。黑名单缺失时直接失败——扫不了真实数据的「通过」是假通过。

push 前自动跑一遍（启用一次）：

```bash
git config core.hooksPath .githooks
```

之后每次 `git push` 都会先过 `check:repo`，命中就取消本次 push（`git push --no-verify` 可临时跳过）。注意：**已有历史提交里仍带着早期版本的真实数据**，清理历史需要重写并强推，属于另一件事。

本地测试走 tarball，确保验证对象就是发布的那份产物：

```bash
npm run build
npm pack --pack-destination /tmp
npx @finchtoys/minitools remove finch-family-finance
npx @finchtoys/minitools add /tmp/finch-family-finance-<version>.tgz
```

改完代码重新 build + add，然后在 Toolcase 里禁用再启用（或重启 Finch）生效。`remove` 不会删 `~/.finch/extension-data/finch-family-finance/`，重装后 SQLite 里的历史快照仍在。

## 版本

- 0.9.22 — 概览动效改成铺满顶部的环境光：`.hero-bg` 从 hero 盒子里的 absolute 改成 `position:fixed;top:0;left:0;right:0;height:380px;z-index:-1`，这样能盖到 body 的 16px 边距外面、也透到 fixed 导航条底下，不再有一圈被裁出来的硬边（z-index 必须是负数，fixed + 0 会画到卡片上面）。导航条背景透明度 92%→84%、模糊 16→18px，让光透得过来又保住滚动时的可读性。按反馈去掉那道斜光带，只留光斑和网格。
- 0.9.21 — 概览头部加背景动效。三层纯 CSS，全在数字后面且 pointer-events:none：三个大光斑（accent / good / 紫）各自慢速漂移，周期 27/34/31s 互质所以看不出循环；一层发丝网格用椭圆 mask 只在中间浮出、背景 46s 平移一次；一道斜向光带大部分时间停在屏外，每 19s 扫过一次。颜色全走 color-mix 叠在 --bg 上，浅色皮肤不会洗白；只动 transform / background-position，prefers-reduced-motion 下全部停掉。
- 0.9.20 — 修表头与内容对不齐：CSS 只给 `table.det td.n` 设了 `text-align:right`，没有 `th.n` 的规则，所以资产明细、负债、逐月记录这些表里带 `class="n"` 的表头（账户/市值/环比/净申赎/市场损益…）还是左对齐，跟右对齐的数字错开。规则改成 `td.n, th.n` 一起给。逐个表对过 th / td 的 class，其余都一致。
- 0.9.19 — 空态虚线框补上下外边距（`margin:12px 0`）。以前 `.empty/.state` 只有内边距，虚线边框会直接贴上下相邻卡片的边（覆盖度空态压在安全线三张卡上最明显）。
- 0.9.18 — 负债新增 `original`（原始贷款额）。`principal` 一直是当前剩余本金，放款时借了多少没地方存，于是面板和报表的负债表多开一列「原始贷款」，顺带算出已还掉多少本金。老库 `ensureColumns` 补列；全部负债都没录原始额时这一列自动不开，不会多一个空列。滚期时 `original` 跟着 `...prev` 往下带。
- 0.9.17 — 修 `patch` 会清空未传字段的坑：`final = {...old, ...draft}` 里 draft 的 `liabilities` 缺省是 `[]`、`passiveOverrides`/`cashflow` 缺省是 `undefined`，把 `old` 的值一起盖掉了。结果只 patch 一条资产就能把被动收入覆盖（租金、分红）和现金流静默清空，被动收入合计当场少一截。现在这三个字段都按「没传就沿用原值」处理，传了才整体替换。工具描述与 SKILL.md 同步写明。
- 0.9.16 — 修月份选择器点年份就关弹框：`renderPicker()` 用 `innerHTML=''` 重建年份按钮，被点的那个节点当场脱离 DOM，冒泡到文档的外点检测 `!mp.contains(e.target)` 于是误判成「点了外面」。年份按钮加 `e.stopPropagation()`，外点检测也补上 `document.contains(e.target)`，任何子控件自重建都不再误关。
- 0.9.15 — 隐私遮罩收窄到只遮金额。以前闭眼是无差别把所有数字换成 `----`，把月份、条数、门牌房号、贷款期数这些一起盖掉了。现在 `isMoney()` 按上下文判断：前面贴 `¥￥$`、后面跟 `万/亿`/币种代码/`/月``/年`、或自身是千分位+两位小数的写法才算钱。股数、期数、百分比、汇率都放行。
- 0.9.14 — `sync` 新增 `action=close` + `date`，取指定日期的历史收盘价，补录月份不再拿今天的价凑月结。港股/A股走腾讯日 K（`fqkline`，A股键名是 `qfqday`、港股是 `day`，两个都接），美股走 Yahoo 历史（腾讯美股日 K 要带交易所后缀 `usNIO.N`，我们存的是 `usNIO`，对不上）。取该日或之前最近一个交易日（10-31 是周六会回落到 10-30），结果按实际交易日写进 `prices` 表。实测 hk00700 / sh600519 / usNIO 三个市场 2026-10-31 都能取到。
- 0.9.13 — 负债表不再挤成一列竖字：0.9.12 把它塞进 `.two` 半宽栅格，六列（项目/本金/利率/月供/期数/剩余利息）分不下，贷款项目名被拆成一行一个字。负债（面板）和负债明细（报表）都改成整行宽，另加 `table.det.liab` 首列 `white-space:nowrap`，名字宁可撑出横向滚动也不逐字断行。
- 0.9.12 — 分期负债会自动滚期。新增 `src/amort.ts`：等额本息（默认）/ 等额本金 / 先息后本三种还款方式的余额与剩余利息推算，`Liability` 加 `amort` 字段（库里 `ensureColumns` 补列）。保存新月份时，上期带 `totalPeriods`+`paidPeriods`+（`rate`或`monthly`）的负债若本月没被提及，就按还款计划自动滚 delta 期补上——下个月只报资产不用重报房贷，已还 108 期自己变 109。给了余额没给期数就只补期数；连余额都没给就全推算，推不出来直接报错不让它变 NaN。`principal` 从 inputSchema 的 required 里放出来。`totalPeriods` 口径明确为**全期**（360）而非剩余。面板「负债」表和 HTML 报表新增的「负债明细」共用 `liabilityTable()`，多出「期数（已还/总 · 剩）」和「剩余利息」两列。
- 0.9.11 — 修开面板首帧裸奔：`dist/dashboard.html` 里 `<style id="shared-css">` 原本是空的，样式要等宿主 `postMessage` 回来才填进去，所以每次都会先闪一帧没样式的 tab 条。CSS 是构建期就确定的静态串，没理由等运行时——`scripts/copy-assets.mjs` 改成构建时 bundle 出 `PANEL_CSS` 直接内联（99 KB），build 脚本从 `cp` 换成 `node scripts/copy-assets.mjs`。运行时那条 `msg.css` 保留做兜底，内容一致；`#shared-css` 仍在面板自身 `<style>` 之前，层叠顺序不变。
- 0.9.10 — 悬停列上弹出数据点：每张折线图按月包进 `<g class="col">`，列里的 `<circle class="dot">` 默认 `r:0;opacity:0`，`:hover` 时 `r:3.6;opacity:1`，`transition` 用一条回弹曲线（`cubic-bezier(.34,1.56,.64,1)`）——纯 CSS 联动，没有 JS。双轴图同时给净资产线和同比虚线各一个点，颜色跟线一致。顺带修 `netWorthDualChart` 被改坏的一段（`.join('')` / `const last` / `const legend` 被吃掉）。
- 0.9.9 — 修 y 轴刻度溢出：0.9.8 把左轴列宽写死 70px，「￥3,450.1 万」这种长刻度装不下就往左溢出到卡片外面。改成列宽由内容决定——`.yaxis` 里放一根不可见的 `<i class="ysizer">`（普通流、取最长那条刻度）把列宽顶出来，绝对定位的刻度只负责纵向对位，右轴同理（`padding` 左右对调）。顺带修掉 x 轴月份被 `esc()` 两次的双重转义（调用方和 `chartFrame` 各转一次），现在只在 `chartFrame` 里转一次。
- 0.9.8 — 轴标签收到 10px（两根轴都是），左轴列宽 62→70px 容纳 `￥3,450.1 万` 这种长刻度；`.chart-scroll` 隐藏横向滚动条（`scrollbar-width:none` + `::-webkit-scrollbar{display:none}`），图照样能横向滚，只是不把滚动条摆出来占行高。
- 0.9.7 — 图表轴标签改走 HTML 层，固定 12px / font-weight 500：根因是 `.pie svg{width:100%}` 配 `viewBox`，SVG 等比缩放会把 `<text font-size="12">` 一起放大，宽面板上轴字能到 20 多 px。现在 y 轴（含双轴图的右轴）渲染成滚动区**外面**的 HTML 列，横向滚动时钉住不动；x 轴在滚动区**里面**跟着图一起滚；坐标一律用 viewBox 像素换算成百分比，SVG 怎么缩放都对得齐网格线。图例移到 `.chart-block` 根下——放进 flex 行会把 y 轴列撑高、刻度按 SVG 高度换算的百分比就全错位。`netWorthChart` / `netWorthDualChart` / `multiLineChart` 三张图一起改，`pad.l` 从 74–82 收到 12（轴不占 SVG 内部空间了）。
- 0.9.6 — 月度明细不再重复概览那五个大数（总资产 / 总负债 / 净资产 / 灵活资金池 / 被动收入）：`renderMonth` 去掉 `heroStats(m)`，首屏直接进「资产明细」表——那张表本来每条都有市值与环比，合计再摆一遍只占掉首屏。概览 tab 与 HTML 报表（`renderBody`）照旧保留大数。
- 0.9.5 — 开发脚本去数据化 + 隐私闸门升级：① 三个回填/种子脚本（`seed` / `backfill` / `backfill-cash-orig`）和 `migrate` 里的真实资产、机构名、逐条金额、房贷、收入、个人目录，全部搬进 gitignore 的 `scripts/data/local.json`，仓库只提交同结构的 `scripts/data/local.example.json`（一眼假的占位数据 + 字段说明）；读不到本地文件就明确报错提示复制模板，不拿占位数据静默跑。② 隐私黑名单也外置到 `scripts/privacy-blocklist.local.json`，读不到就**非零退出**（原来只降级提示，扫不了真实数据的「通过」是假通过）。③ 新增 `npm run check:repo`：用 `git ls-files` 拿全仓库跟踪文件清单逐个扫，外加本包会打进包的 `dist/` 产物，命中即失败——这才是「能不能 push」的闸门；`check:privacy` 只管包内那几处。两者共用 `scripts/lib/privacy-scan.mjs` 一套规则：家目录绝对路径里的用户名、真实机构/持仓名、真实金额；`/Users/me`、`/home/user` 这类明确占位符不算泄漏。④ 仓库根加 `.githooks/pre-push`，`git config core.hooksPath .githooks` 启用后 push 前自动跑一遍。顺带清掉仓库里几个把个人绝对路径写死的文件（两个包的 tsconfig 类型映射改指向 node_modules、两篇验证文档与 finch-chan 的音频脚本改成相对/`~/` 写法）。历史提交里的旧数据不在本次范围，重写历史另行决定
- 0.9.4 — 隐私整改（fapp 会随包分发，里面不该有任何一项能对上真实账户）：① `skills/family-finance/SKILL.md` 的三个示例换成一眼是假的占位（示例券商A / 示例股票A 00700 / 示例银行B 外币现金 HKD / 示例小区 88 平 8880000），真实机构名与真实持仓金额全部下线；② README 的 0.7.0 对账明细改成口径描述（「2 条对不上并单独列出待人工核对，金额与具体账户略」），真实原币/汇率/总资产数字从 README 移除；③ `settings.exportDir` 的 default 改成空字符串，走 0.7.8 的兜底：先在用户选择的目录（或私有 `reports/`）里建目录，不再写死某个人的绝对路径；④ `metrics.ts` 注释里的示例数字换成中性值。另加 `check:privacy`（并入 `prepublishOnly`）：对 `dist/`、`src/`、`skills/`、`package.json`、`README.md` 扫三类东西——家目录绝对路径里的用户名、真实机构名清单、禁止出现的真实金额清单，命中就非零退出——后两类清单本身不入库，放在 `.gitignore` 掉的 `scripts/privacy-blocklist.local.json`，仓库里只留一份空的 `.example` 模板（把真实机构名当黑名单写进入库的检查脚本，等于又漏一次）；没有本地清单时只做通用检查并明确提示；顺带断言 `files` 白名单就是 fapp 该含的那几项（`package.json` + `dist/` + `skills/` + `icon.png` + 脱敏后的 `README.md`）。以后 changelog 手滑写进真实数字会被当场拦住
- 0.9.3 — 小程序图标定稿：铜钱方孔里长出一棵树（钱生钱、长期养着），512×512 存为 `icon.png`，Toolcase 与面板启动器里不再用默认占位图。
- 0.9.1 — 顶部橙色提示收语气：① 集中度类（「单一标的…超过 25% 阈值」「不动产…集中度偏高」）加进 `QUIET_WARNINGS`，面板与报表都不再显示——那是投资配置观点，不是数据异常；`m.warnings` 里照旧保留给 AI。② 剩下真正该提示的（房贷缺月供、N 条未确认、本月没有资产/负债记录）改成中性陈述、一行一条的次要文字（`--fg3`、11.5px、无底纹无图标，`·` 起头），位置从首屏顶部挪到 KPI 下方，不再抢视线；文案只说缺什么、影响什么（「房贷没填月供，安全线暂时算不出来」），不下结论。③ `warningsBox` 相应改名 `dataNotes`，`.warn-box` 橙底样式删除，改用 `.notes` 列表
- 0.9.0 — 修「拉不到股价」：① 资产新增 `code` 列（腾讯格式 `hk00700` / `usNIO` / `sh600519`），老库启动时 `ALTER TABLE` 幂等补列；`family_finance_snapshot` 的 assets 支持传 `code`，同步股价优先用它，`guessCode` 只做兜底。② `guessCode` 改健壮：名字任意位置认 `hk/us/sh/sz` 前缀代码，或独立的 4-5 位数字；去掉写死的美股白名单（`\bNIO\b` 对 `usNIO` 永远不匹配，列表也追不完）。③ 结果分得清三种情况并在工具返回与面板 toast 里说明：没有可同步的代码（附跳过的资产名）/ 请求了 N 个但接口一条没返回 / 抓到 N 条。④ 行情页说清分红是人工/财报口径（`family_finance_sync` 的 `dividends` 入参），同步不会带出来；股价空态提示先补 `code`。⑤ SKILL.md 补股票录入口径：`code` + `qty` + `price` + `unit` 必须齐，不许把股数写进名字（附反例）
- 0.8.2 — AI 改完数据面板自动刷新（Bridge 推送，不轮询）：`ctx.ui.onDidOpenPanel` 把活的实例收进集合、`onDidDispose` 才移除；`snapshot` 的 save/patch/remove 与 `sync` 成功后广播 `{type:'data-changed', month, at}`，`postMessage` 偶发失败只吞掉不摘句柄。面板不可见（`panel.visible === false`）时先记账，`onDidChangeVisibility` 变可见补推一次，省掉无谓渲染。面板侧 250ms 防抖合并连续写入（AI 一次连打几个 patch 只刷一次），自动刷新走「静默刷新」：不加 `aria-busy`（不压暗）、不清空已渲染内容（不会白屏）。刷新请求带的是面板自己的 month/tab/slug，加上原有的 scrollTop / window.scrollY 接回，选中的月份、产品、左栏开合、滚动位置、隐私遮罩都保持不变；月份被删时后端按最近一个月回退。SKILL.md 里补了一句「写完不用管面板」
- 0.8.1 — 带上打包 Skill `skills/family-finance/SKILL.md`（`contributes.skills: true`，`files` 加 `skills/`）：`systemPrompt` 不动（索引每次请求都付费），细节全放 Skill，模型 invoke 后才花 token。内容按真实代码写：标准录入流程（先 `list`/`get` 再 `save`/`patch`，改单条用 patch 不整月覆盖）、七个 `cls` 各自放什么、`liquidity`/负债 `type`/收支 `nature` 的枚举、slug 规则（`account::name`，跨月必须复用）、原币口径（`unit`/`qty`/`price=1`/`fx`，`valueCny` 以录入时为准、绝不用今天的 fx_rates 反推）、留空规则、被动收入与房贷安全线依赖哪些字段、行情只在用户明确要求时同步、报表目录与文件名，以及三个可照抄的例子（整月盘点 / 改一条市值 / 补一笔外币现金）。另加 `scripts/check-skill.mjs`（`npm run check:skill`，已并入 `prepublishOnly`）对着 `src/types.ts` 与三个工具的 inputSchema 校验：枚举值、资产/负债/快照字段、`action=xxx` 是否真实、JSON 示例里有没有编出来的字段、frontmatter 的 name 是否与目录一致——17 项全过
- 0.9.2 — 空库那四张引导卡片点击时，除了提示语还把打包 Skill 的引用一起填进对话框：拼成 `/family-finance <提示语>`（Composer 的行内 skill token 语法：行首或空白后的 `/名字`，名字限 `[A-Za-z0-9._-]`，后面必须跟空白），渲染出来是「技能 chip + 一句话」，那边的 AI 就会直接 invoke `family-finance` 这个 Skill，不用自己摸索；token 放句首、用户还能自己改后面的正文。老版本 Finch 没有 `fillText` 时，toast 里改成一句人话「让 AI 用 family-finance 这个技能录入：」，不放渲染不出来的假 token。`SKILL_ID` 在 `render.ts` 里声明，`check:skill` 会校验它与目录名、SKILL.md 的 `name` 三者一致，并校验拼出来的 `/名字` 能被 Composer 的 token 正则解析
- 0.8.0 — 空库首屏（全新安装、一个快照都没有）：① 概览不再只有一句「先在对话里让 AI 录入」，改成四张可点击的引导卡片（固定资产 / 投资资产 / 现金存款 / 负债），每张给标题 + 一行说明 + 一句带 xx 占位、能照着填的提示语；点卡片调 `window.finch.composer.fillText(text, { mode: 'append' })` 把提示语写进对话框（先探测 API 是否存在，老版本 Finch 没有就退回页面内 toast 摊出文案让用户复制，toast 扁平无阴影、可选中）。卡片配色全部走皮肤变量、只有 1px 描边。② 没有任何快照时月份选择器整块隐藏（不留空的「—」）。③ 「同步行情」在空库时禁用并带 tooltip「先录入一个月的资产快照再同步：没有资产，行情用不上」；行情页在汇率/股价/分红都为 0 条时改成一句正经空状态（区分「从没同步过」与「同步过但没取回数据」），不再摆三张空表和 0 条数字。④ 顺带确认（不改代码）：`fx_rates` 只有 `Db.saveFx` 会写，而它只被 `sync.ts` 的 `fetchFx` 调用、`fetchFx` 只经由 `syncAll`（面板「同步行情」按钮与 sync 工具），安装/迁移都不写这张表——所以全新空库的 `fx_rates` 必定是空的，那边显示的汇率条数只能是用户自己点同步抓的
- 0.7.8 — 删掉仓库里那份过期的独立 `finch.json`：它和 `package.json#finch` 双写已经飘了（没有 `contributes.iconPacks`，还留着早就删掉的「重新读取快照」按钮）。npm 打包本来就不带它，但手工打 `.fapp` 时会被一起装进去，而独立 manifest 优先，导致新机器上 `ctx.icons.register('family-finance')` 报「must be declared in manifest contributes.iconPacks」、工具栏图标全没。现在只保留 `package.json#finch` 一份，fapp 内容固定为 `package.json` + `dist/` + `README.md`。
- 0.7.7 — 窄态展开按钮的默认图标改回三条杠菜单（lucide `menu`）：按钮里叠两颗图标绝对居中，收起显示菜单、展开换成 chevron-down 指向下，两者交叉淡入淡出（200ms）；之前 0.7.2 把收起态做成旋转 -90° 的 chevron，看着不像“打开列表”。
- 0.7.6 — ① 面板第三个 tab「单品跟踪」改名「资产详情」（只改展示文案，`data-tab="track"` 等内部标识不变）。② 报表导出目录不再写死个人路径：配置目录建不出来时（换机器、默认值指向别人家目录）退回小程序私有目录下的 `reports/`，并记一条 warn，不让工具直接报错。③ 开始提供 `.fapp` 离线安装包（标准 ZIP，`package.json` 在根 + `dist/` + `finch.json` + `README.md`，无运行时 `node_modules`），双击或拖进 Finch 主窗口即可安装；装完默认是禁用且不给权限，需在 Toolcase 里确认权限并启用。
- 0.7.5 — ① 内容区到固定导航的间距减半：那 32/48px 是「body 让位多垫的 16 + `#app` 的 16（+ 行情首个 section 自带的 16）」叠出来的，现在 body 只让出 `--head-h`（不再 +16），间距统一由 `#app{padding-top:16px}` 出，`#app>.section:first-child{margin-top:0}` 收掉行情那个多余的上边距；`--head-fade` 从 20 收到 16，正好等于这段间距，内容从渐变下沿开始。实测四个 tab 到导航底边都是 16px（原来概览/月度/单品 32、行情 48）。② 导航区加「滚动才出现」的 1px 下边线：`.sticky-head::before`（`color-mix(--ui-border 65%, transparent)`、`pointer-events:none`），`opacity` 走 `--head-line` 变量，滚动前 40px 内按距离从 0 渐显到 1，过渡 160ms，滚回顶部淡回去；`z-index:2` 画在 `::after` 那条渐变之上（渐变仍是 z auto），两者互不遮挡。实测 scrollY 0/20/320 时 opacity 0/0.5/1，回顶回到 0。③ 分组表头三处微调：图标改用 `currentColor` 继承标题的分类色（不再单独维护 `--fg3`/强调色映射，实测每组图标色与标题色完全相同）；图标 `stroke-width:1.8`（只作用于 `.agh-ic`，工具栏那几颗 eye/eye-off 与按钮里的 chevron 仍是 2）；表头底色从 `--bg3` 再往页面底色混一半（`color-mix(--bg3 50%, --bg)`，实测从 srgb 0.9335 提到 0.9667，淡了一半但仍和白色行背景有别）
- 0.7.4 — 宽态单品列表的上下淡出改成「叠加渐变」，不再用 `mask-image`：mask 裁的是元素自身，会连不透明底色一起裁成半透明，淡出带里必然透出后面的内容（和 0.6.2 窄态浮层那次同一个根因）。现在列表里放两片 `.alist-fade`（`position:sticky`，跟着滚动口钉住不跟着内容走），渐变从 `--card` + `--bg` 两层一起淡到透明，盖在内容上面——内容「淡进底色」，没有裁切所以不会透底；`z-index:0` 让它们压在行上面、又低于 sticky 分组表头（`z-index:1`），表头始终清晰；`pointer-events:none` 不挡点击。顶部那片落在表头下沿（表头高度实测写进 `--agh-h`），只在该端还有内容被截断时才显示（沿用原来那套 top/bottom 判断），到底/到顶自动收起，过渡 150ms。窄态浮层照旧什么都不挂。实测：宽态列表 `maskImage` 为空、顶部/中间/底部三态 class 正确、拿掉渐变前后同一块 16px 带的像素不同（证明真的盖在内容上），窄态浮层 `display:none` + 无 mask
- 0.7.3 — 顶部固定 tab 行加上下 12px 内边距（`.sticky-head` padding `0 16px` → `12px 16px`），tab 不再贴死上下边缘；高度仍由 ResizeObserver 实测写进 `--head-h`，占位和宽态左栏停靠自动跟上。
- 0.7.2 — 四件事：① 单品跟踪的展开按钮改成正方形：`.fbtn.track-toggle` 28×28（= 标题行高，实测行高仍是 28px 没被撑高），图标 18px 不变。② 产品列表的分组标题按 cls 加 lucide 图标（面板没有 React，路径逐条取自 lucide-static 1.61.0 内联进 `src/icons.ts`）：不动产 home、股票 trending-up、固收/理财 landmark、基金/私募 chart-line、保险 shield、现金 wallet、债权 hand-coins；12px、颜色 `--fg3`，含选中项的组换成 `--accent`。负债不是资产分类（负债详情单独渲染），所以没用 minus-circle。③ 展开按钮里只剩一颗 chevron-down：收起时 `rotate(-90deg)` 指向右、展开时回正指向下，`transform + opacity` 过渡 200ms ease（实测收起 matrix(0,-1,1,0,0,0)/opacity .7，展开回正/opacity 1）。④ 顶部 tab 区按用户要求改成 `position:fixed`：`left/right:0` 自适应宽度，高度用 ResizeObserver 量出来写进 `--head-h` 给 body 让位（`padding-top: calc(--head-h + 16px)`，实测 32+16=48），下沿加 `::after` 20px 渐变（`--bg` → 透明）把滚上去的内容淡掉；宽态左栏的停靠位置改成 `calc(--sticky-bottom + --head-fade + 8px)`，实测滚动 1320px 后 tab 区 top 0/底 32、左栏顶 60、与渐变之间留 8px。隐私遮罩照旧连 tooltip 一起遮（实测「原币 HKD ----,----」），图标是 SVG 不含数字
- 0.7.1 — 顶部 tab 行去掉 16px 间距，仍然是 sticky、没有换 fixed：`.sticky-head` 从 `top:-16px` + `padding-top:16px` 改成 `top:0` 且去掉 padding（高度 48→32），滚动时 tab 行贴在面板最上沿（实测 stuck 后 `top:0`、底 32），静止时距顶 16px（就是 body 的内边距）。`--sticky-bottom` 改成读 computed `top` 再与高度相加，不再写死 16——宽态左栏的停靠位置因此没变（值仍是 32，左栏顶 40、与 tab 行间距 8px）。没换 fixed 的依据：面板的滚动容器就是文档（`scrollingElement` = HTML，body/html 的 overflow 都是 visible），`.sticky-head` 的祖先只有 body，没有 overflow/transform/contain 会截住 sticky，滚动后实测它确实贴住 0
- 0.7.0 — 现金类补「原币 + 币种」，数据模型按股票那套口径：`unit`=币种、`qty`=原币金额、`price`=1，新增 `asset_values.fx` 存**录入时实际用的汇率**（老库启动时用 `PRAGMA table_info` 判断后 `ALTER TABLE` 幂等补列）。`valueCny` 一个字都没动——历史值是用户当时汇率折算的结果，绝不用今天的 `fx_rates` 反推覆盖；`fx` 就是 `valueCny ÷ qty` 反推出的那次汇率。录入侧 `family_finance_snapshot` 的 assets 新增 `fx` 参数，现金可带 `unit/qty/price=1/fx`，不传就按纯人民币处理。回填脚本 `scripts/backfill-cash-orig.mjs` 只处理 2026-11，原币取自「家庭资产盘点.xlsx / 家庭资产负债表 - 总资产详情」的「价格(指导价/外币)」列，跑完打印逐条对账（原币 × 汇率 vs valueCny、差额、与市场汇率的偏差）：12 条全部回填，10 条与市场汇率一致，2 条对不上并单独列出待人工核对（一个 HKD 账户的折算汇率低了约 98%，另一个 HKD 账户低了约 11%，金额与具体账户略）。原样保留没有硬凑——历史 `valueCny` 是用户当时的记账口径，不拿今天的汇率覆盖。展示以人民币为主数值，原币/汇率走 `data-tip` 悬停提示（面板月度明细的市值列、单品跟踪左栏条目、报表「本月产品变动」的条目），不占行高（实测带与不带 tooltip 的行都是 37px）；没有原币的条目（含人民币现金）保持不显示；隐私遮罩会连 `data-tip` 一起遮（实测悬停显示「原币 HKD ----,----」）
- 0.6.2 — 三处：① 宽态左栏 sticky——`.split.wide .tdrop` 改 `position:sticky`，页面滚动时产品列表钉在吸顶 tab 行下面；偏移不写死，`dashboard.html` 用 `ResizeObserver` 量 `.sticky-head` 的高度写进 `--sticky-bottom`（`top: calc(var(--sticky-bottom) + 8px)`），实测滚到 1752px 时列表顶 40、tab 行底 32，间距正好 8px。② 浮层不再用 mask 淡出：mask 会把浮层自身连同不透明底色一起裁成半透明，底下那排内容必然透出来；现在窄态浮层一个 mask 都不挂（分组表头本来就 sticky），宽态它在流里时仍照旧淡出，表格/图表/年份条的内联 mask 不变——宽→窄切换会清掉残留的内联 mask（实测 wide `maskImage:has` → narrow `none`）。③ 浮层顶端与它盖住的 KPI 卡片顶对齐：`.alist` 的 `top` 从 6px 收到 0（`.tdrop` 紧跟在标题行下边距之后，0 就是卡片顶线），实测列表顶与卡片顶差 0px，没有补偿值
- 0.6.1 — 窄态的展开按钮从 tab 行右侧挪到详情标题行最左侧（色点之前），tab 行恢复成只有 tab + 月份选择器；浮层改成从标题行下方展开（标题行独立成 `.tname-row`，`.tdrop` 紧跟其后），宽态仍是两栏常驻、按钮不出现。其余不变：不透底、`.alist` z-index 15、18px 图标、内联 mask 淡出。实测 380 宽：按钮 34×21、图标 18px、列表顶部距标题行底 18px 且始终在吸顶 tab 行（底 101）之下；1000 宽：按钮 `display:none`，列表 248px 且与标题行顶端对齐，右栏 704px
- 0.6.0 — 单品跟踪四件事：① 展开按钮挪到 tab 行右侧、18px（同一颗按钮 ☰/« 切换），下面那行「☰ 2026-11 · 39 项」整行删掉，窄态省掉 39px；② 浮层透底的真因是宿主皮肤给的 `--card` / `--bg3` 带 alpha（用玻璃 token 实测 `--card` 只有 0.887 alpha），列表改成先垫一层不透明 `--bg` 再盖卡色，分组表头同样处理并去掉失效的 `backdrop-filter`——实测「列表压在标题上」与「标题隐藏」两块截图逐像素一致；③ 层序：`.alist` 的 z-index 从 70 降到 15，压在吸顶 tab 行（20）之下——旧的 70 只在 `#app` 淡入结束后才会盖住 tab 行（实测 z70 时 tab 行中心点上是列表，z15 时是 tab 行）；④ 两态布局：≥760px 左右两栏常驻（左栏 248px 列表、右栏吃剩余宽度、没有开合按钮），<760px 左栏收起、tab 行 ☰ 展开浮层，resize 跟着切。阈值 760 是实测的：左栏 248 + 间距 16 + 页面留白 32 = 296，右栏要有 464 才够两张 KPI 并排、走势图与逐月表格都不横向滚；⑤ 历史汇总快照不再挂那条橙色提示条（概览与导出报表同一处），口径说明保留在「大类走势」的副标题（历史汇总口径 · 覆盖 46 个月）——`m.warnings` 里仍有这条供工具返回给 AI，`source` 字段与被动收入/集中度的留空规则都没动
- 0.5.9 — 修导出报表自动打开：`ctx.browser.open()` 只收 http/https，传 `file://` 会直接抛“only supports HTTP and HTTPS URLs”，导致报表落盘了但打不开。改用 `ctx.ui.openFilePreview(file, { htmlPreview: 'browser', fullscreen: true })`——Finch 原生文件预览对 HTML/HTM 默认就是浏览器渲染，不需要另起本地 HTTP 服务把文件“洗”成动态 URL
- 0.5.8 — 边缘淡出改回内联 mask-image（0.5.7 的 class 版撤掉）：容器有可能两轴同时被裁（`.table-wrap` 在窄面板就是这样），只有内联才能把纵向和横向两层渐变按 `intersect` 合成，切 class 表达不了这种组合。渐变仍由 JS 按实际溢出与滚动位置生成（上/左 12px、下/右 16px，与 ScrollArea 同一套停靠点），没溢出就清空 mask；`render.ts` 里那几条 `.sc-fade-*` 规则一并删掉。行为与 0.5.6 完全一致
- 0.5.6 — 扁平化 + 滚动区域边缘淡出。所有用于「抬升」的阴影都删掉（`.section` / `.card` 及 hover / headline 渐变卡 / `.alist` / `.report-header` / `#tip` / 月份浮层），只靠 1px 描边分层，`--shadow` 变量与深色主题那条定义留着但没人用了；图表圆点的 `stroke:var(--bg2)`、`.dot` 的发丝内描边、`.tab.on` 这类 finch-ui 控件态不算抬升阴影，保留。滚动容器（`.alist` / `.table-wrap` / `.chart-scroll` / `.mp-years`）照 finch-ui 的 ScrollArea 用 `mask-image` 渐变做淡出，不铺遮罩层：`ResizeObserver` + `scroll` 动态算，滚到顶只留底部淡出、滚到底只留顶部、中间两头都留，上/左 12px、下/右 16px；没溢出的容器一个 mask 都不写（实测短表格 `mask-image:none`，横向溢出的表格与 11 年月份条各自只挂该方向的一层）。浅色/深色四个 tab 实测 computed `box-shadow` 全为 `none`
- 0.5.5 — 单品跟踪的产品列表做成真浮层：`.alist` 不再是 `.tleft`（工具条）的子元素，改挂在工具条正下方那个 0 高度锚点 `.tdrop` 里，`position:absolute` + `z-index:70` 写在浮层自己身上（`width:min(320px,92vw)`、`max-height:min(60vh,540px)`），展开时盖住详情、不推走任何内容，`.tright` 始终满宽；`.tleft` 只留一行工具条、不再 sticky。点列表外面或按 Esc 收起（按钮补 `aria-expanded`）。实测（Chromium 900/380/300 宽）展开与收起的 `.tright` 位置尺寸和页面高度完全一致，浮层 6px 贴在工具条下方、9/9 采样点压在卡片之上
- 0.5.4 — 卡片 / section 底色改浅：实测当前皮肤（简白）`bg-elevated` #f0f1f3 比 `bg-main` #fff 还深，拿它当卡底就是“卡片比页面暗”。`--card` 从混 50% 收到 25%（#f8f8f9 → #fbfbfc），`.section` / `.alist` / 表头 / `.warn-box` 统一改用 `--card`；页面底改用 `--ui-bg-root`。另：`--bg3`（表尾行 / 进条底 / 分组表头）不再用 `--ui-bg-hover`——那是交互遮罩色（本质是个 #000 透罩），当背景用会发脏，改成 `color-mix(in srgb, var(--fg) 6%, var(--card))`（≈#ededee）
- 0.5.3 — 单品展开的产品列表不再用浮层：`.alist` 从 `position:absolute` 改回流内（`margin-top:6px`、`max-width:min(360px,100%)`、`max-height:min(56vh,520px)`），展开时往下推、把详情卡片顶下去，不靠 z-index 去压 `position:relative` 的 `.card`（浮层叠层在面板里会被卡片挡住，只露出顶部一截）。`.tleft` 也不再 sticky，只留一行工具条
- 0.5.2 — 隐私开关换回眼睛图标：Finch 内置 lucide 确实没有 `eye` / `eye-off`，但不必用 `toggle-*` 凑数——manifest 声明 `contributes.iconPacks: [{id:"family-finance"}]`，`activate()` 里 `ctx.icons.register(packId, icons)` 把按 lucide v0.556 路径写的 SVG 注进去，工具栏用 `ext:family-finance/eye-off` 引用（同扩展内也可用裸 iconId）。新增 `src/icons.ts` 存 SVG 与 `iconRef()`
- 0.5.1 — 月份选择器去掉选中月份右上角的「当前」小字（选中态已经是实心蓝底，不需要再标一遍）
- 0.5.0 — 单品跟踪重排：`.split` 改成单列，左栏不再占 244px 布局宽度。`.tleft` 只留一行工具条（展开/收起按钮在左侧 + 月份项数）粘在顶栏下，`.alist` 改成绝对定位的浮层下拉（`width:min(300px,92vw)`、`max-height:min(62vh,560px)`）盖在详情上，右栏 `.tright` 永远 `width:100%`，不再挤压内容。另外给 `.grid` 和 `.grid>*` 补 `min-width:0`，防长数字/表格撑宽 auto-fit 轨道导致卡片比容器还宽
- 0.4.9 — 卡片底色浅一半：新增 `--card: color-mix(in srgb, var(--bg2) 50%, var(--bg))`，`.card` / `.hcard` / headline 渐变 / primary 渐变全部改用它。之前卡片直接用 `--bg2`（elevated），在 Finch 浅色下偏灰太重；往页面底色混 50% 就是「浅一半」，深色主题下往更深的页面底走，方向同样对
- 0.4.8 — 隐私开关图标从 `eye-off` / `eye` 改成 `toggle-left` / `toggle-right`：Finch 只认内置图标注册表（folder / file-text / wallet / toggle-left … 那一份），未注册的名字不会回退成 lucide，直接把 `eye-off` 字符串渲染到工具栏上
- 0.4.7 — 单品跟踪窄宽度适配：面板宽 <900px 时左栏自动收起，`.thead` 上留一个展开按钮（`.tdock`），展开后 `.tcollapse` 可手动收起（手动选择优先于自动判断，窗口缩放会重新判定）；堆叠布局下左栏不再锁 `100vh`，列表最多占 44vh。修了月份浮层溢出：`.mp` 只有按钮那么宽却 `position:relative`，268px 浮层 `right:0` 直接顶出页面右边导致整页横向滚动（KPI 卡与逐月表看着被截断），改成相对 `.tabbar-right` 定位
- 0.4.6 — 工具栏加隐私开关（`eye-off` / `eye`）：默认闭眼，面板上所有具体数值替成 `----`（月份等纯日期不动，悬停 tooltip 一并遮），点开才显示；每个面板实例独立、不持久化，重开又是闭眼。同时修了个根因：manifest 工具栏的 `finch:menu` 只发给页面、不会转发给后端，之前导出按钮在后端里等 `itemId` 永远等不到，现在由页面转 `type:'export'` / `type:'privacy'` 给后端
- 0.4.5 — 工具栏只留导出按钮（去掉「重新读取快照」，面板切 tab / 切月份本来就会重读）；导出后直接 `ctx.browser.open(file://…)` 在内置浏览器全屏打开报表，不再只弹 toast；面板整块重渲染前记下 `.alist` 与页面滚动位置、渲染后接回，修掉点左栏底部产品时列表跳回顶部
- 0.4.4 — 单品跟踪：只有一个月数据时不再渲染「趋势待形成」的虚线空框，直接不输出「市值走势」这一块（下面本来就有逐月记录表，空框只是占位）
- 0.4.3 — 月份按钮从 `.fbtn.outline.sm` 改为 `.fbtn.ghost.sm`：顶栏上挂个描边胶囊太突兀（跟左边已经无底的分段 tab 打架），改成无描边、hover / 展开时只给一层背景色
- 0.4.2 — finch-ui 只给小程序面板用：拆出 `PANEL_CSS`（= finch-ui style.css + 共用样式），HTML 报表回到原来的 `CSS`，不再带那 76 KB Tailwind（报表从 128 KB 回到 52 KB）。token 改写成 `var(--ui-*, var(--finch-*, 字面量))`：面板里 `--ui-*` 存在以 finch-ui 为准，报表里 `--ui-*` 不存在，自然落到 `--finch-*` / 字面量，一份 token 两边各自生效
- 0.4.1 — 单品跟踪左栏锁在视口内：`.tleft` 改为 `max-height:calc(100vh - 120px)` 的 flex 列（sticky top 104px + 底部留白 16px），`.alist` 用 `flex:1;min-height:0` 填满剩余高度并在内部滚动（加 `overscroll-behavior:contain` 避免滚到底带动整页）。之前只 sticky 不限高，产品多时列表会一直顶出屏幕
- 0.4.0 — 基础 UI 对齐 [finch-ui](https://github.com/finchtoys/finch-ui)：把 `@finchtoys/ui/style.css`（预编译 Tailwind，约 76 KB）作为 devDependency 经 esbuild `--loader:.css=text` 打进 bundle，面板与 HTML 报表共用。token 层从直读 `--finch-*` 改为走 finch-ui 的 `--ui-*`（`--ui-*` 本身就是 `var(--finch-*, fallback)`，所以宿主注入时跟随主题与自定义皮肤，报表单独用浏览器打开也不会裸奔）；新增 `.fbtn`（Button 的 primary / secondary / ghost / outline / danger 与 sm 21px / md 28px / lg 36px 三档，尺寸与圆角逐条抄自库里的 `classes.ts`）；tab 从下划线式改为分段控件（inset 容器 + 选中胶囊）；月份选择器与同步按钮改挂 `.fbtn.outline.sm` / `.fbtn.primary.sm`。未引入 React / lucide，面板仍是零运行时依赖的字符串渲染
- 0.3.9 — 去掉概览底部单独的「同比收益率」图：净资产趋势已经是双轴图（右轴就是同比 %），单独再画一张重复
- 0.3.8 — 修复「同步行情」按钮在非行情 tab 也显示（`.sync-wrap` 的 `display:inline-flex` 盖过了 `hidden` 属性，补 `[hidden]{display:none!important}`）；最后更新时间改到按钮左侧；月份与同步按钮收小为 md 尺寸；概览五数字改为两排 flex，第二排两个自然落在第一排三个的间隙上（同时清掉一行无效 CSS）
- 0.3.7 — 流动性分层分段条只给两端圆角，中间段改为直角（每段各自 `border-radius:99px` 会在段与段之间鼓出缺口）；为 0 的分段不再占位；分段改为共用悬停气泡，显示金额与占比
- 0.3.6 — 面板顶栏重构：去掉「只读视图」提示行，月份选择器移到 tab 右侧并改为自绘年 + 12 月宫格（原生 `select` 的下拉在面板 iframe 里会被裁切，导致概览无法切月）；单品跟踪共用同一个选择器，左栏不再重复放一个；行情 tab 右侧新增「同步行情」按钮，旁边显示最后同步日期；概览顶部五项（总资产 / 总负债 / 净资产 / 灵活资金池 / 被动收入）改为无卡片大数字，上三下二居中；净资产趋势与同比收益率合并为双轴图（左轴金额、右轴同比 %）；同比收益率图移到「大类走势」之后；资产负债比与总资产结构等高；单品列表改为自适应高度；卡片间距加大
- 0.3.3 — 金额统一带货币单位与千分位：万口径 `￥1,234.5 万`，元口径 `¥12,345,678.00`，负数 `-￥5.2 万`；新增 `fmt.swan` / `fmt.syuan` 统一处理环比、区间变动、缺口等带符号数值
- 0.3.5 — 报表与面板视觉整体重做：统一 `section()` 小标题与 `emptyState()` 空状态，颜色收敛为 `CLASS_COLORS` 单一来源并全面改用主题变量（跟随 Finch 配色，报表内置 `prefers-color-scheme: dark`）；卡片加层次与悬停反馈，表格包 `table-wrap` 支持窄面板横向滚动；净资产曲线 tooltip 增加「去年同期」对照，饼图扇区与热区可键盘聚焦（`tabindex` + `focusin`），触屏改为点按唤起 tooltip；单品列表补 `role` / `tabindex` / `aria-current`
- 0.3.4 — 千分位改手写正则分组：Electron 内置 Intl 不带完整 ICU，`toLocaleString` 在小程序运行时不输出分隔符
- 0.3.2 — 资产健康度从横向进度条改为大数字卡片（与顶部 KPI 同一栅格），红黄绿用左边框 + 数字颜色区分，判定口径悬停显示；清理无用的进度条样式
- 0.3.1 — 所有图表支持鼠标悬停：曲线图按整列划分透明热区（不用瞄准细线），气泡跟随鼠标显示月份 + 各系列数值；饼图扇区显示金额与占比。面板与独立 HTML 报表共用 `TIP_JS` 同一实现
- 0.3.0 — 单品跟踪改为两栏：左栏月份选择器 + 按分类分组的产品列表（带市值），右栏单品详情（当月 / 环比 / 区间变动 / 成本价 + 曲线 + 逐月记录）。详情只算到选定月份，顶栏月份在该 tab 置灰，避免两处不一致
- 0.2.2 — 图表适配宽度：去掉 `preserveAspectRatio="none"` 的压扁，viewBox 放大到 900×320，轴标字号 10→14，图例移到图下方；资产结构改环形图。新增「大类走势」（历史汇总口径 46 个月）与「分类走势」（逐笔明细口径）分开，避免口径切换造成的假断崖
- 0.2.1 — 移除临时诊断工具
- 0.2.0 — 迁移到 SQLite；行情同步；面板改为四 tab（概览 / 月度明细 / 单品跟踪 / 行情）；新增资产健康度与同比收益率图
- 0.1.0 — 数据层、指标引擎、只读面板、HTML 报表；2026-11 种子快照
