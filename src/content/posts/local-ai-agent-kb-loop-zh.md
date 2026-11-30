---
title: "我用 Rust + Python 拼了一套完全本地、零云端、可逐字验真的 AI Agent 知识库闭环（开源）"
description: "用 Rust + Python 拼出一套完全本地、零云端的 AI Agent 知识库闭环：sessfork 无头脱敏采集，kbwall 只读 MCP 检索，claimcite 逐字验真。"
pubDate: 2026-11-27
lang: zh
tags:
  - "Rust"
  - "RAG"
  - "kbwall"
  - "claimcite"
  - "Local-First"
project: "kbwall"
coverImage: "/images/architecture-zh.svg"
crossPosts:
  - label: "GitHub kbwall"
    url: "https://github.com/wasabihu/kbwall"
  - label: "GitHub claimcite"
    url: "https://github.com/wasabihu/claimcite"
  - label: "掘金原文"
    url: "https://juejin.cn/post/7712401834216980521"
---
做本地 AI 知识库和 Agent 工具链这半年，踩过三个最痛的坑：

1. **采集登录态页面**：要么抢前台 Chrome 窗口焦点，要么把 Cookie / Token 一起抓进本地笔记造成泄露；
2. **让 Agent 查知识库**：把搜索服务直接暴露给 Agent 风险太大，写/删/越权接口和几十 MB 的运行时依赖都不让人省心；
3. **模型引用幻觉**：RAG 明明检出了原文，模型总结时还是会把数字、条款或年份写错一位。

这周把四个独立开源工具用一条标准协议 `xerj://<index>/<doc_id>#b=<start>-<end>&f=<field>` 彻底串成了端到端闭环：

```text
sessfork v0.2.1 ──► XERJ + kbwall v0.2.0 ──► claimcite v0.7.0
│                   │                        └─ 零依赖逐字核验引用与字节跨度
│                   └─ ~1 MB 只读 Rust MCP 防火墙 · 毫秒级混合检索 · 输出 xerj:// 证据链接
└─ 无头复用 Chrome 登录态（不抢焦点）+ 写入前自动脱敏 <REDACTED>
```

## 四个核心组件（全部开源，可独立拆开使用）

### 1. 采集层：`sessfork v0.2.1`
零依赖复用本机 Chrome Cookie + LocalStorage 到后台无头浏览器（支持 Rust Moli 引擎与 Playwright 双引擎，不抢焦点），新增 `xerj-auth-ingest` 技能在写入磁盘前自动把敏感 Header/Token 清洗成 `<REDACTED>`。

- GitHub：https://github.com/wasabihu/sessfork

### 2. 检索防火墙：`kbwall v0.2.0`
单文件 ~1 MB 纯 Rust 只读 MCP 防火墙（`unsafe_code = "forbid"`、零 Tokio / 零 TLS），对接本地 XERJ / ES 兼容引擎，毫秒级混合检索并直接返回带字节偏移的 `xerj://` 证据 URI（GitHub Release 已带 5 平台预编译二进制）。

- GitHub：https://github.com/wasabihu/kbwall

### 3. 引用验真：`claimcite v0.7.0`
零外部依赖 CLI + MCP Server，原本支持 CrossRef / PubMed / arXiv / 网页引文核查，现在原生支持解析 `xerj://` 本地字节跨度——引文改错一个数字立刻返回非零退出码拦截。

- GitHub：https://github.com/wasabihu/claimcite

### 4. 开源纯洁净模型与签名语料（全部 0 私有数据）
- **双语金融/法规 384 维检索模型（MIT）**：兼容 XERJ Candle 与 ONNX，150 题实测混合检索 R@1 `92.0%` / R@5 `100%`
  https://huggingface.co/wasabihu/xerj-bilingual-fin-law-384
- **双语重排模型 `VeriCorpus-Reranker-0.6B`（Apache-2.0）**：240 组零泄漏盲测 Top-1 `1.0000` / StrictCal `0.9833`
  https://huggingface.co/wasabihu/VeriCorpus-Reranker-0.6B
- **30 天公开 SEC Form D Ed25519 签名样本包**：3,685 条首发披露 + 零依赖验签脚本 `verify_pack.py`
  https://github.com/wasabihu/vericorpus/tree/main/examples/formd-sample-30d

---

顺手也把纯浏览器本地的 PDF/DOCX 物理涂黑脱敏工具 **ZeroInk** 升级到了 v2（27 标签 83.75 MB INT4 ONNX 跑在浏览器 WebGPU/WASM 里，正文零上传）：https://zeroink.tidyuse.com

完整生态地图都在我的 GitHub 主页：https://github.com/wasabihu ，欢迎提 Issue、PR 或实测拍砖！
