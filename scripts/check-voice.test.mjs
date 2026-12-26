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
  stripHtmlComments,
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

// ---------------------------------------------------------------------------
// V-P1-1: H1_IN_BODY false positives (bare #, HTML comments) & 1-3 space H1
// ---------------------------------------------------------------------------

test("V-P1-1: bare `#` followed by newline and `# TODO` inside HTML comments do not trigger H1_IN_BODY", () => {
  const md = [
    "---",
    'title: "H1 Edge Cases"',
    'description: "Clean summary."',
    "lang: en",
    "---",
    "",
    "## Section",
    "",
    "#",
    "Next paragraph right after a bare hash.",
    "",
    "#   ",
    "Next paragraph after hash with trailing spaces.",
    "",
    "<!--",
    "# TODO: draft heading inside HTML comment",
    "-->",
    "",
    "<!-- single-line comment --> # Not an H1 on the same line",
    "",
    "Normal closing paragraph.",
  ].join("\n");

  const issues = checkContent(md, { filePath: "h1-safe-en.md" });
  assert.deepEqual(issues, []);
});

test("V-P1-1: 1-3 space indented CommonMark ATX H1 is flagged, while comment-only inline code does not hide real H1", () => {
  for (const indent of [" ", "  ", "   "]) {
    const md = [
      "---",
      'title: "Indented H1"',
      'description: "Short."',
      "lang: en",
      "---",
      "",
      `${indent}# Valid CommonMark H1`,
    ].join("\n");
    const issues = checkContent(md, { filePath: "indented-h1-en.md" });
    assert.ok(
      issues.some((i) => i.rule === "H1_IN_BODY" && i.level === "ERROR"),
      `Expected ${indent.length}-space indented H1 to trigger H1_IN_BODY`,
    );
  }

  const mdCodeComment = [
    "---",
    'title: "Inline Comment Mention"',
    'description: "Short."',
    "lang: en",
    "---",
    "",
    "Never leave `<!--` unclosed.",
    "",
    "  # Real H1 After Inline Code Mention",
    "",
    "Close with `-->`.",
  ].join("\n");
  const issuesCodeComment = checkContent(mdCodeComment, { filePath: "code-comment-en.md" });
  assert.ok(issuesCodeComment.some((i) => i.rule === "H1_IN_BODY" && i.level === "ERROR"));

  // Adversarial unclosed `<!--` sequence must stay linear time and not swallow real H1
  const adversarial = "<!--".repeat(20000) + "\n# Real H1 At Tail";
  const t0 = performance.now();
  const stripped = stripHtmlComments(adversarial);
  const elapsedMs = performance.now() - t0;
  assert.match(stripped, /^# Real H1 At Tail$/m);
  assert.ok(elapsedMs < 200, `Expected linear HTML comment scan (<200ms), got ${elapsedMs.toFixed(1)}ms`);
});

// ---------------------------------------------------------------------------
// V-P1-2: Blockquote fences, list-indented fences, and 4-space indented code
// ---------------------------------------------------------------------------

test("V-P1-2: strips blockquote-prefixed fences (single and nested) while preserving exact line count", () => {
  const input = [
    "---",
    'title: "Blockquote Fences"',
    'description: "Clean summary."',
    "lang: en",
    "---",
    "",
    "## Quoted Example",
    "",
    "> ```python",
    "> # comment inside quoted fence",
    "> print('arithmetic drift')",
    "> <details>",
    "> ```",
    "",
    "> > ~~~bash",
    "> > # nested quote fence",
    "> > echo ok",
    "> > ~~~",
    "",
    "Real body prose with arithmetic drift.",
    "",
    "<details>",
    "<summary>Appendix</summary>",
    "arithmetic drift inside appendix",
    "</details>",
  ].join("\n");

  const stripped = stripFencedCode(input);
  assert.equal(stripped.split("\n").length, input.split("\n").length);
  assert.doesNotMatch(stripped, /comment inside quoted fence/);
  assert.doesNotMatch(stripped, /nested quote fence/);

  const issues = checkContent(input, { filePath: "bq-fence-en.md" });
  assert.equal(issues.filter((i) => i.rule === "H1_IN_BODY").length, 0);
  const cliches = issues.filter((i) => i.rule === "AI_OR_LEDGER_CLICHE");
  assert.equal(cliches.length, 1);
  assert.match(cliches[0].msg, /arithmetic drift.*1 处/);
});

test("V-P1-2: unclosed blockquote fence automatically ends when blockquote ends", () => {
  const md = [
    "---",
    'title: "Unclosed Quote Fence"',
    'description: "Clean."',
    "lang: en",
    "---",
    "",
    "> ```bash",
    "> # inside quote fence",
    "",
    "# Real H1 Outside Blockquote",
  ].join("\n");

  const issues = checkContent(md, { filePath: "bq-unclosed-en.md" });
  assert.ok(issues.some((i) => i.rule === "H1_IN_BODY" && i.level === "ERROR"));
});

test("V-P1-2: strips list-indented fences (4+ spaces under bullet, ordered, and nested lists) preserving line count", () => {
  const input = [
    "---",
    'title: "List Fences"',
    'description: "Clean summary."',
    "lang: en",
    "---",
    "",
    "## Steps",
    "",
    "- Step 1: run bash",
    "",
    "    ```bash",
    "    # bash comment inside 4-space list fence",
    "    <details>",
    "    echo arithmetic drift",
    "    ```",
    "",
    "10. Step 10: nested list item",
    "    - Sub-step",
    "      ~~~python",
    "      # comment inside 6-space nested list fence",
    "      print('ok')",
    "      ~~~",
    "",
    "Visible prose with arithmetic drift.",
    "",
    "<details>",
    "<summary>Real details</summary>",
    "Hidden arithmetic drift",
    "</details>",
  ].join("\n");

  const stripped = stripFencedCode(input);
  assert.equal(stripped.split("\n").length, input.split("\n").length);
  assert.doesNotMatch(stripped, /bash comment inside 4-space list fence/);
  assert.doesNotMatch(stripped, /comment inside 6-space nested list fence/);

  const issues = checkContent(input, { filePath: "list-fence-en.md" });
  assert.equal(issues.filter((i) => i.rule === "H1_IN_BODY").length, 0);
  const cliches = issues.filter((i) => i.rule === "AI_OR_LEDGER_CLICHE");
  assert.equal(cliches.length, 1);
  assert.match(cliches[0].msg, /arithmetic drift.*1 处/);
});

test("V-P1-2: 4-space indented code block containing <details> does not pair with later </details> and swallow body", () => {
  const md = [
    "---",
    'title: "Indented Code Details"',
    'description: "Clean summary."',
    "lang: en",
    "---",
    "",
    "## Syntax Example",
    "",
    "Use a collapsible block like this:",
    "",
    "    <details>",
    "    <summary>Indented code block example</summary>",
    "    # indented code comment",
    "",
    "This middle paragraph mentions arithmetic drift and must NOT be swallowed.",
    "",
    "<details>",
    "<summary>Real Appendix</summary>",
    "arithmetic drift inside real details should be ignored",
    "</details>",
  ].join("\n");

  const stripped = stripFencedCode(md);
  assert.equal(stripped.split("\n").length, md.split("\n").length);
  assert.doesNotMatch(stripped, /Indented code block example/);

  const issues = checkContent(md, { filePath: "indented-details-en.md" });
  assert.equal(issues.filter((i) => i.rule === "H1_IN_BODY").length, 0);
  const cliches = issues.filter((i) => i.rule === "AI_OR_LEDGER_CLICHE");
  assert.equal(cliches.length, 1);
  assert.match(cliches[0].msg, /arithmetic drift.*1 处/);
});

test("V-P1-2: 4-space continuation line inside a paragraph or list item is NOT stripped as indented code", () => {
  const md = [
    "---",
    'title: "Paragraph Continuation"',
    'description: "Clean."',
    "lang: en",
    "---",
    "",
    "## Body",
    "",
    "A paragraph line",
    "    continued with 4 spaces and arithmetic drift.",
    "",
    "10. List item ten.",
    "",
    "    Second paragraph inside list item ten with duplicate collisions.",
  ].join("\n");

  const issues = checkContent(md, { filePath: "para-cont-en.md" });
  const cliches = issues.filter((i) => i.rule === "AI_OR_LEDGER_CLICHE");
  assert.equal(cliches.length, 2);
});

// ---------------------------------------------------------------------------
// V-P2-1: `-en.mdx` fallback & BCP-47 primary subtag normalization
// ---------------------------------------------------------------------------

test("V-P2-1: detects `-en.mdx` (case-insensitive) and normalizes en-US / zh-CN / en_GB primary subtags", () => {
  const enMdx = [
    "---",
    'title: "Short English Title"',
    'description: "Short English description."',
    "---",
    "",
    "## Body",
    "This text has arithmetic drift and mentions 闭环 twice: 闭环 闭环.",
  ].join("\n");

  const issuesMdx = checkContent(enMdx, { filePath: "demo-en.mdx" });
  assert.ok(issuesMdx.some((i) => i.rule === "AI_OR_LEDGER_CLICHE" && /arithmetic drift/.test(i.msg)));
  assert.equal(issuesMdx.find((i) => i.rule === "OVERUSED_BUZZWORD"), undefined);

  const enUs = [
    "---",
    'title: "' + "A".repeat(115) + '"',
    'description: "Short."',
    "lang: en-US",
    "---",
    "",
    "## Body",
    "Contains arithmetic drift.",
  ].join("\n");
  const issuesEnUs = checkContent(enUs, { filePath: "post.md" });
  assert.ok(issuesEnUs.some((i) => i.rule === "TITLE_TOO_LONG" && /English title/.test(i.msg)));
  assert.ok(issuesEnUs.some((i) => i.rule === "AI_OR_LEDGER_CLICHE" && /arithmetic drift/.test(i.msg)));

  const zhCn = [
    "---",
    'title: "这是一段超过四十八个汉字长度的测试中文标题用于验证归一化之后的中文标题字数检查是否真正生效且不被跳过"',
    'description: "简短摘要。"',
    "lang: zh-CN",
    "---",
    "",
    "## 正文",
    "正文里出现了全景账本，而且反复说了两次闭环和闭环。",
  ].join("\n");
  const issuesZhCn = checkContent(zhCn, { filePath: "post-en.md" });
  assert.ok(issuesZhCn.some((i) => i.rule === "TITLE_TOO_LONG" && /中文标题偏长/.test(i.msg)));
  assert.ok(issuesZhCn.some((i) => i.rule === "AI_OR_LEDGER_CLICHE" && /全景账本/.test(i.msg)));
  assert.ok(issuesZhCn.some((i) => i.rule === "OVERUSED_BUZZWORD"));

  const enGb = [
    "---",
    'title: "UK Post"',
    'description: "Short."',
    "lang: en_GB",
    "---",
    "",
    "## Body",
    "Has empirical FP calibration.",
  ].join("\n");
  const issuesEnGb = checkContent(enGb, { filePath: "uk.md" });
  assert.ok(issuesEnGb.some((i) => i.rule === "AI_OR_LEDGER_CLICHE" && /empirical FP calibration/.test(i.msg)));
});

// ---------------------------------------------------------------------------
// V-P2-2: WIDE_LEDGER_TABLE (escaped \|, code-span |, pipeless GFM),
//         YAML 1.2 double-quoted `\` continuation, and CLI union + ENOENT/EACCES
// ---------------------------------------------------------------------------

test("V-P2-2: WIDE_LEDGER_TABLE ignores escaped \\| and inline code-span pipes, and catches pipeless GFM tables", () => {
  const safe5ColWithPipes = [
    "---",
    'title: "Table Escapes"',
    'description: "Clean."',
    "lang: en",
    "---",
    "",
    "## Summary Table",
    "",
    "| Cmd `a | b | c` | Flags \\| Alt | Mode `x | y` | Result \\| Notes | Status |",
    "| --- | --- | --- | --- | --- |",
    "| `foo | bar` | `a \\| b` | fast | ok | pass |",
  ].join("\n");
  assert.deepEqual(checkContent(safe5ColWithPipes, { filePath: "table-safe-en.md" }), []);

  const widePipeless = [
    "---",
    'title: "Pipeless Wide Table"',
    'description: "Clean."',
    "lang: en",
    "---",
    "",
    "## Matrix",
    "",
    "Col1 | Col2 \\| Alt | `a | b` | Col4 | Col5 | Col6 | Col7",
    "---|:---|---:|:---:|---|---|---",
    "1 | 2 | 3 | 4 | 5 | 6 | 7",
  ].join("\n");
  const wideIssues = checkContent(widePipeless, { filePath: "table-wide-en.md" });
  const wide = wideIssues.find((i) => i.rule === "WIDE_LEDGER_TABLE");
  assert.ok(wide, "Expected pipeless 7-column GFM table to trigger WIDE_LEDGER_TABLE");
  assert.match(wide.msg, /7 列超宽表格/);

  // Non-table Setext heading with pipes in title should NOT trigger WIDE_LEDGER_TABLE
  const setextNotTable = [
    "---",
    'title: "Setext Heading"',
    'description: "Clean."',
    "lang: en",
    "---",
    "",
    "A | B | C | D | E | F | G",
    "---",
  ].join("\n");
  assert.deepEqual(checkContent(setextNotTable, { filePath: "setext-en.md" }), []);
});

test("V-P2-2: YAML 1.2 double-quoted trailing backslash line continuation preserves exact spacing", () => {
  const raw = [
    "---",
    'title: "Hello \\',
    '  World"',
    'joined: "NoSpace\\',
    '  Join"',
    'literal_bs: "Path C:\\\\',
    '  next"',
    'literal_and_cont: "Path C:\\\\\\',
    '  next"',
    'multi: "One \\',
    '  Two \\',
    '  Three"',
    "---",
    "Body",
  ].join("\n");

  const { meta } = parseFrontmatter(raw);
  assert.equal(meta.title, "Hello World");
  assert.equal(meta.joined, "NoSpaceJoin");
  assert.equal(meta.literal_bs, "Path C:\\ next");
  assert.equal(meta.literal_and_cont, "Path C:\\next");
  assert.equal(meta.multi, "One Two Three");
});

test("V-P2-2: CLI --all combined with explicit paths checks deduplicated union without dropping explicit files", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "check-voice-union-"));
  try {
    const extraBad = path.join(tmpDir, "extra-bad-en.md");
    fs.writeFileSync(
      extraBad,
      ["---", 'title: "Extra Bad"', 'description: "Short."', "lang: en", "---", "", "# Bad H1 In Extra File"].join("\n"),
      "utf8",
    );

    const existingPost = path.join(DEFAULT_POSTS_DIR, "xerj-chinese-rag-benchmark-zh.md");
    const allCount = fs
      .readdirSync(DEFAULT_POSTS_DIR)
      .filter((f) => f.endsWith(".md") || f.endsWith(".mdx")).length;

    const res = runCli(["--all", existingPost, extraBad], { cwd: os.tmpdir() });
    assert.equal(res.status, 1);
    assert.match(res.stdout, /extra-bad-en\.md/);
    assert.match(res.stdout, /\[ERROR\] H1_IN_BODY/);
    // Deduplicated union count = all posts + 1 extra (existingPost not counted twice)
    assert.match(res.stdout, new RegExp(`Voice check complete: ${allCount + 1} file\\(s\\)`));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("V-P2-2: CLI exits with code 2 and clean stderr (no raw stack trace) on ENOENT and EACCES", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "check-voice-ioerr-"));
  const unreadable = path.join(tmpDir, "unreadable-en.md");
  try {
    const missing = path.join(tmpDir, "does-not-exist.md");
    const rMissing = runCli([missing]);
    assert.equal(rMissing.status, 2);
    assert.match(rMissing.stderr, /Error: File not found:/);
    assert.doesNotMatch(rMissing.stderr, /at Object\.readFileSync|node:fs|Error: ENOENT/);

    fs.writeFileSync(unreadable, "---\ntitle: x\n---\nbody\n", "utf8");
    fs.chmodSync(unreadable, 0o000);
    // Only assert EACCES when running as non-root (root bypasses chmod 000)
    if (typeof process.getuid === "function" && process.getuid() !== 0) {
      const rPerm = runCli([unreadable]);
      assert.equal(rPerm.status, 2);
      assert.match(rPerm.stderr, /Error: Permission denied reading file:/);
      assert.doesNotMatch(rPerm.stderr, /at Object\.readFileSync|node:fs|Error: EACCES/);
    }
  } finally {
    try {
      fs.chmodSync(unreadable, 0o600);
    } catch {
      // ignore if file wasn't created
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
