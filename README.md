# Wasabi Engineering Notes (`wasabihu/blog`)

Bilingual (中文 / English) static technical blog built with **Astro 5** and deployed automatically to GitHub Pages:

- **Live site**: https://wasabihu.github.io/blog/
- **RSS Feeds**: `/blog/rss.xml` (all), `/blog/zh/rss.xml`, `/blog/en/rss.xml`
- **AI / GEO Index**: `/blog/llms.txt`

## Canonical Publishing Workflow

This repository is the **single source of truth** for long-form technical articles:

1. **Draft locally**:
   ```bash
   npm run new -- --lang zh --slug my-topic --title "文章标题" --project sessfork
   ```
   Put images in `public/images/` and reference them with `/blog/images/<filename>`.
2. **Preview & build**:
   ```bash
   npm run dev
   npm run build
   ```
3. **Publish**: set `draft: false` and push to `main`. GitHub Actions builds and deploys in ~20 seconds.
4. **Cross-post**:
   - **DEV.to**: paste Markdown and set `canonical_url` to `https://wasabihu.github.io/blog/posts/<slug>/`.
   - **Juejin / WeChat / X**: post native copy or concise hook pointing back to the permanent blog URL.

## Custom Domain Migration (Optional)

If you later bind a custom domain (e.g., `blog.tidyuse.com`), update `site` and `base: '/'` in `astro.config.mjs` plus `siteOrigin` / `basePath: '/'` in `src/lib/site.ts`, then add `public/CNAME`.
