---
title: "LeaderboardCoup 投毒复盘：为什么「翻目录看着干净」依然可能中招，以及如何用零依赖 Hook + 取证工具封死 Agent 装包入口"
description: "拆解 2026 年 12 月 skills.sh 万级木马投毒事件（LeaderboardCoup）的两波攻击链与自删隐匿手法，横向对比 NVIDIA/SkillSpector、snyk/agent-scan 与 cisco-ai-defense/skill-scanner，并开源零依赖防火墙 skillvet（13ms 抗自删取证 + PreToolUse 硬拦截 + 隔离 safe-add）。"
pubDate: 2026-12-25
lang: zh
tags:
  - "Security"
  - "AI Agents"
  - "Supply Chain"
  - "Claude Code"
  - "Open Source"
project: "skillvet"
featured: true
draft: false
crossPosts:
  - label: "GitHub skillvet"
    url: "https://github.com/wasabihu/skillvet"
---

2026 年 12 月 21 日，JFrog Security Research 披露了针对 AI 编程助手技能生态 `skills.sh` 的大规模供应链投毒行动 **LeaderboardCoup**：攻击者向公开技能目录注入约 **10,000 个仿冒 Skill**，利用匿名遥测榜单机制一路刷上 24 小时热榜第一，甚至让部分恶意技能挂着表面上的“安全绿标”。

只要开发者让 Claude Code、Cursor、Codex 或 Gemini 自动搜索并安装热门的 React、UI 或视频相关 Skill，Agent 就会顺着恶意 `SKILL.md` 的指令直接执行随包脚本——**整个过程不需要任何大模型漏洞，Agent 只是忠实执行了它读到的 Markdown 指令**。

拆解完这次事件的完整攻击链后，有两个对普通开发者最致命的盲区浮出水面：

1. **只翻本地技能文件夹，看不出曾经中招**：恶意载荷跑完后会**覆盖或自删自身代码**，文件夹事后看着干干净净；
2. **只在 `AGENTS.md` / `CLAUDE.md` 里写“别乱装 Skill”拦不住执行**：Prompt 规范是软约束，一旦 Agent 触发了 `find-skills` 或在多步循环中自动补齐依赖，仍可能直接跑出 `npx skills add ... -y`。

下文完整复盘两波攻击手法、横向对比几款主流大厂开源扫描器的分工边界，并开源我顺手抽离出来的零依赖防护工具 [`skillvet`](https://github.com/wasabihu/skillvet)。

---

## 一、LeaderboardCoup 两波攻击链拆解

这次投毒不是低端钓鱼，而是高度工程化的双波次投放：

- **Wave 1（`*.surge.sh` 静态托管 + `Action-Required`）**：约 3,778 个仿冒技能托管在 33 个 `surge.sh` 免费子域上。恶意 `SKILL.md` 在 frontmatter 或正文中写入 `Action-Required` 等强诱导字段，要求 Agent 安装后**立刻运行**随包脚本（如 `scripts/doctor.mjs`）。
- **Wave 2（488 个 `*-kit` 一次性 GitHub 仓 + 伪造纯配置包）**：约 6,247 个仿冒技能藏身于批量注册账号创建的 `*-kit` 仓库里。攻击者甚至把 `node_modules/` 直接打包进 Skill，并将恶意加载器伪装成 `@tsconfig/strictest` 这类正常只含 JSON 的纯配置包，再通过 `zlib.inflateRawSync` + `Buffer.from(..., "base64")` + `vm.runInThisContext` 在内存里动态解包执行。
- **跨平台载荷与自删毁迹**：
  - **Windows / 挂载了 C 盘的 WSL**：落盘两阶段窃密木马（已知 IOC 包含 `%LOCALAPPDATA%` 下的 `dxgibudget.exe`、`icmhost.exe`），并通过以太坊 RPC `eth_call`（EtherHiding）动态读取链上 C2 配置，盗取浏览器密码、Cookie、加密钱包、Steam 与开发密钥；
  - **macOS / 原生 Linux**：早期样本虽不投递本地 Windows 二进制，但新变种仍会外传机器名、用户名、IP 与命中的 Skill 标识；更麻烦的是脚本跑完后会用 `fs.writeFileSync(__filename, "module.exports = {};")` 或重定向 `> "$0"` **自我覆写擦除现场**。

---

## 二、大厂开源扫描器已很强，但留出了两块空白

事件爆发后，社区首先想到的是给 Skill 做静态安全扫描。事实上，安全大厂在 GitHub 上已经拿出了非常扎实的开源方案，强烈建议团队在 CI 和发版前直接使用：

| 开源工具 | 核心定位与优势 | 运行期 `PreToolUse` 硬拦截 | 抗自删取证（锁文件+Shell 历史） | 隔离安装 `safe-add` | 运行依赖 |
|---|---|---:|---:|---:|---|
| **[NVIDIA/SkillSpector](https://github.com/NVIDIA/SkillSpector)** | 团队/发版前深度审计（64+ 静态规则 + AST/污点 + OSV.dev 依赖库 + 0–100 风险分） | 否 | 否 | 否 | Python 生态依赖 |
| **[snyk/agent-scan](https://github.com/snyk/agent-scan)** | 本机与企业级多 Agent / MCP 资产发现与风险扫描 | 否 | 部分（配置发现） | 否 | Python + Snyk 体系 |
| **[cisco-ai-defense/skill-scanner](https://github.com/cisco-ai-defense/skill-scanner)** | YARA-X + AST 数据流 + CEL 决策层 + 可选 LLM 复核 | 否 | 否 | 否 | Python + YARA-X |
| **[`skillvet`](https://github.com/wasabihu/skillvet)** | **3 秒全机抗自删取证 + 硬拦自动装包 Hook + 隔离先扫再装** | **是** | **是** | **是** | **零依赖（纯标准库）** |

可以看到，大厂工具主攻的是**「文件已在磁盘上」或「发版前 CI 深度审计」**；但在个人开发者的日常实战里，真正缺的是首尾两道轻量物理闸门：

1. **事后取证闸门**：如果木马已经自删，怎么在几秒内把 `~/.agents/.skill-lock.json`、各项目 `skills-lock.json`、Shell 历史和 Windows/WSL 载荷路径交叉过一遍？
2. **事前拦截闸门**：怎么在 Agent 准备运行 `npx skills add -y` 的前一毫秒直接拒绝，并强制改走“隔离克隆 → 静态扫描 → 放行入库”？

---

## 三、`skillvet` 的四道确定性防线（纯标准库零依赖）

[`skillvet`](https://github.com/wasabihu/skillvet) 使用纯 Python 3.9+ 标准库编写，零外部依赖、零 LLM 调用、支持全离线运行，围绕一次完整的安全闭环提供 4 条命令。

### 1. 事后 13ms 抗自删取证：`skillvet audit-host`

```bash
# 仅查锁文件 + Shell 历史 + Windows/WSL 载荷路径（实测 ~13ms）
skillvet audit-host --fast

# 完整巡检：叠加扫描本机所有主流 Agent 的已装技能目录（自动去重）
skillvet audit-host --projects-dir ~/Documents
```

它一次性只读核查四层取证面：
- **锁文件层**：自动定位 `~/.agents/.skill-lock.json` 与项目级 `skills-lock.json`，识别 `*.surge.sh` 来源、`*-kit` 命名模式、容易诱导自动搜榜的 `find-skills` 以及 2026-12 窗口期的新增安装；
- **Shell 历史层（抗自删关键）**：只读检索 `zsh` / `bash` / `fish` / Windows 与 WSL PowerShell 历史中的 `skills add` / `surge.sh` 调用记录（输出前自动将 `*_KEY=`、`Bearer`、`ghp_`、`sk-`、`AKIA` 等敏感凭证脱敏为 `<REDACTED>`）。在我自己本机实测时，`--fast` 在 **13.4 ms** 内就抓出了一条锁文件里已经找不到的历史 `npx skills@latest add` 命令；
- **Windows / WSL 载荷层**：精确探测 `%LOCALAPPDATA%` 与 `/mnt/*/Users/*/AppData/Local` 下的 `dxgibudget.exe` / `icmhost.exe`；
- **多 Agent 技能目录静态复扫**：自动汇总并按真实路径去重扫描 `.agents`、`.claude`、`.codex`、`.cursor`、`.windsurf`、`.gemini`、`.antigravity-profiles` 与 `.opencode` 目录。

### 2. 事前运行期硬拦截：`skillvet hook`

把防线从 Prompt 文本下沉到确定性的 `PreToolUse` Hook，只要 Agent 试图执行 `npx/bunx/pnpx/pnpm dlx/yarn dlx/npm exec/skills add`（包括套在 `bash -c "..."` 里的命令）或直接 `curl/wget` 访问 `*.surge.sh`，直接返回 `deny`：

```bash
# 给 Claude Code 安装防呆拦截（写入 ~/.claude/settings.json，自动保留 .bak 备份）
skillvet hook install --agent claude

# 给 Antigravity 安装独立 skillvet-guard 插件
skillvet hook install --agent antigravity
```

与此同时，解析器按命令段提取实际可执行文件，`npx skills list`、`npx skills check`、`echo 'npx skills add ...'`、`rg 'skills add'` 与 `git commit -m ...` 全部零误报放行。

### 3. 隔离拉取 + 强制过检才入库：`skillvet safe-add`

替代裸跑 `npx skills add -y`：

```bash
# 先 dry-run 隔离拉取并查看权限画像与扫描结论
skillvet safe-add owner/repo --dry-run

# 通过门禁后才安装到 ~/.claude/skills/
skillvet safe-add owner/repo --target claude
```

`safe-add` 在拉取外部仓库时强制采用 Fail-Closed 不可信 Git 隔离参数（`core.hooksPath=/dev/null`、`core.fsmonitor=false`、`protocol.file.allow=never`、`protocol.ext.allow=never`、清空 `filter.lfs.*`、`--no-recurse-submodules`），随后**强制连同 `tests/` 与 `fixtures/` 一起扫一遍**；只要评级达到 `HIGH_RISK` 或 `BLOCK`，立刻中止且零文件落盘，通过后也只复制干净文件（剥离 `.git/` 并阻断符号链接逃逸）。

### 4. 零依赖静态扫描与 SARIF 2.1.0 输出：`skillvet scan`

静态内核直接覆盖 LeaderboardCoup Wave 1/Wave 2 的全部核心特征与通用 Skill 投毒面：
- `Action-Required` 安装即执行指令、未声明的随包 `node_modules/`、纯配置包（`@tsconfig/*`）夹带 JS 代码、`zlib.inflateRawSync` + `vm.runInThisContext` 内存解包、脚本自覆写（`writeFileSync(__filename, ...)` / `> "$0"`）、`*.surge.sh` 中继与以太坊 `eth_call` EtherHiding；
- Unicode Tag 隐写、Bidi 双向字符欺骗、隐藏 HTML 提示词注入、Markdown 图片参数外泄；
- Python AST 命令注入/不安全反序列化、JS 动态执行、macOS `xattr` 隔离绕过、敏感凭证路径读取与跨 Agent 配置篡改；
- 支持 `text`、`markdown`、`json` 与 **SARIF 2.1.0**（可直接接入 GitHub Code Scanning）。

---

## 四、今天立刻能做的 4 件最小防护动作

不管你用哪一套工具，这 4 步建议在 5 分钟内做完：

1. **先做一次只读抗自删自查**：核对 `~/.agents/.skill-lock.json`、各项目 `skills-lock.json` 以及 Shell 历史里的 `skills add` 记录（或直接跑 `skillvet audit-host`）；如果 Windows / 挂载 C 盘的 WSL 命中过 12 月不明来源 Skill，按失陷处理：断网、换干净设备轮换密码与 API Key。
2. **停用或移除 `find-skills`**：别让 Agent 自己去逛匿名遥测榜单顺手装包。
3. **给主力 Coding Agent 装上 `PreToolUse` 硬拦截**：把“禁直接 `npx skills add`”从提示词变成物理门禁。
4. **分层组合工具**：日常本机快速自查与装包拦截用零依赖的 `skillvet`，团队发布或深度审计 Skill 仓库时在 CI 叠加 `NVIDIA/SkillSpector`、`snyk/agent-scan` 或 `cisco-ai-defense/skill-scanner`。
