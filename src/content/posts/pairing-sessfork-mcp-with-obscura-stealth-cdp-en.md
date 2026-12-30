---
title: "Running sessfork-mcp on Top of Obscura: Hard Tool Blocks, 62.6% Less Schema, and Zero Patches"
description: "What happened when I pointed a Rust MCP control plane at Obscura 0.3.0's 17 MB stealth CDP engine—reproducible loopback numbers, the --slim vs --deny-packs gap, and honest trade-offs."
pubDate: 2026-12-30
lang: en
tags:
  - "Rust"
  - "MCP"
  - "Browser Automation"
  - "Security"
  - "Benchmarks"
project: "sessfork"
featured: true
draft: false
crossPosts:
  - label: "GitHub sessfork"
    url: "https://github.com/wasabihu/sessfork"
  - label: "Obscura Integration Guide"
    url: "https://github.com/wasabihu/sessfork/blob/main/docs/obscura.md"
  - label: "h4ckf0r0day/obscura"
    url: "https://github.com/h4ckf0r0day/obscura"
---

I downloaded the [`obscura`](https://github.com/h4ckf0r0day/obscura) `0.3.0` stealth tarball, pointed [`sessfork-mcp`](https://github.com/wasabihu/sessfork) at its local CDP WebSocket, and cleared my afternoon expecting a pile of protocol mismatches to patch.

Nothing broke. It attached on the first try, ran JavaScript, built an accessibility tree in `0.4 ms`, fired real `isTrusted` clicks even on a `no-render` binary, and hydrated `HttpOnly` cookies without a single code change on either side.

That surprised me—not because CDP is magic, but because real-world CDP implementations almost always disagree on the edges. More importantly, it made a clean architectural split obvious: Obscura's Rust + V8 + BoringSSL engine is genuinely lean (`~17.2 MB` idle, `53–73 ms` ready, strict private-network SSRF guards on by default, and tight process watchdog behavior). `sessfork-mcp` is not trying to replace that engine. It works as a drop-in companion control plane on top of `obscura serve --stealth` for the moment an AI agent starts reading untrusted web pages or touching real logins.

---

## Two Layers, Two Different Jobs

Local browser MCP servers usually lump two unrelated jobs into one binary:

- **The browser engine layer**: starting fast, staying under tens of megabytes of RAM, presenting a coherent fingerprint (`Browser: Chrome/145.0.0.0` over CDP `1.3` with a Windows `Chrome/145.0.0.0` user agent), blocking private-network SSRF by default, and reaping child processes cleanly. Obscura already nails this layer.
- **The MCP policy and session control plane**: physically blocking dangerous tools when a prompt gets hijacked, trimming tool schemas without leaving backdoors open, injecting only domain-scoped credentials without echoing secrets back into model context, and handing off cleanly to a human when a site asks for a Passkey, 2FA, or `"Verify you are human"`.

Those control-plane needs are already showing up in Obscura's own community. In [obscura#2078](https://github.com/h4ckf0r0day/obscura/issues/2078), a user running `obscura mcp --slim` asks how to approve sign-in in Chrome or Brave before resuming a local task—while noting that `--slim` doesn't actually restrict which tools can be invoked. In [Discussion #1894](https://github.com/h4ckf0r0day/obscura/discussions/1894), an agent runs straight into Cloudflare's interactive `"Verify you are human"` interstitial, which collaborators rightly point out sits outside headless stealth boundaries.

Keeping Obscura as the fast stealth engine and layering `sessfork-mcp` over its CDP socket lets each side do the job it was designed for.

---

## Hiding a Tool Is Not Blocking It (`--slim` vs `--deny-packs`)

Most MCP write-ups look at `tools/list` token counts and stop there. That misses a real security line.

Default `obscura mcp` (on the `no-render,stealth` build, without `screenshot`/`pdf` or `web_search`) advertises **36 tools** in **`11,918 B`** (`~2,980` tokens). Turn on `obscura mcp --slim`, and `tools/list` drops to **8 tools** in **`2,690 B`** (`~672` tokens). Obscura's own code and docs are completely upfront about what `--slim` does: *slim is discovery, not an access restriction*.

To verify how that behaves under an adversarial call, I launched `obscura mcp --slim` and sent a raw `tools/call` for `browser_get_cookies`—a tool absent from `tools/list`. It executed in **`0.0 ms`** and returned our synthetic cookie in plaintext. Direct `browser_tab_list` ran without complaint too.

For a single developer driving trusted prompts, discovery trimming is a totally sensible design. The moment an agent reads untrusted third-party web content, though, omitting a tool from `tools/list` does not stop prompt injection from calling that tool by name.

Stacking `sessfork-mcp --packs core --deny-packs eval` in front of `obscura serve --stealth` draws a harder boundary:

- **`62.6%` smaller always-on schema vs. default `obscura mcp`**: `tools/list` exposes **`9` tools** in **`4,463 B`** (`~1,116` tokens). Adding Markdown extraction (`--packs core,extract --deny-packs eval`) brings it to `13` tools / `6,430 B` (`~1,608` tokens).
- **Execution-layer refusal in `0.1 ms`**: Sending a direct `tools/call` for `browser_evaluate` fails inside `sessfork-mcp` before any CDP frame leaves the process:
  ```text
  isError: true — Tool 'browser_evaluate' is blocked by --deny-packs (pack 'eval')
  ```

Because `--deny-packs` is startup-immutable, no injected page text can re-enable `eval` mid-session.

---

## Benchmarks (and Two Pitfalls That Quietly Skew MCP Numbers)

Local browser benchmarks are embarrassingly easy to distort by accident. Before timing anything on Apple Silicon, I pinned both binaries (`sessfork-mcp 0.8.2` and `obscura 0.3.0` official `obscura-aarch64-macos-no-render-stealth.tar.gz`, SHA-256 verified against two sources) and ran both stacks against the exact same `127.0.0.1` dynamic test server—rendering live JS DOM, an interactive form, and an `/echo` endpoint that reflects request headers and cookies.

Two measurement traps caught my attention early enough to lock out of every run:

1. **Always isolate `HOME`**: Never benchmark a stateful browser MCP against your real home directory. Leftover `~/.sessfork/sites/*.json` entries, existing vaults, or cached temp profiles silently shift warm timings—and worse, risk touching live personal sessions. Every run used a fresh empty temporary `HOME`.
2. **Pass `useSiteHints=false`**: `sessfork-mcp` can store same-origin site hints that short-circuit selectors or alter payloads across repeated runs. Turning `useSiteHints=false` keeps every round strictly cold-selector apples-to-apples against `obscura mcp`.

Both sides ran with `--stealth --allow-private-network` (Obscura blocks private networks by default—only enable `--allow-private-network` for local loopback testing, never for public internet browsing). All numbers below are **3-round medians**:

| Metric (Apple Silicon, 3-round median) | `obscura mcp` (default) | `obscura mcp --slim` | `obscura serve` + `sessfork-mcp --packs core --deny-packs eval` |
| :--- | :---: | :---: | :---: |
| Advertised tools / `tools/list` | `36` / `11,918 B` (`~2,980` tok) | `8` / `2,690 B` (`~672` tok) | **`9` / `4,463 B` (`~1,116` tok, `-62.6%`)** |
| Cold start | `3.7 ms` | `3.5 ms` | `5.5 ms` MCP (`~59–79 ms` incl. first `obscura serve` boot) |
| Warm navigate / AX snapshot | `2.4 ms` / `0.2 ms` | `2.5 ms` / `0.2 ms` | `6.1 ms` (`3.2 ms` inline snapshot) / `0.4 ms` (`0.2 ms` compact) |
| Idle / Active RSS | `6.16 MB` / `23.84 MB` | — / `23.77 MB` | `19.44 MB` (`2.25+17.19`) / `32.14–37.31 MB` (`3.66–4.62 + 28.48–32.69`) |
| Hidden / denied tool call | No block | `browser_get_cookies` executes in `0.0 ms` (plaintext); `browser_tab_list` also runs | `browser_evaluate` physically rejected in **`0.1 ms`** (`isError: true`) |

### Where `obscura mcp` Wins Outright

Be honest about the physics: single-process `obscura mcp` skips the loopback WebSocket hop and avoids a second resident process. On trusted local jobs, `obscura mcp` is **~`3.7 ms` faster** on warm navigation (`2.4 ms` vs `6.1 ms`) and uses **~`8–13 MB` less active RAM** (`23.84 MB` vs `32.14–37.31 MB`).

If you are running trusted local scripts and don't need execution-layer tool blocks, scoped auth injection, or human handoff, run `obscura mcp` directly. Don't add a second process for no reason.

---

## What Actually Worked Over Obscura's CDP Socket

Beyond basic page loads (`15.0 ms` cold attach, `6.1 ms` warm navigate, JS DOM executing cleanly), I ran every core interaction and session primitive in `sessfork-mcp` against `obscura serve --stealth`:

- **Trusted input on a `no-render` build**: `browser_click` with `trusted=true` still dispatched real CDP input events that produced `ev.isTrusted === true` inside the page—even though Obscura's `no-render` binary skips pixel painting.
- **Forms, tabs, and Markdown extraction**: `browser_snapshot` (`0.4 ms`, or `0.2 ms` with `compact=true`) read Obscura's native `Accessibility` tree and returned clickable refs cleanly; `browser_type` took `3.4 ms`; `browser_fill_form` completed and verified fields in `58.0 ms` (`1/1 verified`); `browser_extract_markdown` (`extract` pack) took `6.9 ms`; `browser_tabs` (`0.1–0.6 ms`) and `browser_network` (`0.2 ms`) worked unchanged.
- **Domain-scoped `HttpOnly` auth with zero secret echo**: `browser_set_storage_state` (`0.9–2.3 ms`) hydrated a synthetic `HttpOnly` cookie plus `localStorage` into the active context. The `/echo` endpoint received the cookie on the wire, `document.cookie` stayed empty (`HttpOnly` enforced), `localStorage` restored cleanly, `Auth Hint` logged domain counts only, and `browser_network` JSON Shape stripped both raw values and byte lengths on `$.cookie` and `$.token`.
- **Two-phase isolated human handoff**: When headless stealth runs into Passkeys, 2FA, or `"Verify you are human"`, `browser_handoff` opens a temporary isolated desktop window rather than handing your daily Chrome or Brave profile to an MCP client. Once you finish signing in, only the allowlisted domain state merges back—zero secret bytes echoed into the LLM transcript.

---

## Three Commands to Try It Yourself

```bash
# 1. Start Obscura 0.3.0 CDP server
#    (Add --allow-private-network ONLY for local 127.0.0.1 tests; omit it for public web so SSRF guards stay on)
obscura serve --host 127.0.0.1 --port 9222 --stealth

# 2. Install sessfork-mcp (or skip install and invoke via `npx -y sessfork-mcp`)
brew install wasabihu/tap/sessfork-mcp

# 3. Attach sessfork-mcp with a lean core surface and eval physically denied
sessfork-mcp --cdp-url ws://127.0.0.1:9222/devtools/browser --packs core --deny-packs eval
```

Need Markdown extraction or desktop handoff too? Swap `--packs core` for `--packs core,extract,handoff` while keeping `--deny-packs eval` locked. Full setup notes live in [`docs/obscura.md`](https://github.com/wasabihu/sessfork/blob/main/docs/obscura.md).

---

## Two Minor Quirks and Honest Limits

Pairing two independent Rust tools over CDP wasn't completely silent—here are the exact rough edges we saw:

1. **One harmless `WebMCP` warning on attach**: When `sessfork-mcp` connects to any CDP target, it probes `WebMCP.enable` once. Obscura doesn't implement that experimental domain and logs a single non-fatal `WARN: Unknown domain: WebMCP`. `sessfork-mcp` ignores the rejection automatically, with zero functional impact.
2. **Screenshots require Obscura's `render` feature**: On the `no-render,stealth` tarball, calling `browser_take_screenshot` returns `requires a build with the render feature`, exactly as designed. If your workflow needs screenshots or visual checks, grab Obscura's standard `render,stealth` binary instead.
3. **Loopback numbers isolate wire overhead, not WAN latency**: Every millisecond figure in the table measures engine + MCP protocol overhead on `127.0.0.1`. On real internet sites, network RTT and page JavaScript dominate—which also makes the ~`3.7 ms` loopback hop disappear in the noise when you want the extra guardrails.

**Simple rule of thumb:**
- Trusted local automation where raw speed and minimal RAM matter most → run `obscura mcp` directly.
- Untrusted pages, authenticated apps, hard `--deny-packs` enforcement, zero-secret-echo diagnostics, and 2FA/Passkey human handoff → run `obscura serve --stealth` underneath `sessfork-mcp --cdp-url`.

---

<details>
<summary>Appendix: Exact environment, binary checksum, and per-call raw timings</summary>

- **Test date & host**: `2026-12-30`, Apple Silicon macOS (`arm64`).
- **Pinned binaries**:
  - `h4ckf0r0day/obscura` `0.3.0` (`obscura-aarch64-macos-no-render-stealth.tar.gz`), SHA-256 `d0fae1b3575c7a799d0d60aeb9fa02c242c756c162fbecc7b8cd8430f3aefbfb` (verified across release checksum and local download).
  - `wasabihu/sessfork` `sessfork-mcp 0.8.2`.
- **Harness controls**: Loopback `127.0.0.1` dynamic server (JS DOM rendering, interactive form, `/echo` header & cookie reflector), fresh empty temporary `HOME` per run, `useSiteHints=false`, `--stealth --allow-private-network` enabled on both stacks, 3-round medians.
- **Obscura `serve` standalone readings**: Ready latency `53.1–73.1 ms`, idle single-process RSS `17.2–17.3 MB`, `/json/version` reported `Browser: Chrome/145.0.0.0`, `Protocol-Version: 1.3`, Windows `Chrome/145.0.0.0` UA.
- **Paired stack (`obscura serve` + `sessfork-mcp`) per-call timings & RSS split**:
  - Dual-process idle RSS: `19.44 MB` (`2.25 MB` `sessfork-mcp` + `17.19 MB` `obscura serve`).
  - Dual-process active RSS: `32.14–37.31 MB` (`3.66–4.62 MB` `sessfork-mcp` + `28.48–32.69 MB` `obscura serve`).
  - `browser_navigate`: cold attach `15.0 ms`, warm navigate `6.1 ms`, warm navigate with inline snapshot `3.2 ms`.
  - `browser_snapshot`: `0.4 ms` (`compact=true`: `0.2 ms`).
  - `browser_type`: `3.4 ms`; `browser_fill_form`: `58.0 ms` (`1/1 verified`); `browser_extract_markdown` (`extract` pack): `6.9 ms`; `browser_tabs`: `0.1–0.6 ms`; `browser_network`: `0.2 ms`; `browser_set_storage_state`: `0.9–2.3 ms`.
  - Schema sizes: `obscura mcp` default `36` tools / `11,918 B` (`~2,980` tok); `obscura mcp --slim` `8` tools / `2,690 B` (`~672` tok); `sessfork-mcp --packs core --deny-packs eval` `9` tools / `4,463 B` (`~1,116` tok); `--packs core,extract --deny-packs eval` `13` tools / `6,430 B` (`~1,608` tok).

</details>
