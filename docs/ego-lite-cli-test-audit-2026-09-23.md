# finch-ego-lite · Ego CLI 调用审计

> 日期：2026-09-23
> 场景：排查并修复「Ego 浏览器徽标在 在线 / 离线 之间来回抖动」
> 目的：把调试过程中所有触碰 Ego CLI 与 Ego 进程的操作完整列出，便于复核副作用与影响面

## 环境

| 项 | 值 |
|---|---|
| Ego Lite | 调试开始时 `0.5.0.32`，11:14 自升级到 `0.5.1.11` |
| CLI 入口 | `~/.local/bin/ego-browser`（符号链接 → `~/.local/share/ego/active_version_dir/Helpers/ego-browser` → `/Applications/ego lite.app/Contents/Frameworks/ego Framework.framework/Versions/<ver>/Helpers/ego-browser`） |
| finch-ego-lite | `0.1.4`（问题版本）→ `0.1.5`（本次修复） |
| 运行方式 | 扩展以「假宿主」方式在 Node 里直接加载 `dist/index.js`：自造 `ctx`，捕获 `composerActions.register` / `tools.register` 的 handle，不启动 Finch、不花 token |

调试开始时 Ego 并未运行（由本次调试启动），结束后保持运行状态。

## 1. 手敲的 CLI 命令

共 **24 次实际执行**。

| 命令形式 | 次数 | 目的 |
|---|---:|---|
| `~/.local/bin/ego-browser --version` | 7 | 版本探测：1 次摸底 + 5 次计时 + 1 次符号链接还原后复核 |
| `~/.local/bin/ego-browser --help` | 3 | 摸 CLI 命令面：1 次 + 新旧版对比 2 次 |
| `ego-browser nodejs < <脚本>` | 11 | 见第 2 节脚本清单 |
| `ego-browser onboarding` | 1 | 验证 0.5.1.11 移除该 topic 后的行为（静默退出，退出码 0） |
| `<旧版二进制> nodejs < 脚本>` | 1 | 直接调用 `Versions/0.5.0.32/Helpers/ego-browser` 枚举旧版 API |
| `<旧版二进制> --help` | 1 | 新旧 `--help` 输出对比 |

另有 **2 次失败尝试**：`ego-browser nodejs -e '<多行脚本>'` 被 shell 拆行，报 `SyntaxError: Invalid or unexpected token`，脚本**从未执行**。此后统一改用 stdin（`nodejs < file.js`）方式。

## 2. CLI 运行时脚本（11 次 `nodejs`）

| 脚本 | 次数 | 作用 |
|---|---:|---|
| `ego-setup.js` | 1 | 建 space + 开页面（**本次唯一新建 space 的脚本**） |
| `ego-stat.js` | 6 | 复刻扩展的 detailed status 脚本（含 `ego-probe.sh` 内联版） |
| `ego-slow.js` | 1 | 并发测试：占住 CLI 连接 9 秒，同时另一个进程跑 status |
| `ego-shape.js` | 1 | 探数据结构：确认 `listTaskSpaces()` 不返回 `tabs` |
| `ego-globals.js` | 2 | 枚举 `globalThis` 全部名字，做新旧版 API 表面 diff |
| `ego-list-spaces.js` | 1 | 列出全部任务空间（核对 footprint） |
| 内联清理脚本 | 1 | 遍历 agent space 调 `completeTaskSpace(id, { keep: false })` |

### ego-setup.js（唯一建 space 的脚本）

```js
const space = await useOrCreateTaskSpace("probe space");
await switchTaskSpace(space.id);
await openOrReuseTab("https://example.com", { wait: true, timeout: 20 });
const tabs = await listTabs();
cliLog(JSON.stringify({ space, tabs }));
```

### ego-stat.js（复刻扩展的 detailed 状态脚本）

```js
const spaces = await listTaskSpaces();
let initialTab = null;
if (spaces.some(space => space.ownership === 'agent')) {
  initialTab = await currentTab().catch(() => null);
}
let initialSpaceId = null;
const result = [];
for (const space of spaces) {
  const item = Object.assign({}, space);
  if (space.ownership === 'agent') {
    try {
      await switchTaskSpace(space.id);
      item.tabs = await listTabs();
      if (initialTab && item.tabs.some(tab => tab.targetId === initialTab.targetId)) initialSpaceId = space.id;
    } catch (error) {
      item.tabsError = String(error && error.message ? error.message : error);
    }
  }
  result.push(item);
}
cliLog('__EGO_STATUS__' + JSON.stringify(result));
```

### ego-slow.js（并发占用测试）

```js
cliLog('slow start');
await new Promise((resolve) => setTimeout(resolve, 9000));
cliLog('slow done');
```

### ego-shape.js（探结构）

```js
const spaces = await listTaskSpaces();
cliLog('SPACES:' + JSON.stringify(spaces, null, 1));
const tabs = await listTabs().catch(e => 'ERROR:' + e.message);
cliLog('LISTTABS:' + JSON.stringify(tabs));
const cur = await currentTab().catch(e => ({ error: e.message }));
cliLog('CURRENTTAB:' + JSON.stringify(cur));
```

### ego-list-spaces.js（列空间）

```js
const spaces = await listTaskSpaces();
cliLog('COUNT:' + spaces.length);
cliLog(JSON.stringify(spaces, null, 1));
```

### 内联清理脚本

```js
const spaces = await listTaskSpaces();
for (const s of spaces) {
  if (s.ownership === "agent") { await completeTaskSpace(s.id, { keep: false }); cliLog("closed " + s.id); }
}
cliLog("remaining: " + JSON.stringify(await listTaskSpaces()));
```

> `ego-globals.js` 的完整版（含一长串内置全局名过滤正则）在 `/tmp/ego-globals.sh`，正文从略。

**写入性操作**只有 `useOrCreateTaskSpace` / `openOrReuseTab`（建 space、开页面）和一次 `completeTaskSpace`（关 space）。没有触碰 profile、没有 `import`、没有下载、没有改用户空间。

## 3. 扩展自身的调用路径（非手敲，由被测代码发起）

假宿主共跑 **11 轮**，单轮 45s ~ 140s：

| 脚本 | 轮数 |
|---|---:|
| `ego-host.mjs`（纯徽标轮询） | 2 |
| `ego-stress.mjs`（12 轮 × 4 动作 + CPU 负载） | 2 |
| `ego-freeze.mjs`（SIGSTOP 冻结验证） | 3 |
| `ego-verify.mjs` / `ego-verify-old.mjs`（新旧版 A/B） | 各 1 |
| `ego-check.mjs`（隐藏 CLI 探测） | 2 |

调用量结构：

- 0.1.4 的 5 秒心跳，每次刷新 = **1 次 `--version` + 1 次 `nodejs` 状态脚本** → 约 24 次 spawn / 分钟
- 压测轮额外 12 × 4 = **48 次动作脚本**，每次动作前一次空间解析读取、动作后一次详情刷新
- 总计数百次 spawn（**估约 500 次**，未逐次记账）

0.1.5 起心跳只做进程探测，**不再 spawn CLI**，这本身就是修复的一部分。

真实 Finch 里另外走过 3 个动作脚本（`open_url` / `snapshot` / `status`），即 `google` 任务空间那次。

## 4. 非 CLI、但同样触碰 Ego 的操作

| 操作 | 次数 | 说明 |
|---|---:|---|
| `pgrep -f '/ego lite.app/Contents/MacOS/ego lite'` | 40（循环）+ 十余次零散 | 存活探测，验证该模式在本机稳定命中 |
| `open -a "ego lite"` | 若干 | 启动与前置窗口 |
| `kill -STOP` / `kill -CONT` | 各 3 | 模拟「浏览器无响应」；最后一次 `-STOP` 后脚本被本轮网络中断打断，但因期间 Ego 自升级换了 PID，**没有留下冻结进程**，已用 `ps` 确认状态为 `S` |
| `osascript -e 'quit app "ego lite"'` + 重新 `open` | 1 | 验证「真离线 / 真上线」 |
| 符号链接改名隐藏 `ego-browser` 13 秒后还原 | 3 | 模拟升级窗口期 CLI 不可用；已核对还原 |
| `minitools remove` / `add` / `reload` / enable | 各 3 | 反复装同一份 0.1.5 tarball |

## 5. 副作用与影响面

**创建过的任务空间**

| 时间 | 来源 | 内容 |
|---|---|---|
| ~11:09 | `ego-setup.js` | 1 个 `probe space`（example.com） |
| ~11:12 | `ego-stress.mjs` 12 轮 `open_url` | 默认名 `web task`，各轮 `useOrCreateTaskSpace("web task")` 又生成若干（id 到 2、3） |

压测中出现的 `task space not found: 2`、`No task space resolved` 属于这批自造空间的 id 变化所致（由此也暴露出扩展侧「旧 space id 失效未兜底」这一独立问题，本次未修）。

**它们如何消失**：11:13 最后一次列空间还剩 1 个 `web task`；11:14 Ego 自升级重启后（主进程 PID `58628` → `67230`）已清空；11:22 清理脚本一条「已关闭」都未输出，说明当时已无 agent 空间。

**当前 footprint**

```
COUNT: 1
id 1  name "google"  ownership agent  tabs: Google / 新标签页
```

只有按需求新建的 `google` 空间存活；无 `probe space`、无 `web task`、无 example.com 残留标签页、无用户自有空间被改动。Ego 进程保持运行。

## 附 A：0.5.0.32 → 0.5.1.11 的 API 对比结论

结论：**没有任何功能性 / API 变化**。

| 对比项 | 结果 |
|---|---|
| CLI 运行时 API 表面 | 新旧各 **155 个名字，零新增零删除**（直接跑两个版本的二进制枚举 `globalThis`） |
| 随包 skill 文档 | `ego-skills/ego-browser/` 整个目录（`SKILL.md`、`references/api.md`、`learnings/`、`scripts/`）`diff -rq` 完全一致 |
| CLI `--help` | 唯一差异：`onboarding` topic 被移除（该命令现静默退出 0，首次引导改在应用内完成） |
| 内置运行时 | chromium `152.0.7977.54`、node `v24.18.1`，两版一致 |

因此扩展无需为该升级同步任何功能。

## 附 B：本次调试的产出

- 修复提交：`eefa189 fix: stop the Ego badge from flickering 在线/离线`
- 版本提交：`56333ee chore: bump finch-ego-lite to 0.1.5`
- 本地安装产物：`/tmp/finch-ego-lite-0.1.5.tgz`（`dist` 与仓库构建字节一致，已装机 reload）
- 验证脚本：`/tmp/ego-check.mjs`、`/tmp/ego-verify.mjs`、`/tmp/ego-stress.mjs` 等

### 关键验证结论

| 场景 | 0.1.4 | 0.1.5 |
|---|---|---|
| Ego 进程在、CLI 探测断 13s | 在线 → 离线 → 在线（2 次翻转） | 全程在线，0 次翻转 |
| 真正退出 Ego | — | 约 1 秒内正确变离线 |
| 重新启动 Ego | — | 正常回到在线 |
