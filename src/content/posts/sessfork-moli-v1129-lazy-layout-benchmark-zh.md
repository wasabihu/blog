---
title: "实测 Moli 1.1.29 --lazy 按需布局：为什么 Playwright JS 注入反向拖慢 4.38×，而纯 Rust CDP 只增 0.1 MB"
description: "对 Rust 无头浏览器 Moli v1.1.29 新增的 --lazy（MOLI_LAYOUT=1）按需布局模式进行实机对比压测：在 12 并发重 DOM 场景下，Node @playwright/mcp 因注入 JS 几何探测意外击穿惰性布局，反向多吃 81.9 MB 内存、多耗 941.1 ms（比 Chrome 慢 2.4×）；换成纯 Rust 管道版 sessfork-mcp v0.3.2 直调原生 CDP AXTree 后，--lazy 增量仅 +0.1 MB / +17.9 ms，比 Moli+Playwright 快 4.38×、比 Chrome+Node 省 90.3% 内存。"
pubDate: 2026-12-04
lang: zh
tags:
  - "Rust"
  - "MCP"
  - "Browser Automation"
  - "Performance"
  - "CDP"
project: "sessfork"
featured: true
crossPosts:
  - label: "GitHub sessfork"
    url: "https://github.com/wasabihu/sessfork"
  - label: "lexmount/moli Discussion #3465"
    url: "https://github.com/lexmount/moli/discussions/3465"
  - label: "X 英文实测长帖"
    url: "https://x.com/wasabi1029/status/2128522838659514509"
---

AI 浏览器自动化的性能优化里，有一个非常隐蔽的反直觉陷阱：**底层浏览器引擎辛辛苦苦把布局（Layout）做成「按需惰性计算」，上层一个习惯往页面里注 JS 的 MCP 包装层，就能在一瞬间把这项优化彻底击穿。**

Rust 无头浏览器 [`lexmount/moli`](https://github.com/lexmount/moli) 最近发布了 `v1.1.29`（顺手也修掉了我们在[上一篇排障笔记](/blog/posts/sessfork-moli-567-cpu-gc-spin-and-mcp-idle-reaper-zh/)里踩过的空闲页 V8 GC 死循环），并在 `serve` 模式里重点强化了 `-l / --lazy`（环境变量 `MOLI_LAYOUT=1`）按需布局开关。作者在 [Discussion #3465](https://github.com/lexmount/moli/discussions/3465) 里问起 `v1.1.29` 的实际跑分表现，于是我直接在本地对 **`moli 1.1.29`** 与 **`sessfork-mcp 0.3.2`**（零 Tokio 纯 Rust CDP MCP 服务，本机剥离后二进制约 `929 KB`）跑了两套端到端基准，结果挖出了一个极具代表性的架构反差。

下面所有数字均来自本机真实单轮快照实测（环境：`macOS 26.6.2 arm64`、`Python 3.14.7`、`moli 1.1.29`、`sessfork-mcp 0.3.2`），文末附零外网依赖的一键复现命令。

---

## 一、`moli 1.1.29` 的 `--lazy` 到底在省什么？

翻开 `moli 1.1.29 serve --help`，可以看到 Moli 目前把渲染几何策略清晰地分成了三档：

1. **默认模式（零布局 / deterministic compatibility geometry）**：不跑完整 CSS 布局与绘制，只保留 DOM 与可访问性树，内存与 CPU 开销最低，但遇到强依赖真实几何尺寸或需要截图的场景会受限。
2. **`-l, --lazy`（`MOLI_LAYOUT=1`，按需惰性布局）**：页面加载与普通 DOM 操作时**保持布局休眠**，只有当调用方显式触发真实几何读取或截图时，才按需计算布局。
3. **`--realtime`（`MOLI_REALTIME=1`）**：持续维护实时几何与渲染回调，最接近传统完整浏览器，开销最高。

从引擎设计上看，`--lazy` 堪称 AI Agent 的理想甜点：90% 的导航、读文本、提取结构化无障碍树（AX Tree）操作零布局开销；剩下 10% 需要看视觉位置或截图的步骤再按需唤醒布局。

**前提是：你的 MCP 驱动层别在每一步偷偷触发页面的几何计算。**

---

## 二、12 并发重 DOM 实测：Playwright 如何反向击穿 `--lazy`

第一组测试运行 [`scripts/stress_test.py --heavy-compare`](https://github.com/wasabihu/sessfork/blob/main/scripts/stress_test.py)：在同一个测试进程中并发打开 **12 个隔离上下文（`isolatedContext`）**，每个标签页加载包含 `1,775` 个 DOM 节点的真实后台页面（合计 **`21,300` 个活跃 DOM 节点**），每次导航后抓取完整 `Accessibility.getFullAXTree`，并执行 `12/12` 跨上下文身份隔离校验（全组 `0` 串号泄露）。

对比 5 组组合（含基线 Chrome + Node `@playwright/mcp` 的两轮实测）：

| 技术栈（`moli 1.1.29` / `sessfork-mcp 0.3.2`） | MCP 冷启动 `init` | 12 并发总耗时 | 浏览器引擎 RSS | 总活跃 RSS（含 MCP） | 相对 Chrome + Node |
| :--- | :---: | :---: | :---: | :---: | :--- |
| `chrome-headless-shell` + `@playwright/mcp` *（第 1 / 2 轮）* | `1,415.5 ms` | `2,659.9 ms` / `2,674.9 ms` | `2,360.6 MB` / `2,295.6 MB`（15 进程） | `2,604.5 MB` / `2,568.1 MB` | 基线 |
| `moli 1.1.29`（默认）+ `@playwright/mcp` | `1,462.2 ms` | `5,550.3 ms` | `453.9 MB`（1 进程） | `726.3 MB` | 内存 `-72.1%`，速度 `0.48×` |
| `moli 1.1.29`（`MOLI_LAYOUT=1` / `--lazy`）+ `@playwright/mcp` | `3,779.9 ms` | `6,491.4 ms` | `535.8 MB`（1 进程） | `807.4 MB` | 内存 `-68.6%`，速度 `0.41×` |
| **`moli 1.1.29`（默认）+ `sessfork-mcp`（Unix 管道）** | **`3.0 ms`** | **`1,465.1 ms`** | **`230.1 MB`**（1 进程） | **`248.3 MB`** | **内存缩小 `10.49×`（`-90.5%`），快 `1.82×`**（比 Node+Moli 快 `3.79×`） |
| **`moli 1.1.29`（`MOLI_LAYOUT=1` / `--lazy`）+ `sessfork-mcp`（Unix 管道）** | **`2.7 ms`** | **`1,483.0 ms`** | **`230.3 MB`**（1 进程） | **`248.4 MB`** | **内存缩小 `10.34×`（`-90.3%`），快 `1.80×`**（比 Node+Moli 快 **`4.38×`**） |

*(注：本机空闲态 `moli 1.1.29` RSS 仅 `12.8 MB`，CDP 就绪 `67.8–73.3 ms`；空闲态 `sessfork-mcp 0.3.2` RSS 仅 `1.8 MB`，12 并发峰值也只占 `18.1–18.2 MB`。)*

把表里「默认模式 → 开启 `--lazy`」的差值单独拎出来看，反差立刻一目了然：

- **接 Node `@playwright/mcp` 开启 `--lazy` 后**：
  - Moli 引擎内存暴涨 **`+81.9 MB`**（`453.9 MB → 535.8 MB`，总内存升至 `807.4 MB`）；
  - 12 并发总耗时暴涨 **`+941.1 ms`**（`5,550.3 ms → 6,491.4 ms`），速度跌到 Chrome 的 `0.41×`（反向慢了 **2.4 倍**）；
  - 连 MCP 冷启动 `init` 也从 `1,462.2 ms` 跳到了 `3,779.9 ms`。
- **接纯 Rust `sessfork-mcp`（Unix FD 3/4 管道）开启 `--lazy` 后**：
  - 总活跃内存仅增加 **`+0.1 MB`**（`248.3 MB → 248.4 MB`，Moli 进程自身仅从 `230.1 MB → 230.3 MB`）；
  - 12 并发总耗时仅增加 **`+17.9 ms`**（`1,465.1 ms → 1,483.0 ms`）；
  - 保持比 Chrome+Node 省 **`90.3%` 内存（`10.34×` 更轻）**、快 **`1.80×`**，且比同一版 `moli 1.1.29 --lazy` 配 Playwright 足足快 **`4.38×`**。

### 背后的根因：JS 注入探测 vs. 原生 CDP 协议

为什么同一份 `moli 1.1.29` 二进制、开同一个 `MOLI_LAYOUT=1`，换个 MCP 壳子差出 **818 倍的内存增量**（`+81.9 MB` vs `+0.1 MB`）和 **52 倍的耗时增量**（`+941.1 ms` vs `+17.9 ms`）？

根因不在浏览器，而在两种驱动层获取页面状态的路径截然不同：

1. **Playwright 的「页面内 JS 注入 + 几何/可见性校验」链路**：`@playwright/mcp` 底层依赖 Playwright 的客户端注入脚本（`injectedScript`）在每个 `BrowserContext` 的 V8 堆里构建 aria snapshot，并伴随元素可见性、尺寸与可交互性检查。在默认零布局模式下这些 JS 探测读到的是轻量兼容几何；**一旦打开 `--lazy`，Playwright 的 JS 几何读取就会在全部 12 个重 DOM 标签页里集体唤醒惰性布局树**，瞬间把按需布局打成全量急切布局（eager layout），叠加 12 份 V8 注入堆开销，耗时与内存双双失控。
2. **`sessfork-mcp` 的「原生 CDP `Accessibility.getFullAXTree` + FD 3/4 管道」链路**：`sessfork-mcp` 不向页面 V8 堆注入 Playwright 运行时，直接通过 POSIX FD 3/4 匿名管道发送原生 CDP 指令 `Accessibility.getFullAXTree`（见 `rust/sessfork-mcp/src/browser.rs` 与 `ax.rs`）并在 Rust 侧完成快照裁剪。原生 AX 树查询**不会触发 `--lazy` 布局物化**，所以引擎的惰性优化得以 100% 完整保留。

---

## 三、8 步已登录 SaaS 后台交互实测：`--lazy` 在真实交互中的代价

纯导航 + 抓快照证明了 `--lazy` 没被误触发；那在需要连续点击、填表、提交的真实多步交互里，开 `--lazy` 到底要付多少成本？

第二组测试运行 [`scripts/bench_tokens.py`](https://github.com/wasabihu/sessfork/blob/main/scripts/bench_tokens.py)，模拟一个完整的 8 步已登录 SaaS 后台 SPA 工作流（含表单输入、禁用态按钮校验、状态跳转与 Token 累计统计）：

| 技术栈 | 工具 Schema（`tools/list`） | 8 步观测输出 | 8 步累计输入 Token | 总耗时 | 峰值 RSS |
| :--- | :---: | :---: | :---: | :---: | :---: |
| `chrome-headless-shell` + `@playwright/mcp` | `7,239 tk` | `19,526 tk` | `174,114 tk` | `3,932 ms` | `584.7 MB` |
| **`moli 1.1.29`（默认）+ `sessfork-mcp --compact --diff`** | **`3,134 tk`**（19 工具） | **`2,012 tk`** | **`36,282 tk`**（`-79.2%`） | **`2,466 ms`** | **`68.5 MB`**（缩小 `8.54×` / `-88.3%`） |
| **`moli 1.1.29`（`MOLI_LAYOUT=1` / `--lazy`）+ `sessfork-mcp --compact --diff`** | **`3,134 tk`**（19 工具） | **`2,012 tk`** | **`36,282 tk`**（`-79.2%`） | **`2,508 ms`** | **`82.3 MB`**（缩小 `7.11×` / `-85.9%`） |

这组数据验证了 `--lazy` 真正的产品价值：

- **Token 压缩零打折**：累计输入稳定压降 **`-79.2%`**（`174,114 → 36,282 tk`），8 步观测正文从 `19,526 tk` 缩至 `2,012 tk`；
- **真实交互增量极克制**：在完整交互流程下开启 `MOLI_LAYOUT=1`，峰值内存只比零布局模式多 **`+13.8 MB`**（`68.5 MB → 82.3 MB`），耗时只多 **`+42 ms`**（`2,466 ms → 2,508 ms`），却随时保留了按需几何与截图能力，整体依然比 Chrome + Node（`584.7 MB`）轻 **`7.11×`（`-85.9%`）**。

---

## 四、给 AI 浏览器栈选型的三条实操结论（附边界说明）

结合这两组实测，给正在搭 Agent 浏览器基建的团队三条直接可落地的判断：

1. **轻量引擎的收益极容易被厚驱动层吃光**：如果你已经换了 Moli 这类 Rust 无头引擎，继续套一层会在页面里注 JS 做可见性探测的 Node MCP 壳子，不仅白白多养一份 ~270 MB Node 进程，还会在启用 `--lazy` 时触发隐性性能倒退。优先选直接走原生 CDP（`Accessibility.getFullAXTree` + 管道传输）的薄驱动层。
2. **什么时候该开 `MOLI_LAYOUT=1`（`--lazy`）**：
   - 纯读页面、表单填写、DOM 结构抽取与高并发采集：默认零布局模式最省内存（12 并发 `248.3 MB`，8 步交互 `68.5 MB`）。
   - 需要顺手截图验收、依赖元素可视区/真实几何坐标的混合任务：配合原生 CDP MCP 开启 `MOLI_LAYOUT=1` 是性价比极高的甜点（非几何步骤 `+0.1 MB`，交互全流程仅 `+13.8 MB` / `+42 ms`）。
3. **坦诚说明适用边界与测试口径**：
   - 本文表格为本机 `macOS 26.6.2 (arm64)` 单轮快照实测（非多轮中位数），不同机器与页面复杂度下绝对毫秒数会有波动；
   - Moli 是 DOM-first 轻量引擎，遇到强 WebGL、复杂 Canvas 或激进反爬站点时，仍然应该切回完整 Chromium——这也是为什么 `sessfork-mcp` 同时支持通用 `--cdp-url` 直连本机 Chrome/CEF，并用双引擎模式按需路由。

---

## 五、本地零外网一键复现

所有压测脚本、样本页面与安全校验都在 [`wasabihu/sessfork`](https://github.com/wasabihu/sessfork)（MIT 开源），本地起环回测试服务器，不依赖外部网络：

```bash
# 1. 12 并发重 DOM 对比（默认零布局 vs --lazy 按需布局）
python3 scripts/stress_test.py --heavy-compare
MOLI_LAYOUT=1 python3 scripts/stress_test.py --heavy-compare

# 2. 8 步已登录 SaaS SPA Token 与内存对比
python3 scripts/bench_tokens.py
MOLI_LAYOUT=1 python3 scripts/bench_tokens.py
```

欢迎在自己的机器上复现并反馈不同版本 Moli 或页面特征下的测量差异。
