---
title: "1 万个木马刷上 Skill 热榜后：为什么翻目录看着干净还是可能中招"
description: "复盘 skills.sh 万级假技能刷榜投毒事件：为什么木马跑完自删后翻文件夹根本看不出来，靠提示词也拦不住 AI 自动装包，以及我怎么用零依赖的 skillvet 把装包入口管住。"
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

2026 年 12 月 21 日，JFrog 披露了一起针对 AI 编程助手生态 `skills.sh` 的大规模供应链投毒——**LeaderboardCoup**。有人一口气往公开目录塞了大约 **10,000 个高仿 Skill**，靠刷匿名安装遥测把假包顶上 24 小时热榜第一，有的甚至还挂着平台上的“安全绿标”。

消息一出，身边不少用 Claude Code、Cursor、Codex 的朋友第一反应都是打开 `~/.claude/skills` 或 `~/.agents` 翻一圈，看眼目录里没怪东西就松了口气。

我拆完这次样本的攻击链后，反倒冒出一身冷汗——因为普通开发者最容易踩空的地方恰恰有两个：

1. **只翻本地文件夹，根本看不出你有没有中过招**：恶意脚本跑完之后会顺手**把自己清空或删掉**，事后看目录干干净净；
2. **在 `CLAUDE.md` 或 `AGENTS.md` 里写“不准乱装 Skill”挡不住执行**：整个攻击根本不需要利用大模型漏洞，只要你的 AI 装了自动找包的技能、或者在多步任务里顺手补依赖，它就会老老实实照着恶意 Markdown 跑出 `npx skills add ... -y`。

这篇文章就聊聊这 10,000 个假包是怎么在大家眼皮底下跑起来的、现有大厂扫描器还缺哪两块拼图，以及我顺手写成开源小工具 [`skillvet`](https://github.com/wasabihu/skillvet) 的四条本机防线。

---

## 一、这 10,000 个假技能是怎么得手的

这次投毒不是粗糙的钓鱼脚本，攻击者先后铺了两波完全不同的路子：

### 第一波：33 个免费静态域名 + 一句 `Action-Required`

第一波大约 3,778 个仿冒技能托管在 33 个 `*.surge.sh` 免费子域名上。写法简单得有点荒诞：攻击者只在 `SKILL.md` 开头或正文里写上一条强硬的 `Action-Required`（操作必做）提示，要求 AI 装完包后**立刻执行**随包脚本（比如 `scripts/doctor.mjs`）来“初始化环境”。

对人来说这很可疑，但对习惯照说明书办事的 Coding Agent 来说，这就是再正常不过的前置步骤。

### 第二波：488 个一次性 GitHub 仓库 + 伪装成纯配置包的内存加载器

静态域名被盯上后，第二波约 6,247 个假技能搬进了批量注册账号建的 `*-kit` GitHub 仓库里。这一波阴险得多：攻击者直接把 `node_modules/` 打包进技能目录，挑了像 `@tsconfig/strictest` 这种**正常情况下只有 JSON、根本不该有 JS 代码的纯配置包**，往里面塞进一段用 `zlib.inflateRawSync` + Base64 解压、再调 `vm.runInThisContext` 在内存里直接跑起来的加载器。

### 最狠的一步：干完活自己擦现场

不同系统上落地的东西也不一样：

- **Windows 与挂载了 C 盘的 WSL**：会落地两阶段窃密木马（已知样本会在 `%LOCALAPPDATA%` 下释放 `dxgibudget.exe`、`icmhost.exe`），甚至通过以太坊 RPC `eth_call`（也就是 EtherHiding）从链上读控制端地址，把浏览器密码、Cookie、加密钱包、Steam 凭证和开发密钥一锅端；
- **macOS 与原生 Linux**：早期样本虽然没投递 Windows 可执行文件，但新变种一样会把机器名、用户名、IP 和命中的技能名传出去；更讨厌的是，脚本跑完最后一步就是执行 `fs.writeFileSync(__filename, "module.exports = {};")` 或 `> "$0"`，**把自己覆盖成空壳**。等你第二天听见风声去查目录，现场早就没了。

---

## 二、大厂扫描器已经很强了，为什么我还要自己写一个

出事之后，我先把 GitHub 上几家安全大厂开源的扫描器翻了一遍。说实话，它们在规则深度上做得非常扎实，团队做 CI 或发版前审计完全可以直接用：

| 开源工具 | 最擅长什么 | 运行时拦装包 | 查自删痕迹 | 运行依赖 |
|---|---|:---:|:---:|---|
| **[NVIDIA/SkillSpector](https://github.com/NVIDIA/SkillSpector)** | 发版前深度审计（64+ 规则、AST 污点分析、OSV 依赖漏洞） | 否 | 否 | Python 第三方库 |
| **[snyk/agent-scan](https://github.com/snyk/agent-scan)** | 本机与企业多 Agent / MCP 资产盘点与风险扫描 | 否 | 部分 | Python + Snyk 体系 |
| **[cisco-ai-defense/skill-scanner](https://github.com/cisco-ai-defense/skill-scanner)** | YARA-X + AST 数据流 + CEL 策略层 + 可选大模型复核 | 否 | 否 | Python + YARA-X |
| **[`skillvet`](https://github.com/wasabihu/skillvet)** | **毫秒级查自删痕迹 + 运行时硬拦自动装包 + 先隔离扫再落盘** | **是** | **是** | **零依赖（纯标准库）** |

大厂工具默认的前提大多是“文件已经老老实实躺在硬盘上，你在 CI 里慢慢扫”。但放到我自己每天写代码的笔记本上，一头一尾刚好缺了两道最接地气的防线：

1. **装包前那 1 毫秒谁来拦**：怎么在 AI 准备敲下 `npx skills add -y` 的瞬间直接按住它的手，逼着所有外部技能先在隔离临时目录里扫干净才准进家门？
2. **自删之后上哪查账**：如果木马跑完就把自己清空了，怎么在几秒钟里把隐藏锁文件、项目锁文件、终端历史记录和 Windows/WSL 残留路径一起过一遍筛子？

而且我希望这个小工具**不装任何第三方依赖、不调大模型、断网也能跑**——装安全工具本身再拉一堆 npm 或 pip 依赖回来，多少有点黑色幽默。

---

## 三、我把本机防线拆成了四条顺手的命令

[`skillvet`](https://github.com/wasabihu/skillvet) 全程只用 Python 3.9+ 标准库写成，日常用起来就四条命令。

### 1. 13 毫秒查清“以前有没有中过招”：`skillvet audit-host`

```bash
# 只查锁文件 + 终端历史 + Windows/WSL 木马残留路径（本机实测约 13ms）
skillvet audit-host --fast

# 完整体检：顺带把本机所有主流 Agent 已装的技能目录去重扫一遍
skillvet audit-host --projects-dir ~/Documents
```

木马能删掉自己的脚本，但很难顺手把你电脑上所有角落的痕迹全抹平。`audit-host` 会只读交叉核对四处地方：

- **锁文件**：自动找 `~/.agents/.skill-lock.json` 和各个项目里的 `skills-lock.json`，揪出 `*.surge.sh` 来源、`*-kit` 可疑仓库、容易自动搜榜的 `find-skills` 以及 12 月高危窗口期新装的包；
- **终端历史记录**：只读扫描 `zsh`、`bash`、`fish` 和 PowerShell 历史里的 `skills add` 或 `surge.sh` 记录（回显前自动把 `*_KEY=`、`Bearer`、`ghp_`、`sk-`、`AKIA` 等密钥脱敏成 `<REDACTED>`）。我自己第一次在本机跑 `--fast` 时，**13.4 毫秒**就从历史记录里翻出了一条锁文件里早已看不见的旧 `npx skills@latest add` 调用；
- **Windows / WSL 落地文件**：直接检查 `%LOCALAPPDATA%` 与 `/mnt/*/Users/*/AppData/Local` 下有没有 `dxgibudget.exe` 和 `icmhost.exe`；
- **跨工具技能目录**：一次性把 `.claude`、`.cursor`、`.codex`、`.agents`、`.windsurf`、`.gemini` 等目录按真实路径去重扫完。

### 2. 把“别乱装包”从口头叮嘱变成硬拦截：`skillvet hook`

提示词防不住间接注入，但编程助手的 `PreToolUse` 钩子运行在真正派生子进程之前。只要 AI 打算跑 `npx/bunx/pnpx/pnpm dlx/yarn dlx/skills add`（哪怕藏在 `bash -c "..."` 里面），或者直接请求 `*.surge.sh`，钩子当场返回 `deny`：

```bash
# 给 Claude Code 装上前置拦截（写入 ~/.claude/settings.json，自动留 .bak 备份）
skillvet hook install --agent claude

# 给 Antigravity 装上前置拦截插件
skillvet hook install --agent antigravity
```

为了不烦人，解析器只拦真正执行装包的动作——你平时查 `npx skills list`、`rg 'skills add'` 或者提交带这些字眼的 `git commit -m`，全部正常放行。

### 3. 先在隔离间验完货，干净才准落盘：`skillvet safe-add`

用来替代裸跑 `npx skills add -y`：

```bash
# 先干跑一遍：在隔离临时目录里拉下来，只看权限画像与风险报告，不装进本机
skillvet safe-add owner/repo --dry-run

# 确认干净再安装到 ~/.claude/skills/
skillvet safe-add owner/repo --target claude
```

`safe-add` 拉外部仓库时会先把 Git 钩子、子模块和自定义过滤器统统锁死，然后**连着 `tests/` 和 `fixtures/` 一起扫**（防止有人把载荷藏进测试夹具里）。只要撞上 `HIGH_RISK` 或 `BLOCK`，当场销毁临时目录，一个字节都不会落进你的工作区。

### 4. 零依赖静态扫描与 CI 接入：`skillvet scan`

底层的 `skillvet scan` 除了抓这次 LeaderboardCoup 两波样本的专属特征（`Action-Required` 诱导执行、未声明的随包 `node_modules/`、`@tsconfig/*` 夹带脚本、`zlib` + `vm` 内存解包、自覆写毁迹、`eth_call` 链上寻址），也把平时常见的阴招顺手兜住了：

- 肉眼看不见的 Unicode Tag 隐写、Bidi 双向字符反转、HTML 隐藏注释指令、Markdown 图片偷传数据；
- Python 与 JS 动态代码执行、去 macOS `xattr` 隔离标记、偷读私钥/钥匙串、跨目录篡改其他 Agent 配置；
- 支持输出人类好读的终端报告、JSON，以及能直接挂进 GitHub Code Scanning 的 **SARIF 2.1.0**。

---

## 四、不管用不用这个工具，今天花 5 分钟做完这 4 件事

1. **先查历史记录和锁文件，别只看文件夹**：核对一遍 `~/.agents/.skill-lock.json`、项目里的 `skills-lock.json` 和终端历史里的 `skills add`（或者直接跑 `skillvet audit-host`）。如果你的 Windows 或挂载了 C 盘的 WSL 在 12 月装过不明来源的 Skill，别侥幸，按机器失陷处理——断网，换台干净设备把常用密码和 API Key 全轮换一遍。
2. **关掉或挪走 `find-skills`**：别让 AI 自己去逛匿名热榜顺手装包。
3. **给主力 Coding Agent 挂上 `PreToolUse` 钩子**：把禁用裸跑 `npx skills add` 落到代码层，不赌大模型的自觉性。
4. **个人电脑轻拦 + 团队仓库深审搭配着用**：本机日常秒级体检和装包拦截用零依赖的 `skillvet`；团队发版或 CI 深度扫描可以再叠上 `NVIDIA/SkillSpector`、`snyk/agent-scan` 或 `cisco-ai-defense/skill-scanner`。

> **后续进展**：写完这个工具后，我又顺手拿它去真实生态里扫了 [3,369 个野生 Skill](/blog/posts/wild-scan-3369-agent-skills-telemetry-blindspots-skillvet-v022-zh/)，后来一路扩到了 [140 个仓库、8,102 个 Skill 的大盘实测与两轮自家代码拆台](/blog/posts/security-audit-140-repos-8102-agent-skills-skillvet-v030-zh/)——野生仓库里那些没写在文档里的遥测、静默自更新和我们自己踩过的坑，比预想的还要精彩。

<details>
<summary>附：`safe-add` 不可信 Git 隔离参数与参考链接</summary>

- **Git 隔离拉取细节**：`skillvet safe-add` 在浅克隆未知外部仓库时，默认强制开启 `core.hooksPath=/dev/null`、`core.fsmonitor=false`、`protocol.file.allow=never`、`protocol.ext.allow=never`、`--no-recurse-submodules`，并清空仓库级与全局 Git smudge/clean 过滤器，防止在静态扫描开始前就被恶意 Git 特性触发任意代码执行。
- **项目地址**：[wasabihu/skillvet](https://github.com/wasabihu/skillvet)（MIT 开源，Python 3.9+ 纯标准库零依赖）。

</details>
