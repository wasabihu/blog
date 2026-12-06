---
title: "从一条 SAST 假阳性 SQL 告警出发：我们如何对 sessfork 做了全链路白盒安全审计并修掉 6 个真实 P1 缺陷"
description: "一次静态扫描把本地 SQLite 的静态常量拼接标成 SQL 注入。复核确认 100% 误报后，我们顺藤摸瓜对 Rust MCP、Python CLI、Chrome 扩展与 Windows 安装脚本做了一轮全链路白盒审计，挖出 6 个此前 29/29 对抗探测全绿却漏掉的真实 P1 边界问题并完成闭环修复。"
pubDate: 2026-12-06
lang: zh
tags:
  - "Security"
  - "Rust"
  - "MCP"
  - "Browser Automation"
  - "White-Box Audit"
project: "sessfork"
translationSlug: "sessfork-sast-false-positive-to-six-p1-fixes-en"
featured: true
draft: false
crossPosts:
  - label: "GitHub sessfork"
    url: "https://github.com/wasabihu/sessfork"
  - label: "Release v0.4.2"
    url: "https://github.com/wasabihu/sessfork/releases/tag/v0.4.2"
---

起因只是一条很常见的静态安全扫描（SAST）告警：扫描器在 [`chrome.py`](https://github.com/wasabihu/sessfork/blob/main/src/sessfork/chrome.py) 的 SQLite Cookie 读取函数里看到一个带 f-string 的 `SELECT` 语句，直接标成了高危 SQL 注入。

点开源码一看，其实是 **100% 静态常量误报**。代码先将本地 Chrome `Cookies` 数据库以 `O_NOFOLLOW` 拷贝到 `0700` 临时目录里的 `0600` 快照，再通过 `PRAGMA table_info(cookies)` 检查老版本 Chrome 是否缺少 CHIPS 分区列：

```python
top_frame_col = "top_frame_site_key" if "top_frame_site_key" in columns else "''"
cur.execute(
    f"""
    SELECT host_key, name, value, encrypted_value, path,
           expires_utc, is_secure, is_httponly, has_expires, samesite,
           {top_frame_col}
    FROM cookies
    """
)
```

只有 `"top_frame_site_key"` 或 `"''"` 两个编译期字面量能进入查询，没有任何外部输入通道。顺手拆成两条静态 SQL 常量分支就能消掉噪声。

但真正值得警惕的不是这条假阳性本身，而是**如果只是顺手把告警关掉，项目里到底还藏着多少自动化套件没覆盖的真问题**。毕竟 `sessfork` 在此前版本已经自带一套包含 29 项活体黑盒探针的 `scripts/security_verify.py`（此前运行 `29/29 PASS`），以及 67 条 Python 单测和 73 条 Rust 单测。

于是我们决定做一次完整的全仓白盒安全审计，覆盖凭据生命周期、SQLite/LevelDB 解析边界、Rust CDP MCP 隔离、Chrome MV3 扩展与安装脚本，并且用同一套「7 问防误报门控」卡死每一条结论——结果**在全绿测试下面，挖出了 6 个真实成立的 P1 边界缺陷**。

---

## 一、审计方法：为什么「29/29 对抗探测全绿」仍然会有盲区

在把问题一条条拆开之前，先交代这次审计用的准入尺子（避免把理论臆想夸大成漏洞）：

1. **只审真实跨边界违约**：比如同一本地 OS 用户进程能读磁盘文件、或 `browser_evaluate` 主动读取当前已授权页面的非 `HttpOnly` 状态，属于明确写入 `SECURITY.md` 的设计边界，不凑数报漏洞。
2. **每条疑似缺陷过「7 问防误报门控」**：必须说清精确文件与函数、触发前提、真实攻击路径（而非“假设某个函数被单独乱传参”）、是否被上游校验拦截、以及破坏的是哪条安全承诺。
3. **跨全栈 4 个信任面串联核查**：很多人审项目只看主二进制，却漏掉了外围粘合层。我们把整条链路拆成了：
   - **OS 凭据提取与状态落盘层**（Python CLI：`chrome.py`、`crypto.py`、`localstorage.py`、`state.py`）
   - **Browser ↔ Native Host 桥接与本地服务**（Chrome 扩展：`popup.js`、`idor_engine.js` ↔ Rust `native_host.rs`、`api_server.rs`、`handoff.rs`）
   - **CDP 执行与渲染隔离层**（Rust MCP：`browser.rs`、`storage.rs`、`ws_cdp.rs`）
   - **供应链与安装分发层**（`install.sh`、`install.ps1`、`pyproject.toml`、`Cargo.lock`、GitHub Workflows）

一串起来查，那些“单个模块各自看起来很安全、但接在一起就出现裂缝”的问题全浮出了水面。

---

## 二、挖出并修掉的 6 个真实 P1 缺陷

### P1-1：热重载 `localStorage` 的跨站跳转 TOCTOU 与主世界回落风险

在 Rust `sessfork-mcp` 里，做状态热重载（`browser_set_storage_state` 或 `browser_handoff(complete)`）时，`apply_storage_state_to_context` 会先通过 CDP `Page.getFrameTree` 查询当前顶层页面 URL 的 `origin`，然后调用 `build_single_origin_local_storage_sync_script` 把仅属于该 `origin` 的 `localStorage` 键值对序列化进 JS，再执行注入。

这里原本有两个隐藏裂缝叠加在一起：

1. **缺少执行期 `location.origin` 复核**：因为顶层 Tab 在页面导航前后**复用同一个 `frameId`**，如果 Tab 在 `Page.getFrameTree` 和 `Runtime.evaluate` 之间的极短窗口内跳转到了另一个跨站域名（比如被恶意页面重定向到 `https://attacker.example`），原来的脚本没有在 JS 开头复核 `location.origin`，会把前一个站点的敏感 `localStorage` token 直接写入新域名的 `window.localStorage`。
2. **孤立世界失败时静默回落主世界**：`tool_evaluate` 在创建 CDP `Page.createIsolatedWorld` 失败时会严格失败闭环（Fail-Closed）；但热重载复用的辅助函数 `eval_in_isolated_world` 在 `Page.createIsolatedWorld` 失败时，却会静默退回到不带 `contextId` 的主世界 `Runtime.evaluate`，一旦主世界预先挂钩了 `Storage.prototype` / `localStorage.setItem`，就可能截获注入凭据。

**修复方式**：
- 保留原有 `eval_in_isolated_world` 仅用于非敏感页面元数据读取（如 `document.title`、`readyState`），另行新增严格失败闭环的 **`eval_in_isolated_world_strict`**（`rust/sessfork-mcp/src/browser.rs`），专门承接热重载 `localStorage` 注入与 `browser_handoff` 实时 `localStorage` 提取。
- 在 `build_single_origin_local_storage_sync_script`（`rust/sessfork-mcp/src/storage.rs`）生成的 IIFE 最顶部，在执行 `localStorage.clear()` / `setItem` 前硬插入浏览器执行期来源锁：

```javascript
const __expected = "https://app.example.com";
if (!__expected || location.origin.toLowerCase() !== __expected) return;
```

同时在 `normalize_origin` 中统一剥离默认端口 `:80`（`http`）和 `:443`（`https`），防止 `https://app.example.com:443` 与浏览器 `location.origin` 匹配错位。

---

### P1-2：`browser_evaluate` 子帧隔离在执行期未复核 `expectedOrigin` 锁

`sessfork-mcp` 为防止跨源 `<iframe>` 滥用，要求 `browser_evaluate` 访问跨源子帧时必须同时传入 `allowCrossOrigin: true` 和精确的 `expectedOrigin`。

但在代码里，`authorize_frame_evaluate` 校验完 `Page.getFrameTree` 快照里的 `target.origin` 后，随后在孤立世界里包裹的那层运行期防护 `guarded_expr`，原本**只检查了 `window.origin === 'null'`**（拦截沙箱透明源），却没有在 JS 执行瞬间复核 `location.origin.toLowerCase()` 是否依然等于 `expectedOrigin`（或默认同源模式下的 `top_frame.origin`）。

而之前的对抗测试只测了“传入已经消失的旧 `frameId`”，没有覆盖“同 `frameId` 在查树和执行之间完成跨源导航”的窗口。

**修复方式**：抽出 `build_guarded_frame_eval_expression`（`rust/sessfork-mcp/src/browser.rs`），把非透明源检查与 `location.origin.toLowerCase() !== __exp` 合并到执行期最前端；同时在所有子帧及带 `expectedOrigin` 参数的顶帧评估上强制生效，一旦页面在 TOCTOU 窗口换了 Origin 直接在沙箱内抛错阻断。

---

### P1-3：Python `load_storage_state` 损坏文件静默返空，导致增量同步误清空全量状态

对比 Rust 侧和 Python 侧状态读取，发现一个典型的**双端策略不一致**：

- Rust 侧 `native_host.rs` 的 `load_existing_state_strict` 在遇到 `state.json` 损坏或 JSON 解析失败时严格报错拒写（并在 `security_verify.py` 里专门验证了这一点）；
- Python 侧 `state.py` 的 `load_storage_state` 在捕获 `(OSError, json.JSONDecodeError)` 后却静默返回 `{"cookies": [], "origins": []}`。

只要本机 `state.json` 偶然受损或被截断，用户哪怕只是想增量加一个域名或执行单域清理 `sessfork --clear example.com`，`upsert_session_state(replace_all=False)` 与 `clear_state(["example.com"])` 都会把既有状态当成空字典原子覆写，**把其余所有已保存域名的会话静默清空**。

**修复方式**（`src/sessfork/state.py`）：
- 新增 `_read_regular_file_nofollow`：使用 `os.O_RDONLY | os.O_NOFOLLOW` 打开文件并用 `fstat` 校验常规文件与 `16 MiB` 上限；
- 文件不存在时才返回空骨架；一旦文件存在但 UTF-8、JSON 解析或数组结构非法，**一律失败闭环抛出 `BrowserProfileError`（保留原始磁盘文件不动，错误文本只报行列号不回显内容）**；
- 仅在用户显式调用 `clear_state(None)` 全量清空或 `replace_all=True` 覆盖重置时，才允许从损坏状态干净恢复。

---

### P1-4：Chrome 扩展 TTL 自动过期在关闭弹窗后失效（尤其对 `localStorage` JWT）

扩展弹出面板提供了 `15m` / `1h` / `4h` 临时会话过期选项，看似很安全，但审计发现它实际上只在「弹窗开着或下次重新打开弹窗」时才执行 `pruneExpiredDomains()`：

1. 扩展刻意采用了无 `background` / `service_worker` 的最小权限架构；用户在同步后关掉弹窗，`popup.js` 的 `setInterval` 定时器随之销毁，若再不点开扩展图标，磁盘上的状态不会到点自毁；
2. Chrome Cookie 本身在写入 `state.json` 时带了 `expires`，但 Playwright `storageState` 中的 **`origins`（`localStorage` 里的 JWT/SPA Token）在数据结构上没有过期时间字段**；
3. 此前 Rust `native_host.rs` 的 `"sync"` 分支完全忽略了前端传来的 `ttlSecs`，而前端 `pruneExpiredDomains()` 用 `liveDomains.has(dom)` 精确字符串比对 `domainStats`，遇到只存了子域 Cookie 的父域 TTL 还会直接删掉定时器而不触发清理。

**修复方式**（扩展 + Rust `native_host` + Rust `storage.rs` + Python `state.py` 三端联动）：
- `native_host.rs` 的 `"sync"` 接收并校验 `ttlSecs`（上限 7 天 `604800` 秒），不仅钳制所有同步 Cookie 的 `expires`，还在同级目录原子写入 `0600` 权限的 TTL sidecar（`ttl.json` 及热加载目录 `.sessfork-ttl.json`）；
- `storage.rs` 的 `load_storage_state_file` 与 Python `state.py` 的 `load_storage_state` 在每次加载状态时**自动读取 TTL sidecar 并过滤已过期域名的 Cookie 和 `localStorage` origins**——哪怕 Chrome 弹窗再也没打开过，`sessfork-mcp` 也绝不会把已过期的 `localStorage` JWT 注回浏览器；
- `native_host.rs` 在 `"status"` / `"clear"` 时同步把已过期域名从磁盘文件中物理清理掉，前端 `popup.js` 改用 `hostMatchesDomain` 匹配子域并同步宿主回传的权威 `domainTtls`。

---

### P1-5：IDOR 快检报告未脱敏 URL 查询参数及部分新型令牌前缀

Chrome 扩展自带的纯浏览器只读 IDOR 快检功能允许用户捕获当前站点 GET API 快照，并在匿名/第二账号重放后导出自包含 HTML 报告。

审计 `extension/idor_engine.js` 时发现两处漏网点：
- `isCandidateEndpointUrl` 只清掉了 URL `#fragment`，完整保留了 `?query`；
- `scrubSensitiveText` 脱敏函数覆盖了 JWT、`sk_live`/`ghp`/`gho`/`creem`/`sbp_`/`AIza`/`AKIA`/`Bearer` 与邮箱，但**漏掉了常见高敏 query 参数**（如 `?token=`、`?access_token=`、`?api_key=`、`?code=`、`?signature=`、`?x-amz-security-token=`），也漏掉了 `github_pat_`、`ghu_`/`ghs_`/`ghr_`、`sk-proj-`、`sk-ant-`、`ntn_`、`glpat-`、`xoxb-` 等令牌与 URL userinfo（`https://user:pass@`）。

虽然登录和注销类路径已被提前过滤，但如果被测业务某个同源接口正好在 URL 查询串里带了临时 token 或签名，导出可分享的 HTML 报告时就会随 URL 原样写出。

**修复方式**：在 `idor_engine.js` 扩充 `SENSITIVE_QUERY_PARAM_RE` 与新型 Token 前缀规则，同时增加 `redactUrlForDisplay` 在生成快照、渲染弹窗列表（`popup.js`）以及生成 HTML 报告时三处统一脱敏，同时保留普通业务参数（例如 `?org_id=...`）不受影响。

---

### P1-6：Windows 安装脚本的「供应链不对称」

`install.ps1` 对自身仓产出的 `sessfork-mcp-windows-x64.zip` 和 `sessfork-extension.zip` 都老老实实下载 `SHA256SUMS.txt` 做了严格的 SHA-256 哈希比对；可一到安装外部依赖无头引擎（`lexmount/moli`）时，却直接从上游 `releases/latest/download/moli-installer.ps1` 拉取脚本并立即执行：

```powershell
Invoke-WebRequest -Uri "https://github.com/lexmount/moli/releases/latest/download/moli-installer.ps1" -OutFile $MoliInstaller -UseBasicParsing
& powershell -NoProfile -ExecutionPolicy ByPass -File $MoliInstaller
```

**没有版本号固定、没有哈希校验、且用 `-ExecutionPolicy ByPass` 放行执行**，外加 `install.ps1` 顶层默认也会去查 GitHub `releases/latest`。这把前半段辛苦建立的 SHA-256 信任链在最后一步破了防。

**修复方式**（`install.ps1`）：
- 默认版本改为显式固定标签 `$PinnedDefaultVersion = "v0.4.2"`（对齐 `install.sh`；仅当用户显式设 `SESSFORK_VERSION=latest` 时才动态查询）；
- 本机未检测到 `moli.exe` 时，**默认不再自动下载并执行第三方脚本**，改为打印清晰的安装指引；若用户显式通过 `SESSFORK_INSTALL_MOLI=1` 启用自动安装，则要求同时提供 `SESSFORK_MOLI_INSTALLER_SHA256`（64 位十六进制校验和），校验通过后再以 `RemoteSigned` 执行。

---

## 三、顺手一起收口的 5 项 P2 纵深加固

除了 6 个 P1 与 `chrome.py` SQL 静态分支消噪，我们也把审计中查到的几处中低风险解析和资源边界一起加固到位：

1. **LevelDB 解压炸弹与 WAL 边界**（`src/sessfork/localstorage.py`）：给 `snappy_decompress` 加上 `16 MiB` 解压上限并在每次 literal/copy 写入前核对是否突破声明长度；`_iter_wal_records` 增加单批次 `16 MiB` 缓存上限；`_iter_block_entries` 增加 `shared > len(prev_key)` 越界保护；`_parse_localstorage_user_key` 拦截带 `@` userinfo 的畸形 origin。
2. **文件读盘 `O_NOFOLLOW` 与权限/属主核验**（`src/sessfork/crypto.py`、`rust/sessfork-mcp/src/browser.rs`）：`keys.json` 读取改用 `O_NOFOLLOW` + `fstat` 核查属主与 `0600` 权限（遇到 `0644` 等过宽权限直接拒读，避免静默信任被同机低权篡改的缓存密钥，保留 `--purge-keys` 清理通道）；`tool_file_upload` 把自定义 `--profiles-dir` 与动态更新后的 `active_default_storage_state` 加入禁传清单。
3. **消除 `killpg` 的 PID 复用竞争窗口**（`rust/sessfork-mcp/src/api_server.rs`、`handoff.rs`）：`try_wait()` 一旦返回子进程已退出并回收后，标记 `reaped = true`，避免 `cleanup` 再对已归还给操作系统的 `pid` 发 `libc::killpg(pid, SIGKILL)`；同时 `handoff` 结束回流 URL 的 `end_url` 补上公共后缀校验（防止在 `github.io` 等共享后缀结束接力时放宽提取范围）。
4. **IP / `localhost` 点边界匹配对齐**（`chrome.py`、`localstorage.py`、`state.py`）：对齐 Rust `host_matches_domain`，明确阻止把 `evil.127.0.0.1` 或 `evil.localhost` 当作 `127.0.0.1` / `localhost` 的子域匹配。
5. **示例辅助脚本资源句柄泄漏**（`examples/genericagent-sop/sessfork_mcp_client.py`）：在 `__exit__` 显式关闭 `stdin`/`stdout`/`stderr` 管道，消除了测试输出中的 `ResourceWarning`。

---

## 四、实测验证与诚实边界（`Not tested ≠ clean`）

全部修复和新增回归测试落盘后，我们在隔离临时沙箱（零触碰真实用户家目录与浏览器磁盘数据）跑完了整套检验：

- **Python 全量单元测试**（`unittest discover -s tests -v`）：**`69 / 69` 通过**（含损坏 `state.json` 保留、TTL sidecar 过滤、`keys.json` `0644` 拒读、LevelDB Snappy/WAL 畸形上限、IDOR 查询参数脱敏等新回归用例，`ResourceWarning` 清零）。
- **Rust 单元测试与静态检查**（`cargo test --locked --all-targets && cargo clippy --locked --all-targets -- -D warnings`）：**`78 / 78` 通过**，`clippy` **0 告警**。
- **对抗黑盒安全套**（用新编的 Release 版 `sessfork-mcp` + `moli 1.1.29` 在隔离 `HOME` 中运行 `scripts/security_verify.py`）：**`29 / 29 PASS`（`failed=0`）**。
- **Rust MCP 端到端冒烟**（`test_rust_mcp_e2e.py` 指向新 Release 二进制）：**`11 / 11` 通过**。

同样如实写明**本次未覆盖的边界（`Not tested ≠ clean`）**：
- 本轮实跑环境仅限 macOS `arm64`，[install.ps1](https://github.com/wasabihu/sessfork/blob/main/install.ps1) 的真实 Windows PowerShell 安装流程、Win32 Job Object 以及 Linux 桌面环境下的 `secret-tool`/OpenSSL 运行时均未在本轮真机跑通（有待后续 CI 与对应真机补齐）；
- 扩展弹窗界面按钮交互未在真实浏览器加载点击，本次主要通过 Node 沙箱与单元测试校验核心逻辑；
- 剩余低优先级的 P2 边角（如 `ui_server.py` 终端打印带 `?token=` 的启动地址、跨多级私有云后缀的完整 PSL 列表等）留待后续迭代继续收口。

---

## 五、给写本地凭据类 MCP / Agent 工具开发者的 5 条自检清单

如果也在开发和 Cookie、Token、本地数据库或无头浏览器打交道的工具，这几条比“全绿单测”更值钱：

1. **所有“先查状态再执行”的 CDP/浏览器动作都要怀疑 TOCTOU**：只要 `frameId` 或 Tab 在两次调用间能发生导航跳转，就必须把 `location.origin` 校验直接带进执行器内部，不要只信上一步查询返回的树快照。
2. **永远不要用“静默返回空默认值”去吞配置文件的损坏错误**：增量读改写逻辑遇到损坏 JSON 时一旦静默返回 `{}`，下一次保存就会把用户全量数据抹平。读取必须 Fail-Closed，只留显式重置命令做恢复出口。
3. **浏览器扩展的 TTL 如果没有持久化落盘校验，就是“伪 TTL”**：只要运行架构为了省权限没有常驻 `service_worker`，过期裁决就必须由读取/执行凭证的那一端（宿主与加载器）强制执行。
4. **给自研产物做 SHA-256 校验的同时，检查有没有顺手 `curl | sh` 第三方上游**：供应链安全的木桶永远漏在最短的那一块安装命令上。
5. **不要在「先修补再披露」的顺序上心存侥幸**：哪怕漏洞触发需要前置条件，对外公开详细细节也一定要排在补丁版本合并发布之后。
