# finch-dataview · 设计定稿

> 状态：**已确认，待实现**。产品形态由用户 2026-11-25 拍定：Dataview 原味（一条记录一个 md 文件）／默认工具目录可切项目目录／appView + appPanel 同时声明。
> 参考：[blacksmithgu/obsidian-dataview](https://github.com/blacksmithgu/obsidian-dataview)（MIT，`LICENSE.txt`）。借模型，不借运行时。

---

## 0. 一句话

AI 把你的 Markdown 记录当数据库来建和改，用户在 Panel/App View 里看表、改记录，两边同时动手不打架。

## 1. 借什么、不借什么

**借**：字段即数据（frontmatter + 行内 `Key:: Value`）、视图即查询、纯文本可 git diff、MIT 许可可直接移植。

**不借**：Obsidian 插件运行时（API 不兼容）；DataviewJS（webview 里跑任意 JS 查询有安全面，v1 不做）；DQL 文本查询（留后续版本）。

## 2. 数据形态

```
<tablesRoot>/<tableSlug>/
  _table.md            # 表定义（下划线开头 = 元文件，扫描时排除）
  <record-slug>.md     # 一条记录 = 一个文件，文件名（去 .md）即记录 id
```

### 2.1 记录文件

```markdown
---
title: DeepSeek Search
status: 已发布
version: 0.1.2
tags: [search, api]
updated: 2026-11-25
---

正文里还能写行内字段：

notes:: 走官方 API，发布需要 2FA
pricing:: 1.2 元/百万 token
```

- **frontmatter = 正式字段**，类型由 `_table.md` 的 schema 声明：`text | number | bool | date | select | url`。
- **行内 `Key:: Value` = 弱字段**：v0.1.0 **只读取展示**（行详情单独一区），v0.1.1 才允许编辑（改写正文有风险，先小范围测）。
- 记录 id = 文件名 slug（kebab-case，ASCII 优先，中文允许但需 URL-safe 处理）。重命名文件即改 id，需在 UI 明确提示会断链。
- 时间戳：frontmatter 有 `created` / `updated` 就用，没有则回落文件 mtime。

### 2.2 表定义 `_table.md`

```markdown
---
name: 小程序清单
columns:
  - { key: status, label: 状态, type: select, options: [草稿, 开发中, 已发布] }
  - { key: version, label: 版本, type: text }
views:
  - { id: all, name: 全部, sort: [{ key: updated, dir: desc }] }
  - { id: published, name: 已发布, filter: { status: 已发布 } }
---

AI 整理的 Finch 小程序清单，一条记录一个 md。
```

frontmatter 存 `name` / `description` / `columns[]` / `views[]`，正文是给人看的表说明。表定义本身也是 md，可 git、可被「写字」直接打开。

### 2.3 查询 DSL（Panel 与 AI 共用同一份）

```json
{ "filter": { "status": "已发布", "version": { "contains": "0.1" } },
  "sort": [{ "key": "updated", "dir": "desc" }],
  "group": "category",
  "columns": ["title", "status", "version"] }
```

操作符 v0.1.0 只实现：`eq(默认) / ne / contains / gt / gte / lt / lte / in / empty`。Panel 的筛选器与 AI 工具写的是同一份 JSON，存进 `_table.md#views`。

## 3. AI 工具面

**一个工具 `dataview`，`action` 分发**（工具尽量少）：

| action | 作用 |
|---|---|
| `status` | 返回 tablesRoot、表数量、索引状态 |
| `list` | 列出所有表（名称、记录数、列数、更新时间） |
| `create` | 建表（写 `_table.md`） |
| `schema` | 增/改列（改 `_table.md#columns`） |
| `query` | 按已存视图或临时 DSL 查记录，返回紧凑 JSON；`format: "markdown"` 时返回 md 表 |
| `get` | 读一条记录（frontmatter + 正文 + 行内字段） |
| `upsert` | 建/改记录；frontmatter **合并写**（不整体覆盖），正文可选 |
| `delete` | 删记录 —— **移 `.trash`，禁止 rm**（工作区红线） |
| `view_save` | 保存/更新视图 |
| `import_csv` / `export_csv` | 表与 CSV 互转 |
| `scan` | 外部改动（用户直接编辑、git pull）后重建索引 |

- manifest `systemPrompt` 只写一句话；详细用法写进随包 Skill（`skills/dataview/SKILL.md`）。
- 工具返回对 AI 友好：紧凑、稳定字段名、错误信息可执行（说清下一步）。

## 4. 索引与性能

Dataview 原味意味着扫目录解析 frontmatter。做法：

- 内存索引 + 按 `mtime`/`size` 增量失效（Dataview 自己也是 metadata cache 思路）。
- 索引缓存写到 `ctx.storagePath`（**不污染用户仓库**），即使 `tablesRoot` 指向项目目录。
- 懒扫描：打开某表才扫该目录。
- **性能阈值不拍脑袋**：先实现，再实测几千文件目录的扫描耗时，把真实数字写进验证文档；没测到就写没测到。

## 5. UI

`contributes.appView` + `contributes.appPanel` **同时声明**，source 都指同一份 `dist/panel.html`（照抄 finch-markdown-editor 的做法：`instanceMode: single`、`showInLauncher: true`、带 toolbar）。

三级界面：

1. **表格列表**（参考写字首页结构 `.home-head / .home-cta / .home-grid / .doc-card / .doc-title / .doc-sub / .doc-foot`）：卡片显示表名、记录数、列数、更新时间；顶部「新建表格」CTA；空态。
2. **表格详情**：工具栏（视图切换 / 筛选 / 排序 / 列显隐 / 新建记录 / 导入导出）+ 行列表，frontmatter 字段行内编辑。
3. **记录详情**：frontmatter 表单 + 正文编辑（v0.1.0 用 textarea，不引 CodeMirror 构建链）+ 行内字段只读展示。

**主题一致性**：`@finchtoys/ui` 组件库目前只是评审稿（主仓 `docs/finch-ui-extraction-plan.md` 状态「未实现」），今天的一致性 = 宿主注入的 `--finch-*` token + 手写 CSS。可用 token（34 个）关键项：`--finch-bg-root / --finch-bg-main / --finch-bg-elevated / --finch-bg-hover / --finch-bg-active / --finch-border / --finch-border-strong / --finch-text-primary / --finch-text-secondary / --finch-text-tertiary / --finch-accent / --finch-accent-dim / --finch-radius-sm|md|lg / --finch-shadow-sm|md / --finch-font-body / --finch-font-mono / --finch-theme-mode`。`finch:env` 会重复下发，监听器必须常驻。

## 6. 协同编辑（本产品真难点）

- 页面无 fs 权限，读写全走 RPC：页面 `finch.postMessage` → 后端 `panel.onDidReceiveMessage`（listener 返回值即页面 promise 结果）；后端 → 页面 `panel.postMessage`。所有 opening 路径（launcher / `createPanel()` / Delivery）都要在 `ctx.ui.onDidOpenPanel()` 里挂监听。
- AI 写成功后广播 `{type:'changed', table, record, rev}`，页面只重读受影响文件，不整表刷新导致滚动位置丢失。
- 用户提交带内容 hash 作 `rev`；不匹配 → 提示「AI 刚改过这条」并**保留用户草稿**（沿用写字的冲突策略），提供「看差异 / 用我的 / 用 AI 的」。
- 选中记录 →「发给 AI」走 `composer.addContexts` / `composer.fill`（需真实用户手势）。
- 页面重新可见（`onDidChangeVisibility`）或收到重复 `finch:env` 时主动握手重读，不假设只收到一次。

## 7. 数据位置与权限

- 默认 `tablesRoot = ~/.finch/extension-data/finch-dataview/tables/`，开箱可用。
- manifest `settings` 提供 `tablesRoot`，页面/后端用 `ctx.ui.pickFile({ mode: 'folder' })` 选目录，可切到某个 Space/项目目录（能 git、能被别的会话读到）；切换后重建索引。
- 权限：`filesystem: "readwrite"`，`network` 关，`shell` 关。

## 8. 包结构（finch-tools 约定）

```
finch-dataview/
  src/index.ts          # 入口，TypeScript 严格模式，注释英文
  src/panel.html|css|js # 页面（零构建或 esbuild 打包，产物进 dist/）
  i18n/en.json zh-CN.json
  skills/dataview/SKILL.md
  icon.png              # 图标用内置 lucide id `table`
  package.json          # finch manifest
```

- manifest id `finch-dataview`；显示名建议「数据表 / Data Tables」，避免与 Obsidian 插件撞名。
- 运行时**零 dependencies**，依赖全部构建期打包进 `dist/index.js`（esbuild bundle，否则报 `Cannot find package`）。
- `files` 白名单只放 `dist/ i18n/ skills/ icon.png README.md`。
- `author.name` 统一 `PuterJam`，url `https://github.com/puterjam`。
- README 用户视角，英文在前中文在后。
- 社区索引 category 用 `productivity`。

## 9. 分期

**v0.1.0（可用闭环）**：建表 / 加列 / 记录增删改查（frontmatter）+ 三级 UI + 视图（filter/sort/列显隐）+ CSV 导入导出 + 索引缓存 + i18n + Skill + trash 删除。

**v0.1.1**：行内 `Key:: Value` 编辑、分组视图、批量操作、发给 AI、正文 markdown 预览。

**之后**：DQL 子集、多表关联、图表；`@finchtoys/ui` 真落地后换组件。

## 10. 验收标准

1. `npx @finchtoys/minitools doctor .` 通过。
2. `npm run build && npm pack` 后用 tarball 安装（**不用 `minitools add <目录>`**，避免 src/node_modules 进扩展目录），Toolcase 能启用。
3. AI 侧：建一张表 → 写 5 条记录 → 按视图查询 → 改一条 → 删一条（文件进 `.trash`），全程不需要用户碰文件。
4. UI 侧：列表 → 详情 → 记录三级可看可改；改完落盘是合法 md（frontmatter 完整、正文不丢）。
5. 协同：AI 在 Panel 打开时改一条记录，页面自动更新且不丢滚动位置；用户与 AI 同时改同一条时出现冲突提示且用户草稿不丢。
6. 主题：切浅色/深色，页面全部元素跟随，无白板区域。
7. 时序类逻辑（索引失效、冲突检测）先写假宿主冒烟脚本（参考 finch-multi-agent 的 `tools/smoke.mjs` 思路）证明会失败再修。

## 11. 未定位，需要证据

- 几千文件目录的扫描耗时未实测，实现后测出真实数字再定优化策略。
- 行内字段改写正文的安全性未验证，v0.1.0 不开编辑。
- 重命名文件即改记录 id，被其它文档引用会断链（Dataview 本身也有此问题），UI 需提示。
