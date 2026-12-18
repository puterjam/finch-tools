# Notepad for Finch

A fast, global notepad for quick memos — nothing between you and the words.

- **Opens where you left off.** Every time you open Notepad it goes straight back to the note you were editing. No file picker, no home screen.
- **Four actions only.** The notes list, a new note, favorites, and find & replace. That's the whole interface — plus a full Markdown editor with tables and image paste.
- **Find and replace.** The magnifier at the right end of the toolbar opens the editor's find bar (`Ctrl+Alt+F` — `Ctrl+Opt+F` on a Mac — does the same; `⌘F` is claimed by the host app and never reaches a panel; clicking the button again closes the bar). Typing Chinese filters matches as you type, and replace-all is a single undo step.
- **Global, not per-session.** Notes live outside any conversation or Space, so the same memo is there no matter where you open Notepad (sidebar App View or the right-side Panel).
- **Quote into the chat.** Select text and tap the quote button — it lands in the Composer as a removable chip titled with the excerpt itself, with the note it came from attached for the AI.
- **The AI can take memos too.** Ask your assistant to "jot this down" or "what's in my notes" — it can create notes (their own **By Finch** tab, separate from yours), read them, and edit or append to them — an open editor refreshes itself unless you are mid-typing. A note it writes also lands as a card in that turn: click it and the notepad opens on that memo.
- **Favorites.** Every row leads with a file icon; hover it and the same spot turns into a bookmark. Click to favorite — the bookmark fills in and stays. The folder-bookmark button in the toolbar lists your favorites so you can jump straight to one.
- **Inter for the prose.** The editor's body text is set in Inter (Latin subset, bundled with the tool, SIL Open Font License); Chinese falls back to your system font.
- **Notes are real files.** Every note is a Markdown file named after its title — `周会要点.md`, `Release plan.md` — inside `~/Documents/Finch Notepad`. Rename the first line and the file follows. Hover a row and the folder button hands that file to Finder (Explorer on Windows) so you can keep it, sync it, or edit it in any editor; files you add, change or delete there turn up in the list on the next open.
- **Word count, focus and type.** The bottom line counts characters or words — click the number to switch; Markdown scaffolding is not counted. The feather dims everything but the line you are writing (Esc leaves), and the T menu sets line spacing (compact / comfortable) and text size (small / medium / large, or follow the app).
- **One panel, one list.** Notepad always opens the same panel — no stacking a tab per note. Once the panel is wider than 900px the notes list docks on the right and the toolbar button on the far right shows or hides it; below that the list slides over the text.

Notes are stored locally as Markdown. In the sidebar Notepad, a quote opens a fresh chat draft; in the right-side panel it goes into the current draft. Nothing is sent automatically.

## Usage

- Open **Notepad** from the left sidebar (or the Panel launcher) and start typing — saving is automatic.
- The notepad button in the message input opens it without leaving the chat.
- Click the list icon to browse notes, filtered by **All / Starred / Mine / By Finch**. A tab only appears when there is something behind it: no favorites, no Starred tab; nothing the assistant wrote, no By Finch tab. Each row shows a friendly time (today's clock, yesterday, or the date). Hover a row's left icon to turn it into a bookmark and favorite the note; the toolbar folder-bookmark lists everything you kept.
- Paste an image straight into a note; it's stored locally and referenced from the Markdown.
- `Ctrl+Alt+F` finds and replaces inside the open note; the magnifier button in the toolbar does the same thing.
- Type `/todo` on an empty line and choose **Task list**, or type `[ ] Buy milk` — a leading `- ` is optional. Click the checkbox to strike out the text (click again to undo the check). `[x]` is done and `[-]` is set aside; Mod/Ctrl+Enter cycles all three. Enter adds the next task; Enter on an empty task exits the list.
- To let the AI use it: "记下来：……" / "Add this to my notes: …" or "Read my latest note".

---

# 记事本（Finch 小程序）

为快速记录而生的全局记事本 —— 打开就能写。

- **每次回到上次的记事。** 打开记事本直接继续上次编辑的内容，没有文件选择器，没有首页。
- **只有四个操作。** 记事列表、新建记事、收藏夹、查找替换，就是全部界面 —— 加上一个支持表格和图片粘贴的完整 Markdown 编辑器。
- **查找替换。** 工具栏最右侧的放大镜打开编辑器自带的查找条（`Ctrl+Alt+F`，Mac 上是 `⌃⌥F`；`⌘F` 被宿主占用，面板收不到；再点一次收起）。中文边打边匹配，全部替换只占一步撤销。
- **全局打通，不区分会话。** 记事不属于任何会话或空间，无论从哪里打开（侧边栏 App View 或右侧面板）都是同一份。
- **框选引用到输入框。** 选中文字点一下引用按钮，进输入框的是一张可移除的引用卡片，标题就是选中的内容摘录，出处随卡片带给 AI。从左侧边栏引用会打开新对话草稿，不会自动发送。
- **AI 也能记。** 直接说"帮我记一下"或"看看我的记事" —— AI 可以创建记事（在列表里归到「由 Finch 创建」那一栏）、读取已有记事，也能改写或追加内容——打开的编辑器会立即刷新，除非你正在输入。它写下的记事还会在那一轮对话里挂一张交付卡片，点开就是这条记事。
- **收藏。** 每行最左侧是一个文件图标，鼠标移上去同一个位置变成书签，点一下即收藏，书签变黄并常驻。工具栏的书签夹按钮会列出所有收藏，点一条直接跳过去。
- **正文用 Inter。** 编辑器正文是随包发布的 Inter（拉丁子集，SIL Open Font License），中文仍回落到系统字体。
- **字数、专注与字号。** 底栏统计字数，点数字可切换按字符或按词组（Markdown 符号不算）；羽毛开启专注模式，只留下正在写的那一行（Esc 退出）；T 菜单调行距（紧凑/舒适）和字号（小/中/大，或跟随界面）。
- **只有一个面板。** 记事本始终复用同一个面板，不会一条记事开一个 tab；宽度超过 900px 时记事列表常驻在右侧，工具栏最右的按钮负责显示/收起，窄面板下列表才滑出覆盖正文。
- **记事就是文件。** 每条记事都是按标题命名的 Markdown 文件 —— `周会要点.md`、`Release plan.md` —— 放在 `~/Documents/Finch Notepad` 里。改第一行标题，文件名跟着改。鼠标移到列表某行，文件夹按钮会把这支文件交给访达（Windows 上是资源管理器）定位，方便你自己收着、同步或换别的编辑器改；你在这个目录里新建、修改、删除的文件，下次打开列表就会同步。

记事以 Markdown 文件保存在本地。

## 用法

- 从左侧边栏（或面板启动器）打开**记事本**，直接输入 —— 自动保存。
- 输入框工具栏里的记事本按钮可以随时打开，不用离开对话。
- 点列表图标浏览记事，顶部按 **全部 / 收藏 / 我的 / 由 Finch 创建** 过滤。tab 只有真有内容时才出现：没有收藏就没有「收藏」，AI 没写过就没有「由 Finch 创建」。每行显示「今天 15:26 / 昨天 / 12 月 11 日」这样的时间。鼠标移到某行左侧图标会变成书签，点一下就能收藏；工具栏的书签夹按钮里是全部收藏。
- 图片可以直接粘贴进记事，本地保存并在 Markdown 中引用。
- `Ctrl+Alt+F`（Mac 上 `⌃⌥F`）在当前记事里查找替换；工具栏的放大镜按钮是同一个入口。
- 空行输入 `/todo` 并选择「待办清单」，或直接输入 `[ ] 买牛奶` —— 前面的 `- ` 可以省略。点击方框即可勾选并划线，再点一次取消；`[x]` 表示完成，`[-]` 表示搁置（横杠方框 + 虚线划掉），Mod/Ctrl+Enter 在三种状态间循环。回车续写下一项，在空待办上回车退出清单。
- 让 AI 使用："记下来：……" / "把这段加到记事本"，或"读一下我最近的一条记事"。
