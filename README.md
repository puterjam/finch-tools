# Finch Tools

Mini tools that extend [Finch](https://finchwork.app/) with focused, user-facing capabilities.

## Packages

- [`finch-anydoc`](./finch-anydoc/) — lets Finch read Word, Excel, PowerPoint, OpenDocument, RTF, EPUB, CSV and PDF files as clean Markdown, with outlines and paging for long documents.
- [`finch-ocr`](./finch-ocr/) — recognizes text in images and screenshots with a local, fully offline OCR engine; no API key, no cloud upload.
- [`finch-image-gen`](./finch-image-gen/) — generates and edits images with OpenAI GPT Image 2.5 (or any OpenAI-compatible relay): text-to-image, image-to-image, masked edits, transparent cut-outs and custom sizes, plus a masonry gallery you can annotate and send back for another pass.
- [`finch-knowledge`](./finch-knowledge/) — indexes local documents and OCR images in LanceDB and lets Finch search sourced passages from a dedicated App View.
- [`finch-ego-lite`](./finch-ego-lite/) — lets Finch browse the web in isolated [Ego Lite](https://lite.ego.app/) task spaces while users follow, inspect, and take over its pages.
- [`finch-helper`](./finch-helper/) — an assistant that answers questions about Finch usage, features and mini tool development from the official documentation knowledge base.
- [`finch-delivery`](./finch-delivery/) — tracks and browses deliverables (Markdown, Word, PPT, PDF, Excel, web pages, images) produced by the AI across all sessions, with a card gallery Panel and Markdown text previews.
- [`finch-family-finance`](./finch-family-finance/) — turns a monthly family asset inventory into a proper balance sheet: the AI records snapshots from screenshots or a spreadsheet, and a read-only panel plus an HTML report track net worth, liquidity tiers, passive-income coverage, mortgage safety line and concentration over time.
- [`finch-multi-agent`](./finch-multi-agent/) — splits one goal into parallel sub-agent Sessions, run right inside the current conversation, coordinating through immutable artifacts, versioned reports and structured handoffs.
- [`finch-dataview`](./finch-dataview/) — treats Markdown notes as a database: one record per file, frontmatter as typed fields, and views the AI and you edit at the same time.
- [`finch-skin-studio`](./finch-skin-studio/) — sets the Home background image and tiling, saves AI-designed or current color schemes as custom skins, and switches between 6 built-in and custom skins from a card gallery Panel.
- [`finch-yuanbao-search`](./finch-yuanbao-search/) — live web search through Tencent Yuanbao Search, returning ranked results with title, URL, source site, date and snippet so the AI can cite what it looked up.
- [`finch-markdown-editor`](./finch-markdown-editor/) — edits Markdown with contextual AI revisions and bm.md-powered WeChat Official Account previews.
- [`finch-notepad`](./finch-notepad/) — a global quick-memo notepad that reopens your last note every time: Markdown editor with image paste and tables, selection-to-composer quoting, and an AI tool that reads or creates notes (AI notes are marked separately in the list).
- [`finch-shell`](./finch-shell/) — opens a real interactive terminal in Finch with workspace-aware startup, full-screen terminal programs, colors, and resize support.
- [`finch-cli-bridge`](./finch-cli-bridge/) — pairs the `finch` command-line tool with Finch over a loopback-only, user-approved HTTP bridge, so a terminal can drive Sessions, watch events, and answer permission cards.
- [`finch-webui`](./finch-webui/) — runs a password-protected local browser UI for creating normal Chat or Space Sessions and viewing their replies as they stream.
- [`finch-cli`](./finch-cli/) — the `finch` command-line tool itself (`npm i -g finch-cli`); talks to `finch-cli-bridge`. See [`docs/finch-cli-design.md`](./docs/finch-cli-design.md) for the full protocol.

---

# Finch 小程序

为 [Finch](https://finchwork.app/) 提供专注、易用的扩展能力。

## 包

- [`finch-anydoc`](./finch-anydoc/)：让 Finch 把 Word、Excel、PPT、OpenDocument、RTF、EPUB、CSV 和 PDF 读成干净的 Markdown，长文档支持大纲与分页。
- [`finch-ocr`](./finch-ocr/)：用本地离线 OCR 引擎识别图片和截图里的文字，不需要 API Key，图片也不会上传云端。
- [`finch-image-gen`](./finch-image-gen/)：用 OpenAI GPT Image 2.5（或任意兼容 OpenAI 接口的中转站）生成和编辑图片，支持文生图、图生图、遮罩局部编辑、透明底抠图与自定义尺寸，另带一个可标注、可发回去继续改的瀑布流图片库。
- [`finch-knowledge`](./finch-knowledge/)：在 App View 中为本地文档和 OCR 图片建立 LanceDB 索引，供 Finch 检索带来源的资料片段。
- [`finch-ego-lite`](./finch-ego-lite/)：让 Finch 在独立的 [Ego Lite](https://lite.ego.app/) 任务空间中浏览网页，用户可以查看、接管并关闭 Agent 的页面。
- [`finch-helper`](./finch-helper/)：一个基于官方文档知识库回答 Finch 用法、功能与小程序开发问题的助手。
- [`finch-delivery`](./finch-delivery/)：记录和浏览 AI 生成的交付物（Markdown、Word、PPT、PDF、Excel、网页、图片），以卡片画廊面板展示，支持 Markdown 文字预览和跨会话浏览。
- [`finch-family-finance`](./finch-family-finance/)：把每月家庭资产盘点变成一张真正的资产负债表——AI 从截图或表格录入快照，只读面板和 HTML 报表跟踪净资产、流动性分层、被动收入覆盖度、房贷安全线与集中度。
- [`finch-multi-agent`](./finch-multi-agent/)：在当前对话里把一个目标拆成多个并行的子智能体会话，通过不可变产物、版本化报告和结构化交接协作。
- [`finch-dataview`](./finch-dataview/)：把 Markdown 笔记当数据库——一条记录一个文件，frontmatter 是类型化字段，AI 和你在同一份视图上同时改。
- [`finch-yuanbao-search`](./finch-yuanbao-search/)：用腾讯云元宝搜索做联网检索，返回带标题、链接、来源站点、时间和摘要的排序结果，让 AI 能给出查过的出处。
- [`finch-skin-studio`](./finch-skin-studio/)：设置首页背景图与平铺方式，把 AI 设计或当前使用的配色保存为自定义皮肤，用卡片画廊面板在 6 套内置与自定义皮肤间切换。
- [`finch-markdown-editor`](./finch-markdown-editor/)：专注 Markdown 编辑体验，支持上下文 AI 改稿与 bm.md 驱动的公众号预览。
- [`finch-notepad`](./finch-notepad/)：全局快速记事本，每次打开自动回到上次的记事——Markdown 编辑器支持图片粘贴与表格，框选文字可引用到输入框，AI 也能读取或创建记事（列表里单独标记 AI 记录）。
- [`finch-shell`](./finch-shell/)：在 Finch 中打开真正的交互式终端，支持工作区目录启动、全屏终端程序、彩色输出与尺寸同步。
- [`finch-cli-bridge`](./finch-cli-bridge/)：把 `finch` 命令行工具与 Finch 配对——通过一个只监听本机、需要用户点头确认的 HTTP 桥接，让终端能创建/驱动会话、查看事件、应答权限卡。
- [`finch-webui`](./finch-webui/)：启动受密码保护的本地浏览器界面，用来创建普通 Chat 或 Space 会话，并实时查看流式回复。
- [`finch-cli`](./finch-cli/)：`finch` 命令行工具本体（`npm i -g finch-cli`），与 `finch-cli-bridge` 对接。完整协议见 [`docs/finch-cli-design.md`](./docs/finch-cli-design.md)。
