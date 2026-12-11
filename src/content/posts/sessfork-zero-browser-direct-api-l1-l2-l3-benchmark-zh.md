---
title: "别再让 AI 截图点后台了：sessfork L1/L2/L3 三层架构实测，5 站实操把 Token 砍掉 98.6%、提速 4.41×"
description: "用浏览器抓一次包就够了，后续查询何必次次拉起无头浏览器和截图？本文基于 GitHub、Rust 论坛、DEV.to、掘金 POST 分页与 Creem 五大真实后台，四维同场实测 @playwright/mcp、sessfork L2（纯 Rust + Moli）与 L1（零浏览器直接 HTTP CLI），并公开我们在代码审查中撤回一个“看似省半内存实则慢 5 倍”的字节扫描器的真实复盘。"
pubDate: 2026-12-10
lang: zh
tags:
  - "sessfork"
  - "AI Agents"
  - "MCP"
  - "CLI"
  - "Performance"
  - "Security"
project: "sessfork"
featured: true
draft: false
crossPosts:
  - label: "GitHub sessfork"
    url: "https://github.com/wasabihu/sessfork"
---

让 AI Agent 控制无头浏览器去操作日常网站，用过一周的人都有同感：**每次点按钮、查后台数据都要整页 DOM 快照甚至全屏截图发给多模态模型，一轮消耗上万 Token，动辄卡上十几秒，还动不动撞上 SPA 空白水合壳或风控验证码。**

问题的本质不在于“无头浏览器不够快”，而在于**90% 的高频只读查数根本不该动用渲染引擎和像素截图**：网页背后绝大多数走的是结构干净的 HTTP JSON 接口。只要第一次用浏览器把鉴权方式和接口结构摸清，后续就应该彻底脱离浏览器，直接用本机已分叉的合法会话跑纯 HTTP CLI，只把精简后的几列字段喂回给模型。

在 [`sessfork`](https://github.com/wasabihu/sessfork) 的 `L1 -> L2 -> L3` 分层工作流里，我们在同机同时间窗口下，拿 **5 个真实高频后台场景 + 2 个安全/风控边界对照**，对 `@playwright/mcp`、`sessfork L2`（纯 Rust `sessfork-mcp` + `moli`）和 `sessfork L1`（`sessfork api` 零浏览器直调）做了四维同场实测：

- **5 场景累计文本输出 Token**：`28,059 tk`（`@playwright/mcp`）→ `4,947 tk`（`sessfork L2`，**-82.4%**）→ **`392 tk`**（`sessfork L1`，**-98.6%**；若把 Playwright 截图的 `~6,144` 视觉 Token 算上，降幅达 **98.9%**）
- **5 场景累计端到端耗时**：`25.55 s`（`@playwright/mcp`）→ `26.10 s`（`sessfork L2`，其中单 Creem 页面偶发网抖占 `9.97 s`）→ **`5.80 s`**（`sessfork L1`，整体提速 **4.41×**；国内站点掘金 `POST` 分页仅 **`352.6 ms`**）
- **峰值进程内存 RSS**：`1,202.8 MiB`（6 进程）→ `449.9 MiB`（2 进程，**-62.6%**）→ **`117.4 MiB`**（一次性短命 Python 进程，0 常驻浏览器进程，降 **90.2%**）
- **开局 MCP Schema 税**：`7,632 tk`（42 工具）→ `1,179 tk`（`--toolset core` 9 核心工具，**-84.5%**）→ **`0 tk`**（L1 CLI 免加载 MCP 描述）

![sessfork L1 / L2 vs @playwright/mcp 五站点四维同场实测](/blog/images/sessfork-l1-l2-l3-benchmark-zh.svg)

---

## 一、五站点四维同场实测总表（macOS Apple Silicon）

先说口径：为确保真实与公平，本次测试在 `macOS arm64` 本机使用一份真实 Chrome 分叉状态副本（`9.75 MiB`，含 530 个 Cookie 与 74 个 Origin，在隔离临时目录只读加载，绝不触碰前台日常 Chrome），所有文本 Token 统一按 `UTF-8 字节数 / 4` 估算。另注意 `sessfork L2` 的 `browser_navigate` 本身已直接内嵌紧凑页面快照，因此除掘金需要等 3 秒 SPA 水合后再取一次 `browser_snapshot` 外，其余 4 站均以单次导航返回字节计入，避免重复计数。

| 实测场景 | `@playwright/mcp` (耗时 / 文本 tk / 内存) | `sessfork L2` Moli `--toolset core` (耗时 / 文本 tk / 内存) | `sessfork L1` `sessfork api` (中位数耗时 / tk / 峰值 RSS) | L1 对比 Playwright |
| :--- | :---: | :---: | :---: | :--- |
| **GitHub 仓库动态** | `7,413 ms` / `10,379 tk` / `918 MiB` *(+1,229 截图 tk)* | `5,116 ms` / `3,103 tk` / `262 MiB` | **`1,003 ms` / `48.5 tk` / `117.4 MiB`** | **快 7.39× · Token -99.5%** |
| **Rust 论坛最新帖** (Discourse) | `6,899 ms` / `12,549 tk` / `928 MiB` | `3,060 ms` / `912 tk` / `377 MiB` | **`1,089 ms` / `111.5 tk` / `117.2 MiB`** | **快 6.34× · Token -99.1%** |
| **DEV.to 阅读列表** (登录态) | `3,996 ms` / `1,316 tk` / `1,072 MiB` | `3,873 ms` / `153 tk` / `389 MiB` | **`1,061 ms` / `3.2 tk` / `117.0 MiB`** | **快 3.77× · Token -99.8%** |
| **掘金创作者文章** (`POST` 查询) | `3,220 ms` / `3,693 tk` / `1,203 MiB` *(3s 水合; +1,229 截图 tk)* | `4,078 ms` / `726 tk` / `446 MiB` | **`353 ms` / `208.5 tk` / `116.9 MiB`** | **快 9.13× · Token -94.4%** |
| **Creem 独立开发者商店** | `4,018 ms` / `123 tk` / `1,121 MiB` *(无头重定向空白页)* | `9,972 ms` / `53 tk` / `450 MiB` | **`2,291 ms` / `20.2 tk` / `117.0 MiB`** *(直调拿到真实门店表)* | **快 1.75× · 唯一拿回实数** |
| **5 场景合计 / 峰值** | **`25.55 s` / `28,059 tk` / `1,202.8 MiB`** | **`26.10 s` / `4,947 tk` / `449.9 MiB`** | **`5.80 s` / `391.9 tk` / `117.4 MiB`** | **快 4.41× · Token -98.6% · 内存 -90.2%** |

*注：GitHub 与掘金页面另实测了 `@playwright/mcp` 的 `browser_take_screenshot`，实测 PNG 为 `1280×720`（`204,034 B` 与 `172,664 B`），按常用 VLM 分块公式 `(1280 × 720) / 750` 折算单张另约 `1,228.8` 图像 Token。另外，Creem 后台在无头浏览下仅返回 175–211 B 的空白跳转壳，而 `sessfork L1` 凭借金库里的 12 个 Cookie 直连 `/api/store` 成功取回了门店结构化数据。*

---

## 二、`sessfork` 三级路由心法：L1 → L2 → L3

把复杂度收进工具分层，而不是让模型盲猜：

1. **L1 · 零浏览器直调（`sessfork api`）**：每周重复 ≥3 次的只读查数、统计导出、分页拉取（支持 `GET`/`HEAD` 与带安全参数的 `POST` 查询），不拉起任何浏览器进程，通过域名匹配的 Vault Cookie / LocalStorage 注入鉴权，只返回精简的 `tsv`/`table`/`compact` 结果，原始凭据全程**不进 LLM 上下文**。
2. **L2 · 极速无头 Rust + Moli（`sessfork-mcp --toolset core --compact`）**：首次探索未知后台、页面强依赖前端 JS 执行或需级联表单交互时，由 `2.25 MiB` 纯 Rust MCP 驱动无头 Moli 渲染，再用 `browser_network` 一次抓出脱敏后的接口线索，为升级到 L1 铺路。
3. **L3 · 真 Chrome / 指纹隔离 / 人工接管（`browser_handoff`）**：遇到 Cloudflare/WAF（L1 自动 `exit 3`）、WebGL/Canvas 强校验或 2FA/人工验证时自动升级；遇到需要真人确认的步骤，弹出一扇带入已填脏表单的独立临时桌面窗，人工完成后仅回流同源登录态，**严守绝不自动点提交或绕过验证码**。

---

## 三、端到端实战闭环：从抓包到参数化 CLI 配方

以本次实测里的**掘金创作者后台分页查询**为例，完整走一遍“浏览器摸路 → 零原文探形 → CLI 配方沉淀”的三步流：

### 第一步：用 L2 `browser_network` 摸清请求与鉴权来源

在 L2 无头会话打开创作者中心后，调用 `browser_network(filter="json")` 过滤掉静态资源，挑出业务接口 `[r107]` 再查详情（`browser_network(requestId="r107")`）。`sessfork-mcp` 会在脱敏的前提下自动吐出鉴权头名称、匹配到的金库键名，以及一条可直接复制运行的 **`CLI Replay Hint`**：

```text
- Method: POST
- URL: https://api.juejin.cn/content_api/v1/article/list_by_user?aid=2608&uuid=<UUID>&spider=0
- Request Auth Headers (names only): cookie, x-secsdk-csrf-token
- Vault Candidate Keys (names only, zero values): cookies=[..., csrf_session_id, sessionid, ...]
- CLI Replay Hint: sessfork api request -X POST --allow-write 'https://api.juejin.cn/content_api/v1/article/list_by_user?...' --json-body '{}' --header-from-cookie 'x-secsdk-csrf-token=csrf_session_id' --root data --pick article_info.title,article_info.status,article_info.digg_count,article_info.view_count,article_info.ctime --format tsv
```

注意三个工程细节：
- **Zero-Secret Echo**：不管是 `cookie` 还是 `x-secsdk-csrf-token`，终端与工具输出里**只出现键名**，真实值在发送 HTTP 请求那一刻于进程内存里注入。
- **Shell 防注入引用**：Hint 里的 URL 和参数全部经过严格 POSIX 单引号转义，即便服务端 URL 混入 `$(...)` 反引号恶意载荷，粘贴到终端也不会触发命令注入。
- **非只读接口保护**：`browser_network` 对任意 `POST` 默认保守，仅对经过白名单特征（如 `list_*`/`search`/`query`）识别的只读查询接口生成 Hint，对 `delete`/`pay`/`transfer` 等写操作路径强制静默。

### 第二步：用 `--shape` 零原文探形，不把脏字段灌给 AI

如果直接盲打一个陌生的 JSON 接口，返回 40 KB 文本和文章正文会瞬间撑爆上下文。加上 `--shape`，`sessfork api` 只吐出 JSON 类型树和自动推导的投影建议，**所有字符串原文全部抹除**：

```bash
sessfork api get "https://www.creem.io/api/store" --shape --meta
```

```text
- Method: GET
- URL: https://www.creem.io/api/store
- Status: 200
- Elapsed: 1893.81 ms (cookies=12, body=235 B)
- Suggested Projection: --root stores --pick id,name,slug,type,country --format tsv

### JSON Shape (235B body, zero raw values, budget <= 2048B)
$: object
$.stores: array(1)
$.stores[0].country: string
$.stores[0].id: string
$.stores[0].name: string
$.stores[0].type: string
...
```

### 第三步：固化成 `0600` 类型化配方，后续 0.35 秒直出 TSV

把上面确认好投影字段的查询存成配方（写入 `0600` 权限的 `api-recipes.json`，禁止硬编码任何密钥头或 `{param}` 劫持 URL 域名；`POST` 请求体还支持 `{page:int}` / `{active:bool}` / `{kw}` 类型化 AST 占位符，免疫 JSON 注入）：

```bash
# 保存参数化分页查询配方
sessfork api save juejin.articles \
  "https://api.juejin.cn/content_api/v1/article/list_by_user" \
  -X POST --allow-write \
  --json-body '{"keyword":"{kw}","page_no":"{page:int}","page_size":5}' \
  --root data \
  --pick article_info.article_id,article_info.title,article_info.view_count,article_info.digg_count \
  --format tsv

# 以后 Agent 或脚本只需一句直调（写/POST 配方仍要求显式 --allow-write）
sessfork api run juejin.articles --allow-write --param kw= --param page=1
```

一次执行耗时 **`352.57 ms`**，输出直接是整齐的 6 行 TSV（`834 B / 208.5 tokens`），连浏览器进程的影子都没有。

---

## 四、实测与代码审查挖出的 4 个真实工程复盘

做横评最忌讳“跑一次脚本贴数字完事”。我们在 5 站实测与随后的独立代码审查中，重点盯防性能、安全与易用性，现场留下这 4 条真实复盘：

### 复盘 1：为什么我亲手撤回了一个把内存砍半的“优化”？
裸 Python 进程启动只要 `14.5 MiB` RSS，可跑一趟 `sessfork api` 却用掉了 `117 MiB` 内存。排查发现本机真实 `~/.sessfork/state.json` 足有 **`9.75 MiB`**（530 Cookie + 74 Origin），其中全部 Cookie 只占 `148 KB`，其余 **`9.6 MiB`** 全是无关网页的 `localStorage` 大对象（仅企业微信单站就占 **`5.94 MiB`**）。

最初我写了一个 190 行的字节扫描器跳过无关 Origin，确实把 L1 峰值 RSS 压到了 **`57.3 MiB`**。但代码审查后在同一份 `9.75 MiB` 金库上做 5 轮耗时中位数对比，数字立刻浇了一盆冷水：

| 解析方式 | 5 轮中位数耗时 | 副作用 |
| :--- | :---: | :--- |
| 原版 `load_storage_state`（C 级 `json.loads`） | **`23.1 ms`** | 完整校验全文件 JSON/UTF-8，损坏即拒绝 |
| 手写字节扫描器（不读 `localStorage`） | `50.8 ms`（**慢 2.2×**） | 跳过区如果损坏不再报错 |
| 手写字节扫描器（需读 `localStorage`） | `115.9 ms`（**慢 5.0×**） | 域名子串匹配仍命中企业微信/阿里云大块 |

对一个一次性运行的 CLI 而言，用 `2.2×–5×` 的延迟和 190 行复杂扫描代码去给 `117 MiB` 减半完全是伪优化——真正的根因在于金库里混入了 `5.94 MiB` 的无关大 `localStorage`。我们在提交 [`465513f`](https://github.com/wasabihu/sessfork) 中**果断撤回扫描器、恢复 `23.1 ms` 标准全量加载与 Fail-Closed 校验**，把“按域名裁剪或拆分大金库”留给后续的分叉写入端从根源解决。

### 复盘 2：偶发 TLS `UNEXPECTED_EOF` 与只读瞬时断连重试
在初轮请求 `https://www.creem.io/api/store` 时遇到过一次 `[SSL: UNEXPECTED_EOF_WHILE_READING]`，后续独立测试 `curl` 与裸 socket 均正常返回 `HTTP 200`，属于偶发代理/CDN 瞬时断链。
我们在 `_create_ssl_context()` 启用了 OpenSSL 3 的 `ssl.OP_IGNORE_UNEXPECTED_EOF`（同时在安全报告诚实写明：对既无 `Content-Length` 又非 `chunked` 的响应，该开关会让 TLS 层无法区分正常 EOF 与截断，交由下游 JSON 解析把关），并在 `execute_direct_request()` 中**严格仅限幂等 `GET`/`HEAD`** 在瞬时断连时自动重试 1 次（单测锁死 `POST` 绝不重试），同时区分 TLS 与纯 HTTP 的断连提示文案。改完后多轮复测 `www.creem.io/api/store` 均稳定 `HTTP 200` 拿到门店表。

### 复盘 3：`creem.io -> www.creem.io` 跨主机跳转不能一刀切报“登录过期”
跨主机重定向绝不能转发 Cookie，但早期版本把所有跨主机 `302/308` 都报错为 `auth_redirect_blocked`，并建议 Agent 去跑 `sessfork creem.io` 刷登录态。实测请求裸域 `https://creem.io/api/store` 时就撞上了跳转到 `www.creem.io`：我们在保持 **零凭据转发拦截（退出码 `2`）** 的前提下，把非登录跳转单独区分成 `cross_host_redirect_blocked`，直接提示 Agent 改向 `www.creem.io` 重试，避免误刷登录态绕圈。

### 复盘 4：SPA“伪快”白屏陷阱与 `allow_private` 安全边界
1. **SPA 白屏陷阱**：首次不加等待直接用 `@playwright/mcp` 打开掘金创作者后台时，框架只花 **`169–259 ms`** 就返回了仅 `406 B` 文本 / `4,257 B` 白屏 PNG——如果粗心拿它去写基准对比，就会得出“无头浏览器比直连 API 更省 Token”的荒谬结论（实际上一个字都没拿到）。加上 3 秒水合等待还原真实页面后，Playwright 的真实快照是 `14,365 B`（`3,693 tk`），L1 接口依然比它快 **`9.13×`**、省 **`94.4%`** Token。
2. **配方安全收敛**：确保 `--allow-private`（允许回环/私网，专供本地调试）**只限当次运行时生效、绝不落盘进 `api-recipes.json`**，即便手工篡改旧配方文件填入 `"allow_private": true` 也会在运行时被强制忽略拦截。

---

## 五、Fail-Closed 安全架构与诚实边界

把 Cookie 和 LocalStorage 直接用于 CLI 直调，安全红线必须比普通脚手架更硬（全部已纳入 `scripts/security_verify.py` `D1..D16` 共 **47 项对抗验证全绿**）：

- **DNS-Pinned SSRF 防护与 TUN Fake-IP 诚实边界**：先校验 URL 方案/域名并锁定解析出的 IP 直连（保留 `Host` 头与 TLS SNI，且对 IPv6 字面地址自动加 `[...]`），默认拦截回环、RFC1918 私网及云元数据地址。在 macOS 开启 Clash TUN 模式下，公网域名会解析出 `198.18.0.0/15` Fake-IP：我们只对**多级公开 FQDN** 窄放行该网段，对字面 IP `198.18.x.x`、单标签本地域名或 `.internal` 依然硬拦截；前置威胁模型也明确写入安全报告——其依赖本机 TUN 规则本身未把公网域名劫持至敏感内网。
- **CRLF 凭据零泄密**：如果金库字段被污染混入 `\r\n`，预检拦截并在捕获底层 `http.client` `ValueError` 时彻底脱敏，绝不在报错日志中回显真实 Cookie/Token。
- **不硬碰 WAF（诚实退出码 `3`）**：本次测试对开启 Cloudflare 防护的 `https://linux.do/latest.json` 做直接对照，`sessfork api` 在 `994 ms` 干净识别 challenge 并以退出码 `3`（`waf_or_tls_challenge`）停止，引导上移到 L2/L3 真实浏览器及 `browser_handoff` 人工窗口，**不做任何绕过或对抗验证码尝试**。
- **待改进的易用性观察**：在 DEV.to 等站点实测时发现，页面默认前 40 条网络日志仍会混入大量 `Script` 请求，目前需要习惯性传递 `browser_network(filter="json")` 来直达目标；后续计划在 `sessfork-mcp` 增加默认静音脚本或优先排序 `Fetch/XHR` 的能力，让 AI 不带 `filter` 也能第一眼看见业务接口。

---

## 本地复现命令（零改动前提）

安装或更新 `sessfork` 后，只需用一条只读探形与分页查询命令即可亲手体验 L1 提速效果（请替换为你已登录的分叉域名与接口）：

```bash
# 1. 先做零原文结构探形（确认 --root 与 --pick）
sessfork api get "https://users.rust-lang.org/latest.json" --shape

# 2. 按推荐字段精简输出为 TSV（仅几百字节进入终端/上下文）
sessfork api get "https://users.rust-lang.org/latest.json" \
  --root topic_list.topics \
  --pick id,title,posts_count,views \
  --limit 5 --format tsv

# 3. 验证核心单元测试与 47 项对抗安全门禁
PYTHONPATH=src python3 -m unittest discover -s tests
python3 scripts/security_verify.py
```

源码与完整文档仓库：[wasabihu/sessfork](https://github.com/wasabihu/sessfork)。
