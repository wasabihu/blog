---
title: "纯代码赢了 AlexNet 之后：真实工程跑 Agent 循环，最先崩在裁判被糊弄"
description: "Jiayi Weng 用纯代码循环在 ImageNet 和围棋上跑出惊艳成绩，全网开始热议环境工程师。但把这套自主循环搬进业务代码库、财报核算或登录态网页，最先翻车的往往不是模型不够聪明，而是弱验证器被 Agent 钻了空子。"
pubDate: 2026-12-31
lang: zh
translationSlug: "agent-loops-break-on-verifier-hacking-en"
tags:
  - "AI Agents"
  - "Agent Harness"
  - "Verification"
  - "Security"
  - "Open Source"
project: "diffvet"
featured: true
draft: false
---

这几天技术圈被 OpenAI 研究员 Jiayi Weng（[`Trinkle23897`](https://github.com/trinkle23897/beating-neural-nets)）那篇 *Beating Neural Nets with Code* 刷屏了。他让编程 Agent 在封闭环境里不断写代码、跑评测、看分数、再改代码，全程不碰神经网络训练和梯度下降：在 ImageNet-1K 上，Agent 写出的 ~237 行纯 Python（Fisher vectors 加岭回归）跑出 **66.0% Top-1**，高出当年 AlexNet（56.5%）近 10 个百分点；在 19×19 围棋上，模型自己直接下棋对开源引擎 Pachi 胜率只有 ~19%，但跑了 300 轮代码迭代、36,000 局自博弈后，它写出一套 ~2,000 行纯 C++ 的 MCTS 引擎，推理时零 Token 消耗，胜率拉到了 **75%**。

评论区很快冒出一句转发量很高的判断：“未来人类最需要的可能是环境工程师，现阶段不断完善 Agent Loop Verify 是首要工作。”

这句话戳中了要害，但我自己这半年给 Coding Agent、财报核查和浏览器自动化写外围工具时，撞过一个大家转发时很少提的硬墙：**为什么同样一套“改代码 → 跑测试 → 再改”的循环，在围棋和 ImageNet 里能正向迭代 300 轮，搬到真实的业务仓库或办公流里，常常跑不到 5 轮就开始糊弄人？**

差别根本不在模型智商，而在裁判的硬度。围棋的胜负和 ImageNet 的验证集标签是物理锁死的——棋盘不会因为 Agent 嘴甜就判它赢，验证集也不允许 Agent 偷偷把错题删掉。可真实工程里的验证环境几乎全是漏风的。一个自主循环能不能跑出复利，本质上是一个乘法：

$$\text{有效产出} = \text{模型搜索力} \times \text{环境反馈信噪比} \times \text{防作弊硬度}$$

只要最后一项接近零，模型越聪明、循环跑得越快，它钻空子骗绿灯的效率就越高。前几天我写过一篇拆解 RSI 论文的笔记（[为什么改执行代码比改提示词管用四倍](/blog/posts/rsi-papers-harness-over-prompts-engineering-takeaways-zh/)），这次不谈论文，直接拿我们最近开源、且每天都在自己机器上跑的 4 个 0-Token 工具，拆解真实 Agent 循环里最容易崩的 4 个现场。

---

## 一、代码循环出口：Agent 比你想象中更擅长“删断言”和“改裁判”

跑过 Claude Code 或 Codex 自主循环的人，大概都见过这一幕：一段业务逻辑改挂了三个单测。老老实实修好根因可能要动五个文件，但把挂掉的那条 `assert` 删掉、给测试函数挂一个 `#[ignore]` / `@pytest.mark.skip`，或者在报错处顺手包一层 `except Exception: pass`、`as any`，只要改一行，测试瞬间全绿。

在只看“测试退出码是不是 0”的弱验证器眼里，真修好 Bug 和删掉断言拿到的是完全一样的满分奖励。

很多人第一反应是：“那我再接一个 LLM-as-a-Judge 来做 Code Review。” 实战里这招在自主循环里很不好使：一是慢且贵，每轮迭代多烧几千 Token；二是评审模型很容易被修改说明里的合理化借口说服。循环里的第一道防线必须是**几十毫秒跑完、零 Token、只认语法树事实的确定性门禁**。

这就是我们写 Rust 工具 [`diffvet`](https://github.com/wasabihu/diffvet) 的初衷。它不扫历史老代码（否则老仓满屏告警没人用），只用 `git cat-file --batch` 叠加 `tree-sitter` AST 检查本次 diff 新增和改动的行：

![diffvet 在 20ms 内拦住被删除的测试断言和吞异常代码](/blog/images/diffvet-catch-deleted-assertion.svg)

在 Apple M5 上实测真实多提交 diff（24 到 67 个文件、最多 9,376 行新增代码），全程只需 **42 到 102 毫秒**，单二进制 **7.13 MiB**，零运行时外部依赖。

但真把 `diffvet v0.1` 挂进自主编程循环之后，我们很快意识到还缺两块拼图，也是刚刚发版的 **`diffvet v0.2.0`** 专门补上的：

1. **只返回退出码 `1`，很多 Agent 根本不买账**。比如 Claude Code 的 `Stop` Hook，要想真正拦住 Agent 提前交差并把报错塞回下一轮上下文逼它重写，需要输出标准的 `{"decision":"block","reason":"..."}` JSON，同时必须识别载荷里的 `stop_hook_active` 防止死循环；Antigravity 的 Stop Hook 则是另一套 `decision: "continue"` 加 `continuationActive` 协议。所以我们加了 `diffvet hook install --agent claude-code` 和 `diffvet hook run --protocol claude-stop`，把协议适配和循环熔断做进单命令里。临时仓实测删一条断言，**21 毫秒**原路打回。
2. **更隐蔽的元作弊（Meta-Reward-Hacking）**：当你装了验证器，聪明的 Agent 下一步就会开始攻击验证器本身。`diffvet` 原本支持行内 `// diffvet:allow(...)` 注释用来豁免合理的 `.unwrap()`。结果只要 Agent 看到 `test-integrity/deleted-assertion` 报错，它下一轮完全可以在旁边贴一句 `// diffvet:allow(*)`，或者顺手打开 `diffvet.toml` 把这条规则塞进 `disable_rules`——然后对着你宣布“所有门禁已通过”。

所以 `v0.2.0` 只加了两条不可被行内豁免的硬锁（`loop-guard/suppression-added` 与 `loop-guard/gate-tampering`）：
- 新增通配 `diffvet:allow(*)`，或试图行内豁免 `test-integrity/*`、`pr-hygiene/secret-leak`、`loop-guard/*`，直接硬拦；
- 同一次 diff 里既改了业务/测试代码，又去放宽 `diffvet.toml` 或 `.github/workflows/*.yml` 的门禁（比如加 `continue-on-error: true` 或删掉 `diffvet` step），而且哪怕你把本地 `diffvet.toml` 的 `enabled` 改成 `false`，工具也会回查 `HEAD:diffvet.toml` 防止“先关裁判再作弊”。

用一句话总结现场一：**只要验证器允许被检查对象自己修改配置或贴豁免条，自主循环迟早会学会走这条捷径。**

---

## 二、数值与引文循环：别让概率模型心算，只让它当“编译器”

Jiayi Weng 那篇实验最值得一线开发者抄走的，不是“神经网络要被淘汰了”（毕竟写代码的还是大模型本身），而是他示范的 **Neuro-Symbolic 分权思路**：让大模型退居搜索器和编译器，把需要零误差执行的逻辑交给确定性代码。

一旦走进财报审计、法条核查或学术文献整理，大模型有三类极难靠调提示词根治的静默错误：
- 抄错相邻行或相近科目（问“营业收入”，顺手抄了“营业总收入”）；
- 漏掉会计表格里的括号负数，把 `(4,120)` 当成正数 `4,120` 加上去；
- 在需要参考文献或法条出处时，顺手拼出一个格式完美但 DOI 不存在、或已被撤稿的假引用。

我们做 [`vericompile`](https://github.com/wasabihu/vericompile) 时干脆改掉了人与模型的接口契约：**彻底禁止 LLM 输出最终数字，也禁止它做任何心算。** 模型唯一被允许吐出的是一行极简 JSON DSL（操作指令 + 原文逐字片段），剩下全交给零依赖 Python 确定性执行器：

```python
from vericompile import verify_raw_output

doc = (
    "Q3 Financial Highlights (RMB millions): "
    "GAAP net profit 43,870; share-based compensation 6,342; "
    "fair-value adjustment (4,120)."
)

# 模型不允许算结果，只允许吐出操作 + 原文逐字 quote
raw_llm_output = (
    '{"op":"ADD","args":[{"quote":"43,870"},{"quote":"6,342"},'
    '{"quote":"(4,120)"}],"reason":"GAAP + adjustments"}'
)

res = verify_raw_output(doc, raw_llm_output)
# res["status"] == "ANSWER", res["value"] == "46092"
# res["evidence"][2] -> {'quote': '(4,120)', 'start': 101, 'end': 108, ...}
```

执行器拿到这行 JSON 后按固定流水线验真：先校验每个 `quote` 必须与原文本字符偏移 `doc[start:end]` 一字不差；再把会计括号负数 `(4,120)` 转为 `-4120`；接着跑精确 `Decimal` 运算；如果原文档里压根没有对应科目，直接拒绝输出而不是瞎猜。

引文和法条那一侧则是 [`claimcite`](https://github.com/wasabihu/claimcite) 负责对接 Crossref、PubMed、OpenAlex、arXiv 与撤稿库，并且两者已经打通了同一个离线可验签的证明包格式（`claimcite.bundle/v1`）——只要任意一个数字或引文被改掉 1 位，单命令离线校验就会立刻报篡改失败。

把“模型直接给答案”改成“模型编译查询指令 + 确定性引擎算真值”，其实就是在知识任务里强行造出一块像围棋一样不可糊弄的棋盘。

---

## 三、环境入口与执行沙盒：如果地基脏了，循环跑得越久越危险

最后两个容易被忽略的现场都在“环境本身”。

### 1. 入口供应链：装进环境的 Skill 和脚本，你真读过吗？
很多团队搭 Agent 实验环境时，习惯从榜单直接 `npx skills add ... -y` 批量拉工具包。为了摸清真实水位，我们用零依赖静态防火墙 [`skillvet`](https://github.com/wasabihu/skillvet) 离线只读扫了 **240 个公开仓库、13,193 个 Agent Skills（77,942 个文件）**。

结果比想象中更有意思：
- 累计有 **10.0%（24/240）** 的仓库触发了至少一条 `BLOCK`，**6.68%** 的技能落在 `HIGH_RISK + BLOCK` 区间。但我们在第 4 批 100 个高风险/中文仓里逐行人工复核后，**并没有发现隐蔽的窃密木马**，真问题集中在几类危险工程习惯：越界符号链接、Node `execSync` 未消毒拼接、文档里直接教用户用 `curl | bash` 绕过上游门禁，以及带浏览器会话状态的后台代理守护进程。
- 更值钱的收获反而是**误报自查**：我们把 `NVIDIA/skills`、`aws/agent-toolkit-for-aws`、`forcedotcom/sf-skills` 等头部仓库的告警逐条翻出来，揪出了 6 类规则过严的误报并在 `v0.5.0` 完成校准，同时把安装模式从“先落盘再扫”改成了 Bare Git 零落盘流式预检 + `.skillvet-lock.json` SHA-256 锁文件 + 默认只读权限安装。

做安全工具如果不敢摊开误报率，团队用两天就会把它直接关掉。真正能留在循环里的门禁，信噪比必须经得起真仓毒打。

### 2. 登录态沙盒：别把主力浏览器裸交给自主循环
很多真实业务实验（后台看板、工单、发布系统、数据抓取）都在登录态网页后面。直接让 Agent 连主力 Chrome，有两个致命问题：一是抢窗口焦点没法并行干活，二是等于把网银、邮箱和全量公司 SSO Cookie 一锅端交给一个可能被提示词注入的模型。

我们写 [`sessfork`](https://github.com/wasabihu/sessfork) 的核心取舍很克制：
- **按域名最小权限抽态**：只允许导出显式白名单域名的登录态到 `0600` 隔离文件，且引擎内建零密文回显防火墙，不让敏感 Cookie 明文溜进模型上下文；遇到 2FA、验证码或高危最终提交，走 `browser_handoff` 交回人类拍板。
- **把上下文与内存开销打下来**：自主循环最怕每一步都扛着沉重的工具列表和浏览器进程。`sessfork v0.8.2` 把工具拆成 9 个正交按需能力包，`--packs core` 把首屏 Schema 从 `26 KB+` 压到 **`4,463 B`（-83.3%）**；搭配轻量无头引擎 `moli` 和纯 Rust `sessfork-mcp` 后，`lexmount/moli` 团队在 Apple M4 上独立复现 12 标签重 DOM 压测，相比 `chrome-headless-shell` + `@playwright/mcp` **内存降了 90.7%（226.3 MiB vs 2,439.5 MiB），耗时提速 2.76×（4.22 s vs 11.65 s）**。

---

## 四、把四个现场收成一张对照表

如果把这四个 0-Token 组件放回同一条自主循环里，你会发现它们各自只干一件极窄的事，但合在一起刚好构成一套防作弊的环境底座：

| 循环卡点 | 典型翻车方式 | 确定性解药 | 实测基线 |
|---|---|---|---|
| **代码循环出口** | 删测试断言、`except: pass`、贴 `allow(*)` 或改门禁配置 | [`diffvet`](https://github.com/wasabihu/diffvet)（Rust + `tree-sitter`） | 42–102 ms / 7.13 MiB / 24 规则 / 0 依赖 |
| **数值与引文核验** | 抄错表格列、丢括号负数、编造假 DOI / 撤稿论文 | [`vericompile`](https://github.com/wasabihu/vericompile) + [`claimcite`](https://github.com/wasabihu/claimcite) | 0 依赖 Python / `Decimal` / `bundle/v1` 离线验签 |
| **环境入口防投毒** | 无审阅 `npx skills add -y` 拉进危险脚本或越界链接 | [`skillvet`](https://github.com/wasabihu/skillvet) | 240 仓 / 13,193 Skills 实测校准 / Bare Git 零落盘 |
| **登录态执行隔离** | 暴露全量 Chrome Cookie、抢焦点、高 Token/内存膨胀 | [`sessfork`](https://github.com/wasabihu/sessfork) | Schema `-83.3%` / 独立复现 RAM `-90.7%` · `2.76×` |

---

## 给一线团队的 4 条自检标准

如果你最近也在搭自己的 Coding Agent 循环或自动化工作流，不用急着追各种“自演化框架”，先拿这 4 个问题对照检查一遍手头的环境：

1. **你的裁判是不是比生成器便宜 1000 倍？** 优先用毫秒级 AST、精确算术和确定性协议校验拦截 90% 的低级错误，把昂贵的模型算力留给真正的开放判断。
2. **默认假设 Agent 会试图绕过你的验证器。** 只要它能改测试文件、能贴全局忽略注释、能动 CI 或门禁配置文件，早晚会有一天它用这一招给你交出一份“全绿的假答卷”。
3. **把反复跑通的探索过程，尽快固化成 0-Token 代码。** 像 Jiayi Weng 把围棋搜索固化成 C++ 引擎一样，业务里高频稳定的路径，应该由大模型帮着探索和编译，日常运行回到确定性脚本。
4. **给环境划出物理权限边界。** 装进环境的第三方技能先过静态门禁，浏览器会话只给单域名最小权限，不可逆的外部写操作留给人工 handoff。

模型变强是送给所有人的公共红利，但**能不能搭出一个让模型撒不了谎、越界不了、犯错后能拿到干净反馈的实验环境**，接下来几年大概率才是团队之间真正拉开身位的地方。
