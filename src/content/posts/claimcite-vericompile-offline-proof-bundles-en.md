---
title: "Why Your LLM Should Never Grade Its Own Homework: Deterministic Citation & Numeric Proof Bundles in Pure Python"
description: "How ClaimCite v0.11.1 and VeriCompile v0.1.1 separate LLM generation from deterministic citation, arithmetic, and character-offset verification—and seal both into one zero-dependency, tamper-evident claimcite.bundle/v1 file verifiable offline."
pubDate: 2026-12-25
lang: en
tags:
  - "claimcite"
  - "VeriCompile"
  - "Python"
  - "MCP"
  - "Architecture"
project: "claimcite"
featured: true
crossPosts:
  - label: "DEV.to"
    url: "https://dev.to/wasabi_hu_d2b4b4d9b9f6bda/why-your-llm-should-never-grade-its-own-homework-deterministic-citation-numeric-proof-bundles-in-2c5c"
  - label: "ClaimCite v0.11.1 (GitHub)"
    url: "https://github.com/wasabihu/claimcite"
  - label: "VeriCompile v0.1.1 (GitHub)"
    url: "https://github.com/wasabihu/vericompile"
  - label: "PyPI vericompile"
    url: "https://pypi.org/project/vericompile/"
  - label: "Zero-Backend Browser Checker"
    url: "https://wasabihu.github.io/claimcite/"
---

Most teams harden high-stakes RAG pipelines by adding a second LLM to grade the first LLM.

In finance, legal compliance, and scientific writing, that breaks down for a simple structural reason: **a probabilistic text generator cannot act as an independent courtroom referee.** Two silent failure modes survive even strong LLM-as-a-judge loops:

1. **Citation & quote drift** — fabricated DOIs or PMIDs, retracted papers cited as active, dangling `\cite` keys, or subtly paraphrased statutory quotes wrapped in quotation marks.
2. **Numeric & arithmetic drift** — copying a rounded narrative headline (`~11.5B`) instead of the exact table cell, dropping accounting parentheses like `(4,120)` into `+4,120`, mis-subtracting 10-digit numbers, or fabricating a metric when an accounting standard (like IFRS 16 in a 2017 filing) did not exist yet.

Even worse, once the LLM returns a final paragraph, you have no offline, machine-checkable artifact proving *which exact bytes* of the source document produced the answer.

To solve both halves cleanly without pulling in heavy ML frameworks, I built two **zero-dependency, pure Python 3.10+ standard-library** tools that now snap together around a single tamper-evident proof format (`claimcite.bundle/v1`):

- **[`claimcite` (`v0.11.1`, MIT)](https://github.com/wasabihu/claimcite)** — checks DOIs, PMIDs, arXiv IDs, BibTeX/LaTeX, retractions, and verbatim statutory/full-text quotes against official registries (`doi.org`, Crossref, PubMed, OpenAlex, arXiv, PMC/Europe PMC) or local SHA-256 signed corpora.
- **[`vericompile` (`v0.1.1`, Apache-2.0)](https://github.com/wasabihu/vericompile)** — flips the LLM contract so the model is **never allowed to do mental math or emit a final numeric answer**. It acts strictly as a compiler that emits a tiny single-line JSON DSL (`op` + verbatim `quote` spans), while a deterministic executor verifies every character offset (`doc[start:end] == quote`) and runs exact `Decimal` arithmetic.

Here is how both verifiers now seal citations and numbers into **one offline-verifiable proof bundle**—with zero LLM calls needed at audit time.

---

## 1. Flipping the Contract: Compiler LLM + Deterministic Executor

In `vericompile`, instead of asking an LLM *"What is Q3 Non-GAAP net profit?"* and trusting its prose, the prompt restricts the model to a tiny symbolic program:

```json
{"op":"ADD","args":[{"quote":"43,870"},{"quote":"6,342"},{"quote":"(4,120)"}],"reason":"GAAP net profit plus SBC and negative fair-value adjustment"}
```

Everything that determines truth then happens deterministically in pure Python stdlib:

1. **1-to-1 Verbatim Span Check (`len(norm) == len(orig)`)**: Full-width spaces, dashes, and Traditional/Simplified CJK variants fold strictly 1-to-1 so character indices never shift and `doc[start:end]` stays exact.
2. **Accounting & Unit Firewalls**: `(4,120)` parses as `-4120`; bare placeholders (`-`, `—`, `N/A`) are rejected as numbers; mixed currencies (`RMB + USD`) and coarse rounded headlines when exact table precision was requested are blocked fail-closed.
3. **Exact `Decimal` Execution**: Supports `VALUE`, `ADD`, `SUB`, `ABS_DIFF`, `COMPARE`, `COUNT`, `TEXT`, plus explicit `ABSENT` (honest abstention) and `CONFLICT` gates.
4. **Zero-Token Replay**: Because the symbolic program is stored verbatim, any downstream auditor can replay the exact computation offline at any time with zero model calls.

---

## 2. One Tamper-Evident Format: `claimcite.bundle/v1` + `vericompile.evidence/v1`

A realistic compliance or earnings memo contains **both** regulatory/academic citations and financial calculations. Maintaining two unrelated audit formats creates gaps.

`claimcite` (`src/claimcite/bundle.py`) already exports a self-contained `claimcite.bundle/v1` JSON artifact with three strict invariants:

- **Zero private document leakage**: The bundle stores SHA-256 digests and byte lengths (`documents[]`) plus structured findings and character/byte evidence spans—**never the full raw source text**.
- **Canonical SHA-256 seal**: Everything outside the `integrity` block is serialized with sorted keys (`json.dumps(..., ensure_ascii=False, sort_keys=True, separators=(",", ":"))`) and sealed under `integrity.canonical_json_sha256`.
- **Fail-closed re-sealing (`vericompile.seal_claimcite_bundle`)**: When `vericompile` attaches its `vericompile.evidence/v1` block (symbolic programs, verified character spans, exact `Decimal` verdicts, and source SHA-256 digests) to an existing ClaimCite bundle, it **verifies the original ClaimCite seal and checks for document digest conflicts first**, refusing to re-seal any tampered input.

Because `vericompile` preserves the exact `claimcite.bundle/v1` envelope and recomputes the canonical SHA-256 seal, **`claimcite verify-bundle <file> --check-docs` verifies the joint artifact completely offline with zero changes required in `claimcite`.**

---

## 3. Running the 4-Step End-to-End Proof Demo (0 LLM, 0 Network)

You can reproduce the entire workflow locally in under a second with zero external dependencies beyond the two stdlib packages:

```bash
uv run --with claimcite --with vericompile \
  python examples/joint_claimcite_bundle.py
```

Here is what `examples/joint_claimcite_bundle.py` does on a synthetic Q3 compliance & earnings memo citing SEC Regulation S-K Item 10(e) alongside a Non-GAAP reconciliation (`43,870 + 6,342 + (4,120)`):

```python
# 1. ClaimCite verifies the statutory corpus quote & writes a sealed claimcite.bundle/v1
#    claimcite check q3_memo.md --corpus-root corpora --format json --bundle joint_audit.bundle.json

# 2. VeriCompile verifies exact spans + Decimal math and seals into the SAME bundle
vc_res = verify_raw_output(memo_text, raw_llm_output, question=question)
record = to_evidence_record(vc_res, doc_id="q3_memo.md", doc_text=memo_text, question=question)
joint = seal_claimcite_bundle(base_bundle, [record])

# 3. Single-command offline verification + 0-token symbolic replay
#    claimcite verify-bundle joint_audit.bundle.json --check-docs
replay = replay_bundle(joint, {"q3_memo.md": memo_text})
assert replay["valid"] is True and replay["checks_replayed"] == 1
```

Actual verbatim output from running the script offline:

```text
[1/4] claimcite verified citations: {'ok': 1, 'warning': 0, 'error': 0, 'unchecked': 0}
[2/4] VeriCompile sealed numeric proof into joint_audit.bundle.json: value=46092 spans=3 sha256=29883246b832973f…
[3/4] claimcite verify-bundle --check-docs -> OK: .../joint_audit.bundle.json (claimcite.bundle/v1, sha256:29883246b832973f, 1 doc(s) verified)
[3/4] vericompile replay_bundle -> valid=True checks_replayed=1
[4/4] Tamper caught by replay_bundle -> bundle integrity mismatch: expected 29883246b832973f…, computed 97955ab9b90cfdba…
[4/4] Tamper caught by claimcite verify-bundle -> ERROR: bundle integrity mismatch: expected 29883246b832973f…, computed 97955ab9b90cfdba… (bundle modified)
```

Change a single digit (`"46092"` → `"99999"`) inside `joint_audit.bundle.json`—or alter a single byte in `q3_memo.md`—and **both** `claimcite verify-bundle --check-docs` and `vericompile.replay_bundle()` fail closed immediately offline.

---

## 4. Honest Engineering Boundaries

Deterministic verification is not magic, and overclaiming destroys trust faster than hallucination itself. Here is what this architecture explicitly does **not** solve:

- **Source truthfulness vs. faithfulness**: A proof bundle proves that a quote exists byte-for-byte in the cited filing and that the arithmetic matches the extracted spans with exact `Decimal` precision. It cannot prove that an issuer's unaudited filing itself is not fraudulent.
- **Upstream OCR / PDF extraction noise**: If an upstream PDF parser drops a minus sign or merges two table columns before text reaches `vericompile`, deterministic execution will faithfully verify the corrupted text. Keep clean layout-preserving extraction upstream.
- **Open-ended synthesis**: `vericompile` intentionally covers grounded extraction, arithmetic, comparison, counting, abstention, and conflict detection—not subjective prose grading.
- **Live academic registry limits**: Offline corpus and bundle verification requires zero network; live DOI/PubMed/Crossref/arXiv verification in `claimcite` still obeys upstream API rate limits (which is why `--bundle` captures a reproducible audit snapshot at check time).

---

## 5. Try Locally (Zero Install) or Over Remote MCP

**Local CLI / Python (`dependencies = []`, Python 3.10+):**

```bash
# Instant citation & quote check
uvx claimcite check README.md

# Instant deterministic numeric compiler demo
uvx vericompile demo
```

- **ClaimCite**: [wasabihu/claimcite](https://github.com/wasabihu/claimcite) · [PyPI `claimcite`](https://pypi.org/project/claimcite/) · [Zero-Backend Browser Checker](https://wasabihu.github.io/claimcite/)
- **VeriCompile**: [wasabihu/vericompile](https://github.com/wasabihu/vericompile) · [PyPI `vericompile`](https://pypi.org/project/vericompile/) · [Clean-Room Apache-2.0 MLX 1.7B Weights](https://huggingface.co/wasabihu/VeriCompile-Reader-1.7B-MLX-8bit)

**Hosted Remote MCP / n8n / REST (Apify Standby Streamable HTTP `/mcp`):**

If you want to plug deterministic verification into Claude Desktop, Cursor, or n8n without managing Python environments:

- [ClaimCite Citation & Quote Verifier](https://apify.com/schematic_boletus_5iu/claimcite-citation-verifier) (academic DOIs, PMIDs, arXiv, retractions & verbatim quotes)
- [VeriCompile Numeric & Table Verifier](https://apify.com/schematic_boletus_5iu/vericompile-numeric-verifier) (character-offset spans & exact `Decimal` math)
- [StatuteGate Statutory Verifier](https://apify.com/schematic_boletus_5iu/statutegate-verifier) (US eCFR, EU AI Act, GDPR & UK DPA 2018 bundled SHA-256 snapshots in `<5 ms`, emitting `claimcite.bundle/v1` + SARIF 2.1.0)
