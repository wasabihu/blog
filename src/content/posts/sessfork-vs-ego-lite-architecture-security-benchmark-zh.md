---
title: "架构与安全边界深潜：sessfork 对比 ego-lite 0.6.5.39 的工程取舍、洁净室升级与同机 4 场景隔离实测"
description: "基于 citrolabs/ego-lite v2.3.0 (aa6659cf) 源码审读与 Apple M5 同机隔离实测（ego lite 0.6.5.39 vs wasabihu/sessfork P0-P2），完整公开 20.9× 内存差距、35.6× L1 API 内存优势、501 域环境会话共享与跨域 iframe 默认泄密等实证数据，同时客观肯定 0.6.5.39 的默认 CDP Cookie 读取阻断与单轮编排优势。"
pubDate: 2026-12-19
lang: zh
tags:
  - "Browser Automation"
  - "AI Agents"
  - "Security"
  - "Rust"
  - "MCP"
  - "Architecture"
project: "sessfork"
translationSlug: "sessfork-vs-ego-lite-architecture-security-benchmark-en"
featured: true
draft: false
crossPosts:
  - label: "GitHub sessfork"
    url: "https://github.com/wasabihu/sessfork"
---

过去一年，“让 AI Agent 复用你已登录的网站、同时不抢你前台浏览器焦点”成了本地 Agent 工程里最核心的刚需之一。围绕这同一个目标，社区演化出了两条截然不同的架构路线：

1. **专用 AI 桌面浏览器路线（以 [`citrolabs/ego-lite`](https://github.com/citrolabs/ego-lite) 为代表）**：向用户交付一套定制 Chromium 桌面客户端，在应用内开辟可视化 TaskSpace，首次启动引导迁移现有 Chrome 数据，让 Agent 通过内置 Node.js 脚本桥接与人类在同一个桌面浏览器里并行协作。
2. **最小权限无头分叉 + 标准 CDP MCP 路线（以 [`wasabihu/sessfork`](https://github.com/wasabihu/sessfork) 为代表）**：保留用户主力浏览器完全不动，只按域名白名单单向分叉指定站点的 `HttpOnly` Cookie 与 `localStorage` 到 `0600` 快照或隔离 Profile Vault，再交由零 Tokio 纯 Rust 的 `sessfork-mcp`（或零浏览器 L1 `sessfork api`）在后台静默执行。

这篇文章不是踩一捧一的营销对比，而是一次**源码级架构审读 + 同机严格隔离的 4 场景全量实测报告**。先公开完整的实验环境、版本锚点与隔离审计边界：

- **被测版本**：
  - `citrolabs/ego-lite`：公开仓库锁定至 `v2.3.0`（commit `aa6659cf86bb`）；实测桌面客户端为官网分发最新版 **`ego lite 0.6.5.39`**（内置 Chromium `158.0.8127.89`、内嵌 Node `v26.13.0`，DMG SHA-256 `dec72bc35dfa69dc...`，Apple 公证开发者签名 `CITRO LABS PTE. LIMITED / JGQLC6YQYJ`）。
  - `wasabihu/sessfork`：`v0.7.0` 主干叠加洁净室 P0/P1（`dde2921`）与 P2（`3e62498`）升级后的 release 二进制（`sessfork-mcp`，`2,605,760` 字节 / `2.49 MiB`，SHA-256 `aea0f89f54f647fc...`）搭配 `moli 1.1.31`。
- **同机硬件与隔离审计**：全部测试均在同一台 **Apple M5**（macOS `26.6.2`，Darwin `25.6.0 arm64`，Python `3.14.7`）上运行。双方均**零接触主力 Chrome Profile（`real_chrome_profile_touched = False`）**；`ego lite 0.6.5.39` 经 `--user-data-dir=/tmp/ego-lite-bench/user-data` 与 `--ego-server-name=bench-isolated` 启动并跳过 Chrome 导入（实测注种前预存 Cookie 严格为 `0` 条），测完即关闭并 100% 清理隔离目录。
- **诚实边界声明**：本文未对闭源 `ego lite.app` 做二进制逆向或云端网络报文抓包；所有遥测与本地写入陈述仅基于 `README.md:89` 公开说明以及首次启动时本机磁盘实证观测到的落盘文件。

---

## 一、先说清楚：`ego-lite 0.6.5.39` 做对了哪些事？

实测完真机再回头看源码，有几处非常值得正面肯定的工程进步与真实长板——尤其是如果只看早期文档而不跑真机，很容易冤枉它：

1. **`0.6.5.39` 已默认封堵 `page.cdp()` 的原始 Cookie 读取**：虽然仓库 `v2.3.0` 的 `skills/ego-browser/references/clearing-state.md:48` 仍以 `page.cdp("Network.getAllCookies")` 作为示例，但我们在 `0.6.5.39` 实测调用 `Network.getAllCookies`、`Network.getCookies` 与 `Storage.getCookies` 全部被浏览器默认拦截，明确返回：
   ```text
   Error: Reading cookies is not allowed. To allow it, enable ego://flags/#allow-ego-node-cdp-cookie-reads and relaunch the browser.
   ```
   这是实打实的安全加固，值得公开记一笔，不能拿旧文档结论去覆盖新客户端的真实行为。
2. **内嵌 Node `v26.13.0` + Apple 公证签名，零系统 Node 运行时依赖**：虽然开源仓 `package/ego-browser/package.json:20` 写了 `node >= 22` 的开发约束，但实测桌面应用本体直接内嵌了 Node `v26.13.0` 并且通过了 Apple 公证（`CITRO LABS PTE. LIMITED`, `JGQLC6YQYJ`），普通桌面用户开箱无需额外配置 Node 环境。
3. **单轮多步 JS 编排 + 紧凑子树快照 + 内存页数硬上限**：在 5 项 S4 交互靶场里，`ego-browser nodejs` 全部以 **`1` 个回合（`rounds: 1`）** 跑完多步脚本；密集页定向子树快照低至 **`590` 字符（`-97.11%`，`4.04 ms`）**；浏览器已常驻时的页内 `page.fetch` 热延迟仅 **`0.93 ms`**；且单个 TaskSpace 内建了 **`8/8` `PageBudgetError` 硬上限**，能主动防止单个 Agent 无限开标签把桌面机撑爆。
4. **极具启发性的 MIT 驱动层原语**：其 MIT 驱动仓中的原生 JS 模态弹窗快速失败判定（`browser-runtime.ts:48-56`）、回合末单行紧凑弹窗与 ≥5 标签内存提醒（`round-status.ts:3-17, 67, 230-249`），以及围绕 `backendNodeId + frameId` 设计的子树/iframe Ref 规范（`docs/native-snapshot-ref-requirement.md:27-72`），直接启发了本文第三节 `sessfork-mcp` 的三项纯 Rust 洁净室升级。

正因为客观承认了它的强项，接下来同机实测暴露出的 **4 项硬架构与安全边界差距** 才更具工程参考价值。

---

## 二、核心架构与安全边界对照（源码审读 + `0.6.5.39` 真机实证）

| 架构与安全维度 | `citrolabs/ego-lite`（`v2.3.0` / `aa6659cf` + `0.6.5.39` 真机实证） | `wasabihu/sessfork`（`v0.7.0` + P0/P1/P2） | 工程边界差异 |
| :--- | :--- | :--- | :--- |
| **开源范围与遥测/后台组件** | **半闭源**：MIT 仅覆盖仓库内驱动与 Skill，`ego lite.app`（`474.30 MiB`）为闭源二进制（`README.md:157`）。`README.md:89` 声明收集 *"simple product signals"*，`docs/native-bindings-api.md:214-215` 提及未暴露的内部 Ego 认证 Profile；**真机首次启动实证观测到** Sentry minidump crashpad 目录与 `~/Library/LaunchAgents/com.citrolabs.EgoUpdater.wake.plist`。 | **100% 全栈开源 MIT**：零依赖 Python CLI、纯标准库 Rust `sessfork-mcp`（`2.49 MiB`）、Companion 扩展与 `40/40` 对抗安全验证脚本全量开源；**零云端、零遥测、零后台自启 LaunchAgent**。 | 全栈可源码审计与零常驻后台服务 vs 闭源桌面客户端与自动更新代理。 |
| **登录态隔离与环境会话爆炸半径** | **共享 Profile Cookie 池（0 隔离）**：虽然 `0.6.5.39` 已默认阻断通过 `page.cdp()` 读取 Cookie 字符串，但**并未阻断同 Profile 下的环境会话共享（Ambient Auth）**。S3 实测中，合成库的全部 **`501` 域名 / `1,500` 条 Cookie** 均驻留在共享池（拦截 `0` 域）；专为 `127.0.0.1` 新建的 TaskSpace 直接访问另一域名 `localhost` 时，**立刻携带共享 Profile 的 `HttpOnly` Cookie 拿到 `HTTP 200 OK`（20 条鉴权数据）**。 | **域名白名单最小权限单向分叉**：仅显式列出的 `127.0.0.1` 进入 `0o600` 快照，**物理扣留 `500` 个无关域名与 `1,497` 条 Cookie（`-99.8%`）**；按精确 Origin 注入 `localStorage`（非受信源 `0 B`），网银/主邮箱/企业 SSO 根本不会进入无头进程内存。 | 封堵 `Network.getAllCookies` 只防“明文抄走 Cookie”，防不住提示词注入后直接导航到同 Profile 下的敏感站点发请求。 |
| **跨域 `iframe` 隔离边界** | **默认穿透且暴露可交互 Ref**：S4.4 真机实测证实，`p1.snapshot({ scope: "full_page" })` 与 `subtree` 均**默认穿越了异端口跨域 iframe**（`http://127.0.0.1:18922/xorigin`），直接泄露页面敏感哨兵 `CROSS_ORIGIN_SENTINEL_DO_NOT_LEAK`，并向跨域输入框与按钮分配了可点击的交互句柄 `[ref=5]`、`[ref=6]`（`cross_origin_accessible_via_cdp: false`，但 `cross_origin_accessible_via_subtree: true`）。 | **默认 Fail-Closed 零泄露**：P2（`3e62498`）仅遍历已验同源 `http(s)` iframe，对跨域及不透明/沙箱 iframe **永不抓取、分配 0 个 Ref**，仅输出 `[isolated: cross-origin http://127.0.0.1:18922; not traversed]`；`browser_evaluate` 亦默认拒绝跨域执行（须显式传 `allowCrossOrigin: true`）。 | 第三方广告/支付/SSO 嵌入式跨域 iframe 是间接提示词注入高发区，默认穿透会直接扩大上下文与点击攻击面。 |
| **控制协议、平台矩阵与生态锁定** | 闭源客户端经专有 `NodeClient` IPC 将 `base::Value` 桥接为 `globalThis.ego`（`docs/native-bindings-api.md:3-9, 18-21`）；支持 macOS 与 Windows，**Linux 仍在 roadmap**（`README.md:43`）；跨任务经验沉淀标注为 **coming soon**（`README.md:100, 118`）；无零浏览器 L1 API 层。 | **标准 CDP + Playwright `storageState` + MCP**：兼容 `moli`、Chromium、`@playwright/mcp`、`agent-browser`、`Crawl4AI` 与 8+ AI 客户端；**macOS / Linux / Windows 全平台已上线**；零 LLM 同源站点记忆与 **L1 零浏览器 `sessfork api`** 均已上线。 | 无头 Linux CI / 服务端流水线与高频 API 轮询场景中，协议开放度与已落地能力拉开代差。 |
| **安装供应链与宿主机静默写盘** | 应用本身已通过 Apple 公证（`JGQLC6YQYJ`），但 `skills/ego-browser/scripts/install.sh:70-74, 161, 187-195` 仍**无 SHA-256 校验**、且执行 `xattr -dr com.apple.quarantine` 与 `sudo rm -rf`。更关键的是**真机实证发现**：即便在 `/tmp` 指定独立 `HOME` 与 `--user-data-dir`，且**尚未完成首次引导**，`ego lite 0.6.5.39` 仍绕过 `$HOME` 向真实主目录静默写入了 `~/.agents/skills/ego-browser`、`~/.local/bin/ego-browser`、`~/.local/share/ego`、`~/Library/Application Support/Citro Labs` 与 `~/Library/LaunchAgents/com.citrolabs.EgoUpdater.wake.plist`。 | 预编译 Rust 二进制均做 SHA-256 校验，不剥离 Gatekeeper、不需 `sudo`；仅在用户显式运行 `sessfork --setup` 时才按 `--target` 接入指定 AI 工具，纯 Rust MCP 模式甚至完全不碰 Chrome Cookie 与系统钥匙串。 | 绕过自定义 `$HOME` 静默改写真实宿主目录与注入全局高优先级 Skill，在多工具开发机和受控测试环境里是明确的运维隐患。 |

### 最值得深挖的实证教训：「封住 `getAllCookies` ≠ 解决环境会话隔离」

很多安全讨论容易把焦点停在“Agent 能不能通过 CDP 把 Cookie 原文打出来”。`ego lite 0.6.5.39` 显然已经意识到了 `clearing-state.md:48` 的风险，所以默认把 `Network.getAllCookies` / `Network.getCookies` / `Storage.getCookies` 锁进了 `ego://flags/#allow-ego-node-cdp-cookie-reads` 开关后。

但我们的 S3 真机实测用 3 行代码就证明了**共享 Profile 模型的根本天花板**：

1. 我们向隔离 Profile 写入与 `sessfork` 完全相同的 `501` 个合成域名（`app001.test`..`app500.test` 共 `500` 个 `.test` 域 + `127.0.0.1`，共 `1,500` 条 Cookie），并实测确认 `Network.getAllCookies` 确实报错被拒。
2. 随后在共享同一份 Profile 的前提下，我们只为 `127.0.0.1` 创建一个全新 TaskSpace，并在脚本中让页面导航访问与 `127.0.0.1` 不同的独立域名 `localhost` 的鉴权接口。
3. 结果浏览器**自动附带了共享 Profile 里该域名的 `HttpOnly` 会话 Cookie，直接返回 `HTTP 200 OK` 与全部 `20` 条鉴权数据**。

这意味着只要全量 Chrome 会话还躺在同一个 Profile 里，攻击者根本不需要通过 CDP 窃取 Cookie 字符串——网页里一段间接提示词注入只要诱导 Agent 在当前 TaskSpace 打开同 Profile 下已登录的邮箱、云控制台或代码托管站，就能以用户身份直接操作。**把无关域名挡在进程内存之外（`sessfork` 在启动前扣留 `500/501` 域名与 `1,497/1,500` 条 Cookie），才是真正的最小权限隔离。**

---

## 三、取其精华：从 MIT 驱动层提炼的三项洁净室 Rust 升级（P0 / P1 / P2）

安全路线分歧并不妨碍我们在工程细节上互相学习。在严格遵守洁净室原则（零代码复制、零文本照搬，完全按 Rust 并发与脱敏契约重写）的前提下，我们从 `ego-lite` 的 MIT 驱动设计中识别出三处真正能提升日常自动化稳定性的“小原语”，并已全部合入 `sessfork-mcp`——同时严格守住 **MCP 工具数 0 增加（全量 `27` 工具 / `--toolset core` `9` 工具）** 与零新外部依赖：

### 1. P0：原生 JS 模态弹窗（`alert` / `confirm` / `prompt` / `beforeunload`）毫秒级快速失败（`dde2921`）

**原痛点**：在 Chromium/CDP 模型中，一旦网页弹出原生 JS 模态框，整个渲染进程会挂起——`Page.getFrameTree`、`DOM.*`、`Accessibility.*`、`Page.captureScreenshot` 全部收不到响应。旧版实现会硬等到传输层超时（实测卡死 `6,085.09 ms` 才报错退出）。

**洁净室实现**（`rust/sessfork-mcp/src/cdp.rs`、`browser.rs`）：
- 借鉴 `browser-runtime.ts:48-56` 对“浏览器进程级安全方法 vs 渲染进程阻塞方法”的本质洞察，在 `sessfork-mcp` 的 CDP 读线程中跟踪 `Page.javascriptDialogOpening`、`Page.javascriptDialogClosed`、`Target.detachedFromTarget` 与 `Inspector.targetCrashed`。
- 弹窗打开瞬间，所有在途及后续非安全渲染命令在毫秒内（实测 `0.63–1.29 ms`）立刻返回经过单行清洗与脱敏的 `PAGE_DIALOG_OPENED` 结构化错误，并即时唤醒正在等待 DOM/导航稳定的条件变量。
- **零新增工具解除**：复用已有的 `browser_press_key` 与 `browser_batch.press_key`，在存在活动弹窗时将 `Escape` / `Enter` 映射为 `Page.handleJavaScriptDialog`；用单调序号 `seq` 防止连续弹窗被前一次清理误删，并在 `--guard-destructive` 模式下对非 `alert` 弹窗的确认动作默认 Fail-Closed 拦截。

### 2. P1：按 Tab 独立水位的紧凑弹窗反馈与 ≥5 标签内存提醒（`dde2921`）

**原痛点**：点击带 `target="_blank"` 或触发 `window.open` 的按钮时，当前页 DOM 没有变化，无头代理容易误判为 `NO_OP` 进而反复重试；长任务里 Agent 不断开新标签也容易无意识堆积内存。

**洁净室实现**（`rust/sessfork-mcp/src/cdp.rs`、`browser.rs`）：
- 借鉴 `round-status.ts:3-17, 67, 230-249` 的极简末行状态反馈，为每个标签维护独立水位 `TabState.last_observed_popup_seq` 配合 `AtomicU64` 零锁快路径，仅上报真实归属当前页的新弹窗（`openerId == current_tab.target_id`），URL 与标题均经脱敏和单行截断，最多展示 3 条防刷屏。
- 点击触发新弹窗时不再误报 `NO_OP`；当会话打开标签数达到 `>= 5` 时，在尾行附带一行复用或关闭提示；常规 1–4 标签且无弹窗路径严格保持 **0 字节额外输出**。

### 3. P2：`ref` 定向子树快照与同源 `iframe` 交互 Ref（`3e62498`，严格保留跨域 Fail-Closed 护栏）

**原痛点**：复杂后台页面动辄几百上千个节点，当 Agent 只需要盯住某一个侧边栏、表格或审批面板操作时，反复拉取全页快照既耗 Token 又容易受无关区域干扰；此外同源 `<iframe>` 内的表单与按钮此前缺少与主文档一致的交互 Ref。

**洁净室实现**（`rust/sessfork-mcp/src/{ax,browser,cdp,forms,guard,mcp}.rs`）：
- **零新增工具的子树定向抓取**：在全量 27 工具与 `--toolset core` 9 工具 Schema 中为现有 `browser_snapshot` 增加可选字符串参数 `ref`（同时接受可点击控件 `[ref=eN]`、结构化容器/同源 iframe `[ref=cN]` 及 `fN`/`tN` 句柄）；非交互容器 `[ref=cN]` 存放在独立 `scope_ref_map` 中（不污染可交互计数，且误点 `[ref=cN]` 时 Fail-Closed 报错）。当传入空字符串、未知 Ref、跨导航过期 Ref（`ref_top_nav_seq`）、已脱离 DOM 的节点（`DOM.resolveNode` + `isConnected`）、隐藏节点或跨域隔离 iframe 时严格 Fail-Closed，并采用非破坏性合并保留页面上其余有效 Ref。
- **零开销常规路径 + 严格边界的同源 `iframe` Ref**：不含 `Iframe` 节点的普通页面产生 **0 次额外 CDP 调用**；存在 `Iframe` 时按 `Page.getFrameTree` + `DOM.getFrameOwner` + `DOM.describeNode` 逐级核验（即使引擎省略 `"null"` `securityOrigin` 也拦截未带 `allow-same-origin` 的 `sandbox` iframe），仅对已验证同源 `http(s)` 子帧拉取 `Accessibility.getFullAXTree({ frameId })`（硬上限深度 4 层 / 16 个帧 / 32,768 合并节点），并通过 `ref_frame_map` 在跨帧 `browser_fill_form` 与 `browser_batch` 中自动按执行世界分组、在 `trusted=true` 点击下用 `DOM.getBoxModel` 对齐顶层视口坐标。
- **跨域零泄露护栏毫发无损**：跨域与不透明/沙箱 `iframe` 永不抓取、永不遍历、分配 0 个交互 Ref，仅在快照边界输出不含页面敏感信息的紧凑提示 `[isolated: cross-origin <origin>; not traversed]` 或 `[isolated: opaque/sandboxed; not traversed]`；`browser_evaluate` 的 `allowCrossOrigin` + `expectedOrigin` 显式授权护栏保持原样不动。
- **Rust 测试与静态门禁**：纯标准库 Rust `cargo test` 全量 **`194 passed; 0 failed`**（零生产 `.unwrap()`/`.expect()`）、`cargo clippy --all-targets -- -D warnings` 0 告警、`diffvet` 0 error / 0 warning。

---

## 四、同机 4 场景隔离基准实测（Apple M5 · 零真实账号 · 全量数据）

以下全部数据均在同一台 **Apple M5**（macOS `26.6.2` / Darwin `25.6.0 arm64`）上运行同一套零外部依赖的本地 `127.0.0.1` 双端口合成靶场获得（双端口构造真实同源与跨域 `iframe` 边界，合成 501 域 / 1,500 条 Cookie 的 Chromium v24 SQLite 库，双方 `real_chrome_profile_touched = False`）。

### 场景 1（S1）：磁盘体量、冷启动、跨平台矩阵与安全审计

| 指标 | `wasabihu/sessfork`（实测） | `citrolabs/ego-lite`（`v2.3.0` + `0.6.5.39` 真机实测） | 实测对比 |
| :--- | :--- | :--- | :--- |
| 核心二进制 / 磁盘体量 | `sessfork-mcp` **`2.49 MiB`**（`2,605,760` B）+ `moli` `98.28 MiB` + Python CLI `490.1 KiB`（总计 **`101.24 MiB`**） | DMG **`155.20 MiB`**（`162,737,315` B）/ 已安装 `.app` **`474.30 MiB`**（`485,684` KiB） | `sessfork` 磁盘体量小 **`4.68×`** |
| 冷启动初始化延迟 | MCP 冷启 **`2.71 ms`**（`--toolset core`）/ **`3.34 ms`**（全量） | `ego-browser nodejs` 冷启 **`75.47 ms`**（样本 `78.66 / 74.46 / 75.47 ms`） | `sessfork` 快 **`22.6×`（全量）– `27.8×`（core）** |
| 工具暴露面与 Schema | **`27`** 全量（`26,620` 字符 / `~6,655` tk）/ **`9`** 核心（`4,720` 字符 / `~1,180` tk，支持 `ref` 子树参数） | Node.js 脚本执行器（`ego-browser nodejs`，非 MCP 协议） | 结构化低攻击面 vs 任意 JS 脚本 |
| 外部运行时依赖 | 零第三方依赖（静态 Rust MCP + 标准库 Python 3.9+；`sessfork-moli` 零 Node.js） | 内置 Chromium `158.0.8127.89` + 内嵌 Node `v26.13.0`（运行不依赖系统 Node） | 两者均免配系统 Node |
| 平台支持现状 | macOS (`arm64`/`x64`)、Linux (`x64`/`arm64`)、Windows (`x64`) | macOS (`arm64`/`x64`)、Windows (`x64`)；Linux 在 roadmap（`README.md:43`） | `sessfork` 已原生覆盖 Linux |
| 开源与遥测边界 | 100% MIT；零云端、零遥测、零自启代理 | MIT 驱动 + 闭源客户端；`README.md:89` 声明收集 *"simple product signals"*，首次启动观测到 Sentry crashpad 与 `EgoUpdater` LaunchAgent | 全开源零遥测 vs 半闭源带后台组件 |
| 安装校验与宿主机写盘 | 二进制带 SHA-256 校验，不剥离 Gatekeeper，仅显式 `--setup` 才写入 Agent 配置 | 应用本体已获 Apple 公证（`JGQLC6YQYJ`），但 `install.sh` 无 SHA-256 校验且执行 `xattr -dr` / `sudo rm -rf`；首次启动无视自定义 `$HOME` 静默写入真实 `~/.agents/skills/ego-browser`、`~/.local/bin/ego-browser` 与 LaunchAgent | 可审计零静默侵占 vs 绕过 `$HOME` 静默落盘 |
| 原始 CDP / Cookie 导出 | 原始 CDP：`False` · Cookie 导出：`False` | 原始 CDP：`True`（`page.cdp()`）· Cookie 导出：`False`（`0.6.5.39` 默认阻断 `Network.getAllCookies`） | `0.6.5.39` 已补齐 Cookie 读拦截，但仍暴露原始 CDP |

### 场景 2（S2）：进程树常驻内存（RSS）随标签页规模扩展（macOS `ps` MiB）

在同一套合成页面下，通过 `ps` 统计完整进程树常驻内存（`ego-lite` 含主进程及 GPU / Network / Storage / Renderer 子进程）：

| 负载档位 | `wasabihu/sessfork`（`sessfork-mcp` + `moli`） | `citrolabs/ego-lite 0.6.5.39`（完整进程树） | 内存差距（`sessfork` vs `ego-lite`） |
| :--- | :---: | :---: | :---: |
| 空载（Idle / 0 标签） | **`2.20 MiB`**（`1` 进程） | `952.47 MiB`（`9` 进程） | **低 `432.94×`（`-99.8%`）** |
| 1 个活动标签页（`/tab/1`） | **`51.53 MiB`**（`2` 进程，首跳冷导航 `70.53 ms`） | `1,053.98 MiB`（`10` 进程） | **低 `20.45×`（`-95.1%`）** |
| 5 个活动标签页（`/tab/1`..`/tab/5`） | **`71.25 MiB`**（`2` 进程） | `1,480.77 MiB`（`14` 进程） | **低 `20.78×`（`-95.2%`）** |
| 8 个活动标签页（单 Space 硬上限） | —（按 `1→10` 均摊 `+4.89 MiB/页`） | `1,796.75 MiB`（`17` 进程，触发 `PageBudgetError: 8/8`） | `ego-lite` 单 Space 限 8 页防爆内存 |
| 10 个活动标签页（`/tab/1`..`/tab/10`） | **`95.55 MiB`**（`2` 进程） | `1,999.58 MiB`（`19` 进程，须拆 `8+2` 跨 2 个 Space） | **低 `20.93×`（`-95.2%`）** |
| 关闭后孤儿进程数 | **`0`**（匿名管道 EOF 内核级回收） | N/A（常驻桌面应用） | 按需拉起即用即毁 vs 近 1 GiB 常驻 |

### 场景 3（S3）：凭证爆炸半径与环境会话共享（501 合成域名 / 1,500 条合成 Cookie）

在零接触真实 Chrome 的前提下，双方面对同一份包含 **501 个域名**（`app001.test`..`app500.test` 共 500 个 `.test` 域名 + 目标 `127.0.0.1`）共 **1,500 条合成 Cookie** 的 Chromium v24 SQLite 库，目标仅需自动化 `127.0.0.1`：

| 安全边界指标 | `wasabihu/sessfork`（域名白名单分叉实测） | `citrolabs/ego-lite 0.6.5.39`（共享 Profile 实测） |
| :--- | :---: | :---: |
| 合成源 Profile 规模 | `501` 域名 / `1,500` 条 Cookie | `501` 域名 / `1,500` 条 Cookie（注种前实测 `0` 条） |
| 驻留于 Agent 可达池的域名数 | **`1`**（仅 `127.0.0.1`） | **`501`**（全 Profile 共享） |
| 驻留于 Agent 可达池的 Cookie 数 | **`3`**（`0o600` 单向快照） | **`1,500`**（全 Profile 共享） |
| 启动前物理隔离的无关域名 / Cookie | **`500` 域名 / `1,497` 条 Cookie（`-99.8%`）** | **`0` 域名 / `0` 条 Cookie** |
| 经 `page.cdp("Network.getAllCookies")` 读取明文 | **物理阻断**（MCP 无原始 CDP / 读 Cookie 工具） | **默认阻断**（`0.6.5.39` 拒绝 `Network.getAllCookies` / `Network.getCookies` / `Storage.getCookies`） |
| **跨域名环境会话实测**（仅面向 `127.0.0.1` 的空间访问另一域名 `localhost`） | **物理不可达**（`localhost` Cookie 未分叉入进程） | **`HTTP 200 OK` 直接鉴权成功（返回 20 条敏感数据）** |
| 白名单分叉 CLI 中位耗时 | `47.29 ms`（样本 `47.44 / 47.29 / 45.03 ms`） | N/A（整份 Profile 共享） |

### 场景 4（S4）：5 项确定性交互陷阱、子树快照、跨域 iframe 与 L1 零浏览器对比

| 靶场任务 | 核心检验点 | `wasabihu/sessfork`（P0/P1/P2 实测） | `citrolabs/ego-lite 0.6.5.39`（真机实测） | 关键差异解读 |
| :--- | :--- | :--- | :--- | :--- |
| **S4.1 `/modal`**（原生 `alert`/`confirm`/`prompt`） | 弹窗快速失败 + 解除与 DOM 状态 | **`PASS_P0_FAIL_FAST`**：快速失败 `True`（`alert` `1.29 ms`、`confirm` `0.63 ms`、`prompt` `0.80 ms`），`8` 轮，总耗时 **`157.73 ms`**，`4/4` DOM 状态全核验 *(升级前卡死 `6,085.09 ms` 超时)* | **`PASS`**：快速失败 `True`，**`1` 回合**，脚本内 **`370.67 ms`**（CLI 端到端 `456.01 ms`），`4/4` DOM 状态全核验 | 两者均稳定毫秒级快速失败；`sessfork` 端到端快 `2.35×`，`ego-lite` 胜在 1 轮脚本收拢 |
| **S4.2 `/tabs`**（`window.open` 弹窗 + 5 标签堆积） | 弹窗识别 + ≥5 标签内存提醒 | **`PASS`**：弹窗 `True`（`28.33 ms`）、P1 弹窗与 ≥5 标签尾行提示均 `True`，`13` 轮，总耗时 **`146.68 ms`** | **`PASS`**：弹窗 `True`、`(new from p1)` 与 ≥5 标签内存提示均 `True`，**`1` 回合**，脚本内 **`438.49 ms`**（CLI 端到端 `525.97 ms`） | 功能与提示能力已完全对齐；`sessfork` 执行耗时低 `3.0×` |
| **S4.3 `/dense`**（150+ 节点密集看板） | 全页 vs 紧凑/视口 vs 子树快照 | 全页 `22,294` 字符（`0.40 ms`）→ 紧凑 `2,915` 字符（`-86.92%`，`0.27 ms`）→ P2 子树（`ref="e97"`）**`621` 字符（`-97.21%`，`6.30 ms`）**，过期 Ref Fail-Closed `True` | 全页 **`20,411` 字符**（`4.87 ms`）→ 视口 `4,377` 字符 → 子树（`@97`）**`590` 字符（`-97.11%`，`4.04 ms`）**，`1` 回合（CLI `251.98 ms`） | 子树压缩比旗鼓相当（`-97.21%` vs `-97.11%`）；`ego-lite` 子树绝对字符更短且单次提取略快 |
| **S4.4 `/iframe`**（同源表单 iframe + 异端口跨域 iframe） | 同源 iframe 交互 + 跨域安全隔离 | **`PASS`（`p2_direct_iframe_refs`）**：同源直连 Ref 提交成功，**跨域快照泄露 `False`**（仅 `[isolated: cross-origin ...]`）、未授权跨域 `evaluate` 阻断 `True`；`6` 轮，**`357.39 ms`** | 同源提交 **`PASS`**（`1` 回合，脚本 `377.89 ms` / CLI `465.21 ms`），但 **跨域默认泄露 `True`（`CROSS_ORIGIN_SENTINEL_DO_NOT_LEAK` 裸露于 `full_page` 与 `subtree`）且向跨域控件分配可交互 Ref `[ref=5]`/`[ref=6]`** | **核心安全分水岭**：同源能力均过关，但 `sessfork` 守住跨域零泄露，`ego-lite` 默认穿透跨域 iframe |
| **S4.5 `/api/items`**（携带认证 Cookie 的 JSON 接口） | **L1 零浏览器 `sessfork api`** vs 浏览器内抓取 | **L1 `sessfork api`**：中位 **`41.58 ms`**（p95 `43.99 ms`）、峰值 RSS **`29.94 MiB`**、`1,051` 字符（`20` 条、0 凭据回显、`401` 拦截）；对比 **L2 `moli`**：冷启 `55.37 ms` / 热态 `0.74 ms`、`54.47 MiB` RSS | 无零浏览器 L1 层（须在常驻桌面应用内跑 `page.fetch`）：热态页内 **`0.93 ms`**（CLI 端到端 `216.80 ms`，`1` 回合）、进程树 RSS **`1,066.19 MiB`**（`10` 进程）、`2,991` 字符 | 常驻页内热拉 `ego-lite` 延迟极低（`0.93 ms`），但为此须常驻 `1 GiB+` 桌面浏览器；**`sessfork` L1 零浏览器省 `35.6×` 内存** |

---

## 五、选型建议：什么时候选 `ego-lite`，什么时候选 `sessfork`？

有了同机实测数据，两条路线的适用边界变得无比清晰：

### 什么时候更适合 `ego-lite`？
- 你希望**零命令行配置、开箱即用**（内嵌 Node `v26.13.0` + Apple 公证），明确想在桌面上“看见”Agent 在独立工作区里操作，随时鼠标接管；
- 你的高频任务集中在极重有头反爬、人机滑块或需要单轮大段 JS 编排 + 常驻毫秒级 `page.fetch` 的个人交互场景；
- 你在独立测试账号/隔离环境中使用，且能接受 ~1–2 GiB 桌面常驻内存、半闭源桌面二进制、共享 Profile 环境会话、默认跨域 iframe 穿透及自动更新 LaunchAgent。

### 什么时候更适合 `sessfork`？
- 你想**原封不动保留日常主力 Chrome / Arc / Brave / Edge**，拒绝多养一个常驻 1 GiB 内存的第二套桌面浏览器；
- 你把**最小权限隔离与跨域零泄露**当成硬底线——要求启动前扣留 `99.8%` 无关域名 Cookie（防跨站环境会话滥用）、跨域 iframe 默认 Fail-Closed 零泄露、全栈 100% MIT 开源、零遥测与零静默写宿主目录；
- 你追求**极低内存与高密度并发**（10 标签仅 `95.55 MiB` 对比 `1,999.58 MiB` 低 **`20.9×`**，高频 API 查询走 L1 零浏览器 `29.94 MiB` 低 **`35.6×`**，并自带 `--toolset core` `~1,180` Token Schema 与零 LLM 同源站点记忆）；
- 你需要在 **Linux / 无头服务器 / CI** 上稳定运行并复用标准 CDP 与 Playwright 生态。

---

## 六、复现与上手

工程里没有什么黑魔法——**把信任域切在进程启动之前，把冗余进程和冗余节点削在上下文进入模型之前，差距自然是 20× 到 35×。**

```bash
# 安装纯 Rust sessfork-mcp（macOS / Linux，零 Node / 零 Python，SHA-256 校验）
brew install wasabihu/tap/sessfork-mcp

# 或安装完整版 CLI + Rust MCP（支持按域名最小权限分叉与 L1 sessfork api）
curl --proto '=https' --tlsv1.2 -fsSL https://raw.githubusercontent.com/wasabihu/sessfork/main/install.sh | bash -s -- --with-rust-mcp

# 本地复现 40/40 项对抗安全校验（零外部请求、零真实凭证）
SESSFORK_RUST_MCP_PATH=rust/sessfork-mcp/target/release/sessfork-mcp python3 scripts/security_verify.py
```
