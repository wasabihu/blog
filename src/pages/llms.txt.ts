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
