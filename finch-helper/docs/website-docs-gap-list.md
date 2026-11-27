# finch-website 文档查漏补缺清单（2026-11-16）

调研基线：finch 仓库 tag `v1.8.0`（已发布）+ `feat/1.8.1`（未发布）；website `pages/docs` 现状（最后更新 11-12，Changelog 到 1.6.3）。

## 0. 范围校准

- 消息里说 Changelog 缺口 1.5.5→1.8.0，实际 website 已有 1.6.0–1.6.3（finch-helper 的 kb.json 旧是因为 8-22 生成时只到 1.5.4）。**真实缺口：1.7.0、1.7.1、1.7.2、1.7.3、1.7.5、1.8.0 共 6 个版本**（无 1.7.4 tag，不发版不写）。
- 现有 docs 共 20 篇（zh+en 双语），**没有任何一篇提到 Bot**——文档体系整体停留在「助理」概念之前。
- Session 容器 inbox/assistant 模式其实已有专页 `minitools-containers.md`（含两种模式流程图），不缺页，只需校对更新。

## A. 新增页面（双语 zh + en，共 5 篇新文档 + 6 版 Changelog）

| 页面 | 内容要点 | 面向 |
|---|---|---|
| `bots.md` | Bot 系统总览：内置 Finch Bot 与独立主目录；创建 Bot（引导对话生成、不要求先写指令）；头像（DiceBear 风格、动画、自定义）；身份文件（FINCH.md/SOUL.md/BOT.md 概览，不写注入机制）；Bot 菜单（重命名/复制链接/新窗口/归档）；关注与未读红点；Bot 会话固定精简模式 | 用户 |
| `bots-collab.md` | Bot 协作：@名字 提及；Bot 间收发消息；委托走后台会话并回执；状态查询/停止；等待代答；结构化任务。**不写 model 参数（1.8.1 未发布）** | 用户 |
| `appcall.md` | 「用对话管理系统能力」：让 Finch 换肤/定制主题、设首页背景、列模型、建/改名/删空间、保存个人偏好。面向用户视角，不暴露内部工具名 | 用户 |
| `session-modes.md` | 精简聊天模式（IM 式）：气泡分组、居中提示、悬停三点菜单、交付卡内联、按间隔显示时间、右键菜单；与普通模式的差别 | 用户 |
| `wechat.md` | 微信远程派活场景：微信里给 Finch 发消息派活、结果回到微信；Bot 收件箱模式 | 用户 |
| `Changelog/1.7.0–1.8.0` | 6 个版本 × 双语，见 D 节素材 | 用户 |

## B. 更新现有页面

| 页面 | 需要补/改 |
|---|---|
| `welcome.md` | 文档导航加 5 篇新页；「助理」相关表述对齐 Bot 联系人体验 |
| `spaces.md` | Space 与 Bot 的关系（Bot 可把活派进空间、空间会话独立）；空间模型配置 |
| `automation.md` | Bot 自有自动化（执行与回执走独立后台会话）；创建时可指定模型；运行时隔离期间暂停调度 |
| `deeplinks.md` | 与 `deeplinkUri.ts` 核对：当前路由 host 为 `open` / `toys` / `models` / `oauth`；文中 `finch://new`、`finch://chat?message=` 需实测确认是否仍支持，不支持则删；补 Bot 复制链接 |
| `memory.md` | 1.7.5 压缩改进的用户可感知面：摘要保留未完成任务清单、超长会话分片压缩不中断 |
| `models.md` | Provider v2 模型定制；内联填写完整模型配置；个人/组织账号切换；自定义 Base URL 探测 |
| `shortcuts.md` | 新增可配置快捷键设置页（1.8.0）；⌘` 模型菜单快捷键 |
| `themes.md` | 小程序 `ctx.appearance` 能力（1.6.3 已发布，主题页未提）；AI 设计皮肤入口现状核对 |
| `tools.md` | 小程序工具默认按需加载、systemPrompt 只留一句话索引（用户感知：装再多工具不膨胀） |
| `context-and-files.md` | 项目规则（AGENTS.md）与 Bot 规则（BOT.md）承载方式变化后的用户表述 |
| `minitools-reference.md` | ctx 命名空间补齐：`appearance`、`appView`、`collaboration`、`composer`、`models`、`notifications`、`panel`、`spaces`、`artifacts`、`events`、`browser`（以 finch.d.ts 为准逐一对） |
| `minitools-sessions.md` | `sessions.send/wait/respond` 等待与代答；会话事件分页；Bot 等待事件 |
| `minitools-publishing.md` | 社区注册表现状核对：`.fapp` 离线包安装（1.8.0）、社区分类、更新流程 |
| `minitools-quickstart.md` / `minitools-lifecycle.md` | 小改：安装方式补 `.fapp` 双击安装；按需加载对生命周期的影响 |
| `skills.md` | 小程序携带 skills 的规则（插件 skills 随启用/禁用生效） |

## C. 明确不写

- Bot.send `model` 参数、`applyDelegatedSessionModel` 等 1.8.1 未发布内容
- 内部实现：stress 压测、diagnostics、迁移检查点、timeline 渲染修复、token 计数、system prompt 注入机制细节
- 微信 bot 的部署细节（未发布 npm，只写场景与入口）

## D. Changelog 素材（git log 提炼，v1.6.3..v1.8.0）

**1.7.0**：i18n 收口（用户无感，一句话带过）。
**1.7.1**：修复 Codex/Claude OAuth 登录回调失败；正式包遥测修复。
**1.7.2**：图片预览标题栏格式芯片；中文路径图片预览修复；代码高亮异步化（长代码不卡）。
**1.7.3**：小程序可打开新对话并预填草稿；初始化引导修复（首次启动体验）；ripgrep 缺失时搜索回退；文件预览面包屑。
**1.7.5**：跨版本升级数据迁移（1.6.x 直升不丢数据）；Windows 安装失败分类提示与安全重试；会话压缩按容量分片、保留任务清单。
**1.8.0**（大版本，Bot 系统）：
- Bot 助理体系全套：联系人式侧栏、创建/头像/身份/关注/未读/归档、托盘关注分组
- Bot 协作：@提及、互发消息、后台委托+回执、状态/停止、等待代答、结构化任务
- 精简聊天模式改版：IM 式表达、居中提示、三点菜单、交付卡内联、时间分组
- 三栏布局实验室 + 活动栏
- 模型：Provider v2、内联配置、个人/组织账号、国内镜像更新、后台静默下载
- PDF/Word/Excel 本地只读预览；`.fapp` 小程序安装；可配置快捷键页
- 小程序按需加载；老鸟模式（acceptEdits 追加会话目录）
- 任意对话可让 AI 新建助理

## E. 执行顺序建议

1. 先写 5 篇新页（bots / bots-collab 优先，占用户提问大头）
2. 补 6 版 Changelog（素材 D 节已备）
3. 逐页更新 B 节（deeplinks 需先实测路由）
4. website 合入后，finch-helper 跑 `npm run kb` 重新生成 + 部署
