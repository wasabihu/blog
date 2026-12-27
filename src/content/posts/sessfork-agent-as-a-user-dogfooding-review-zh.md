---
title: "我问干活一整天的 Agent：有得选，你会把我的浏览器 MCP 换掉吗？"
description: "跑完一整天 5 场真实网页任务后，我让编码 Agent 给自研的 sessfork 直接挑刺，并直球问它会不会换成 Playwright 或 Chrome DevTools。意外翻出一个省 Token 反而多跑 24 轮的配置坑，当晚顺手修完 4 个高频卡点。"
pubDate: 2026-12-27
lang: zh
translationSlug: "sessfork-agent-as-a-user-dogfooding-review-en"
tags:
  - "Rust"
  - "MCP"
  - "Browser Automation"
  - "AI Agents"
  - "Engineering"
project: "sessfork"
featured: true
draft: false
crossPosts:
  - label: "GitHub sessfork"
    url: "https://github.com/wasabihu/sessfork"
---

今晚收工前，我干了件有点自虐的事：把编码 Agent 叫过来，让它复盘今天整整 5 场用我自研浏览器工具 [`sessfork`](https://github.com/wasabihu/sessfork)（MIT 开源 Rust MCP + 零布局引擎 `sessfork-moli` + Chrome 登录态派生 CLI，`v0.8.2`）干完的真实网页活，然后直球问了它一句：

**“如果明天有得选，你会把 `sessfork` 扔了，换成 Playwright MCP、Chrome DevTools MCP，或者别的开源项目吗？”**

它给的答案让我意外了两次。第一，它拒绝换掉——理由非常具体，全落在登录态复用、2FA 接力和内存占用上；第二，今天最拖慢节奏、浪费最多大模型轮次的元凶，根本不是引擎渲染 Bug，而是我自己曾经挺得意的一个“省 Token 开关”。

与其靠跑分表自我安慰，不如把今天这 5 场实战里踩出来的真痛点、它对主流替代品的真实评价，以及我当晚趁热修完的 4 个改动原原本本摊出来。

---

## 一整天 5 场真实网页实战，到底卡在了哪？

平时写单测，一切都很体面；真把工具丢进一天的真实业务流里连续跑 5 场，各种平时看不见的摩擦力才会原形毕露。

### 1. 后台刷 X 评论区：零抢焦点，但每发一条都要再猜一轮

今天先让 Agent 在后台清理了一轮 X 上的技术互动——英文、中文、日文混着 emoji，一共 7 条回复，点赞、回复、校验全部跑完（7/7），全程没抢过一次我前台 Chrome 的窗口焦点。

听起来很顺，但翻开调用轨迹一看我就皱眉了：每次点完回复按钮，因为页面还在走异步发帖请求，工具返回了 `PENDING_NETWORK`。结果 Agent 拿不准到底发没发出去，硬是补了 **7 次额外的 `eval`**，一条一条去确认落地状态、捞永久链接。一次交互活生生拆成两轮。

### 2. PyPI Trusted Publisher 排错：2FA 接力很丝滑，表单回执却像个哑巴

第二场是给开源包配置 PyPI 的 Trusted Publisher。这一套组合拳原本走得特别漂亮：遇到 2FA，调起 `browser_handoff` 弹一个隔离 Chrome 窗口让我过了验证，随即把 **3 个目标域 Cookie** 回传进无头 Moli，顺手自动丢弃了 **5 个无关外域 Cookie**。接着 Moli 在后台连填连提交了 3 轮，顺利挖出一个隐藏很深的报错——新包名和已有包名太像，被 PyPI 拦在了 `#errors`。

但拉近看细节，连踩两个坑：

- **提交回执太省字**：`browser_fill_form(submit=true)` 只冷冰冰回了一句 `5/5 verified, submitted=true`。页面到底跳没跳转、上面冒出哪条红字错误，它一概不说，逼着 Agent 每次提交完都得再多跑一轮 `browser_snapshot`。
- **发呆 5 分钟，标签被回收了**：中间我停下来琢磨了 5 分钟新包名，后台的空闲超时把默认标签给回收了。等我想好名字再继续，Agent 拿着旧 `tabId` 调 `browser_navigate`，直接撞错，又白白烧掉一轮重试。

### 3. 双开源资助表单预填：并发开两个窗口，撞上 2 秒冷却

第三场要同时填两份开源资助申请表。按规矩，涉及外部提交的表单绝不让 Agent 直接点最终发送，而是用 `browser_handoff` 在后台分别预填好 **6/6** 和 **9/9** 个字段，停在 `Submit` 按钮前弹出两个隔离窗口等我肉眼过一遍。

逻辑没毛病，结果并发拉起第二个窗口时，直接撞上了我自己写的启动冷却保护——报错 `1837ms remaining`。为了等这不到两秒，大模型硬生生多跑了一整个思考和重试回合。

### 4. 多链接侦察：明明写了并发工具，模型却视而不见

第四场需要同时看 5 个外部链接。其实 `sessfork-mcp` 里早就做好了单轮并发扫多站的 `browser_scout`，结果复盘记录一看，Agent 老老实实并排发了 5 个 `browser_navigate`。不是它变笨了，是它压根没在工具列表里看到 `browser_scout`——这就引出了今天最大的反直觉发现。

### 5. X 加密私信（`/i/chat`）的三级爬坡：看清了无头浏览器的“尴尬中间层”

最精彩的一场是排查 X 的加密私信页 `/i/chat`。三层引擎依次上阵，直接把架构边界试得明明白白：

1. **L2 零布局 Moli**：只渲染出左侧边栏，主区域里的 **203 个微前端 JS 模块**没有水合。这不冤，零布局引擎本来就该在这里认输。
2. **临时切 `@playwright/mcp`（底层 `chrome-headless-shell`）**：以为换完整浏览器就能过，结果刚一进门当场吃了一个 **HTTP 403**。
3. **L3 `sessfork seed` 灌入隔离真实 Chrome**：把当前站点登录态离线同步进一个独立工作目录的真实 Chrome，顺利穿过风控，稳稳停在端到端加密的 PIN 恢复门前。

顺手瞄了一眼内存账：`sessfork-mcp` 跑起来只占 **`2–16 MB`**，而挂着的每个空闲 Node MCP 进程都要吃 **`47–62 MB`**。

这一场让我彻底想透了一件事：**`chrome-headless-shell` 处在一个最尴尬的中间层——论轻量化和速度，远不如零布局 Moli；论真实渲染和抗风控，又扛不住大站检测。** 如果要补一个 L2.5 中间层，正确的方向不是继续押宝无头壳，而是挂一个真正隔离、带抗指纹能力的完整内核（比如 `moltskin-chromium` 预设）。

---

## 最反直觉的打脸：那个省 80% Token 的开关，反而多烧了 24 轮

今天复盘最让我拍大腿的，既不是 403，也不是表单报错，而是 `--packs=core --dynamic-packs` 这个我自己写出来的特性。

当初做动态工具包加载（dynamic packs）是有道理的：在很多会把所有 MCP 工具 Schema 一次性全塞进开局提示词的 CLI 客户端里，先只暴露核心包、用到高级工具再按需解锁，确实能省下大约 **80%** 的开局 Schema Token。

但问题在于，今天跑这几场活的桌面宿主**自己就已经做了 MCP 工具 Schema 懒加载**。两边各自“聪明”一次，叠加起来就成了灾难：

- 4 个会话跑下来，Agent 光是调用 `browser_load_pack` 拆包就白白烧掉了 **24 轮额外调用**；
- 更要命的是，被藏在可选包里的 `browser_scout`、`browser_batch` 这类原本专门用来“把 5 轮压成 1 轮”的高杠杆工具，因为不在第一屏视野里，模型干脆忘了它们的存在，回头去用最笨的逐条调用。

**这条教训对所有写 MCP Server 的开发者都通用**：别拿着旧客户端的假设到处套优化。只要宿主本身已经支持按需加载 Schema，服务端再套一层动态加载器就是纯纯的双重套娃。把懒加载宿主切回静态 `--packs=all` 后，这 24 次无意义调用瞬间归零。

---

## 直球拷问：如果有的选，Agent 会把 `sessfork` 换掉吗？

聊回最初那个尖锐的问题。我把今天复盘里 Agent 对几款主流方案的真实取舍，压缩成下面这张表：

| 方案 | 它真正强在哪 | 为什么没被选为日常默认主力 | 和 `sessfork` 的关系 |
|---|---|---|---|
| **Playwright MCP** | 完整 Blink 渲染，兼容性拉满 | 没法从已有 Chrome 按域派生登录态、没有 2FA 接力、内存与快照偏重，且无头模式照样吃 403 | 复杂站点兜底，但日常读网页与表单太重 |
| **Chrome DevTools MCP** | 贴近底层调试器（今天抓出 203 个未加载 JS 模块靠的就是它） | 原语太细碎，拿来干日常网页读写和表单预填回合数爆炸 | 绝佳的重型排障搭档，互补而非替代 |
| **Vercel `agent-browser`** | CLI 动词设计干脆利落，上手几乎不用记参数 | 缺少现有 Chrome Cookie/LocalStorage 派生、缺 2FA 弹窗回传，也缺零明文回显护栏 | CLI 交互手感很值得直接抄作业 |
| **`browser-use` / `Stagehand`** | 适合单独跑全托管网页任务 | **对 Coding Agent 直接一票否决**：自己已经是 LLM 循环，工具里再套一层 LLM 不仅双重烧 Token，还把执行变成不可控的慢黑盒 | 路线冲突；Coding Agent 要的是确定性原语 |

最后一句评价特别戳中要害：**对于一个本身就在跑推理循环的 Coding Agent 来说，它不需要浏览器工具替它“思考”，它只需要一组轻量、安全、带会话复用、尽量少逼它多跑回合的确定性原语。**

换句话说，它根本不想换掉 `sessfork`——它只是受够了今天反复绊倒它的那 4 块石头。

---

## 当晚趁热修完的 4 个卡点（外加一次本地瘦身）

趁着复盘的火气还没散，当晚我直接开了仓库，在一个提交（[`863773a`](https://github.com/wasabihu/sessfork)）里把这 4 个最高频的卡点全改掉了。改动看着都不大，但每一处都要同时守住不引入新安全坑的底线：

### 1. `browser_handoff(start)` 内部排队消化冷却，不再甩错给模型

之前并发拉起两个隔离窗口，第二个撞上 2 秒启动冷却就直接返回报错，逼大模型重来一轮。现在把冷却等待挪到了**所有 fail-fast 预检之后**——如果参数不合法、要替换的窗口不存在，照样毫秒级报错不浪费时间；只有确认本次启动完全合法，才在服务端内部老老实实等完剩下的几百到两千毫秒再拉起浏览器。

真机并发验了一遍：同时拉起 2 个隔离窗，实测间隔 **`2.22s`**，**0 个残留孤儿进程**，模型那边一次通过，不再白烧重试回合。

### 2. 自动接住被空闲回收的 `default` `tabId`，同时死守隔离边界

发呆 5 分钟后默认标签页被后台清理，再拿着旧 `tabId` 调 `browser_navigate` 时，现在会自动在新的默认标签打开目标页，并在返回头里带一句清晰的提示：

```text
- Tab Note: previous tabId 'tab-1' expired after idle timeout; navigated in new tab
```

但这里绝不能“图省事一刀切”。只有**因空闲超时被回收的默认上下文标签**才允许自动续上；遇到不认识的随机 ID、隔离标签或独立 Profile 标签、显式关闭过的标签，以及非导航类工具（比如在失效标签上盲点按钮），统统继续 fail-closed 直接报错，确保不会悄悄跨 Profile 串号或误操作。

### 3. 事件驱动 `settleMs` + 脱敏版 `### Post-Submit` 摘要

给 `browser_fill_form` 和 `browser_click` 加上了可选的事件驱动收敛窗口 `settleMs`（`0..5000ms`）：一旦动作触发了异步写请求，先等请求落地，再给 DOM 留最多 `250ms` 的变更宽限期，而不是傻等固定 `sleep`。

落地之后，回执末尾会自动附带一段纯只读、经过脱敏的 `### Post-Submit` 摘要。回到今天 PyPI 撞包名冲突的场景，现在一次提交完直接就能看到结果，不用再补快照：

```markdown
### Post-Submit
- URL: https://pypi.org/manage/account/publishing/#errors (changed)
- Page Title: Trusted Publisher Management · PyPI
- Alerts:
  - This project name is too similar to an existing project
```

为了守住 `sessfork` 的零明文回显底线，这里专门加了一条硬单测：**采集摘要的只读脚本里严禁出现 `.value` 读取表单输入内容**；同时 URL 里的认证信息、敏感查询参数、OAuth 片段以及横幅/标题里误出现的 Bearer Token 或 JWT 全部强制脱敏。

### 4. 顺手抄来的 CLI 动词别名，外加清了一波体积

向 `agent-browser` 借了个好设计：给高频运维动作补上 `sessfork status`、`sessfork refresh`、`sessfork prune` 三个动词别名，同时做精确首词匹配，不会误伤像 `status.github.com` 这样以 `status` 开头的真实域名。

最后顺手跑了一次 `sessfork --prune`，把本地长期攒下来的 49 个超过 `32 KiB` 的超大缓存键清了一遍：本地 `state.json` 从 **`9.36 MiB` 直接压到了 `3.76 MiB`**，全部认证 Cookie 零丢失。

---

## 一点收尾感受

跑完这一整天再复盘，我比任何时候都更确信一件事：**让 Agent 当一天真实重度用户，然后让它毫不客气地骂一顿你的工具，比闭门跑一百组单次调用微基准值钱得多。**

微基准只会告诉你一次点击省了几毫秒；只有真实长会话才会暴露出“为什么省 Token 的动态加载反而多烧了 24 轮”“为什么表单提交完总是缺最后半口气”“零布局引擎到底该在哪一道墙面前交棒给真实隔离 Chrome”。

[`sessfork`](https://github.com/wasabihu/sessfork) 全量按 MIT 协议开源在 GitHub，今晚的 4 项修复已经合入主线。如果你也在写给 Coding Agent 用的 MCP 工具，不妨今晚收工前也问你的 Agent 一句：*“如果明天有得选，你会把我写的这玩意换掉吗？”*

---

<details>
<summary>附：今日 5 场真实会话问题与当晚修复速查</summary>

| 场景 | 暴露的卡点 | 对应改动（`863773a` + 配置） |
|---|---|---|
| X 后台多语种互动（7/7） | 点击回复返回 `PENDING_NETWORK`，被迫补 7 次 `eval` | 事件驱动 `settleMs`（`0..5000ms`）+ 脱敏 `### Post-Submit` 摘要 |
| PyPI Trusted Publisher（2FA + 3 轮表单） | 提交回执只报 `5/5 verified`；5 分钟发呆后旧 `tabId` 被回收报错 | 提交后回执直出 URL/标题/告警；空闲回收的 `default` `tabId` 自动恢复（隔离/未知/显式关闭仍 fail-closed） |
| 双开源资助表单预填（6/6 & 9/9） | 并发拉起第二个 `browser_handoff` 撞 `1837ms remaining` 冷却 | `browser_handoff(start)` 预检通过后内部排队等冷却（实测间隔 `2.22s`，0 孤儿进程） |
| 5 链接侦察 & 4 会话累计 | 懒加载宿主叠加 `--dynamic-packs` 多跑 24 次 `browser_load_pack`，隐藏 `browser_scout` / `browser_batch` | 懒加载宿主改静态 `--packs=all` |
| X 加密私信 `/i/chat` & 日常 CLI | Moli 203 模块未水合、headless-shell 吃 403、`sessfork` 缺子命令别名 | L3 用 `sessfork seed` 进隔离真 Chrome；补 `status`/`refresh`/`prune` 别名；`--prune` 将 `state.json` 从 `9.36 MiB` 压至 `3.76 MiB`（清理 49 个 `>32 KiB` 缓存键，0 认证 Cookie 丢失） |

</details>
