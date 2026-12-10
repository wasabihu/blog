---
title: "Don't Put a Vector DB in Your Browser MCP: Zero-LLM Site Memory, 3-Layer First-Principles Speedups, and 40 Security Probes"
description: "How sessfork v0.7.0 fits same-origin procedural site memory, 3-layer storage/IPC/incremental-AX optimizations (296x --refresh short-circuit, 80.2x AX delta sync, -83.1% core schema), 3-primitive fingerprint browser launchers, and 40/40 adversarial security probes into a 2.25 MiB zero-Tokio Rust MCP server."
pubDate: 2026-12-10
lang: en
tags:
  - "Rust"
  - "MCP"
  - "Browser Automation"
  - "Performance"
  - "Security"
  - "AI Agents"
project: "sessfork"
translationSlug: "sessfork-v070-site-memory-and-3layer-perf-zh"
featured: true
draft: false
crossPosts:
  - label: "GitHub sessfork"
    url: "https://github.com/wasabihu/sessfork"
---

Every time you start a clean AI agent session on the same internal SaaS console, it pays the exact same discovery tax again: misreading loading skeletons, hunting through nested row menus, guessing synonym labels inside 40-item custom ARIA comboboxes, or clicking an `isTrusted`-only button three times.

The knee-jerk solution is to bolt a vector database and LLM summarization loop onto the browser MCP server. From first principles, **putting free-text LLM summaries into browser memory adds token tax while opening a persistent prompt-injection hole**: any untrusted webpage can plant text that gets summarized into disk memory and replayed into every future session.

In [`sessfork v0.7.0`](https://github.com/wasabihu/sessfork), we shipped three major upgrades inside the same **zero-Tokio, zero-telemetry, `2,357,664`-byte (`2.25 MiB`)** pure-std Rust binary (`sessfork-mcp`):

1. **Zero-LLM Same-Origin Procedural Site Memory (V1.5 + V2)**
2. **Layer 1–3 First-Principles Performance Subtraction (storage tail pruning, incremental AX deltas, micro-fences, and `--toolset core`)**
3. **3-Primitive Fingerprint Browser Launchers & `40/40` Adversarial Security Probes (`D1..D15`)**

![Sessfork Site Memory Learning Curve & Drift Self-Heal (gpt-6.2-sol)](/blog/images/sessfork-v070-learning-curve-en.svg)

---

## 1. Zero-LLM Site Memory: Memorize Deterministic Handles, Never Page Prose

Before writing a line of code, we drew hard boundaries across three memory tiers:

| Tier | What it stores | Owner |
| :--- | :--- | :--- |
| **L1 · Auth & Profile State** | `HttpOnly` cookies, `localStorage` JWTs, per-context proxy/emulation | `state.json` + `~/.sessfork/profiles/<name>/` |
| **L2 · Episodic / Chat Summaries** | User intent, conversation conclusions | **Permanent Non-Goal** (belongs in host agent / separate KB, never `sessfork-mcp`) |
| **L3 · Procedural Site Memory** | Parameterized `SitePlaybook`s, `comboboxAliases`, `SiteWaitPreset`, `preferredProfile`, `knownCaptcha`, `preferTrustedClick` | **`~/.sessfork/sites/{host}.json`** (`0600` + `O_NOFOLLOW`) |

### 1.1 How It Works & Clean-Session Benchmarks

On every `browser_navigate` or tab switch, `sessfork-mcp` reads `~/.sessfork/sites/{host}.json` strictly for the exact host (no parent-domain or subdomain inheritance) and prepends a single control-character-scrubbed header line:

```text
- Site Hint (local host preset): visits=3, quirks=[preferTrustedClick], wait={waitUntil=domcontentloaded}, playbooks=[export_csv(hits=2)]
```

We evaluated this across a local `127.0.0.1` **6-scenario SPA trap arena**, spawning a brand-new cleared session on every single run (`R1 → R7`):

- **Hard-trap reliability:** `@playwright/mcp` failed **W2 (`0%` on a 40-option custom ARIA combobox)** and mostly failed **W4 (`0%–16.7%` on an `isTrusted` draft button)**, finishing `19/30` on `gpt-6-luna` and `6/10` on `gpt-6.2-sol`. **`sessfork` passed `100%` across all 6 scenarios on both models** (`123/123` on `gpt-6-luna`; `41/41` on `gpt-6.2-sol`).
- **Strong-model compounding (`gpt-6.2-sol`, 1-round verified):** On W1 (SPA skeleton + dynamic `"More"` menu + CSV export), saving `export_csv` on Visit 1 collapsed Visit 2+ execution from **`6.5` tool calls (`280,525` input tokens) down to `2.0` calls (`126,983` tokens — `-69.2%` calls, `-54.7%` input tokens)**. On W4 (`isTrusted` draft editor), input tokens dropped **`-34.5%`** on Visit 2 and **`-20.8%`** steady-state.
- **One-round drift self-heal (`W6`):** On Run 6, the server intentionally renamed `"More"` → `"Row Actions"`, `"Export CSV"` → `"Download Report CSV"`, and `"Bypass Vulnerability"` → `"Access Control Bypass"`. After 2 consecutive failures, stale playbooks auto-hidden from `- Site Hint:` and mismatched aliases are purged; both models passed Run 6 and Run 7 at `100%` and snapped back cleanly.
- **Layer 1 deterministic overhead:** Maintaining `sites/{host}.json` adds **`+0.33 ms` p50** per navigation (`3.76 ms → 4.09 ms` across 50 interleaved runs) and **`80/80` zero-lost-updates** under a `16 × 5` concurrent `flock` write storm (`444.0 ms`).

### 1.2 Honest Boundaries (No Cherry-Picking)

1. **Playbook compounding requires model planning:** Under low reasoning (`gpt-6-luna`, 3-round medians), the model skipped `savePlaybook` on W1 and kept calling step-by-step tools (`+7.8%` from the hint line), though it still captured immediate Visit-2 savings from passive hints (`W2 -11.8%`, `W4 -26.2%` R2 / `-13.0%` steady).
2. **`W5` `preferredProfile` is post-landing, not pre-flight:** Because `- Site Hint:` is emitted inside `browser_navigate`'s response, a fresh session starting on `default` still pays the initial `401` redirect before switching to `work-prod` (`3.0–4.0` calls rather than zero-redirect routing).
3. **Guided trap prompts vs. `SKILL.md`-only:** The Layer 2 prompts explicitly reminded the agent to check `- Site Hint` / `savePlaybook`. We updated `skills/sessfork/SKILL.md` with these practices and added a `--natural-skill` harness mode in `scripts/bench_learning.py` for zero-hint verification once an authenticated local CLI runner is attached.
4. **Credentials & destructive clicks are never memorized:** Any `savePlaybook` touching `input[type="password"]`, OTP/secret fields, or guarded destructive controls is rejected (`D15`), and `--ephemeral` profiles never create `sites/` on disk.

---

## 2. Layer 1–3 First-Principles Performance Subtraction

End-to-end latency and context bloat in browser automation mostly come from **unnecessary work**: scanning 600 unrelated domains in LevelDB to extract one cookie, fetching megabytes of full AX tree JSON when nothing changed, or sending 27 full tool schemas on every LLM turn.

Without adding a single external Python or Rust dependency, we rebuilt the pipeline across three layers (measured post-merge on Apple Silicon M5):

| Layer & Benchmark (`scripts/bench_layer{1,2,3}_verify.py`) | Before (`p50`) | **`v0.7.0` (`p50`)** | Delta |
| :--- | :---: | :---: | :--- |
| **L1 · 600-Origin LevelDB Tail-Index Pruning (`os.pread`)** | `66.346 ms` | **`4.960 ms`** | **`13.4×` faster** (`12.1×` E2E) |
| **L1 · 2,000 v24 Cookies Vectorized AES-CBC** | `4.081 ms` | **`1.208 ms`** | **`3.4×` faster** (`2.2×` SQLite skip-scan) |
| **L1 · 500-Origin Per-Origin `localStorage` Init Injection** | `2,466,826 B` | **`5,185 B`** (`0 B` untrusted) | **`475.8×` smaller** |
| **L2 · 600-Origin `--refresh` Source-Fingerprint Short-Circuit** | `67.064 ms` | **`0.227 ms`** (`0.513 ms` CLI) | **`296.0×` faster** (`20.9×` vs L1) |
| **L2 · 50-Tab Single-Origin Differential Hot-Reload** | `152` cmds / `1.135 ms` | **`3` cmds / `0.021 ms`** | **`50.7×` cmds · `54.0×` IPC** |
| **L2 · `serve-api` Warm Standby Pool Hydration** | `10` serial RTTs / `0.117 ms` | **`1` pipelined RTT / `0.050 ms`** | **`10.0×` RTT · `2.3×` IPC** |
| **L2 · `--toolset core` Live `tools/list` Schema** | `25,941 B` (`27` tools) | **`4,383 B`** (`9` core tools, `~1,096` tk) | **`-83.1%` Schema Tokens** |
| **L3 · 5,043-Node Incremental AX Delta Sync (`CachedAxTree`)** | `6.899 ms` / `685,044 B` | **`0.086 ms` / `3,521 B`** | **`80.2×` faster · `-99.5%` bytes** |
| **L3 · Intra-Turn `snapshot` + `browser_find` Cache Reuse** | `22.135 ms` (`2` full AX) | **`3.955 ms` (`0` extra AX)** | **`5.6×` faster** |
| **L3 · `--guard-destructive` Clean Click Micro-Fence** | `59.634 ms` (`55 ms` sleep) | **`5.088 ms` (`4 ms` fence)** | **`11.7×` faster** |
| **L3 · 6-Step Fused `browser_batch` Pipeline** | `77.207 ms` (`15` RTT) | **`10.712 ms` (`3` RTT)** | **`7.2×` faster** |

Two subtle engineering lessons stood out while merging and testing these layers:

- **Non-event engines (`moli`) vs. Chromium AX deltas:** Chromium pushes `Accessibility.nodesUpdated` events as JS hydrates a page, whereas lightweight `moli` does not. Immediately after merging, our `test_07` E2E test caught a real regression: `capture_settled_snapshot`'s SPA settle loop kept hitting the non-event cache and returning the initial `"Loading…"` shell until timeout. Invalidating `tab.ax_dirty_without_events = true` strictly when `!ax_supported` inside the settle loop fixed it immediately while keeping intra-turn `snapshot -> find` zero-RTT caching intact.
- **200-round bit-exact proof:** To guarantee in-place `CachedAxTree` patching never drifts from ground truth, our test suite runs 200 rounds of random node insertions, removals (`gc_unreachable`), attribute updates, and modal toggling on a 5,098-node tree — asserting **200/200 byte-identical outputs** and immediate full-reload fallback on dangling `childIds`.

---

## 3. 3-Primitive Fingerprint Launchers & 40/40 Security Verification

For workflows that already rely on nurtured fingerprint profiles, `v0.7.0` integrates three generic launcher primitives (`attach`, `binary`, and `http`) alongside `passthrough` emulation into the exact same Vault and `serve-api` runtime:

```bash
# Create an isolated fingerprint-chromium vault or auto-discover BitBrowser / AdsPower / ShardBrowser
sessfork profile create fp-work --preset fingerprint-chromium
sessfork profile import
sessfork --setup --vault fp-work
```

- **Preserving nurtured cookies:** On primary non-incognito contexts (`ctx_id.is_empty()`), `sessfork-mcp` never calls `Storage.clearCookies`, keeping pre-warmed profile cookies intact while injecting target domains cleanly.
- **40/40 Adversarial Security Suite (`D1..D15`):** `scripts/security_verify.py` now covers **40 end-to-end checks** alongside **154 Rust tests** and **91 Python/E2E tests** — verifying `D14` (RAM-only flight recorder redaction, `--guard-destructive` CJK spacing/eval fences, `carryDomState` secret exclusion) and `D15` (single-line prompt-injection neutralization, credential playbook refusal, `O_NOFOLLOW` symlinks, and `--ephemeral` zero-disk isolation).

---

## 4. Reproduce Locally

```bash
# One-command install (v0.7.0, auto-wires 8 AI clients)
curl --proto '=https' --tlsv1.2 -fsSL https://raw.githubusercontent.com/wasabihu/sessfork/v0.7.0/install.sh | bash -s -- --with-rust-mcp

# Standalone Rust MCP (pair with --toolset=core for 1,096-token schema)
brew install wasabihu/tap/sessfork-mcp

# Reproduce 40/40 security checks & Layer 1-3 microbenchmarks
SESSFORK_RUST_MCP_PATH=rust/sessfork-mcp/target/release/sessfork-mcp python3 scripts/security_verify.py
python3 scripts/bench_layer1_verify.py && python3 scripts/bench_layer2_verify.py && python3 scripts/bench_layer3_verify.py
```

There is no magic here — just deleting redundant disk scans, skipping redundant tree serialization, and replacing brittle free-text memory with bounded deterministic handles.
