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
    `- [Commercial Trust Hub](${absoluteUrl('/work/')}): Fixed-scope async security audits, local-first privacy tools, and Rust MCP engineering sprints.`,
    `- [48-Hour Async AI & SaaS Security Audit (EN)](${absoluteUrl('/audit/')}): $799 Launch Pre-Check / $1,199 Deep Auth + AI/Agent Audit / Surface-Scoped Security Sprints — 100% async written delivery, fixed scope, zero calls.`,
    `- [异步白盒安全审计与 CI 门禁服务 (中文)](${absoluteUrl('/zh/audit/')}): 面向本地 AI Daemon、HTML 预览沙箱、MCP/Agent 工具与出海 SaaS 的异步白盒审计、按攻击面切片专项与免费开源安全义诊。`,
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
