---
title: "24 GB 笔记本零 Swap 并发 160 个 AI 浏览器：换纯 Rust MCP 连 Chrome 也省 503 MB"
description: "24 GB MacBook 零 Swap 实测并发 160 个隔离 AI 浏览器（320 活进程、93 MB/人）；仅换 816 KiB 纯 Rust MCP 挂原版 Chrome 也省 503 MB"
pubDate: 2026-11-27
lang: zh
tags:
  - "Rust"
  - "MCP"
  - "Concurrency"
  - "Benchmarks"
project: "sessfork"
coverImage: "/images/benchmark-v022-zh.png"
crossPosts:
  - label: "GitHub Benchmarks"
    url: "https://github.com/wasabihu/sessfork/blob/main/docs/benchmarks.md"
  - label: "掘金原文"
    url: "https://juejin.cn/post/7712564916943945771"
---
如果你最近在折腾 Claude Code、Cursor 或多 Agent 并发抓数/巡检，大概率踩过同一个坑：刚并发起十几个带登录态的 Playwright MCP 浏览器，笔记本风扇起飞、内存直接飙红——16 个并发就能吃掉 **10.6 GB** 内存。

前几天我开源了 [`sessfork`](https://github.com/wasabihu/sessfork)（把本机 Chrome 指定域名的 Cookie / LocalStorage 零打扰分叉给后台无头 MCP 浏览器），并用 **816 KiB、零 Tokio 的纯 Rust** 重写了 MCP 桥接层 `sessfork-mcp`。

这周我补齐了通用 **`--cdp-url`**（不装第三方浏览器，直接挂任意本地 Chrome / `chrome-headless-shell` / CEF），并写了两套零外网、可一键复现的压力测试与对抗安全脚本，把四套技术栈拉到同一台 24 GB Apple Silicon MacBook 上做了次彻底摸底。

先看结论图，再逐项拆解背后的工程原理和我们真实踩到的上限：

![benchmark-160-agents-zh.png](/blog/images/benchmark-v022-zh.png)

***

## 一、最反直觉的实测：不换 Chrome，单换 Rust MCP 壳子也能砍掉 503 MB 浏览器自身内存

过去很多人觉得“Rust MCP 省内存”只是因为换掉了 Chromium 换成轻量引擎 `moli`。为了让变量彻底干净，我们这次用 `--cdp-url` 把 `sessfork-mcp` 和官方 `@playwright/mcp@0.0.85` 接到**完全相同的 `chrome-headless-shell 159` 二进制**上，跑同一套 12 路重型 SaaS 看板负载（每页 120 行表格 / 1,775 DOM 节点、12 套独立 Cookie+JWT 鉴权、每次导航强制全量拉取 AX 无障碍树，3 轮中位数）：

| 指标（12× 重型 DOM，3 轮中位数）    | Chrome + Node `@playwright/mcp` | **Chrome + Rust `sessfork-mcp --cdp-url`** | Moli + Node `@playwright/mcp` | **Moli + Rust `sessfork-mcp`（Unix Pipe）** |
| :----------------------- | :-----------------------------: | :----------------------------------------: | :---------------------------: | :---------------------------------------: |
| **MCP 冷启动 `initialize`** |           `1,240.4 ms`          |           **`3.2 ms`（快 `388×`）**           |          `1,260.5 ms`         |           **`2.8 ms`（快 `443×`）**          |
| **12 路重型 DOM 总耗时**       |           `2,357.9 ms`          |         **`1,527.8 ms`（快 `1.54×`）**        |          `5,451.2 ms`         |        **`1,509.2 ms`（快 `1.56×`）**        |
| **总活跃 RSS（浏览器 + MCP）**   |           `2,715.1 MB`          |  **`1,967.3 MB`（省 `747.8 MB` / `-27.5%`）** |           `652.4 MB`          |    **`273.8 MB`（小 `9.92×` / `-89.9%`）**   |
| **纯浏览器引擎 RSS**           |           `2,417.0 MB`          |       **`1,914.0 MB`（直降 `503.0 MB`）**      |           `381.5 MB`          |               **`253.0 MB`**              |
| **MCP 壳子 RSS（12 路负载）**   |         `298.4 MB`（Node）        |         **`53.9 MB`**（空载 `2.1 MB`）         |        `270.0 MB`（Node）       |         **`20.7 MB`**（空载 `1.7 MB`）        |
| **12 路隔离串号校验**           |          `12/12`（0 串号）          |              **`12/12`（0 串号）**             |         `12/12`（0 串号）         |             **`12/12`（0 串号）**             |

**为什么换掉外层 MCP 进程，连 Chrome 自己的渲染进程内存都少了 `503 MB`？**

拆开 CDP 轨迹就能看明白：Playwright MCP 在每个上下文抓页面快照时，需要向该标签页的 V8 引擎注入一段完整的 JavaScript aria-snapshot 运行时，12 个上下文就是 12 份独立的 V8 堆膨胀；而 `sessfork-mcp` 直接调用浏览器原生 CDP 协议的 `Accessibility.getFullAXTree`，**零主世界 JS 注入**，不仅更快（`1.54×`），还直接省下每个上下文几十 MB 的 V8 内存。

把单机上下文继续往上拉到 **48 并发（85,200 个活 DOM 节点）**：

*   `Chrome + Node`：`8,752.2 MB` / `9.92 s`（边际 `167.8 MB/ctx`）
*   **`Chrome + Rust --cdp-url`**：**`6,769.0 MB` / `5.01 s`**（边际 `133.4 MB/ctx`，**同 Chrome 直接省 `1.98 GB`、提速 `1.98×`**）
*   **`Moli + Rust Pipe`**：**`625.8 MB` / `4.90 s`**（边际 **`9.7 MB/ctx`**，比 Chrome+Node 小 **`13.99×`**，省下 **`8.13 GB`**）

***

## 二、压到 80% 内存熔断线：单台 24 GB MacBook 零 Swap 跑到 160 并发

为了让测试贴近真实生产环境，我们在 `scripts/bench_scale.py --swarm-ceiling` 里加了严格的硬熔断护栏：**整机剩余内存低于 20% 立即停跑、压测栈总 RSS 上限 `15.5 GB`、要求净 Swap 增量为 `0 MB`**，并用 `threading.Barrier` 确保所有并发 Agent 同时存活时抓峰值 RSS：

1.  **默认基准 `Chrome + Node @playwright/mcp`**：16 并发独立进程实测已吃掉 **`10.63 GB`**（其中光是 16 个 Node 壳子就占了 **`4.08 GB`**），单 Agent 均摊 `~665 MB`，24 GB 机器 80% 预算下极限约 **`22–23` 并发**。
2.  **`Chrome + Rust --cdp-url`（池化 Chrome）**：一路稳跑 16 → 32 → 48 → **`56` 并发**（`168/168` 任务全过、0 串号、总耗时 `3.85 s`、吞吐 `43.59 次/秒`、峰值 RSS `15.35 GB`、Swap `+0.0 MB`），均摊 **`~274 MB/Agent`**，原版 Chrome 并发密度提升 **`~2.5×`**。
3.  **`Moli + Rust Pipe`（100% 独立 OS 进程隔离）**：一路稳跑 16 → 32 → 64 → 96（吞吐峰值 **`53.70 次/秒`**）→ 128 → 144 → **`160` 并发**（**`320` 个同时存活的 OS 进程**、`480/480` 任务全过、0 串号、总耗时 `9.69 s`、冷启动 p95 **`57.6 ms`**、峰值 RSS **`14.94 GB`**、Swap **`+0.0 MB`**），单 Agent 均摊仅 **`~93.4 MB`**，密度达到默认 Chrome+Node 的 **`~7.0×`**。

***

## 三、压测顺手挖出的真实上限与零泄漏证明

好的压测报告不能只报喜，我们把压出来的真实天花板与稳定性验证全部写进了文档：

1.  **单进程 `FD_SETSIZE = 1,024` 上限（已提 [`lexmount/moli#3803`](https://github.com/lexmount/moli/issues/3803)，维护者 `@ldm0` 已确认接单排查）**：在单进程 `moli 1.1.27` 上试图突破 96 个上下文时，压到第 60 个上下文触发了 `net::ERR_CONNECTION_REFUSED`。用 `lsof` 现场抓取确认：单个上下文约占 `17` 个文件描述符（KQUEUE + Unix socketpair + 临时句柄），60 个正好跨过 `1,024`（实测 `1,063` 个 FD）。结论非常明确：**不要把上百个上下文硬塞进单个浏览器进程，直接按 `Moli + Rust Pipe` 多进程水平分片**，每个 Agent 仅 \~93 MB，既彻底绕开单进程 FD 墙，又能吃满多核 CPU。
2.  **500 轮高频热重载浸泡（零内存泄漏）**：连续 500 轮轮换 Cookie + LocalStorage Token 并校验新值生效（`500/500` 零脏读），`sessfork-mcp` 自身 RSS 在第 25 轮到第 500 轮锁死在 **`2.8 → 2.9 MB`（475 轮仅 `+0.1 MB`）**，两大浏览器引擎均在 GC 后稳定平台化（Moli 稳在 `78.8 MB`，Chrome 250 轮见顶 `687.7 MB` 后回落到 `637.1 MB`）。
3.  **强杀无孤儿 + 公开对抗安全审计**：
    *   Unix 走匿名管道 FD 3/4，`kill -9` 父进程后子进程在 **`13.9 ms`** 内感知内核 EOF 自动退出，零孤儿残留；Windows 端用 Win32 Job Object 同等兜底。
    *   `--cdp-url` 实施 Fail-Closed 回环白名单（开 socket 前拒绝云元数据 `169.254.169.254`、内网 IP、`@` userinfo 欺骗、非 `http/ws` 协议），进程 `Drop` 时只销毁自己创建的隔离 `BrowserContext`，不关闭宿主浏览器（`/json/list` 泄漏目标为 `0`）。
    *   配套 **`scripts/security_verify.py`** 覆盖 8 大信任边界、48+ 攻击向量（**14/14 PASS**），并在报告末尾明确列出了 `Assumed / Out-of-Scope / Not Tested ≠ Clean` 边界（如未做 `cargo-fuzz`、不防同 UID 本机恶意软件、单次刷新 Token 轮换站点建议用独立 Profile）。

***

## 四、本地一键复现（零外网、不碰真实数据）

整套压测和安全验证脚本零第三方依赖，全部使用本地合成的 SQLite/LevelDB 与 `127.0.0.1` 鉴权回显服务，不发任何外网请求、不读取你本机真实 Cookie、不弹系统 Keychain：

```bash
git clone https://github.com/wasabihu/sessfork && cd sessfork

# 1. 复现 80% 内存上限 56 / 160 并发扫频
python3 scripts/bench_scale.py --swarm-ceiling --min-free-pct 20 --max-stack-rss-mb 15500

# 2. 复现四栈 12× 重型 DOM 对比 + 强杀与 --cdp-url 隔离验证
python3 scripts/bench_extended.py --rounds 3 --soak-cycles 100

# 3. 复现 14 项对抗安全校验（~3 秒）
python3 scripts/security_verify.py
```

*   GitHub 仓库（MIT 开源）：<https://github.com/wasabihu/sessfork>
*   完整基准报告：<https://github.com/wasabihu/sessfork/blob/main/docs/benchmarks.md>
*   公开安全审计报告：<https://github.com/wasabihu/sessfork/blob/main/docs/security-report.md>

如果你也在做多 Agent 浏览器并发调度或 Rust MCP 基础设施，欢迎拉下来实测对比，有任何平台差异或边界 Case 欢迎直接提 Issue 交流。
