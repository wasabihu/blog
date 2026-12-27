---
title: "I Asked My Coding Agent If It Would Ditch My Rust Browser MCP (and Fixed 4 Things It Hated)"
description: "After five real sessions, I asked my agent if it would ditch my Rust browser MCP (sessfork) for Playwright or Chrome DevTools. It caught a token-saving flag burning 24 extra calls, plus 4 rough edges I fixed that night."
pubDate: 2026-12-27
lang: en
translationSlug: "sessfork-agent-as-a-user-dogfooding-review-zh"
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

At the end of a long Sunday, after my coding agent spent five real sessions living inside my own MIT-licensed Rust browser MCP ([`sessfork`](https://github.com/wasabihu/sessfork) `v0.8.2` + its zero-layout engine, `sessfork-moli`), I stopped and asked it for a blunt postmortem.

Not *"give me three nice suggestions."* I asked straight out:

**"Based on everything you ran today, if you got to pick your own stack tomorrow, would you throw `sessfork` away and switch to Playwright MCP, Chrome DevTools MCP, or another open-source tool?"**

Two things caught me off guard. First, it refused to switch — for very grounded reasons around Chrome session forking, 2FA handoff, and memory footprint. Second, the single biggest turn-waster it exposed wasn't a rendering bug in the engine at all. It was a "token-saving" feature I had been fairly proud of shipping.

Here is what actually broke across those five sessions, how the agent stacked `sessfork` up against the obvious alternatives, and the four fixes I shipped that same night.

---

## Five Real Sessions, Not Synthetic Benchmarks

Unit tests are polite. Five messy real-world browser jobs in one day are not.

**1. Silent background engagement on X.** The agent liked, replied to, and verified **7/7** multilingual technical comments (English, Chinese, Japanese, plus emoji) in the background without stealing Chrome focus once. The catch: every reply button click came back as `PENDING_NETWORK`, because the post mutation hadn't settled yet. The agent burned **7 extra `eval` turns** just to confirm each reply actually landed and grab the permalink.

**2. Debugging PyPI Trusted Publisher setup.** The core handoff flow worked cleanly: `browser_handoff` popped an isolated Chrome window for 2FA, returned **3 target-domain cookies** into headless Moli (automatically dropping **5 foreign cookies**), and Moli then ran three background fill-and-submit rounds to surface a sneaky package-name similarity collision (`#errors`). Two rough edges immediately showed up:
- `browser_fill_form(submit=true)` only replied `5/5 verified, submitted=true`, hiding the resulting URL and error banner, so the agent had to run an extra `browser_snapshot` after every single submit.
- Pausing for five minutes to pick a different package name triggered idle tab reaping. The next `browser_navigate(tabId=...)` died on the stale ID and wasted another full LLM turn.

**3. Prefilling two open-source grant forms in parallel.** Both applications needed human eyes before hitting Submit, so `browser_handoff` prefilled **6/6** and **9/9** fields into two separate isolated review windows and stopped cold before submission. Launching both concurrently slammed straight into my own 2-second launch cooldown (`1837ms remaining`), burning a whole model retry turn over less than two seconds.

**4. Multi-link scouting.** Given five URLs to inspect, the agent fired **5 parallel `browser_navigate` calls** instead of calling `browser_scout` once. Why? Because I had hidden `browser_scout` inside an optional pack.

**5. The three-tier climb on X encrypted DMs (`/i/chat`).** This one mapped the exact architecture boundaries in live traffic:
- **Zero-layout Moli** rendered the sidebar, while the **203-module** micro-frontend stayed unhydrated — the expected ceiling of a zero-layout engine.
- Falling back to **`@playwright/mcp`** running `chrome-headless-shell` got slapped with an instant **HTTP 403**.
- Seeding an isolated real Chrome profile via **`sessfork seed`** sailed past anti-bot checks and landed cleanly at the E2EE PIN recovery gate.

Glancing at memory while debugging drove the point home: `sessfork-mcp` sat at **`2–16 MB`** of RAM, versus **`47–62 MB`** per idle Node MCP process. More importantly, `chrome-headless-shell` turned out to be the awkward middle child — nowhere near as light as zero-layout Moli, and nowhere near as bot-resistant as real Chrome. If an L2.5 tier belongs in this stack at all, it wants a real isolated, anti-fingerprint Chromium kernel (like a `moltskin-chromium` preset), not headless shell.

---

## The Most Counter-Intuitive Bug Was My Own Optimization

The biggest facepalm of the evening had nothing to do with cookies or DOM hydration. It was `--packs=core --dynamic-packs`.

On non-lazy CLI clients that dump every MCP tool schema into the initial prompt, hiding secondary tools behind dynamic packs genuinely saves roughly **80%** of upfront schema tokens. That is why I built it.

On a desktop host that **already lazy-loads MCP tool schemas**, stacking `--dynamic-packs` on top did the opposite of what I intended:

- Across four sessions, the agent burned **24 extra `browser_load_pack` wrapper turns** just unlocking tools it already needed.
- Worse, keeping high-leverage tools like `browser_scout` and `browser_batch` out of sight meant the model stopped thinking to reach for them, falling back to five separate navigations instead of one batch call.

If you build MCP servers, check whether your target host already defers tool definitions before adding a server-side pack loader. Switching that lazy-loading host to static `--packs=all` wiped out all 24 wasted calls immediately.

---

## "Would You Replace It?" — An Honest Breakdown

Coming back to the blunt question I started with, here is how the agent weighed the alternatives after using them side by side:

| Alternative | Where It Wins | Why It Didn't Win the Daily Slot | Role in the Stack |
|---|---|---|---|
| **Playwright MCP** | Full Blink rendering compatibility | No domain-scoped session forking from existing Chrome, no 2FA handoff, heavier RAM/snapshots, and headless still hits 403s | Heavy fallback, not a lightweight daily driver |
| **Chrome DevTools MCP** | Deep low-level inspection (it's what spotted those 203 unhydrated JS modules) | Way too verbose and granular for routine reading and form filling | Complementary debugger |
| **Vercel `agent-browser`** | Crisp, intuitive CLI verbs worth borrowing | No existing-Chrome cookie/LocalStorage forking, no 2FA return flow, no zero-secret-echo guardrails | Great UX inspiration for CLI ergonomics |
| **`browser-use` / `Stagehand`** | Standalone autonomous web tasks | **Hard no for a coding agent:** nesting a second LLM loop inside a browser tool double-bills tokens and turns execution into a slow black box | Wrong abstraction — coding agents want deterministic primitives |

That last row is the sharpest design principle I took away from the whole review. A coding agent *already is* an LLM reasoning loop. Handing it a browser tool that runs its own inner LLM loop just hides state, multiplies latency, and bills you twice. What a coding agent actually wants is fast, deterministic primitives that keep sessions isolated and stop forcing pointless extra turns.

---

## Four Fixes Shipped the Same Night

While the irritation was still fresh, I opened the repo and shipped all four P0 friction fixes in one commit ([`863773a`](https://github.com/wasabihu/sessfork)), plus a quick local cleanup.

### 1. Queue `browser_handoff(start)` cooldowns internally instead of failing the turn

Previously, launching two isolated review windows concurrently rejected the second call with a cooldown error, forcing the LLM to spend a whole extra turn retrying two seconds later.

Now the cooldown sleep happens *after* all fail-fast preflight checks pass. Bad arguments or missing replacement targets still fail immediately in milliseconds; valid back-to-back launches simply serialize inside the server for the remaining cooldown window. In a live check launching two concurrent windows, they spaced out cleanly at **`2.22s`** with **`0`** orphan processes and zero retry turns.

### 2. Auto-recover idle-reaped `default` tabs on `browser_navigate` (without weakening isolation)

When you step away for five minutes and idle reaping clears the default tab, calling `browser_navigate` with the previous `tabId` now spins up a fresh default tab and annotates the header:

```text
- Tab Note: previous tabId 'tab-1' expired after idle timeout; navigated in new tab
```

The important part is what it *refuses* to auto-recover. Unknown IDs, isolated or profile-bound tabs, tabs you explicitly closed, and non-navigate actions (like clicking a button on a dead tab) stay strictly fail-closed. Convenience should never silently cross an isolation boundary.

### 3. Event-driven `settleMs` + redacted `### Post-Submit` summaries

`browser_fill_form` and `browser_click` now accept an event-driven `settleMs` budget (`0..5000ms`): if the action triggers async network writes, the server waits for those writes to land and grants up to `250ms` for the follow-up DOM mutation instead of burning a blind sleep.

Right after settling, the receipt appends a read-only `### Post-Submit` block with the new URL, page title, visible error/success banners, and active dialogs. Going back to the PyPI name-collision round, the agent now gets the answer in the same turn:

```markdown
### Post-Submit
- URL: https://pypi.org/manage/account/publishing/#errors (changed)
- Page Title: Trusted Publisher Management · PyPI
- Alerts:
  - This project name is too similar to an existing project
```

To protect `sessfork`'s zero-secret-echo rule, a unit test asserts that the summary script never reads `.value` from any form input, while redacting URL userinfo, sensitive query tokens, OAuth fragments, and Bearer/JWT strings anywhere in URLs, titles, or banners.

### 4. CLI verb aliases + shrinking `state.json` by 60%

Borrowing directly from `agent-browser`'s clean ergonomics, `sessfork` now supports `sessfork status`, `sessfork refresh`, and `sessfork prune` as first-argument verb aliases—matched strictly on the exact token so real domains like `status.github.com` keep working as expected.

Running `sessfork --prune` right after dropped `state.json` from **`9.36 MiB` to `3.76 MiB`**, clearing **49 oversized (`>32 KiB`) cache keys** with **`0`** auth cookies lost.

---

## Takeaway

Letting your agent dogfood your own tool across five messy real jobs—and explicitly asking it why it would replace you—beats synthetic per-call benchmarks every time. Microbenchmarks tell you how fast a click is; real sessions tell you where you're quietly burning 24 wrapper turns, forcing blind follow-up snapshots, or pretending a headless shell can pass for real Chrome.

[`sessfork`](https://github.com/wasabihu/sessfork) is MIT-licensed on GitHub, and all four fixes are already in `main`. If you build MCP tools for coding agents, try asking yours at the end of the day what it would swap you out for—you might fix your four most annoying bugs before midnight.

---

<details>
<summary>Quick reference: the 5 sessions and the same-evening fixes</summary>

| Session | Friction Observed | Fix (`863773a` + config) |
|---|---|---|
| X background engagement (`7/7` replies) | Every click returned `PENDING_NETWORK`, forcing 7 extra `eval` turns | Event-driven `settleMs` (`0..5000ms`) + redacted `### Post-Submit` summary |
| PyPI Trusted Publisher (`2FA` + 3 rounds) | `browser_fill_form` hid `#errors` behind `5/5 verified`; 5-min pause reaped `tabId` | Post-submit URL/title/banner summary; auto-recover idle-reaped `default` `tabId` on `browser_navigate` (fail-closed everywhere else) |
| Dual grant prefills (`6/6` & `9/9` fields) | 2 concurrent `browser_handoff` launches hit `1837ms remaining` cooldown | Queue start cooldown internally after fail-fast preflight (live check: `2.22s` spacing, `0` orphans) |
| Multi-link scouting & 4-session tally | `--packs=core --dynamic-packs` on a lazy-loading host burned 24 `browser_load_pack` turns and hid `browser_scout` / `browser_batch` | Switched lazy-loading host to static `--packs=all` |
| X `/i/chat` 3-tier climb & CLI ergonomics | Moli 203 modules unhydrated, `chrome-headless-shell` instant 403, missing verb aliases | Isolated real Chrome via `sessfork seed`; added `status`/`refresh`/`prune` aliases; `sessfork --prune` shrank `state.json` `9.36 MiB → 3.76 MiB` (49 `>32 KiB` cache keys dropped, `0` auth cookies lost) |

</details>
