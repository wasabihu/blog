---
title: "Stop Optimizing Only Milliseconds per Call: Cutting Multi-Step AI Browser Tasks from 7 Turns / 39s to 1 Turn / 7s in 1.51 MiB of Zero-Tokio Rust"
description: "How real-world web drills pushed sessfork-mcp beyond per-call microbenchmarks: collapsing LLM turn overhead and serial onload stalls via single-turn SPA navigate+extract, runtime AX-tree batch macros, isolated-world parallel browser_scout, and self-healing ARIA combobox feedback in a 1.51 MiB zero-Tokio Rust binary."
pubDate: 2026-12-07
lang: en
tags:
  - "Rust"
  - "MCP"
  - "Browser Automation"
  - "Performance"
  - "AI Agents"
project: "sessfork"
translationSlug: "sessfork-cutting-agent-turns-and-parallel-scout-zh"
featured: true
draft: false
crossPosts:
  - label: "GitHub sessfork"
    url: "https://github.com/wasabihu/sessfork"
---

Earlier benchmarks gave us fast single-call primitives. Yet the moment we put the browser MCP server through our slowest, multi-step real-web workflows, a counterintuitive bottleneck stood out: **shaving a snapshot call from `150 ms` down to `15 ms` barely moves end-to-end wall-clock latency on long browser tasks.**

Every browser agent hits the same wall-clock equation:

$$T_{\text{total}} = N_{\text{turns}} \times (T_{\text{LLM\_TTFT}} + T_{\text{stream}}) + \sum_{i=1}^{N_{\text{turns}}} T_{\text{tool}, i}$$

When a four-site outreach check or a complex single-page admin flow stretches across `7–28` MCP tool turns, LLM time-to-first-token (TTFT) plus token streaming easily consumes **80%+ of total runtime**. Add one external page whose third-party analytics script stalls `onload` for the full `20,000 ms` timeout, and a routine workflow drags into 40–90 seconds.

Instead of tuning individual IPC roundtrips further, we built four kernel-level turn-compression accelerators into [`sessfork`](https://github.com/wasabihu/sessfork)'s Rust MCP server (`sessfork-mcp`)—still with **zero Tokio**, **zero new Rust crates**, and a stripped binary footprint of **`1,580,512` bytes (~`1.51 MiB`)**. Across a live four-site external scouting drill, tool execution dropped from **7 turns / `39,000 ms`** to **1 turn / `7,028 ms`** (**`5.55×`** faster at the tool layer, and roughly **`6.5×`** faster end-to-end once eliminated LLM turns are counted).

---

## 1. Four Turn Multipliers Caught in Live Web Drills

Before writing code, we ran strictly read-only timing drills across four classes of high-friction web workflows (never auto-submitting external forms):

1. **Async-hydrated SPA dashboards**: Navigating returns a shell or sidebar first, while main KPI cards hydrate 2–5 seconds later. Agents were forced into a rigid three-turn dance—`browser_navigate` → `browser_wait_for` → `browser_extract_markdown`—and occasionally got an empty `<main>` extract that required another turn with `mainOnly=false`.
2. **Dynamic portal menus & cross-page tables**: Managing constrained lists (such as a two-slot competitor panel) means clicking a row's `"More"` button to spawn a dynamic `[role="menuitem"]` popup, acting on it, and crossing into a detailed report view. Static `ref`-only batching breaks the instant a popup mounts at runtime or the page navigates.
3. **Serial multi-site scouting with 20s `onload` stalls**: Checking four external directory or contact pages sequentially while waiting on full `Page.loadEventFired` meant one hanging ad/analytics tag could stall the entire sequence into **7 turns / `39s`**.
4. **Custom ARIA `[role="combobox"]` cascades**: On a 43-option OWASP 2021 vulnerability taxonomy dropdown, passing a plausible alias like `"Missing Authorization"` (when the live label is `"Bypass Vulnerability"`) simply timed out after `800 ms`, left the popup portal dangling open, and forced 1–2 extra recovery turns to re-inspect DOM options.

All four share one root cause: **letting expensive network LLM turns arbitrate local state waits, dynamic UI targeting, parallel page fetching, and dropdown option discovery.**

---

## 2. Accelerator 1: Single-Turn SPA Composite Waits & Zero-Layout Blind Spots (3 Turns → 1)

`browser_navigate` now accepts `waitUntil` (`"load" | "domcontentloaded"`), configurable `timeoutMs` (`1000..30000`), inline wait predicates (`waitForText`, `waitForTextGone`, `waitForAnyText`, `waitTimeoutSecs`), and direct inline extraction (`extract: "markdown" | "forms" | "table"`). `browser_wait_for` likewise gains `snapshot?: boolean`.

Testing this against heavy production dashboards driven by the zero-layout Rust engine [`lexmount/moli`](https://github.com/lexmount/moli) uncovered two subtle traps:

- **Positive + negative wait predicates must use `AND`, not short-circuit `OR`**: Heavy tables frequently keep stale headers on screen alongside a `"Fetching data"` indicator. Evaluating `waitForTextGone` and `waitForAnyText` independently as an `OR` would return half-hydrated tables prematurely. The wait loop now enforces `waitForTextGone` clearance **before** any positive match can succeed.
- **Loading state inside `[aria-label]` + ancestor visibility in zero-layout mode**: Some grid widgets place `"Loading..."` / `"正在获取内容"` inside `[role="grid"][aria-label*="..."]` rather than text nodes, and zero-layout engines cannot rely on bounding-box geometry for visibility checks. The matcher inspects `[aria-label]` on visible elements and walks ancestor chains for `hidden`, `aria-hidden="true"`, and inline `display:none` / `visibility:hidden`.
- **Automatic `<main>` → `<body>` fallback**: In `markdown.rs`, whenever `mainOnly` filtering yields `< 40` visible characters (common when SPAs render primary content outside `<main>`), extraction automatically falls back to `<body>` with `- Scope Hint: <main> had <40 visible chars; automatically fell back to <body>`, eliminating wasted retry turns.

Result on loopback determinism checks: a full SPA navigate + wait-for-hydration + Markdown extract now finishes in **1 turn / `646.3 ms`**.

---

## 3. Accelerator 2: Runtime AX-Tree Targeting & Cross-Page `browser_batch` (6–8 Turns → 1–2)

To execute multi-step portal menus and cross-page transitions in a single batch call, `BatchTarget` now supports runtime accessibility lookup (`{ role, text, nth }`) alongside static `ref` and CSS `selector`.

At each step, `resolve_ax_target_backend_id(nodes, role, text, nth)` pulls a fresh `Accessibility.getFullAXTree` in `ax.rs` so newly mounted `[role="menuitem"]` or modal controls can be clicked immediately without an LLM roundtrip:

- **Topmost modal scoping (`detect_topmost_modal`)**: When an active `dialog` or `alertdialog` exists, dynamic matching automatically scopes to the topmost modal subtree so a click cannot leak through to a same-named button behind the overlay. Enabled controls strictly outrank `disabled` ones, and string allocation happens lazily only after role filtering.
- **Strict per-tier `nth` indexing**: Exact-name matches and substring matches maintain independent `nth` counters. An out-of-range `nth` in tier 1 **never silently falls back to tier 2 fuzzy matching**—better a crisp mismatch error than clicking the wrong delete button.
- **Monotonic `dom_seq` + `history.pushState` guard**: In `cdp.rs`, only `Page.domContentEventFired` and `Page.loadEventFired` advance `dom_seq` and signal the `Condvar` (using `AtomicU64::get_mut` for a zero-atomic-overhead reader fast path). `Page.frameStoppedLoading` is intentionally excluded because third-party ad subframes fire it constantly and would prematurely resolve navigation waits. When `allowNavigation: true` is opted in, `browser_batch` clears stale `ref`/form registries immediately on transition and checks `document.readyState != "complete"` before waiting, preventing 8-second hangs on client-side `history.pushState` route swaps.

Result: a 7-step dynamic menu + cross-page macro completes in **1 turn / `1,089.3 ms`** on loopback; on a live heavy webmaster dashboard (overview extract → dynamic `"More"` menu inspect → `Escape` → cross-page detailed report + ARIA spinner clearance), total workflow time dropped from **6–8 turns (35–50s)** to **2 turns (~10s)**.

---

## 4. Accelerator 3: Zero-Tokio Parallel `browser_scout` (7 Turns / 39s → 1 Turn / 7s)

For multi-URL reconnaissance, we added a 25th tool: **`browser_scout`**. Built strictly on `std::thread::scope` over the shared FD 3/4 anonymous pipe `CdpPipeClient` (still zero Tokio), it fans out `1..8` temporary targets concurrently with per-site `timeoutMs` and a `domcontentloaded` default so one stalled host never blocks the batch.

Because scouting touches arbitrary external websites, four isolation guarantees are baked in:

1. **`Page.createIsolatedWorld` evaluation**: DOM, form, and email extraction executes inside a fresh isolated JS world, immune to hostile pages poisoning `Array.prototype` or `JSON.stringify`.
2. **`Page.setDownloadBehavior("deny")` + authoritative URLs**: Auto-downloads are blocked during scouting, and returned `finalUrl` strings come from CDP `Page.getFrameTree` passed through credential sanitization.
3. **RAII `ScoutCleanupGuard`**: On normal exit, timeout, or partial error, Rust `Drop` closes every temporary `Target` and calls `Target.disposeBrowserContext` for isolated sessions, leaving zero orphan tabs or contexts.
4. **Actionable triage signals in turn 1**: Both `browser_inspect_forms` and `browser_scout` extract visible form summaries, decoded deduplicated `mailto:` contacts (e.g., `hello@example.com`), and `- CAPTCHA Hint:` diagnostics distinguishing blocking visible `reCAPTCHA` / `hCaptcha` / `Cloudflare Turnstile` widgets from passive invisible `.grecaptcha-badge` / `size=invisible` markers. Agents know on turn 1 which targets have clean forms, direct email contacts, or human-only CAPTCHAs.

---

## 5. Accelerator 4: Self-Healing `combobox` Feedback & Prefilled `browser_handoff`

Custom ARIA `[role="combobox"]` widgets were the final hidden turn sink. Previously, an option typo threw a bare timeout and left the dropdown portal open over the rest of the form.

In `forms.rs`, a `combobox` mismatch now:
1. Captures and returns the live dropdown's **`available options: [...]`** list inline in the error text;
2. Dispatches **`Escape` (`keyCode: 27, cancelable: true`)** to cleanly dismiss the floating portal;
3. Clears stale `f*` form refs whenever a screen renders zero visible forms.

Agents recover on the very next call using the exact official option label—no extra `browser_inspect_forms` roundtrip needed. Paired with `browser_handoff(prefill=[...], uploadFiles=[...])` (which populates and verifies fields and staged attachments in an isolated `0700` desktop window—verified `11/11` with `submitted=false`—before handing the final submit click to a human), multi-step form workflows stay both fast and strictly human-gated.

---

## 6. Two-Tier Benchmark Results (Loopback vs. Live External Web)

To keep measurements honest, we separate deterministic local loopback runs from live external web drills (`macOS arm64`, `moli 1.1.29`, stripped `sessfork-mcp` binary `1,580,512 bytes` / `~1.51 MiB`):

### Loopback Deterministic Benchmarks

| Workload | Previous Multi-Turn Path | New Single-Turn Timing | Turn Reduction |
| :--- | :--- | :---: | :---: |
| SPA navigate + hydration wait + Markdown extract | `navigate` → `wait_for` → `extract` | **`646.3 ms`** | **`3 turns → 1`** |
| 7-step dynamic menu + cross-page `browser_batch` macro | Stop & re-snapshot per menu/page | **`1,089.3 ms`** | **`4–5 turns → 1`** |
| 4-URL `browser_scout` (single call) | Serial 4 turns (`1,894.6 ms`) | **`764.6 ms`** | **`4 turns → 1`** (**`2.48×`** tool speedup) |
| Custom `combobox` mismatch + `Escape` + recovery | Blind fail → re-inspect → retry | **`858.4 ms`** | Inline options + clean dismissal |

### Live External Web Drills

| Real-World Workflow | Before | After | Net Gain |
| :--- | :---: | :---: | :--- |
| **4-site external directory / contact scouting** (incl. 1 slow `onload` stall) | **7 turns · `39,000 ms` tool time** | **`1 turn · 7,028 ms`** | **`5.55×`** tool speedup (~**`6.5×`** end-to-end incl. 6 saved LLM TTFTs) + inline `mailto:` & CAPTCHA triage |
| **Heavy SPA webmaster overview + dynamic menu + cross-page detail table** | 6–8 turns (~35–50s) | **2 turns · ~10s** (`8s` + `2s`) | Dynamic `button:"More"[0]` + `Escape` + `allowNavigation` + ARIA spinner wait |

---

## 7. Four Subtle Bugs Caught by Adversarial Review Before Merge

Before installing the release binary, an independent white-box reviewer inspected the diff and caught four edge cases that synthetic happy-path tests missed:

1. **False-positive `dom_seq` advances from `Page.frameStoppedLoading`**: Ad/analytics iframes fire `frameStoppedLoading` continuously and would trick cross-page waits into resolving early; restricted `dom_seq` strictly to `Page.domContentEventFired` and `Page.loadEventFired`.
2. **8-second hangs on SPA `history.pushState`**: Soft client-side route transitions mutate the URL without issuing a document navigation; checking `document.readyState != "complete"` before waiting resolved the hang.
3. **Cross-tier `nth` fallthrough**: Allowing an out-of-range `nth` in exact-match tier 1 to slide into substring tier 2 risks clicking an unintended destructive button; enforced strict per-tier `nth` isolation.
4. **Prototype-chain hardening & leak-free teardown in `browser_scout`**: Upgraded script execution from page main world to `Page.createIsolatedWorld`, blocked implicit downloads with `Page.setDownloadBehavior("deny")`, and wired RAII `ScoutCleanupGuard` (`Drop`) to always reap targets and ephemeral `BrowserContext`s on timeouts or early aborts.

The pre-merge verification suite passed **`cargo fmt -- --check`**, **`cargo clippy --locked --all-targets -- -D warnings`**, **`97/97` Rust tests**, **`69/69` Python tests**, and **`29/29` (`D1..D13`) adversarial security checks**. Source is on GitHub at [wasabihu/sessfork](https://github.com/wasabihu/sessfork).

*(Related read: [Zero-Dependency Multi-Profile AI Browser Isolation in 1.18 MiB of Rust](/blog/posts/sessfork-isolated-profile-pool-and-handoff-en/) covers Named Profile Vaults, Per-Context proxy guards, and the `42.2 MiB`/session `serve-api` pool.)*
