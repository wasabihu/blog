---
title: "当无头浏览器烧满 6 核 CPU：从 567% V8 GC 死循环到零 Tokio Rust MCP 空闲回收"
description: "一次 Mac 突发 567% CPU 发热排障实录：通过 /usr/bin/sample 抓栈与 stripped 二进制反汇编定位 V8 老生代并发 GC 死循环，拆解上游 moli v1.1.27 内存压力升级机制与我方 sessfork-mcp 缺失空闲回收的双向碰撞，以及用 sync_channel + recv_timeout 实现零唤醒自动回收与断管自愈的工程细节。"
pubDate: 2026-12-03
lang: zh
tags:
  - "Rust"
  - "MCP"
  - "V8"
  - "Performance"
  - "Browser Automation"
project: "sessfork"
translationSlug: "sessfork-moli-567-cpu-gc-spin-and-mcp-idle-reaper-en"
featured: true
crossPosts:
  - label: "GitHub sessfork"
    url: "https://github.com/wasabihu/sessfork"
  - label: "Commit d6882a4"
    url: "https://github.com/wasabihu/sessfork/commit/d6882a46f53865b18773b613eb46b47676b57d79"
  - label: "X 讨论"
    url: "https://x.com/wasabi1029/status/2128411331510632495"
  - label: "lexmount/moli PR #3891"
    url: "https://github.com/lexmount/moli/pull/3891"
---

下午工作时，10 核 Apple Silicon Mac 突然烫得像暖手宝，系统 1 分钟平均负载飙到 `27.80`。打开活动监视器一看，一个由 MCP 拉起的无头浏览器进程 `moli`（`v1.1.27`）独自占掉了 `214.5% ~ 566.9% CPU`，短短 2 小时 24 分钟就烧掉了 **11 小时 12 分钟**的 CPU 时间，常驻内存 `1.31 GB`（峰值 `1.4 GB`）。

最初以为只是某个网页里的前端定时器死循环，但顺着线程栈与反汇编一路往下挖，却挖出了一起极典型的**「上游引擎 V8 GC 死循环 + 长生命周期 MCP 托管漏桶」双向碰撞事故**。这篇文章记录完整的取证链路、双侧根因拆解，以及我们在纯 Rust、零 Tokio 的 [`sessfork-mcp`](https://github.com/wasabihu/sessfork/tree/main/rust/sessfork-mcp)（提交 [`d6882a4`](https://github.com/wasabihu/sessfork/commit/d6882a46f53865b18773b613eb46b47676b57d79)）中落地的空闲自动回收与断管自愈方案。

---

## 一、现场取证：对 Stripped 二进制做反汇编定位

第一步先看 `ps -M` 线程账本，发现 CPU 并不是某一个主线程跑死循环，而是 **9 个线程同时满载**：

- 1 条 V8 主 Isolate 线程占 `88.8%`（累计 `95m` CPU 时间）；
- 8 条工作线程各占 `45% ~ 78%`（每条累计 `~72m` CPU 时间）。

接着用 macOS 自带的 `/usr/bin/sample` 对该进程采样 1 秒，虽然本机安装的 `moli` 是剥离了符号表的 Release 二进制，但工作线程名清晰暴露了线索——`V8 DefaultWorkerThreadsTaskRunner WorkerThread`。所有 8 条并发线程全部卡在两个未导出符号的热点函数里（减去 ASLR slide 后对应 `0x1023fc244` 与 `0x102504f20`）。

既然拿不到调试符号，就直接对机器码下手：写一段小脚本扫描这两个热点函数邻近的 ARM64 `ADRP + ADD` 指令序列，把它们引用的 `__TEXT` 只读 C 字符串还原出来，真相瞬间水落石出：

- `0x1023fc244` 邻近片区高频引用：`ConcurrentMarkerMajorBgThread`、`!IsFreeSpaceOrFillerMap(map)`、`Worklist::Segment::Create`
- `0x102504f20` 邻近片区高频引用：`MajorSweeperBgThread`、`Sweeper::SweepingState<Major>::StartConcurrentSweeping()`

**烧满 6 核的根本不是页面里的业务 JavaScript，而是 V8 老生代（Major GC）的并发标记与并发清扫在无限空转。**

---

## 二、两个 Bug 撞在了一起

单靠 V8 本身不会无缘无故在静态页面上每秒跑全量 Major GC。回溯时间线与上游源码后，我们发现这是**两件事同时踩中了对方**：

### 1. 上游 `lexmount/moli <= 1.1.28` 的高水位强 GC 升级循环

在 `moli 1.1.27` 的渲染器维护模块（`moli-renderer-v8` 的 `owner_maintenance.rs` 与 `runtime_observability.rs`）中，存在一条每秒执行一次的周期任务：

1. 后台每秒检查一次每个存活页面的 V8 堆占用；
2. 只要 `used_heap_size >= heap_size_limit / 3`（大约 470 MB 左右），维护任务就会同时触发：
   - `isolate.memory_pressure_notification(v8::MemoryPressureLevel::Critical)`
   - `isolate.low_memory_notification()`

问题在于：如果页面打开的是一个重型在线协作文档 SPA（例如包含数百个虚拟块、富文本状态树与大量闭包对象的公开文档），这些对象**全部处于可达状态**。无论 V8 怎么跑全量标记压缩（Mark-Compact），存活堆依然落不到 `heap_size_limit / 3` 以下。于是下一秒钟定时器再次触发，`low_memory_notification()` 又会同步拉起新一轮 Major GC 与 8 个 `V8 DefaultWorker` 并发标记清扫——单轮耗时接近 1 秒，正好无缝衔接下一秒的定时器，形成 `~567% CPU` 的永动机死循环。

### 2. 我方 `sessfork-mcp` 的长生命周期托管盲区

为什么一个重型文档页面会在后台无人问津地挂了 2 小时 24 分钟？

复盘触发会话的时间线：AI Agent 先用无布局模式（zero-layout）的 `sessfork-moli` 打开了几篇文档，执行滚动脚本后发现虚拟列表只渲染了视口内的 1 个块，于是智能降级切往完整无头 Chromium（`sessfork-browser`）继续抓取——**但切换时忘了调用 `sessfork-moli` 的 `browser_close()`**。

更深一层的结构性问题在于 **IDE 里的 stdio MCP 进程是会话级长驻的**。只要对话窗口不关，`sessfork-mcp` 就会一直阻塞在 `stdin.lock().lines()` 上等下一条 JSON-RPC 指令，此前既没有空闲超时回收机制，也没有在 `ensure_started()` 中校验子进程管道是否已关闭（一旦子进程崩溃或被外部杀掉，就会永久卡死在 `"CDP pipe is closed"`）。

---

## 三、双向修复：上游 `v1.1.29` 与 `sessfork-mcp` 零 Tokio 防线

### 1. 上游社区已及时修复（`moli v1.1.29`）

去 `lexmount/moli` 仓库检索后确认，社区已经在 Issue `#3791` 报告了空闲页每秒触发 Major GC 的问题，并在两天前发布的 **`v1.1.29`**（[PR #3891](https://github.com/lexmount/moli/pull/3891)）中彻底移除了 1 秒轮询、`heap_size_limit / 3` 阈值升级以及 `low_memory_notification()`，改为每 3 秒采样一次 `used_heap_size + external_memory`，仅在堆增长超过 `7 MiB` 或兜底间隔满 17 秒时温和发出 `Moderate` 通知。

### 2. 我方 `sessfork-mcp` 补齐的三道硬防线

既然 `sessfork-mcp` 刻意保持 **零 Tokio、零第三方异步运行时**（仅约 950 KB 单二进制），我们没有为空闲回收引入定时器框架，而是用标准库原语做了一个零唤醒设计：

1. **零轮询空闲自动回收（默认 300 秒）**：
   - 将原本阻塞主线程的 `stdin.lock().lines()` 拆到独立轻量化读取线程，通过有界通道 `std::sync::mpsc::sync_channel(16)` 向主循环投递 `StdinEvent::Line / Eof`。
   - 当未启动 `moli`、已进入空闲态、显式禁用（`--idle-timeout-secs=0`）或外接外部浏览器（`--cdp-url`）时，`next_idle_deadline()` 返回 `None`，主循环直接阻塞在 `rx.recv()`，**后台唤醒次数为 0**。
   - 当托管 `moli` 处于活跃态时，主循环精确调用一次 `rx.recv_timeout(wait)` 睡到截止时刻，超时后调用 `reap_if_idle()` 关闭 CDP 管道并释放整个子进程组，同时保留最近一次热加载的默认上下文 `storageState` 路径，下次工具调用时无感唤醒。
   - **关键细节**：只有真正成功执行的业务工具调用（且不是 `browser_close`）才会刷新 `last_activity`；IDE 保活探测发出的 `initialize`、`tools/list` 以及参数校验失败的调用绝不重置空闲计时器。

2. **CDP 断管自愈与半初始化原子回滚**：
   - 修复了 `ensure_started()` 原先只判断 `self.cdp.is_some()` 的缺陷——现在会检测 `cdp.is_closed()`，一旦子进程意外退出或被外部终止，立即清理残留上下文并重新拉起。
   - 修复了独立对抗审查中抓出的一个 **P1 半初始化隐患**：如果 `spawn_moli` 成功但随后的默认标签页创建或 `storageState` 注入失败，现在会立刻回滚清理 `self.cdp` 与状态表，避免下一次调用卡死在无标签页的半死句柄上。

3. **前置校验与技能文档兜底**：
   - `browser_set_storage_state` 现将沙盒路径校验与 JSON 解析前置到 `ensure_started()` 之前，路径越界时直接 fail-closed 拒载，绝不无谓拉起浏览器。
   - 同步更新 `SKILL.md`：要求 Agent 从 `sessfork-moli` 降级切换到 `sessfork-browser` 或完成重型 SPA 任务后立即主动调用 `browser_close`，与 5 分钟空闲回收形成双保险。

---

## 四、升级与修复后的实测数据

把本机 `moli` 升级到 `v1.1.29` 并重编安装 `sessfork-mcp 0.3.2` 后，我们做了两组对照实测：

| 测试场景 | 故障版（`moli 1.1.27`） | 修复后（`moli 1.1.29` + `sessfork-mcp`） |
| :--- | :--- | :--- |
| **合成重堆**：250 万存活 V8 JS 对象（~369 MB RSS）静置 22 秒 | — | 平均 **`2.82% CPU`**（22 秒累计仅 `0.95s` CPU，间隔期间为 `0.0%`） |
| **真实重现**：按事故原顺序连续打开 3 个官网页 + 4 篇重型协作文档并执行滚动脚本后静置 | **`214.5% ~ 566.9% CPU`**（2.4h 累计 `11h 12m`），物理内存 `1.31 GB` | 42 秒静置瞬时 **`0.0% ~ 2.1% CPU`**（累计仅 `+1.12s`），`MEM` 稳定在 `691–697 MB`，`RSS` 从 `809 MB` 回落至 `757 MB` |
| **工程回归门禁** | — | `cargo fmt`、`cargo clippy -D warnings` 零告警、53/53 Rust 单测全过、53/53 Python 与真机 E2E 测试全过（含 `SIGKILL` 断管自愈、`tools/list` 不重置计时器、2 秒空闲自动回收及 `--cdp-url` 外部浏览器豁免负向对照） |

---

## 写给 MCP 服务作者的一条实践建议

**永远不要假设 LLM 会每次都乖乖调用 `browser_close()`。**

只要你的 stdio MCP 服务端托管了浏览器、数据库或后台进程：
1. **空闲自动回收（Idle Reaper）** 与 **断管无感自愈（Dead-Pipe Recovery）** 属于基础生命周期防线，必须内建在 MCP Server 自己手里；
2. 不要让 `initialize`、`tools/list` 等协议握手探测重置你的业务空闲计时器，否则 IDE 的健康检查会让回收形同虚设；
3. 如果你也在使用 `lexmount/moli`，建议尽快升级到 `v1.1.29` 及以上版本。
