import rss from '@astrojs/rss';
import type { APIContext } from 'astro';
import { getCollection } from 'astro:content';
import { SITE, withBase } from '../../lib/site';

export async function GET(context: APIContext) {
  const posts = (
    await getCollection('posts', ({ data }) => !data.draft && data.lang === 'zh')
  ).sort((a, b) => b.data.pubDate.valueOf() - a.data.pubDate.valueOf());

  return rss({
    title: `${SITE.name} (中文)`,
    description: SITE.descriptionZh,
    site: context.site ?? SITE.siteOrigin,
    items: posts.map((post) => ({
      title: post.data.title,
      pubDate: post.data.pubDate,
      description: post.data.description,
      link: withBase(`/posts/${post.id}/`),
      categories: post.data.tags,
    })),
    customData: '<language>zh-CN</language>',
  });
}
