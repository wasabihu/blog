---
title: "砍掉 Node @playwright/mcp 换 605 KB 纯 Rust 管道：Moli 提速 6×、内存降 90.7%（官方 M4 复现）"
description: "用 605 KB 纯 Rust 管道 MCP（sessfork-mcp）替代 Node Playwright 驱动 Moli：官方 M4 复现内存降 90.7%、提速 2.76×，已开源。"
pubDate: 2026-11-25
lang: zh
tags:
  - "Rust"
  - "Moli"
  - "CDP"
  - "Performance"
project: "sessfork"
coverImage: "/images/benchmark-v014-zh.png"
crossPosts:
  - label: "Moli 官方复现"
    url: "https://github.com/lexmount/moli/discussions/3465#discussioncomment-19846839"
  - label: "掘金原文"
    url: "https://juejin.cn/post/7711755205218533418"
---
让 Claude Code、Cursor、Codex 这类 AI 编程 Agent 自动操作需要登录的网页时，你大概率遇到过两个极烦人的问题：

1.  **抢焦点**：连上本地 Chrome DevTools，Agent 每次切标签、点按钮都会把窗口弹到最前面，写代码思路瞬间被打断；
2.  **吃内存**：换成后台无头 `chrome-headless-shell` + `@playwright/mcp`，开上十来个隔离上下文，内存轻松飙到 **2.5 GB+**，Node 包装层冷启动还要等快 2 秒。

我之前开源了 [`sessfork`](https://github.com/wasabihu/sessfork)（MIT 协议、Python 零第三方依赖），通过无锁快照提取指定域名的 Chrome SQLite `Cookies` 与 LevelDB `LocalStorage`，热重载进后台无头浏览器，先解决了“不抢前台窗口”的痛点。

但在 v0.1.4 接入最近很火的 Rust 无头浏览器 [`lexmount/moli`](https://github.com/lexmount/moli)（2.4 万+ Star）时，压测跑出了一个让我愣了一下的结果——也直接催生了一次彻底的 Rust 重写。

***

## 一、反直觉的瓶颈：为什么 Moli 套 Playwright MCP 反而比 Chrome 慢 2 倍？

为了测出真实多 Agent 并发场景下的表现，我写了一份零外网依赖、可本地一键复现的 12 上下文重型压测脚本（`python3 scripts/stress_test.py --heavy-compare`）：

*   **12 个并发隔离上下文**，各自注入独立的 Cookie + LocalStorage JWT；
*   每个页面包含 **1,775 个真实 DOM 节点**（总计 21,300 活跃节点）；
*   先顺序建立 12 个上下文，再乱序交错导航验证 0 跨上下文串号，且**每次导航都拉取完整无障碍树（Full AX Tree）**。

最初直接拿 Node 版 `@playwright/mcp` 驱动 Moli 时，结果非常分裂：

*   **内存确实大降**：总 RSS 从 Chrome 的 \~2.5 GB 降到了 \~600 MB；
*   **速度却惨败**：总耗时居然比 `chrome-headless-shell` 慢了接近一倍（M4 复现中 25.41s vs 11.65s）。

顺着链路往下查，问题根本不在 Moli，而是夹在中间的 **Node + Playwright 包装层**：

1.  **固定包袱太重**：`@playwright/mcp` 自身常驻 \~272 MB Node 内存，`npx` 启动一次冷耗时 1.2–1.8 秒；
2.  **JS 运行时反复注入**：Playwright 为了生成 aria-snapshot，会把庞大的 JS 辅助脚本注入到每一个独立 V8 上下文堆中，再通过 WebSocket/TCP 往返传输 CDP 指令。

换句话说：你明明换了一个轻量 Rust 浏览器，却给它套了一层比浏览器本身还重、还爱往 V8 里塞脚本的 Node 外壳。

***

## 二、把中间层砍干净：605 KB 纯 Rust 管道 MCP（`sessfork-mcp`）

既然问题出在包装层，索性用纯 Rust 从零写一个原生 MCP Server 直接对接 Moli：[`rust/sessfork-mcp`](https://github.com/wasabihu/sessfork/tree/main/rust/sessfork-mcp)。

核心设计坚持极简和系统级可靠：

1.  **零重型运行时**：只依赖 `serde`、`serde_json`、`libc`，不引 Tokio 异步全家桶，开启 `lto = true` / `codegen-units = 1` / `strip = true` / `panic = "abort"`，v0.1.4 发布版二进制仅 **605 KB**（最新 `main` 加上原生 WebMCP 和 Markdown 提取后为 **686 KiB**）；
2.  **OS 管道 FD 3/4 直连 CDP（零 TCP 端口）**：直接用 `pipe()` + `dup2()` 拉起 `moli serve --remote-debugging-pipe`，走 NUL (`\0`) 分隔 JSON 帧通信：
    *   本机不暴露任何 `localhost` 调试端口；
    *   **内核级防孤儿进程**：哪怕 Agent 宿主把 `sessfork-mcp` 直接 `SIGKILL`，操作系统也会自动关闭 FD 3，Moli 读到 EOF 立刻退出，不会在后台留僵尸进程；
3.  **直调原生 CDP 无障碍树与存储接口**：直接发 `Accessibility.getFullAXTree`、`Storage.clearCookies` / `Storage.setCookies` 以及带版本戳（`__sessfork_ls_rev`）的 `Page.addScriptToEvaluateOnNewDocument`，零 Playwright JS 注入，50 个域名登录态热重载中位数压到 **5.9 ms**；
4.  **安全最小化**：刻意不暴露 `browser_cookie_list` / `browser_storage_state` 等会回显凭证原值的工具，所有状态文件读写严格 `canonicalize` 限制在 `--output-dir` 沙箱目录内（拦截 `..` 穿越与符号链接逃逸）。

***

## 三、Moli 官方团队 Apple M4 独立五轮复现数据

我把实测结果发到 [lexmount/moli Discussion #3465](https://github.com/lexmount/moli/discussions/3465) 后，Moli 官方团队在 **Apple M4（24 GB 内存）** 上用仓库里同一份脚本做了 **1 次预热 + 5 轮正式测量的中位数复现**（三套方案每轮 12/12 隔离检查全部通过）：

| 测试方案（Apple M4 24 GB，5 轮中位数）                 | 12 页重型 DOM 总耗时 |    结束总内存 RSS    | 相对 Chrome 变化                                                 |
| :------------------------------------------ | :------------: | :-------------: | :----------------------------------------------------------- |
| `chrome-headless-shell` + `@playwright/mcp` |    `11.65 s`   |  `2,439.5 MiB`  | 基准                                                           |
| `moli` + `@playwright/mcp`（Node 包装）         |    `25.41 s`   |   `575.6 MiB`   | 内存 `-76.4%`，速度 `0.46×`                                       |
| **`moli` + `sessfork-mcp`（纯 Rust 管道）**      |  **`4.22 s`**  | **`226.3 MiB`** | **内存 `-90.7%`（10.78× 更小），提速 `2.76×`（比 Node+Moli 快 `6.02×`）** |

![benchmark-v014-zh.png](/blog/images/benchmark-v014-zh.png)

我本机 **Apple M5（24 GB）** 的单轮对照测试也呈现出完全一致的数量级优势：

*   **总内存 RSS**：`2,531.4 MB`（15 个进程）→ **`260.4 MB`**（单进程，**-89.7%**）；
*   **MCP 冷启动 `initialize`**：`1,787.5 ms` → **`4.6 ms`**（空闲常驻仅 **1.7 MB**）；
*   **50 域名登录态热重载 p50**：`263.8 ms` → **`5.9 ms`**。

这次压测还顺手给 `lexmount/moli` 上游贡献了两个底层修复 PR：

*   **[#3470](https://github.com/lexmount/moli/pull/3470)**（修复 `mousedown`/`mouseup` 下 `MouseEvent.detail` 恒为 0）：提交 **56 分钟**即被作者 `@ldm0` LGTM 合并；
*   **[#3471](https://github.com/lexmount/moli/pull/3471)**（修复 `awaitPromise` 下同流 `Runtime.consoleAPICalled` 晚于 `evaluate` 响应到达的乱序问题）：上游 Linux 全套 22/22 CI 全绿。

同时，`sessfork-mcp` 也获官方邀请入选 ***Built with Moli*** 专栏的首期展示项目。

***

## 四、进阶玩法：原生 WebMCP 零点击调用 + 无排版 Markdown 提取

就在最新合入 `main` 的提交（`3d4f388`）中，我把 Moli 原生自带的两项杀手级能力也桥接进了 `sessfork-mcp`（共 16 个核心工具）：

1.  **原生 WebMCP 零点击执行**（`browser_webmcp_list` + `browser_webmcp_call`）：直接发现并调用网页注册的 `document.modelContext` / `<form toolname="...">` 工具，自动继承分叉进来的 Chrome 登录态，不需要模拟点按钮填表单；对于需要人工确认的声明式表单，默认 fail-closed 必须显式传 `confirm: true`。
2.  **结构优先 Markdown 提取**（`browser_extract_markdown`）：直接从实时 SPA DOM（支持传 CSS `selector` 如 `main` / `article`）提取干净 Markdown，**不触发任何布局与重绘管线**。

***

## 五、诚实的边界与双引擎解法

技术选型不能只报喜不报忧：目前 Moli 在 Lexbench 上的网页兼容率约 **80.7%**（对比 Chrome 的 \~99.9%），遇到重度 WebGL、复杂 Canvas 或极严反爬站点时，依然绕不开 Chromium。

所以 `sessfork --setup` 默认启用了 **`--engine dual` 双引擎路由**：

*   **主力引擎 `sessfork-moli`（纯 Rust，空闲 1.7 MB）**：负责 80%+ 日常文档、后台看板、API 控制台与 WebMCP 交互；
*   **兜底引擎 `sessfork-browser`（`chrome-headless-shell`，未调用时 0 MB 内存）**：只有碰到 Moli 搞不定的复杂站点时才按需拉起。

### 30 秒上手体验

**如果你只想纯体验 Moli + Rust MCP（零 Python、零 Node.js、零 Chrome）：**

```bash
curl --proto '=https' --tlsv1.2 -fsSL https://github.com/lexmount/moli/releases/latest/download/moli-installer.sh | sh
curl -fsSL https://raw.githubusercontent.com/wasabihu/sessfork/main/install.sh | bash -s -- --rust-mcp-only
claude mcp add moli-browser -- ~/.local/bin/sessfork-mcp
```

**如果你想加上本地 Chrome 登录态分叉 + 双引擎自动兜底：**

```bash
curl -fsSL https://raw.githubusercontent.com/wasabihu/sessfork/main/install.sh | bash
sessfork github.com linear.app
```

*   **GitHub 源码（MIT）**：<https://github.com/wasabihu/sessfork>
*   **Moli 官方 M4 独立复现讨论帖**：<https://github.com/lexmount/moli/discussions/3465>
*   **完整压测脚本与原始 JSON 数据**：<https://github.com/wasabihu/sessfork/blob/main/docs/benchmarks.md>

如果这篇文章对你在折腾 AI Agent 浏览器 MCP 时有所启发，欢迎点个 Star 或在评论区一起探讨无头浏览器与 MCP 性能优化的踩坑经历。
