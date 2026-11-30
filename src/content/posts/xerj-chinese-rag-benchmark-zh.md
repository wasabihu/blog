---
title: "给 19.4k★ Rust AI 搜索引擎 XERJ 做中文 RAG 评测：不改底层代码，如何把 R@3 从 22.2% 拉到 91.1%"
description: "最近在调研适合本地 AI Agent 使用的轻量级检索引擎时，重点实测了 GitHub 上 19.4k★ 的 Rust 单二进制搜索引擎 XERJ（一个二进制同时提供 ES 兼容 API、本地 BM2"
pubDate: 2026-11-23
lang: zh
tags:
  - "XERJ"
  - "RAG"
  - "CJK Search"
  - "Benchmarks"
project: "vericorpus"
crossPosts:
  - label: "GitHub vericorpus"
    url: "https://github.com/wasabihu/vericorpus"
  - label: "掘金原文"
    url: "https://juejin.cn/post/7710636227041853450"
---
最近在调研适合本地 AI Agent 使用的轻量级检索引擎时，重点实测了 GitHub 上 19.4k★ 的 Rust 单二进制搜索引擎 **[XERJ](https://github.com/xerj-org/xerj)**（一个二进制同时提供 ES 兼容 API、本地 BM25/混合检索和 MCP Server）。

英文代码和英文文档的体验非常顺滑，但当我把真实业务里最硬核的三类中文/双语文档——**中国现行法律法规、美股/港股财报与招股书、以及临床试验三线表**——灌进去跑了一轮零泄漏端到端 RAG 基准测试后，发现默认词法检索直接掉到了 **`R@3 = 22.2%`**。

花了一周把踩到的坑逐一定位、写了零依赖客户端检索适配层与 PDF 表格几何修复器，把 **`R@3` 拉到了 `91.1%`**、**端到端 Oracle 达成率从 `5.3%` 拉到 `97.4%`**。最终把实测报告（[`xerj-org/xerj#3371`](https://github.com/xerj-org/xerj/pull/3371)，官方已单独开 Issue `#3377` 跟进内核改进）和两座纯文本合规语料仓（[`#3372`](https://github.com/xerj-org/xerj/pull/3372)）都成功合进了官方主库，并把整套工具包开源为 **[VeriCorpus v0.1.0](https://github.com/wasabihu/vericorpus)**（`Apache-2.0`，核心零第三方依赖）。

把这轮实测数据和三个中文 RAG 高频踩坑点整理出来，给同样在做本地 RAG / 金融法律检索的同行参考。

---

### 一、先看硬核实测结果（33,575 分块混合库，60 题零泄漏基准）

所有评测均在完全隔离的临时 `xerj v1.0.0-rc.101` 节点（关闭查询缓存 `XERJ_DISABLE_QUERY_CACHE=1`）上完成，单命名空间写入 208 份合规文档、共 **33,575 个分块**（建索耗时 9.2 秒），覆盖 20 道 SEC 财报/XBRL 保留题、10 道 ARM 招股书题、15 道中国法规题和 15 道硬拒答陷阱题：

| 评测分支 (Arm) | R / W / N | Net (`R - 2W`) | Oracle 达成率 | 证据块 `R@1 / R@3 / nDCG@3` |
| :--- | :---: | :---: | :---: | :---: |
| **Oracle 上限（给定真值段落）** | `52 / 7 / 1` | **38** | `100.0%` | — |
| **Native XERJ 默认 BM25 Top-3** | `24 / 11 / 25` | **2** | `5.3%` | `0.1778 / 0.2222 / 0.2029` |
| **VeriCorpus (`query_cn`) Top-3** | `49 / 6 / 5` | **37** | **`97.4%`** | **`0.7778 / 0.9111 / 0.8561`** |

- 4,000 次配对 Bootstrap 净分差 `ΔNet = +35`（95% CI `[15.0, 55.0]`），文档级 `R@3 = 97.78%`。
- 在 24 题跨领域基准（7,022 分块）和 32 题一级市场招股书基准（15,194 分块）中，**无中生有陷阱题的严格 0 误召拒答率均从 `0/4`（默认每次误召 15–3,319 条）提升至 `4/4 (100%)`**。

---

### 二、实测踩出的 3 个中文 / 金融 RAG 真实硬伤

#### 1. 阿拉伯数字 vs 中文数字法条错排
中国法律原文写的是「第一百四十七条」，但用户和 Agent 提问时 90% 会写「第147条」或「147条」。在未做中文数字规范化的词法索引里，搜 `第147条` 往往完全排不进 Top-3。

#### 2. 港股简繁断链 + 港交所 PDF 的 CMap 错字
- 跨市场查港股公告时，简体「注册制」和繁体「註冊制」在纯词法层面完全断链；如果做粗暴的全表简繁映射，又容易误伤「制造/製造」等不同语境词。
- 真实财报 PDF 的脏数据更致命：不仅常见跨行断小数点（`39.\n9 亿美元`、会计负数 `(\n1,234.5)`），腾讯 `0700.HK` 等港交所繁体 PDF 还存在经典的 CMap 映射错字——**日期里的「月」被抽成「尸」**。
- 我们在纯标准库 `pdf_table_fix` 中实现了严格限定月份/日期上下文的 CMap 修复（腾讯单份季报直出「月」**341 处**、「尸」残留 **0 处**，同时保证「尸检」等医学词 100% 原样保留），并结合可选几何坐标重建模块在 400+ 份 A 股/港股财报与招股书中累计重建 **9,720 张标准 Markdown 表格**。

#### 3. 中文单字过召回导致「无中生有」问题疯狂出候选
默认单字/宽泛 `multi_match` 遇到库里根本不存在的问题时，只要沾上「公司」「规定」「年度」这类高频字，就会吐出几十到上千条弱相关分块——大模型一旦拿到满屏似是而非的片段，幻觉率就会飙升。通过显式锚点词与严格词组约束，我们在两套基准里都把陷阱题误召直接压到了 `0`。

---

### 三、开源出来的三样东西（均已通过许可证与零泄漏审计）

为了不污染任何底层引擎代码，也方便直接复用到任意 Elasticsearch 兼容引擎和 RAG 管线，我们把全部组件和语料拆成三个仓库公开：

1. **工具包与评测框架：[`wasabihu/vericorpus`](https://github.com/wasabihu/vericorpus)**（`Apache-2.0`）
   - 核心包 `import vericorpus` **100% Python 标准库零第三方依赖（`dependencies = []`）**，包含 `query_cn` 双语检索适配器、`compliance` 许可证与 `pathgate` 安全门禁、纯文本 `normalize_cell` / `repair_hkex_cmap` 修复器及全部离线评测脚本。
   - 需要本地解析原始 PDF 坐标时才通过可选扩展 `pip install 'vericorpus[pdf]'` 按需加载 `PyMuPDF`（把 `AGPL-3.0` 依赖彻底隔离在核心包之外）。
2. **纯文本中国现行核心法规仓：[`wasabihu/corpus-cn-statutes`](https://github.com/wasabihu/corpus-cn-statutes)**（`CC0-1.0` / 著作权法第五条公有领域，已合入 XERJ `#3372`）
   - 29 部中国现行民商法、公司法、证券法及资本市场法规，按实质条文拆分为 **3,204 个独立单条 Markdown 文件**（100% 字节守恒 + `MANIFEST.tsv` SHA-256 校验）。
3. **临床试验定量三线表仓：[`wasabihu/corpus-clinical-trials`](https://github.com/wasabihu/corpus-clinical-trials)**（US NIH/NLM 公有领域 + Europe PMC `CC-BY-4.0`，已合入 XERJ `#3372`）
   - 55 篇临床试验定量结果记录、共 **271 张标准 Markdown 管道表格**，逐条保留真实作者、DOI/PMCID 与许可 URI。

---

### 四、30 秒本地验证

```bash
git clone https://github.com/wasabihu/vericorpus.git
cd vericorpus
PYTHONPATH=src python3 -m unittest discover -s tests -v
```

> 免责声明：所有法规、财报与临床数据仅用于信息检索基准测试与文档核验技术研究，不构成任何法律、投资或医疗建议。

如果你也在折腾中文/双语 RAG、金融 PDF 表格抽取或本地 Agent 检索引擎，欢迎来仓库提 Issue 或交流踩坑经验：https://github.com/wasabihu/vericorpus
