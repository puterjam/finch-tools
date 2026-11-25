---
name: dataview
description: Use Data Tables when the user wants to build, fill in, query, or update a structured table of records (apps, vendors, contacts, tasks, releases) stored as plain Markdown files — one record per file, frontmatter as typed fields.
metadata:
  version: "0.1.0"
---

# 数据表（dataview）工具指南

一个工具 `dataview`，用 `action` 分发。数据本身就是 Markdown：**一张表 = 一个目录**，**一条记录 = 一个 `.md` 文件**，frontmatter 是正式字段，正文里的 `Key:: Value` 是弱字段。

## 数据形态

```
<tablesRoot>/<table>/
  _table.md        # 列覆盖信息（顺序/标签/类型）与视图，下划线开头 = 元文件
  <record>.md      # 一条记录，文件名就是记录 id
```

- `tablesRoot` 默认 `~/.finch/extension-data/finch-dataview/tables/`，用户可以在设置里切到项目目录（能进 git）。
- 没在 `_table.md` 里声明的 frontmatter 字段**不会丢失**：写回是合并写，你只传要改的字段。
- 正文里的 `Key:: Value` 只读（v0.1.0 不允许改正文里的弱字段）；要改就用 `action=upsert` 传 `body` 整段重写。

## 典型流程（数据优先）

1. `action=status` — 看 `tablesRoot` 和已有表。
2. `action=create` — **只要 `name`**。新表只有一列「标题」，不需要提前设计字段。
3. `action=upsert` — 直接写记录。`fields` 里出现的新字段会**自动变成列**，类型按值推断
   （数字 / 日期 / 布尔 / 网址 / 数组→多选），推断结果写进 `_table.md` 并固定下来。
4. `action=query` — 按已存视图或临时筛选查；列来自数据，不用先声明。
5. `action=get` — 读一条完整记录（frontmatter + 正文 + 行内字段）。
6. `action=delete` — 删记录：**只会移进 `.trash`**。

`schema` 不再是前置步骤，只用于微调：改列顺序、改标签、改类型（传 `type: "auto"` 回到自动推断）、
删列（`remove` 会清空该列的值，但记录文件都还在）。

## Action 一览

| action | 关键参数 | 说明 |
|---|---|---|
| status | - | tablesRoot、表数量、索引状态、上次扫描耗时 |
| list | - | 所有表：名称、记录数、列数、更新时间 |
| create | name, table? | 建表，只需要名字；默认一列 `title` |
| schema | table, columns[]?, remove[]? | 微调：改标签/类型/顺序，或删列（清值不删记录） |
| query | table, view? / filter / sort / group / columns / format / limit | 查记录，返回紧凑 JSON；`format=markdown` 出 Markdown 表 |
| get | table, record | 读一条记录 |
| upsert | table, record?, fields, body?, fill? | 建/改记录；未声明的字段自动建列 |
| delete | table, record | 移进 `<tablesRoot>/.trash/<table>/` |
| view_save | table, view, name, filter?, sort?, group?, columns? | 保存/更新视图 |
| import_csv | table, csv 或 path | 首行当列，未知列按键名自动登记 |
| export_csv | table, filter?/sort?/path? | 导出 CSV 文本，或写进 `path` |
| scan | table? | 外部改动（手改文件、`git pull`）后重建索引 |

## 列与类型

列有两种来源：**数据里出现的字段**，以及 `_table.md` 里的覆盖信息（顺序、标签、类型、隐藏）。
正常情况你什么都不用做——`upsert` 写完，列就在表里了。

需要显式控制时才用 `schema`：

```json
{ "table": "小程序清单", "columns": [
  { "key": "status", "label": "状态", "type": "select" },
  { "key": "version", "label": "版本", "type": "text" }
] }
```

- `type`：`text | number | date | bool | url | select | multiselect`；不写或写 `auto` 表示按数据推断。
- 类型**推断一次就固定**：第一行是日期，后面再写文字也不会把列变成文本；要改就显式 `schema`。
- `label` 是给人看的名字，`key` 是 frontmatter 的键（直接用中文名也行）。
- 记录 id 用 kebab-case；不给 `record` 时按 `title` 推导，没有 title 就是 `record`、`record-2`…

## 查询 DSL

面板的筛选器和工具写的是**同一份 JSON**，所以你在面板里存下来的视图可以原样再用工具查：

```json
{
  "filter": { "status": "已发布", "version": { "contains": "0.1" } },
  "sort": [{ "key": "updated", "dir": "desc" }],
  "group": "category",
  "columns": ["title", "status", "version"]
}
```

- 操作符：`eq`（默认）/ `ne` / `contains` / `gt` / `gte` / `lt` / `lte` / `in` / `empty`。
- 多个字段是 **AND**；`{ "status": ["a", "b"] }` 是 `in` 的简写。
- 空值（`null` / 空字符串 / 空数组）排序时永远沉底；日期按时间比较。
- 未知操作符会**报错**，不会被当成「全部匹配」静默放过。

## 写入约定

- **只传要改的字段**。`upsert` 是合并写，未传的字段保持原样；传 `null` 表示删除该字段。
- 新字段直接写进去，不要为了「先声明」而多跑一次 `schema`。
- `updated` 每次写入自动刷新为当天日期；`created` 首次创建时写入。记录没有时间戳时按文件 mtime 兜底。
- `body` 不传 = 保持原正文；传了 = 整段替换（包括行内 `Key:: Value`）。
- 想「只补空值、不覆盖已有值」时传 `fill: true`。

## 面板与实时协作

用户在 Panel / App View 里打开同一张表时：

- 你写完会广播变更，页面只重读受影响的那条记录，**不会**整表刷新、也不会丢滚动位置。
- 用户正在改同一条记录时，页面会提示冲突并保留他的草稿——不要为了「让他看到新值」而反复重写同一字段。
- 用户可能先在面板里建好列再让你填数据：先 `action=get` 或 `action=query` 看现状，再决定是 `upsert` 还是 `schema`。

## 不要做的事

- 不要用 `rm`、不要自己拼 shell 去删记录文件——`delete` 会移进 `.trash`。
- 不要整体重写 `_table.md`：用 `schema` / `view_save`，别把用户的列和视图弄丢。
- 不要为了「让数据好看」把某条记录正文里的行内字段搬到 frontmatter——两种字段语义不同，行内字段是给人读的。
- 不要假设 `tablesRoot` 在项目里：先 `action=status` 看真实路径。
