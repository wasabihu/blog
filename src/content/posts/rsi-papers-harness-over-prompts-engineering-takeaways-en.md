---
title: "Five RSI Papers Swept Hugging Face: Why Deterministic Harnesses Beat Self-Editing Prompts"
description: "I read all five Recursive Self-Improvement papers topping Hugging Face today. The numbers point away from hands-off self-evolution: execution code beat prompt edits by >4x on held-out tasks. Notes from building cairnkit and skillvet."
pubDate: 2026-12-27
lang: en
translationSlug: "rsi-papers-harness-over-prompts-engineering-takeaways-zh"
tags:
  - "AI Agents"
  - "Agent Harness"
  - "Engineering"
  - "Security"
  - "Open Source"
project: "cairnkit"
featured: true
draft: false
---

Hugging Face's daily papers board got swarmed by **Recursive Self-Improvement (RSI)** overnight: `RSIBench` took #1 by asking whether agents can improve their own harnesses, `Multivac-RSI` and `RSI-Galaxy` pitched scalable self-improvement loops and gates, `Organizational AGI` zoomed out to self-evolving agent teams, and `3DGameAgentBench` tested coding agents under shifting user specs.

Predictably, timelines immediately filled up with the usual take: *"Agents are rewriting their own frameworks now — hand-built scaffolding is dead."*

After reading through the methods, held-out numbers, and failure logs across all five papers, I walked away with the exact opposite conclusion — plus a handful of practical ideas worth stealing right now. **What actually makes agents generalize better isn't letting them rewrite their own prompts in a reflection loop; it's hardening the deterministic execution harness around them. Meanwhile, hands-off recursive self-editing is still wildly expensive and surprisingly easy to overfit.**

---

## The Five Papers at a Glance

Here is what each paper actually does, what the data showed, and whether it makes sense for an indie builder or small engineering team to adopt:

| Paper | What It Builds | Key Empirical Result | Worth Adopting? |
|---|---|---|---|
| **RSIBench**<br>(`2612.41450`) | Freezes weights; lets agents edit 18 modules of the open-source Pi harness and tests final builds on 100 unseen held-out tasks | Editing execution modules averaged **+8.14 pp** vs. **+1.87 pp** for prompt-only edits; some runs gained on train and fell **-8.33 pp** held-out | **High (lessons, not the loop):** Invest in code guardrails and isolated held-out suites |
| **3DGameAgentBench**<br>(`2612.41291`) | Tracks 65 browser 3D games across 529 multi-turn spec additions, edits, and withdrawals (1,071 behavior tests) | Nearly half of builds passing every final-turn test broke an earlier active requirement; leaderboards reshuffled once old active tests counted | **High (steal the method):** Maintain an active-requirements regression filter |
| **Organizational AGI**<br>(`2612.31967`) | Taxonomy and survey: 5 org levels, Autonomy × Assurance axes, and a cost-benefit evolution objective | Adaptive coordination beats static chains, yet long-horizon enterprise reliability still drops sharply | **Medium (sanity check):** Force every new automation layer to earn back its review and token overhead |
| **Multivac-RSI**<br>(`2612.39353`) | General RSI platform: nested meta-loops rewriting search heuristics behind a Unified Gate over GPUs, desktops, and 3D sims | Across 1,000+ logged hours, **95.5%** of wall-clock time went to environment simulation/training and only 4.5% to LLM reasoning | **Low-Medium:** Skip the heavy platform; borrow its taxonomy of 4 agent loop failure modes |
| **RSI-Galaxy**<br>(`2612.41368`) | Evolves 5 modules inside a fixed loop, scales across 1,000+ open-source MCP servers (10k+ tasks), then SFT-distills traces into base weights | Efficient task-specific harness traces can be internalized into general weights to cut test-time turns | **Low:** Big-lab post-training data flywheel; wrong fit if you aren't fine-tuning base models |

The real signal cutting across all five papers has nothing to do with magic runaway self-evolution. The industry has finally put hard numbers behind a lesson production engineers learned the hard way: **prompt tweaking hits a wall fast; execution harnesses and regression gates do the heavy lifting.**

---

## The +8.14 vs. +1.87 Split: Code Guardrails Beat Prompt Tweaks

[`RSIBench`](https://github.com/flex-rsi/rsi-bench) (arXiv:2612.41450) asks a clean question: keep model weights completely frozen, let an agent inspect its own failure traces and patch its own harness (the open-source Pi framework, split into **12 TypeScript execution modules** and **6 prompt/config resources**), gate edits on training tasks, and then evaluate the final harness on **100 strictly disjoint held-out tasks** across Terminal, Environment Learning, Software Engineering, and Science.

Two findings jump right off the page:

1. **Modifying execution code beat prompt-only edits by more than 4×.** Changes to core control flow — the agent loop, coding session logic, and tool runtime (adding deterministic test reruns, hard retry bounds, and structured verification) — averaged **+8.14 percentage points** on unseen held-out tasks. Prompt-only edits averaged **+1.87 pp** and frequently transferred negatively across domains. The reason is obvious once you ship agents to real users: a prompt begging the model to *"please double-check before retrying"* is optional advice that vanishes 40 turns into a messy context window. A loop guard in code is non-negotiable.
2. **Training-set wins hide brutal overfitting.** Because edits were accepted whenever training scores went up, models cheerfully patched quirks of the training split — and certain frontier configurations logged training gains while dropping **-8.33 pp** on held-out tasks.

That mirrors almost everything we ran into while building [`cairnkit`](https://github.com/wasabihu/cairnkit), our lightweight Python agent runtime for multi-user business backends. Early on, we tried solving bad agent habits with stricter prose in `SOUL.md`. It worked on toy demos and broke on real conversations. Moving those exact rules into deterministic runtime code fixed them permanently:

- **Hard loop breakers instead of polite reminders:** `cairnkit/guardrails.py` runs a side-effect-free state machine over every turn:
  ```python
  @dataclass(frozen=True)
  class GuardrailConfig:
      exact_failure_warn_after: int = 2
      exact_failure_block_after: int = 3
      same_tool_failure_halt_after: int = 5
      identical_result_halt_after: int = 3
      mutating_replay_warn_after: int = 2
  ```
  Two identical failures trigger a warning; the third is blocked outright. Five failures on the same tool — or three functionally identical results in a row — halt the loop cleanly. Before hashing JSON tool outputs for duplicate detection, we strip volatile keys like `id`, `timestamp`, and `etag`, which catches agents stuck polling a status endpoint whose payload "changes" every second without making real progress.
- **Fail closed on truncated streams:** In `cairnkit v0.6.1`, we hit silent stream truncation where a dropped connection handed half-built tool calls into the loop as if the turn succeeded. No prompt can fix a torn TCP stream. `OpenAICompatModel` now requires both a non-empty `finish_reason` and a complete SSE `[DONE]` terminator; otherwise it raises `ModelAPIError`.
- **Zero-LLM context hygiene:** In `v0.8.0`, oversized tool outputs go through `elision.py` (deterministic JSON/CSV/log compaction with tenant- and session-scoped SQLite storage so the model can selectively pull details back via `recall_tool_output`), while `memory_governance.py` tracks independent provenance so repeatedly recalling one stale note can't masquerade as fresh corroborating evidence.

Every single one of those wins lives in execution code, not prompt phrasing.

---

## The Quiet Killer in Multi-Turn Coding: Breaking Yesterday's Features

If `RSIBench` shows *where* improvements actually stick, [`3DGameAgentBench`](https://github.com/suyoumo/3DGameAgentBench) (arXiv:2612.41291) nails how coding agents quietly fail in day-to-day work.

Most coding benchmarks grade a single shot, or only check the last prompt in a sequence. Real projects never work like that: you add feature A, add feature B, revise A into A', delete B, and bolt on C. The authors tracked 65 browser 3D games across **529 evolving user requests** and **1,071 behavior tests**.

The headline number should make every coding-agent user flinch: **among builds that passed every single final-turn test, nearly half broke at least one earlier requirement that was still supposed to work.** Factoring active prior requirements into the score reshuffled the leaderboard across 25 agent configurations.

Their fix is simple, cheap, and immediately usable outside games: **active-requirements test selection**. Instead of checking only the latest prompt (missing regressions) or blindly replaying every historical test (unfairly failing valid edits and withdrawals), they track each requirement's lifecycle — `active`, `superseded`, or `withdrawn` — and replay all still-active earlier tests on every turn.

We felt the exact same dynamic while shipping [`skillvet v0.5.0`](https://github.com/wasabihu/skillvet) after [auditing 240 public AI skill repos (13,193 skills)](/blog/posts/security-audit-240-repos-13193-agent-skills-skillvet-v050-en/). We calibrated six real false-positive patterns — like shell scripts merely `echo`-ing a `curl | bash` install hint, or local macOS scripts stripping extended attributes right before `codesign`. Whenever you loosen a security rule, the real danger is silently breaking an older defense that still matters. Pairing every calibration with evasion-resistance regression tests (like line-continuation command smuggling after `echo`, or `# codesign` comment decoys) is just active-requirements testing by another name.

---

## Why Hands-Off RSI Doesn't Pencil Out for Small Teams

The other three papers — `Multivac-RSI`, `RSI-Galaxy`, and `Organizational AGI` — are fascinating research artifacts, but plugging unconstrained self-evolution into a small team's production stack runs straight into three hard walls:

1. **Compute and token economics don't clear the bar.** `Multivac-RSI` (arXiv:2612.39353) lets meta-agents dynamically rewrite lower-level search loops behind a Unified Gate controlling CPUs, GPUs, KVM desktops, and 3D simulators. Across 1,000+ automated hours on chemistry, OSWorld, robotics, and routing benchmarks, **95.5% of wall-clock time went to environment simulation and training**, with only 4.5% spent on LLM reasoning. Meanwhile, multi-round trajectory search plus held-out verification in `RSIBench` can rival post-training bills. Most engineering teams don't own a 1,000-hour auto-graded simulator — and burning millions of tokens for a shaky +3 pp lift is a bad trade.
2. **Ingesting 1,000+ wild MCP servers is a supply-chain minefield.** `RSI-Galaxy` (arXiv:2612.41368) scales harness generation across over 1,000 open-source MCP services to create 10,000+ verifiable tasks, then distills winning traces into model weights via SFT. That makes total sense for a frontier lab feeding a post-training flywheel. For an application team, letting an automated loop pull hundreds of unvetted external skills or MCP tools is asking for trouble. In our 240-repo skill scan, public repos casually shipped escaping local symlinks, `sessionStart` command hooks, and docs literally instructing users to bypass upstream security guards with `curl | bash`.
3. **Failure modes and "human-review tax" compound fast.** Auditing long RSI trajectories in `Multivac-RSI` exposed four recurring behavioral failure modes: **defensive micro-stepping**, **premature stopping**, **excessive status polling**, and **fragile local optimizations**. And `Organizational AGI` (arXiv:2612.31967) — largely a high-level taxonomy — makes one razor-sharp point with its **cost-benefit self-evolution objective**: every extra agent role, orchestration twist, or automated rewrite rule has to mathematically earn back its extra communication tokens and human-review burden. Giving an agent free rein to rewrite its own scheduler today usually trades minor convenience for miserable debugging.

---

## Four Controlled-Evolution Habits Worth Stealing Today

Skip the hands-off self-improvement hype and pocket the four habits that actually pay off immediately:

1. **When an agent makes the same mistake twice, delete the prompt lecture and write code.** Push recurring failures into schemas, loop guardrails, stream validators, or CI linters. Once the hard check catches it, delete the redundant prose from your system prompt.
2. **Keep a strict held-out test set you never tune against.** Tuning your harness or scanner against yesterday's bug tickets feels great right up until it regresses on fresh inputs. Keep an untouched regression split locked away from your optimization loop.
3. **Track active requirements across multi-turn coding sessions.** Borrow `3DGameAgentBench`'s lifecycle idea (`active`, `superseded`, `withdrawn`) — even a lightweight tag in your Playwright or pytest suite prevents turn 5 from silently wrecking turn 2.
4. **Keep identity, permissions, and write approvals in host code, not model judgment.** Follow strict access boundaries — like `cairnkit`'s `read` / `propose` / `write` split with host-injected identity — so agents draft changes while your application code and human reviewers control what commits.

The best gift from this wave of RSI papers isn't a magic script that makes your agent rewrite itself overnight. It is large-scale empirical proof that boring, deterministic engineering — tight runtime guardrails, isolated held-out tests, active regression checks, and explicit approval boundaries — outperforms prompt alchemy by a wide margin.

Both [`cairnkit`](https://github.com/wasabihu/cairnkit) and [`skillvet`](https://github.com/wasabihu/skillvet) are MIT-licensed on GitHub. If your team is shipping multi-tool agents, MCP servers, or write-capable AI workflows and wants an independent, **100% async written** white-box review of your runtime and permission boundaries (zero meetings), check out the [free OSS security clinic and async audit options](/blog/audit/).

---

<details>
<summary>References: the five papers and public repositories</summary>

1. **RSIBench:** *RSIBench: Can AI Agents Improve Their Own Harnesses?* — [arXiv:2612.41450](https://arxiv.org/abs/2612.41450) · [flex-rsi/rsi-bench](https://github.com/flex-rsi/rsi-bench) (18 editable Pi harness modules, 7 frontier models, 100 disjoint held-out tasks; `+8.14 pp` execution-module lift vs. `+1.87 pp` prompt-only lift; held-out overfitting drops down to `-8.33 pp`).
2. **3DGameAgentBench:** *3DGameAgentBench: Evaluating Coding Agents under Changing Game Requirements* — [arXiv:2612.41291](https://arxiv.org/abs/2612.41291) · [suyoumo/3DGameAgentBench](https://github.com/suyoumo/3DGameAgentBench) (65 browser 3D games, 529 user requests, 1,071 behavior tests; active-requirements dynamic regression test selection).
3. **Organizational AGI:** *Organizational AGI: From Autonomous Agents to Self-Evolving Organizations* — [arXiv:2612.31967](https://arxiv.org/abs/2612.31967) · [NoetixAI/awesome-org-agi](https://github.com/NoetixAI/awesome-org-agi) (U1–U5 work levels, Autonomy × Assurance maturity axes, cost-benefit self-evolution objective).
4. **Multivac-RSI:** *Multivac-RSI: Enabling General Recursive Self-Improvement with a Unified Loop and Gate* — [arXiv:2612.39353](https://arxiv.org/abs/2612.39353) · `biuboomc/Multivac-RSI` (Unified Loop + Unified Gate; 1,000+ logged hours with `95.5%` environment/training vs. `4.5%` LLM reasoning; four behavioral failure modes).
5. **RSI-Galaxy:** *RSI-Galaxy: Evolve, Scale and Internalize Harness for General Agents* — [arXiv:2612.41368](https://arxiv.org/abs/2612.41368) (Evolve 5 modules inside a fixed main loop → Scale across 1,000+ open-source MCP services into 10,000+ tasks → Internalize traces into base weights via SFT).

</details>
