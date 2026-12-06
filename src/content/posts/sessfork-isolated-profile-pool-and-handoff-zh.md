---
title: "零依赖构建多身份 AI 浏览器隔离池：Per-Context 代理防漏、42 MiB 进程编排与两阶段无头/有头接管实测"
description: "拆解 sessfork v0.4.1 如何在 1.18 MiB 纯标准库 Rust 二进制中实现命名 Profile Vault、防提示词注入的 Per-Context 代理熔断、单会话均值 42.2 MiB 的 serve-api 本地进程池，以及零凭证回显的 browser_handoff 无头/有头接管闭环。"
pubDate: 2026-12-06
lang: zh
tags:
  - "Rust"
  - "MCP"
  - "Browser Automation"
  - "Security"
  - "Benchmarks"
project: "sessfork"
translationSlug: "sessfork-isolated-profile-pool-and-handoff-en"
featured: true
crossPosts:
  - label: "GitHub sessfork"
    url: "https://github.com/wasabihu/sessfork"
  - label: "Release v0.4.1"
    url: "https://github.com/wasabihu/sessfork/releases/tag/v0.4.1"
---

早期的后台 AI 浏览器自动化，只要解决「把本机 Chrome 登录态无焦点分叉进单一无头环境」就能覆盖大部分日常研发场景。但一旦进入**多账号并行、分区域代理路由、外部 Python/CLI 框架编排**，以及**无头环境下撞上复杂 SSO / 2FA 验证**这三类真实工程现场，单状态架构就会立刻暴露出 4 个硬伤：

1. **单 `state.json` 混灌与提示词注入外泄**：若多个环境共用同一份 Cookie 存储，或允许 MCP 工具直接接收 LLM 传入的任意 `proxyServer` URL，一个藏了间接提示词注入的网页就能诱导 Agent 把带已登录 Cookie 的请求直接路由到攻击者代理节点。
2. **单进程 `FD_SETSIZE=1024` 文件描述符上限**：在早期对无头引擎 `lexmount/moli` 的极限探底压测中（[moli #3803](https://github.com/lexmount/moli/issues/3803)），我们实测单进程并发突破 **60 个 `BrowserContext`** 后，单进程打开的 FD 数量跨越 `1,024`（实测达 `1,063` 个 FD），随后所有新建上下文导航都会触发 `net::ERR_CONNECTION_REFUSED`。
3. **同进程 CDP 端口越权互窥**：即便用 `Target.createBrowserContext` 做到了状态隔离，只要多个外部编排脚本连向同一个浏览器进程的 `/json/list`，任务 A 依然看得到并附着到任务 B 的 Target。
4. **轻量无头引擎在交互验证墙前卡死**：遇到设备绑定登录、扫码 2FA 或首次登录人机校验，纯无头环境无法让用户介入完成操作，一旦重开主 Chrome 又会重新陷入抢焦点与凭证暴露。

在 [`sessfork`](https://github.com/wasabihu/sessfork) [`v0.4.1`](https://github.com/wasabihu/sessfork/releases/tag/v0.4.1) 中，我们没有引入任何新 Rust 第三方 crate（保持零 Tokio、纯 `std` + `serde`/`serde_json` + 平台系统原语，Python 侧继续保持 `0` 外部依赖），在 **`1,233,344` 字节（约 `1.18 MiB`）** 的原生二进制内补齐了三块系统工程能力：**命名 Profile Vault 与 Per-Context 代理防漏（P0-1）**、**纯 Rust 本地进程池 API `serve-api`（P0-2）**，以及**两阶段非阻塞人机接管 `browser_handoff`（P0-3）**。

---

## 一、先测引擎底座：`moli 1.1.29` 与 Chromium 的 Per-Context CDP 探针结果

在写业务代码前，我们先对本机 [`moli`](https://github.com/lexmount/moli) `1.1.29`（通过匿名 Pipe FD 3/4 `--remote-debugging-pipe` 驱动）与本机 Chromium（`--cdp-url`）跑了一轮 CDP 协议正反对照实测：

| CDP 探针项 | 实测现象（`moli 1.1.29` / Chromium） | 架构约束结论 |
| :--- | :--- | :--- |
| `Target.createBrowserContext`<br>（`proxyServer`, `proxyBypassList`） | 返回独立 `browserContextId`，上下文 A 与 B 命中各自本地代理（`PROXY_HIT`），互不干扰 | 单进程内核已具备 Per-Context 代理隔离基础，无需牺牲内存优势 |
| 死代理负向对照<br>（`http`/`socks5` 不可达端口） | 导航直接报 `net::ERR_CONNECTION_REFUSED`，**不静默回退本机直连** | 配合启动前 TCP 探活与可选出口核验，构成双层防 IP 裸奔熔断 |
| 非法协议负向对照<br>（`ftp://127.0.0.1:8080`） | `createBrowserContext` 不立即报错，直到导航才报 `net::ERR_FAILED` | Rust 边界必须先用强类型 `ProxySpec` 拦截非法协议，Fail-closed 拒绝 |
| `Emulation.*Override`<br>（Timezone / Locale / UA / Geo） | 全量返回 `{}`；实测页面 `timeZone` 与 `navigator.language` 同步切换为 `America/New_York\|en-US` | 新隔离上下文 attach Tab 后统一下发覆盖指令，消除时区语言错位 |

---

## 二、P0-1：防提示词注入的 Per-Context 代理与命名 Profile Vault

为了让“多账号切换”既像防漏保险箱一样隔离、又不被 LLM 上下文中的恶意提示词劫持，我们在 [`profile.rs`](https://github.com/wasabihu/sessfork/blob/main/rust/sessfork-mcp/src/profile.rs)、[`proxy.rs`](https://github.com/wasabihu/sessfork/blob/main/rust/sessfork-mcp/src/proxy.rs) 与 [`profiles.py`](https://github.com/wasabihu/sessfork/blob/main/src/sessfork/profiles.py) 中定下了四条硬规则：

1. **严格目录与符号链接隔离（`~/.sessfork/profiles/<name>/`）**
   - 保留原有 `~/.sessfork/state.json` 作为默认根配置（100% 向后兼容）；命名库名强制正则 `^[a-z0-9][a-z0-9_-]{0,47}$` 并显式禁用 `default`、`..` 与隐藏名。
   - Python 与 Rust 都在调用 `canonicalize` 之前先检查目录及 `profile.json` / `state.json` 是否为符号链接，所有写入走 `O_NOFOLLOW` + `0600` 权限 + 原子重命名。
2. **禁止 MCP 工具直接传外部代理 URL（Anti-Proxy-Exfiltration）**
   - `browser_tabs` 等 MCP 工具**硬拦截** `proxyServer`、`proxy`、`proxyBypassList` 任意字符串参数，只允许传入用户预先在本地 `0600` 配置文件里登记好的 `profile` 名称（例如 `us-qa`）。
   - 同时，按 `profile` 创建的隔离上下文**只水合该 Profile 绑定的 `state.json`**，绝不把 `default` 状态里的 GitHub / Gmail Cookie 混灌进外挂代理上下文。
3. **零 `ps aux` 代理密码泄露**
   - 遇到 `http://user:pass@host:port` 带鉴权代理时，强类型 `ProxySpec` 会将账号密码剥离出命令行参数（OS `argv` 与 MCP 回执中永远只呈现脱敏后的 `scheme://host:port`），在 Rust 侧经 CDP `Fetch.enable({ handleAuthRequests: true })` 响应 `Fetch.authRequired` 内存内注入凭证。
4. **两级启动前防漏熔断 + 零默认遥测 + 阅后即焚（`--ephemeral`）**
   - `requireProxy` 默认开启 `true`：创建上下文前先做 `3s` 本地 TCP 连通性探活，仅当用户显式配置 `preflightUrl` 与 `expectedCountry` 时才在代理上下文内发一次核验（默认零外网遥测请求）；一旦代理失活或出口国家不符，立即销毁上下文报错，零业务请求流出。
   - 标记 `--ephemeral` 的 Profile 拒绝把任何 `state.json` 或热加载镜像落盘，会话退出即全部销毁。

```bash
# 创建一个带独立代理、美东时区/语言对齐、仅内存存留的测试身份库
sessfork profile create us-qa \
  --domains example.com \
  --proxy socks5h://127.0.0.1:1080 \
  --timezone America/New_York \
  --locale en-US \
  --ephemeral

# 或者将本机 Chrome 指定 Profile 的特定域名会话分叉进独立工作库（不与 -p 源目录参数冲突）
sessfork github.com --vault work -p "Profile 4"
```

---

## 三、P0-2：突破单进程边界的 `serve-api`（`3.1 MiB` 编排器 × `42.2 MiB`/会话）

面对前面提到的单进程 `FD_SETSIZE=1024` 瓶颈与同端口 CDP 跨任务互窥问题，最干净的解法是**按 Profile 租约拉起独立操作系统子进程**：每个活跃身份独占一台 `moli` 或 `chrome-headless-shell` 子进程，外部工具只能通过租约对应的独立 `cdpWsUrl` 访问自己的 Target，进程退出即触发 Unix `killpg` 或 Windows Win32 Job Object 彻底回收。

在 [`api_server.rs`](https://github.com/wasabihu/sessfork/blob/main/rust/sessfork-mcp/src/api_server.rs) 中，我们直接基于 Rust `std::net::TcpListener` 实现了一个纯标准库 HTTP/1.1 守护进程 `sessfork-mcp serve-api`：

- **回环鉴权与反 DNS 重绑定**：强制仅监听 `127.0.0.1`，启动瞬间用操作系统 CSPRNG（Unix `/dev/urandom`、Windows `SystemFunction036`）生成 256-bit Bearer Token 写入 `0600` `~/.sessfork/api-token`，采用恒定时间比对；请求头校验 `Host`、`Origin`、`Sec-Fetch-Site`，限制请求头 `16 KiB` / 请求体 `64 KiB`。
- **单所有权 `409` 租约与零密文读取端点**：同一个 `profile` 同时只允许被一个活跃会话持有（重复拉起返回 `409 Conflict` 附当前 `activeSessionId`）；刻意**不暴露** `/cookies`、`/state` 等任何原始凭证读取接口。
- **外部 Python / CLI 无痛集成**：配套零依赖标准库客户端 [`api_client.py`](https://github.com/wasabihu/sessfork/blob/main/src/sessfork/api_client.py)，可直接把返回的 `sess.cdp_ws_url` 喂给任意支持标准 CDP 的开源框架（如 Playwright、`browser-use 1.0` 的 `Browser(cdp_url=...)` 或 `agent-browser --cdp`），且无需传递自定义 WebSocket Auth 请求头。

```python
from sessfork.api_client import open_profile_session

# 1. 启动后台池：sessfork-mcp serve-api --port 7331
with open_profile_session(
    "work",
    base_url="http://127.0.0.1:7331",
    engine="moli",  # 需要完整 WebGL/Blink 时可切为 "chrome"
) as sess:
    # 将 sess.cdp_ws_url 传入 Playwright connect_over_cdp
    # 或 browser-use 的 Browser(cdp_url=sess.cdp_ws_url)
    print("CDP WebSocket:", sess.cdp_ws_url, "TZ:", sess.timezone)
# 退出 with 块自动停止子进程，0 孤儿残留
```

在 **macOS 26.6.2 (Apple Silicon `arm64`)** 上使用 `sessfork-mcp 0.4.1` 驱动 `moli 1.1.29` 并行拉起 **8 个独立进程隔离 Profile**（各自绑定不同 `timezone`/`locale` 与 Seed Cookie）的实测基线（完整脚本见 [`docs/benchmarks.md`](https://github.com/wasabihu/sessfork/blob/main/docs/benchmarks.md)）：

| 实测指标（`serve-api --max-sessions 16`，8 路独立 `moli 1.1.29` 进程） | 实测数值 |
| :--- | :--- |
| **`serve-api` 冷启动就绪耗时** | **`8.7 ms`**（生成 `0600` 256-bit Token 并输出结构化 `ready` 信号） |
| **单会话创建耗时（p50 / mean / max）** | **`43.8 ms` / `76.0 ms` / `222.1 ms`**（含拉起进程 + 水合 Cookie + 覆盖时区/语言） |
| **Rust API 守护进程常驻内存（RSS）** | **`3.1 MiB`** |
| **全栈总内存（Daemon + 8 个独立 `moli` 子进程）** | **`340.9 MiB`**（均值 **`42.2 MiB` / 会话**） |
| **跨进程隔离与时区校验** | **`8 / 8 PASS`**（`0` 串号、`0` 跨环境 Cookie 可见） |
| **`SIGTERM` 退出后孤儿进程数** | **`0`** |

---

## 四、P0-3：无头与真机有头的两阶段协同（`browser_handoff`）

轻量无头浏览器虽然内存极低（`--compact --diff` 模式下累计输入 Token 可比常规浏览器 MCP 减少 **`-85.4%`**），但总会遇到必须真人在可视化界面里手动点选登录、扫码 2FA 或设备信任确认的场景。`sessfork` 绝对不做自动绕过人机校验的黑盒逻辑，而是把第 20 个 MCP 工具 [`browser_handoff`](https://github.com/wasabihu/sessfork/blob/main/rust/sessfork-mcp/src/handoff.rs) 设计成一条**非阻塞的两阶段状态接力通道**：

```text
  [Headless Moli / Chromium 上下文]
     │  遭遇登录墙 / 2FA / 需要人工确认
     ▼  browser_handoff(action="start", url=...)
  1. 提取当前无头端目标域 Cookie + 隔离世界 OAuth PKCE/CSRF localStorage
     │  写入 0700 临时 --user-data-dir（绝对不碰用户主 Chrome 目录！）
     ▼  弹出独立桌面 Chrome/Edge/Chromium 窗口（macOS 实测启动 1,374.0 ms）
  2. 用户本人在窗口内手动完成登录/验证（2s 冷却锁，同时至多 1 个活跃接管窗口）
     ▼  browser_handoff(action="complete", persist=true|false)
  3. 仅过滤并回流 {start_host, end_host} ∪ allowDomains 的 Cookie 与隔离世界 localStorage
     │  外域第三方追踪/广告 Cookie 一律丢弃；MCP 回执只返回域名与条数（0 明文回显）
     ▼  销毁临时 0700 目录与有头子进程，无缝在原无头会话继续跑后续步骤
```

在本机桌面 `/Applications/Google Chrome.app`（`--new-window`）的真实 E2E 演练中，有头窗口从触发到展示耗时 **`1,374.0 ms`**，人工完成页面状态更新并调用 `complete` 后，`HttpOnly` Cookie 与 `localStorage` 状态精确回流无头 `moli` 上下文，丢弃外部域名 Cookie，且整套过程中没有任何 Cookie 值、JWT 或局部路径字符串进入 MCP 响应。

---

## 五、发版前审查与跨端 CI 实抓出的 4 个真实边界缺陷

在最终封板发布 `v0.4.1` 之前，结合代码对抗审查、安全验证套件（`scripts/security_verify.py`）与 GitHub Actions 三端矩阵实跑，我们一共拦下了 4 类很容易在线上翻车的真实边界问题（均已合入 [`20fbb38`](https://github.com/wasabihu/sessfork/commit/20fbb38) 与 [`06de95f`](https://github.com/wasabihu/sessfork/commit/06de95f)）：

1. **`profile.json` 加载阶段缺少对 `schemaVersion`、`encryption` 与公共后缀域名的二次校验**：最初仅在 `create` 写入路径做了严格校验，若磁盘 `profile.json` 被外部脚本手工改写为非法 `domains`（如 `co.uk` / `github.io`）或未知 `encryption`，加载阶段可能放行。我们在 Rust `profile.rs` 与 Python `profiles.py` 的读取入口补齐了一致的 Fail-closed 校验与单测。
2. **`ActiveHandoff` / `ManagedApiSession` 析构时重复 `killpg`**：若显式清理流程已经执行过 `wait()` 回收子进程退出码，结构体 `Drop` 时如果再按旧 PID 调一次 `libc::killpg`，在极高并发下存在误伤已复用 PID 的理论风险。为此我们给两者统一增加了幂等状态位 `terminated: bool`。
3. **OAuth PKCE / CSRF `window.localStorage` 在 `handoff start` 阶段缺失**：第一版只同步了 Cookie 到临时桌面浏览器，实测发现部分现代 SPA 会在进入登录页前把 OAuth `state` / PKCE `code_verifier` 先放进无头端 `localStorage`，一旦接管窗口没有继承这部分值，回跳时会报校验失败。我们在 `start` 阶段补上了同源 `localStorage` 读取与注入，并在 `D13.2` 安全测试中加了专门的 `pkce_carried` 断言。
4. **`SessforkApiClient` URL 路径段注入 + Windows MSVC 条件编译告警**：Python 客户端补充了 `_clean_profile_ref` 与 `_clean_session_id` 防止 `../` 与 `?` 注入路由路径；同时 Windows `x86_64-pc-windows-msvc` 在 `cargo clippy --all-targets -- -D warnings` 下抓出了仅 Unix 分支用到的 `std::fs::File` 导入、`mut` 修饰与跨平台测试辅助函数问题，在 `v0.4.1` 彻底清零并通过三端全量发版矩阵。

---

## 六、全量验证基线与适用边界说明

截至 `v0.4.1` 发版，所有核心指标均可通过仓库自带脚本直接本地复现：

- **体积与零依赖**：剥离后 Rust Release 二进制 **`1,233,344` 字节（`~1.18 MiB`）**，Rust `0` 新增第三方 crate，Python `0` 运行依赖（`>=3.9`）。
- **自动化测试与安全门禁**：Rust 单测 **`73 / 73 PASS`**、`clippy -- -D warnings` **`0`** 告警；Python 套件 **`66 / 66 PASS`**；离线对抗安全验证 **`29 / 29 PASS`**（覆盖 `D1..D13`，详见 [`docs/security-report.md`](https://github.com/wasabihu/sessfork/blob/main/docs/security-report.md)）。
- **诚实边界与适用范围**：
  - **渲染兼容度权衡**：轻量零布局引擎 `moli` 在标准 DOM/SPA 自动化上极快，但在重 WebGL、复杂 Canvas 或严格前端反爬门户上与完整 Blink 仍有差距（Lexbench 约 `80.7%` vs Chrome `99.9%`），生产上需要完整渲染保真度时直接切换 `--engine dual` 或 `engine="chrome"` 挂载 `chrome-headless-shell` 即可。
  - **一次性刷新令牌（Single-use Refresh Token Rotation）**：若目标站点强制执行每次刷新即作废旧 Refresh Token，一旦前台 Chrome 与后台无头会话并发刷新同一套 Token，仍可能使另一端失效——遇到这类站点建议直接在独立的命名 Vault 中配合 `browser_handoff` 登录，与日常前台浏览隔离开。

---

## 七、快速试跑与开源地址

```bash
# macOS / Linux 一键安装（含纯 Rust sessfork-mcp + moli 驱动配置）
curl --proto '=https' --tlsv1.2 -fsSL \
  https://raw.githubusercontent.com/wasabihu/sessfork/v0.4.1/install.sh \
  | bash -s -- --with-rust-mcp

# 或仅通过 Homebrew 安装原生 Rust MCP
brew install wasabihu/tap/sessfork-mcp
```

- **GitHub 仓库（MIT）**：[https://github.com/wasabihu/sessfork](https://github.com/wasabihu/sessfork)
- **`v0.4.1` 全平台预编译包与校验清单**：[https://github.com/wasabihu/sessfork/releases/tag/v0.4.1](https://github.com/wasabihu/sessfork/releases/tag/v0.4.1)
