import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_POSTS_DIR,
  checkContent,
  checkFile,
  parseCliArgs,
  parseFrontmatter,
  stripDetailsBlocks,
  stripFencedCode,
  stripFencedCodeAndDetails,
} from "./check-voice.mjs";

const SCRIPT_PATH = fileURLToPath(new URL("./check-voice.mjs", import.meta.url));

function runCli(args, { cwd = path.dirname(SCRIPT_PATH) } = {}) {
  return spawnSync(process.execPath, [SCRIPT_PATH, ...args], {
    cwd,
    encoding: "utf8",
  });
}

// ---------------------------------------------------------------------------
// G-P1-5: CommonMark fenced code block stripping
// ---------------------------------------------------------------------------

test("G-P1-5: strips backtick and tilde fences (>=3 chars, up to 3 leading spaces)", () => {
  const md = [
    "---",
    'title: "Valid Technical Post"',
    'description: "Short clean summary."',
    "lang: en",
    "---",
    "",
    "## Section",
    "",
    "~~~bash",
    "# bash comment inside tilde fence",
    "echo ok",
    "~~~",
    "",
    "   ~~~~sh",
    "# comment inside 3-space indented 4-tilde fence",
    "~~~",
    "# still inside 4-tilde fence after shorter 3-tilde line",
    "   ~~~~~   ",
    "",
    "````markdown",
    "```bash",
    "# comment inside nested 3-backtick fence",
    "```",
    "# still inside 4-backtick fence",
    "````",
    "",
  ].join("\n");

  const issues = checkContent(md, { filePath: "demo-en.md" });
  assert.deepEqual(issues, []);
});

test("G-P1-5: 4-space indented fence line does not open a fenced block, and closing fence with info text does not close", () => {
  const md1 = [
    "    ~~~bash",
    "# Real H1 because 4 spaces is not a CommonMark opening fence",
    "    ~~~",
  ].join("\n");
  const stripped1 = stripFencedCode(md1);
  assert.match(stripped1, /^# Real H1/m);

  const md2 = [
    "~~~bash",
    "# inside fence",
    "~~~ not-a-closing-fence",
    "# still inside fence",
    "~~~",
    "# outside H1",
  ].join("\n");
  const stripped2 = stripFencedCode(md2);
  assert.doesNotMatch(stripped2, /inside fence/);
  assert.match(stripped2, /^# outside H1$/m);
});

test("G-P1-5: inline triple-backtick code span on one line does not open a fenced block", () => {
  const md = [
    "---",
    'title: "Inline backticks"',
    'description: "Clean summary."',
    "lang: en",
    "---",
    "",
    "```inline code```",
    "",
    "# Body H1 must still be flagged",
  ].join("\n");

  const issues = checkContent(md, { filePath: "inline-en.md" });
  assert.ok(issues.some((i) => i.rule === "H1_IN_BODY" && i.level === "ERROR"));
});

test("G-P1-5: preserves exact line count across stripped fences", () => {
  const input = [
    "line 1",
    "~~~bash",
    "# line 3",
    "echo hi",
    "~~~",
    "line 6",
  ].join("\n");
  const stripped = stripFencedCode(input);
  assert.equal(stripped.split("\n").length, input.split("\n").length);
  assert.equal(stripped.split("\n")[5], "line 6");
});

// ---------------------------------------------------------------------------
// G-P1-5: <details> stripping without swallowing prose after inline/fenced mentions
// ---------------------------------------------------------------------------

test("G-P1-5: inline `<details>` mention does not pair with later </details> and swallow body", () => {
  const md = [
    "---",
    'title: "测试文章"',
    'description: "简短摘要。"',
    "lang: zh",
    "---",
    "",
    "## 正文",
    "",
    "文中提到可以把长表塞进 `<details>` 标签里，也可以用 `` `<details open>` `` 示例。",
    "",
    "这段正文处于中间位置，包含了禁用词全景账本，绝不能被前面的反引号吞掉。",
    "",
    "<details>",
    "<summary>附录</summary>",
    "折叠区里出现全景账本应该被忽略。",
    "</details>",
  ].join("\n");

  const issues = checkContent(md, { filePath: "details-zh.md" });
  const cliche = issues.filter((i) => i.rule === "AI_OR_LEDGER_CLICHE");
  assert.equal(cliche.length, 1);
  assert.match(cliche[0].msg, /全景账本.*1 处/);
});

test("G-P1-5: <details> inside fenced code block does not pair with later </details>", () => {
  const md = [
    "---",
    'title: "Fence Details Test"',
    'description: "Clean."',
    "lang: en",
    "---",
    "",
    "~~~html",
    "<details>",
    "<summary>Example only</summary>",
    "~~~",
    "",
    "This prose has arithmetic drift and must still be checked.",
    "",
    "<details open>",
    "<summary>Appendix</summary>",
    "arithmetic drift inside real details is ignored",
    "</details>",
  ].join("\n");

  const issues = checkContent(md, { filePath: "fence-details-en.md" });
  const cliche = issues.filter((i) => i.rule === "AI_OR_LEDGER_CLICHE");
  assert.equal(cliche.length, 1);
  assert.match(cliche[0].msg, /arithmetic drift.*1 处/);
});

test("G-P1-5: inline `</details>` inside real <details> does not terminate block early; nested <details> strips cleanly", () => {
  const input = [
    "Before",
    "<details>",
    "<summary>Outer</summary>",
    "Remember to close with `</details>` at the end.",
    "<details>",
    "<summary>Inner</summary>",
    "Inner secret",
    "</details>",
    "Still inside outer!",
    "</details>",
    "After",
  ].join("\n");

  const stripped = stripDetailsBlocks(input);
  assert.equal(stripped.split("\n").length, input.split("\n").length);
  assert.match(stripped, /^Before$/m);
  assert.match(stripped, /^After$/m);
  assert.doesNotMatch(stripped, /Inner secret/);
  assert.doesNotMatch(stripped, /Still inside outer/);
});

test("G-P1-5: escaped \\<details>, HTML comments, and stray unclosed <details> do not swallow body", () => {
  const input = [
    "Escaped \\<details> and <!-- <details> --> and stray <details> unclosed.",
    "Important middle paragraph.",
    "<details>",
    "<summary>Real</summary>",
    "Hidden text",
    "</details>",
    "Tail paragraph.",
  ].join("\n");

  const stripped = stripFencedCodeAndDetails(input, { keepDetails: false });
  assert.match(stripped, /Important middle paragraph\./);
  assert.match(stripped, /Tail paragraph\./);
  assert.doesNotMatch(stripped, /Hidden text/);
});

test("G-P1-5: malformed unclosed <details attribute tag runs in linear time", () => {
  const adversarial = "<details " + " ".repeat(20000) + 'attr="unclosed';
  const t0 = performance.now();
  const out = stripDetailsBlocks(adversarial);
  const elapsedMs = performance.now() - t0;
  assert.equal(out, adversarial);
  assert.ok(elapsedMs < 200, `Expected linear time (<200ms), got ${elapsedMs.toFixed(1)}ms`);
});

// ---------------------------------------------------------------------------
// G-P1-6: YAML frontmatter multiline block scalars & inline # comments
// ---------------------------------------------------------------------------

test("G-P1-6: parses folded (>-, >) and literal (|, |-) multiline YAML block scalars", () => {
  const raw = [
    "---",
    "title: >- # folded header comment",
    "  First part of the title",
    "  with C# and #1 priority",
    "description: |",
    "  Line one with # literal hash",
    "  Line two",
    "lang: en # inline comment after lang",
    "---",
    "Body text",
  ].join("\n");

  const { meta, body } = parseFrontmatter(raw);
  assert.equal(meta.title, "First part of the title with C# and #1 priority");
  assert.equal(meta.description, "Line one with # literal hash\nLine two");
  assert.equal(meta.lang, "en");
  assert.equal(body, "Body text");
});

test("G-P1-6: supports >, |- block scalars with paragraph breaks and explicit indent", () => {
  const raw = [
    "---",
    "title: >",
    "  Alpha",
    "  Beta",
    "",
    "  Gamma",
    "description: |-2",
    "    Indented literal",
    "  Base literal",
    "---",
    "Body",
  ].join("\n");

  const { meta } = parseFrontmatter(raw);
  assert.equal(meta.title, "Alpha Beta\nGamma");
  assert.equal(meta.description, "  Indented literal\nBase literal");
});

test("G-P1-6: strips unquoted inline YAML # comments while preserving # in quoted strings, C#, and URLs", () => {
  const raw = [
    "---",
    'title: "C# Guide #1: \\"Safe\\" Parsing" # trailing comment',
    "subtitle: 'It''s a C# #2 guide' # single-quote comment",
    "plain_csharp: C# Guide # unquoted comment",
    "url: https://example.com/docs#section # url comment",
    "empty_comment: # just a comment",
    "lang: zh # Chinese",
    "---",
    "Body",
  ].join("\n");

  const { meta } = parseFrontmatter(raw);
  assert.equal(meta.title, 'C# Guide #1: "Safe" Parsing');
  assert.equal(meta.subtitle, "It's a C# #2 guide");
  assert.equal(meta.plain_csharp, "C# Guide");
  assert.equal(meta.url, "https://example.com/docs#section");
  assert.equal(meta.empty_comment, "");
  assert.equal(meta.lang, "zh");
});

test("G-P1-6: multiline frontmatter title/description are actually checked for length and clichés", () => {
  const md = [
    "---",
    "title: >-",
    "  This is an intentionally very long English title written across multiple YAML",
    "  folded lines so it definitely exceeds the 110 character limit with arithmetic drift",
    "description: |-",
    "  Short summary.",
    "lang: en # comment",
    "---",
    "",
    "## Clean Body",
    "Normal content.",
  ].join("\n");

  const issues = checkContent(md, { filePath: "multi-en.md" });
  assert.ok(issues.some((i) => i.rule === "TITLE_TOO_LONG"));
  assert.ok(issues.some((i) => i.rule === "AI_OR_LEDGER_CLICHE"));
});

// ---------------------------------------------------------------------------
// G-P1-6: PRIVATE_FUNC_DUMP regex catches bare `_private_fn` as well as `_private_fn()`
// ---------------------------------------------------------------------------

test("G-P1-6: PRIVATE_FUNC_DUMP catches bare `_private_fn` identifiers and ignores broken `_private_fn(`", () => {
  const mdBare = [
    "---",
    'title: "Bare Private Symbols"',
    'description: "Clean summary."',
    "lang: en",
    "---",
    "",
    "## Body",
    "We refactored `_parse_token`, `_build_graph`, and `_check_limit` in the core loop.",
  ].join("\n");

  const issuesBare = checkContent(mdBare, { filePath: "bare-en.md" });
  const priv = issuesBare.find((i) => i.rule === "PRIVATE_FUNC_DUMP");
  assert.ok(priv, "Expected PRIVATE_FUNC_DUMP to flag 3 bare private function identifiers");
  assert.match(priv.msg, /3 个内部私有函数名/);

  const mdBrokenAndShort = [
    "---",
    'title: "Non-matching Private Symbols"',
    'description: "Clean summary."',
    "lang: en",
    "---",
    "",
    "## Body",
    "Broken `_parse_token(`, short `_abc`, dunder `__init__`, and two valid `_alpha_one()` + `_beta_two`.",
  ].join("\n");

  const issuesClean = checkContent(mdBrokenAndShort, { filePath: "clean-en.md" });
  assert.equal(
    issuesClean.find((i) => i.rule === "PRIVATE_FUNC_DUMP"),
    undefined,
    "Broken parens, short names, and dunder names must not match",
  );
});

// ---------------------------------------------------------------------------
// G-P2-1: CLI argument validation (fail-closed) & CWD-independent --all
// ---------------------------------------------------------------------------

test("G-P2-1: parseCliArgs accepts known flags, -- separator, and rejects unknown flags", () => {
  assert.deepEqual(parseCliArgs(["--strict", "a.md"]), {
    strict: true,
    all: false,
    help: false,
    targets: ["a.md"],
    unknownFlag: null,
  });

  assert.deepEqual(parseCliArgs(["--all"]), {
    strict: false,
    all: true,
    help: false,
    targets: [],
    unknownFlag: null,
  });

  assert.deepEqual(parseCliArgs(["--", "-weird.md"]), {
    strict: false,
    all: false,
    help: false,
    targets: ["-weird.md"],
    unknownFlag: null,
  });

  for (const bad of ["--strcit", "-x", "--strict=true", "-"]) {
    const res = parseCliArgs([bad, "a.md"]);
    assert.equal(res.unknownFlag, bad);
  }
});

test("G-P2-1: CLI rejects unknown flags (--strcit, -s) with exit code 2 and stderr message", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "check-voice-test-"));
  try {
    const warnPost = path.join(tmpDir, "warn-en.md");
    fs.writeFileSync(
      warnPost,
      [
        "---",
        'title: "Post With Warning"',
        'description: "Clean."',
        "lang: en",
        "---",
        "",
        "## Body",
        "Contains arithmetic drift.",
      ].join("\n"),
      "utf8",
    );

    const r1 = runCli([warnPost, "--strcit"]);
    assert.equal(r1.status, 2);
    assert.match(r1.stderr, /--strcit/);

    const r2 = runCli(["-s", warnPost]);
    assert.equal(r2.status, 2);
    assert.match(r2.stderr, /-s/);

    // Verify valid strict vs non-strict behavior on the same file
    const rWarnNonStrict = runCli([warnPost]);
    assert.equal(rWarnNonStrict.status, 0);

    const rWarnStrict = runCli([warnPost, "--strict"]);
    assert.equal(rWarnStrict.status, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("G-P2-1: CLI --all resolves posts relative to script URL even when run from /tmp", () => {
  assert.ok(fs.existsSync(DEFAULT_POSTS_DIR), `Expected ${DEFAULT_POSTS_DIR} to exist`);
  const res = runCli(["--all"], { cwd: os.tmpdir() });
  assert.notEqual(res.status, 2);
  assert.doesNotMatch(res.stderr, /ENOENT/);
  assert.match(res.stdout, /Voice check complete: \d+ file\(s\)/);
});

test("G-P2-1: CLI passes a clean post with --strict and fails H1_IN_BODY without --strict", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "check-voice-pass-"));
  try {
    const okPost = path.join(tmpDir, "clean-en.md");
    fs.writeFileSync(
      okPost,
      [
        "---",
        "title: >-",
        "  Clean Post Title",
        'description: "Concise summary for C# developers." # comment',
        "lang: en",
        "---",
        "",
        "## Intro",
        "",
        "Mentioning `<details>` in backticks is fine.",
        "",
        "~~~bash",
        "# comment inside tilde fence is fine",
        "echo hello",
        "~~~",
      ].join("\n"),
      "utf8",
    );

    assert.deepEqual(checkFile(okPost), []);
    const rPass = runCli([okPost, "--strict"], { cwd: os.tmpdir() });
    assert.equal(rPass.status, 0);
    assert.match(rPass.stdout, /^PASS\s+/m);

    const badPost = path.join(tmpDir, "h1-en.md");
    fs.writeFileSync(
      badPost,
      ["---", 'title: "Bad H1"', 'description: "Short."', "lang: en", "---", "", "# Bad H1"].join("\n"),
      "utf8",
    );
    const rFail = runCli([badPost], { cwd: os.tmpdir() });
    assert.equal(rFail.status, 1);
    assert.match(rFail.stdout, /\[ERROR\] H1_IN_BODY/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
