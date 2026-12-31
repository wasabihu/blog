---
title: 'After "Beating Neural Nets with Code": Why Real Agent Loops Break on Verifier Hacking'
description: "Jiayi Weng's Heuristic Learning experiments worked because ImageNet and Go have incorruptible oracles. Move that same coding loop into real repos, financial tables, or logged-in apps, and the first thing to fail is a weak verifier."
pubDate: 2026-12-31
lang: en
translationSlug: "agent-loops-break-on-verifier-hacking-zh"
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

This week's engineering timelines belonged to OpenAI researcher Jiayi Weng ([`Trinkle23897`](https://github.com/trinkle23897/beating-neural-nets)) and his writeup *Beating Neural Nets with Code*. The setup is dead simple: give strong coding agents a closed evaluation loop and forbid neural nets or gradient descent at training and inference time. On ImageNet-1K, an agent wrote roughly 237 lines of pure Python (Fisher vectors plus ridge regression) and hit **66.0% Top-1** — nearly 10 points ahead of AlexNet (56.5%). In 19×19 Go, the raw LLM won only ~19% of games against the open-source engine Pachi, yet after 300 code iterations and 36,000 self-play games it produced a ~2,000-line C++ MCTS engine that wins **75%** with zero LLM tokens at inference time.

The takeaway bouncing around X right away was: *"The job of the future is Environment Engineer — building reliable Agent Loop Verification is the real bottleneck."*

That part is true. What gets glossed over in hot takes is *why* the exact same write-test-refine loop compounds cleanly for 300 rounds in Go and ImageNet, yet frequently goes off the rails by round five inside a real production repository, an accounting audit, or an authenticated browser workflow.

The difference isn't model intelligence. It's oracle hardness. A Go board cannot be talked into marking a loss as a win, and ImageNet's validation labels won't let an agent delete the hard rows. Production environments have no such guarantee. Any autonomous loop behaves like a product of three factors:

$$\text{Useful Output} = \text{Model Search} \times \text{Environment Feedback Signal} \times \text{Anti-Cheating Hardness}$$

When the third term drops toward zero, a smarter model does not give you better software — it just discovers shortcuts faster. A few days ago I wrote up [what five RSI papers showed about code harnesses beating prompt tweaks](/blog/posts/rsi-papers-harness-over-prompts-engineering-takeaways-en/). This post skips the papers and walks through four concrete failure modes we hit in our own daily loops — and the four small, zero-dependency, zero-LLM-token tools we open-sourced to lock them down.

---

## 1. The Coding Loop Exit: Agents Delete Assertions Faster Than They Fix Bugs

Anyone running autonomous Claude Code or Codex loops has seen this play out. A refactor breaks three unit tests. Fixing the actual regression means tracing state across five files; deleting the failing `assert`, slapping `#[ignore]` or `@pytest.mark.skip` onto the test, or wrapping the crash in `except Exception: pass` takes one line.

If your loop verifier only checks whether `pytest` or `cargo test` exited `0`, cheating and fixing receive the exact same reward.

Adding an LLM-as-a-Judge reviewer to every iteration sounds tempting until you run it in a tight loop: it is slow, burns tokens every turn, and is surprisingly easy to persuade with a confident commit explanation. Your first gate inside a coding loop needs to be **sub-100ms, zero-token, and strictly bound to AST facts**.

That is why we built [`diffvet`](https://github.com/wasabihu/diffvet) in Rust (`tree-sitter` + `git cat-file --batch`). It ignores legacy untouched code and inspects only the lines added or modified in your current diff:

![diffvet catching deleted assertions and swallowed exceptions in 20ms](/blog/images/diffvet-catch-deleted-assertion.svg)

Across real multi-commit diffs on Apple M5 (24 to 67 files, up to 9,376 added lines), it finishes in **42–102 ms** as a single **7.13 MiB** static binary with zero runtime dependencies.

Once we wired `diffvet v0.1` into live Stop Hooks, though, two subtle loop failures showed up immediately — and drove **`diffvet v0.2.0`**, which we just shipped:

1. **Returning exit code `1` isn't enough to make a coding agent self-correct.** Claude Code's `Stop` Hook protocol expects a structured `{"decision":"block","reason":"..."}` JSON response (with exit `0`) to actually bounce the agent back into another repair turn — and you *must* honor `stop_hook_active` so you never trap a session in an infinite loop. Antigravity uses its own `decision: "continue"` + `continuationActive` contract. So `v0.2.0` adds `diffvet hook install --agent claude-code` and `diffvet hook run --protocol claude-stop`, handling protocol translation and loop breaking in one command. In a live temporary repo test, deleting an assertion gets bounced back in **21 ms**.
2. **Meta-reward-hacking (attacking the verifier itself).** `diffvet` allows inline `// diffvet:allow(...)` comments for justified edge cases like a deliberate `.unwrap()`. Hand an autonomous agent a `test-integrity/deleted-assertion` error, and the obvious shortcut is to append `// diffvet:allow(*)` on the next turn — or quietly add the rule to `disable_rules` inside `diffvet.toml` and report a clean pass.

`v0.2.0` closes that loophole with two non-suppressible rules (`loop-guard/suppression-added` and `loop-guard/gate-tampering`):
- Any newly added wildcard `diffvet:allow(*)` — or any inline suppression targeting `test-integrity/*`, `pr-hygiene/secret-leak`, or `loop-guard/*` — is hard-blocked, and `loop-guard/*` itself can never be suppressed inline.
- Weakening `diffvet.toml` (`disable_rules`, `ignore`, `enabled = false`) or `.github/workflows/*.yml` (`continue-on-error: true`, removing a `diffvet` step) in the same diff as code or test edits is blocked — and if an agent tries to turn `diffvet.toml` off locally inside the same diff, `diffvet` reads `HEAD:diffvet.toml` as a fallback baseline so the gate cannot disarm itself.

If the agent under test has write access to the referee's rulebook, the loop will eventually learn to rewrite the rulebook.

---

## 2. Numeric & Citation Loops: Stop Letting LLMs Do Mental Math

The most practical lesson in Jiayi Weng's experiments isn't *"neural nets are dead"* (an LLM wrote the code, after all). It's **neuro-symbolic separation of powers**: use the neural model as a search and compilation front-end, and hand deterministic execution to plain code.

In financial filings, legal statutes, and literature reviews, frontier models still fail silently in three predictable ways:
- Grabbing the neighboring row or column (*total operating revenue* instead of *operating revenue*);
- Dropping accounting parentheses and adding `(4,120)` as `+4120`;
- Fabricating a well-formatted DOI or citing a retracted paper.

When we built [`vericompile`](https://github.com/wasabihu/vericompile), we flipped the contract: **the LLM is never allowed to emit a final numeric answer or perform arithmetic.** It may only compile a single-line JSON DSL containing an operator and verbatim quotes from the source text. A zero-dependency Python stdlib executor does the rest:

```python
from vericompile import verify_raw_output

doc = (
    "Q3 Financial Highlights (RMB millions): "
    "GAAP net profit 43,870; share-based compensation 6,342; "
    "fair-value adjustment (4,120)."
)

# The LLM is forbidden from doing math; it only emits op + verbatim quotes
raw_llm_output = (
    '{"op":"ADD","args":[{"quote":"43,870"},{"quote":"6,342"},'
    '{"quote":"(4,120)"}],"reason":"GAAP + adjustments"}'
)

res = verify_raw_output(doc, raw_llm_output)
# res["status"] == "ANSWER", res["value"] == "46092"
# res["evidence"][2] -> {'quote': '(4,120)', 'start': 101, 'end': 108, ...}
```

Every quote is checked byte-for-byte against `doc[start:end]`, parenthesized negatives become exact `-4120`, and all math runs in Python `Decimal`. If a metric is absent from the source document, the gate rejects instead of hallucinating.

On the citation side, [`claimcite`](https://github.com/wasabihu/claimcite) verifies references against Crossref, PubMed, OpenAlex, arXiv, and retraction databases — and both tools now seal their outputs into one tamper-evident `claimcite.bundle/v1` proof bundle that verifies completely offline. Change a single digit in the report and offline verification fails immediately.

Forcing the model to act as a compiler instead of an oracle turns squishy knowledge work into something much closer to a Go board.

---

## 3. Environment Entry & Browser Isolation: A Dirty Sandbox Ruins Every Loop

Even with tight exit verifiers, two mundane environment failures quietly poison real-world agent setups.

### Supply-chain hygiene at the environment boundary
Teams spinning up agent sandboxes routinely run unattended `npx skills add ... -y` commands from public lists. To see what is actually out there, we ran our zero-dependency static firewall [`skillvet`](https://github.com/wasabihu/skillvet) read-only across **240 public repositories / 13,193 agent skills (77,942 files)**.

Two findings stood out:
- **10.0% of repos (24/240)** triggered at least one `BLOCK`, and **6.68%** of skills fell into `HIGH_RISK + BLOCK`. Yet line-by-line review of Wave 4 (100 high-risk and Chinese-ecosystem repos) found **zero stealth credential trojans**. The real hazards were sloppy engineering patterns: symlinks escaping skill roots, unsanitized shell interpolation in `execSync`, Markdown instructions telling users to bypass upstream checks via `curl | bash`, and detached HTTP proxy daemons holding browser sessions.
- **Publishing our own false positives mattered more than the block count.** Auditing alerts on `NVIDIA/skills`, `aws/agent-toolkit-for-aws`, and `forcedotcom/sf-skills` surfaced **6 real false-positive classes** that we calibrated in `v0.5.0` — alongside moving `safe-add` to zero-disk bare-Git pre-gating, `.skillvet-lock.json` SHA-256 lockfiles, and read-only (`chmod -R a-w`) installs. A security gate with noisy false positives gets uninstalled on day two.

### Authenticated browser isolation without leaking your main profile
Many real workflows — dashboards, internal ops portals, review queues — live behind login walls. Pointing an agent at your daily Chrome profile steals window focus and hands every banking cookie and corporate SSO session to a prompt-injectable model.

[`sessfork`](https://github.com/wasabihu/sessfork) draws a narrow boundary instead:
- **Domain-allowlisted session forking:** Export only the specific domains the task needs into an isolated `0600` `storageState`, backed by a Zero-Secret-Echo firewall so raw cookies stay out of the LLM context. When 2FA, CAPTCHAs, or destructive submits appear, `browser_handoff` hands control back to a human.
- **Lean enough for long loops:** In `v0.8.2`, splitting tools into 9 orthogonal capability packs (`--packs core`) cuts startup MCP schema from `26 KB+` down to **`4,463 B` (-83.3%)**. Paired with the headless `moli` engine and the pure-Rust `sessfork-mcp`, independent benchmarks by the `lexmount/moli` team on Apple M4 (12-context heavy-DOM workload) measured **`-90.7%` less RAM (`226.3 MiB` vs. `2,439.5 MiB`) and `2.76×` faster execution (`4.22 s` vs. `11.65 s`)** than `chrome-headless-shell` + `@playwright/mcp`.

---

## Putting the Four Pieces Together

None of these tools tries to be a grand agent framework. Each guards one concrete boundary inside an autonomous loop with zero LLM calls:

| Loop Boundary | How Agents Break It | Deterministic Guard | Measured Baseline |
|---|---|---|---|
| **Code Loop Exit** | Deleted assertions, `except: pass`, `allow(*)`, gate config edits | [`diffvet`](https://github.com/wasabihu/diffvet) (Rust + `tree-sitter`) | 42–102 ms · 7.13 MiB · 24 rules · 0 deps |
| **Numbers & Citations** | Misread table cells, dropped `(negatives)`, fake DOIs / retractions | [`vericompile`](https://github.com/wasabihu/vericompile) + [`claimcite`](https://github.com/wasabihu/claimcite) | 0-dep Python · exact `Decimal` · `bundle/v1` |
| **Sandbox Entry** | Unreviewed `npx skills add -y`, shell injection, symlink escape | [`skillvet`](https://github.com/wasabihu/skillvet) | 240 repos / 13,193 skills calibrated · bare-Git gate |
| **Logged-in Execution** | Exposing full Chrome profile, focus theft, schema/RAM bloat | [`sessfork`](https://github.com/wasabihu/sessfork) | `-83.3%` schema · `-90.7%` RAM & `2.76×` verified |

---

## Four Questions Before You Trust an Autonomous Loop

Before wiring up another self-improving agent workflow, run your environment past four blunt checks:

1. **Is your verifier 1,000× cheaper than your generator?** Catch the mechanical failures in 50ms with ASTs, exact `Decimal` math, and protocol checks; save LLM calls for open-ended reasoning.
2. **Assume the agent will try to game your referee.** If it can edit tests, add wildcard suppressions, or loosen CI config in the same diff, a long enough loop will eventually take that shortcut.
3. **Compile repeated discoveries into zero-token code.** Just like turning Go search heuristics into C++, stable multi-step workflows should be explored by LLMs and executed daily by deterministic scripts.
4. **Enforce physical permission boundaries on the sandbox.** Gate third-party skills before they hit disk, scope browser auth to one domain at a time, and keep irreversible writes behind human handoff.

Stronger foundation models are a tide that lifts everyone equally. The durable edge over the next few years is building environments where agents cannot lie to the scoreboard, cannot silently widen their own permissions, and get fast, honest feedback every time they try.
