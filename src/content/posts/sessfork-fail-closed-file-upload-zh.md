---
title: "为什么别给 AI 浏览器 MCP 开全盘文件上传：原生 CDP 零拷贝与 4 道 Fail-Closed 防线"
description: "拆解 AI 浏览器 MCP 文件上传潜藏的 Cookie/JWT 外带与跨任务串单风险，以及我们在纯 Rust MCP（sessfork-mcp）中如何用原生 DOM.setFileInputFiles、默认关闭的 --upload-root、凭证目录硬拦截和空发件箱暂存模式构建零暴露边界。"
pubDate: 2026-12-02
lang: zh
tags:
  - "Rust"
  - "MCP"
  - "Security"
  - "Browser Automation"
project: "sessfork"
translationSlug: "sessfork-fail-closed-file-upload-en"
featured: true
crossPosts:
  - label: "GitHub sessfork"
    url: "https://github.com/wasabihu/sessfork"
  - label: "Commit 7543c1e"
    url: "https://github.com/wasabihu/sessfork/commit/7543c1e9b88fcc6d19d90500bfa2dff54abafba6"
  - label: "X 讨论"
    url: "https://x.com/wasabi1029/status/2128068631007490531"
---

让 AI 浏览器帮你在后台提交表单、上传 PDF 报告、截图或压缩包时，大多数人第一时间想到的是：**“给 MCP 加一个 `file_upload` 工具不就行了吗？”**

但在真把文件上传交给 AI Agent 之前，如果路径边界没锁死，这就是一颗**静默的凭证外带定时炸弹**。

今天我们在开源的 **[`sessfork-mcp`](https://github.com/wasabihu/sessfork/tree/main/rust/sessfork-mcp)**（零 Node.js、零 Tokio 的纯 Rust CDP MCP 服务端，提交 [`7543c1e`](https://github.com/wasabihu/sessfork/commit/7543c1e9b88fcc6d19d90500bfa2dff54abafba6)）中正式补齐了原生 `browser_file_upload`（工具总数增至 19 个）。这篇文章不讲虚的，直接拆解浏览器 MCP 文件上传的 3 类真实攻击面、为什么我们放弃 JS `DataTransfer` 改走原生 CDP `DOM.setFileInputFiles`，以及我们在独立对抗审查中抓出来的 2 个隐蔽边界 Bug。

---

## 一、浏览器 MCP 文件上传的 3 类真实风险

很多浏览器 MCP 的默认配置，其实把两类完全不该互通的东西放在了一起：

1. **登录态目录与工作目录混用（Prompt Injection 直传 Cookie）**
   如果你的浏览器 MCP 把会话状态文件（如 Playwright `storageState` JSON、解密后的 Cookie 与 `localStorage` JWT）和工作输出放在同一个 `--output-dir`，或者直接开启了 `--allow-unrestricted-file-access`（放开全盘路径），那么只要 Agent 打开了一个藏有间接提示词注入的第三方网页，页面就能诱导 Agent 调用上传工具，把你的 `storageState` 文件作为附件直接 POST 到攻击者的表单里。
2. **预上传机制导致的“跨任务串单”**
   哪怕用户手写了白名单，如果直接把整个历史草稿总目录（里面躺着给不同客户、不同平台的未公开 PDF 或截图）放进白名单，一旦表单多选误选、或页面前端在拖入附件的瞬间自动触发预上传（很多 SaaS 工单与提交系统在点击最终 `Submit` 之前就已经把附件传到服务端），机密文件在确认前就已经泄露。
3. **路径存在性与目录结构泄露（Oracle + Context Leak）**
   如果“文件不存在”和“目录外拒绝访问”返回了不同的错误信息，LLM 就能探测任意本机路径是否存在；而如果上传回执把完整绝对路径回显进上下文，本机用户名与内部目录树也会随之进入模型日志。

---

## 二、协议选型：为什么不用 JS `DataTransfer` 凑合？

在给 `sessfork-mcp`（底层同时驱动 `lexmount/moli` 的 `--remote-debugging-pipe` 和本机 Chrome 的 `--cdp-url`）实现上传时，我们首先实测了两条路径：

| 对比维度 | JS `Runtime.callFunctionOn` + `DataTransfer` | 原生 CDP `DOM.setFileInputFiles` |
| :--- | :--- | :--- |
| **内存与传输开销** | 需将文件读入 Rust 再 Base64 编码经 JSON-RPC 塞入 V8 堆，大文件内存翻倍 | **零 Base64 膨胀**，仅在校验后把规范化路径交给浏览器内核直读 |
| **浏览器事件真实性** | 人工 `dispatchEvent(new Event('change'))` 产出的 `e.isTrusted === false` | **原生触发 `e.isTrusted === true`** 的 `input` 与 `change` 事件 |
| **大文件 / 录屏支持** | 受限于 JSON-RPC 单消息体积与 JS `atob` 分配上限 | 支持百兆级乃至更大录屏/归档（受可配置 `--max-upload-mb` 约束） |
| **MIME 识别与清空** | 需手工查扩展名映射 | 内核自动识别 `image/png`、`application/zip` 等 MIME；传 `[]` 即干净清空 |

在对 `moli 1.1.27` 起本地 HTTP 接收端做实测后，确认 `moli` 原生完整支持 `DOM.setFileInputFiles`（同时兼容 `objectId` 与 `backendNodeId`），`FormData` POST 服务端可完整收到原始二进制字节，对非 `<input type="file">` 元素或单文件框强传多文件时会明确返回 `UnableToSetFileInput`——与 Chromium CDP 行为完全一致。

---

## 三、4 道 Fail-Closed 硬边界与边界架构

在具体落地时，我们把所有安全校验放在**启动浏览器进程之前**完成，只要任意一项不满足，直接 Fail-closed 拒绝：

```text
browser_file_upload(ref|selector, paths)
  │
  ├─► 1. 开关门禁：upload_roots 为空？ ──是──► 直接拒绝（默认完全禁用）
  ├─► 2. 解析门禁：非数组 / >20 个 / 空串 / 含 \0？ ──是──► 拒绝
  ├─► 3. 真实路径解析：fs::canonicalize + single metadata()
  │        (非普通文件 / 不存在 / 越界统一返回同一条无差别拒绝文案，防路径探测)
  ├─► 4. 凭证目录硬黑名单（优先级高于白名单）：
  │        命中 .sessfork（Win/macOS 不区分大小写） / --output-dir / --storage-state？ ──是──► 拒绝
  └─► 5. 窄白名单 + 体积上限：
           落在 --upload-root 内且 <= --max-upload-mb（默认 100 MiB，可配 1..10240）
             ──► 剥离 Windows \\?\ 前缀 ──► CDP DOM.setFileInputFiles
             ──► Action Receipt 仅回显纯文件名（如 shot.png, poc.zip）
```

几个关键实现细节（均在 [`storage.rs`](https://github.com/wasabihu/sessfork/blob/main/rust/sessfork-mcp/src/storage.rs) 与 [`browser.rs`](https://github.com/wasabihu/sessfork/blob/main/rust/sessfork-mcp/src/browser.rs)）：

1. **凭证黑名单永远先于白名单判定**：哪怕使用者一时图省事把 `--upload-root` 配得偏宽（甚至误配了父目录），`.sessfork` 目录、`--output-dir` 与 `--storage-state` 也会在白名单匹配之前被无条件拦截。
2. **先权后量，防止大小探测 Oracle**：单文件大小检查（`meta.len() > max_upload_bytes`）**只对已经通过白名单与黑名单校验的文件执行**；对于目录外文件，无论存在与否、大小多少，永远返回完全一致的 `Access denied: upload path is outside allowed --upload-root directories`。
3. **单文件上限可按需配置，默认 `100 MiB`**：新增可重复参数 `--upload-root <PATH>` 与 `--max-upload-mb <MB>`（默认 `100`，合法区间 `1..10240`，即最高支持 10 GiB），同时在 `sessfork-mcp setup` 与 Python [`mcp_setup.py`](https://github.com/wasabihu/sessfork/blob/main/src/sessfork/mcp_setup.py) 中打通参数透传。
4. **回执去路径化**：无论上传成功还是清空（`paths: []`），返回给 LLM 的 `Action Receipt` 只包含 `canon.file_name()` 提取出的纯文件名，绝不把本机目录结构拼进提示词上下文。

---

## 四、独立盲审抓出的 2 个真实 P1 坑

代码写完跑通 48 个 Rust 单测与 51 个 Python 测试后，我们在推代码前又按工程规范做了一次只给 `git diff` 不给作者结论的**独立对抗审查**，直接抓出了 2 个很容易在跨平台和 Python 调用时翻车的 P1 问题：

### 1. Windows `fs::canonicalize` 的 `\\?\` 前缀会击穿 CDP 消费者
在 Windows 上，Rust 标准库 `fs::canonicalize()` 返回的路径默认带有扩展长度前缀 `\\?\C:\...`（或 `\\?\UNC\...`）。此前我们在 Native Messaging 模块里已经踩过这个坑并写了 `strip_windows_verbatim_prefix`——如果把带 `\\?\` 的路径直接喂给 `DOM.setFileInputFiles`，部分 Chromium/CEF 消费者会直接校验失败。最终我们在边界校验全部完成之后、传入 CDP 之前统一复用了 `strip_windows_verbatim_prefix`。

### 2. Python `Sequence` 把单字符串拆成字符，把空串解析成当前目录
在 [`mcp_setup.py`](https://github.com/wasabihu/sessfork/blob/main/src/sessfork/mcp_setup.py) 里，辅助函数 `build_managed_moli_mcp_entry` 的类型标注是 `upload_roots: Optional[Sequence[Path]]`。问题是 Python 里 `str` 和 `bytes` 本身就实现了 `Sequence`！如果调用方误传 `upload_roots="/tmp/docs"`，`for root in upload_roots:` 会按字符迭代并把首字符 `/` 拼成 `--upload-root=/`，直接暴露整个根目录；而传入 `""` 或 `"   "` 时，`Path(root).expanduser().resolve()` 会静默解析成 `Path.cwd()`，意外放行当前工作目录。

修复方式很简单：显式拒绝 `isinstance(upload_roots, (str, bytes, os.PathLike))`，并对每个条目先做 `.strip()` 与 `\x00` 校验，不合法直接抛 `ValueError`（同步补入 Python 负向对照单测，测试总数增至 52 项）。

---

## 五、配套操作模式：平时为空的 `upload-staging/` 发件箱

即便代码层已经做好了目录隔离，**运维习惯才是最后一道防线**。

我们自己在日常使用时，没有把 `--upload-root` 指到存放所有历史文档或草稿的总目录，而是固定指向一个**权限 `0700`、平时完全为空的专用发件箱目录 `upload-staging/`**：

1. 平时 `upload-staging/` 里什么都没有——就算浏览器遇到极端恶意页面，白名单目录里也是空的，爆炸半径为 `0`；
2. 每次需要 Agent 帮某个表单传附件时，由工作流在后台自动执行 **「清空 `upload-staging/` → 仅复制本次这一单需要的文件 → 浏览器上传并核对附件列表 → 立即清空 `upload-staging/`」**；
3. 人工不用每次去改 MCP 配置文件，也不用手动搬文件，同时把“错传成别人/别的项目附件”的概率压到零。

---

## 六、验证与开源地址

这批改动已通过全部本地与跨平台 CI 门禁：
- **Rust（Ubuntu / macOS / Windows）**：`cargo fmt --check`、`cargo clippy --locked --all-targets -- -D warnings` 零告警、`cargo test --locked --no-fail-fast` **48 项全过**；
- **Python 套件**：`PYTHONPATH=src python3 -m unittest discover -s tests` **52 项全过**；
- **真实引擎端到端实测**：驱动编译后的 `sessfork-mcp` + `moli` 完成多文件 PNG + ZIP 二进制 `FormData` 上传、`isTrusted: true` 事件核验、`paths: []` 清空，以及目录外路径 / `.sessfork/state.json` / 非文件元素 / 默认关闭态 4 组负向拦截。

- **开源仓库（MIT）**：[https://github.com/wasabihu/sessfork](https://github.com/wasabihu/sessfork)
- **独立 Rust MCP 文档**：[https://github.com/wasabihu/sessfork/tree/main/rust/sessfork-mcp](https://github.com/wasabihu/sessfork/tree/main/rust/sessfork-mcp)
