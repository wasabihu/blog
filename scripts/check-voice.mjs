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

function parseFrontmatter(raw) {
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (!m) return { meta: {}, body: raw };
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z0-9_]+):\s*(.*)$/);
    if (!kv) continue;
    let val = kv[2].trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    meta[kv[1]] = val;
  }
  return { meta, body: m[2] };
}

function stripFencedCodeAndDetails(md, { keepDetails = false } = {}) {
  let out = md.replace(/```[\s\S]*?```/g, (block) => "\n".repeat((block.match(/\n/g) || []).length));
  if (!keepDetails) {
    out = out.replace(/<details\b[\s\S]*?<\/details>/gi, (block) => "\n".repeat((block.match(/\n/g) || []).length));
  }
  return out;
}

function weightedZhLen(str) {
  let w = 0;
  for (const ch of str) {
    w += /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/.test(ch) ? 1 : 0.45;
  }
  return Math.round(w);
}

function checkFile(filePath) {
  const raw = fs.readFileSync(filePath, "utf8");
  const { meta, body } = parseFrontmatter(raw);
  const lang = (meta.lang || (filePath.endsWith("-en.md") ? "en" : "zh")).toLowerCase();
  const title = meta.title || "";
  const description = meta.description || "";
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
  const privFns = [...new Set((proseOutsideDetails.match(/`_[a-z][a-z0-9_]{4,}\(\)?`/g) || []))];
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

function main() {
  const args = process.argv.slice(2);
  const strict = args.includes("--strict");
  const all = args.includes("--all");
  const targets = args.filter((a) => !a.startsWith("--"));

  let files = targets;
  if (all || files.length === 0) {
    const dir = path.resolve("src/content/posts");
    files = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith(".md") || f.endsWith(".mdx"))
      .sort()
      .map((f) => path.join(dir, f));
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

main();
