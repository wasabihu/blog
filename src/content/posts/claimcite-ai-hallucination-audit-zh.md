---
title: "零依赖、可复现地抓出 AI 引文幻觉：从 4 类隐蔽学术造假到本地 xerj:// 字节跨度核验"
description: "拆解 claimcite v0.7.0 如何用纯 Python 3.10+ 标准库与确定性四态引擎（26/26 真实录制基准、0 误报错、182+ 离线单测 <1s）拦截 4 类静默 AI 引文幻觉，并将逐字核验延伸到 sessfork → XERJ + kbwall → claimcite 本地知识库闭环。"
pubDate: 2026-11-30
lang: zh
tags:
  - "claimcite"
  - "Python"
  - "MCP"
  - "Hallucination"
  - "RAG"
project: "claimcite"
translationSlug: "claimcite-ai-hallucination-audit-en"
featured: true
crossPosts:
  - label: "GitHub claimcite"
    url: "https://github.com/wasabihu/claimcite"
  - label: "交互式文档"
    url: "https://wasabihu.github.io/claimcite/"
  - label: "PyPI"
    url: "https://pypi.org/project/claimcite/"
  - label: "离线基准评测"
    url: "https://github.com/wasabihu/claimcite/blob/main/benchmarks/README.md"
---

AI 写的行业研报、健康科普甚至学术草稿里，最危险的幻觉往往不是“一眼假的胡说八道”，而是**格式工整、链接能打开（HTTP 200）、读起来头头是道的静默引文造假**。

普通的死链检查工具拦不住它——DOI 真的存在，只是对应的是另一篇毫不相干的论文；把文档丢给另一个大模型做“AI 审 AI”也靠不住——模型同样没有实时核验注册表元数据与撤稿状态的能力，还可能把真实存在的偏门文献误判成编造。

这篇文章拆解开源工具 **[`claimcite`](https://github.com/wasabihu/claimcite)**（`v0.7.0`，纯 Python 3.10+ 标准库、零第三方运行时依赖）的确定性核验设计：

1. 用**真实录制数据**复现 4 类最常见的静默 AI 引文幻觉，以及 `claimcite` 给出的逐行核查输出；
2. 解释为什么坚持 **0 运行时依赖** 与 **「误报比漏报更糟」四态判定模型**（`26/26` 离线真实录制基准、`0` 误报错、`182+` 离线单测 `<1s`）；
3. 展示如何把同样的逐字核验能力从公开学术库延伸到本地私有知识库（`sessfork` → `XERJ + kbwall` → `claimcite`），在不把私有文档写入磁盘缓存的前提下，离线校验 `xerj://` UTF-8 字节跨度；
4. 坦诚划清能力边界（`Not tested ≠ clean`）：哪些问题确定性工具解决得了，哪些绝不该假装能解决。

> 本文所有 CLI 输出、基准统计与 `xerj://` 核验结果均来自 `benchmarks/run.py`、`tests/fixtures/` 真实录制响应及本地回环 XERJ 实跑，零虚构数据，文末附一键离线复现命令。

---

## 一、AI 引文的 4 类静默失效模式（附实测输出）

在真实文档里，AI 生成引文最常踩进以下 4 种肉眼极难发现的坑。下面每一段核验输出，都来自 `claimcite` 对真实录制注册表响应（`tests/fixtures/` 中的 `53` 份原始响应文件）的离线回放结果。

### 失效模式 1：真 DOI 嫁接假论文与年份漂移（DOI “套壳”）

这是大模型最隐蔽的一类幻觉：模型记住了一串真实存在、高被引的 DOI，但把它贴到了自己编造或记混的标题、作者和年份头上。例如在仓库自带的 `examples/sample.md` 第 7 行，一段号称“2021 年绿茶降低中风风险队列研究”的引用，背后挂的 `doi:10.1016/s0140-6736(10)61388-8` 实际上是 2011 年《柳叶刀》关于二手烟全球疾病负担的论文——任何只查 HTTP 200 的脚本都会直接放行。

在离线基准集 `err_title_mismatch_doi` 的真实录制场景里，把真实 DOI `10.1007/s10654-019-00524-3` 错配成 `Tanaka H (2019). Deep Residual Learning for Image Recognition. Stroke.`，`claimcite` 会比对注册表标题并直接拦截：

```markdown
- **错误** · 第 1 行 · `doi:10.1007/s10654-019-00524-3`
  - Coffee consumption and all-cause and cause-specific mortality: a meta-analysis by potential modifiers. (2019)
  - 研究类型（PubMed 标注）：系统综述 / 荟萃分析
  - 标题与该编号对应的文献不符。登记的标题：Coffee consumption and all-cause and cause-specific mortality: a meta-analysis by potential modifiers.
```

注意一个克制的细节：如果论文标题完全对得上、只是年份对不上（例如 `warn_year_mismatch` 中把 2018 年 ASPREE 试验 `pmid:30221596` 写成 2024 年），`claimcite` 只会报 **警告** 而非 **错误**，而且对网络首发与印刷出版允许 `±1` 年容差：

```markdown
- **警告** · 第 1 行 · `pmid:30221596`
  - Effect of Aspirin on Disability-free Survival in the Healthy Elderly. (2018)
  - 研究类型（PubMed 标注）：随机对照试验
  - 年份不一致：文中 2024，登记 2018
```

### 失效模式 2：凭空捏造的 DOI / PMID / arXiv 编号（以及无编号“影子文献”）

模型非常擅长拼接出格式完全合法的假编号，比如 `doi:10.1001/jama.2022.99999`、`doi:10.9999/does-not-exist-claimcite`、`PMID: 99999999` 或 `arXiv:9912.99999`。

`claimcite` 并不是只查单一数据源：DOI 先走覆盖全球所有注册机构的 `doi.org/api/handles/` 句柄接口，再按顺序查询 PubMed、Crossref、OpenAlex 与 arXiv Atom 接口（原生识别 `10.48550/arXiv.*`）。只有当权威注册表**明确返回不存在**时，才报 **错误**：

```markdown
- **错误** · 第 1 行 · `doi:10.9999/does-not-exist-claimcite`
  - 编号不存在
```

更常见的是根本不写 DOI 的“裸参考文献”（如 `Carter M, Rivera L. (2024). Daily brisk walking reverses neuronal telomere shortening in sedentary adults...`）。`claimcite` 会自动识别 APA / Harvard / MLA / Vancouver / GB/T 7714 格式，按标题依次检索 Crossref 与 PubMed：

- 检索命中（如 `ok_unlinked_title_search`）→ 还原真实 DOI/PMID 后走完整元数据与引文核验；
- 两库均未检索到（如 `warn_unlinked_invented`）→ 报 **警告** 而非 **错误**（因为技术报告或改写过的标题也可能不在两库中）；
- 识别为书籍（如 `not_checked_book` 卡尼曼《思考，快与慢》）或中文文献（知网/万方无开放接口）→ 诚实标为 **未核查**，绝不误杀。

### 失效模式 3：不加说明地引用已撤稿论文（同时绝不误伤“撤稿声明”本身）

AI 语料里混着大量已被撤稿的高影响力旧文。核查撤稿看似简单，但只要真正看过 Crossref 原始 JSON 就会发现一个经典反直觉陷阱：**Crossref 的 `update-to` 字段挂在“撤稿声明”上，而不是挂在“被撤稿论文”上**；被撤稿论文本身对应的是 `updated-by` 与 `relation.is-retracted-by`（PubMed 则使用 `Retracted Publication` 与 `RetractionIn`，OpenAlex 使用 `is_retracted`）。

此外，很多出版商会在论文撤稿后把注册标题改成 `RETRACTED: 原标题`。如果直接做标题匹配，会多出一条莫名其妙的“标题不符”噪音。`claimcite` 在比对标题前会剥离 `_RETRACTED_PREFIX`，把真正的撤稿错误和撤稿声明 DOI 精准打出来：

```markdown
- **错误** · 第 1 行 · `doi:10.1016/s0140-6736(97)11096-0`
  - RETRACTED: Ileal-lymphoid-nodular hyperplasia, non-specific colitis, and pervasive developmental disorder in children (1998)
  - 该论文已被撤稿（撤稿声明：doi:10.1016/s0140-6736(10)60175-4）
```

而在同一组离线基准的对照用例 `ok_retraction_notice_doi` 里，如果作者合规引用了**撤稿声明本身**（`doi:10.1016/s0140-6736(10)60175-4`），输出则干净通过：

```markdown
- **通过** · 第 1 行 · `doi:10.1016/s0140-6736(10)60175-4`
  - Retraction—Ileal-lymphoid-nodular hyperplasia, non-specific colitis, and pervasive developmental disorder in children (2010)
```

### 失效模式 4：真论文配假引语 + 悬空编号 `[n]` / 孤儿脚注 `[^n]`

第四类失效最容易骗过同行评审：论文是真的、作者年份全对，但引号里的“原文摘录”被模型擅自拔高或篡改了。

例如 `examples/sample.md` 第 11 行引用了真实存在的 `pmid:33237064`（2020 年钙与维生素 D 荟萃分析），却在引号里塞了一句原文根本不存在的夸张结论：

```markdown
- **警告** · 第 11 行 · `pmid:33237064`
  - Effects of combined calcium and vitamin D supplementation on osteoporosis in postmenopausal women: a systematic review and meta-analysis of randomized controlled trials. (2020)
  - 研究类型（PubMed 标注）：系统综述 / 荟萃分析
  - 引文在摘要中没有找到（可能在全文里）：「calcium and vitamin D supplementation cured osteoporosis in all women」
```

很多合法引语确实只出现在正文、不在摘要里。为此 `claimcite` 在摘要未命中时，会自动按需回退查 **PubMed Central (PMC)** 与 **Europe PMC** 的开放获取 JATS XML 全文（并预先剥离 `<xref>` 脚注角标与嵌套 `<ref-list>` 参考文献表）：

- `ok_pmc_fulltext_quote`（`pmid:38555664`）：正文里的真实引语在摘要里找不到，但命中了 PMC 开放获取全文 → **通过**；
- `warn_missing_quote_oa_fulltext`（`pmid:40132810`）：伪造引语 `“tuberculosis was eradicated globally in 2020”` 在摘要和开放获取全文里都不存在 → 明确升级提示：

```markdown
- **警告** · 第 1 行 · `pmid:40132810`
  - Thinking fast and slow: the urgency of crisis response must not lead us to overlook chronic needs such as tuberculosis. (2025)
  - 引文在摘要和开放获取全文中均未找到：「tuberculosis was eradicated globally in 2020」
```

同时，如果一篇论文在 Crossref 没有摘要（例如 ACM 论文 `doi:10.1145/3442188.3445922` *On the Dangers of Stochastic Parrots*），`claimcite` 会通过 **OpenAlex** 还原 `abstract_inverted_index` 摘要完成引文核验；如果英文论文旁边放的是中文角括号概括（如 `ok_cjk_paraphrase_quote`），`quote_found()` 会判定为跨语言无法逐字比对，**绝不误报造假**。

除了引语本身，AI 反复改稿还极易留下**参考文献结构错位**——正文删了半段却留下没人引用的脚注 `[^1]`，或者正文写着 `[2]` 但文末参考文献压根没第 2 条。`claimcite` 会直接标为 **错误**，同时通过规则屏蔽统计置信区间（如 `60 [52-68] years`、`[0, 1]`、`[1-5] scale`）、代码块和 Markdown 引用链接，防止把正常数字误判成角标：

```markdown
- **错误** · 第 1 行 · `[2]`
  - 正文引用了 [2]（第 1 行），但参考文献中没有对应条目

- **错误** · 第 3 行 · `doi:10.1007/s10654-019-00524-3`
  - Coffee consumption and all-cause and cause-specific mortality: a meta-analysis by potential modifiers. (2019)
  - 研究类型（PubMed 标注）：系统综述 / 荟萃分析
  - 参考文献 [^1] 在正文中从未被引用
```

---

## 二、架构取舍：为什么坚持零依赖纯 Python 标准库与四态确定性？

### 1. 为什么运行时依赖始终是 `dependencies = []`？

在 `pyproject.toml` 里，`claimcite` 的运行时依赖清单就是空的 `[]`（仅需 Python 3.10+）。这个约束不是洁癖，而是面向真实分发路径算出来的工程账：

- **零安装摩擦**：无论是 `uvx claimcite`、`pipx install claimcite`、GitHub Action、本地 `pre-commit` 钩子，还是给 Claude Code / Codex / Cursor 挂 `claimcite mcp` stdio 服务，都不会因为 `lxml`、`cryptography` 编译失败或传递依赖冲突卡住 CI。
- **标准库已经精确覆盖全部刚需**：
  - `urllib.request` + `ipaddress`：按站点独立限速（Crossref 1 req/s、arXiv 3 s/req、PubMed 0.4 s/req、OpenAlex 0.2 s/req、普通网页 1 req/s）、跨重定向 SSRF 拦截（屏蔽环回/私网/云元数据 IP，同时允许解析结果落入 Clash/Surge TUN Fake-IP `198.18.0.0/15` 的合法公网域名）、1 KB 响应头窥探对 PDF/二进制流早退，以及 `GB2312`/`GBK`/`GB18030` 编码兜底。
  - `sqlite3` + `zlib`：30 天压缩磁盘缓存（默认 `~/.cache/claimcite/v1/cache.sqlite3`），启动自动清理过期条目，写入缓存键前强制剥离 `api_key` / `mailto`，查询失败**永不落盘缓存**。
  - `xml.etree.ElementTree` + `difflib.SequenceMatcher`：解析 PubMed / PMC JATS XML 与 arXiv Atom，并用标准化去标点/去空白的模糊匹配比对标题与引语。
- **真实运行瓶颈在网络礼仪，不在 Python CPU**：在线核查耗时主要花在遵守免费公共接口的限速礼仪上；而一旦脱网（缓存命中或离线回放），纯 Python 标准库本身已经极快。

### 2. 第一铁律：误报比漏报更糟（四态判定模型）

任何准备进 CI 门禁的检查工具，只要第一天把几条真实合法的引用错报成 `Error` 阻断合并，团队第二天就会把它关掉。因此 `claimcite` 严格遵守四态分离：

| 状态 | 退出码（默认 `--fail-on error`） | 触发条件（严格边界） | 绝不触发的场景 |
| :--- | :---: | :--- | :--- |
| **`ok`（通过）** | `0` | 编号存在、未撤稿、标题与年份匹配、引号原文命中（或跨语言注明不可逐字比对）、`xerj://` 字节跨度与引文吻合 | — |
| **`warning`（警告）** | `0`（可用 `--fail-on warning` 升级） | 标题仅部分匹配、年份超出 ±1 年、摘要/OA 全文未找到引文、无 DOI 文献两库未搜到、网页 404 或正文无引文 | 不因网页改版或反爬直接判死刑 |
| **`error`（错误）** | `1` | 注册表明确返回编号不存在、标题完全不符、论文已撤稿、悬空 `[n]` / 未引用 `[^n]`、`xerj://` 文档缺失/偏移越界/引文不符 | **绝不因网络超时或 API 故障报「不存在」** |
| **`not_checked`（未核查）** | `0` | 网络/API 故障、`robots.txt` 禁止抓取、PDF/二进制网页、书籍、中文无接口文献、未配置 XERJ 节点 | 诚实留痕，不伪装成通过或失败 |

### 3. 离线实测：26/26 真实录制基准 + 182+ 离线单测（`<1s`）

在 `claimcite` 仓库（`v0.7.0` 基线）本地零联网实跑完整评测与单元测试套件：

```console
$ uv run python benchmarks/run.py
claimcite offline benchmark: 26/26 (100.0%), false_errors=0
  error       : 8/8
  not_checked : 1/1
  ok          : 11/11
  warning     : 6/6

$ uv run pytest -q
........................................................................ [ 39%]
........................................................................ [ 79%]
......................................                                   [100%]
182 passed in 0.80s
```

- **离线基准耗时**：`0.15s` 跑完 26 条覆盖 DOI / PMID / arXiv / DataCite / OpenAlex / PMC 全文 / 撤稿 / 撤稿声明对照 / 网页与 `<script>` 剥离 / 悬空编号 / CJK 非误报的真实录制用例，**准确率 `26/26`（`100.0%`），`false_errors = 0`**。
- **离线单测套件**：`182+` 条全离线单测（基线实测 `182 passed in 0.80s`），不依赖任何外部网络或 API Key。

---

## 三、从公开论文到本地私有知识库：`sessfork` → `XERJ + kbwall` → `claimcite`

如果说学术写作的痛点是“AI 编造论文”，那么企业研报、投研笔记和个人 RAG 系统的痛点还要更隐蔽：**检索引擎明明召回了正确的本地财报或制度原文，但大模型在总结输出时，悄悄把 `$42.8M` 写成了 `$48.2M`，或者顺手抄歪了条款偏移量**。

在 `claimcite v0.7.0` 里，我们把同一套零依赖核验引擎打通到了本地开源知识库闭环：

```text
sessfork ──► XERJ + kbwall ──► claimcite
│            │                 └─ 零依赖离线校验 xerj:// UTF-8 字节跨度与原文引语（0 磁盘缓存）
│            └─ ~1 MB 离线只读 Rust MCP 防火墙 · 毫秒级检索 · 统一输出无主机 xerj:// 证据句柄
└─ 后台无头分叉 Chrome 登录态（不抢焦点）+ 落盘前自动脱敏 <REDACTED>
```

### 1. 共享的无主机 `xerj://` 证据契约

`kbwall` 与 `claimcite` 逐字节共享同一套**严禁写入 `host:port`** 的标准证据 URI（防止把内网拓扑或本地端口固化进 Markdown 笔记和 Git 历史）：

- `xerj://<index>/<doc_id>#b=<byte_start>[-<byte_end>][&f=<field>]`（UTF-8 字节跨度）
- `xerj://<index>/<doc_id>#c=<char_start>[-<char_end>][&f=<field>]`（Unicode 字符跨度）
- `xerj://<index>/<doc_id>#offset=<byte_start>[&f=<field>]`（单点字节锚点别名）
- 省略 `f=` 时，按确定顺序探测 `_source` 字段：`text -> body -> content -> code`。

### 2. 实跑本地回环 XERJ 核验：精准抓出改错一位数字与 UTF-8 字节截断

我们用 `claimcite` 真实回环 HTTP 测试（文档原文含中英文两行共 `161` 字节，含末尾换行符：`Sec 4.2 Revenue recognized in Q3 2026 reached $42.8M (up 18.4% YoY).` + `第 4.2 条：2026 年第三季度确认收入为 4280 万美元（同比增长 18.4%）。`），连续喂入 4 条引用：

1. 第 1 行：英文精确字节区间 `#b=8-68`，逐字引用 `$42.8M`；
2. 第 2 行：中文精确字节区间 `#b=69-160`，逐字引用 `2026 年第三季度确认收入为 4280 万美元`；
3. 第 3 行：把数字偷偷改错成 `$48.2M`（典型的 RAG 数值幻觉）；
4. 第 4 行：把起始字节从 `69` 挪到 `70`——正好切进 3 字节中文字符 `第`（`0xe7 0xac ...`）的中间。

实测 `--lang zh` 完整输出：

```markdown
# 引用核查

通过 2 · 警告 0 · 错误 2 · 未核查 0

- **通过** · 第 1 行 · `xerj://fin-filings/q3-2026-memo#b=8-68&f=text`
  - XERJ 证据片段核验通过（fin-filings/q3-2026-memo，字段 text）
- **通过** · 第 2 行 · `xerj://fin-filings/q3-2026-memo#b=69-160&f=text`
  - XERJ 证据片段核验通过（fin-filings/q3-2026-memo，字段 text）
- **错误** · 第 3 行 · `xerj://fin-filings/q3-2026-memo#b=8-68&f=text`
  - XERJ 对应片段中未找到引文：「Revenue recognized in Q3 2026 reached $48.2M」
- **错误** · 第 4 行 · `xerj://fin-filings/q3-2026-memo#b=70-160&f=text`
  - XERJ 偏移量越界或落在 UTF-8 多字节字符中间（byte range 70-160 starts inside a UTF-8 codepoint）

_自动核查只确认出处存在且对得上，不判断说法本身是否正确，也不构成医疗建议。_
```

因为存在 2 条 `错误`，CLI 会直接返回退出码 `1`，在发布、提交或 Agent 输出给用户前把数值幻觉当场拦下。

### 3. 本地知识库核验的 5 条安全与隐私硬底线

核验私有知识库时，工具本身绝不能成为新的数据泄漏口。`src/claimcite/xerj.py` 把安全边界写死在代码层：

1. **绝不写入 30 天 SQLite 缓存**：公开学术注册表响应会进磁盘缓存，但 `xerj://` 查回的本地文档只在单次进程内存里核验，**永不写入 `~/.cache/claimcite/v1/cache.sqlite3`**，避免把企业机密或个人私密笔记残留到缓存库。
2. **默认严格回环，绝不静默探测**：未显式传入 `--xerj-url` / `XERJ_URL` 时不会自动扫描本机 `9200` 端口；默认只允许 `127.0.0.1`、`::1`、`localhost`，访问远端节点必须显式开启 `--xerj-allow-remote` 且默认强制 `https://`。
3. **显式绕过代理 + 禁止全部 3xx 重定向**：构造独立 `ProxyHandler({})` + `_NoRedirectHandler()`，防止系统 `HTTP_PROXY` / `ALL_PROXY` 或恶意 302 跳转截走 `Authorization` 鉴权头；单次响应硬上限 `10 MiB`。
4. **严格只读批量拉取**：优先批量 `POST /_mget`（每批最多 100 条），遇到 `403`/`405` 回退逐条 `GET /{index}/_doc/{doc_id}`，绝不发写/删请求。
5. **MCP 工具参数物理隔离**：运行 `claimcite mcp` 时，`XERJ_URL` 与凭据只从宿主进程环境变量读取，**永不作为 MCP 工具入参暴露给大模型**，彻底阻断提示词注入诱导 SSRF。

---

## 四、诚实边界（`Not Tested ≠ Clean`）

任何安全或核验工具，如果不把“做不到什么”说透，本身就会制造虚假安全感。使用 `claimcite` 必须明确以下边界：

- **不核查无引号的转述（Paraphrase）**：只有放在引号（`"…"`、`“…”`、`「…」`）内的文字才会与摘要、开放获取全文、网页正文或 `xerj://` 片段逐字比对。如果文章没加引号、只是用自己的话曲解了一篇真实论文的结论，`claimcite` 不会提取也不会报警。
- **不做语义蕴含（Semantic Entailment）或真伪裁决**：确认论文真实存在、未撤稿且原文确实出现过某句话，**不代表该论文支持作者的整体论点**（例如断章取义把动物实验说成临床定论——不过 PubMed 研究类型标签会把「动物研究 / 观察性研究 / 随机对照试验 / 荟萃分析」直接印在报告里供人判断）。`claimcite` 不是医疗、法律或投资建议。
- **付费墙全文、PDF 与非开放数据库**：如果引语只出现在闭源付费全文或 PDF 网页里，工具不会强行编造结论，而是保守给出 `warning` 或 `not_checked`；知网、万方等暂无开放元数据接口的中文无编号文献保持 `not_checked`；`robots.txt` 禁止抓取或启用反爬的网页同样保持 `not_checked`。
- **明确声明 `Not tested ≠ clean`**：
  - 跑出 `0 errors` 只证明**已覆盖维度**（编号存在性、标题/年份一致性、撤稿状态、编号结构完整性、逐字引语与 `xerj://` 字节跨度）未检出矛盾，**绝不等于整篇文档事实无误**；
  - `26/26` 离线基准验证的是真实录制的确定性回归集，不能等同于对任意野生杂乱文档的统计召回率证明；
  - 公网 URL 抓取依赖 Python 标准库 `urllib`，存在常规 DNS-rebinding TOCTOU 窗口，不能替代生产网络层的出向防火墙策略。

---

## 五、本地零联网复现与接入工作流

不需要任何 API Key、不需要连外网，10 秒即可在本地跑完整个测试与 26 条真实录制基准：

```bash
git clone https://github.com/wasabihu/claimcite.git
cd claimcite

# 1. 离线单测套件（182+ 用例，<1s）
uv run pytest -q

# 2. 26 条真实录制离线评测基准（0.15s，0 误报错）
uv run python benchmarks/run.py
```

日常接入个人写作、CI 门禁或 AI Agent（CLI / MCP / GitHub Action 均零第三方依赖）：

```bash
# 安装 CLI
pipx install claimcite                   # 或: uv tool install claimcite

# 核查公开论文与网页引用
claimcite check article.md --lang zh
claimcite check article.md --format json

# 核查本地 XERJ 知识库证据片段（默认仅回环）
claimcite check notes.md --xerj-url http://127.0.0.1:9200 --lang zh
```

在 Claude Code / Codex / Cursor / Antigravity 中挂载只读 MCP 服务端（已上架 PyPI 与 Official MCP Registry `io.github.wasabihu/claimcite`）：

```json
{
  "mcpServers": {
    "claimcite": {
      "command": "uvx",
      "args": ["claimcite", "mcp"]
    }
  }
}
```

- **GitHub 仓库（MIT）**：https://github.com/wasabihu/claimcite
- **交互式文档**：https://wasabihu.github.io/claimcite/
- **相关生态闭环**：[`sessfork`](https://github.com/wasabihu/sessfork) · [`kbwall`](https://github.com/wasabihu/kbwall) · [`vericorpus`](https://github.com/wasabihu/vericorpus)
