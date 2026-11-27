# WebUI Bridge

Use Finch from a browser while keeping the actual work inside Finch. WebUI Bridge starts a password-protected local page where you can create normal chats or Space conversations and watch replies appear as they stream.

## What you get

- A clean two-column chat page in any local browser.
- A left sidebar grouping WebUI conversations into **Chats** and **Spaces**.
- Start a new normal chat or Space conversation directly from an empty composer; no title form.
- The first message atomically creates the conversation and becomes its truncated title.
- An official-style model picker grouped by provider, with provider icons and optional supported reasoning-strength levels for the first and later messages.
- Live streaming responses with safe GitHub-flavored Markdown rendering.
- Your message and a pending "Finch is thinking" bubble appear instantly; every assistant message of a turn keeps its own bubble instead of collapsing into the final answer.
- A compact status line shows which tool Finch is running while it works.
- A compact composer: `Enter` sends, `Shift + Enter` inserts a line break, and long input grows upward.
- A small settings menu in Finch for the port, access password, and service start/stop control.

## Start using it

1. Install and enable **WebUI Bridge** in Finch.
2. Open the mini tool's settings menu in Toolcase.
3. Choose **Configure port and password**, set a port and an access password.
4. Choose **Start WebUI service**.
5. Open the URL shown in the status row, for example `http://127.0.0.1:47652`, in a browser on the same Mac.
6. Sign in with your access password and start a normal chat or choose a Space.

## Important boundary

The page can only display and control conversations that **WebUI Bridge created**. It intentionally cannot read your existing Finch chats or sessions owned by another mini tool. This is a Finch permission boundary, not a filter you can turn off.

## Security

- The service listens only on `127.0.0.1`; it is for browsers on the same machine, not LAN or internet access.
- The **Agent event** permission has exactly one use: showing the tool status line for sessions this bridge created. Assistant text, reasoning text and tool input/output are never forwarded to the browser.
- The access password is stored only as a secure salted hash.
- Browser login sessions are held only in memory and expire when Finch or the service stops.
- Stopping the service immediately closes connected event streams.

## When a port is busy

Choose **Configure port and password**, enter another port between `1024` and `65535`, then start the service again.

---

# WebUI 桥接

让你在浏览器里使用 Finch，同时所有实际工作依然由 Finch 完成。WebUI 桥接会启动一个受密码保护的本地页面：你可以新建普通 Chat 或 Space 会话，并实时看到回复逐步流出。

## 能做什么

- 在任意本机浏览器中使用简洁的双栏聊天页面。
- 左侧按 **普通 Chat** 和 **空间** 归类 WebUI 会话。
- 点击新建后直接进入输入框，可选择普通 Chat 或某个 Space，无需填写标题。
- 首条消息会原子地创建会话，并自动裁剪为会话标题。
- 参考官方菜单按 Provider 分组显示模型与品牌图标；支持选择模型允许的推理强度，用于首条和之后的消息。
- 在右侧对话区实时显示流式回复，并安全渲染 GitHub 风格 Markdown。
- 发出消息后立刻显示你的气泡与「正在思考」气泡；同一轮里 AI 的每条回复都会保留为独立气泡，不会被压缩成最后一条结果。
- 输入框默认单行；`Enter` 发送，`Shift + Enter` 换行，内容变长时向上扩展。
- Finch 小程序设置菜单只提供端口、访问密码与服务启停控制。

## 开始使用

1. 在 Finch 中安装并启用 **WebUI 桥接**。
2. 在 Toolcase 打开该小程序的设置菜单。
3. 选择 **配置端口和访问密码**，填写端口和访问密码。
4. 选择 **启动 WebUI 服务**。
5. 在同一台 Mac 的浏览器中打开状态行显示的地址，例如 `http://127.0.0.1:47652`。
6. 输入访问密码登录，然后新建普通 Chat 或选择一个 Space。

## 重要边界

页面只能展示和控制**由 WebUI 桥接创建的会话**。它不会、也不能读取你已有的 Finch 对话或其它小程序拥有的会话；这是 Finch 的权限边界，不能通过设置关闭。

## 安全说明

- 服务只监听 `127.0.0.1`，仅限同一台机器上的浏览器访问，不对局域网或互联网开放。
- **Agent 事件**权限只用于一件事：为本桥接创建的会话显示工具状态行。助手正文、思考正文以及工具的输入输出都不会被转发到浏览器。
- 访问密码仅以加盐哈希的安全形式保存。
- 浏览器登录会话只保存在内存中；Finch 或服务停止后会自动失效。
- 停止服务会立即断开所有实时事件流。

## 端口被占用时

重新打开 **配置端口和访问密码**，输入 `1024` 到 `65535` 之间的另一个端口，再次启动服务即可。
