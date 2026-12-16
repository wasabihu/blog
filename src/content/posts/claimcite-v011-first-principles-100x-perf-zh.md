---
title: "用「100 倍第一性原理 Prompt」深挖零依赖引文核查器：claimcite v0.11.0 提速 218 倍且 4,019 份文档 0 差异实录"
description: "拆解 claimcite v0.11.0 的无损性能升级与精度加固：以数字生命卡兹克分享的 100 倍第一性原理 Prompt（源自 GrokBot @poteto）驱动 Profiling，靠 _SpanCursor、_Claimed 二分快照、无引语网页跳过 HTML 解析、单次 JSON 编码与 8 MiB 预算原文复用，实现 6,000 角标 15.51s → 71ms（218×）、全文核验提速 12.87×，并在 4,019 份文档差分模糊对比中做到字节级 0 差异。"
pubDate: 2026-12-16
lang: zh
tags:
  - "claimcite"
  - "Python"
  - "Performance"
  - "MCP"
  - "Architecture"
project: "claimcite"
translationSlug: "claimcite-v011-first-principles-100x-perf-en"
featured: true
crossPosts:
  - label: "GitHub Release v0.11.0"
    url: "https://github.com/wasabihu/claimcite/releases/tag/v0.11.0"
  - label: "浏览器零后端直查"
    url: "https://wasabihu.github.io/claimcite/"
  - label: "PyPI claimcite 0.11.0"
    url: "https://pypi.org/project/claimcite/0.11.0/"
  - label: "前篇：v0.8.0 零依赖防御性架构"
    url: "https://wasabihu.github.io/blog/posts/claimcite-zero-dep-engineering-v080-zh/"
---

前几天刷到数字生命卡兹克（`@Khazix0918`）写的那篇《一句话把一切优化 100 倍》（源头来自 GrokBot 的大佬土豆姐 lauren `@poteto` 说的「你的提示词，应该有点妄想」），我直接拿这条 Prompt 喂给 Coding Agent，对我的零依赖开源引文核查工具 **[`claimcite`](https://github.com/wasabihu/claimcite)** 做了一次从头到尾的性能深挖。

用的原话几乎一字未改：

> 我希望在不增加资源、不牺牲任何功能、正确性、稳定性和可维护性的前提下，把这个系统的性能提升 100 倍。请从第一性原理出发，重新审视整个系统。允许质疑所有现有的架构、技术选型和实现方式，甚至可以思考某些工作本身是否还有存在的必要。基于真实的代码和运行数据，寻找这个系统真正的性能极限。先充分探索，给我一份有证据、有收益评估、有验证方法的方案，暂时不要修改代码。

结果不是玄学。刚刚发布的 **[`claimcite v0.11.0`](https://github.com/wasabihu/claimcite/releases/tag/v0.11.0)** 依然坚持 `dependencies = []`（纯 Python 3.10+ 标准库）、`417` 项离线单测、`30/30` 真实录制基准 `0` 误报，但实测性能彻底换了一个数量级：

- **6,000 个角标密集回放**：**`15.51 s` → `71 ms`**（约 **`218×`**，报告 JSON 逐字节完全一致）；
- **连续无空行链接清单**（如书签导出、`llms.txt`）：旧版 `437 KiB` 耗时 **`4.8 s`**，新版 `718 KiB` 仅 **`0.14 s`**、`3 MiB` 仅 **`0.56 s`**；
- **全文引语离线基准（对比 `v0.10.0`）**：`50` 条混合引语 **`9.13 ms`**（**`12.87×`**）、`50` 篇文档共用文献 **`11.16 ms`**（**`10.55×`**），输出 JSON SHA-256 逐字节相等；
- **无损等价验证**：将改动前后两套实现在 `4,019` 份真实文档与随机边界用例上做差分模糊对比，**`0` 处差异**。

这篇文章完整复盘：为什么这条 Prompt 能逼出真正的架构级收益，我们到底拔掉了哪两处隐蔽的 $O(n^2)$ 炸弹、砍掉了哪些「本不该存在的工作」，以及如何用确定性差分与哈希守门避免性能优化改坏准确性。

---

## 一、第一性原理真正有用的那一刀：先问「这件事还值不值得做」

很多人在让 AI 做性能优化时，默认问的是「帮我把这段代码写快一点」。这种问法往往只会换来列表推导、局部变量缓存这类 `5%–15%` 的语法糖微调。

这条 100 倍 Prompt 的核心价值在于三道硬约束同时生效：

1. **逼出数量级目标（100×）**：局部微调绝无可能做到 100 倍，模型被迫去抓真正决定量级的算法复杂度与重复计算；
2. **明确允许删除多余工作**（「甚至可以思考某些工作本身是否还有存在的必要」）；
3. **证据先行、禁止直接改码**（「基于真实的代码和运行数据……暂时不要修改代码」），先出 Profiling 证据链和验收方法，再动手。

对 `claimcite` 这种既跑在本地 CLI / MCP、又挂在 GitHub Action 上读取任意 PR 文档的工具而言，**准确性是第一承诺，其次是「任何合法大小（上限 10 MiB）的文档都不能把流水线卡死」**。带着这个前提去跑 `cProfile`，五个真正拖慢系统的热点原形毕露。

---

## 二、拔掉第一处 $O(n^2)$：把「每次遇角标重扫整段」换成单调游标 `_SpanCursor`

在 `src/claimcite/extract.py` 中，为了避免把 URL 里的 `[1]`（例如 `https://example.org/q[99]`）或引号内部的 `[91]` 误判成正文引文角标，旧实现每遇到一个 `MARK_RE` 匹配，都会调一次 `_inside_link(blk.text, m.start())`：

```python
# 旧实现：每个角标都要把整段文本用 3 个正则从头扫一遍
def _inside_link(line: str, pos: int) -> bool:
    return (
        any(m.start() < pos < m.end() for m in URL_RE.finditer(line))
        or any(m.start() < pos < m.end() for m in XERJ_RE.finditer(line))
        or any(m.start() < pos < m.end() for m in CORPUS_RE.finditer(line))
    )
```

同理，引号区间 `quote_spans` 在旧版里也是一次性收集完，然后对每个角标 `any(qs < m.start() and m.end() < qe for qs, qe in quote_spans)` 线性重扫。一旦长段落里出现几千个角标，时间复杂度立刻退化成 $O(M \times L)$。

但从第一性原理看，有两个铁律成立：
- `MARK_RE.finditer(text)` 吐出的角标位置**严格单调递增**；
- 同一个正则（`URL_RE`、`XERJ_RE`、`CORPUS_RE` 或单个 `QUOTE_RES`）产出的匹配区间**互不重叠且按位置有序**。

因此，根本不需要反复扫描。只要为每个正则维护一个懒惰迭代器与当前指针，扔掉所有已经结束在当前查询位置之前的匹配即可：

```python
class _SpanCursor:
    """Test successive markers in source order, keeping overlapping patterns independent.

    Matches that end at or before ``end`` are discarded, so ``end`` must never decrease between calls.
    """

    def __init__(self, text: str, patterns: Sequence[re.Pattern[str]]):
        self._streams = [rx.finditer(text) for rx in patterns]
        self._current = [next(stream, None) for stream in self._streams]

    def contains(self, start: int, end: int) -> bool:
        for i, match in enumerate(self._current):
            while match is not None and match.end() <= end:
                match = self._current[i] = next(self._streams[i], None)
            if match is not None and match.start() < start:
                return True
        return False
```

顺带做掉两个零成本的配套优化：
- **折行行号映射**：旧版 `_Block` 为段落里**每一个字符**分配一个整数行号 `char_lines: list[int]`（几十万字就是几十万个 Python `int` 对象指针）；新版只记录每个软换行插入空格的偏移 `line_breaks: list[int]`，查询行号改为 `self.start_line + bisect_right(self.line_breaks, pos)`，内存从按字符数降到按行数；
- **前缀快筛**：`XERJ_RE` / `CORPUS_RE` / `URL_RE` 都要求包含 `://`，编号角标必含 `[`，不含对应字面量时直接跳过构造游标。

这一轮改完（提交 `0474b9a`），**6,000 个编号角标的密集回放从 `15.51 s` 直接压到 `71 ms`（约 `218×`），报告字节完全不变**。

---

## 三、审查时顺藤摸瓜拔掉第二处 $O(n^2)$：连续链接清单的 `_Claimed` 二分快照

在给 `0474b9a` 做代码审查时，我们另造了一组极端测试——把 6,000 个编号与 6,000 个 URL 塞进同一段——发现虽然比旧版的 `20.25 s` 快了 12 倍，但仍花了 `1.66 s`，离 `71 ms` 还有差距。

立刻挂 `cProfile`，发现 **`85%` 的剩余耗时全卡在 `extract_references` 的标识符去重循环里**（原 `extract.py:574-593`）：

```python
# 旧实现：每找到一个 URL/DOI/arXiv/PMID，都要遍历本段之前所有的 hits
for m in URL_RE.finditer(line):
    if not any(s <= m.start() < e or m.start() <= s < m.end() for s, e, *_ in hits):
        hits.append((m.start(), m.end(), "url", _clean_id(m.group(0))))
```

在现实中这绝非罕见的极端用例：只要是一份**一行一个链接、中间没有空行**的 Markdown（如导出的书签清单、`llms.txt`、导航链接表），`_build_blocks` 会把连续非空行并成一个段落。实测增长曲线呈标准平方律：

| 连续链接行数 | 文档体积 | 旧实现耗时 | 新实现耗时（`_Claimed`） |
|---:|---:|---:|---:|
| 2,000 行 | 85 KiB | 0.19 s | ~0.02 s |
| 5,000 行 | 217 KiB | 1.12 s | ~0.05 s |
| 10,000 行 | 437 KiB | **4.80 s** | **0.14 s**（718 KiB 混合 3 万条实测） |
| 40,000 行（12 万标识符） | 3.0 MiB | 预计数十分钟 | **0.56 s** |

如果有人把一个接近 `10 MiB` 上限的合法链接汇总扔进 GitHub Action，旧实现会被拖到约 40 分钟，直接成为可用性风险。

**解法依然回到事实本身**：
1. 单个正则自己的匹配区间互不重叠，所以每个正则循环只需要对照「进入本轮正则前已占用的区间快照」；
2. 唯一特殊的是 `PMID_RE` 只检查起始点是否落在已有区间内（允许后端重叠），因此快照里同时维护一份排序起始点 `_starts` 与合并后的覆盖区间 `(_cover_starts, _cover_ends)`，单次查询只需两次二分查找（$O(\log k)$）：

```python
class _Claimed:
    def __init__(self, hits: list[tuple[int, int, str, str]]):
        self._starts = sorted(s for s, *_ in hits)
        self._cover_starts: list[int] = []
        self._cover_ends: list[int] = []
        for s, e, *_ in sorted(hits):
            if self._cover_ends and s <= self._cover_ends[-1]:
                self._cover_ends[-1] = max(self._cover_ends[-1], e)
            else:
                self._cover_starts.append(s)
                self._cover_ends.append(e)

    def covers(self, pos: int) -> bool:
        i = bisect_right(self._cover_starts, pos) - 1
        return i >= 0 and pos < self._cover_ends[i]

    def overlaps(self, start: int, end: int) -> bool:
        if self.covers(start):
            return True
        i = bisect_left(self._starts, start)
        return i < len(self._starts) and self._starts[i] < end
```

改动不到 50 行，完全不改变任何优先级与重叠语义（提交 `8f5052c`）。

---

## 四、砍掉三类「本不该存在」的冗余计算，全文核验提速 12.87×

回到 Prompt 里最精彩的那句——**思考某些工作本身是否还有存在的必要**。我们在全链路里砍掉了三类纯浪费：

1. **没有引语的网页链接，不再喂给 HTML 解析器**：在 `src/claimcite/web.py` 中，拿到响应并排除了死链和二进制/PDF 后，如果 `not ref.quotes`，直接返回 `WebResult(state="alive")`，彻底省掉 `_TextExtractor().feed(body)` 对几百 KB 网页 HTML 的逐标签解析。
2. **多文件 JSON 报告不再「编码 → 反序列化 → 再编码」**：旧版 `workspace.py` 先对每个文件调 `to_json(findings)` 拼成带缩进的 JSON 字符串，再立刻 `json.loads(...)` 拆回 Python `dict`，最后再整体 `json.dumps(...)` 一遍。拆出纯数据结构构造函数 `json_report(findings) -> dict` 后，整份多文件报告只编码一次。
3. **8 MiB 预算内的归一化原文复用 + 并发预取**：当 50 条引语或 50 篇文档引用同一篇 PubMed/PMC 开放获取全文时，旧版每次匹配都要重新归一化同一份长文本。新版引入带 8 MiB 硬预算的 `SourceTextCache` 在批次内复用归一化文本，并在多 worker 可用时把 arXiv 批量查询与独立的 PubMed/Crossref 查询重叠执行（仍严守逐主机限速与 PubMed 撤稿检查顺序）。

用仓库自带的离线基准脚本（`benchmarks/performance.py`，7 次采样取中位数，并在每次对比前强校验完整 JSON 输出的 SHA-256 哈希）对照 `v0.10.0` 与 `v0.11.0` 的实测结果：

| 离线基准场景（PMC11098530 全文回放） | `v0.11.0` 中位耗时 | 相对 `v0.10.0` 提速 | JSON SHA-256 一致性 |
|---|---:|---:|:---:|
| `distinct-5`（5 条不同引语） | 5.48 ms | **2.46×** | 逐字节一致 |
| `distinct-10`（10 条不同引语） | 5.81 ms | **4.22×** | 逐字节一致 |
| `distinct-20`（20 条不同引语） | 6.69 ms | **7.04×** | 逐字节一致 |
| `distinct-50`（50 条不同引语） | 8.98 ms | **12.74×** | 逐字节一致 |
| `mixed`（50 条含 10 条故意错引） | 9.13 ms | **12.87×** | 逐字节一致 |
| `many-docs`（50 篇文档共享来源） | 11.16 ms | **10.55×** | 逐字节一致 |

---

## 五、不牺牲正确性的底气：差分模糊测试 + 防断章取义加固

性能优化最怕「跑得飞快，结果悄悄错了」。我们用三层护栏锁死正确性：

1. **跨版本差分模糊对比（4,019 份文档，0 差异）**：同时检出优化前的父提交与最终代码，在仓内 19 份真实文档 + 4,000 份随机拼装的刁钻用例（URL 里夹 `[1]`、直弯引号交叉、跨行引语、表格、代码块、脚注与作者-年份混排）上逐条比对 `extract_references()` 输出的序列化哈希，三个版本（`872111c` / `0474b9a` / `8f5052c`）输出哈希完全相同（`c2379c06...`）。
2. **属性测试 + 线性退化守卫**：对 `_Claimed` 用 300 组含重叠区间的随机样本穷举验证与旧版 `any(...)` 完全等价；同时把 6,000 行连续链接清单和单段正则扫描次数写进回归单测，防止未来改回 $O(n^2)$。
3. **更严的引语防幻觉边界**：`v0.11.0` 同步加固了词边界与数值区间/比例校验（不再跨 HTML 行内标签把半个单词误判成匹配），并新增 **`negation_context` 提醒**——当匹配到的引语前面紧跟英文否定词（如 `no` / `not`），或省略号 `...` 省略掉的中间片段里藏了否定词时，主动提示人工复核，拦截「字面全在原文、意思正好相反」的断章取义。

---

## 六、体验与复现

`claimcite v0.11.0` 已同步上线 PyPI、GitHub Release 与 Official MCP Registry，零第三方运行时依赖：

- **免装浏览器直查（零后端本地运行）**：[wasabihu.github.io/claimcite](https://wasabihu.github.io/claimcite/)
- **CLI 一行体检**：`uvx claimcite check paper.md`
- **接入 Claude Code / Cursor / Codex（MCP）**：`uvx claimcite mcp`
- **本地复现 `v0.10.0` vs `v0.11.0` 基准**：

```bash
base=$(mktemp -d)
git archive v0.10.0 src | tar -x -C "$base"
PYTHONPATH="$base/src" .venv/bin/python -B benchmarks/performance.py > "$base/baseline.json"
PYTHONPATH=src .venv/bin/python -B benchmarks/performance.py --baseline "$base/baseline.json"
```

这次实践最大的体会是：给 AI 设一个「带点妄想的 100 倍目标」，同时把「Profiling 证据先行 + 字节级等价验收」锁死，它给出的就不再是隔靴搔痒的微调，而是真正能上线过审的架构减法。
