# finch-dataview v0.1.0 · 验证记录

对应设计文档：[`dataview-design.md`](./dataview-design.md) §10 验收标准。
日期：2026-11-25 · 环境：macOS（Apple Silicon）、Finch 1.8.2(2895)、Node 24.16.0、Chromium 156（Playwright 1.64.1）

所有数字都是本机实跑结果；没测到的写在最后，不估算。

---

## 1. 验收标准逐条

### ① `npx @finchtoys/minitools doctor .` 通过

```
Finch mini tool: Data Tables
  id:      finch-dataview
  version: 0.1.0
  main:    dist/index.js
  permissions: filesystem=readwrite（启用时会向用户展示）
✓ No issues found.
```

### ② `npm run build && npm pack` → tarball 安装 → Toolcase 可启用

- `npm pack` 产物 45.3 kB（解包 172.7 kB，10 个文件）：`dist/index.js`、`dist/panel.{html,css,js}`、`i18n/{en-US,zh-CN}.json`、`skills/dataview/SKILL.md`、`icon.png`、`package.json`、`README.md`。**没有** `src/`、`tsconfig.json`、`node_modules`。
- 安装目录 `~/.finch/extensions/finch-dataview` 实测 192 KB，与 tarball 内容一致。
- `npx @finchtoys/minitools remove finch-dataview` → `add /tmp/finch-dataview-0.1.0.tgz` 走的是真实产物路径，不是目录拷贝。
- 启用后运行时报告 `enabled: true`、`tools: [{ name: "dataview", title: "Data Tables" }]`。

实测发现并修掉的一个真问题：`settingsMenu` 一开始写在 `finch.settingsMenu`（根层），doctor 不报错，但宿主拒绝加载并报
`settings menu is not declared in manifest contributes.settingsMenu`。正确位置是 `finch.contributes.settingsMenu`；修正后 `MiniTool reload` 一次即恢复，`error` 字段消失。**doctor 不覆盖这一条，只能靠装完看运行时状态。**

### ③ AI 侧：建表 → 写 5 条 → 视图查询 → 改一条 → 删一条（进 `.trash`），全程不碰文件

用 `finch` CLI 驱动**真实 Finch 运行时**（不是测试桩）跑的一轮，会话 `24482bf2…`：

| 步骤 | 结果 |
|---|---|
| `status` | tablesRoot = `~/.finch/extension-data/finch-dataview/tables`，建表前 0 张表 |
| `create` | 表 `acceptance-check`，4 列（title/status/version/stars）+ 视图 `published` |
| `upsert` ×5 | `markdown-editor`、`todolist`、`image-gen`、`dataview`、`skin-studio` |
| `query view=published` | 2 条 |
| 把 `todolist` 改成 `status=Published` | 再查 3 条；`version`/`stars` 仍在（合并写生效） |
| `delete skin-studio` | 文件出现在 `tables/.trash/acceptance-check/skin-studio-2026-11-25T08-48-47-639Z.md` |

落盘证据（真实文件，已核对）：

```markdown
# tables/acceptance-check/_table.md
---
name: 验收清单
columns:
  - key: title
    label: 名称
    type: text
    required: true
  - key: status
    label: 状态
    type: select
    options: [Draft, Published]
  - key: version
    label: 版本
    type: text
  - key: stars
    label: Star 数
    type: number
views:
  - id: published
    name: 已发布
    filter:
      status: Published
description: 数据表小程序验收用清单
---
```

```markdown
# tables/acceptance-check/todolist.md（只改过 status）
---
title: 待办清单
status: Published
version: 0.9.3
stars: 76
created: 2026-11-25
updated: 2026-11-25
---
```

验收完成后把这批样例表整体移出了扩展数据目录（`~/.Trash/finch-dataview-acceptance/`），没有留在用户数据里。

### ④ UI 侧：列表 → 详情 → 记录三级可看可改；落盘是合法 md

`tools/ui-smoke.mjs`：真实 Chromium 加载 `dist/panel.html`，页面每个 `postMessage` 都转发进**真实后端处理器**（同一个 `handlePanelMessage`），因此「页面写了记录」是靠读磁盘文件验证的，不是靠桩。56 项全过，覆盖：

- 列表卡片（表名、记录数、列数）、目录路径、appView 头部；
- 表格页：40 条记录、表头跟随 schema、搜索过滤、已存视图过滤（只留 Published）、列显隐；
- 新建记录 → 磁盘出现 `written-by-the-panel.md`，`parseFrontmatter` 复核 frontmatter 合法、`stars` 仍是数字、`status` 仍是 select 值、正文与行内字段都在；
- 行内 `Key:: Value` 在页面只读展示（`#inlineList` 里 0 个 input）；
- 返回列表自动出现新记录；
- 删除走确认弹窗，文件进 `.trash` 且可从 `.trash` 读回；
- CSV 导入生成 `csv-row.md`（frontmatter 类型正确）、导出首行为 `id,title` 且包含刚导入的行。

### ⑤ 协同：AI 改记录时页面自动更新、不丢滚动；同时改同一条出现冲突且草稿不丢

同一个 ui-smoke：

- 表格页 `scrollTop=300` 时 AI 改 `record-20` → 单元格原地变 `Renamed by AI`，`scrollTop` 仍是 300，行数不变（走的是单行替换，不是整表重建）。
- 打开 `record-05`，在正文写草稿 → AI 重写该文件 → 出现冲突条，编辑器里仍是用户草稿，磁盘仍是 AI 版本（没有静默覆盖）。
- 「看差异」给出逐行 +/-；「用我的」把草稿写回磁盘（`conflictMine` 用 AI 的最新 rev 强制提交）；「用 AI 版」把编辑器换成 AI 内容。
- `tools/smoke.mjs` 同时从 RPC 层钉住这条：带旧 `rev` 的 `saveRecord` 返回 `type: "conflict"` 且**不写文件**；用 `current.rev` 重提成功。
- 离开有未保存修改的记录会先弹确认：取消则草稿仍在编辑框里，放弃则离开且这份草稿从未落盘。

### ⑥ 主题：浅色/深色全部跟随，无白板

- 注入 `--finch-*` 浅色 token → `#app` 背景 `rgb(247, 247, 249)`；换成深色 token → `rgb(22, 23, 26)`，正文色 `rgb(242, 242, 244)`。
- 深色下扫描 `#app / .app-header / .home-head / .doc-card / .home-grid / #tableView / th / td / .control / .btn-primary`，**没有**不透明近白背景。
- 不注入任何 token、仅 `prefers-color-scheme: dark` 时，`body` 背景仍为 `rgb(22, 23, 26)`——首帧不会是白板。

### ⑦ 时序类逻辑先写假宿主冒烟证明

`tools/smoke.mjs`（122 项全过，零 token，真文件在临时目录）：

- **frontmatter**：块/流两种序列与映射、行内映射、注释、引号、`0.1.2` 保持字符串、`true`/`42` 不被误转类型；解析→写回→再解析完全一致，正文与未知字段不丢。
- **索引失效**：首次扫描 `parsed=N`；同一份缓存再扫 `parsed=0 / reused=N`；外部改一个文件后只剩 1 个重新解析，且新值可见；缓存写在 `storagePath/index-cache.json`，`tablesRoot` 里没有缓存文件。
- **冲突检测**：见 ⑤。
- **删除**：文件从表目录消失、`.trash` 里出现、查询不再返回；`.trash` 不会被当成一张表列出。
- **CRUD**：create/schema/view_save/upsert(`null` 删字段、`fill` 只补空)/get/query(9 个操作符、排序空值沉底、分组、投影)/export_csv/import_csv/scan 全覆盖；未知操作符直接报错而不是静默全匹配。
- **路径安全**：`table="../etc"` 被拒（`Invalid table id`）。
- **tablesRoot**：`setTablesRoot` 生效并隔离；不存在的目录被拒；`ctx.settings.tablesRoot` 在 storage 为空时作为兜底。

---

## 1b. 装到真机后的复核修复（2026-11-25 第二轮）

舜子装完 tarball 后发现的问题，逐条修好并补了回归。

### 图标渲染成文字「table」

`table` 不在 Finch 内置图标表里，会被当成纯文本渲染。三处声明改成带前缀之后仍然不对——把宿主
`app.asar` 里的 `OAuthDialogContent` 解开才发现：**`lucide:` 并不是「任意 Lucide 名都能解析」**，
它只在一张内置表里查（当前版本 66 个 id），查不到同样退化成没有图标。`table`、`arrow-left`、
`plus`、`file-plus-2`、`upload`、`download`、`refresh-cw` 全部不在表里，所以工具栏那排也一直是文字。

按宿主真有的 id 重新映射：

| 位置 | 原值 | 现值 |
|---|---|---|
| appView / appPanel 图标 | `table` | `clipboard-list` |
| 设置菜单图标 | `table` | `settings` |
| 工具栏 返回 / 新建表格 / 新建记录 | `arrow-left` / `plus` / `file-plus-2` | `folder` / `clipboard` / `file` |
| 工具栏 导入 / 导出 | `upload` / `download` | `log-in` / `log-out` |
| 工具栏 重新扫描 | `refresh-cw` | 移除（表里没有刷新图标），改成页面内 `RefreshCw` 按钮 |

页面内的图标（返回箭头、加号、列、刷新）是我们自己打包的 lucide-react，不受宿主白名单限制。

验证方式：用宿主自己的解析逻辑跑一遍安装目录里的 manifest——把 `lucide:` 去掉后查那张表，
8 个引用全部命中（`all icon refs resolve in the host table`）；另外把这几个 id 单独渲染成图确认
形状是想要的（文件夹、剪贴板、文件、登录/登出箭头）。smoke 现在只认这张 66 个 id 的表：
裸 id 或 `lucide:` 里出现表外名字都直接失败，比「加了前缀就以为好了」严格。

### 面板文案显示原始 key

根因确认：`ctx.i18n` 只解析 manifest 声明出来的字段（name/description/systemPrompt/appView/appPanel/settingsMenu），自定义的 `panel.*` key 在真机上取不到值，`t()` 原样返回 key。假宿主以前 `has()` 恒为 false，所以只跑过英文兜底这条永远成功的路径。

- 文案改成**随包目录** `src/strings.ts`（en/zh 两份，后端菜单弹窗和面板共用），面板按 init 里的 `locale` 选，后端按 `ctx.i18n.locale` 选；
- `i18n/*.json` 只留 manifest 覆盖字段，不再放自定义 key；
- 假宿主的 i18n 改成真机语义：`has()` 只对 catalog 里真实存在的 key 返回 true，`t()` 不认识就返回 key。smoke 用它钉住「`panel.record.save` 在 ctx.i18n 里查不到」这件事；
- ui-smoke 在首页、表格页、记录页、冲突条四处断言「DOM 里没有任何 `panel.*` / `menu.*` / `dialog.*` 原始 key」。

### `appView.description` / `appPanel.title` 写成扁平点号

复查过仓库和安装目录里的两份 i18n 文件：manifest 覆盖本来就是嵌套写法（`{"appView":{"description":…}}`），没有点号键。为了不再靠肉眼，补了两条守卫：i18n 文件里出现任何带 `.` 的顶层 key 直接失败；`appView`/`appPanel` 覆盖必须是对象。

### 配色迁到 `@finchtoys/ui`

面板整体改写成 React（`src/panel.tsx`），控件全部来自 `@finchtoys/ui@0.1.4`：Button / Input / TextArea / InlineSelect / CheckBox / Badge / Empty，弹窗仍是原生 `<dialog>`（需要 `open` 语义）但内部控件是库组件。React、ReactDOM、lucide-react 在构建期打成一个包，页面里只有一份 React。

`panel.css` 现在只剩布局，**一个颜色字面量都没有**（ui-smoke 直接读文件断言 `#hex` 和 `rgb()` 均为 0 处），全部走 `--finch-*` token；ui.css 由库预编译，同样只读 token。深色下逐一检查 `#app`、header、卡片、表格头/单元、控件背景，没有任何不透明近白面板。

**一个必须记下的库问题**：`@finchtoys/ui@0.1.4` 的 `DropdownSelect` 触发按钮没有绑定 `onClick`（隔离页面里也点不开），所以视图切换和 select 字段改用同库的 `InlineSelect`——它有 handler，展开/选择都正常。等库修了再换回来。

### upsert 入参校验

- `record` 不是字符串（传对象、数字、空串）→ 直接报错，并说明「要么省略由 title 推导，要么传字符串 id」；
- `fields` 不是对象（数组、null）→ 报错；
- `fields` 全空且没有 `body` → 报错，不落任何文件；
- 面板侧 `createRecord` 同样拦空记录。

smoke 断言：三条非法调用全部报错、表目录文件数不变、不再出现 `record.md` / `record-2.md` 这类垃圾记录，同时「只传 body」仍然合法。

---

## 1c. 产品改动：从「先设计字段」改成「从数据开始」

舜子把方向改了：用户不关心字段，像 Excel / 飞书多维表格那样从关注数据开始。这一版按新流程重做。

### 建表只要有名字

创建弹窗只剩「表格名称」一个输入框（原来那块 `key | label | type` 的列定义整块删掉）。建完立刻进表格，
默认只有一列「标题」。`create` 工具同理：只传 `name` 就行。

### 列从数据里长出来

- `_table.md` 的 `columns` 降级成**覆盖信息**：顺序、标签、类型、隐藏。缺失的列从记录里发现。
- `upsert` 写未声明的字段 → 自动登记成列，类型按值推断（number / date / bool / url / 数组→multiselect）。
- **推断一次就固定**：推断结果写进 `_table.md`，以后同一列写别的类型也不会漂移。
- `created` / `updated` 是写入时维护的时间戳，不算列（不会出现在表头）。

### 表格交互

- 单元格直接编辑；**Enter 向下走、Tab 向右走**（最后一列 Tab 到下一行），Escape 撤销当前格。
- 底部固定一个「新记录」空行，在任意一格打字并回车就创建记录，不再跳到全屏表单。
- 表头右侧 `+`：输入属性名称 + 选类型（自动 / 文本 / 数字 / 日期 / 复选框 / 网址 / 选择 / 多选）。
- 列名旁的 ⋯：改名、改类型、隐藏、删除。删列只清空这一列的值，**记录文件都还在**；「标题」列不可删。
- 记录详情保留给长正文和行内字段，从 id 单元格进入。

### 新补的两条验收

| 验收 | 证据 |
|---|---|
| 空表建完能立刻录数据 | ui-smoke：`createTable(name)` → 表头只有 id + 标题 → 在空行打「第一条」回车 → 磁盘出现记录文件且 frontmatter 有 `title` |
| 只 upsert 没声明过的字段，列自动出现且类型正确 | smoke：一次写入 `due/ done/ link/ tags/ stars` → `_table.md` 里 `date / bool / url / multiselect / number` 全部推断正确；随后写一个非日期值，`due` 仍是 `date`（不漂移） |

### 实现上踩到的一个坑

网格里「回车提交」之后焦点会移到下一格，同一格会再触发一次 blur → 提交。第一次提交创建了记录、
第二次因为那一行的 `recordId` 还是空，又建了一条（`第一条-2`）。现在单元格记着上次提交的值并在提交中
加锁，重复提交直接跳过；同时记录 id 只按 `title` / `name` 推导，不再把 `2026-12-31` 这种单元格值当文件名。

### 工具描述还在教「先建列」

数据优先改完之后，`systemPrompt` 和随包 SKILL 都改了，但**工具描述**没跟上——它才是每次调用都在上下文里、模型最先读的那段：

```
create — Create a table: name, description, columns[], optional views[].
Data layout: <tablesRoot>/<table>/_table.md holds the schema (columns[], views[])
```

两句都在把模型往「先设计字段」上带。现在改成：`create` 只说「给个名字，默认一列标题，不要提前设计字段」；`_table.md` 明写「只存顺序/标签/类型/隐藏这些覆盖信息，不是要先写的 schema」；`schema` 标成 optional tweak；`columns` 参数注明「action=create 不需要它」。smoke 里补了 4 条断言，描述或参数一旦退回旧说法就失败。

### 并行 upsert：临时文件撞名 + 静默丢列

真机反馈：一次并行发 5 个 `upsert`，两个返回

```
ENOENT: no such file or directory, rename '.../_table.md.tmp-74520-1795607877325' -> '.../_table.md'
```

两个原因叠在一起：

1. 临时文件名是 `tmp-<pid>-<毫秒>`，同一毫秒内的两个写调用撞同一个名字，先 `rename` 的把文件拿走，
   后一个就 ENOENT——**而记录文件其实已经写成功了**，工具却报错，AI 会以为没写进去。
2. 更隐蔽的是丢列：`_table.md` 的写入是「读 → 合并新列 → 写」。两个并发调用从同一份快照出发，
   后写的会覆盖前一个刚登记的列，而且不报任何错。

修法：

- `atomicWrite` 的临时名加上进程内自增序号 + 4 字节随机数，跨调用、跨毫秒都唯一；
- 每张表的「读元信息 → 写记录 → 登记列 → 写元信息」用进程内串行队列（`withTableLock`）排起来，
  `upsert` / `schema` / `view_save` / 面板的增删改列都走同一把锁；
- 如果记录已写成功、但列登记失败，错误信息里明写「记录已写入，列更新失败 + 建议 action=scan」，
  不再只抛一个看不懂的 ENOENT。

**回归先证明会失败**：把 `src/` 退回旧实现跑新加的并发用例，正是上面那串 ENOENT，外加
`no column is dropped when writes race` 丢 11 列、同记录并发丢 5 次写；换回修复版后 12 个并发
`upsert`（同毫秒、每条第 2 个字段类型不同）全部成功、12 列全在、临时文件零残留，同一记录 6 个并发写
一个不丢。

---

## 2. 性能实测（设计文档 §11 要求）

`npm run perf`：真实写入 N 个记录文件（每条约 300 字节、5 个 frontmatter 字段），跑真实 `query`/`scan`。

| 文件数 | 命中记录 | 冷扫描（全量解析） | 热读（内存索引） | 热读（磁盘缓存，模拟重开会话） | 改 1 个文件后重扫 |
|---|---|---|---|---|---|
| 1000 | 333 | 71.2 ms | 0.8 ms | 15.5 ms | 11.4 ms |
| 3000 | 1000 | 146.2 ms | 2.0 ms | 41.1 ms | 34.6 ms |

读法：

- 冷扫描接近线性（约 0.05 ms/文件），三千文件 0.15 秒，**远低于**需要分页/预建数据库的阈值，v0.1.0 不做额外优化是合理的。
- 「热读」几乎免费；重开会话后的首次读取主要花在 `readdir + stat`（三千文件 41 ms），比全量解析快 3.5 倍。
- 单文件修改后的重扫 = 一次 `stat` 全量 + 解析 1 个文件；没有出现「改一条、全表重读」。

面板首屏（7 张表 / 4800 条记录）：**首次打开 11.5 ms（冷缓存）、再次打开 3.5 ms**。
列表只用 `readdir` 数文件 + 索引缓存里的最新时间戳，**不解析任何记录**——最初那版为了
显示记录数会把每张表整表扫一遍，3000 条记录的表光画一张卡片就要全量读，这条在实测后改掉了。

未测：10000+ 文件、网络盘/机械盘、Windows 文件系统、并发多表同时扫描。这些没有数字，不写结论。

---

## 3. 与设计文档的偏差（都是有原因的）

1. **`ctx.ui.pickFile({ mode: 'folder' })` 不存在。** SDK 0.3.13 / 0.3.20 的 `FilePickerOptions` 都没有 folder 模式（`strings` 扫 app.asar 也没有文件夹选择器）。实现改为两条路：设置菜单里弹输入框直接填/粘绝对路径（主路径），或「选目录里的一个文件」用 `pickFile` 取父目录（辅助路径）。两者都不需要新权限。
2. **记录 id 不可重命名（v0.1.0）。** 设计说「重命名文件即改 id，UI 需提示会断链」。这一版干脆不提供重命名入口，新建时可指定 id，之后只读展示 —— 没有入口就不会断链，比给个带警告的破坏性操作更安全。重命名留到 v0.1.1 和「发给 AI」一起做。
3. **分组只有 DSL，没有 UI 控件。** `group` 在查询层和工具里可用（设计 §2.3 的 DSL 包含它），面板的筛选/排序/列显隐已落地，分组视图按设计 §9 属于 v0.1.1，所以页面暂不提供分组切换。
4. **`minVersion: 1.6.3`**：按 `ctx.ui.onDidOpenPanel` / `panel.onDidChangeVisibility` / `appView` 的可用版本取下限（与 skin-studio 一致），没有沿用更高的 1.7.0。

---

## 4. 已知限制 / 没做的事

- **行内字段不能编辑**（设计 §9 已定：v0.1.1）。
- **没有 DQL / DataviewJS**（设计 §1 明确不做）。
- **外部改动靠 `scan` 或重开表格才可见**：面板不做文件 watcher，避免为一个只读快照常驻 fs.watch。AI 写入会主动失效索引并广播，所以「AI 改 → 页面更新」是实时的。
- **并发写没有加锁**：同一文件瞬时并发写仍可能互相覆盖，靠 `rev` 冲突检测在用户侧兜底；AI 侧是串行调用，没有暴露这个问题。
- **Windows / 网络盘未实测。**
- **启动时偶尔看到一次空表再刷新**：`init` 与页面自己的 `requestInit` 各来一次，重复渲染是幂等的，所以只影响首帧观感，没有数据错误。

---

## 5. 复现

```bash
cd finch-dataview
npm install
npm run typecheck
npm run smoke       # 164 项，假宿主 + 真文件（含 12 路并发写回归）
npm run ui-smoke    # 56 项，真 Chromium + 真后端处理器
npm run perf        # 扫描耗时实测
npx @finchtoys/minitools doctor .
npm run build && npm pack --pack-destination /tmp
npx @finchtoys/minitools remove finch-dataview
npx @finchtoys/minitools add /tmp/finch-dataview-0.1.0.tgz
# 然后在 Finch 工具箱启用；改了包再跑一次 MiniTool reload
```
