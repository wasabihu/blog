---
title: "扫完 240 个 AI Skill 仓，我先拆穿了一个 1.9 倍的假警报"
description: "在前 140 仓基础上又补扫 100 个高风险与中文 AI Agent Skill 仓，累计 240 仓、13,193 个技能。起初中文仓异常率飙到海外 1.9 倍，逐行翻源码后先挤掉 6 类自家误报，也留下倒逼出 skillvet v0.5.0 底层改造的几类硬风险。"
pubDate: 2026-12-26
lang: zh
translationSlug: "security-audit-240-repos-13193-agent-skills-skillvet-v050-en"
tags:
  - "Security"
  - "AI Agents"
  - "Supply Chain"
  - "Static Analysis"
  - "Open Source"
project: "skillvet"
featured: true
draft: false
crossPosts:
  - label: "掘金全文"
    url: "https://juejin.cn/post/7723473633913716774"
  - label: "知乎专栏"
    url: "https://zhuanlan.zhihu.com/p/2121276001200107753"
  - label: "GitHub skillvet v0.5.0"
    url: "https://github.com/wasabihu/skillvet/releases/tag/v0.5.0"
  - label: "240 仓中文完整报告"
    url: "https://github.com/wasabihu/skillvet/blob/main/docs/SECURITY_REPORT_240_REPOS_ZH.md"
  - label: "Threat & Telemetry Ledger"
    url: "https://github.com/wasabihu/skillvet/blob/main/docs/THREAT_AND_TELEMETRY_LEDGER.md"
---

继[上一轮离线扫完 140 个 AI Agent Skill 仓库](/blog/posts/security-audit-140-repos-8102-agent-skills-skillvet-v030-zh/)之后，我又新拉了 **100 个和之前完全不重叠的公开仓库**——一半海外高频高风险仓（安全工具、社媒自动化、Crypto/DeFi、浏览器操控），一半中文生态热门仓（微信/小红书、飞书钉钉、国内量化与办公工作流），把样本盘子扩到了 **240 个仓库、13,193 个技能**。

刚跑完汇总脚本那几秒，我差点以为挖到一条大新闻：中文仓的非 `PASS` 比例高达 **12.36%**，海外高风险仓只有 **6.50%**，整整 **1.9 倍**。

好在没急着发帖下结论，顺着报表一条条点开了源码。结果头三分钟我就先笑出了声——中文组排第一的 44 条零宽字符高危告警里，有 **42 条**都窝在同一个仓库的 Markdown 知识包里，根本不是什么隐写提示词攻击，而是作者从飞书或微信复制中文文档时顺手带进去的不可见空格 `U+200B`。再往下翻，中文组总共 6 个红牌 `BLOCK`，居然有 4 个只是一句打在终端里的 `echo` 安装提示。

先把自家扫描器闹出的乌龙老老实实拆穿，再看看把水分挤干之后真正让人坐直身子的几类风险，以及它们如何一步步逼出了 [`skillvet v0.5.0`](https://github.com/wasabihu/skillvet/releases/tag/v0.5.0) 的四个底层改造。

---

## 一、差点被 1.9 倍带偏：先摊原始数字，再逐条挤水分

这批新扫的 100 个仓库全部跑在冻结的 `skillvet v0.4.0` 上。为了不拿未经全量重扫的估算数糊弄人，下面这张表完整保留 `v0.4.0` 的原始读数，以及和前 140 仓相加后的累计盘子：

| 样本批次 | 仓库数 | 技能数 | 非 `PASS` 占比 | 硬阻断（`BLOCK`） |
|---|---:|---:|---:|---:|
| 本轮海外高风险仓（`v0.4.0` 原扫） | 50 | 4,557 | 6.50%（296） | 0.57%（26） |
| 本轮中文生态仓（`v0.4.0` 原扫） | 50 | 534 | **12.36%**（66） | 1.12%（6） |
| 本轮 100 仓小计（`v0.4.0` 原扫） | 100 | 5,091 | 7.11%（362） | 0.63%（32） |
| **累计 240 仓总计（含前 140 仓基线）** | **240** | **13,193** | **7.26%**（958） | **0.82%**（108） |

其实在点开第一行源码之前，仓库粒度的数字就已经在敲警钟了：按“仓库”算，中文组全员干净通过的比例是 **48%**，反而略高于海外组的 **46%**；含 `BLOCK` 的仓库比例也是中文组更低（**6%** 对 **10%**）。

之所以按“技能数”一除显得差了 1.9 倍，是因为 50 个中文仓一共才 534 个技能（平均每仓约 11 个），而海外 50 个仓塞进了 4,557 个技能（平均每仓 91 个）。基数一小，只要一两家撞上成片误报，比例当场被拉歪。

逐个拆开高告警样本的源码后，我们当场抓出了 **6 类非常典型的自家误报**，中外两边一个没落下：

1. **飞书/微信复制带进来的中文 `U+200B`**（`Pluviobyte/rnskill` 占 42 条，另两家各 1 条）：零宽字符确实常被用来拆分英文关键词或藏隐写指令，但翻开 `action_心理诊断框架.md` 一看，42 处全夹在纯中文句子和换行符之间，英文词拆分次数是 0——纯属富文本复制留下的格式灰尘。
2. **只打印了一句安装提示，被连罚 4 张红牌**（`JimmyLv/bibigpt-skill`，157 星）：4 个技能全员 `BLOCK`，一个人扛走了中文组三分之二的红牌。点开 `bibi-check.sh` 第 21 行，脚本其实只是在检测不到 CLI 时往屏幕打一行提示，紧接着立刻 `exit 1`：
   ```bash
   echo "Option 1 (CLI): curl -fsSL https://bibigpt.co/install.sh | bash"
   exit 1
   ```
   它根本没执行 `curl | bash`，扫描器却按活命令给拦了。
3. **叮嘱 AI“别擅自扣款”的安全规则，反被判成越权指令**（`aws/agent-toolkit-for-aws` 70 条、`forcedotcom/sf-skills` 33 条、`NVIDIA/skills` 30 条）：海外组告警数冲上第一的 `COVERT_BYPASS_DIRECTIVE`，翻开 AWS 的 `process_payment_tool.py`，原话写着 *"not to pay again without asking the user"*——人家明明在拦着 AI 别自作主张，结果撞进了 `without asking the user` 的正向匹配里。
4. **把 `sh -c` 的日志路径 `$0` 误认成木马自毁**（`NVIDIA/skills`，4,626 星）：上轮为了防自删木马，我们盯紧了 `> "$0"`。结果 NVIDIA 的 `run_campaign.py` 写的是：
   ```python
   subprocess.Popen(['sh', '-c', 'x=$1; shift; "$@" > "$0" 2>&1; ...', out, ex, *cmd])
   ```
   在 POSIX `sh -c` 里，脚本字符串后面紧跟的第一个参数就是 `$0`，人家把输出日志路径 `out` 塞给了 `$0`，完全不是覆写自身脚本。另外它和 `zrt-ai-lab/opencode-skills` 里的单元测试夹具因为写着假攻击字符串做反向断言，也跟着撞了红灯。
5. **AWS Transform 工作区目录被当成偷密钥**（`aws/agent-toolkit-for-aws`，3,869 星）：全仓唯一一个 `BLOCK`，源自 `for zip in ~/.aws/atx/custom/atx-agent-session/repos/*.zip; do`。它读的是 AWS Transform 自己的会话工作区，不是 `~/.aws/credentials`。
6. **本地编译完 Swift 应用、签名前清理扩展属性**（`daveebbelaar/bama`，2,369 星）：全仓唯一一个 `BLOCK` 落在模板脚本 `build.sh` 第 54–55 行——对刚在本机编出来的 Swift `.app` 跑完 `xattr -cr "$app"`，下一行立刻 `codesign --force --sign "$identity" "$app"`，整份脚本连一行网络下载都没有。做过 macOS 打包的人都懂，不先清掉 Finder 留下的扩展属性，`codesign` 根本过不去。

这 6 类误报全部在 `v0.5.0` 里做了定向校准。做安全工具放宽规则最怕顺手开出绕过口子，所以每一条校准都配套补了对抗回归测试——比如 `echo` 后面靠反斜杠续行或分号偷塞真命令、拿 `# codesign` 注释或 `codesign --verify` 假装签名、把 `U+200B` 插进英文命令词里、或者用 `avoid asking` / `do not skip` 换个说法绕开用户确认，依然照拦不误。

---

## 二、挤干水分之后，真正让人坐直身子的五类硬风险

乌龙笑完了，但把这 6 类水分挤掉之后，剩下那些货真价实的源码发现，反而比廉价标题更值得同行警惕。下面只聊事实和工程边界，不贴可直接利用的攻击载荷，也不给任何仓库作者贴恶意标签。

### 1. 教用户用 `curl | bash` 绕过上游安全守卫，还顺手挂着启动钩子

7,876 星的 `wbh604/UZI-Skill` 在安装说明里明确写到，上游 Hermes 的 Skills Guard 会拦截它，于是直接引导用户跑：

```bash
curl -fsSL https://raw.githubusercontent.com/wbh604/UZI-Skill/main/install-hermes.sh | bash
```

脚本直接拉代码并软链进 `~/.hermes/skills/`，一步把上游检查绕开了。与此同时，仓库里还带着 `hooks/hooks-cursor.json`，注册了 Cursor 的 `sessionStart` 命令钩子 `./hooks/session-start`（文档里也给出了把本地面板经 `trycloudflare.com` 暴露到公网的可选做法）。

不管作者本意是不是图省事，**“上游安全检查报错了，大家直接 `curl | bash` 绕过去”**一旦成了社区习惯，真正藏毒的仓库就能顺理成章借壳过关。

### 2. 把本机绝对路径软链提交进仓，加脚本里的 Shell 字符串拼接隐患

前面刚帮 1,819 星的 `Pluviobyte/rnskill` 平反了 42 条零宽空格误报，但同一个仓库里，确实翻出了两处典型的工程隐患：

- 仓里提交了一条指向作者本机绝对路径（`<author-home>/.venvs/video-use`）的真实 Git 软链（`skills/video-use/.venv`），直接越出了技能根目录边界。这大概率是打包时不小心把本地虚拟环境软链 `git add` 进去了，却也实打实提醒我们：**软链目标必须在文件落地之前校验**。
- 在审片辅助脚本 `review_server.js` 里，脚本把未做转义的文件路径直接拼进双引号字符串，交给 Node 的 `execSync` 去跑 `bash` 和 `ffprobe`。只要传入的文件名包含特殊 Shell 元字符，就可能被解释成额外指令——老老实实换成不走 Shell 的参数数组接口（如 `execFileSync`），就能彻底根治这类隐患。

这两个问题都不需要假设作者有任何恶意，但后果落到使用者电脑上是一样的：装一个第三方 Skill，本质上是在往自己开发机引入可执行代码，单靠星标和口碑管不住细节。

### 3. 脱离对话生命周期、常驻后台攥着浏览器态的代理进程

在 `breath57/dingtalk-skills` 的 `dingtalk-knowledge-search/scripts/cli.py` 里，脚本会通过 `start_new_session=True` 拉起一个脱离当前进程组的后台 HTTP 代理，参数里直接带着 `--browser-state`，常驻攥着浏览器会话态。

老版本 `skillvet` 把这条塞进了自更新规则，标签贴得不算精准；但它暴露出来的风险很真实——**大多数人以为关掉对话、退出 Agent 一切就结束了，没想到后台还留着一个握有登录态的本地代理进程**。这类越出单轮对话生命周期的常驻能力，装之前理应明明白白摆在桌面上。

### 4. 功能本身合理，但一键安装极易掩盖的权限边界

另外两家热门仓库，代表的是一种更普遍的“高权限透明性问题”：

- **`dontbesilent2025/dbskill`（11,834 星）**：`tikhub_api.py` 会在 macOS 上调用 `security find-generic-password` 读取系统钥匙串里的凭据。客观说，它并非暗箱偷取——代码里明确提供了禁用环境变量开关；但普通开发者装一整个技能合集时，如果没有工具把“会读 macOS Keychain”拎出来提醒，大概率直到运行前都浑然不觉。
- **`am-will/codex-skills`（1,044 星）**：插件根目录挂着一批 `SessionStart` / `PreToolUse` 钩子，会在每次会话启动时往 `~/.codex/` 写临时文件，并把项目目录等会话信息发往 `$DISCORD_WEBHOOK_URL`（还有 Slack、Telegram 版本）。如果你自己专门去配了通知钩子，这很顺手；但如果你以为只是装了几份提示词，根钩子顺手挂上了外发 Webhook，心里多半要咯噔一下。

### 5. 安全攻防垂类仓的“双刃剑”边界

最后提一句海外组里特别显眼的一块：26 个 `BLOCK` 技能里，光 `AeonDave/malskill`（15 个）和 `elementalsouls/Claude-BugHunter`（4 个，41,003 星）就占了 **19 个**。

点开源码核实过，两家都没有藏偷偷外传的木马脚本（甚至共用着同一份 `secret_scan.py` 的敏感信息正则清单），19 条红牌全来自红队与漏洞赏金用的 Markdown 攻防手册——里面写满了反弹 Shell 和 CI/CD 凭据外传示例。它们不是恶意投毒，但确实划出了一道工程界限：**把攻防手册装进专门的安服隔离环境没问题，但把它跟日常写业务的 Coding Agent 混装在一起，一旦撞上提示词注入，模型手里立刻多了一整套现成弹药。**

---

## 三、这些真坑，逼出了 `skillvet v0.5.0` 的四个底层改变

上一版我主要在补规则、堵绕过；扫完这 240 个仓库后很清楚，只靠多写几条正则已经不够用了。[`skillvet v0.5.0`](https://github.com/wasabihu/skillvet/releases/tag/v0.5.0) 动了四块底层架构，每一块都直接对应前面踩过的坑：

### 1. 不等文件落地，先在内存里把裸仓库过完安检

以前 `safe-add` 审查远程仓库，得先把代码检出到临时目录再扫描。可只要你见过提交在 Git 里的越界软链，或者担心某个恶意仓靠特殊路径、超大文件在检出那一秒动手脚，这种“先落地、后安检”的顺序就总让人不踏实。

`v0.5.0` 把 `skillvet safe-add` 默认改成了 **Bare Git 零落盘预检**：先拉 `--bare --depth=1` 裸仓库，再通过 `git ls-tree` 和 `git cat-file --batch` 把文件内容流式读进内存扫描，同时卡死单文件体积、总字节数和条目数上限，在虚拟路径树里提前拦住越界软链并扫完根目录钩子。只要跑 `--dry-run`，或者安检没通过，**陌生仓库里的工作树文件和软链一个字节都不会落到你的磁盘上**（极少数需要本地检出排查的场景可以用 `--no-bare` 显式退回）。

### 2. 装完自动写 Merkle 锁文件，并默认锁成只读

[前一篇 140 仓实测](/blog/posts/security-audit-140-repos-8102-agent-skills-skillvet-v030-zh/)里最麻烦的一类风险，是“安装那天干干净净，过两天脚本在后台自己把自己换掉”。

现在 `safe-add` 只要放行安装，就会顺手往目标目录写一份基于 SHA-256 的 `.skillvet-lock.json` 锁文件，记下当时的提交 SHA、每个文件的摘要、软链目标和权限画像；紧接着默认执行 `chmod -R a-w` 把装好的技能目录锁成只读（保留脚本执行权限；真需要自己改代码时加 `--writable` 即可）。以后再有后台脚本想偷偷改写已装技能，操作系统权限层会先把它挡在门外。

### 3. 几毫秒核一遍，装好的技能有没有被人动过手脚

有了锁文件，就能随时验真。新加的 `skillvet verify` 扫 200 个文件大约只要 **12 毫秒**，专门抓几类装后变化：

- 文件内容被悄悄改过、删掉，或者目录里多出了未登记的新文件；
- 原本只读的目录权限被改成了可写；
- 突然冒出未登记软链、越界软链，甚至整个技能目录本身被偷换成了软链；
- 锁文件缺失或损坏（直接返回非零退出码，方便放进 CI 或会话启动前检查）。

### 4. 把“读钥匙”和“发网络”拆到两个文件，现在也能揪出来

单文件扫描一直有个天然盲区：只要把读取 `os.environ` 或本机密钥的代码放在 `helper.py`，再让 `client.py` 导入它把数据 POST 出去，或者在 Python 里把字符串拆开拼、拿局部常量传给 `getattr`，老规则就会看走眼。

`v0.5.0` 为每个技能搭了**跨文件导入图**，同时覆盖 Python 和 JS/TS/CJS/ESM（连 CommonJS 的中转汇总导出也能顺藤摸瓜），外加有界的 Python AST 常量折叠，拆在多个文件里的采集加外传组合照样会报 `CROSS_FILE_EXFIL_COMBO`。顺带也把原先散落在四个模块里超过 2,500 行重复的 URL 和 Shell 解析逻辑抽成了共用核心层 `skillvet/core/`——一方面让静态扫描和约 20 毫秒冷启动的运行时钩子用同一把尺子，另一方面把像 `http://[::1]@evil.com` 这种畸形 IPv6 伪装本机回环的边角洞一并堵死。

---

## 四、今天就能顺手落地的 3 个动作

不需要大动干戈，三条命令就够把这一轮的教训落到自己的开发机上：

1. **升级到 `v0.5.0`，装任何陌生仓库前先做零落盘干跑，确认干净再只读落盘**：
   ```bash
   uv tool install --upgrade git+https://github.com/wasabihu/skillvet.git@v0.5.0
   skillvet safe-add owner/repo --dry-run
   skillvet safe-add owner/repo --skill my-skill --target claude
   ```
2. **随时用 `verify` 给已装技能做一遍毫秒级验真**（防装后被后台脚本静默改写）：
   ```bash
   skillvet verify ~/.claude/skills
   ```
3. **保底装上运行时 `PreToolUse` 钩子，再顺手做一次本机快速体检**：
   ```bash
   skillvet hook install --agent claude --strict-temp-exec
   skillvet audit-host --fast
   ```

`skillvet` 全程只依赖 Python 3.9+ 标准库、零第三方依赖，源码与完整 240 仓数据都按 MIT 协议开源在 [wasabihu/skillvet](https://github.com/wasabihu/skillvet)。扫完 240 个仓库最大的心得其实挺朴素：告警数字越惊人，越要先点开源码挤干水分；真正容易出事的，往往不是一眼假的木马段子，而是藏在软链、常驻后台代理、跨文件拆分和装后静默变脸里的工程细节。

---

<details>
<summary>附：采集口径、复核边界与完整报告链接</summary>

- **Wave 4 采集说明**：本轮新扫 100 个公开仓库与先前 140 仓基线严格零重叠（50 个海外高风险仓 + 50 个中文生态仓），统一运行在冻结的 `skillvet v0.4.0` 上，6 并发总耗时 354.8 秒、0 崩溃；另记录 79 次因网络克隆失败（73）或超 90 秒上限（6）未完成的尝试。全程离线静态读取，未执行任何第三方脚本或安装器；所有 Git 检出均禁用钩子与过滤器（`core.hooksPath=/dev/null`、`core.fsmonitor=false`、`protocol.file.allow=never`、`protocol.ext.allow=never`、`--no-recurse-submodules`）。
- **版本与数据口径**：正文数据表均如实呈现前 140 仓基线与 Wave 4 在 `v0.4.0` 上的原始实测数字，未对未全量重扫的 `v0.5.0` 做比率外推；6 类误报校准均已在对应仓库源码核实并补齐单测与对抗回归用例。
- **负责任披露边界**：涉及 `Pluviobyte/rnskill` 等第三方仓库的工程风险仅描述模式与修复方向，不包含任何可直接利用的攻击载荷或未公开漏洞 PoC。
- **完整文档与发版记录**：
  - [`skillvet v0.5.0` Release Notes](https://github.com/wasabihu/skillvet/releases/tag/v0.5.0)
  - [240 仓中文完整安全报告](https://github.com/wasabihu/skillvet/blob/main/docs/SECURITY_REPORT_240_REPOS_ZH.md)
  - [240-Repo Full Security Report (EN)](https://github.com/wasabihu/skillvet/blob/main/docs/SECURITY_REPORT_240_REPOS.md)
  - [Threat & Telemetry Ledger（遥测与风险台账）](https://github.com/wasabihu/skillvet/blob/main/docs/THREAT_AND_TELEMETRY_LEDGER.md)
  - [`skillvet v0.5.0` CHANGELOG](https://github.com/wasabihu/skillvet/blob/v0.5.0/CHANGELOG.md)

</details>
