---
title: "别在浏览器 MCP 里塞向量库：零 LLM 站点肌肉记忆、三层第一性原理提速与 40 项安全防线"
description: "在 2.25 MiB 零 Tokio 纯 Rust 浏览器 MCP（sessfork v0.7.0）中实现跨会话同源站点记忆、三层存储/IPC/增量 AX 树优化（--refresh 296x、增量快照 80.2x、--toolset core 省 83.1% Schema）、指纹浏览器三原语接管与 40/40 对抗安全验证，并诚实披露轻量模型边界。"
pubDate: 2026-12-10
lang: zh
tags:
  - "Rust"
  - "MCP"
  - "Browser Automation"
  - "Performance"
  - "Security"
  - "AI Agents"
project: "sessfork"
translationSlug: "sessfork-v070-site-memory-and-3layer-perf-en"
featured: true
draft: false
crossPosts:
  - label: "GitHub sessfork"
    url: "https://github.com/wasabihu/sessfork"
---

每次让 AI Agent 打开同一个 SaaS 后台，清掉对话历史重来一遍，它总得重新踩一遍同样的坑：等错骨架屏、查半天隐藏菜单、在 40 项自定义下拉框里用同义词撞墙、或者不知道某个按钮必须发 `isTrusted` 原生点击。

直觉上的解药往往是「给浏览器插件接一个向量库 + LLM 摘要记忆」。但从第一性原理拆解，**在浏览器 MCP 里引入 LLM 摘要与自由文本记忆，会同时制造性能税与永久性提示词注入风险**：页面正文随时可能埋入对抗文本，一旦被摘录写进本地记忆，就会污染之后每一次跨会话的系统上下文。

在 [`sessfork v0.7.0`](https://github.com/wasabihu/sessfork) 中，我们把全部新增能力压进了依然 **零 Tokio、零外部网络遥测、`2,357,664` 字节（`2.25 MiB`）** 的纯标准库 Rust 二进制 `sessfork-mcp` 里，聚焦三件事：

1. **零 LLM 的同源确定性站点记忆（Site Memory V1.5+V2）**
2. **第一至第三层第一性原理减法（从存储尾部索引剪枝到增量 AX 树、微围栏与 `--toolset core`）**
3. **三原语指纹浏览器接管与 `40/40` 对抗安全防线（`D1..D15`）**

![Sessfork 站点记忆学习曲线与抗改版自愈 (gpt-6.2-sol)](/blog/images/sessfork-v070-learning-curve-zh.svg)

---

## 一、零 LLM 同源站点肌肉记忆：只记确定性参数，不记网页正文

我们在设计 `sessfork` 的记忆架构时先画清了三层边界：

| 记忆层 | 存什么 | 归属 |
| :--- | :--- | :--- |
| **L1 · 身份状态记忆** | `HttpOnly` Cookies、`localStorage` JWT、代理与时区 Vault | `state.json` + `~/.sessfork/profiles/<name>/` |
| **L2 · 对话与业务语义记忆** | 聊天结论、历史问答摘要 | **永久非目标**（交由宿主 Agent 或独立知识库，绝不进 `sessfork-mcp`） |
| **L3 · 站点操作肌肉记忆** | 参数化 `SitePlaybook`、下拉框别名、`SiteWaitPreset`、`preferredProfile`、`knownCaptcha`、`preferTrustedClick` | **`~/.sessfork/sites/{host}.json`**（`0600` + `O_NOFOLLOW`） |

### 1.1 工作机制与实测效果

每次 `browser_navigate` 或切标签页落地权威主帧时，Rust 侧对当前精确域名读取 `~/.sessfork/sites/{host}.json`（**不做父子域自动继承**，避免非受信任子域污染主域），在返回头部注入严格单行、经过控制字符剥离的提示：

```text
- Site Hint (local host preset): visits=3, quirks=[preferTrustedClick], wait={waitUntil=domcontentloaded}, playbooks=[export_csv(hits=2)]
```

在本地 `127.0.0.1` 6 大高频 SPA 陷阱靶场（每次运行均启用全新清空上下文的 `--ephemeral` 会话，零对话历史共享）中，`sessfork` 与官方 Node 版 `@playwright/mcp` 拉出了显著差异：

- **复杂控件通过率**：`@playwright/mcp` 在 40 项自定义 ARIA `combobox`（W2：`0%`）和 `isTrusted` 原生点击按钮（W4：`0%–16.7%`）上大面积卡死（`gpt-6-luna` 综合 `19/30`，`gpt-6.2-sol` `6/10`）；**`sessfork` 在两个模型上均取得 `100%` 通过**（`123/123` + `41/41`）。
- **强模型（`gpt-6.2-sol`，1 轮实测）学习曲线**：在 W1（SPA 骨架屏 + 动态菜单 + CSV 导出）中，第 1 次访问沉淀 `export_csv` 剧本后，第 2 次起调用次数从 **`6.5` 次降到 `2.0` 次（`-69.2%`）**，输入 Token 从 **`280,525` 降到 `126,983`（`-54.7%`）**；W4（`isTrusted` 草稿箱）第 2 次输入 Token 降 **`-34.5%`**，稳态降 **`-20.8%`**。
- **改版漂移 1 轮自愈（W6）**：第 6 次访问时服务端故意重命名 `"More" -> "Row Actions"`、`"Export CSV" -> "Download Report CSV"`、`"Bypass Vulnerability" -> "Access Control Bypass"`。旧剧本连续失败 2 次自动降级隐藏、失效下拉别名当场淘汰，两个模型在 R6 与 R7 均以 `100%` 通过并恢复稳态。
- **Layer 1 确定性成本**：开启站点记忆后，50 轮交替导航的 p50 延迟仅增加 **`+0.33 ms`**（`3.76 ms -> 4.09 ms`）；`16` 进程 × `5` 轮同域名并发 `flock` 写测试 **`80/80` 零丢写**（`444.0 ms`）。

### 1.2 诚实披露：我们已经观察到的 4 条边界

1. **剧本复利依赖模型规划力**：低推理轻量模型（`gpt-6-luna`，`low` reasoning，3 轮中位数）在 W1 会跳过 `savePlaybook` 继续逐步探路（反而多出 `+7.8%` 的单行提示税），它只吃到被动提示的红利（W2 `-11.8%`、W4 `-26.2%` R2 / `-13.0%` 稳态）。
2. **`W5` `preferredProfile` 不是预检路由**：`- Site Hint:` 随 `browser_navigate` 的响应返回，因此干净新会话首跳仍会先用 `default` 撞上一次 401 重定向，再切到 `work-prod`（R3–R5 稳定在 3–4 次调用，它的价值是免盲试报错，而不是零跳数）。
3. **测试引导 vs 自然触发**：Layer 2 靶场 Prompt 中明确提示过模型留意 `- Site Hint` / `savePlaybook`；我们已将指导写入新版 `SKILL.md` 并在 `scripts/bench_learning.py` 预留了零任务提示的 `--natural-skill` 验证通道。
4. **凭证与高危动作故意不记**：任何触及 `input[type="password"]`、OTP/密钥字段或高危破坏动作的 `savePlaybook` 请求都会被拒绝持久化；且 `--ephemeral` 上下文全程不落盘（`sites/` 目录都不创建）。

---

## 二、第一至第三层第一性原理性能重构

在浏览器自动化里，真正的延迟与上下文浪费往往来自**不必要的工作**：为了读一个域名而全盘扫描几百个站点的 LevelDB、在没变动的页面重复拉取兆字节全量无障碍树、或者每轮对话都把 27 个工具的完整 JSON Schema 塞进提示词。

我们在不增加任何第三方依赖（Python `dependencies = []`、Rust 仅 `serde`/`serde_json`/`libc`）的前提下，做了三层自底向上的减法（合入后 Apple Silicon M5 实测）：

| 优化层级与场景 | 改造前基线 (`p50`) | **`v0.7.0` 实测 (`p50`)** | 收益 |
| :--- | :---: | :---: | :--- |
| **L1 · 600 站点 LevelDB 冷提取**（只读 `os.pread` 尾部索引二分剪枝） | `66.346 ms` | **`4.960 ms`** | **`13.4×`**（单域 E2E **`12.1×`**） |
| **L1 · 2,000 条 v24 Cookie 向量化 AES-CBC 批解密** | `4.081 ms` | **`1.208 ms`** | **`3.4×`**（SQLite 跳表 **`2.2×`**） |
| **L1 · 500 站点单页 `localStorage` 注入体积**（按 Origin 精确装载） | `2,466,826 B` | **`5,185 B`**（非受信源 `0 B`） | **`475.8×`** |
| **L2 · 600 站点增量 `--refresh` 指纹短路** | `67.064 ms` | **`0.227 ms`**（CLI `0.513 ms`） | **`296.0×`**（较 L1 `20.9×`） |
| **L2 · 50 标签页单域变更差分热重载** | `152` 指令 / `1.135 ms` | **`3` 指令 / `0.021 ms`** | **`50.7×` 指令 · `54.0×` IPC** |
| **L2 · `serve-api` 预热待命池单次管道水合** | `10` 串行 RTT / `0.117 ms` | **`1` 管道 RTT / `0.050 ms`** | **`10.0×` RTT · `2.3×` IPC** |
| **L2 · `--toolset core` 实时 `tools/list` Schema** | `25,941 B`（`27` 工具） | **`4,383 B`**（`9` 核心工具，`~1,096` tk） | **省 `83.1%` Schema Token** |
| **L3 · 5,043 节点无障碍树增量同步**（`CachedAxTree` 原地修补） | `6.899 ms` / `685,044 B` | **`0.086 ms` / `3,521 B`** | **`80.2×` · 字节 `-99.5%`** |
| **L3 · 同轮 `snapshot` + `browser_find` 缓存复用** | `22.135 ms`（`2` 次全量拉取） | **`3.955 ms`（`0` 额外拉取）** | **`5.6×`** |
| **L3 · `--guard-destructive` 常规点击微围栏排空** | `59.634 ms`（`55 ms` 盲睡） | **`5.088 ms`（`4 ms` 动态微围栏）** | **`11.7×`** |
| **L3 · 6 步融合 `browser_batch` 页面端流水线** | `77.207 ms`（`15` RTT） | **`10.712 ms`（`3` RTT）** | **`7.2×`** |

这里面有几个特别容易踩坑的工程细节：

- **非事件引擎（Moli）的 SPA 水合缓存陷阱**：`Chromium` 会在 JS 修改 DOM 时持续推送 `Accessibility.nodesUpdated`，但轻量级 `moli` 并不推送增量无障碍事件。我们合并后立刻在 `test_07` E2E 测试抓到了一个真 Bug：`capture_settled_snapshot` 的等待循环在等页面从 `Loading…` 变成 `Dashboard Ready` 时，每轮重读快照都被非事件缓存短路返回了旧树。修复方案极其克制——仅在 `!ax_supported` 的水合重试循环里标脏 `tab.ax_dirty_without_events = true`，既恢复了 100% SPA 水合准确性，又保留了同轮只读查询的零 RTT 缓存命中。
- **200 轮随机树突变逐字节等价锁死**：为了防止增量 AX 修补出现节点悬空或层级错乱，我们在单元测试与验证脚本里跑了 200 轮随机属性更新、挂载、卸载与 `alertdialog` 模态框显隐，确保 `CachedAxTree` 输出与全量重算 **200/200 逐字节一致**；一旦检测到悬空 `childIds` 立即回退全量拉取。

---

## 三、三原语指纹浏览器接管与 40/40 安全校验

很多真实生产或风控严格的场景，已经有长期养成的指纹浏览器目录。`v0.7.0` 用一套 **三原语模型（`attach` / `binary` / `http`）** 把它们接进了同一套 Profile Vault 与 `serve-api` 底座：

```bash
# 创建隔离的 fingerprint-chromium 启动配置，或自动发现本机 BitBrowser / AdsPower / ShardBrowser
sessfork profile create fp-work --preset fingerprint-chromium
sessfork profile import
sessfork --setup --vault fp-work
```

- **保留养成 Cookie**：对 `ctx_id.is_empty()` 的主非无痕上下文绝不调用 `Storage.clearCookies`，只追加需要的域名状态；配合 `passthrough` 仿真模式，不覆盖浏览器自身的时区/语言/硬件指纹。
- **零热路径磁盘 I/O**：`BrowserManager` 启动时预加载默认 Profile 配置，后续热路径解析不再反复读取 `profile.json`；`/v1/profiles` 接口与命令行输出严格脱敏厂商控制口令与代理密码。

同时，`scripts/security_verify.py` 已从之前的 `29/29` / `34/34` 扩展到 **8 大主题、15 个信任域（`D1..D15`）共 `40/40` 项对抗验证**，新增的 `D14` 与 `D15` 专门盯死三件事：

1. 飞行黑匣子默认零落盘、键入文本/AX diff/回执零密码泄露，`--ephemeral` 全程零写入；
2. `--guard-destructive` 拦截全角/中文空格变体高危点击、`<script>`/`location` 逃逸与未确认写调用；
3. `sites/{host}.json` 防跨行提示词注入（强制单行净化）、防凭证剧本写入，以及 `O_NOFOLLOW` 拒绝符号链接覆盖。

---

## 四、如何本地复现与上手

如果你只想给日常 AI Agent 挂上一个最省上下文、自带记忆和护栏的后台浏览器：

```bash
# macOS / Linux 一键安装 v0.7.0（含纯 Rust sessfork-mcp + 8 款 AI 工具自动配置）
curl --proto '=https' --tlsv1.2 -fsSL https://raw.githubusercontent.com/wasabihu/sessfork/v0.7.0/install.sh | bash -s -- --with-rust-mcp

# 仅需纯 Rust MCP（推荐给追求极简上下文的用户，可加 --toolset=core）
brew install wasabihu/tap/sessfork-mcp

# 复现 40/40 安全校验与三层底层性能验证
SESSFORK_RUST_MCP_PATH=rust/sessfork-mcp/target/release/sessfork-mcp python3 scripts/security_verify.py
python3 scripts/bench_layer1_verify.py && python3 scripts/bench_layer2_verify.py && python3 scripts/bench_layer3_verify.py
```

工程里没有什么黑魔法——能用 B-Tree/Footer 索引剪枝解决的绝不扫描全表，能用 46 个 token 确定性结构化提示解决的绝不喂模型向量垃圾。
