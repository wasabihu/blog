import type { APIRoute } from 'astro';
import { getCollection } from 'astro:content';
import { PROJECTS, SITE, absoluteUrl, formatDate } from '../lib/site';

export const GET: APIRoute = async () => {
  const posts = (await getCollection('posts', ({ data }) => !data.draft)).sort(
    (a, b) => b.data.pubDate.valueOf() - a.data.pubDate.valueOf()
  );

  const enPosts = posts.filter((p) => p.data.lang === 'en');
  const zhPosts = posts.filter((p) => p.data.lang === 'zh');

  const lines: string[] = [
    `# ${SITE.name}`,
    '',
    `> ${SITE.description}`,
    '',
    `- Author: ${SITE.author} (${SITE.githubUrl} | ${SITE.xUrl})`,
    `- Canonical Home: ${absoluteUrl('/')}`,
    `- RSS (All): ${absoluteUrl('/rss.xml')}`,
    `- RSS (EN): ${absoluteUrl('/en/rss.xml')}`,
    `- RSS (ZH): ${absoluteUrl('/zh/rss.xml')}`,
    '',
    '## Open-Source Projects',
    '',
    ...PROJECTS.map((p) => `- [${p.name}](${p.url}) (${p.badge}): ${p.summaryEn}`),
    '',
    '## Products & Async Services',
    '',
    `- [Commercial Trust Hub](${absoluteUrl('/work/')}): Ongoing async AppSec guard ($199 trial credited to Month 1, $299/$599/mo), local-first privacy tools, and Rust MCP engineering sprints.`,
    `- [Async AppSec Guard & Security Audits (EN)](${absoluteUrl('/audit/')}): $199 First-Time Security Check (100% credited to Month 1) / $299/mo Lite Guard / $599/mo Active Team & Large Repo Guard (cancel anytime) / $599 One-Off Deep Audit — 100% async written, zero calls.`,
    `- [按月异步安全守卫与低门槛首单摸底 (中文)](${absoluteUrl('/zh/audit/')}): 首单安全摸底 ¥1,299（30 天内转包月全额抵扣）、轻量包月 ¥1,999/月、活跃大仓护航 ¥3,999/月（随时可停）、单次深度审计 ¥3,999 及每周免费开源安全义诊。`,
    `- [Free Open-Source MCP & AI Agent Security Clinic](${absoluteUrl('/audit/#oss-clinic')}): 1–2 free offline white-box security reviews per week for maintainer-submitted OSI open-source MCP/Agent repos (GitHub Private Vulnerability Reporting required).`,
    `- [ZeroInk Privacy Suite](https://zeroink.tidyuse.com/pricing/): Browser-local zero-upload PDF & DOCX physical redaction.`,
    '',
    '## English Engineering Articles',
    '',
    ...enPosts.map(
      (p) =>
        `- [${p.data.title}](${absoluteUrl(`/posts/${p.id}/`)}) (${formatDate(p.data.pubDate, 'zh')}): ${p.data.description}`
    ),
    '',
    '## Chinese Engineering Articles (中文深度复盘)',
    '',
    ...zhPosts.map(
      (p) =>
        `- [${p.data.title}](${absoluteUrl(`/posts/${p.id}/`)}) (${formatDate(p.data.pubDate, 'zh')}): ${p.data.description}`
    ),
    '',
  ];

  return new Response(lines.join('\n'), {
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
};
