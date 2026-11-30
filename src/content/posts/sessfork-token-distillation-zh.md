---
title: "AI 浏览器 8 步烧掉 174K Token？我把零布局 AXTree 蒸馏塞进 848 KB 纯 Rust MCP，Token 直降 85.4%"
description: "开源 sessfork v0.3.0：848 KB 纯 Rust MCP 引入零布局蒸馏与 NO_OP 防呆，Token 降 85.4%、内存降 88.6%，24 GB 跑 160 路并发。"
pubDate: 2026-11-28
lang: zh
tags:
  - "Rust"
  - "MCP"
  - "Token Optimization"
  - "Benchmarks"
project: "sessfork"
translationSlug: "sessfork-token-distillation-en"
coverImage: "/images/benchmark-tokens-zh.png"
featured: true
crossPosts:
  - label: "GitHub sessfork"
    url: "https://github.com/wasabihu/sessfork"
  - label: "掘金原文"
    url: "https://juejin.cn/post/7712799939273670719"
  - label: "X 讨论"
    url: "https://x.com/wasabi1029/status/2126142379296194918"
---
前几天发完[上一篇 24 GB 笔记本并发 160 个 AI 浏览器的压测](https://github.com/wasabihu/sessfork/blob/main/docs/benchmarks.md)后，评论区有位朋友一句话点中了要害：

> “省了 90% 内存，结果败在 Token 上——上下文蒸馏才是真金白银省钱的关键。”

确实如此。哪怕你把浏览器内存从 585 MB 压到 66 MB，只要 Agent 还在用标准的 `@playwright/mcp` 跑多步网页任务，马上就会撞上两堵墙：

1. **输入 Token 呈二次方复利暴涨**：`@playwright/mcp` 暴露 42 个工具 Schema，光“开场白”每轮就要烧掉 **7,239 tokens**；每次点击、输入完，又把 15–25 KB 的完整页面无障碍树整坨塞回对话历史。一条只有 **8 步**的真实 SaaS 后台操作（查订单 → 点禁用按钮 → 填筛选条件 → 开弹窗确认 → 导出异步报表），8 轮下来累计输入 Token 高达 **174,114 tk**，中途还因为载荷太大把快照落盘成 7 个 `.yml` 文件，逼着模型额外再花 7 轮去读文件。
2. **静默死点把小模型坑进死循环**：当 Flash、Haiku 或本地 7B–14B 模型点到一个 `disabled` 或被前端表单校验拦截的按钮时，Playwright 不会告诉你“这次点击什么都没发生”，而是静默把 24 KB 整页原样再吐一遍——小模型以为没点到，立刻原地无限重试，直接烧光预算。

所以在刚刚发布的 **[`sessfork v0.3.0`](https://github.com/wasabihu/sessfork/releases/tag/v0.3.0)** 里（已同步上架 PyPI、Official MCP Registry 与 5 平台预编译二进制，[掘金作品广场体验页点此查看](https://juejin.cn/vibe-work/7713173731506749494)），我们没有往中间硬塞第二个 LLM 做“网页摘要”，而是直接把**确定性协议层蒸馏与防呆护栏**写进了 **848.6 KiB 零 Tokio 纯 Rust MCP 服务端（`sessfork-mcp`）**。

![sessfork v0.3.0 Token 与零布局基准对比](/blog/images/benchmark-tokens-zh.png)

---

## 一、实测账单：4 组同场对比（本地零外网可一键复现）

在 Apple Silicon 24 GB 机器上，我们对同一个本地回环 SaaS 管理后台（含 Cookie + LocalStorage JWT 登录态、45 行订单表、禁用按钮 NO_OP 陷阱、`tabindex="-1"` 确认弹窗、异步慢导航提交）跑了 4 组完全相同的 8 步任务（一键复现命令：`python3 scripts/bench_tokens.py`）：

| 方案（8 步已登录 SaaS 后台） | 每轮工具 Schema | 8 步观测净载荷 | 8 轮累计输入 Token | 节省比例 | 耗时 | 峰值内存 | NO_OP 拦截 | 弹窗隔离 |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| Chrome + Node `@playwright/mcp` *(7 次落盘)* | `7,239 tk` | `19,526 tk` | `174,114 tk` | 基线 | `4.07 s` | `585.3 MB` | 否 | 否 |
| Chrome + Rust `--cdp-url` *(未开蒸馏 · 全量树)* | `1,783 tk` | `28,909 tk` | `189,103 tk` | `-8.6%` | `2.53 s` | `310.1 MB` | 是 | 否 |
| **Chrome + Rust `--cdp-url --compact --diff`** | **`1,783 tk`** | **`2,012 tk`** | **`25,474 tk`** | **`-85.4%`** | **`2.53 s`** | `309.8 MB` | **是** | **是** |
| **Moli 1.1.27 + Rust `--compact --diff`** | **`1,783 tk`** | **`2,012 tk`** | **`25,474 tk`** | **`-85.4%`** | **`2.33 s`** | **`66.6 MB`** | **是** | **是** |

这组对比最值得注意的两个工程结论：

1. **只换 Rust 壳不开协议层蒸馏，Token 反而更肥**：第 2 行说明，单靠把 Node.js 换成 Rust 虽然能把内存砍一半、速度提 1.6×，但如果继续吐全量 YAML 无障碍树，累计 Token 依然高达 189K；真正的分水岭是 `--compact --diff` 协议层压缩。
2. **不换 Chrome 内核也能白赚 `-85.4%`（`6.83×`）Token 节省**：通过 `sessfork-mcp --cdp-url --compact --diff` 直接挂载本机任意 Chrome / `chrome-headless-shell` / CEF，Token 压缩率、NO_OP 检测和弹窗隔离与 Moli **逐比特完全一致**；而搭配纯 Rust 无头浏览器 `lexmount/moli` 还能叠加 **`-88.6%` 峰值内存（`66.6 MB`）** 与 24 GB 零 Swap **160 路并发**（Chrome 池化并发为 56 路）。

---

## 二、零布局（Zero-Layout）蒸馏是怎么做到的？

市面上很多 AI 浏览器压缩方案依赖在页面里注入 JS、逐节点调用 `getBoundingClientRect()` 判断可见性，或者干脆每步截图给视觉模型。这在 `lexmount/moli` 这类默认不跑 CSS 排版/渲染管线的轻量引擎上会直接废掉零布局优势。

`sessfork-mcp` 的 `--compact --diff` 全程只消费原生 CDP `Accessibility.getFullAXTree`，**绝不触发任何排版回流**：

### 1. 迭代显式栈 DFS（杜绝深层 DOM 爆栈）
早期递归遍历在遇到恶意或框架生成的几千层嵌套 `<div>` 包装容器时存在栈溢出风险。在独立 Rust 对抗审查中我们把 `src/ax.rs` 彻底改成了显式栈迭代 DFS（单元测试直接压到 **3,000 层嵌套容器** 0 溢出），一边裁剪非交互装饰节点，一边保留可交互控件、关键标题上下文以及 `disabled` / `checked` / `expanded` / `readonly` 状态。

### 2. 自动弹窗焦点隔离（兼容 WAI-ARIA `tabindex="-1"`）
页面弹出确认框（`role="alertdialog"` 或 `aria-modal="true"`）时，底层 60+ 个背景按钮全是干扰噪音。开启 `--compact` 后，服务端自动检测活跃弹窗并把观测范围收敛到弹窗子树，单步载荷直接缩小 **14.6×**（`7,509 B -> 514 B`）。

> 实踩坑记录：很多无障碍弹窗会在容器本身挂 `tabindex="-1"` 来接管焦点；如果简单把带 `tabindex` 的节点判成“可点击叶子”，就会把弹窗正文吞掉。我们在 `ax.rs` 里专门把 Landmark / Dialog 角色排除出可点击叶子判定，并防止空弹窗误劫持整页视野。

### 3. 持久 `RefRegistry` + `+/-` 增量回执 + 288 B `NO_OP` 防呆
- **稳定引用**：同一文档内通过 `backendDOMNodeId -> eN` 持久维护 ref 编号（超过 4,096 条时按当前活跃集合裁剪，跨页重载自动清空），不会因为局部 DOM 刷新让小模型引用的 `e12` 突然漂移。
- **增量回执**：点击或输入后只对比前后两帧蒸馏结果，仅返回 `ACTION_OK` 与新增/变更的 `+/-` 差异行（`211–230 B`，比 Playwright 动辄 7 KB + 落盘读文件小 **34.3×**）。
- **死点秒拦**：如果点击命中了禁用/只读/无响应按钮导致 DOM 零变化，直接吐出 **288 B 的 `WARNING: NO_OP`** 回执（比 Playwright 24,077 B 整页重吐小 **83.6×**），小模型一眼就能看到“操作未生效，请检查前置校验”，立刻跳出重试死循环。
- **跨引擎一致性的一个小坑**：首轮跑 Chrome vs Moli 对比时发现，Chrome 会在点到无效按钮时给节点加一个 `[focused]` 状态，导致差分误以为页面变了（`NO_OP: no`）。把纯焦点抖动从 `SnapshotEntry` 移除后，Chrome 与 Moli 实现了 100% 逐比特一致。

---

## 三、默认最小权限与 14/14 自动化安全校验

既然要帮 AI 复用已登录的 Chrome / Edge 会话（支持 SQLite Cookies + LevelDB LocalStorage JWT，以及 Windows Chrome 127+ `v20` App-Bound Encryption 伴侣扩展），安全边界必须靠代码而非提示词守住：

- **工具面按“默认剔除”设计**：`sessfork-mcp` 的 `tools/list` 刻意**不提供**任何原始 Cookie / LocalStorage 导出工具，Agent 只能在隔离浏览器上下文里用登录态干活，无法把凭证原值读进聊天记录或日志。
- **`--cdp-url` 强制 loopback 白名单防 SSRF**：拒绝任何非本机回环地址与云元数据 IP；关闭时由 Rust `Drop` 自动销毁本次创建的 `BrowserContext`，绝不误杀宿主浏览器。
- **LocalStorage 隔离世界注入**：通过 CDP `Page.createIsolatedWorld` 按源精确注入，避免污染页面全局对象或跨源泄露。
- **14/14 可本地复现的安全对抗脚本**：直接运行 `python3 scripts/security_verify.py` 即可验证所有防线，完整边界与未覆盖盲区（`Not tested ≠ clean`）全部公开在 [`docs/security-report.md`](https://github.com/wasabihu/sessfork/blob/main/docs/security-report.md)。

---

## 四、10 秒上手 & 本地零外网复现

`v0.3.0` 已支持自动探测并一键配置 **Claude Code、Cursor、Antigravity、Codex CLI、OpenCode、Gemini CLI、WorkBuddy、Windsurf** 8 款主流 AI 编程工具：

```bash
# macOS / Linux 一键安装（SHA-256 校验，预编译 848 KB 纯 Rust 二进制，无需装 Rust 工具链）
curl --proto '=https' --tlsv1.2 -fsSL https://raw.githubusercontent.com/wasabihu/sessfork/v0.3.0/install.sh | bash

# 仅装独立 Rust MCP 服务（不装 Python / Node.js）
curl --proto '=https' --tlsv1.2 -fsSL https://raw.githubusercontent.com/wasabihu/sessfork/v0.3.0/install.sh | bash -s -- --rust-mcp-only

# 本地零外网一键复现本文全部 Token 与安全实测（无需 API Key、无需联网）
git clone https://github.com/wasabihu/sessfork.git && cd sessfork
python3 scripts/bench_tokens.py
python3 scripts/security_verify.py
```

- **GitHub 仓库（MIT 开源）**：https://github.com/wasabihu/sessfork
- **v0.3.0 Release（5 平台预编译包 + SHA256SUMS）**：https://github.com/wasabihu/sessfork/releases/tag/v0.3.0
- **掘金作品广场体验与讨论页**：https://juejin.cn/vibe-work/7713173731506749494
- **完整基准与复现文档**：https://github.com/wasabihu/sessfork/blob/main/docs/benchmarks.md

如果你也在用小模型或本地 Ollama / vLLM 驱动 MCP 浏览器，欢迎在评论区或 GitHub Issue 里一起交流奇葩 SPA 弹窗、Shadow DOM 或 CDP AXTree 边界案例！
