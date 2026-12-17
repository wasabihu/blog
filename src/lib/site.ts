export const SITE = {
  name: 'Wasabi Engineering Notes',
  shortName: 'Wasabi',
  title: 'Wasabi — Rust MCP & Local AI Agent Engineering Notes',
  description:
    'Zero-bloat Rust MCP servers, headless browser & CDP runtimes, reproducible local benchmarks, and verifiable AI knowledge loops.',
  descriptionZh:
    '专注零冗余 Rust MCP、无头浏览器与 CDP 运行时、可复现本地基准评测，以及可逐字验真的本地 AI Agent 知识闭环。',
  author: 'Wasabi',
  githubHandle: 'wasabihu',
  githubUrl: 'https://github.com/wasabihu',
  xHandle: '@wasabi1029',
  xUrl: 'https://x.com/wasabi1029',
  email: 'wasabi.net@gmail.com',
  siteOrigin: 'https://wasabihu.github.io',
  basePath: '/blog',
  defaultOgImage: '/images/benchmark-tokens-en.png',
  // GitHub Discussions is already enabled on wasabihu/blog with exact IDs pre-wired.
  // Flip `enabled: true` after installing https://github.com/apps/giscus on wasabihu/blog.
  giscus: {
    enabled: false,
    repo: 'wasabihu/blog',
    repoId: 'R_kgDOWAx0tg',
    category: 'Announcements',
    categoryId: 'DIC_kwDOWAx0ts4DMRjN',
  },
} as const;

export const AUDIT = {
  trialPriceUsd: 199,
  trialPriceCny: 1299,
  liteMonthlyUsd: 299,
  liteMonthlyCny: 1999,
  activeMonthlyUsd: 599,
  activeMonthlyCny: 3999,
  deepOneOffUsd: 599,
  deepOneOffCny: 3999,
  turnaroundLabel: '48 hours',
  ossWeeklySlots: '1–2 slots / week',
  email: 'wasabi.net@gmail.com',
  intakeSubjectTrial: '[First Security Check — $199] Single-Surface Trial Audit',
  intakeSubjectLite: '[Monthly Async AppSec — $299/mo] Lite Guard Retainer',
  intakeSubjectActive: '[Monthly Async AppSec — $599/mo] Active Team / Large Repo Retainer',
  intakeSubjectDeep: '[One-Off Deep Audit — $599] Auth + AI/Agent Review & Patches',
  intakeSubjectOss: '[Free OSS MCP/Agent Clinic] White-Box Security Check',
  intakeSubjectTrialZh: '[首单安全摸底 — ¥1,299] 单攻击面快检（可全额抵扣首月）',
  intakeSubjectLiteZh: '[按月异步安全守卫 — ¥1,999/月] 轻量护航合作',
  intakeSubjectActiveZh: '[按月异步安全守卫 — ¥3,999/月] 活跃团队 / 大仓护航合作',
  intakeSubjectDeepZh: '[单次深度安全审计 — ¥3,999] 全链路审查与可合并补丁',
  intakeSubjectOssZh: '[免费开源安全义诊] MCP / AI Agent 白盒安全体检',
  checkoutUrlLaunch: '',
  checkoutUrlDeep: '',
  zeroInkUrl: 'https://zeroink.tidyuse.com/pricing/',
} as const;

export const PROJECTS = [
  {
    name: 'sessfork',
    badge: 'Rust MCP · CDP',
    url: 'https://github.com/wasabihu/sessfork',
    docsUrl: 'https://wasabihu.github.io/sessfork/',
    summaryEn:
      'Fork live Chrome auth sessions into isolated headless browsers — 913 KB pure-Rust MCP, -85.4% tokens, 160 parallel agents on 24 GB RAM.',
    summaryZh:
      '将 Chrome 实时登录态分叉进隔离无头浏览器：913 KB 纯 Rust MCP、Token 直降 85.4%、24 GB 内存零 Swap 跑 160 路并发。',
  },
  {
    name: 'kbwall',
    badge: 'Rust · Security',
    url: 'https://github.com/wasabihu/kbwall',
    docsUrl: 'https://github.com/wasabihu/kbwall#readme',
    summaryEn:
      'Air-gapped, read-only Rust MCP firewall for XERJ & ES-compatible local knowledge bases (~1 MB, zero Tokio/TLS, canonical xerj:// URIs).',
    summaryZh:
      '面向 XERJ 与 ES 兼容本地知识库的只读离线 Rust MCP 防火墙（~1 MB、零 Tokio/TLS、统一输出 xerj:// 规范引用）。',
  },
  {
    name: 'claimcite',
    badge: 'Python · Verification',
    url: 'https://github.com/wasabihu/claimcite',
    docsUrl: 'https://wasabihu.github.io/claimcite/',
    summaryEn:
      'Zero-dependency citation & verbatim span verifier against CrossRef, PubMed, arXiv, and local xerj:// corpora (CLI + MCP).',
    summaryZh:
      '零依赖引文与逐字原文片段核验器，支持 CrossRef、PubMed、arXiv 与本地 xerj:// 语料（CLI + MCP）。',
  },
  {
    name: 'vericorpus',
    badge: 'RAG · Benchmarks',
    url: 'https://github.com/wasabihu/vericorpus',
    docsUrl: 'https://github.com/wasabihu/vericorpus#readme',
    summaryEn:
      'Audit-grade financial, statutory & clinical RAG corpora, PDF table reconstructor, and clean-room reranker/embedding models.',
    summaryZh:
      '审计级财报、法规与临床 RAG 评测语料、PDF 表格重建与零泄漏开源重排/向量模型。',
  },
  {
    name: 'cairnkit',
    badge: 'Agent Runtime',
    url: 'https://github.com/wasabihu/cairnkit',
    docsUrl: 'https://github.com/wasabihu/cairnkit#readme',
    summaryEn:
      'Host-owned Python agent runtime where identity stays in the host and every write becomes a human-approved draft.',
    summaryZh:
      '宿主掌握身份与权限的极简 Python Agent 运行时，所有写操作默认转为待人审批草稿。',
  },
  {
    name: 'ZeroInk',
    badge: 'WebGPU · Privacy',
    url: 'https://zeroink.tidyuse.com',
    docsUrl: 'https://tidyuse.com',
    summaryEn:
      'Zero-upload browser-local PDF & DOCX redactor powered by WebGPU/WASM PII detection and 300 DPI pixel destruction.',
    summaryZh:
      '零上传浏览器本地 PDF/DOCX 脱敏工具，基于 WebGPU/WASM 识别敏感信息与 300 DPI 像素销毁。',
  },
] as const;

export function withBase(path: string): string {
  if (!path) return `${SITE.basePath}/`;
  if (/^https?:\/\//i.test(path) || path.startsWith('mailto:') || path.startsWith('#')) {
    return path;
  }
  const base = SITE.basePath === '/' ? '' : SITE.basePath.replace(/\/$/, '');
  const normalized = path.startsWith('/') ? path : `/${path}`;
  return `${base}${normalized}`;
}

export function absoluteUrl(path: string): string {
  const fullPath = withBase(path);
  return new URL(fullPath, SITE.siteOrigin).toString();
}

export function estimateReadingMinutes(body: string, lang: 'zh' | 'en'): number {
  const plain = body
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`]*`/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');

  if (lang === 'zh') {
    const cjkChars = (plain.match(/[\u4e00-\u9fff]/g) || []).length;
    const latinWords = (plain.replace(/[\u4e00-\u9fff]/g, ' ').match(/[A-Za-z0-9_]+/g) || []).length;
    return Math.max(1, Math.round(cjkChars / 420 + latinWords / 240));
  }
  const words = (plain.match(/[A-Za-z0-9_'-]+/g) || []).length;
  return Math.max(1, Math.round(words / 220));
}

export function formatDate(date: Date, lang: 'zh' | 'en'): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  if (lang === 'zh') return `${y}-${m}-${d}`;
  return new Intl.DateTimeFormat('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(date);
}
