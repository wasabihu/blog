---
title: "拆完 14.5K★ GenericAgent 源码后，我把它的 3 个浏览器实战绝招安全搬进了 913 KB 纯 Rust MCP（17/17 对抗测试全绿）"
description: "拆解 GenericAgent 源码，将跨域 iframe、batch 批处理与 trusted 点击安全重写进 913 KB 纯 Rust MCP，17/17 对抗全绿并上架 Sophub。"
pubDate: 2026-11-30
lang: zh
tags:
  - "Rust"
  - "MCP"
  - "GenericAgent"
  - "Browser Security"
project: "sessfork"
coverImage: "/images/benchmark-tokens-zh.png"
featured: true
crossPosts:
  - label: "GitHub v0.3.1"
    url: "https://github.com/wasabihu/sessfork/releases/tag/v0.3.1"
  - label: "Sophub SOP"
    url: "https://fudankw.cn/sophub/sops/6b0cc2d636c97dfea3b638fd"
  - label: "掘金原文"
    url: "https://juejin.cn/post/7713612825999245322"
---
昨晚把最近爆火的 14.5K★ 开源项目 **[`lsdefine/GenericAgent`](https://github.com/lsdefine/GenericAgent)**（MIT 协议）源码从头到尾拆了一遍。

很多人看热门开源项目只扫一遍 README 就点赞收藏，但真正值钱的工程经验，往往藏在他们反复踩坑后留下的**浏览器桥接脚本**和 **SOP 记忆文档**里。

拆完之后最大的感受是：`GenericAgent`（单机全权自进化 Agent + 前台真浏览器 `TMWebdriver`）和我一直在做的 **[`sessfork`](https://github.com/wasabihu/sessfork)**（按域名最小权限无锁分叉 Chrome 登录态 + 纯 Rust 静默无头 MCP）**并不是替代关系，而是天然互补**。

今天一早，我把 `GenericAgent` 浏览器实战里最硬核的 **3 个杀手锏** 用“安全重写”的方式全塞进了刚发布的 **[`sessfork v0.3.1`](https://github.com/wasabihu/sessfork/releases/tag/v0.3.1)**（913.2 KiB 零 Tokio 纯 Rust 二进制、18 个工具、45/45 Rust 单测 + 17/17 黑盒安全对抗全绿），同时为了双向联动，也直接写了一份零改源码的互补 SOP + 纯 Python 调用脚本上架到了 GA 官方技能市场 **[Sophub](https://fudankw.cn/sophub/sops/6b0cc2d636c97dfea3b638fd)**。

![sessfork Token 与零布局基准对比](/blog/images/benchmark-tokens-zh.png)

---

## 一、先说清楚定位：互补，不是拉踩

两套浏览器路径各自解决的是完全不同的场景：

| 场景需求 | 推荐方案 | 背后的架构取舍 |
| :--- | :--- | :--- |
| 前台需要人工随时介入、复杂桌面联动、全权操控真浏览器 | **GenericAgent 自带 `TMWebdriver`** | 直连真实前台浏览器窗口，人机同屏随时接管 |
| **写代码时不想被 AI 抢前台窗口焦点 / 后台定时巡检** | **`sessfork`（Rust MCP）** | 仅按域名无锁分叉登录态进后台无头上下文，前台零打扰 |
| **不想在主力浏览器全局剥离 CSP 响应头** | **`sessfork`（Rust MCP）** | 全程走 CDP 原生无障碍树与隔离世界，零修改站点安全头 |
| **小模型省 Token / 高并发多开（10–160 路）** | **`sessfork`（Rust MCP）** | `--compact --diff` 零布局蒸馏（Token `-85.4%`）+ Moli `66.6 MB` 峰值内存 |

拆 `GenericAgent` 源码时，最让我警觉、也明确决定**绝不照搬**的一处取舍是：它的桥接扩展 `assets/tmwd_cdp_bridge/background.js` 为了放行 `eval`，通过 `declarativeNetRequest` **把主力浏览器所有访问页面的 `Content-Security-Policy` 响应头全局删掉了**。在个人实验环境里这能换来极高的脚本执行自由度，但如果长期挂在主力工作 Chrome 上，安全暴露面实在太大。

于是我们给自己定了三条硬规矩：**绝不剥离全局 CSP、绝不向 LLM 暴露裸 CDP 或原始 Cookie 读取工具、绝不破坏默认零布局 Moli 路径的性能**——在这个底线之内，把 GA 最实用的 3 招全部吃透重写。

---

## 二、偷师的 3 个浏览器实战绝招，以及我们补上的安全防线

### 招式 1：跨域 `iframe` 穿透（`browser_frames` + 双绑定 `browser_evaluate`）

**原痛点**：很多企业后台、OAuth 嵌套面板、嵌入式表单都放在子 `iframe` 里，普通 `Runtime.evaluate` 只在顶层文档跑，根本够不到里面。

**`sessfork v0.3.1` 安全重写方案**：
- 新增轻量只读工具 `browser_frames`：直接复用底层 `Page.getFrameTree`，但对每个 frame 的 URL 做**强制脱敏**——剥离所有 `query`、`fragment`、`userinfo` 以及 `data:` 负载，防止把 URL 里的 OAuth token 或敏感参数泄漏进大模型上下文。
- 为 `browser_evaluate` 增加 `frameId`、`expectedOrigin` 与 `isolated` 参数：
  - **同源子 frame**：默认放行，并强制在 CDP `Page.createIsolatedWorld` 隔离世界里执行（不受主页面篡改 `window.JSON.stringify` 的影响）；
  - **跨域子 frame**：**默认拒绝**，必须显式传 `allowCrossOrigin: true` 且同时绑定 `expectedOrigin`（防止 TOCTOU 竞态：发指令瞬间 iframe 跳转到第三方恶意域直接拒收）；
  - **二次防线**：对 `data:` frame 和 Moli 下的 `sandbox="allow-scripts"` opaque origin（`securityOrigin == "null"`）一律硬拦截。

### 招式 2：白名单零回显动作批处理（`browser_batch`）

**原痛点**：填写一个 4 字段表单并提交，传统 MCP 要连续走 5 次「LLM 推理 → 工具调用 → 返回快照」往返；GenericAgent 的 `handleBatch` 证明了单次批量下发能把多步表单的往返轮次和 Token 在现有 `-85.4%` 基础上再压降 **50%–70%**。

**`sessfork v0.3.1` 安全重写方案**：
- 严格限定**白名单高级动作集**（`click`、`type`、`press_key`、`wait_for`），拒绝透传任意裸 CDP 原语，单批硬上限 `MAX_BATCH_STEPS = 12`；
- **预校验 fail-closed**：开跑前先整批校验动作类型、参数与预算上限，不合法直接整批拒收；
- **密码零明文回显**：输入表单字段时回执绝不把明文密码打回 LLM 上下文；
- **跳转硬熔断 `STOPPED_NAVIGATED`**：如果第 2 步点击触发了页面跳转（`page_reloaded`），立刻中止后续步骤并返回最新页面快照——彻底避免第 3 步拿着旧 `ref` 在新页面上盲点错删 `#danger` 按钮。

### 招式 3：旋转盒模型四点均值真鼠标点击（`browser_click(trusted=true)`）

**原痛点**：常规 `element.click()` 派发的 DOM 事件 `event.isTrusted === false`，且不触发 `mousemove`/`mousedown`/`mouseup`，遇到强校验 `isTrusted` 或依赖 hover 展开的组件（如部分 Ant Design / MUI 菜单）容易静默失效。

**`sessfork v0.3.1` 安全重写方案**：
- 设为 **按需开启（`trusted: true`，默认 `false`）**，完全不拖慢零布局 Moli 默认路径；
- 开启后先 `DOM.scrollIntoViewIfNeeded`，再取 `DOM.getBoxModel` 的八元组 `content` 顶点，借鉴 `tmwebdriver_sop.md` 用**四点均值**计算中心坐标（天然兼容 `transform: rotate(15deg)` / `skew` 倾斜元素），再依次发送原生 CDP `mouseMoved → mousePressed → mouseReleased`；
- 如果当前跑在无布局 Moli 模式下拿不到盒模型，明确返回可解释提示（建议开 `--layout` 或退回默认点击），绝不静默吞错或 panic。

---

## 三、把“防拍脑袋验证”固化进 17/17 自动化安全对抗套件

其实除了浏览器招式，这次拆 `GenericAgent` 源码收获同样巨大的还有两份工程 SOP——我也直接改编落地到了自己的 Agent 自动化中台：

1. **独立交付验收（`AUDIT.md`）**：核心铁律是「实现者自己的单测不能当最终验收证据」，每次交付必须至少跑一组**对抗性探测**（边界值、越权、竞态、孤儿进程）并输出固定结论。
2. **记忆防膨胀宪章（`MEMORY.md`）**：五条极其锋利的公理——「无行动不记忆」「L1 索引硬上限 ≤30 行」「严禁写 PID/时间戳/临时路径等易变状态」「禁止流水账追加，必须归纳替换越改越短」。

照着这条独立验收规矩，我们在 `scripts/security_verify.py` 里新增了一整组端到端黑盒对抗探针 `D9_frames_batch_and_trusted_click`，把上面 3 个新能力的攻击面全部焊死成 CI 门禁：
- 验证 `browser_frames` 对 query/fragment/data URL 0 泄漏、跨域默认拦截、TOCTOU 域错配拒绝、隔离世界抗 `JSON.stringify` 劫持、`data:` 与 sandbox iframe 拦截；
- 验证 `browser_batch` 预校验拒收越界动作、真实表单密码 0 回显、页面跳转后立刻 `STOPPED_NAVIGATED` 不误点新页危险按钮；
- 验证 `transform: rotate(15deg)` 且强校验 `event.isTrusted` 的按钮：`trusted=false` 被页面拒绝、`trusted=true` 精准命中、禁用按钮仍正确触发 `WARNING: NO_OP`。

最终实测全绿：
- 发行二进制体积：**`913.2 KiB`**（零 Tokio、零 Node.js、18 个 MCP 工具）
- `cargo test --locked`：**45/45 PASS**，`cargo clippy -- -D warnings`：**0 warning**
- `python3 scripts/security_verify.py`：**17/17 PASS（0 FAIL）**
- Python + 真实 Moli E2E + GenericAgent SOP 集成测试：**51/51 PASS**

---

## 四、双向生态联动：已上架 GenericAgent 官方技能市场 Sophub

为了让正在用 `GenericAgent` 的朋友不用改一行 GA 源码，就能在需要后台静默巡检、不抢焦点、不删全局 CSP 或高并发多开时直接用上 `sessfork`，我把整套互补 SOP + 零依赖 Python 调用脚本打成了一个两文件 Bundle，同时放进了 GitHub 仓库和 GA 官方技能市场 **Sophub**（已审核通过上线）：

- **Sophub 官方技能页（两文件 Bundle，可直接下载接入）**：https://fudankw.cn/sophub/sops/6b0cc2d636c97dfea3b638fd
- **GitHub 仓库 `examples/genericagent-sop/`**：https://github.com/wasabihu/sessfork/tree/main/examples/genericagent-sop
- **`sessfork v0.3.1` Release（5 平台预编译包 + SHA256SUMS + PyPI + Official MCP Registry）**：https://github.com/wasabihu/sessfork/releases/tag/v0.3.1
- **掘金作品广场体验页**：https://juejin.cn/vibe-work/7713173731506749494

一键安装与本地零外网复现：

```bash
# macOS / Linux 一键安装 v0.3.1（预编译 913 KB 纯 Rust 二进制，无需装 Rust）
curl --proto '=https' --tlsv1.2 -fsSL https://raw.githubusercontent.com/wasabihu/sessfork/v0.3.1/install.sh | bash -s -- --with-rust-mcp

# 本地零外网一键复现 17/17 安全对抗与 4 组 Token 基准
git clone https://github.com/wasabihu/sessfork.git && cd sessfork
python3 scripts/security_verify.py
python3 scripts/bench_tokens.py
```

感谢 `lsdefine/GenericAgent` 开源社区的实战启发！如果你也在做 AI Agent 浏览器自动化，或者在用 GenericAgent 踩过后台多开 / CSP / iframe 的坑，欢迎评论区一起交流。
