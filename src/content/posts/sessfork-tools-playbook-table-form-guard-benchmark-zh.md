---
title: "别拿整页 DOM 硬扛：sessfork 小工具组合拳实测，--shape + extract_table + fill_form 把 Token 再砍 99.9%、表单提速 5.09×"
description: "在 --toolset core 仅暴露 9 个核心工具 Schema 的前提下，同场实测 sessfork 的 L1 参数化配方（4 种输出格式与 4 项 Fail-Closed 拦截）、browser_extract_table / browser_find 对战 20.6 万 Token 维基大表，以及异步级联表单 11 轮压到 4 轮与 --guard-destructive 防误删硬闸。"
pubDate: 2026-12-11
lang: zh
tags:
  - "sessfork"
  - "AI Agents"
  - "MCP"
  - "Browser Automation"
  - "Performance"
  - "Security"
project: "sessfork"
featured: false
draft: false
crossPosts:
  - label: "GitHub sessfork"
    url: "https://github.com/wasabihu/sessfork"
---

上一篇 [L1/L2/L3 五站点横评](/blog/posts/sessfork-zero-browser-direct-api-l1-l2-l3-benchmark-zh/) 验证了 `sessfork` 在宏观架构上把 5 场景累计文本 Token 压降 `98.6%`（L1）/ `82.4%`（L2）。但真正把 Agent 放进日常 QA 巡检、后台检索和多步骤配置场景时，消耗 Token 和拖垮稳定性的往往是下面三件具体到像素的小事：

1. **接口盲打撑爆上下文**：直接拉一次未经裁剪的 JSON 返回，动辄 40 KB 正文灌进上下文，还没看清字段结构就已经触发截断；
2. **大网页表格一眼望不到头**：遇到维基百科几十张对比表或密集论坛列表，整页可访问性快照一次就能吐出 **20.6 万 Token**，直接顶穿常见会话窗口；
3. **异步级联表单像挤牙膏**：填输入、选一级下拉、等异步加载二级选项、重做快照定位新元素、再勾选提交——区区 5 个控件来回跑 **11 轮**，密钥还容易漏进回执或轨迹日志，甚至在生产环境手滑点到删除按钮。

今天我们进一步测试 `sessfork` 的专项小工具组合拳，并在实测前先确认一个关键架构前提：**全程以 `--toolset core` 启动 `sessfork-mcp`**，仅向模型暴露 **9 个核心工具 Schema**（实测 `tools/list` 为 `4,717 B` / `1,179 tk`，相对自身全量 27 工具的 `27,210 B` 省 **`82.7%`**，相对 `@playwright/mcp` 42 工具的 `30,528 B` 省 **`84.5%`**），同时按需直调 `browser_extract_table`、`browser_find`、`browser_inspect_forms`、`browser_fill_form`、`browser_batch`、`browser_trace` 全部专业工具**照样直通无阻**：

- **大表格定向抽表（Wikipedia 34 张表）**：`@playwright/mcp` 整页快照 **`825,403 B`（`206,350.8 tk`）** → `browser_extract_table(selector="table.wikitable")` 降至 **`2,491 B`（`622.8 tk`，`-99.7%`）** → 再叠 `filterText="Chrome"` 压至 **`613 B`（`153.2 tk`，`-99.93%`）**；
- **异步级联表单填报（5 字段含 60 ms 级联下拉）**：`@playwright/mcp@0.0.85` 需 **`11` 轮 / `1,987.5 ms` / `4,409 B`（`1,102.2 tk`）** → `sessfork L2` 压缩至 **`4` 轮（`-63.6%`）/ `390.7 ms`（快 `5.09×`）/ `1,663 B`（`415.8 tk`，`-62.3%`）**，且密码在表单检查、填报回执与飞行黑匣子中**零明文回显**；
- **`--guard-destructive` 破坏性操作物理硬闸**：带着已填表单直接 `submit: true`、点击删除生产环境按钮、或走 `browser_batch` 批量提交，全部在 `pre_gate` 精准拦下（`GUARDED_DESTRUCTIVE`），**后端危险接口命中 `0` 次**，同时完好保留标签页内 5 个已填脏控件移交 `browser_handoff` 人工窗口；
- **L1 参数化配方格式对比（掘金 `POST` 分页 5 条）**：同一接口返回 5 条记录，`--format tsv`（`834 B` / `208.5 tk`）比默认 `json`（`1,421 B` / `355.2 tk`）再省 **`41.3%`** 字节（Rust 论坛 `GET` 同测从 `645 B` 降至 `324 B`，省 **`49.8%`**），外加 **4 项 Fail-Closed 配方防呆全数 `rc=1` 拦截**。

![sessfork 小工具组合拳三组实战对比](/blog/images/sessfork-day2-tools-benchmark-zh.svg)

---

## 一、实测口径、环境与隔离边界

为保证每组数字可复现、不碰用户日常工作态，本次实测于 **2026-12-11 09:18 (+0800)** 在同一台 **macOS Apple Silicon (`arm64`)** 机器完成：

- **对比对象**：`sessfork-mcp 0.7.0`（以 `--toolset core --compact --diff` 启动，底层驱动 `moli`） vs `@playwright/mcp@0.0.85`（驱动 `chrome-headless-shell-1254`）；
- **安全与隔离**：L1 与公开站点检索全程使用只读金库副本及临时配置目录；级联表单与破坏性操作防护运行于本地 `127.0.0.1` 隔离高仿真 SaaS 靶场，不向任何公网后台发送写操作、不触碰前台日常 Chrome，结束后进程核查为 `ZERO_DAY2_ORPHANS`；
- **Token 估算口径**：统一按 `UTF-8 字节数 / 4` 估算文本 Token。

---

## 二、实战 1：L1 `--shape` 零原文探形 + 参数化配方，4 种输出格式与 4 项 Fail-Closed 防呆

许多开发者把接口查数接进 Agent 时，最怕两件事：一是第一跳不知字段路径，直接拉回全量 JSON 撑爆窗口；二是把鉴权头硬编码进脚本，或让模型直接拼接 URL 与请求体。在 L1 CLI 侧，我们在 **掘金创作者后台 `POST` 分页**、**Rust 论坛 `GET` 分页**、**GitHub Releases** 三条接口上跑通了完整生命周期：

`探形 (--shape) -> 保存配方 (save) -> 传参运行 (run --param) -> 列举 (list) -> 删除 (delete)`

1. **零原文探形（`--shape`）**：以掘金 `POST` 列表接口为例，`347.16 ms` 返回 `2,419 B` 纯结构骨架树，核验所有文章标题、摘要等字符串原文**零回显**；同样地，Rust 论坛与 GitHub Releases 分别在 `974.04 ms`（`2,316 B`）和 `1,118.36 ms`（`2,349 B`）内完成探形；
2. **存为 `0600` 权限类型化配方**：支持在 `POST` JSON 体里使用 `{kw}`、`{page:int}` 等 AST 类型化占位符，运行列表查询返回 `list_rc=0`（3 条配方）、删除回收返回 `delete_rc=0`；
3. **同一页 5 条数据，4 种输出格式实测对比**：

| 输出格式 (`--format`) | 掘金 `POST` 分页 (5 条) | Rust 论坛 `GET` 分页 (5 条) | 适用场景 |
| :--- | :---: | :---: | :--- |
| **`tsv`** | **`834 B` (`208.5 tk`) · `388 ms`** | **`324 B` (`81.0 tk`) · `954 ms`** | **AI Agent 首选：最省 Token，字段对齐** |
| **`table`** | `920 B` (`230.0 tk`) · `335 ms` | `410 B` (`102.5 tk`) · `971 ms` | 直接嵌入 Markdown 报告/沟通文档，管道符自动转义 |
| **`compact`** | `1,270 B` (`317.5 tk`) · `330 ms` | `494 B` (`123.5 tk`) · `946 ms` | 单行压缩 JSON，供下游脚本 `jq`/Python 解析 |
| **`json`** | `1,421 B` (`355.2 tk`) · `430 ms` | `645 B` (`161.2 tk`) · `955 ms` | 标准缩进 JSON，比 `tsv` 多耗 **70.4%–99.1%** 字符 |

其余补充验证点全部一次通过：
- **`table` 结构与转义核验**：掘金 5 条文章生成 `7` 行完整 Markdown 表格（表头 + 分隔线 + `5` 条数据行，`4` 列对齐、管道符转义正确），Rust 论坛同样校验通过；
- **真实翻页与过滤**：`page=1` 与 `page=2`（`5` 条）返回结果零重合；传入 `--param kw=sessfork` 命中 `1` 条精简结果（`372.73 ms` / `252 B`），传空值 `--param kw=` 可正确退回全量分页；GitHub Releases 运行 `tsv` 仅 `886.43 ms` / `247 B`（`61.8 tk`）；
- **4 项 Fail-Closed 安全防呆全拦截（`rc=1`）**：

| 非法/越权尝试 | 拦截状态 | 真实终端拦截摘要 |
| :--- | :---: | :--- |
| 配方硬编码 `Authorization: Bearer ...` | `rc=1` 拒存 | `Refusing hardcoded sensitive header 'Authorization' in recipe; use --header-from-cookie or --header-from-ls` |
| URL 域名位埋入 `{host}` 占位符 | `rc=1` 拒存 | `Refusing template placeholders inside recipe URL scheme or authority` |
| 给 `{page:int}` 传入非整数 `--param page=abc` | `rc=1` 拒发 | `Invalid integer value for body parameter 'page': expected integer` |
| 不带 `--allow-write` 直接运行 `POST` 配方 | `rc=1` 拒发 | `Refusing non-read-only HTTP method 'POST' without --allow-write` |

---

## 三、实战 2：`browser_extract_table` + `browser_find` 对战 20.6 万 Token 维基大表

当任务还没有沉淀成 L1 接口、必须从真实网页抓表格或检索局部语义块时，`sessfork L2` 提供了两个专门替上下文“减负”的工具：`browser_extract_table` 与 `browser_find`。我们把它们和 `@playwright/mcp` 整页快照摆到三个真实公开站点同测：

| 真实测试网页 | `@playwright/mcp` 整页快照 | `sessfork` `browser_navigate` (compact) | `browser_extract_table` 抽表 (含 `filterText`) | `browser_find` 精准语义检索 |
| :--- | :---: | :---: | :---: | :---: |
| **Rust 官方论坛话题列表** | `48,594 B` (`12,148.5 tk`) · `6.73 s` | `3,568 B` (`892.0 tk`) · `2.90 s` | 全表 `4,589 B` (`1,147.2 tk`) / 过滤 `Rust` **`2,384 B` (`596.0 tk`, -95.1%)** | `0.47 ms` · `2,556 B` (`639.0 tk`) |
| **Wikipedia 浏览器对比大表** (34 张表) | **`825,403 B` (`206,350.8 tk`)** · `2.35 s` | `32,305 B` (`8,076.2 tk`) · `2.08 s` | `table.wikitable` `2,491 B` (`622.8 tk`) / 过滤 `Chrome` **`613 B` (`153.2 tk`, -99.93%)** | `363.24 ms` · **`2,523 B` (`630.8 tk`, -99.7%)** |
| **Hacker News 首页** (嵌套布局表) | `52,228 B` (`13,057.0 tk`) · `1.31 s` | `7,736 B` (`1,934.0 tk`) · `1.24 s` | `tableIndex=2` `3,068 B` (`767.0 tk`) / 过滤 `points` **`1,605 B` (`401.2 tk`, -96.9%)** | `0.61 ms` · **`1,019 B` (`254.8 tk`, -98.0%)** |

### 实测踩坑复盘：为什么多表页面第 0 张表经常“不是你想要的表”？

在实测 Wikipedia `Comparison_of_web_browsers` 时，我们记录了一个非常真实的体验细节：页面一共包含 **34 张 `<table>`**，如果你不传选择器直接调用 `browser_extract_table`，返回的第 0 张表（`1 of 34`）其实是页面顶部的百科编辑提醒横幅（ambox：`This article has multiple issues...`）。如果这时叠加 `filterText="Chrome"`，工具只会扫描这 1 张横幅并返回空命中。

- **当前立即可用的精准解法**：对类维基站点指定 `selector="table.wikitable"`，直接把 `206` 行核心对比表的前 20 行与完整列头抽取出来（`2,491 B`），叠过滤关键词后仅 **`613 B`（`153.2 tk`）**；而像 Hacker News 这类用老式 `<table>` 嵌套排版的页面，则可通过 `tableIndex=2` 直接命中主榜列表（`3 of 4`，含 `[action ref=t1]` 可点句柄），过滤后仅 **`1,605 B`（`401.2 tk`）**；
- **待改进的易用性提案**：在 `sessfork-mcp` 后续迭代中，当 `browser_extract_table` 未传 `selector` 且命中 `1 of N (N > 1)` 时，建议在回执末尾附带一段紧凑的**其余表格概要索引**（列出 `tableIndex` 与 `caption` / 前 3 列名），让 Agent 无需盲猜就能第二跳精确命中。

---

## 四、实战 3：异步级联表单 11 轮压到 4 轮 + `--guard-destructive` 物理防误删

表单交互是浏览器 Agent 最耗轮次、也最容易误触发事故的环节。我们在本地 `127.0.0.1` 搭了一个隔离的高仿真 SaaS 配置页面，故意放入 QA/运维最常见的几个难点：

- 普通文本输入框 + 必填密码框（`required`）；
- **异步级联下拉框**：选择 `Region` 后延迟 **60 ms** 异步拉取并发放 `Cluster` 二级选项；
- 金丝雀发布开关复选框；
- 正常保存按钮（`Save Config`）与同页的高危删除按钮（`Delete Production`）。

### 1. 常规填报对比：`11` 轮压到 `4` 轮，耗时提速 `5.09×`

| 执行路线 | 调用轮次 | 端到端耗时 | 累计返回载荷 | 密钥保护与级联稳定性 |
| :--- | :---: | :---: | :---: | :--- |
| **`@playwright/mcp@0.0.85` 逐字段流** | `11` 轮 | `1,987.51 ms` | `4,409 B` (`1,102.2 tk`) | 需拆成 `navigate → snapshot → type ×2 → select(Region) → wait → 二次 snapshot → select(Cluster) → click ×2 → wait` |
| **`sessfork L2` 结构化组合拳** | **`4` 轮 (`-63.6%`)** | **`390.68 ms` (`5.09×` 快)** | **`1,663 B` (`415.8 tk`, `-62.3%`)** | `inspect_forms` 一次给出 `value:label` 与约束；`fill_form` 内嵌 `waitAfterMs: 120` 顺滑等待级联选项并填齐 5 字段 |

另外记下两条实际兼容与安全细节：
1. **字段校验与防呆**：`browser_fill_form` 在收到空 `fields: []` 时会提前拦截，避免模型发空操作；正常填入真实字段并提交后，模拟服务端核对 **5 个字段 100% 精确落库**，同时 `inspect_forms`、`fill_form` 回执与 `browser_trace` 飞行黑匣子中密码字段均**零明文回显**；
2. **新版 `@playwright/mcp` 参数变化观察**：`0.0.85` 已将多处交互锚点字段统一为 `target`（若沿用旧习惯传 `ref` 会触发参数校验错误），在对齐全部参数字段后，Playwright 方也完整跑通了 `11` 轮对照，确保耗时与轮次比较客观成立。

### 2. `--guard-destructive`：三路高危操作全部 `pre_gate` 拦截

在涉及生产变更、支付或账号设置的会话里，可以启用 `--guard-destructive`。我们在同一靶场故意让 Agent 连续发起 3 种破坏性动作，实测结果如下：

1. **填完 5 个字段后直接设 `submit: true` 提交** → 在动作发出前被 `pre_gate` 硬拦截（`GUARDED_DESTRUCTIVE`）；
2. **直接调用 `browser_click(#del-btn)` 点击 Delete Production** → 硬拦截（`GUARDED_DESTRUCTIVE`）；
3. **打包成 `browser_batch` 试图绕过单工具检查批量点击提交** → 同样在执行前被硬拦截。

最终统计：**后端高危接口命中次数严格为 `0`**，而浏览器标签页内已填好的 **5 个脏控件状态被完整保留**（提示 `Preserved 5 dirty control(s)`），随时可通过 `browser_handoff` 弹出临时独立窗口交给真人复核后决定是否按下确认键——既不误操作，也不用让用户重填一遍表单。

---

## 五、一页选型速查与本地复现命令

| 你此刻面对的问题 | 首选推荐工具链 | 本次实测预期收益 |
| :--- | :--- | :--- |
| 已有固定后台接口，需低成本高频拉数/翻页 | `sessfork api` `--shape` → `save` → `--format tsv` | 零浏览器、`~209 tk / 0.39 s`、比 `json` 少 `41.3%–49.8%` |
| 遇到多表/密集页面，整页快照动辄十万 Token | `browser_extract_table(selector=...)` / `browser_find` | 34 表维基页由 `206,351 tk` 降至 **`153.2 tk`（`-99.93%`）** |
| 含异步级联下拉、密码框的复杂 SPA 表单 | `browser_inspect_forms` + `browser_fill_form` | `11` 轮压至 **`4` 轮（`5.09×` 快）**，密码零回显 |
| 涉及删除、提交或生产配置的敏感交互 | 启动参数开启 `--guard-destructive` + `browser_handoff` | `0` 误触拦截，保留已填 5 控件交真人确认 |

想在本地复现本次只读抽表与配方探形效果，可直接运行以下只读示例（不修改任何线上数据）：

```bash
# 1. 启动仅暴露 9 个核心 Schema 的极简 MCP 服务（专业工具仍可直接调用）
sessfork-mcp --toolset core --compact --diff --guard-destructive

# 2. L1 零原文探形 + 按字段投影输出 TSV（对比 json 体积差距）
sessfork api get "https://users.rust-lang.org/latest.json" --shape
sessfork api get "https://users.rust-lang.org/latest.json" \
  --root topic_list.topics --pick id,title,posts_count,views \
  --limit 5 --format tsv

# 3. 验证测试集与安全对抗门禁
PYTHONPATH=src python3 -m unittest discover -s tests
python3 scripts/security_verify.py
```

源码与完整文档：[wasabihu/sessfork](https://github.com/wasabihu/sessfork)。
