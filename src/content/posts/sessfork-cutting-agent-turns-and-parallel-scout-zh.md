---
title: "别只盯着单次毫秒数：从第一性原理把 AI 浏览器长任务从 7 轮 39 秒压到 1 轮 7 秒"
description: "复盘 sessfork-mcp 在真实复杂网页演练中的长任务提速实战：为什么 AI 浏览器的真正墙钟瓶颈是 LLM 往返轮次与串行 onload 阻塞，以及我们如何在零 Tokio、1.51 MiB 纯 Rust 二进制内实现单轮 SPA 导航抽取、动态无障碍树批处理宏、并发独立世界 browser_scout 与下拉框错配自愈。"
pubDate: 2026-12-07
lang: zh
tags:
  - "Rust"
  - "MCP"
  - "Browser Automation"
  - "Performance"
  - "AI Agents"
project: "sessfork"
translationSlug: "sessfork-cutting-agent-turns-and-parallel-scout-en"
featured: true
draft: false
crossPosts:
  - label: "GitHub sessfork"
    url: "https://github.com/wasabihu/sessfork"
---

过去几轮优化里，我们花了很多精力把单次浏览器原语压进个位数或几十毫秒。但当我们真的拿日常最耗时、步骤最长的真实网页工作流来跑端到端演练时，很快发现一个反直觉的事实：**把单次快照从 `150 ms` 压到 `15 ms`，在长任务里几乎感知不到提速。**

只要写过复杂网页 Agent 工作流的人，都会撞上同一条端到端墙钟公式：

$$T_{\text{total}} = N_{\text{turns}} \times (T_{\text{LLM\_TTFT}} + T_{\text{stream}}) + \sum_{i=1}^{N_{\text{turns}}} T_{\text{tool}, i}$$

在一次多站批量探查或重度单页后台操作里，如果任务被拆成 `7–28` 个工具轮次，大模型每一轮的首字延迟（TTFT）与流式推理就会吃掉 `80%+` 的总墙钟时间；再撞上一两个被第三方统计或广告脚本拖住 `20,000 ms` 才肯触发 `onload` 的外部页面，整条链路动辄耗掉 40–90 秒。

在 [`sessfork`](https://github.com/wasabihu/sessfork) 的最新一次长任务演练与内核重构中，我们没有加任何 Tokio 运行时，也没有引入任何新第三方 Rust crate，在 **`1,580,512` 字节（约 `1.51 MiB`）** 的纯标准库 Rust 二进制 `sessfork-mcp` 里，直接瞄准「消减 `N_turns` + 打断串行 `onload` 阻塞」做了 4 个内核级加速器，把真实 4 站批量侦察从 **7 轮 / `39,000 ms`** 压到了 **1 轮 / `7,028 ms`**（工具层提速 **`5.55×`**，连同省掉的 6 轮大模型往返，端到端体感提速约 **`6.5×`**）。

---

## 一、先从真实网页演练抓出 4 个「轮次放大器」

优化前，我们刻意挑了四类最容易把 Agent 拖进十几轮拉锯战的真实网页场景做只读演练（严守零提交红线）：

1. **强异步水合的现代 SPA 数据后台**：跳转后先出现骨架屏或局部侧边栏，主数据区 2–5 秒后才渲染完成。结果 Agent 被迫拆成 `browser_navigate` → `browser_wait_for` → `browser_extract_markdown` **整整 3 轮**；偶尔还会遇到页面把主内容挂在 `<main>` 之外，抽取回来只有一行导航文字，又多废一轮重抽 `<body>`。
2. **动态弹出菜单与跨页表格操作**：比如在双槽位限制的管理后台里清理旧条目，必须先点列表行里的 `"更多"` 按钮唤醒动态 Portal `[role="menuitem"]`，再点 `"删除"`，最后跨页进入详情报表。传统 `browser_batch` 只能绑定静态快照里的 `ref`（如 `e12`），第一步弹出动态菜单、或者一旦发生跨页跳转，批处理就必须中断，交回 LLM 重看快照再续下一轮。
3. **多站点外联与目录页批量侦察**：依次检查 4 个外部站点有没有公开联系邮箱、表单字段以及是否带可见人机验证。单标签页串行跑，每页还默认死等 `Page.loadEventFired`（`20,000 ms` 超时），只要其中一个站点的第三方资源挂住，就会把整串队列拖垮成 **7 轮 / `39s`**。
4. **两级级联自定义 `[role="combobox"]` 表单预填**：面对带 43 项官方分类枚举（如 OWASP 2021 漏洞类型）的自定义 ARIA 下拉框，Agent 哪怕只是传了一个近义词（如 `"Missing Authorization"`，而官网选项叫 `"Bypass Vulnerability"`），旧逻辑只会返回冷冰冰的 `No combobox option matched within 800ms`，同时把展开的下拉浮层留在页面上，逼着 Agent 再花 1–2 轮重扫 DOM 找合法枚举。

这 4 个问题有一个共同根因：**把「原本可在一次本地浏览器回合里确定性收敛的状态等待、动态寻址、并发探查和枚举自愈」，全部丢给了跨网络的 LLM 回合来回确认。**

---

## 二、加速器 1：单轮 SPA 复合等待与零布局双盲区兜底（3 轮 → 1 轮）

最先砍掉的是无意义的 `navigate → wait_for → extract` 三段跳。

我们在 [`browser.rs`](https://github.com/wasabihu/sessfork) 与 [`mcp.rs`](https://github.com/wasabihu/sessfork) 中给 `browser_navigate` 直接内聚了四个可选协同参数：`waitUntil`（`"load" | "domcontentloaded"`）、`timeoutMs`（`1000..30000`）、复合等待条件（`waitForText` / `waitForTextGone` / `waitForAnyText`，配 `waitTimeoutSecs`），以及就地抽取选项 `extract`（`"markdown" | "forms" | "table"`）；同时给 `browser_wait_for` 加上了 `snapshot?: boolean`。

在接入真实重度数据后台实测时，零布局 Rust 引擎 [`lexmount/moli`](https://github.com/lexmount/moli) 暴露出两个如果不实跑根本注意不到的细节坑：

1. **正负条件同时存在时必须走 `AND`，不能短路 `OR`**：很多后台刷新数据时，页面上同时残留着旧表头文字和 `"正在获取内容"` 提示。如果把 `waitForTextGone` 和 `waitForAnyText` 做成任意命中即放行，会在骨架屏还没撤下时提前截走空表格。我们在等待循环里强制：**只要传了 `waitForTextGone`，必须先确认消失条件为真，再评估 `waitForText` / `waitForAnyText`**。
2. **ARIA 属性里的加载态与祖先隐藏链**：部分网格控件把加载文案直接写在 `[role="grid"][aria-label*="正在获取内容"]` 上，正文里根本没有这个文本节点；而且在零布局模式下不能靠几何宽高判断元素是否可见。最终我们在文本与属性探针中同步检查可见元素的 `[aria-label]`，并向上遍历祖先链的 `hidden`、`aria-hidden="true"` 与内联 `display:none` / `visibility:hidden`。
3. **`<main>` 空壳自动回退 `<body>`**：在 [`markdown.rs`](https://github.com/wasabihu/sessfork) 中，如果 `mainOnly` 启用且抽取并过滤后的 `<main>` 可见字符数少于 `40`，不再把近乎空白的结果直接扔回给 Agent，而是自动回退抽取 `<body>` 并附带 `- Scope Hint: <main> had <40 visible chars; automatically fell back to <body>`。

三者合起来，大多数需要等水合、等加载词消失并抽正文/表单的 SPA 页面，从稳定的 **3 轮**直接压缩成 **1 轮完成（本机环回实测 `646.3 ms`）**。

---

## 三、加速器 2：运行时无障碍树动态寻址与跨页 `browser_batch`（6–8 轮 → 1–2 轮）

想让 `browser_batch` 真正能跑完一整段跨浮层、跨页面的人机流，必须解决两件事：**不依赖静态 `ref` 的运行时寻址**，以及**导航边界后的安全同步**。

### 1. 基于 `Accessibility.getFullAXTree` 的运行时目标解析

我们在 [`ax.rs`](https://github.com/wasabihu/sessfork) 新增了 `resolve_ax_target_backend_id(nodes, role, text, nth)`。`browser_batch` 的每一步现在除了支持原有的 `ref` 与 CSS `selector`，还可以直接传运行时声明，例如 `{ "role": "menuitem", "text": "删除", "nth": 0 }`。

这里有三条从防误触角度逼出来的工程边界：

- **顶层模态框作用域（`detect_topmost_modal`）**：只要当前 AX 树里存在活跃的 `dialog` 或 `alertdialog`，动态匹配会自动收敛到最顶层模态子树内，防止误点穿过弹窗去点背景表格里同名的 `"删除"` 或 `"确认"`；同时可用控件严格优先于 `disabled` 控件，并先按 `role` 过滤再惰性分配名称字符串降低热路径开销。
- **严禁跨层级 `nth` 串位**：匹配分为精确名称层与包含子串层。各层级内部独立按 `nth` 索引，**绝不把第 1 层数量不够的 `nth` 滑落到第 2 层模糊匹配**——例如点第 2 个 `"更多"` 时宁可精准报未找到，也绝不能误点成别的相似按钮。
- **可选中继 `allowMidSubmit` 与 `allowNavigation`**：默认仍然保持保守防呆（遇页面跳转或表单提交即停并报错）；仅当调用方显式传 `allowNavigation: true`（或 `allowMidSubmit: true`）时才允许跨步继续。

### 2. 用单调 `dom_seq` + `readyState` 避开两类导航假死

跨页批处理最怕两件事：要么跳转后还在旧 DOM 上瞎点，要么撞上 `history.pushState` 单页路由白等整段超时。

在 [`cdp.rs`](https://github.com/wasabihu/sessfork) 中，我们只让真正代表主文档周期的 `Page.domContentEventFired` 与 `Page.loadEventFired` 去推进 `dom_seq` 并唤醒 `Condvar`（使用 `AtomicU64::get_mut` 做单线程读者快路径），**刻意剔除会被第三方广告或埋点 iframe 频繁误触发的 `Page.frameStoppedLoading`**。

当 `browser_batch` 某一步触发页面变更且开启了 `allowNavigation: true` 时：

1. 立即清空上一页缓存的所有静态 `ref` 与表单引用，杜绝跨页张冠李戴；
2. 先读当前帧的 `document.readyState`：如果是完整跨文档加载，等待 `dom_seq` 推进；如果是已渲染完成的 `history.pushState` 软路由，跳过 8 秒无意义死等，立刻对新画面拉取最新 AX 树继续下一步。

这套机制让我们在一轮工具调用里直接跑通了 **7 步动态菜单 + 跨页跳转宏**（本机环回 `1,089.3 ms`；在真实外网管理后台的「概览抽取 → 弹出 `"更多"` 菜单检查 → `Escape` 收起 → 跨页进入明细报表并等 `"正在获取内容"` 消失」演练中，全流程从 **6–8 轮（35–50 秒）** 缩成 **2 轮合计约 10 秒**）。

---

## 四、加速器 3：零 Tokio 纯标准库并发侦察 `browser_scout`（7 轮 39s → 1 轮 7s）

多站点批量探查是长任务里最烧时间的重灾区。为了彻底解决“一个慢站卡死整批队伍”和“每查一页都要来回问一轮大模型”的问题，我们在 `sessfork-mcp` 中新增了并发工具 **`browser_scout`**（工具总数由 24 个扩至 25 个）。

在保持零 Tokio、零新增 Rust 依赖的前提下，`browser_scout` 使用 `std::thread::scope` 复用同一个 Unix FD 3/4 匿名管道 `CdpPipeClient` 并发扇出 `1..8` 个临时标签页，默认以 `waitUntil: "domcontentloaded"` 配合单站独立 `timeoutMs` 并行采集：

```text
browser_scout(urls: [u1, u2, u3, u4], waitUntil: "domcontentloaded", timeoutMs: 8000)
  ├── Worker 1 ──► Target(isolated/shared) ──► IsolatedWorld ──► forms + mailto + CAPTCHA + snippet
  ├── Worker 2 ──► Target(isolated/shared) ──► IsolatedWorld ──► ...
  ├── Worker 3 ──► (慢站点独立超时 8s，不拖累其余 3 站)
  └── Worker 4 ──► Target(isolated/shared) ──► Drop: ScoutCleanupGuard 逐个销毁 Target/Context
```

面对任意互信度未知的外部网站，我们在 `browser_scout` 内置了四道隔离护栏与结构化信号抽取：

1. **`Page.createIsolatedWorld` 隔离求值**：绝不在页面主世界直接跑抽取 JS，所有 DOM、表单与邮箱探查全部在新建隔离世界内执行，免疫目标站点篡改 `Array.prototype` 或 `JSON.stringify` 引起的脚本污染。
2. **`Page.setDownloadBehavior("deny")` + 权威帧 URL 脱敏**：侦察期间禁止触发静默文件下载；返回页面的 `finalUrl` 来自 CDP `Page.getFrameTree` 权威主帧信息，并经过 URL 凭证剥离处理。
3. **RAII `ScoutCleanupGuard`（`Drop` 兜底清理）**：无论任务成功、单站超时还是中途报错退出，Rust 析构器都会确保逐一关闭所有临时 `Target`，并在隔离模式下调用 `Target.disposeBrowserContext`，保证零残留标签页与零上下文泄露。
4. **首轮即决定的三合一外联摘要**：
   - `browser_inspect_forms` 与 `browser_scout` 同步提取可见表单概要与 `mailto:` 直连邮箱（经过 `decodeURIComponent` 解码并去重，如输出 `hello@example.com`）；
   - 同步给出精确的 `- CAPTCHA Hint:`——只报告真实可见的 `reCAPTCHA`、`hCaptcha`、`Cloudflare Turnstile` 控件，**明确排除页面角落隐式自带的 `.grecaptcha-badge` / `size=invisible`**，避免把可自动化预填的普通联系页误判成硬拦截。

这样 Agent 在 **第 1 轮、单次工具调用** 结束后，就能直接把所有目标站分流成三类——“有干净表单可直接结构化预填”、“已有直连邮箱可直接发信”或“存在显式人机验证交由人类处理”，不再逐个打开空跑。

---

## 五、加速器 4：级联 `combobox` 错配自愈与预填式 `browser_handoff`

在复杂合规或漏洞上报类表单中，另一类隐性轮次黑洞是**现代前端自定义 ARIA `[role="combobox"]`**：这类控件往往不走原生 `<select>`，而是点击后动态挂出一个包含几十项枚举值的浮层。

我们此前实测一个带 43 项官方 OWASP 2021 分类的自定义下拉框时，传入相近语义文本 `"Missing Authorization"`，原有逻辑等待 `800 ms` 后超时报错，既没告诉 Agent 官网到底有哪些合法选项，又把下拉菜单留在半打开状态遮挡后续元素。

在 [`forms.rs`](https://github.com/wasabihu/sessfork) 的这次改造里，我们做了三项细小但非常省轮次的改动：

1. **错配当场回传完整合法枚举**：当 `combobox` 选项在超时窗内未命中时，直接读取并返回当前浮层里的 `available options: [...]` 候选清单；
2. **报错前先派发 `Escape`（`keyCode: 27, cancelable: true`）**：把半开 Portal 干净收起，避免后续动作点歪或被遮罩拦住；
3. **空表单同步清理过期 `f*` 引用**：当页面切到无表单视图时，即时清空缓存的旧表单 `ref`，防止 Agent 误用上一屏的 `f0`/`f1`。

配合之前实装的预填式 `browser_handoff(prefill=[...], uploadFiles=[...])`（在隔离 `0700` 桌面窗口完成全字段回填与附件校验，如 `11/11 verified, submitted=false`，再交由人类核对点下最后一次提交），整条长表单流水线把“试错 → 补查选项 → 关浮层 → 重填”的多轮震荡压回单步自愈。

---

## 六、两组实测成绩单（环回基准 vs. 真实外网演练）

为了不让环境变量掩盖真实架构收益，我们把测试拆成**「本机环回确定性基准」**和**「真实外网网页演练」**两组分别汇报，以下数字均来自本次改造完成、重新编译并重载 `sessfork-mcp` 后的实机运行记录（`macOS arm64` + `moli 1.1.29`，剥离后二进制 `1,580,512 bytes` / `~1.51 MiB`）：

### 1. 本机环回确定性基准（隔离外部网络波动）

| 测项 | 优化前典型路径 | 优化后实测耗时 | 轮次变化 |
| :--- | :--- | :---: | :---: |
| 单轮 SPA 导航 + 等待渲染 + Markdown 抽取 | `navigate` → `wait_for` → `extract` | **`646.3 ms`** | **`3 轮 → 1 轮`** |
| 7 步动态菜单 + 跨页跳转 `browser_batch` 宏 | 每步停下重抓快照再决策 | **`1,089.3 ms`** | **`4–5 轮 → 1 轮`** |
| 4 URL 并发 `browser_scout`（单次调用） | 单标签串行 4 轮（`1,894.6 ms`） | **`764.6 ms`** | **`4 轮 → 1 轮`**（工具层快 **`2.48×`**） |
| 自定义 `combobox` 错配自愈 | 盲试报错 → 重查表单 → 重试 | **`858.4 ms`** | 错配即返枚举 + `Escape` 清场 |

### 2. 真实外网网页演练对比（含网络往返与第三方脚本阻塞）

| 真实演练场景 | 优化前实测 | 优化后实测 | 实际收益 |
| :--- | :---: | :---: | :--- |
| **4 个外部目录/联系页批量侦察**（含 1 个慢速 `onload` 阻塞站点） | **7 轮 · `39,000 ms` 工具耗时** | **`1 轮 · 7,028 ms`** | **工具层提速 `5.55×`**；省去 6 轮大模型 TTFT，**端到端提速约 `6.5×`**，同轮自动析出可见邮箱与表单摘要 |
| **重度 SPA 站长后台概览 + 动态菜单 + 跨页详情报表** | 6–8 轮（约 35–50s） | **2 轮 · 约 10s**（`8s` + `2s`） | 动态 `button:"更多"[0]` + `Escape` + `allowNavigation` 跨页一气呵成，且兼容 ARIA 属性加载态等待 |

---

## 七、合并前独立对抗审查顺手拦下的 4 个隐蔽坑

这批代码合并前，我们让一个未参与编写的独立安全/性能审查角色只读白盒过了一遍 Diff，直接拦下 4 个测试脚本平时很难撞到、但真实外网必然踩中的边界 Bug，这里顺手一并复盘：

1. **`Page.frameStoppedLoading` 伪造主帧导航完成**：复杂站点里广告和统计 iframe 随时会停止加载；若让它推进 `dom_seq`，跨页等待会在主页面还没跳走时就误判“已导航完毕”。最终只保留 `Page.domContentEventFired` 与 `Page.loadEventFired`。
2. **SPA `history.pushState` 触发 `allowNavigation` 白等 8 秒**：软路由跳转改了 URL，但因为没有重新发起整页文档请求，`dom_seq` 永远不会加一。在等待前先检查当前文档的 `readyState != "complete"` 后问题立刻消解。
3. **动态寻址跨层级 `nth` 滑落误点风险**：如果第 1 层精确匹配只找到 1 个按钮，而调用方请求 `nth: 1`，旧逻辑如果继续落进第 2 层模糊匹配，极易点错成页面上第 2 个无关操作按钮。现在强制每个匹配层级各自独立索引，宁可精确报错也不猜。
4. **`browser_scout` 隔离执行世界与异常退出兜底**：首版只在普通世界里用页面 JS 收集数据，且缺少非正常早退时的 `BrowserContext` 释放护栏；补齐 `Page.createIsolatedWorld` + `Page.setDownloadBehavior("deny")` + `ScoutCleanupGuard`（`Drop` 必清）后，即使外部恶意页改写原型链或超时中止，也不会污染调用方状态或泄漏后台上下文。

完整门禁结果方面，本次提交前已通过 `cargo fmt -- --check`、`cargo clippy --locked --all-targets -- -D warnings`、**`97/97` Rust 单元测试与集成测试**、**`69/69` Python 测试**，以及 **`29/29`（`D1..D13`）对抗安全校验**；也欢迎对零 Tokio 纯标准库并发 CDP 管道感兴趣的朋友直接看仓库实现：[wasabihu/sessfork](https://github.com/wasabihu/sessfork)。

*(延伸阅读：关于 `sessfork` 多账号隔离池、Per-Context 代理防漏与 `browser_handoff` 的底层实现，可以看上一篇 [零依赖构建多身份 AI 浏览器隔离池](/blog/posts/sessfork-isolated-profile-pool-and-handoff-zh/)。)*
