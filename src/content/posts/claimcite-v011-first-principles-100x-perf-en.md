---
title: "Running a '100x From First Principles' Prompt on a Zero-Dep Citation Verifier: 218x Faster Hot Paths & 0 Diffs Across 4,019 Docs in claimcite v0.11.0"
description: "How @poteto's 100x first-principles optimization prompt eliminated two hidden O(n²) scans and redundant work in claimcite v0.11.0 — dropping a 6,000-marker replay from 15.51 s to 71 ms, speeding full-text quote checks by 12.87x, and proving 0 diffs across 4,019 real and fuzzed documents."
pubDate: 2026-12-16
lang: en
tags:
  - "claimcite"
  - "Python"
  - "Performance"
  - "MCP"
  - "Architecture"
project: "claimcite"
translationSlug: "claimcite-v011-first-principles-100x-perf-zh"
featured: true
crossPosts:
  - label: "GitHub Release v0.11.0"
    url: "https://github.com/wasabihu/claimcite/releases/tag/v0.11.0"
  - label: "Zero-Backend Browser Playground"
    url: "https://wasabihu.github.io/claimcite/"
  - label: "PyPI claimcite 0.11.0"
    url: "https://pypi.org/project/claimcite/0.11.0/"
  - label: "Previous: v0.8.0 Zero-Dep Engineering"
    url: "https://wasabihu.github.io/blog/posts/claimcite-zero-dep-engineering-v080-en/"
---

Inspired by lauren (`@poteto`)'s idea that prompts should be slightly delusional — popularized in the developer community as the "100x Productivity Prompt" — I pointed a coding agent at **[`claimcite`](https://github.com/wasabihu/claimcite)**, my zero-dependency Python CLI, GitHub Action, and stdio MCP server for deterministic citation and quotation verification.

Here is the exact prompt I used:

> "Without adding resources or sacrificing any functionality, correctness, stability, or maintainability, I want to improve this system's performance by 100x. Re-examine the entire system from first principles. Feel free to question every existing architecture, tech choice, and implementation — even whether certain work needs to exist at all. Base everything on real code and profiling data to find the true performance ceiling. Explore thoroughly first and give me a plan backed by evidence, expected gains, and verification methods. Do not edit code yet."

The results shipped in **[`claimcite v0.11.0`](https://github.com/wasabihu/claimcite/releases/tag/v0.11.0)** — still MIT-licensed, Python 3.10+ standard library only (`dependencies = []`), `417` offline tests, and `30/30` recorded benchmark cases with `0` false errors:

- **6,000-marker dense citation replay**: **`15.51 s` → `71 ms`** (**~218× faster**, identical report bytes);
- **Dense unbroken link lists** (e.g., bookmark dumps or `llms.txt`): old `437 KiB` took **`4.80 s`**; new `718 KiB` runs in **`0.14 s`**, and `3 MiB` (120,000 identifiers) finishes in **`0.56 s`**;
- **Offline full-text PMC quote benchmark vs `v0.10.0`**: `50` mixed quotes in **`9.13 ms`** (**`12.87×` faster**), `50` documents sharing one source in **`11.16 ms`** (**`10.55×` faster**), with byte-identical JSON SHA-256 hashes;
- **Differential equivalence**: old vs new implementations compared across **`4,019` real and randomly generated edge-case documents** yielded **`0` diffs**.

This post breaks down the two hidden $O(n^2)$ traps we removed, the unnecessary work we deleted outright, and the verification harness that guaranteed zero regressions.

---

## 1. Why the Prompt Worked: Asking Whether Work Needs to Exist at All

Asking an AI to "make this faster" usually yields micro-optimizations worth 5–15%. Three constraints in the 100x prompt force a completely different class of engineering:

1. **An order-of-magnitude target (100×)** rules out syntax tweaks and forces algorithmic scrutiny.
2. **Permission to delete work** (*"even whether certain work needs to exist at all"*) targets wasted parsing, encoding, and normalization.
3. **Evidence first, no edits yet** forces profiling and a concrete verification plan before a single line changes.

For `claimcite`, correctness is invariant #1, and bounded execution time on any valid document up to its `10 MiB` input cap is invariant #2 (especially since it runs inside CI and MCP servers). Profiling exposed five concrete bottlenecks.

---

## 2. Removing the First $O(n^2)$ Trap: Monotonic `_SpanCursor` & Binary-Search Line Mapping

In `src/claimcite/extract.py`, numbered markers inside URLs (such as `https://example.org/q[99]`) or inside quoted text must not be mistaken for body citations. Previously, every single `MARK_RE` match called `_inside_link(blk.text, m.start())`, re-scanning the entire paragraph from scratch with three regular expressions, and linearly scanned every collected quote span.

From first principles, two facts always hold:
- `MARK_RE.finditer(text)` emits markers in strictly non-decreasing source order.
- Matches from any single regex (`URL_RE`, `XERJ_RE`, `CORPUS_RE`, or one pattern in `QUOTE_RES`) are pairwise disjoint and ordered.

Replacing repeated rescans with a lazy monotonic cursor drops per-marker checks from $O(L)$ to amortized $O(1)$:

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

At the same time, `_Block` replaced its per-character `char_lines: list[int]` lookup table with a compact list of soft line-break offsets queried via `self.start_line + bisect_right(self.line_breaks, pos)`, and skipped constructing cursors whenever `"://"` or `"["` is absent from the block.

Result (commit `0474b9a`): the 6,000-marker dense replay fell from **`15.51 s` to `71 ms`** (~218×) with identical report bytes.

---

## 3. Catching the Second $O(n^2)$ Trap in Code Review: `_Claimed` Sorted Snapshots

During code review of `0474b9a`, I benchmarked an even denser synthetic paragraph (6,000 markers + 6,000 URLs in one block). It improved from `20.25 s` to `1.66 s` — fast, yet nowhere near `71 ms`.

`cProfile` immediately revealed that **85% of the remaining runtime** sat inside `extract_references` checking whether each new identifier overlapped any earlier hit in the block:

```python
for m in URL_RE.finditer(line):
    if not any(s <= m.start() < e or m.start() <= s < m.end() for s, e, *_ in hits):
        hits.append((m.start(), m.end(), "url", _clean_id(m.group(0))))
```

This isn't a contrived edge case: any unbroken line-by-line list of URLs (exported bookmarks, link directories, `llms.txt`) joins into a single block because there are no blank lines. Scaling was strictly quadratic:

| Unbroken Lines | File Size | Before (`any` scan) | After (`_Claimed`) |
|---:|---:|---:|---:|
| 2,000 lines | 85 KiB | 0.19 s | ~0.02 s |
| 5,000 lines | 217 KiB | 1.12 s | ~0.05 s |
| 10,000 lines | 437 KiB | **4.80 s** | **0.14 s** (measured on 718 KiB / 30k IDs) |
| 40,000 lines (120k IDs) | 3.0 MiB | tens of minutes (est.) | **0.56 s** |

At the `10 MiB` document size limit, quadratic growth projected to ~40 minutes — a genuine availability hazard for CI runners.

Because matches from a single regex never overlap each other, each regex pass only needs a sorted snapshot of the hits claimed by earlier patterns. One subtlety: `PMID_RE` checks only whether its start falls inside an earlier hit, so later PMIDs can overlap earlier spans. Keeping a merged coverage list alongside sorted starts handles both `covers(pos)` and `overlaps(start, end)` in $O(\log k)$ via `bisect_left` / `bisect_right` without altering a single tie-breaking rule (commit `8f5052c`).

---

## 4. Deleting Three Categories of Unnecessary Work (12.87× Full-Text Speedup)

Questioning whether work needed to exist at all eliminated three pure-waste paths:

1. **No HTML parsing for unquoted web links**: in `src/claimcite/web.py`, once an HTTP response is verified alive and non-binary, `if not ref.quotes: return WebResult(state="alive")` skips feeding hundreds of kilobytes of HTML into `_TextExtractor`.
2. **Single-pass JSON encoding**: `workspace.py` previously called `json.loads(to_json(findings))` per file and then `json.dumps(...)` again for the multi-file envelope. Extracting `json_report(findings) -> dict` encodes the entire report once.
3. **8 MiB-bounded normalized source reuse + overlapped prefetching**: `SourceTextCache` reuses normalized paper/web text across repeated quotes and multi-document batches within an 8 MiB budget, while overlapping arXiv batches with independent PubMed/Crossref lookups when multiple workers are available.

Running the repository's deterministic offline benchmark (`benchmarks/performance.py`, 7 trials per case, asserting bit-for-bit identical JSON SHA-256 against `v0.10.0`):

| Offline PMC11098530 Case | `v0.11.0` Median | Speedup vs `v0.10.0` | JSON SHA-256 Match |
|---|---:|---:|:---:|
| `distinct-5` (5 distinct quotes) | 5.48 ms | **2.46×** | Exact |
| `distinct-10` (10 distinct quotes) | 5.81 ms | **4.22×** | Exact |
| `distinct-20` (20 distinct quotes) | 6.69 ms | **7.04×** | Exact |
| `distinct-50` (50 distinct quotes) | 8.98 ms | **12.74×** | Exact |
| `mixed` (50 quotes, 10 mismatches) | 9.13 ms | **12.87×** | Exact |
| `many-docs` (50 docs, 1 shared source) | 11.16 ms | **10.55×** | Exact |

---

## 5. Proving Zero Regressions & Tightening Quote Semantics

Fast wrong answers are worse than slow right ones. We verified equivalence and tightened accuracy at the same time:

- **Differential fuzzing across 4,019 documents**: comparing `v0.10.0`-era extraction (`872111c`), `0474b9a`, and `8f5052c` across 19 real repo files plus 4,000 randomized stress documents (brackets inside URLs, crossing straight/curly quotes, wrapped lines, tables, code blocks, footnotes, and author-year citations) produced **0 diffs** (identical output SHA-256).
- **Property & scaling regression tests**: `_Claimed` is tested exhaustively against the brute-force `any(...)` check across 300 random overlapping span sets, and a 6,000-line unbroken link list is now guarded in `tests/test_extract.py`.
- **Harder anti-hallucination boundaries**: `v0.11.0` enforces strict word and numeric-range/ratio boundaries across inline HTML tags and adds a **`negation_context` advisory** whenever an English negation precedes a matched quote or sits inside an ellipsis omission — catching cherry-picked quotes whose meaning flips the source.

---

## 6. Try It or Reproduce the Benchmark

`claimcite v0.11.0` is live on PyPI, GitHub Releases, and the Official MCP Registry:

- **Zero-backend browser playground**: [wasabihu.github.io/claimcite](https://wasabihu.github.io/claimcite/)
- **CLI**: `uvx claimcite check paper.md`
- **MCP server (Claude Code / Cursor / Codex)**: `uvx claimcite mcp`
- **Reproduce the `v0.10.0` vs `v0.11.0` benchmark locally**:

```bash
base=$(mktemp -d)
git archive v0.10.0 src | tar -x -C "$base"
PYTHONPATH="$base/src" .venv/bin/python -B benchmarks/performance.py > "$base/baseline.json"
PYTHONPATH=src .venv/bin/python -B benchmarks/performance.py --baseline "$base/baseline.json"
```

Aiming for a "100x from first principles" ceiling — while locking down profiling evidence and byte-identical verification — reliably pushes coding agents past micro-tweaks into real architectural simplification.
