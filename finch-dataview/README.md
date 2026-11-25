# Data Tables

Turn Markdown notes into a database you and the AI edit together.

Every record is one `.md` file: the frontmatter is the record's typed fields, the body is the prose. No database engine, no proprietary format — `git diff` shows exactly what changed, and any editor can open the files.

## Why

Asking an AI to maintain a list usually ends in one of two places: a chat message you have to copy somewhere, or a binary file you cannot review. Data Tables keeps the list where it belongs — in your notes — and gives both of you a real table to work in.

- **One file per record.** Rename, move, `git blame`, merge — everything you already do with notes works.
- **The schema is a file too.** `_table.md` declares the columns and the saved views; it is as reviewable as the records.
- **Same query on both sides.** A view you save in the panel is the exact JSON query the AI runs later.
- **Live, not last-write-wins.** When the AI edits a record you have open, the row updates in place; if you were mid-edit, you get a conflict prompt and your draft is kept.

## Layout

```
<tablesRoot>/<table>/
  _table.md          # columns + views
  deepseek-search.md # one record; the file name is the record id
  image-tool.md
```

`tablesRoot` defaults to this mini tool's own storage, and can be pointed at any project folder from Settings — then the tables live in your repository and travel with it.

A record looks like this:

```markdown
---
title: DeepSeek Search
status: 已发布
version: 0.1.2
tags: [search, api]
updated: 2026-11-25
---

Inline fields live in the body:

notes:: official API, publishing needs 2FA
```

Frontmatter fields are typed by the table's schema (`text`, `number`, `bool`, `date`, `select`, `url`). Inline `Key:: Value` fields are shown read-only in this version — editing prose is riskier than editing frontmatter, so it is deliberately deferred.

## Using it

**With the AI.** Ask for what you want ("turn these five apps into a table, published first") and it creates the table, writes the records, and queries them back. It can also edit one field at a time: a merge write never drops the fields it did not touch.

**By hand.** Open Data Tables from the sidebar (or the panel launcher) to browse tables, filter with a saved view, edit records inline, and import/export CSV. Press ⌘/Ctrl+S to save; delete always moves the file to `<tablesRoot>/.trash/` instead of removing it.

**Concurrently.** Both surfaces watch the same files. A write from one side updates the other without a full reload, so scroll position and open editors stay where they were.

## Notes

- Deleting is always recoverable: records land in `.trash`, never `rm`.
- The index under the app's storage is a cache — deleting it rebuilds on the next read, and it never touches your repository.
- External edits (another editor, `git pull`) show up after a rescan: Settings → Rescan all tables.

---

# 数据表

把 Markdown 笔记当数据库，你和 AI 在同一个表上改。

一条记录就是一个 `.md` 文件：frontmatter 是这条记录的类型化字段，正文是说明文字。没有数据库引擎，也没有私有格式——`git diff` 能看清每次改动，任何编辑器都能打开。

## 为什么做这个

让 AI 维护一份清单，通常只有两个结局：一段你还要自己另存一份的聊天记录，或者一个没法审阅的二进制文件。数据表把这份清单放回它该在的地方——你的笔记里——同时给双方一张真正能用的表。

- **一条记录一个文件。** 重命名、移动、`git blame`、合并，笔记能做的它都能做。
- **表定义本身也是文件。** `_table.md` 声明列和已保存的视图，和记录一样可审阅。
- **两边同一份查询。** 你在面板里存下的视图，就是 AI 之后运行的那份 JSON。
- **实时同步，不是后写覆盖。** AI 改了你正打开的记录，行会原地更新；如果你正在编辑，会弹冲突提示并保留你的草稿。

## 目录结构

```
<tablesRoot>/<表>/
  _table.md          # 列定义 + 视图
  deepseek-search.md # 一条记录，文件名就是记录 id
  image-tool.md
```

`tablesRoot` 默认在小程序自己的存储目录，可以在设置里指向任意项目目录——这样表格就住进你的仓库，跟着仓库走。

一条记录长这样：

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
```

frontmatter 字段的类型由表的 schema 决定（`text`、`number`、`bool`、`date`、`select`、`url`）。行内 `Key:: Value` 这一版只读展示——改写正文比改 frontmatter 风险大，所以先不做编辑。

## 怎么用

**交给 AI。** 直接说你要什么（「把这五个小程序整理成一张表，按已发布排前面」），它会建表、写记录、再查回来。它也可以只改一个字段：合并写不会顺手弄丢没提到的字段。

**自己动手。** 从侧边栏（或面板启动器）打开数据表，浏览表格、按已存视图筛选、行内编辑记录、导入导出 CSV。⌘/Ctrl+S 保存；删除一律移进 `<tablesRoot>/.trash/`，不会真的删掉。

**同时动手。** 两边盯的是同一批文件：一侧写完，另一侧不重载整表就更新，滚动位置和正在编辑的内容都留在原地。

## 说明

- 删除永远可恢复：记录进 `.trash`，不用 `rm`。
- 应用存储目录里的索引只是缓存，删掉下次读取会重建，且永远不会写进你的仓库。
- 外部改动（别的编辑器、`git pull`）需要重新扫描才看得到：设置 → 重新扫描所有表格。
