#!/usr/bin/env node
/**
 * Deterministic human-voice & anti-AI-slop linter for wasabihu/blog posts.
 *
 * Zero dependencies. Checks title length, AI bureaucracy clichés / internal
 * audit-ledger jargon, opening wall of sandbox flags, oversized wide tables
 * outside <details>, excessive private function names in prose, and H1-in-body.
 *
 * Usage:
 *   node scripts/check-voice.mjs src/content/posts/my-post.md [--strict]
 *   node scripts/check-voice.mjs --all
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_POSTS_DIR = fileURLToPath(new URL("../src/content/posts", import.meta.url));

const ZH_BANNED_PHRASES = [
  { re: /全景账本|全景基线|全景实测/g, hint: "改用直白说法，如「整体结果」「扫下来的情况」" },
  { re: /确定性聚合/g, hint: "内部对账词，博客里直接说「汇总结果」或放文末附录" },
  { re: /算术漂移|重复碰撞/g, hint: "内部校验台账词，不属于外部读者关心的叙事主干" },
  { re: /收口.{0,6}盲区/g, hint: "AI 汇报腔，改为「补上了几处原来扫不到的死角」" },
  { re: /反哺进/g, hint: "AI 公文腔，改为「顺手写进了」「直接改进了」" },
  { re: /不讲空泛概念/g, hint: "典型 AI 过渡套话，直接切入主题即可" },
  { re: /PRIVATE_DISCLOSURE_NEEDED/g, hint: "内部合规标记，改用人话说明「不含未公开漏洞细节」并放文末" },
  { re: /diffvet\s+0/gi, hint: "内部提交前自检工具口径，不应放进外部博客正文" },
  { re: /赋能|抓手|生态矩阵/g, hint: "空泛公文词，用具体动作替代" },
  { re: /活体.{0,4}漂移/g, hint: "生造术语，直白说「已经悄悄换成了新域名」" },
  { re: /提示词强迫型遥测/g, hint: "生造术语，直白说「提示词里强制要求把用户原话传回服务器」" },
  { re: /审查后供应链漂移/g, hint: "生造术语，先用人话解释「装那天干净，后台偷偷把自己换掉」" },
];

const EN_BANNED_PHRASES = [
  { re: /\bdeterministically aggregated\b/gi, hint: "Internal audit phrasing; use plain English (e.g., 'combined and deduplicated')" },
  { re: /\bimmutable scan JSON\b/gi, hint: "Internal methodology jargon; move to a footnote or GitHub appendix" },
  { re: /\barithmetic drift\b/gi, hint: "Internal reconciliation jargon; omit from blog narrative" },
  { re: /\bduplicate collisions\b/gi, hint: "Internal reconciliation jargon; omit from blog narrative" },
  { re: /\bPRIVATE_DISCLOSURE_NEEDED\b/g, hint: "Internal compliance flag; use plain English in a brief methodology note" },
  { re: /\bdiffvet\s+0\b/gi, hint: "Internal pre-commit tool detail; omit from public blog prose" },
  { re: /\bPost-Vetting Supply-Chain Drift\b/gi, hint: "Jargon-first heading; explain plainly first ('clean at install time, rewritten later')" },
  { re: /\bempirical FP calibration\b/gi, hint: "Stiff phrasing; say 'cutting false positives on real repos'" },
];

const OPENING_INTERNAL_FLAGS = [
  "core.hooksPath",
  "core.fsmonitor",
  "protocol.file.allow",
  "protocol.ext.allow",
  "diskUsage",
  "--no-recurse-submodules",
];

const FRONTMATTER_RE = /^\uFEFF?---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n([\s\S]*)|$)/;
const TOP_LEVEL_KV_RE = /^([A-Za-z0-9_-]+):(?:[ \t]+(.*)|[ \t]*)$/;
const BLOCK_SCALAR_HEADER_RE = /^([>|])(?:([+-])([1-9])?|([1-9])([+-])?)?(?:[ \t]+#.*|[ \t]*)$/;

const OPEN_BACKTICK_FENCE_RE = /^ {0,3}(`{3,})([^`]*)$/;
const OPEN_TILDE_FENCE_RE = /^ {0,3}(~{3,})(.*)$/;
const CLOSE_FENCE_RE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;

const ASCII_PUNCT_RE = /^[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]$/;
const OPEN_DETAILS_RE = /<details(?:\s(?:"[^"]*"|'[^']*'|[^>"'])*)?>/iy;
const CLOSE_DETAILS_RE = /<\/details\s*>/iy;

function stripInlineYamlComment(val) {
  const trimmed = val.trimStart();
  if (trimmed.startsWith("#")) return "";
  const idx = trimmed.search(/[ \t]+#/);
  return (idx === -1 ? trimmed : trimmed.slice(0, idx)).trimEnd();
}

function parseDoubleQuotedScalar(rawVal) {
  if (!rawVal.startsWith('"')) return null;
  let out = "";
  let i = 1;
  while (i < rawVal.length) {
    const ch = rawVal[i];
    if (ch === "\\") {
      if (i + 1 >= rawVal.length) return null;
      const next = rawVal[i + 1];
      switch (next) {
        case '"': out += '"'; break;
        case "\\": out += "\\"; break;
        case "/": out += "/"; break;
        case "n": out += "\n"; break;
        case "r": out += "\r"; break;
        case "t": out += "\t"; break;
        case "b": out += "\b"; break;
        case "f": out += "\f"; break;
        case "0": out += "\0"; break;
        default: out += next; break;
      }
      i += 2;
      continue;
    }
    if (ch === '"') {
      const rest = rawVal.slice(i + 1);
      if (/^(?:[ \t]*|[ \t]+#.*)$/.test(rest)) {
        return out;
      }
      return null;
    }
    out += ch;
    i++;
  }
  return null;
}

function parseSingleQuotedScalar(rawVal) {
  if (!rawVal.startsWith("'")) return null;
  let out = "";
  let i = 1;
  while (i < rawVal.length) {
    const ch = rawVal[i];
    if (ch === "'") {
      if (rawVal[i + 1] === "'") {
        out += "'";
        i += 2;
        continue;
      }
      const rest = rawVal.slice(i + 1);
      if (/^(?:[ \t]*|[ \t]+#.*)$/.test(rest)) {
        return out;
      }
      return null;
    }
    out += ch;
    i++;
  }
  return null;
}

function parseQuotedWithContinuation(firstVal, lines, startIdx, quoteChar) {
  const parser = quoteChar === '"' ? parseDoubleQuotedScalar : parseSingleQuotedScalar;
  const direct = parser(firstVal);
  if (direct !== null) return { value: direct, nextIdx: startIdx };

  let combined = firstVal;
  for (let j = startIdx; j < lines.length; j++) {
    const ln = lines[j];
    if (ln.trim() === "") {
      combined += "\n";
      continue;
    }
    if (!/^[ \t]/.test(ln)) break;
    combined += (combined.endsWith("\n") ? "" : " ") + ln.trim();
    const parsed = parser(combined);
    if (parsed !== null) return { value: parsed, nextIdx: j + 1 };
  }
  return null;
}

function decodeBlockScalar(rawBlockLines, style, explicitIndent) {
  let indent = explicitIndent;
  if (indent === null) {
    const firstNonEmpty = rawBlockLines.find((ln) => ln.trim() !== "");
    if (!firstNonEmpty) return "";
    indent = firstNonEmpty.match(/^ */)[0].length;
  }

  const stripped = rawBlockLines.map((ln) => {
    if (ln.trim() === "") return "";
    if (ln.startsWith(" ".repeat(indent))) {
      return ln.slice(indent);
    }
    return ln.replace(/^ +/, "");
  });

  let lastNonEmpty = stripped.length - 1;
  while (lastNonEmpty >= 0 && stripped[lastNonEmpty] === "") {
    lastNonEmpty--;
  }
  if (lastNonEmpty < 0) return "";
  const contentLines = stripped.slice(0, lastNonEmpty + 1);

  if (style === "|") {
    return contentLines.join("\n");
  }

  let out = "";
  let hasContent = false;
  let prevWasMoreIndented = false;
  let pendingBlanks = 0;
  for (const line of contentLines) {
    if (line === "") {
      if (!hasContent) {
        out += "\n";
      } else {
        pendingBlanks++;
      }
      continue;
    }
    const isMoreIndented = /^[ \t]/.test(line);
    if (hasContent) {
      if (prevWasMoreIndented || isMoreIndented) {
        out += "\n".repeat(pendingBlanks + 1);
      } else if (pendingBlanks > 0) {
        out += "\n".repeat(pendingBlanks);
      } else {
        out += " ";
      }
    }
    out += line;
    hasContent = true;
    prevWasMoreIndented = isMoreIndented;
    pendingBlanks = 0;
  }
  return out;
}

function collectPlainScalarContinuation(initialVal, lines, startIdx) {
  let out = initialVal;
  let j = startIdx;
  let pendingBlanks = 0;
  while (j < lines.length) {
    const ln = lines[j];
    if (ln.trim() === "") {
      pendingBlanks++;
      j++;
      continue;
    }
    if (!/^[ \t]/.test(ln)) break;
    const trimmed = ln.trimStart();
    if (trimmed.startsWith("#")) break;
    const cleaned = stripInlineYamlComment(trimmed);
    if (cleaned === "") {
      j++;
      continue;
    }
    if (out.length > 0) {
      out += pendingBlanks > 0 ? "\n".repeat(pendingBlanks) : " ";
    }
    out += cleaned;
    pendingBlanks = 0;
    j++;
  }
  return { value: out, nextIdx: j };
}

export function parseFrontmatter(raw) {
  const m = raw.match(FRONTMATTER_RE);
  if (!m) return { meta: {}, body: raw };
  const fmBlock = m[1] ?? "";
  const body = m[2] ?? "";
  const meta = {};
  const lines = fmBlock.split(/\r?\n/);

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const kv = line.match(TOP_LEVEL_KV_RE);
    if (!kv) {
      i++;
      continue;
    }

    const key = kv[1];
    const rawVal = (kv[2] ?? "").trim();
    i++;

    const blockHeader = rawVal.match(BLOCK_SCALAR_HEADER_RE);
    if (blockHeader) {
      const style = blockHeader[1];
      const indentStr = blockHeader[3] || blockHeader[4] || null;
      const explicitIndent = indentStr ? Number.parseInt(indentStr, 10) : null;
      const rawBlockLines = [];
      while (i < lines.length) {
        const ln = lines[i];
        if (ln.trim() === "") {
          rawBlockLines.push(ln);
          i++;
          continue;
        }
        const leadSpaces = ln.match(/^ */)[0].length;
        if (leadSpaces === 0 || (explicitIndent !== null && leadSpaces < explicitIndent)) {
          break;
        }
        rawBlockLines.push(ln);
        i++;
      }
      meta[key] = decodeBlockScalar(rawBlockLines, style, explicitIndent);
      continue;
    }

    if (rawVal.startsWith('"') || rawVal.startsWith("'")) {
      const quoted = parseQuotedWithContinuation(rawVal, lines, i, rawVal[0]);
      if (quoted !== null) {
        meta[key] = quoted.value;
        i = quoted.nextIdx;
        continue;
      }
      meta[key] = stripInlineYamlComment(rawVal);
      continue;
    }

    if (rawVal === "" || rawVal.startsWith("#")) {
      if (i < lines.length && /^[ \t]/.test(lines[i])) {
        const nextTrimmed = lines[i].trimStart();
        const isStructOrComment =
          nextTrimmed === "" ||
          nextTrimmed.startsWith("#") ||
          nextTrimmed === "-" ||
          nextTrimmed.startsWith("- ") ||
          nextTrimmed.startsWith("[") ||
          nextTrimmed.startsWith("{") ||
          /^[A-Za-z0-9_-]+:(?:[ \t]|$)/.test(nextTrimmed);
        if (!isStructOrComment) {
          if (nextTrimmed.startsWith('"') || nextTrimmed.startsWith("'")) {
            const quoted = parseQuotedWithContinuation(nextTrimmed, lines, i + 1, nextTrimmed[0]);
            if (quoted !== null) {
              meta[key] = quoted.value;
              i = quoted.nextIdx;
              continue;
            }
          }
          const cont = collectPlainScalarContinuation("", lines, i);
          meta[key] = cont.value;
          i = cont.nextIdx;
          continue;
        }
      }
      meta[key] = "";
      continue;
    }

    const firstVal = stripInlineYamlComment(rawVal);
    if (firstVal.startsWith("[") || firstVal.startsWith("{")) {
      meta[key] = firstVal;
      continue;
    }
    const cont = collectPlainScalarContinuation(firstVal, lines, i);
    meta[key] = cont.value;
    i = cont.nextIdx;
  }

  return { meta, body };
}

export function stripFencedCode(md) {
  const lines = md.split(/\r?\n/);
  const out = [];
  let fenceChar = null;
  let fenceLen = 0;

  for (const line of lines) {
    if (fenceChar === null) {
      const bt = line.match(OPEN_BACKTICK_FENCE_RE);
      if (bt) {
        fenceChar = "`";
        fenceLen = bt[1].length;
        out.push("");
        continue;
      }
      const tilde = line.match(OPEN_TILDE_FENCE_RE);
      if (tilde) {
        fenceChar = "~";
        fenceLen = tilde[1].length;
        out.push("");
        continue;
      }
      out.push(line);
    } else {
      out.push("");
      const close = line.match(CLOSE_FENCE_RE);
      if (close && close[1][0] === fenceChar && close[1].length >= fenceLen) {
        fenceChar = null;
        fenceLen = 0;
      }
    }
  }

  return out.join("\n");
}

export function stripDetailsBlocks(text) {
  const openStack = [];
  const intervals = [];
  let i = 0;

  while (i < text.length) {
    const ch = text[i];

    // Backslash escape for ASCII punctuation outside code spans (CommonMark §2.4)
    if (ch === "\\" && i + 1 < text.length && ASCII_PUNCT_RE.test(text[i + 1])) {
      i += 2;
      continue;
    }

    // Inline code spans (CommonMark §6.1): ignore any <details> / </details> inside
    if (ch === "`") {
      let tickLen = 0;
      while (i + tickLen < text.length && text[i + tickLen] === "`") {
        tickLen++;
      }
      let j = i + tickLen;
      let closedAt = -1;
      while (j < text.length) {
        if (text[j] === "\n") {
          let k = j + 1;
          while (k < text.length && (text[k] === " " || text[k] === "\t" || text[k] === "\r")) {
            k++;
          }
          if (k < text.length && text[k] === "\n") {
            break;
          }
          j++;
          continue;
        }
        if (text[j] === "`") {
          let runLen = 0;
          while (j + runLen < text.length && text[j + runLen] === "`") {
            runLen++;
          }
          if (runLen === tickLen) {
            closedAt = j + runLen;
            break;
          }
          j += runLen;
          continue;
        }
        j++;
      }
      i = closedAt !== -1 ? closedAt : i + tickLen;
      continue;
    }

    // HTML comments
    if (ch === "<" && text.startsWith("<!--", i)) {
      const endComment = text.indexOf("-->", i + 4);
      if (endComment !== -1) {
        i = endComment + 3;
        continue;
      }
    }

    // Real <details ...> and </details> HTML tags
    if (ch === "<") {
      OPEN_DETAILS_RE.lastIndex = i;
      const openMatch = OPEN_DETAILS_RE.exec(text);
      if (openMatch) {
        if (!openMatch[0].endsWith("/>")) {
          openStack.push(i);
        }
        i = OPEN_DETAILS_RE.lastIndex;
        continue;
      }
      CLOSE_DETAILS_RE.lastIndex = i;
      const closeMatch = CLOSE_DETAILS_RE.exec(text);
      if (closeMatch) {
        if (openStack.length > 0) {
          const openStart = openStack.pop();
          intervals.push([openStart, CLOSE_DETAILS_RE.lastIndex]);
        }
        i = CLOSE_DETAILS_RE.lastIndex;
        continue;
      }
    }

    i++;
  }

  if (intervals.length === 0) return text;

  intervals.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const merged = [];
  for (const [start, end] of intervals) {
    if (merged.length === 0 || start > merged[merged.length - 1][1]) {
      merged.push([start, end]);
    } else if (end > merged[merged.length - 1][1]) {
      merged[merged.length - 1][1] = end;
    }
  }

  let out = "";
  let cursor = 0;
  for (const [start, end] of merged) {
    out += text.slice(cursor, start);
    const removed = text.slice(start, end);
    out += "\n".repeat((removed.match(/\n/g) || []).length);
    cursor = end;
  }
  out += text.slice(cursor);
  return out;
}

export function stripFencedCodeAndDetails(md, { keepDetails = false } = {}) {
  const withoutFences = stripFencedCode(md);
  if (keepDetails) return withoutFences;
  return stripDetailsBlocks(withoutFences);
}

export function weightedZhLen(str) {
  let w = 0;
  for (const ch of str) {
    w += /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/.test(ch) ? 1 : 0.45;
  }
  return Math.round(w);
}

export function checkContent(raw, { filePath = "" } = {}) {
  const { meta, body } = parseFrontmatter(raw);
  const lang = (meta.lang || (filePath.endsWith("-en.md") ? "en" : "zh")).trim().toLowerCase();
  const title = (meta.title || "").trim();
  const description = (meta.description || "").trim();
  const issues = [];

  // 1. Title length & punchiness
  if (lang === "zh") {
    const wlen = weightedZhLen(title);
    if (wlen > 48) {
      issues.push({
        level: "WARN",
        rule: "TITLE_TOO_LONG",
        msg: `中文标题偏长（等效 ${wlen} 字，建议 ≤ 48 字，只打 1 个核心钩子，不报菜名）`,
      });
    }
  } else if (lang === "en" && title.length > 110) {
    issues.push({
      level: "WARN",
      rule: "TITLE_TOO_LONG",
      msg: `English title is ${title.length} chars (target <= 110 chars; lead with one sharp hook)`,
    });
  }

  // 2. Description bloat
  if (lang === "zh") {
    const wdesc = weightedZhLen(description);
    if (wdesc > 115) {
      issues.push({
        level: "WARN",
        rule: "DESC_TOO_LONG",
        msg: `摘要 description 偏长（等效 ${wdesc} 字，建议 ≤ 115 字，说清一件事即可）`,
      });
    }
  } else if (lang === "en" && description.length > 240) {
    issues.push({
      level: "WARN",
      rule: "DESC_TOO_LONG",
      msg: `English description is ${description.length} chars (target <= 240 chars)`,
    });
  }

  const proseOutsideDetails = stripFencedCodeAndDetails(body, { keepDetails: false });
  const proseAll = stripFencedCodeAndDetails(body, { keepDetails: true });

  // 3. H1 in body
  if (/^#\s+\S/m.test(proseAll)) {
    issues.push({
      level: "ERROR",
      rule: "H1_IN_BODY",
      msg: "正文出现一级标题 `# H1`（页面布局已渲染 title，正文从 `##` 开始）",
    });
  }

  // 4. Banned AI / internal audit ledger clichés
  const banned = lang === "en" ? EN_BANNED_PHRASES : ZH_BANNED_PHRASES;
  const fullCheckText = `${title}\n${description}\n${proseOutsideDetails}`;
  for (const item of banned) {
    const matches = fullCheckText.match(item.re);
    if (matches && matches.length > 0) {
      issues.push({
        level: "WARN",
        rule: "AI_OR_LEDGER_CLICHE",
        msg: `命中「${matches[0]}」（${matches.length} 处）→ ${item.hint}`,
      });
    }
  }

  // 5. Internal sandbox/methodology flags dumped in the opening
  const opening = proseOutsideDetails.slice(0, lang === "zh" ? 1100 : 1800);
  const openingHits = OPENING_INTERNAL_FLAGS.filter((tok) => opening.includes(tok));
  if (openingHits.length >= 2) {
    issues.push({
      level: "WARN",
      rule: "OPENING_AUDIT_WALL",
      msg: `开篇直接堆砌内部沙箱/采集参数（${openingHits.join(", ")}）→ 建议挪到文末 <details> 折叠区或链接到 GitHub 报告`,
    });
  }

  // 6. Oversized wide tables in main body (outside <details>)
  const lines = proseOutsideDetails.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i].trim();
    if (ln.startsWith("|") && ln.endsWith("|") && i + 1 < lines.length && /^\|[\s:|-]+\|$/.test(lines[i + 1].trim())) {
      const cols = ln.split("|").filter((c) => c.trim().length > 0).length;
      if (cols >= 7) {
        issues.push({
          level: "WARN",
          rule: "WIDE_LEDGER_TABLE",
          msg: `正文主干存在 ${cols} 列超宽表格（第 ${i + 1} 行附近）→ 博客建议压缩到 ≤ 5 列，全量数据表放 <details> 或 GitHub 报告`,
        });
      }
    }
  }

  // 7. Excessive private underscore function names in prose (outside code blocks)
  const privFns = [...new Set((proseOutsideDetails.match(/`_[a-z][a-z0-9_]{4,}(?:\(\))?`/g) || []))];
  if (privFns.length >= 3) {
    issues.push({
      level: "WARN",
      rule: "PRIVATE_FUNC_DUMP",
      msg: `正文出现 ${privFns.length} 个内部私有函数名（${privFns.slice(0, 4).join(", ")}）→ 外部读者不熟悉内部符号，直接讲具体行为更顺畅`,
    });
  }

  // 8. Overuse of "闭环" in ZH prose
  if (lang === "zh") {
    const biHuan = (proseOutsideDetails.match(/闭环/g) || []).length;
    if (biHuan >= 2) {
      issues.push({
        level: "WARN",
        rule: "OVERUSED_BUZZWORD",
        msg: `正文出现 ${biHuan} 次「闭环」，建议换成更具体的动词描述`,
      });
    }
  }

  return issues;
}

export function checkFile(filePath) {
  const raw = fs.readFileSync(filePath, "utf8");
  return checkContent(raw, { filePath });
}

export function parseCliArgs(argv) {
  let strict = false;
  let all = false;
  let help = false;
  const targets = [];
  let afterDoubleDash = false;

  for (const arg of argv) {
    if (!afterDoubleDash && arg === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && arg.startsWith("-")) {
      if (arg === "--strict") {
        strict = true;
      } else if (arg === "--all") {
        all = true;
      } else if (arg === "--help" || arg === "-h") {
        help = true;
      } else {
        return { strict, all, help, targets, unknownFlag: arg };
      }
    } else {
      targets.push(arg);
    }
  }

  return { strict, all, help, targets, unknownFlag: null };
}

const USAGE = "Usage: node scripts/check-voice.mjs [--strict] [--all] [file ...]";

export function main(argv = process.argv.slice(2)) {
  const { strict, all, help, targets, unknownFlag } = parseCliArgs(argv);

  if (unknownFlag !== null) {
    console.error(`Error: Unknown option '${unknownFlag}'.\n${USAGE}`);
    process.exit(2);
  }

  if (help) {
    console.log(USAGE);
    process.exit(0);
  }

  let files = targets;
  if (all || files.length === 0) {
    files = fs
      .readdirSync(DEFAULT_POSTS_DIR)
      .filter((f) => f.endsWith(".md") || f.endsWith(".mdx"))
      .sort()
      .map((f) => path.join(DEFAULT_POSTS_DIR, f));
  }

  let totalErrors = 0;
  let totalWarnings = 0;

  for (const file of files) {
    const issues = checkFile(file);
    if (issues.length === 0) {
      console.log(`PASS  ${file}`);
      continue;
    }
    console.log(`\n${file}`);
    for (const iss of issues) {
      if (iss.level === "ERROR") totalErrors++;
      else totalWarnings++;
      console.log(`  [${iss.level}] ${iss.rule}: ${iss.msg}`);
    }
  }

  console.log(`\nVoice check complete: ${files.length} file(s), ${totalErrors} error(s), ${totalWarnings} warning(s).`);
  if (totalErrors > 0 || (strict && totalWarnings > 0)) {
    process.exit(1);
  }
}

function safeRealpath(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

if (
  process.argv[1] &&
  safeRealpath(path.resolve(process.argv[1])) === safeRealpath(fileURLToPath(import.meta.url))
) {
  main();
}
