---
title: "9.75 MiB 金库瘦身 67.6% 不掉登录：sessfork Day 3 金库体检、多表目录索引与 API 优先网络视图实测"
description: "对真实 74-Origin 状态金库实盘瘦身（9.75 MiB 压至 3.15 MiB，159 ms 同步镜像且零掉登录），兑现 Day 2 提案给 browser_extract_table 加上 Top 10 多表目录索引（34 表维基页两跳直出 -99.65%），让 browser_network 默认折叠健康 JS Bundle 噪音（-82.5%～-85.6%），并复盘独立审查拦下的 3 项 P1 边界。"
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

在前两篇实战中，[L1/L2/L3 五站点横评](/blog/posts/sessfork-zero-browser-direct-api-l1-l2-l3-benchmark-zh/) 测出了直连与隔离浏览器的 Token 上限，[Day 2 小工具组合拳](/blog/posts/sessfork-tools-playbook-table-form-guard-benchmark-zh/) 用 `--shape`、`extract_table`、`fill_form` 把大表和异步级联表单压降了一个数量级。但长期把浏览器状态金库（`state.json`）与高频浏览工具跑在真实工作流里，很快会撞上三个“用久了才暴露”的工程摩擦：

1. **状态文件越用越胖，最后顶穿 `16 MiB` 上限**：很多人以为是 Cookie 太多，但真实剖析一份覆盖 **74 个 Origin、530 条 Cookie** 的 `9.75 MiB` 生产级金库后会发现——**530 条 Cookie 总共才 `136.6 KiB`（占 `1.4%`）**，真正把文件撑到近 `10 MiB` 的，是现代前端塞进 `LocalStorage` 里的 `53` 个超大静态/配置缓存块（单键 `> 32 KiB`，合计 `6.04 MiB`）；
2. **多表网页的第一跳盲猜体验**：正如我们在 Day 2 踩坑复盘里提出的提案，遇到维基百科 **34 张表** 或 Hacker News 嵌套布局表时，如果只靠无参调用 `browser_extract_table()`，第 0 张表几乎总是横幅或导航壳，Agent 还得猜到底该试哪一个 `tableIndex`；
3. **现代 SPA 的网络抓包噪音**：打开一个页面动辄触发 **50–90 次请求**，其中七成以上是 `200 OK` 的 JS Chunk Bundle。一旦被 `maxEntries=40` 截断，真正要找的 `Fetch` / `XHR` JSON 接口或加载失败的脚本反而容易被淹没。

围绕这三个问题，我们在 Day 3 为 `sessfork` 补齐了三项贴近一线运维与调试的改进，并在**独立代码审查修复 3 个 P1 边界**后，在真实金库与公开站点完成实盘验证：

- **真实 74-Origin 金库安全瘦身（`sessfork --prune`）**：在 `0600` 备份保护下对真实 `9.75 MiB`（`10,225,409 B`，占 `16 MiB` 上限 `60.9%`）`state.json` 实盘落盘瘦身，仅耗时 **`159.37 ms`** 压降至 **`3.15 MiB`（`3,307,842 B`，`19.7%`）**，一次性收回 **`6.60 MiB`（`6,755.4 KiB`，`-67.6%`）**，同时完好保留全部 **`529` 条有效 Cookie** 与 `74` 个 Origin 登录态；
- **`browser_extract_table` 多表目录索引（兑现 Day 2 提案）**：Wikipedia 34 表页面首跳无参调用（`164.77 ms`、`1,392 B` / `348.0 tk`）直接附带按行数降序的 Top 10 目录索引，第 1 行就标出 `207` 行核心对比表（`[tableIndex=4] (207 rows, #mwDw)`），第二跳精准抽表过滤 `Chrome` 仅 **`1,483 B`（`370.8 tk`）**，两跳合计相对 `@playwright/mcp` 整页快照（`206,350.8 tk`）累计省 **`99.65%`**；
- **`browser_network` API 优先视图**：默认折叠健康的 `2xx`/`304` `Script` Bundle，保留 `Document`、`Fetch`/`XHR`、JSON/GraphQL 与报错脚本。在 GitHub 公开仓库页（98 条请求）把抓包清单从 `4,602 B`（`1,150.5 tk`）压到 **`664 B`（`166.0 tk`，`-85.6%`）**；在 55 请求高噪 SPA 靶场压至 **`797 B`（`199.2 tk`，`-82.5%`）** 且对报错 `500` 脚本与全部业务接口保持 **`100%` 召回**。

![sessfork Day 3 实测对比：金库安全瘦身、多表目录与 API 优先网络视图](/blog/images/sessfork-day3-benchmark-zh.svg)

---

## 一、实测环境与隔离口径

本次测量于 **2026-12-11** 在同一台 **macOS Apple Silicon (`arm64`)** 机器完成，核心版本与边界如下：

- **软件版本**：`sessfork 0.7.0`（`sessfork-mcp 0.7.0`，自独立 `git worktree` 编译，`--toolset core --compact --diff` 启动，底层驱动 `moli 1.1.31`）；
- **隔离原则**：
  - 真实金库瘦身仅针对本地个人 `state.json` 做 `0600` 备份与元数据统计，本文所有示例均已做域名脱敏，不暴露任何私人业务站点与键值名；
  - `browser_extract_table` 与 `browser_network` 评测运行于独立临时 `--output-dir`（不加载真实 Cookie/LocalStorage），结束后核查子进程残留为 `0`（`orphan_pids = []`）；
- **Token 估算口径**：延续本系列统一标准，按 `UTF-8 字节数 / 4` 估算文本 Token。

---

## 二、实战 1：金库体检与安全瘦身——为什么 530 条 Cookie 才 `136.6 KiB`，文件却涨到 `9.75 MiB`？

很多人一直误以为 `state.json` 变大是因为“登录的网站太多”。给真实金库跑一次新增的 `sessfork --status` 体积画像，真相立刻水落石出：

```text
State file: ~/.sessfork/state.json (530 cookies, 1551 LocalStorage keys across 74 origin(s))
State size: 9.75 MiB / 16.0 MiB (60.9% used; cookies=136.6 KiB, origins=9.52 MiB)
Warning: State file is 9.75 MiB (60.9% of 16 MiB limit); 53 LocalStorage key(s) > 32 KiB account for 6.04 MiB. Run 'sessfork --prune' to reclaim space.
```

数据非常直观：**`530` 条 Cookie 合计只有 `136.6 KiB`（占总体积 `1.4%`）**，真正吃掉 `9.52 MiB` 的是 `LocalStorage`，其中仅占总键数 `3.4%` 的 **`53` 个超 `32 KiB` 大键就占掉了 `6.04 MiB`**——单是一个高频企业协同门户（Enterprise IM）Origin 就存了 `5,183.5 KiB`（`409` 个键里有 `25` 个超过 `32 KiB`），另外两家云厂商控制台各占 `993.8 KiB` 与 `539.0 KiB`。这些动辄几百 KB 的条目通常是前端静态配置、缓存字典、富文本草稿或埋点队列，根本不是登录凭证，却每次都要随 `state.json` 一起读写和注入浏览器上下文。

### 1. 不掉登录的裁剪策略：`sessfork --prune`

`sessfork --prune` 的默认策略克制且确定：

- 只清理**已过期 Cookie**，以及**单值超过 `--max-ls-kb`（默认 `32 KiB`，支持 `1..4096`）且非鉴权类**的 `LocalStorage` 键（空 Origin 自动连带清理）；
- 完整保留所有未过期 Cookie，以及大小 `<= 32 KiB` 的全部 `LocalStorage` 键（常规 JWT、CSRF Token、Session ID 几乎全在此区间内）；
- 即使某个鉴权键本身非常庞大（`> 32 KiB`），只要命中鉴权键名或内部特征就会自动豁免保护；
- 支持 `--dry-run` 零落盘预演，且预览字节数与真实落盘采用完全相同的紧凑序列化器 `_serialize_state_bytes`，预测误差为 **`0` 字节**。

### 2. 真实 `9.75 MiB` 金库实盘前后对照

| 指标 | 瘦身前 (`--status`) | `--prune --dry-run` 预览 | 正式 `--prune` 落盘后 |
| :--- | :---: | :---: | :---: |
| **磁盘文件字节 (`state.json`)** | `10,225,409 B` (`9.75 MiB`) | 预计 `3,307,842 B` (`3.15 MiB`) | **`3,307,842 B` (`3.15 MiB`)** |
| **16 MiB 上限占用率** | `60.9%`（触发 `size_warning`） | — | **`19.7%`**（告警自动消除） |
| **热重载镜像 (`.sessfork-state.json`)** | `10,225,409 B` (`0600`) | 磁盘零改动 | **`3,307,842 B` (`0600` 同步)** |
| **Cookie 总数 / 占用** | `530` 条 / `136.6 KiB` | 删 `1` 过期 / 留 `529` 条 | **`529` 条 / `136.4 KiB` (`139,658 B`)** |
| **Origin 数 / LS 键数** | `74` 个 / `1,551` 个 (`9.52 MiB`) | 删 `53` 大键 (`6,328,549 B`) | **`74` 个 / `1,498` 个 (`3.02 MiB`)** |
| **端到端耗时** | `summarize_state`: `89.16 ms` | `prune_state(dry_run)`: `81.24 ms` | CLI 全程: **`159.37 ms`** |

整个过程保留了全部文件安全不变量：操作前先拒绝 `state_path` 或父目录为 symlink，进入 `.state.json.lock` 排他 `flock` 后再经 `O_NOFOLLOW` + `S_ISREG` 防 TOCTOU 读取，最后通过 `0600` 临时文件 + `os.replace` 原子覆盖主金库与热重载镜像；且无论是 `--status` 的终端输出还是 `--json`，都**零 Cookie 原值、零 LocalStorage 原值、零任何键名泄漏**。

---

## 三、独立代码审查复盘：合入前抓出的 3 个 P1 边界

在把 Day 3 代码提交到本地仓库前，我们对其做了逐行独立安全与边界审查。正是这次审查，拦下了 3 个真实用户高频使用极易撞上的 P1 问题，并当场做了最小外科修复与回归测试：

1. **死锁反转：金库一旦真的超过 `16 MiB`，`--prune` 自己先读不动**
   - *问题*：`upsert_session_state` 写入时不设 `16 MiB` 截断，但 `load_storage_state` 默认硬编码 `16 MiB` 读取上限。如果某位用户的金库因为全量抓取已经涨到 `17 MiB`，他看到报错想去跑 `sessfork --status` 或 `sessfork --prune` 救火时，两个命令会一起在读取阶段直接抛出 `State file exceeds 16777216 byte limit` 死锁。
   - *修复*：在保留默认调用 `16 MiB` 安全边界的前提下，为 `load_storage_state` 增加可选 `max_bytes` 参数，让 `prune_state` 和 `summarize_state` 开启 **`64 MiB` 有界救援窗口**，既防内存放大 DoS，又能把超限金库顺利救回 `16 MiB` 以下。
2. **保护盲区：键名不含 `token`/`auth` 的企业 OIDC 与状态容器大键会误删**
   - *问题*：不少企业 SSO（`oidc-client-ts` 写入 `oidc.user:https://...`）和 Redux-Persist / Zustand 持久化状态（`persist:root`）会把真实 `id_token`、`accessToken` 或 3 段式 `eyJ...` JWT 塞进 `> 32 KiB` 的 JSON 块里，但外层键名没有任何 `token`/`auth` 字样，原实现会将其当成普通缓存删掉。
   - *修复*：扩充关键词表（补入 `oidc`、`saml`、`apikey`、`api_key`、`api-key`、`pkce`、`code_verifier`、`passkey`），并增加值级高置信度识别 `_looks_like_auth_ls_value`——先做 `Bearer`/`Basic` 前缀与 `"eyJ"`/`"oken"`/`"ecret"` C 层字面量预检，再精确匹配 3 段式 JWT 与带冒号的 `"access_token"`/`"refresh_token"`/`"id_token"`/`"client_secret"` JSON 属性（兼容嵌套转义 `\"`）。实测扫描 **`10 MiB` 非鉴权字符串仅耗时 `5.85 ms`**，同时不会对 `"loginUrl"` 或 `"refresh_token_ttl"` 等常规配置产生误保。
3. **参数透传注入：`profile prune` 转发至 `main()` 缺少 `--` 分隔符**
   - *问题*：子命令 `sessfork profile prune <vault> ...` 解析出 `domains` 后二次拼接转发给 `main(forwarded)`。如果用户传入类似 `-- --clear` 的异常参数，外层解析收进 `domains`，二次转发却没有加 `--`，`main()` 会将其识别为 `--clear` 标志并优先触发清库分支。
   - *修复*：当 `args.domains` 非空时在透传数组前强制插入 `"--"`，让所有域名参数严格落入位置参数并被 `normalize_domain_filter` 拒绝。

---

## 四、实战 2：`browser_extract_table` 多表目录索引——填平 Day 2 留下的盲猜坑

Day 2 实测 Wikipedia `Comparison_of_web_browsers` 时，页面共有 **34 张 `<table>`**，无参调用 `browser_extract_table()` 只拿得到第 0 张百科编辑横幅表（ambox），Agent 只能凭经验加 `selector="table.wikitable"` 或反复试 `tableIndex`。

Day 3 我们在 `table.rs` 的浏览器提取脚本和 Rust 格式化层加了一层克制的多表目录：只要当前页总表数 `> 1`，`browser_extract_table` 就会把其余表格按**行数降序**排列，取前 `10` 张（总输出硬控 `<= 900 B`，每条 `caption` 限 `48` 字符、前 `3` 列名各限 `28` 字符，经 `sanitize_single_line_capped` 转义 `|` 并折叠全部控制符与换行符防 Markdown/提示词多行注入）附在回执末尾：

### 实测 1：Wikipedia 浏览器对比页（34 张表）

- **Turn 1（无参盲调 `browser_extract_table({})`）**：耗时 **`164.77 ms`**，总返回仅 **`1,392 B`（`348.0 tk`）**。除了第 1 张横幅表，末尾紧跟着清晰目录：

```text
### Other Tables on Page (33 more; pass tableIndex=N or selector=...)
- [tableIndex=4] (207 rows, #mwDw) cols: Browser | Developer | Layout engine
- [tableIndex=6] (53 rows, #mwCtA) cols: Browser | Bookmark management | Download management
- [tableIndex=7] (51 rows, #mwDxE) cols: Browser | Tabbed browsing | Pop-up blocking[a]
...
- ... (+23 more smaller table(s))
```

- **Turn 2（按目录直接命中 `tableIndex=4`）**：
  - 取前 20 行（`maxRows=20`）：耗时 **`558.16 ms`**，输出 **`3,361 B`（`840.2 tk`）**；
  - 叠关键词 `filterText="Chrome"`：耗时 **`645.64 ms`**，输出 **`1,483 B`（`370.8 tk`）**。
  - **两跳合计 `348.0 + 370.8 = 718.8 tk`**，对比 Day 2 `@playwright/mcp` 整页快照 **`206,350.8 tk`**，在**零试错盲猜**的前提下仍压降 **`99.65%`**。

### 实测 2：Hacker News 首页（4 层嵌套布局表）

以前面对 `<table>` 套 `<table>` 的老式网站，只能盲猜哪层 `tableIndex` 才是主榜；现在无参首跳 **`17.18 ms`**、**`927 B`（`231.8 tk`）**，末尾直接给出：

```text
### Other Tables on Page (3 more; pass tableIndex=N or selector=...)
- [tableIndex=2] (92 rows) cols: 1. | Pretraining Data Can Play a
- [tableIndex=1] (1 rows) cols: Hacker Newsnew \| past \| co | login
- [tableIndex=3] (1 rows) (no headers)
```

第二跳直传 `tableIndex=2` 即可，不用再来回试 `0 / 1 / 2 / 3`。

---

## 五、实战 3：`browser_network` API 优先视图——折叠 JS Bundle 噪音，绝不漏错

以前调 `browser_network()` 默认会隐藏图片、CSS、字体等静态资源，但依然把几十个 `200 OK` 的 `.js` Chunk 放进 40 条展示窗口里。一旦 SPA 加载了四五十个前端分片，后面真正关心的 `Fetch` / `XHR` 接口或者前面刚加载的接口很容易被挤掉或淹没在清单中。

Day 3 新增 `select_network_entries_for_display` 做三层分流：

1. **默认折叠健康脚本**：把状态码正常（`< 400` 或 pending）、未失败且 MIME 不含 `json`/`graphql` 的 `Script` 请求折叠计入 `script hidden`；
2. **API / 异常绝对优先**：当非脚本条目超出 `maxEntries` 时，优先保留 `Fetch`、`XHR`、`EventSource`、`WebSocket`、`json`/`graphql`、登录墙命中项以及全部 `failed` / `>= 400` 请求（包括**报错的 `Script` 请求**），剩余配额再用最新普通条目按 `seq` 时间线回填；
3. **不撒谎、可回退**：若页面只有健康脚本（无任何文档/API）或用户主动传了 `includeStatic=true` / `filter=...`，自动退回常规展示，绝不隐藏后报空。

我们在**GitHub 公开仓库页**和**本地 `127.0.0.1` 高噪 SPA 靶场（含 46 个脚本 + 1 个 `500` 报错脚本 + 3 个 JSON Fetch + 4 个静态资源，共 55 条请求）**做了直接对照：

| 测试场景 | 含静态 (`includeStatic=true`) | 含脚本非静态（模拟旧默认） | Day 3 API 优先新默认 | 字节/Token 降幅与关键召回 |
| :--- | :---: | :---: | :---: | :--- |
| **GitHub 公开仓库页** (`98` 条请求) | `4,540 B` (`1,135.0 tk`) · `40/98` | `4,602 B` (`1,150.5 tk`) · `40/77` | **`664 B` (`166.0 tk`) · `4/4`** (`0.07 ms`) | **`-85.6%`**，自动折叠 `21` 静态 + `73` 健康 JS |
| **高噪 SPA 靶场** (`55` 条请求) | `4,456 B` (`1,114.0 tk`) · `40/55` | `4,546 B` (`1,136.5 tk`) · `40/51` | **`797 B` (`199.2 tk`) · `5/5`** (`0.05 ms`) | **`-82.5%`**，折叠 `4` 静态 + `46` 健康 JS；`500` 脚本与 `3` 个 API **100% 保留** |

高噪 SPA 靶场下的新默认输出只有 7 行，核心信号一眼看穿：

```text
### Network Requests (showing 5/5 API/doc matched, 55 total captured, 4 static + 46 script hidden)
- [r1] GET 200 Document text/html; charset=utf-8 http://127.0.0.1:65284/spa (2684B)
- [r47] GET 500 Script application/javascript http://127.0.0.1:65284/static/broken-plugin.js [err: net::ERR_ABORTED]
- [r51] GET 200 Fetch application/json; charset=utf-8 http://127.0.0.1:65284/api/v1/projects (79B)
- [r52] GET 200 Fetch application/json; charset=utf-8 http://127.0.0.1:65284/api/v1/quota (76B)
- [r53] GET 200 Fetch application/json; charset=utf-8 http://127.0.0.1:65284/graphql?op=ListRuns (71B)
Tip: call browser_network(requestId="rN") to inspect a JSON response's 2KB-budgeted structural shape (zero raw secret values); pass includeStatic=true or filter="script" to inspect hidden JS bundles.
```

---

## 六、常用速查与本地复现命令

| 你想解决的问题 | 推荐命令 / 调用 | 说明 |
| :--- | :--- | :--- |
| 排查 `state.json` 占用与大 Origin 分布 | `sessfork --status` | 零原值/零键名输出；超过 `8 MiB` 自动给 `--prune` 提示 |
| 零修改预览瘦身收益（主库或指定 Vault） | `sessfork --prune --dry-run` / `sessfork profile prune <name> --dry-run` | 字节估算与正式落盘完全一致，支持 `--max-ls-kb` 与指定域名 |
| 正式瘦身并同步热重载镜像 | `sessfork --prune` | `0600` 原子替换主库与 `.sessfork-state.json`，保留鉴权键 |
| 多表页面两跳定位大表 | 先 `browser_extract_table()` 再按目录传 `tableIndex=N` | 首跳返回前 10 大表目录，第二跳精准抽取并可叠 `filterText` |
| 从海量前端分片里揪出 API 与报错脚本 | `browser_network()`（需看 JS 时传 `filter="script"` 或 `includeStatic=true`） | 默认折叠 `2xx`/`304` JS，100% 保留接口与 `4xx`/`5xx`/失败请求 |

完整验证基线在隔离环境实测全绿（Rust `166 passed, 0 failed, 1 ignored`、Python `114 tests OK`、Live E2E `14 tests OK`、对抗安全套件 `47/47 PASS`、`diffvet` 0 error / 0 warning）：

```bash
# 1. 体检与只读预览本地金库瘦身空间（零磁盘改动）
sessfork --status
sessfork --prune --dry-run

# 2. 确认无误后正式瘦身（支持按 --max-ls-kb 调整阈值，默认 32 KiB）
sessfork --prune

# 3. 验证全量测试与安全门禁
cd rust/sessfork-mcp && cargo test --no-fail-fast
cd ../.. && PYTHONPATH=src python3 -m unittest discover -s tests
python3 scripts/security_verify.py
```

源码与完整文档：[wasabihu/sessfork](https://github.com/wasabihu/sessfork)。
