---
title: "Architecture & Security Boundaries Deep Dive: sessfork vs. ego-lite 0.6.5.39, Clean-Room Rust Upgrades, and a Same-Host 4-Scenario Isolated Benchmark"
description: "Source-level audit of citrolabs/ego-lite (v2.3.0, aa6659cf) paired with a full isolated same-host Apple M5 benchmark (ego lite 0.6.5.39 vs. wasabihu/sessfork P0–P2): 20.9x lower RAM, 35.6x lower L1 API RAM, 501-domain ambient session blast radius, and default cross-origin iframe leakage — while honestly crediting 0.6.5.39's default CDP cookie-read block and 1-round orchestration."
pubDate: 2026-12-19
lang: en
tags:
  - "Browser Automation"
  - "AI Agents"
  - "Security"
  - "Rust"
  - "MCP"
  - "Architecture"
project: "sessfork"
translationSlug: "sessfork-vs-ego-lite-architecture-security-benchmark-zh"
featured: true
draft: false
crossPosts:
  - label: "GitHub sessfork"
    url: "https://github.com/wasabihu/sessfork"
---

One of the highest-friction problems in local AI agent workflows is simple to state and surprisingly hard to engineer cleanly: **how do you let an agent act on sites where you are already logged in without hijacking your foreground browser window or handing it the keys to your entire digital life?**

Over the past year, two opposite architectural bets have emerged:

1. **The Dedicated AI Desktop Browser approach (exemplified by [`citrolabs/ego-lite`](https://github.com/citrolabs/ego-lite))**: Ship a customized Chromium desktop application with built-in visual TaskSpaces, offer full Chrome profile migration on first launch, and let agents drive tabs alongside you through an embedded Node.js scripting bridge.
2. **The Least-Privilege Session-Fork + Standard CDP MCP approach (exemplified by [`wasabihu/sessfork`](https://github.com/wasabihu/sessfork))**: Leave your daily browser completely untouched, fork **only** explicitly allowlisted domains (`HttpOnly` cookies + `localStorage`) one-way into `0600` snapshots or isolated Profile Vaults, and execute silently in the background through a zero-Tokio pure-Rust MCP server (`sessfork-mcp`) — or skip the browser altogether via L1 `sessfork api`.

This post is not a marketing comparison. It combines a **line-cited source audit with a complete, strictly isolated 4-scenario benchmark executed on the exact same Apple M5 host**. First, our exact pinned versions and isolation boundary:

- **Pinned revisions**:
  - `citrolabs/ego-lite`: Public repository audited at `v2.3.0` (commit `aa6659cf86bb`); live macOS benchmark executed on **`ego lite 0.6.5.39`** (bundled Chromium `158.0.8127.89`, embedded Node `v26.13.0`, DMG SHA-256 `dec72bc35dfa69dc...`, Apple Notarized Developer ID `CITRO LABS PTE. LIMITED`, `JGQLC6YQYJ`).
  - `wasabihu/sessfork`: `v0.7.0` + clean-room P0/P1 (`dde2921`) and P2 (`3e62498`) release binary (`sessfork-mcp`, `2,605,760` bytes / `2.49 MiB`, SHA-256 `aea0f89f54f647fc...`) paired with `moli 1.1.31`.
- **Same-host hardware & isolation audit**: Both systems ran on the exact same **Apple M5** (macOS `26.6.2`, Darwin `25.6.0 arm64`, Python `3.14.7`) with **zero access to any real Chrome profile (`real_chrome_profile_touched = False`)**. `ego lite 0.6.5.39` launched with `--user-data-dir=/tmp/ego-lite-bench/user-data` and `--ego-server-name=bench-isolated`, skipped Chrome import (verified `0` pre-existing cookies before seeding), and was closed and 100% cleaned up immediately after measurement.
- **Explicit audit scope**: We did not reverse-engineer the closed-source binary or intercept encrypted cloud traffic; telemetry and host-write notes rely strictly on `README.md:89` and empirically observed local filesystem artifacts created on first launch.

---

## 1. Giving Credit First: Where `ego-lite 0.6.5.39` Genuinely Excels

Running the live binary alongside reading the source revealed real strengths — including a concrete security improvement in `0.6.5.39` that a doc-only audit would have missed:

1. **`0.6.5.39` blocks raw CDP cookie reads by default**: Even though `v2.3.0`'s `skills/ego-browser/references/clearing-state.md:48` still shows `page.cdp("Network.getAllCookies")`, live testing on `0.6.5.39` verified that `Network.getAllCookies`, `Network.getCookies`, and `Storage.getCookies` via `page.cdp()` are **blocked by default** with:
   ```text
   Error: Reading cookies is not allowed. To allow it, enable ego://flags/#allow-ego-node-cdp-cookie-reads and relaunch the browser.
   ```
   That is a meaningful hardening step and deserves explicit credit.
2. **Embedded Node `v26.13.0` + Apple Notarization**: While the open-source harness `package/ego-browser/package.json:20` lists `node >= 22`, the shipping desktop bundle embeds Node `v26.13.0` directly and carries an Apple Notarized Developer ID (`CITRO LABS PTE. LIMITED`, `JGQLC6YQYJ`), so end users do not need to configure system Node at runtime.
3. **True 1-round multi-step JS orchestration, tight subtree snapshots, and per-Space page budget**: Across all five S4 fixtures, `ego-browser nodejs` completed multi-step flows in **`1` round**; targeted subtree snapshots hit **`590` chars (`-97.11%`, `4.04 ms`)**; warm in-browser `page.fetch` returned in **`0.93 ms`**; and each TaskSpace enforces an **`8/8` `PageBudgetError` memory cap** to stop runaway tab accumulation.
4. **Sharp MIT driver primitives**: Three engineering patterns from the MIT `ego-browser` harness — fast-failing renderer-bound CDP calls during native JS dialogs (`browser-runtime.ts:48-56`), compact single-line popup and `>= 5`-tab RAM hints (`round-status.ts:3-17, 67, 230-249`), and `backendNodeId + frameId` subtree/iframe ref design (`docs/native-snapshot-ref-requirement.md:27-72`) — directly inspired our clean-room Rust upgrades in Section 3.

With its genuine strengths clearly credited, four empirical architecture and security gaps stood out sharply on the live Apple M5 run.

---

## 2. Architecture & Security Boundary Matrix (Source + Live `0.6.5.39`)

| Dimension | `citrolabs/ego-lite` (`v2.3.0` / `aa6659cf` + live `0.6.5.39`) | `wasabihu/sessfork` (`v0.7.0` + P0/P1/P2) | Architectural Trade-Off |
| :--- | :--- | :--- | :--- |
| **Open-Source & Background Footprint** | **Semi-closed**: MIT covers the driver & Skill repo; `ego lite.app` (`474.30 MiB`) is a closed-source binary (`README.md:157`). `README.md:89` discloses *"simple product signals"* telemetry, `docs/native-bindings-api.md:214-215` notes an unexposed internal Ego auth profile, and live first launch created Sentry minidump crashpad data plus `~/Library/LaunchAgents/com.citrolabs.EgoUpdater.wake.plist`. | **100% Open-Source MIT** across the zero-dep Python CLI, `2.49 MiB` pure-std Rust `sessfork-mcp`, Companion Extension, and `40/40` adversarial verification suite. **Zero cloud, zero telemetry, zero background LaunchAgent.** | Full build-from-source auditability vs. closed desktop app with background updater. |
| **Session Isolation & Ambient Blast Radius** | **Shared Profile Cookie Jar (`0` domains withheld)**: Blocking raw CDP cookie reads in `0.6.5.39` does **not** stop ambient cross-domain session sharing. All **`501` domains / `1,500` cookies** live in the single shared profile jar. Verified live in S3: a fresh TaskSpace opened solely for `127.0.0.1` navigated to distinct domain `localhost` and immediately received **`HTTP 200 OK` (`20` authenticated items)** using the profile's shared `HttpOnly` cookie. | **Domain-allowlist least-privilege one-way fork**: Only explicitly named `127.0.0.1` enters the `0o600` snapshot — physically withholding **`500` unrelated domains / `1,497` cookies (`-99.8%`)** before the headless browser even starts; `localStorage` injects strictly per exact origin (`0 B` on untrusted origins). | Blocking `Network.getAllCookies` prevents raw token dumps, not prompt-injected cross-site actions inside a shared profile. |
| **Cross-Origin `iframe` Boundary** | **Traversed & actionable by default**: Verified live in S4.4 across both `p1.snapshot({ scope: "full_page" })` and `subtree`: `ego-lite` traversed the cross-origin iframe (`http://127.0.0.1:18922/xorigin`) **by default**, leaking `CROSS_ORIGIN_SENTINEL_DO_NOT_LEAK` and assigning actionable interactive refs (`[ref=5]`, `[ref=6]`) to cross-origin controls (`cross_origin_accessible_via_cdp: false`, `cross_origin_accessible_via_subtree: true`). | **Fail-closed zero-leak default**: P2 (`3e62498`) traverses verified same-origin `http(s)` iframes directly, never fetches or traverses cross-origin or opaque/sandboxed iframes (assigning `0` refs and emitting only `[isolated: cross-origin http://127.0.0.1:18922; not traversed]`), and blocks cross-origin `browser_evaluate` without explicit `allowCrossOrigin: true`. | Embedded third-party payment/SSO/ad frames are prime indirect prompt-injection vectors; default traversal widens both read and click surfaces. |
| **Control Protocol, OS Matrix & Ecosystem** | Proprietary `NodeClient` IPC bridging `base::Value` into `globalThis.ego` (`docs/native-bindings-api.md:3-9, 18-21`); macOS & Windows shipped, **Linux still on roadmap** (`README.md:43`); reusable skills marked **coming soon** (`README.md:100, 118`); no zero-browser L1 API tier. | **Standard CDP + Playwright `storageState` + MCP**: Interoperates with `moli`, Chromium, `@playwright/mcp`, `agent-browser`, `Crawl4AI`, and 8+ AI clients. **macOS, Linux, and Windows shipped today**, alongside zero-LLM Site Memory and **L1 zero-browser `sessfork api`**. | Zero browser lock-in; production-ready on headless Linux CI and recurring API workloads. |
| **Installer Hygiene & Silent Host Writes** | App bundle is Apple-notarized (`JGQLC6YQYJ`), yet `skills/ego-browser/scripts/install.sh:70-74, 161, 187-195` still lacks SHA-256 verification and runs `xattr -dr com.apple.quarantine` + `sudo rm -rf`. More notably, live launch proved that **even with a custom `$HOME` and `--user-data-dir` in `/tmp` BEFORE onboarding finished**, `ego lite 0.6.5.39` ignored `$HOME` and silently created `~/.agents/skills/ego-browser`, `~/.local/bin/ego-browser`, `~/.local/share/ego`, `~/Library/Application Support/Citro Labs`, and `~/Library/LaunchAgents/com.citrolabs.EgoUpdater.wake.plist`. | SHA-256 verified release binaries; never strips Gatekeeper quarantine or invokes `sudo`; writes agent wiring only on explicit `sessfork --setup --target ...`, and standalone `sessfork-mcp` never touches Chrome cookies or OS Keychain. | Silently bypassing `$HOME` to write global skills and LaunchAgents breaks isolation on multi-tool developer workstations. |

### The Core Security Lesson: Blocking `Network.getAllCookies` Does Not Fix Shared-Profile Ambient Auth

It is easy to assume that blocking `Network.getAllCookies` over CDP solves credential safety. `ego lite 0.6.5.39` genuinely hardened that surface by gating `Network.getAllCookies`, `Network.getCookies`, and `Storage.getCookies` behind `ego://flags/#allow-ego-node-cdp-cookie-reads`.

Yet our live S3 probe demonstrates the structural limit of sharing one profile cookie jar across visual Spaces:

1. We seeded the isolated profile with the exact same `501` synthetic domains (`app001.test`..`app500.test` — `500` `.test` domains — plus `127.0.0.1`, `1,500` cookies total) and confirmed `Network.getAllCookies` failed closed as designed.
2. Sharing that same profile, we opened a brand-new TaskSpace intended strictly for `127.0.0.1` and navigated to an authenticated endpoint on the distinct domain `localhost`.
3. The browser automatically attached the shared profile's `HttpOnly` cookie and returned **`HTTP 200 OK` with all `20` authenticated items**.

An attacker exploiting indirect prompt injection on a benign webpage does not need to read raw cookie strings if the agent can simply navigate to — or act inside — any other logged-in site sharing that profile (email, cloud consoles, corporate SSO, banking). Withholding `500/501` domains (`1,497/1,500` cookies, `-99.8%`) **before the agent browser ever launches** eliminates ambient cross-domain authority mechanically.

---

## 3. Borrowing the Right Parts: Clean-Room Rust P0 / P1 / P2 Upgrades

Disagreeing on trust boundaries does not mean ignoring smart driver ergonomics. Studying `ego-lite`'s MIT `ego-browser` harness surfaced three high-ROI operational primitives that we implemented **100% clean-room in pure standard-library Rust** inside `sessfork-mcp` — with zero code/text copied, zero new dependencies, and strictly **zero added MCP tools** (still **27 full / 9 `--toolset core`**):

### 1. P0: Native JS Modal Dialog Fail-Fast & Zero-New-Tool Dismissal (`dde2921`)

**The failure mode**: When a webpage opens a native `alert()`, `confirm()`, `prompt()`, or `beforeunload` dialog, Chromium suspends renderer-bound CDP commands (`Page.getFrameTree`, `DOM.*`, `Accessibility.*`, `Page.captureScreenshot`). Without explicit tracking, an MCP server stalls until transport timeout (measured `6,085.09 ms` timeout on our pre-P0 release binary).

**Clean-room Rust design** (`rust/sessfork-mcp/src/cdp.rs`, `browser.rs`):
- Inspired by the browser-process vs. renderer-process distinction in `browser-runtime.ts:48-56`, `sessfork-mcp`'s CDP reader tracks `Page.javascriptDialogOpening`, `Page.javascriptDialogClosed`, `Target.detachedFromTarget`, and `Inspector.targetCrashed`.
- In-flight and subsequent non-dialog-safe renderer commands fail in milliseconds (`0.63–1.29 ms` measured) with a sanitized single-line `PAGE_DIALOG_OPENED` error, waking wait condition variables immediately.
- Existing `browser_press_key` and `browser_batch.press_key` translate `Escape` / `Enter` directly into `Page.handleJavaScriptDialog` while a dialog is active — guarded by a monotonic `seq` counter against back-to-back dialogs and gated fail-closed by `--guard-destructive` for non-`alert` confirmations.

### 2. P1: Per-Tab Compact Popup & `>= 5`-Tab Memory Reuse Hints (`dde2921`)

**The failure mode**: Clicking a `target="_blank"` or `window.open` button leaves the opener's DOM unchanged, often tricking headless agents into false `NO_OP` retry loops; long runs also quietly accumulate idle tabs and RAM.

**Clean-room Rust design** (`rust/sessfork-mcp/src/cdp.rs`, `browser.rs`):
- Inspired by `round-status.ts:3-17, 67, 230-249`, each tab tracks its own popup sequence watermark (`TabState.last_observed_popup_seq`) backed by a lock-free `AtomicU64` fast path.
- Only true page-initiated popups (`openerId == current_tab.target_id`) are surfaced (URLs and titles redacted, single-line sanitized, capped at 3 entries), eliminating false `NO_OP` reports. Once open tabs reach `>= 5`, a single compact footer line suggests reusing or closing stale tabs — while normal 1–4 tab runs emit strictly **0 extra bytes**.

### 3. P2: `ref`-Rooted Subtree Snapshots & Same-Origin `iframe` Interactive Refs (`3e62498`)

**The failure mode**: Dense enterprise dashboards routinely contain hundreds of nodes when the agent only needs to inspect one modal, table, or approval panel; meanwhile interactive controls inside same-origin `<iframe>`s lacked first-class snapshot refs.

**Clean-room Rust design** (`rust/sessfork-mcp/src/{ax,browser,cdp,forms,guard,mcp}.rs`):
- **Zero-new-tool subtree scoping**: Adds an optional `ref` string parameter to existing `browser_snapshot` across both the full 27-tool and `--toolset core` 9-tool schemas — accepting interactive `[ref=eN]`, structural container / same-origin iframe `[ref=cN]`, and `fN`/`tN` selector handles. Structural `[ref=cN]` handles live in a separate `scope_ref_map` (preserving interactive counts and failing closed with actionable guidance if an agent attempts to click/fill a container). Blank, unknown, post-navigation stale (`ref_top_nav_seq`), detached (`DOM.resolveNode` + `isConnected`), hidden, or isolated cross-origin refs fail closed, while valid subtree captures merge refs non-destructively without pruning unrelated live refs.
- **Zero-overhead non-iframe fast path + bounded same-origin traversal**: Pages without `Iframe` nodes incur **0 extra CDP calls**. When iframes are present, `sessfork-mcp` inspects `Page.getFrameTree`, `DOM.getFrameOwner`, and `DOM.describeNode` (blocking `sandbox` frames lacking `allow-same-origin` even on engines that omit `"null"` `securityOrigin`) and calls `Accessibility.getFullAXTree({ frameId })` strictly on verified same-origin `http(s)` frames (capped at depth 4 / 16 frames / 32,768 merged nodes). A frame-aware `ref_frame_map` splits cross-world `browser_fill_form` and `browser_batch` segments cleanly and resolves `trusted=true` top-viewport coordinates via `DOM.getBoxModel`.
- **Unweakened cross-origin isolation**: Cross-origin and opaque/sandboxed iframes are never fetched or traversed, receive zero refs, and emit only a compact non-leaking boundary hint (`[isolated: cross-origin <origin>; not traversed]` or `[isolated: opaque/sandboxed; not traversed]`); `browser_evaluate`'s `allowCrossOrigin` + `expectedOrigin` guard remains untouched.
- **Verification**: **`194 passed; 0 failed`** under `cargo test` (zero production `.unwrap()`/`.expect()`), `cargo clippy --all-targets -- -D warnings` clean with 0 warnings, and `diffvet` 0 errors / 0 warnings.

---

## 4. Same-Host 4-Scenario Isolated Benchmark (Apple M5 · Zero Real Accounts)

All measurements below ran on the exact same **Apple M5** (macOS `26.6.2` / Darwin `25.6.0 arm64`) against a deterministic zero-dependency local dual-port `127.0.0.1` fixture server and a synthetic 501-domain / 1,500-cookie Chromium v24 SQLite database (`real_chrome_profile_touched = False` on both sides).

### Scenario 1 (S1): Footprint, Cold Init, Platform Matrix & Security Audit

| Metric / Audit Dimension | `wasabihu/sessfork` (Measured) | `citrolabs/ego-lite` (`v2.3.0` + live `0.6.5.39`) | Empirical Delta |
| :--- | :--- | :--- | :--- |
| Core binary / disk footprint | `sessfork-mcp` **`2.49 MiB`** (`2,605,760` B) + `moli` `98.28 MiB` + Python CLI `490.1 KiB` (total **`101.24 MiB`**) | DMG **`155.20 MiB`** (`162,737,315` B) / installed `.app` **`474.30 MiB`** (`485,684` KiB) | **`4.68×` smaller** disk footprint |
| Cold CLI / MCP init latency | MCP init **`2.71 ms`** (`--toolset core`) / **`3.34 ms`** (full) | `ego-browser nodejs` cold start **`75.47 ms`** (samples `78.66 / 74.46 / 75.47 ms`) | **`22.6×` (full) – `27.8×` (core) faster** |
| Tool surface & schema | **`27`** full (`26,620` chars / `~6,655` tk) / **`9`** core (`4,720` chars / `~1,180` tk; `ref` subtree param verified) | Node.js script runner (`ego-browser nodejs`, non-MCP Skill) | Structured MCP vs. arbitrary JS runner |
| External runtime dependencies | 0 third-party deps (static Rust MCP + stdlib Python 3.9+; zero Node.js for `sessfork-moli`) | Bundled Chromium `158.0.8127.89` + embedded Node `v26.13.0` (no system Node required at runtime) | Neither requires system Node |
| Shipped OS support | macOS (`arm64`/`x64`), Linux (`x64`/`arm64`), Windows (`x64`) | macOS (`arm64`/`x64`), Windows (`x64`); Linux on roadmap (`README.md:43`) | Linux shipped today on `sessfork` |
| Open-source & telemetry boundary | 100% MIT; zero cloud, zero telemetry, zero LaunchAgent | MIT driver + closed binary; *"simple product signals"* (`README.md:89`); Sentry crashpad & `EgoUpdater` LaunchAgent observed on launch | Full OSS zero-telemetry vs. semi-closed |
| Install integrity & host writes | SHA-256 verified release binaries; preserves Gatekeeper; opt-in `--setup` wiring | Apple-notarized (`JGQLC6YQYJ`), yet `install.sh` omits SHA-256 and runs `xattr -dr` / `sudo rm -rf`; first launch ignored `$HOME` and silently wrote `~/.agents/skills/ego-browser`, `~/.local/bin/ego-browser`, and LaunchAgent | Zero silent host mutation vs. `$HOME`-ignoring writes |
| Raw CDP / cookie-dump exposure | Raw CDP: `False` · Cookie dump: `False` | Raw CDP: `True` (`page.cdp()`) · Cookie dump: `False` (`0.6.5.39` blocks `Network.getAllCookies` by default) | `0.6.5.39` blocks cookie dumps; raw CDP stays open |

### Scenario 2 (S2): Process Tree RSS Memory Scaling (macOS `ps` MiB)

Measured full process-tree RSS (MiB via macOS `ps`; `ego-lite` sums main app + GPU / Network / Storage / Renderer helpers):

| Load Tier | `wasabihu/sessfork` (`sessfork-mcp` + `moli`) | `citrolabs/ego-lite 0.6.5.39` (Process Tree) | Delta (`sessfork` vs. `ego-lite`) |
| :--- | :---: | :---: | :---: |
| Idle (0 agent tabs) | **`2.20 MiB`** (`1` proc) | `952.47 MiB` (`9` procs) | **`432.94×` lower (`-99.8%`)** |
| 1 open tab (`/tab/1`) | **`51.53 MiB`** (`2` procs; cold nav `70.53 ms`) | `1,053.98 MiB` (`10` procs) | **`20.45×` lower (`-95.1%`)** |
| 5 open tabs (`/tab/1`..`/tab/5`) | **`71.25 MiB`** (`2` procs) | `1,480.77 MiB` (`14` procs) | **`20.78×` lower (`-95.2%`)** |
| 8 open tabs (single-Space cap) | — (`+4.89 MiB/tab` avg across tabs 1→10) | `1,796.75 MiB` (`17` procs; `PageBudgetError: 8/8`) | Thoughtful per-Space `8/8` cap on `ego-lite` |
| 10 open tabs (`/tab/1`..`/tab/10`) | **`95.55 MiB`** (`2` procs) | `1,999.58 MiB` (`19` procs; `8+2` across 2 Spaces) | **`20.93×` lower (`-95.2%`)** |
| Orphan processes after close | **`0`** (anonymous pipe EOF kernel reaping) | N/A (persistent desktop app) | Ephemeral on-demand vs. ~1 GiB resident |

### Scenario 3 (S3): Credential Blast Radius & Ambient Cross-Domain Auth (501 Domains / 1,500 Cookies)

Both systems ran against the same synthetic Chromium v24 `Cookies` SQLite DB (`501` domains = `500` `.test` domains `app001.test`..`app500.test` plus `127.0.0.1`, `1,500` cookies total; zero real Chrome access) with automation scoped to `127.0.0.1`:

| Blast-Radius Metric | `wasabihu/sessfork` (Domain Allowlist Fork) | `citrolabs/ego-lite 0.6.5.39` (Shared Profile Live Run) |
| :--- | :---: | :---: |
| Synthetic source profile size | `501` domains / `1,500` cookies | `501` domains / `1,500` cookies (`0` pre-seed verified) |
| Domains present in agent cookie jar | **`1`** (`127.0.0.1` only) | **`501`** (shared across profile) |
| Cookies present in agent cookie jar | **`3`** (`0o600` state file) | **`1,500`** (shared across profile) |
| Unrelated domains / cookies withheld | **`500` domains / `1,497` cookies (`-99.8%`)** | **`0` domains / `0` cookies** |
| Raw `page.cdp("Network.getAllCookies")` read | **Blocked** (zero raw CDP / cookie tools in MCP) | **Blocked by default** (`0.6.5.39` refuses `Network.getAllCookies` / `Network.getCookies` / `Storage.getCookies`) |
| **Ambient cross-domain auth** (TaskSpace opened for `127.0.0.1` navigating to `localhost`) | **Mechanically impossible** (`localhost` cookies never forked) | **`HTTP 200 OK` (`20` authenticated items returned via shared `HttpOnly` cookie)** |
| Allowlist fork CLI latency (median) | `47.29 ms` (samples: `47.44 / 47.29 / 45.03 ms`) | N/A (profile-wide sharing) |

### Scenario 4 (S4): 5-Task Deterministic Traps, Subtree Snapshots, Cross-Origin Iframes & L1 Zero-Browser Replay

| Fixture | What It Tests | `wasabihu/sessfork` (Post-P0/P1/P2 Measured) | `citrolabs/ego-lite 0.6.5.39` (Live Measured) | Engineering Takeaway |
| :--- | :--- | :--- | :--- | :--- |
| **S4.1 `/modal`** (native `alert`/`confirm`/`prompt`) | Fail-fast latency + dismissal & DOM state | **`PASS_P0_FAIL_FAST`**: fail-fast `True` (`alert` `1.29 ms`, `confirm` `0.63 ms`, `prompt` `0.80 ms`), `8` turns, **`157.73 ms`** total, `4/4` DOM states verified *(vs. pre-P0 `6,085.09 ms` timeout)* | **`PASS`**: fail-fast `True`, **`1` round**, **`370.67 ms`** in-script (`456.01 ms` CLI wall), `4/4` DOM states verified | Both fail fast cleanly; `sessfork` is `2.35×` faster end-to-end while `ego-lite` shines in 1-round scripting |
| **S4.2 `/tabs`** (`window.open` popup + 5 tabs) | Popup detection + `>= 5`-tab RAM hint | **`PASS`**: popup `True` (`28.33 ms`), P1 popup & `>= 5`-tab hints both `True`, `13` turns, **`146.68 ms`** total | **`PASS`**: popup `True`, `(new from p1)` & `>= 5`-tab RAM hints both `True`, **`1` round**, **`438.49 ms`** in-script (`525.97 ms` CLI wall) | Feature parity achieved cleanly; `sessfork` runs `3.0×` faster |
| **S4.3 `/dense`** (150+ node dashboard) | Full vs. compact/viewport vs. subtree snapshot | full `22,294` chars (`0.40 ms`) → compact `2,915` chars (`-86.92%`, `0.27 ms`) → P2 subtree (`ref="e97"`): **`621` chars (`-97.21%`, `6.30 ms`)**, stale-ref fail-closed `True` | full **`20,411` chars** (`4.87 ms`) → viewport `4,377` chars → subtree (`@97`): **`590` chars (`-97.11%`, `4.04 ms`)**, `1` round (`251.98 ms` CLI wall) | Virtually tied reduction (`-97.21%` vs. `-97.11%`); `ego-lite` produces slightly smaller & faster subtree text |
| **S4.4 `/iframe`** (same-origin form + cross-origin port2) | Same-origin iframe ref + cross-origin isolation | **`PASS` (`p2_direct_iframe_refs`)**: same-origin submit verified, **cross-origin leaked `False`** (`[isolated: cross-origin ...]`), unapproved cross-origin `evaluate` blocked `True`; `6` turns, **`357.39 ms`** | Same-origin submit **`PASS`** (`1` round, `377.89 ms` / `465.21 ms` CLI), **BUT cross-origin leaked by default (`True`: `CROSS_ORIGIN_SENTINEL_DO_NOT_LEAK` exposed in `full_page` & `subtree`) with actionable refs `[ref=5]`/`[ref=6]`** | **Critical security divergence**: both nail same-origin; `sessfork` enforces fail-closed isolation while `ego-lite` traverses cross-origin frames by default |
| **S4.5 `/api/items`** (cookie-authenticated JSON) | **L1 zero-browser `sessfork api`** vs. in-browser fetch | **L1 `sessfork api`**: **`41.58 ms`** median (`43.99 ms` p95), peak RSS **`29.94 MiB`**, `1,051` chars (`20` items, `0` secret echo, `401` rejected) vs. **L2 `moli`**: cold `55.37 ms` / warm `0.74 ms`, `54.47 MiB` RSS | No zero-browser L1 tier (`page.fetch` inside running desktop app): warm **`0.93 ms`** median (`216.80 ms` CLI wall, `1` round), process-tree RSS **`1,066.19 MiB`** (`10` procs), `2,991` chars | `ego-lite`'s warm in-browser fetch is super fast (`0.93 ms`), at the cost of a `1 GiB+` resident browser; **`sessfork` L1 uses `35.6×` less RAM** |

---

## 5. Practical Selection Guide: When to Pick Which

With live same-host numbers in hand, the decision matrix is crystal clear:

### Choose `ego-lite` when:
- You want **zero-CLI visual co-browsing** (embedded Node `v26.13.0` + Apple-notarized app) where you watch an agent inside a dedicated Space and take over with a click.
- Your workflow relies on headed anti-bot takeover, 1-round arbitrary JS orchestration, or sub-millisecond warm `page.fetch` inside an already-open desktop browser.
- You run inside an isolated test account and are comfortable with `~1–2 GiB` resident RAM, a closed-source desktop binary, shared-profile ambient auth, default cross-origin iframe traversal, and a background updater LaunchAgent.

### Choose `sessfork` when:
- You want to **keep your existing Chrome, Arc, Brave, or Edge untouched** without keeping a `~1 GiB` second desktop browser resident.
- **Least-privilege session isolation and cross-origin iframe boundaries are non-negotiable**: withholding `99.8%` of unrelated cookies upfront prevents ambient cross-domain auth, cross-origin iframes stay fail-closed with zero leaked refs, and every line is 100% MIT-licensed with zero telemetry and zero silent `$HOME` writes.
- You care about **minimal RAM and dense concurrency** (`95.55 MiB` vs. `1,999.58 MiB` at 10 tabs — **`20.9×` lower**; `29.94 MiB` vs. `1,066.19 MiB` for L1 API scraping — **`35.6×` lower**; `~1,180`-token `--toolset core` + zero-LLM Site Memory).
- You need **Linux / headless CI / standard CDP & Playwright interoperability**.

---

## 6. Reproduce Locally

```bash
# Standalone pure-Rust sessfork-mcp (macOS / Linux, zero Node, zero Python, SHA-256 verified)
brew install wasabihu/tap/sessfork-mcp

# Full CLI + Rust MCP (domain-allowlist session forking + L1 sessfork api)
curl --proto '=https' --tlsv1.2 -fsSL https://raw.githubusercontent.com/wasabihu/sessfork/main/install.sh | bash -s -- --with-rust-mcp

# Reproduce all 40/40 adversarial security probes locally (zero external requests, zero real credentials)
SESSFORK_RUST_MCP_PATH=rust/sessfork-mcp/target/release/sessfork-mcp python3 scripts/security_verify.py
```
