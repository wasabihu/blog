---
title: "受够 AI 浏览器抢焦点：开源了纯 Python 零依赖工具 sessfork，一键将 Chrome 登录态分叉到无头 Playwright MCP"
description: "平时用 Claude Code / Cursor / Antigravity 搭配 Playwright MCP 帮我干活时，一直被一个很烦的问题卡住： 开全新无头浏览器：每次都要重新登录，SSO、2"
pubDate: 2026-11-20
lang: zh
tags:
  - "sessfork"
  - "Playwright"
  - "MCP"
  - "Chrome"
project: "sessfork"
translationSlug: "sessfork-chrome-session-fork-en"
coverImage: "/images/architecture-zh.svg"
crossPosts:
  - label: "GitHub sessfork"
    url: "https://github.com/wasabihu/sessfork"
  - label: "掘金原文"
    url: "https://juejin.cn/post/7710140388782374950"
---
平时用 **Claude Code / Cursor / Antigravity** 搭配 Playwright MCP 帮我干活时，一直被一个很烦的问题卡住：

- **开全新无头浏览器**：每次都要重新登录，SSO、2FA、扫码折腾半天；
- **直接接管本机 Chrome**：AI 一操作就把浏览器窗口强行抢到前台、乱切标签页，写代码或看文档直接被打断，还把主浏览器里其他无关标签页和隐私全暴露给 Agent。

忍不了自己写了个纯 Python 标准库的轻量开源小工具 **[sessfork](https://github.com/wasabihu/sessfork)**（MIT 协议，零第三方运行时依赖），把“前台浏览窗口”和“浏览器登录态”彻底拆开。

- GitHub 仓库：https://github.com/wasabihu/sessfork
- 交互式图文原理页：https://wasabihu.github.io/sessfork/

---

## 核心原理：无锁快照 + 最小权限分叉

`sessfork` 只需一行命令，在后台完成四件事：

1. **无锁快照 Cookies 与 LocalStorage**：对正在运行的 Chrome / Arc / Brave / Edge 做无锁快照，同时读取 SQLite `Cookies` 与 LevelDB `Local Storage/leveldb`（针对现代 SPA / JWT 站点，内置了 LevelDB 的 MVCC 墓碑消解）；
2. **原生内存解密**：纯 Python 标准库调用系统原生能力在内存中完成解密，零第三方依赖；
3. **显式域名白名单隔离**：只提取你明确指定的域名（例如 `sessfork github.com linear.app`），以 `0600` 权限原子写入标准 Playwright `storageState` 文件；
4. **一键配置后台无头 MCP**：自动检测本机已安装的 Claude Code / Cursor / Antigravity，注册后台无头 Playwright MCP（`sessfork-browser`）并写入全局 Skill，后续新增域名支持毫秒级免重启热加载。

---

## 10 秒上手

支持通过 `uvx` 免安装试跑：

```bash
uvx --from git+https://github.com/wasabihu/sessfork sessfork github.com
```

或者一键自动配置本机 AI 编程工具的 MCP 与全局 Skill：

```bash
curl -fsSL https://raw.githubusercontent.com/wasabihu/sessfork/main/install.sh | bash
```

配置完成后，平时直接用自然语言让 AI 去后台操作即可，例如：

> “用 `sessfork` 把我 Chrome 里的 `github.com` 登录态分叉到 `sessfork-browser`，在后台无头浏览器里帮我看下未读通知和失败的 PR 检查，别切换我前台浏览器。”

---

## 和 AI 专属桌面浏览器（如 ego-lite）有什么区别？

发社区时不少朋友问起和 `ego-lite` 这类 AI 专属浏览器的差异，两者的定位其实很互补：

1. **不用换浏览器**：AI 专属浏览器本质上是一套独立的 Chromium 桌面应用，需要额外安装维护或迁移 Chrome 数据；`sessfork` 是零依赖小 CLI，继续用你原本的原生 Chrome / Arc / Brave / Edge 即可。
2. **按域名白名单最小权限隔离**：很多人不敢把主 Chrome 里的网银、主邮箱、公司内网和全部标签页整套交出去；`sessfork` 默认只放行你显式指定的 1~2 个域名，单向快照、其余站点对 Agent 完全不可见。
3. **兼容标准 Playwright 生态**：产出标准 Playwright `storageState`，除了无缝对接官方 `@playwright/mcp`，平时自己写 Playwright 调试或自动化脚本也能直接拿来用。

如果你喜欢可视化看 Agent 操作或常遇到必须有头通过的强风控页面，AI 专属浏览器很省心；如果你只想留一个原生 Chrome，且希望按最小权限给后台无头 Agent 放行指定域名，`sessfork` 会更轻、边界更干净。

---

## 安全边界说明

- 默认**必须显式传入域名白名单**，不默认全量导出；
- macOS 读 Cookie 时会弹一次系统钥匙串确认（纯 `localStorage` JWT 站点加 `--no-cookies` 可全程零弹窗）；
- 随时运行 `sessfork --clear` 即可彻底清理全部本地会话快照。

项目目前已在 GitHub 开源（MIT），欢迎试用和拍砖：https://github.com/wasabihu/sessfork
